use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio_postgres::{Row, Transaction};

use super::{decimal, Module};
use crate::{error::ApiError, routes::import_reviews::model::SourceReference};

pub(super) struct BackfillRow<'a> {
    pub organization: &'a str,
    pub company: &'a str,
    pub module: Module,
    pub source: &'a SourceReference,
    pub period_start: &'a str,
    pub period_end: &'a str,
    pub facts: &'a Value,
}

pub(super) enum Existing {
    None,
    Matched(SavedRecord),
    Held(&'static str),
    Conflict {
        reason: &'static str,
        mapping_change: Option<Box<MappingChange>>,
    },
}

pub(super) struct SavedRecord {
    pub id: i64,
    pub item: i64,
    pub revision: i32,
    pub facts: Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct MappingChange {
    record_id: String,
    previous: ProductMapping,
    proposed: ProductMapping,
}

#[derive(PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProductMapping {
    product: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    product_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    variant_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    sku: Option<String>,
}

impl ProductMapping {
    fn from_facts(facts: &Value) -> Option<Self> {
        if facts["kind"].as_str() != Some("shop_sale") {
            return None;
        }
        let field = |key: &str| facts[key].as_str().map(str::to_owned);
        Some(Self {
            product: field("product")?,
            product_id: field("productId"),
            variant_id: field("variantId"),
            sku: field("sku"),
        })
    }
}

impl MappingChange {
    fn between(record_id: i64, previous: &Value, proposed: &Value) -> Option<Box<Self>> {
        let previous = ProductMapping::from_facts(previous)?;
        let proposed = ProductMapping::from_facts(proposed)?;
        (previous != proposed).then(|| {
            Box::new(Self {
                record_id: record_id.to_string(),
                previous,
                proposed,
            })
        })
    }
}

const SAVED_FIELDS: &str =
    "id, item_id, source_revision, source_worksheet, period_start::text, period_end::text, facts";
const MAX_SUSPECTED_DUPLICATES: i64 = 20;

impl BackfillRow<'_> {
    /// A retry can recover its exact committed result after a catalog edit, as
    /// long as the persisted snapshot still hashes to the approved preview.
    pub async fn recover_commit(
        &self,
        tx: &Transaction<'_>,
        batch: i64,
        item: i64,
        revision: i32,
        approved: &str,
    ) -> Result<Option<i64>, ApiError> {
        if !matches!(self.module, Module::ShopSales) {
            return Ok(None);
        }
        let saved = tx
            .query_opt(
                "SELECT id, facts, period_start::text, period_end::text
             FROM lumiere_platform.module_backfill_record
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
               AND module='sales' AND facts->>'kind'='shop_sale'
               AND batch_id=$3 AND item_id=$4 AND source_revision=$5
               AND source_sha256=$6 AND source_worksheet=$7 AND source_row=$8",
                &[
                    &self.organization,
                    &self.company,
                    &batch,
                    &item,
                    &revision,
                    &self.source.sha256,
                    &self.worksheet(),
                    &i64::from(self.source.row),
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        if let Some(saved) = saved {
            let evidence = (
                item,
                revision,
                saved.get::<_, &str>("period_start"),
                saved.get::<_, &str>("period_end"),
                &saved.get::<_, Value>("facts"),
            );
            let digest = super::preview_digest(evidence, None)?;
            if digest == approved {
                return Ok(Some(saved.get("id")));
            }
        }
        Ok(None)
    }

    pub fn business_key(&self) -> Result<Option<String>, ApiError> {
        let Some((issuer, reference)) = self.facts["saleLineIssuer"]
            .as_str()
            .zip(self.facts["saleLineReference"].as_str())
        else {
            return Ok(None);
        };
        let shop = self.facts["shop"]
            .as_str()
            .unwrap_or_default()
            .to_lowercase();
        let key = serde_json::to_vec(&(shop, issuer, reference)).map_err(ApiError::internal)?;
        Ok(Some(hex::encode(Sha256::digest(key))))
    }

    fn worksheet(&self) -> &str {
        self.source.sheet.as_deref().unwrap_or_default()
    }

    fn match_saved(&self, saved: &Row, reason: &'static str) -> Existing {
        let facts: Value = saved.get("facts");
        let id = saved.get("id");
        if saved.get::<_, &str>("period_start") != self.period_start
            || saved.get::<_, &str>("period_end") != self.period_end
            || !same_facts(self.facts, &facts)
        {
            return Existing::Conflict {
                reason,
                mapping_change: MappingChange::between(id, &facts, self.facts),
            };
        }
        Existing::Matched(SavedRecord {
            id,
            item: saved.get("item_id"),
            revision: saved.get("source_revision"),
            facts,
        })
    }

    pub async fn existing(
        &self,
        tx: &Transaction<'_>,
        key: &Option<String>,
    ) -> Result<Existing, ApiError> {
        let module = self.module.storage_name();
        let number = i64::from(self.source.row);
        let worksheet = self.worksheet();
        let exact = tx
            .query_opt(
                &format!(
                    "SELECT {SAVED_FIELDS} FROM lumiere_platform.module_backfill_record
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
               AND module=$3 AND source_sha256=$4 AND source_row=$5
               AND source_worksheet IN ($6, '')
             ORDER BY (source_worksheet=$6) DESC LIMIT 1"
                ),
                &[
                    &self.organization,
                    &self.company,
                    &module,
                    &self.source.sha256,
                    &number,
                    &worksheet,
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        if let Some(saved) = exact {
            if !worksheet.is_empty() && saved.get::<_, &str>("source_worksheet").is_empty() {
                return Ok(Existing::Held("An earlier import of these bytes did not preserve its worksheet. Review the saved record before importing this row."));
            }
            return Ok(self.match_saved(
                &saved,
                "A saved record for this source row has different values.",
            ));
        }

        if !matches!(self.module, Module::ShopSales) {
            return Ok(Existing::None);
        }
        if let Some(key) = key {
            let saved = tx
                .query_opt(
                    &format!(
                        "SELECT {SAVED_FIELDS} FROM lumiere_platform.module_backfill_record
                 WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                   AND module='sales' AND business_key=$3"
                    ),
                    &[&self.organization, &self.company, key],
                )
                .await
                .map_err(ApiError::internal)?;
            if let Some(saved) = saved {
                return Ok(self.match_saved(&saved, "This sale line reference is already saved with different values. Review both sources before proceeding."));
            }
        }

        // A product match can survive a change in the source label, but a
        // different export needs a shared stable reference to prove a match.
        let overlaps: bool = tx
            .query_one(
                "SELECT EXISTS (SELECT 1 FROM lumiere_platform.module_backfill_record
             WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
               AND module='sales' AND facts->>'kind'='shop_sale' AND period_start=$3::text::date
               AND lower(facts->>'shop')=lower($4)
               AND source_sha256<>$6 AND ($7::text IS NULL OR business_key IS NULL)
               AND (lower(facts->>'product')=lower($5)
                    OR facts->>'productId'=$8::text
                    OR (facts->>'productId' IS NULL AND lower(facts->>'product')=lower($9))
                    OR ($8::text IS NULL AND lower(facts->>'canonicalProductName')=lower($5))))",
                &[
                    &self.organization,
                    &self.company,
                    &self.period_start,
                    &self.facts["shop"].as_str(),
                    &self.facts["product"].as_str(),
                    &self.source.sha256,
                    key,
                    &self.facts["productId"].as_str(),
                    &self.facts["canonicalProductName"].as_str(),
                ],
            )
            .await
            .map_err(ApiError::internal)?
            .get(0);
        if overlaps {
            return Ok(Existing::Held("This shop, sale date and product overlap another export. Verify the original line references before importing again."));
        }
        Ok(Existing::None)
    }

    // A matching observation is evidence for review. A separate worksheet
    // coordinate or matching numbers alone cannot establish a distinct sale.
    pub async fn suspected_duplicates(
        &self,
        tx: &Transaction<'_>,
        exclude_id: Option<i64>,
    ) -> Result<Vec<String>, ApiError> {
        if !matches!(self.module, Module::ShopSales) {
            return Ok(Vec::new());
        }
        let key = self.business_key()?;
        let matches = tx
            .query(
                "SELECT id FROM lumiere_platform.module_backfill_record
                 WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                   AND module='sales' AND facts->>'kind'='shop_sale'
                   AND period_start=$3::text::date AND period_end=$3::text::date
                   AND lower(facts->>'shop')=lower($4)
                   AND source_sha256=$5 AND ($6::text IS NULL OR business_key IS NULL)
                   AND (source_row<>$7 OR (source_worksheet<>$8 AND source_worksheet<>'' AND $8<>''))
                   AND id IS DISTINCT FROM $9::bigint
                   AND (facts->>'productId'=$10::jsonb->>'productId'
                        OR (facts->>'productId' IS NULL AND $10::jsonb->>'productId' IS NULL
                            AND lower(btrim(regexp_replace(facts->>'product', '[[:space:]]+', ' ', 'g')))
                                = lower(btrim(regexp_replace($10::jsonb->>'product', '[[:space:]]+', ' ', 'g')))))
                   AND facts->>'variantId' IS NOT DISTINCT FROM $10::jsonb->>'variantId'
                   AND lower(btrim(facts->>'unit')) IS NOT DISTINCT FROM lower(btrim($10::jsonb->>'unit'))
                   AND facts->>'currency'=$10::jsonb->>'currency'
                   AND NOT EXISTS (
                       SELECT 1 FROM unnest(ARRAY['quantity', 'unitPrice', 'amount']) AS comparison(field)
                       WHERE CASE WHEN (facts->>comparison.field) ~ '^[0-9]{1,12}([.][0-9]{1,6})?$'
                                  THEN (facts->>comparison.field)::numeric END
                           IS DISTINCT FROM ($10::jsonb->>comparison.field)::numeric
                   )
                 ORDER BY id LIMIT $11",
                &[
                    &self.organization,
                    &self.company,
                    &self.period_start,
                    &self.facts["shop"].as_str(),
                    &self.source.sha256,
                    &key,
                    &i64::from(self.source.row),
                    &self.worksheet(),
                    &exclude_id,
                    &self.facts,
                    &(MAX_SUSPECTED_DUPLICATES + 1),
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        if matches.len() > MAX_SUSPECTED_DUPLICATES as usize {
            return Err(ApiError::Conflict(
                "Too many similar sales to verify. Review the original line references before importing."
                    .into(),
            ));
        }
        Ok(matches
            .iter()
            .map(|row| row.get::<_, i64>("id").to_string())
            .collect())
    }

    pub async fn save(
        &self,
        tx: &Transaction<'_>,
        batch: i64,
        item: i64,
        revision: i32,
        actor: &str,
        key: &Option<String>,
    ) -> Result<Option<i64>, ApiError> {
        let result = tx.query_opt(
            "INSERT INTO lumiere_platform.module_backfill_record
             (organization_id, company_id, module, batch_id, item_id, source_revision, source_sha256,
              source_worksheet, source_row, source_file, period_start, period_end, facts, created_by, business_key)
             VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8,$9,$10,$11::text::date,$12::text::date,$13,$14,$15)
             ON CONFLICT DO NOTHING RETURNING id",
            &[&self.organization, &self.company, &self.module.storage_name(), &batch, &item, &revision,
              &self.source.sha256, &self.worksheet(), &i64::from(self.source.row), &self.source.file,
              &self.period_start, &self.period_end, &self.facts, &actor, key],
        ).await.map_err(ApiError::internal)?;
        Ok(result.map(|row| row.get("id")))
    }
}

fn same_facts(left: &Value, right: &Value) -> bool {
    if left == right {
        return true;
    }
    let Some((left, right)) = left.as_object().zip(right.as_object()) else {
        return false;
    };
    // A verified sale reference identifies the same line across exports. If
    // its canonical product and variant also agree, the original wording is
    // provenance. Each review retains its own original source and wording.
    let same_referenced_product = left
        .get("productId")
        .and_then(Value::as_str)
        .and_then(super::catalog::parse_id)
        .is_some()
        && left.get("productId") == right.get("productId")
        && left.get("variantId") == right.get("variantId")
        && ["saleLineIssuer", "saleLineReference"].iter().all(|key| {
            left.get(*key).and_then(Value::as_str).is_some_and(|value| {
                !value.is_empty() && right.get(*key).and_then(Value::as_str) == Some(value)
            })
        })
        && left.get("product").is_some_and(Value::is_string)
        && right.get("product").is_some_and(Value::is_string);
    let is_data_field = |key: &str| match key {
        "product" => !same_referenced_product,
        "canonicalProductName" | "sourceProduct" | "duplicateApprovals" => false,
        _ => true,
    };
    let mut left_fields = left.iter().filter(|(key, _)| is_data_field(key));
    left.get("kind").and_then(Value::as_str) == Some("shop_sale")
        && left_fields.clone().count() == right.keys().filter(|key| is_data_field(key)).count()
        && left_fields.all(|(key, left)| {
            right.get(key).is_some_and(|right| {
                if matches!(key.as_str(), "quantity" | "unitPrice" | "amount") {
                    left.as_str()
                        .and_then(decimal)
                        .zip(right.as_str().and_then(decimal))
                        .is_some_and(|(left, right)| left == right)
                } else {
                    left == right
                }
            })
        })
}

/// Overlap decisions must observe other writes for this company even if
/// they use a different original hash and therefore a different unique key.
pub(in crate::routes::import_reviews) async fn lock_shop_sales(
    tx: &Transaction<'_>,
    organization: &str,
    company: &str,
) -> Result<(), ApiError> {
    let scope = format!("lumiere.shop-sales.{organization}.{company}");
    tx.query_one(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        &[&scope],
    )
    .await
    .map_err(ApiError::internal)?;
    Ok(())
}

#[cfg(test)]
pub(in crate::routes::import_reviews) async fn exercise_persistence(
    tx: &Transaction<'_>,
    batch: i64,
    item: i64,
) -> anyhow::Result<()> {
    use anyhow::{ensure, Context};
    use serde_json::json;

    let source = SourceReference {
        file: "audits.xlsx".into(),
        row: 10,
        sha256: "b".repeat(64),
        sheet: Some("April".into()),
        multi_worksheet: true,
        row_basis: Default::default(),
    };
    let facts = json!({"kind":"shop_sale","shop":"Kicukiro","product":"Whole chicken",
        "quantity":"2","unitPrice":"1000","amount":"2000","currency":"RWF",
        "saleLineIssuer":"POS-2","saleLineReference":"0008"});
    let first = BackfillRow {
        organization: "8001",
        company: "9001",
        module: Module::ShopSales,
        source: &source,
        period_start: "2024-04-01",
        period_end: "2024-04-01",
        facts: &facts,
    };
    let first_key = first.business_key()?;
    ensure!(matches!(
        first.existing(tx, &first_key).await?,
        Existing::None
    ));
    let first_id = first
        .save(tx, batch, item, 2, "actor-one", &first_key)
        .await?
        .context("first exact row was not saved")?;
    ensure!(
        matches!(first.existing(tx, &first_key).await?, Existing::Matched(record) if record.id == first_id)
    );

    let other_sheet = SourceReference {
        sheet: Some("Audited".into()),
        ..source.clone()
    };
    let mut other_facts = facts.clone();
    other_facts["saleLineReference"] = json!("0009");
    other_facts["product"] = json!("Poulet entier");
    other_facts["productId"] = json!("41");
    other_facts["variantId"] = json!("61");
    other_facts["sku"] = json!("CHICKEN");
    other_facts["canonicalProductName"] = json!("Whole bird");
    let other_row = BackfillRow {
        source: &other_sheet,
        facts: &other_facts,
        ..first
    };
    let other_key = other_row.business_key()?;
    ensure!(matches!(
        other_row.existing(tx, &other_key).await?,
        Existing::None
    ));
    let other_id = other_row
        .save(tx, batch, item, 2, "actor-one", &other_key)
        .await?
        .context("same row in another worksheet was not saved")?;
    ensure!(first_id != other_id);

    let regenerated = SourceReference {
        sha256: "c".repeat(64),
        row: 21,
        ..source.clone()
    };
    let mut equivalent_facts = facts.clone();
    equivalent_facts["amount"] = json!("2000.00");
    let replay = BackfillRow {
        source: &regenerated,
        facts: &equivalent_facts,
        ..first
    };
    ensure!(replay.business_key()? == first_key);
    ensure!(
        matches!(replay.existing(tx, &first_key).await?, Existing::Matched(record) if record.id == first_id)
    );

    let mut changed_facts = facts.clone();
    changed_facts["currency"] = json!("USD");
    let changed = BackfillRow {
        facts: &changed_facts,
        ..replay
    };
    ensure!(matches!(
        changed.existing(tx, &first_key).await?,
        Existing::Conflict {
            mapping_change: None,
            ..
        }
    ));

    let mut enriched_facts = facts.clone();
    enriched_facts["productId"] = json!("41");
    let enriched = BackfillRow {
        facts: &enriched_facts,
        ..first
    };
    let Existing::Conflict {
        mapping_change: Some(change),
        ..
    } = enriched.existing(tx, &first_key).await?
    else {
        anyhow::bail!("mapped legacy replay did not expose the previous mapping");
    };
    ensure!(
        serde_json::to_value(change)?
            == json!({
                "recordId":first_id.to_string(),
                "previous":{"product":"Whole chicken"},
                "proposed":{"product":"Whole chicken","productId":"41"},
            })
    );

    let mut renamed_facts = other_facts.clone();
    renamed_facts["canonicalProductName"] = json!("Whole chicken");
    renamed_facts["product"] = json!("Inkoko yose");
    renamed_facts["sourceProduct"] = json!("Inkoko yose (POS wording)");
    let renamed = BackfillRow {
        source: &regenerated,
        facts: &renamed_facts,
        ..other_row
    };
    ensure!(
        matches!(renamed.existing(tx, &other_key).await?, Existing::Matched(record)
            if record.id == other_id && record.facts["product"] == "Poulet entier")
    );
    let reviewed_alias = BackfillRow {
        source: &other_sheet,
        ..renamed
    };
    ensure!(
        matches!(reviewed_alias.existing(tx, &other_key).await?, Existing::Matched(record)
            if record.id == other_id && record.facts["product"] == "Poulet entier")
    );

    let mut remapped_facts = other_facts.clone();
    remapped_facts["productId"] = json!("42");
    remapped_facts["variantId"] = json!("62");
    remapped_facts["sku"] = json!("CHICKEN-L");
    let remapped = BackfillRow {
        facts: &remapped_facts,
        ..renamed
    };
    ensure!(matches!(
        remapped.existing(tx, &other_key).await?,
        Existing::Conflict { mapping_change: Some(change), .. }
            if change.record_id == other_id.to_string()
                && change.previous.product_id.as_deref() == Some("41")
                && change.proposed.product_id.as_deref() == Some("42")
    ));

    let no_identity = json!({"kind":"shop_sale","shop":"KICUKIRO","product":"Whole chicken",
        "quantity":"2","unitPrice":"1000","amount":"2000","currency":"RWF"});
    let ambiguous = BackfillRow {
        facts: &no_identity,
        ..replay
    };
    ensure!(ambiguous.business_key()?.is_none());
    ensure!(matches!(
        ambiguous.existing(tx, &None).await?,
        Existing::Held(_)
    ));

    let mut translated_facts = no_identity.clone();
    translated_facts["product"] = json!("Inkoko yose");
    translated_facts["productId"] = json!("41");
    translated_facts["canonicalProductName"] = json!("Whole bird");
    let translated = BackfillRow {
        facts: &translated_facts,
        ..ambiguous
    };
    ensure!(matches!(
        translated.existing(tx, &None).await?,
        Existing::Held(_)
    ));

    translated_facts["productId"] = json!("42");
    translated_facts["canonicalProductName"] = json!("Whole chicken");
    let legacy_label = BackfillRow {
        facts: &translated_facts,
        ..ambiguous
    };
    ensure!(matches!(
        legacy_label.existing(tx, &None).await?,
        Existing::Held(_)
    ));

    translated_facts["canonicalProductName"] = json!("Chicken portions");
    let distinct = BackfillRow {
        facts: &translated_facts,
        ..ambiguous
    };
    ensure!(matches!(
        distinct.existing(tx, &None).await?,
        Existing::None
    ));

    // The caller checks totals for the two confirmed sales. Keep the
    // unapproved duplicate fixtures out of that receipt.
    tx.batch_execute("SAVEPOINT duplicate_sale_fixtures")
        .await?;
    let alias_source = SourceReference {
        row: 30,
        ..source.clone()
    };
    let mut unreferenced_facts = no_identity.clone();
    unreferenced_facts["productId"] = json!("50");
    unreferenced_facts["variantId"] = json!("71");
    unreferenced_facts["unit"] = json!("Piece");
    let unreferenced = BackfillRow {
        source: &alias_source,
        facts: &unreferenced_facts,
        ..first
    };
    ensure!(matches!(
        unreferenced.existing(tx, &None).await?,
        Existing::None
    ));
    let unreferenced_id = unreferenced
        .save(tx, batch, item, 2, "actor-one", &None)
        .await?
        .context("first unreferenced sale was not saved")?;

    let other_alias_source = SourceReference {
        row: 31,
        ..alias_source.clone()
    };
    let mut alias_facts = unreferenced_facts.clone();
    alias_facts["product"] = json!("Inkoko yose");
    alias_facts["quantity"] = json!("02.0");
    alias_facts["unitPrice"] = json!("1000.00");
    alias_facts["amount"] = json!("2000.00");
    alias_facts["unit"] = json!("piece");
    let alias = BackfillRow {
        source: &other_alias_source,
        facts: &alias_facts,
        ..unreferenced
    };
    ensure!(matches!(alias.existing(tx, &None).await?, Existing::None));
    ensure!(alias.suspected_duplicates(tx, None).await? == vec![unreferenced_id.to_string()]);

    let mut same_label_facts = alias_facts.clone();
    same_label_facts["product"] = json!("WHOLE  CHICKEN");
    let same_label = BackfillRow {
        facts: &same_label_facts,
        ..alias
    };
    ensure!(same_label.suspected_duplicates(tx, None).await? == vec![unreferenced_id.to_string()]);

    let mut legacy_facts = no_identity.clone();
    legacy_facts["product"] = json!("WHOLE  CHICKEN");
    let legacy = BackfillRow {
        facts: &legacy_facts,
        ..alias
    };
    ensure!(legacy.suspected_duplicates(tx, None).await? == vec![first_id.to_string()]);

    let mut different_variant_facts = alias_facts.clone();
    different_variant_facts["variantId"] = json!("72");
    let different_variant = BackfillRow {
        facts: &different_variant_facts,
        ..alias
    };
    ensure!(different_variant
        .suspected_duplicates(tx, None)
        .await?
        .is_empty());

    let mut referenced_alias_facts = other_facts.clone();
    referenced_alias_facts["product"] = json!("Inkoko yose");
    referenced_alias_facts["saleLineReference"] = json!("0010");
    let referenced_alias = BackfillRow {
        facts: &referenced_alias_facts,
        ..alias
    };
    let referenced_alias_key = referenced_alias.business_key()?;
    ensure!(referenced_alias_key.is_some() && referenced_alias_key != other_key);
    ensure!(matches!(
        referenced_alias.existing(tx, &referenced_alias_key).await?,
        Existing::None
    ));
    ensure!(referenced_alias
        .suspected_duplicates(tx, None)
        .await?
        .is_empty());

    let alias_id = alias
        .save(tx, batch, item, 2, "actor-one", &None)
        .await?
        .context("second observed sale was not saved")?;
    ensure!(matches!(
        alias.existing(tx, &None).await?,
        Existing::Matched(record) if record.id == alias_id
    ));
    ensure!(
        alias.suspected_duplicates(tx, Some(alias_id)).await? == vec![unreferenced_id.to_string()]
    );
    ensure!(
        unreferenced
            .suspected_duplicates(tx, Some(unreferenced_id))
            .await?
            == vec![alias_id.to_string()]
    );
    tx.batch_execute(
        "ROLLBACK TO SAVEPOINT duplicate_sale_fixtures; RELEASE SAVEPOINT duplicate_sale_fixtures",
    )
    .await?;

    let foreign = BackfillRow {
        company: "9002",
        ..replay
    };
    ensure!(matches!(
        foreign.existing(tx, &first_key).await?,
        Existing::None
    ));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn mapping_change_shows_source_label_and_verified_identity() {
        let saved = json!({"kind":"shop_sale","product":"Wholle chicken","amount":"2500"});
        let proposed = json!({"kind":"shop_sale","product":"Poulet entier","amount":"2500.00",
            "productId":"4100","variantId":"4200","sku":"CHICKEN","canonicalProductName":"Whole chicken"});
        let change = MappingChange::between(91, &saved, &proposed).unwrap();
        assert_eq!(
            serde_json::to_value(change).unwrap(),
            json!({
                "recordId":"91",
                "previous":{"product":"Wholle chicken"},
                "proposed":{"product":"Poulet entier","productId":"4100","variantId":"4200","sku":"CHICKEN"},
            })
        );
    }

    #[test]
    fn display_name_and_duplicate_review_preserve_matching_but_amount_change_does_not() {
        let saved = json!({"kind":"shop_sale","product":"Chicken","productId":"4100",
            "amount":"2500","canonicalProductName":"Chicken"});
        let mut proposed = saved.clone();
        proposed["canonicalProductName"] = json!("Whole chicken");
        proposed["duplicateApprovals"] = json!([{"recordIds":["12"],"note":"Both sales verified"}]);
        proposed["amount"] = json!("2500.00");
        assert!(same_facts(&saved, &proposed));
        assert!(MappingChange::between(91, &saved, &proposed).is_none());

        proposed["amount"] = json!("2600");
        assert!(!same_facts(&saved, &proposed));
        assert!(MappingChange::between(91, &saved, &proposed).is_none());
    }

    #[test]
    fn source_wording_changes_require_the_same_stable_reference_and_catalog_identity() {
        let saved = json!({
            "kind":"shop_sale","shop":"Kicukiro","product":"Wholle chicken","productId":"41",
            "variantId":"61","sku":"0008","saleLineIssuer":"POS-2","saleLineReference":"0009",
            "quantity":"2","unit":"piece","unitPrice":"1000","amount":"2000","currency":"RWF"
        });
        let mut proposed = saved.clone();
        proposed["product"] = json!("Poulet entier");
        proposed["sourceProduct"] = json!("Inkoko yose");
        proposed["quantity"] = json!("2.00");
        assert!(same_facts(&saved, &proposed));

        for (field, replacement) in [
            ("productId", "42"),
            ("variantId", "62"),
            ("sku", "8"),
            ("saleLineIssuer", "POS-3"),
            ("saleLineReference", "0010"),
            ("shop", "Remera"),
            ("unit", "kg"),
            ("unitPrice", "1001"),
            ("amount", "2002"),
            ("currency", "USD"),
        ] {
            let mut changed = proposed.clone();
            changed[field] = json!(replacement);
            assert!(!same_facts(&saved, &changed), "conflict for {field}");
        }

        for field in ["saleLineReference", "productId"] {
            let mut unmapped_saved = saved.clone();
            let mut unmapped_proposed = proposed.clone();
            unmapped_saved.as_object_mut().unwrap().remove(field);
            unmapped_proposed.as_object_mut().unwrap().remove(field);
            assert!(!same_facts(&unmapped_saved, &unmapped_proposed));
        }
    }
}
