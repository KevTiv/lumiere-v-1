//! Only canonical proposals are eligible. Never serialize a task, a recipe,
//! review labels, raw cells, source coordinates, or a mixed-document total.
use super::{ApiError, Assignment, FieldAccessContext, Publication, Transaction};
use crate::routes::import_reviews::{
    full_administrator, history_period::calendar_date, model::ReviewItem,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Sales {
    shop: String,
    from: String,
    to_exclusive: String,
    currency: String,
    locale: String,
    unit: String,
    coverage: Coverage,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Coverage {
    Incremental,
    Snapshot,
}

impl Sales {
    fn valid(&self) -> bool {
        calendar_date(&self.from).is_ok()
            && calendar_date(&self.to_exclusive).is_ok()
            && self.from < self.to_exclusive
            && self.currency.len() == 3
            && self.currency.bytes().all(|b| b.is_ascii_uppercase())
            && [&self.shop, &self.locale, &self.unit].iter().all(|value| {
                !value.trim().is_empty() && value.len() <= 200 && value.trim() == value.as_str()
            })
    }

    fn includes(&self, item: &ReviewItem) -> bool {
        let get = |key| item.proposed.get(key).and_then(Option::as_deref);
        get("shop") == Some(self.shop.as_str())
            && get("currency_code") == Some(self.currency.as_str())
            && get("source_unit").is_none_or(|unit| unit == self.unit)
            && get("sale_date").is_some_and(|date| {
                calendar_date(date).is_ok()
                    && self.from.as_str() <= date
                    && date < self.to_exclusive.as_str()
            })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Section {
    file: String,
    sha256: String,
    sheet: Option<String>,
    key: String,
    target: String,
    fields: BTreeSet<String>,
    sales: Option<Sales>,
}

// Never trust a client-supplied resource or a fallback for unknown columns.
// Sales evidence is limited to the reviewed sales shape, not arbitrary history.
fn destination(target: &str, field: &str) -> Option<(&'static str, &'static str)> {
    Some(match (target, field) {
        ("source_observation", "sale_date") => ("sale-orders", "date_order"),
        ("source_observation", "currency_code") => ("sale-orders", "currency_id"),
        ("source_observation", "shop") => ("sale-orders", "origin"),
        ("source_observation", "sale_amount") => ("sale-order-lines", "price_subtotal"),
        ("source_observation", "sale_unit_price") => ("sale-order-lines", "price_unit"),
        ("source_observation", "sold_quantity") => ("sale-order-lines", "product_uom_qty"),
        ("source_observation", "product_label") => ("sale-order-lines", "name"),
        ("source_observation", "source_unit") => ("sale-order-lines", "product_uom"),
        ("product", "name") => ("products", "name"),
        ("product", "internal_reference") => ("products", "default_code"),
        ("product", "barcode") => ("products", "barcode"),
        ("product", "sale_price") => ("products", "list_price"),
        ("product", "cost_price") => ("products", "standard_price"),
        ("contact", "name") => ("contacts", "name"),
        ("contact", "phone") => ("contacts", "phone"),
        ("contact", "email") => ("contacts", "email"),
        ("stock_location", "name") => ("stock-locations", "name"),
        ("stock_location", "usage") => ("stock-locations", "usage"),
        _ => return None,
    })
}

fn invalid() -> ApiError {
    ApiError::BadRequest("select one prepared recipe section and supported fields".into())
}

fn exactly_one(entries: &Value, matches: impl Fn(&Value) -> bool) -> Result<&Value, ApiError> {
    let mut matching = entries
        .as_array()
        .ok_or_else(invalid)?
        .iter()
        .filter(|v| matches(v));
    let entry = matching.next().ok_or_else(invalid)?;
    if matching.next().is_some() {
        return Err(invalid());
    }
    Ok(entry)
}

impl Section {
    pub(super) fn from_recipe(
        document: &Value,
        coverage: &Value,
        file: String,
        sha256: String,
        publication: &Publication,
    ) -> Result<Self, ApiError> {
        if document["format"] != "lumiere-import-recipe/v1"
            || coverage["complete"] != true
            || publication.fields.is_empty()
        {
            return Err(invalid());
        }
        let slot_key = format!("source-{}", publication.source_ordinal + 1);
        let slot = exactly_one(&document["slots"], |entry| entry["key"] == slot_key)?;
        let section = exactly_one(&slot["options"]["sections"], |entry| {
            entry["key"] == publication.section_key
        })?;
        let target = section["targetEntity"].as_str().ok_or_else(invalid)?;
        // An implicit worksheet is acceptable only for a unique source slice.
        let receipt = exactly_one(&coverage["files"], |entry| {
            entry["fileName"] == file
                && entry["sourceSha256"] == sha256
                && entry["status"] == "prepared"
                && (section["worksheetName"].is_null()
                    || entry["worksheet"] == section["worksheetName"])
        })?;
        exactly_one(&receipt["sections"], |entry| {
            entry["key"] == publication.section_key
                && entry["targetEntity"] == target
                && entry["firstRecord"] == section["firstRecord"]
                && entry["lastRecord"] == section["lastRecord"]
        })?;
        let headers = section["expectedHeaders"].as_array().ok_or_else(invalid)?;
        let mapped: BTreeSet<_> = headers
            .iter()
            .filter_map(Value::as_str)
            .map(|header| section["headerMap"][header].as_str().unwrap_or(header))
            .collect();
        let sales = target == "source_observation";
        if publication
            .fields
            .iter()
            .any(|key| !mapped.contains(key.as_str()) || destination(target, key).is_none())
            || sales != publication.sales.is_some()
            || publication.sales.as_ref().is_some_and(|policy| {
                !policy.valid()
                    || ![
                        "shop",
                        "sale_date",
                        "currency_code",
                        "product_label",
                        "sale_amount",
                        "sale_unit_price",
                        "sold_quantity",
                    ]
                    .iter()
                    .all(|key| mapped.contains(*key))
            })
            || (publication.allow_generated_sku && !sales && target != "product")
        {
            return Err(invalid());
        }
        Ok(Self {
            file,
            sha256,
            sheet: receipt["worksheet"].as_str().map(str::to_owned),
            key: publication.section_key.clone(),
            target: target.to_owned(),
            fields: publication.fields.clone(),
            sales: publication.sales.clone(),
        })
    }

    pub(super) fn visible_fields(&self, access: &FieldAccessContext) -> BTreeSet<String> {
        // The shared field projector treats wildcard roles as unrestricted.
        // Never promote a partially restricted wildcard into that path.
        if (access.is_superuser || access.role_permissions.iter().any(|p| p == "*:*"))
            && !full_administrator(access)
            || !stdb_auth::has_resource_read_permission(Some(access), "import-jobs")
        {
            return BTreeSet::new();
        }
        self.fields
            .iter()
            .filter(|key| {
                destination(&self.target, key).is_some_and(|(resource, column)| {
                    stdb_auth::has_resource_field_read_permission(Some(access), resource, column)
                })
            })
            .cloned()
            .collect()
    }

    pub(super) fn mask(
        &self,
        mut item: ReviewItem,
        visible: &BTreeSet<String>,
    ) -> Option<BTreeMap<String, Option<String>>> {
        // Prepared items are named exactly "<section>-row-<source row>".
        // Prefix matching would also admit adjacent sections with longer keys.
        if item.source.sha256 != self.sha256
            || item.source.file != self.file
            || item.source.sheet != self.sheet
            || item.key != format!("{}-row-{}", self.key, item.source.row)
            || self
                .sales
                .as_ref()
                .is_some_and(|policy| !policy.includes(&item))
        {
            return None;
        }
        item.proposed.retain(|key, _| {
            self.fields.contains(key)
                && visible.contains(key)
                && destination(&self.target, key).is_some()
        });
        (!item.proposed.is_empty()).then_some(item.proposed)
    }
}

pub(super) type Masked = BTreeMap<String, Option<String>>;

pub(super) struct Projection {
    pub(super) rows: Vec<Masked>,
    pub(super) token: String,
}

impl Projection {
    pub(super) fn build(
        assigned: &Assignment,
        visible: &BTreeSet<String>,
        rows: Vec<Masked>,
        versions: &[(i64, i64, i32)],
    ) -> Result<Self, ApiError> {
        // Includes the exact visible row order. An exclusion, grant change or
        // edited row invalidates every stale positional selection.
        use sha2::{Digest, Sha256};
        let bytes = serde_json::to_vec(&(
            "masked-source-v1",
            assigned.organization,
            assigned.company,
            &assigned.profile,
            assigned.revision,
            &assigned.request,
            &assigned.publisher,
            &assigned.recipient,
            visible,
            versions,
            &rows,
        ))
        .map_err(ApiError::internal)?;
        Ok(Self {
            rows,
            token: hex::encode(Sha256::digest(bytes)),
        })
    }
}

pub(super) async fn project(
    tx: &Transaction<'_>,
    assigned: &Assignment,
    visible: &BTreeSet<String>,
) -> Result<Projection, ApiError> {
    let section = &assigned.grant.section;
    let rows = tx
        .query(
            "SELECT i.source_json,i.batch_id,i.id,i.revision
             FROM lumiere_platform.import_task_review t
             JOIN lumiere_platform.import_review_batch b
               ON (b.organization_id,b.company_id,b.id) = (t.organization_id,t.company_id,t.batch_id)
             JOIN lumiere_platform.import_review_item i
               ON (i.organization_id,i.company_id,i.batch_id) = (t.organization_id,t.company_id,t.batch_id)
             WHERE t.organization_id=$1::text::numeric AND t.company_id=$2::text::numeric
               AND t.actor_identity=$3 AND t.request_id=$4 AND NOT t.from_inspection
               AND b.target_entity=$5 AND b.source_file=$6 AND i.state <> 'excluded'
               AND i.source_json #>> '{source,sha256}' = $7
               AND i.source_json #>> '{source,sheet}' IS NOT DISTINCT FROM $8::text
               AND i.source_key = $9::text || '-row-' || (i.source_json #>> '{source,row}')
             ORDER BY b.id,i.id LIMIT 16001 FOR SHARE OF i",
            &[
                &assigned.organization.to_string(),
                &assigned.company.to_string(),
                &assigned.publisher,
                &assigned.request,
                &section.target,
                &section.file,
                &section.sha256,
                &section.sheet,
                &section.key,
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    if rows.len() > 16000 {
        return Err(ApiError::Unprocessable(
            "Select a smaller source section".into(),
        ));
    }
    let mut versions = Vec::new();
    let mut projected = Vec::new();
    for row in rows {
        let item = serde_json::from_value(row.get("source_json")).map_err(ApiError::internal)?;
        if let Some(fields) = section.mask(item, visible) {
            versions.push((row.get("batch_id"), row.get("id"), row.get("revision")));
            projected.push(fields);
        }
    }
    Projection::build(assigned, visible, projected, &versions)
}
