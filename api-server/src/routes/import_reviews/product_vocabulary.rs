//! Approved product wording for Shop Sales. One immutable publication per
//! edit, bound to the accepting task before preparation starts. This data can
//! propose a label but cannot establish a sale identity or confirm a field.
use super::{
    module_backfill::{lock_shop_sales, Catalog},
    scope, tasks, Scope, StorageScope,
};
use crate::{cold_tier::pg_pool, error::ApiError, state::AppState, web_session::OrgSession};
use axum::{
    extract::{Query, State},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tokio_postgres::{GenericClient, Row, Transaction};
use unicode_normalization::UnicodeNormalization;

pub(super) mod history;
#[cfg(test)]
pub(super) mod tests;

const LIMIT: usize = 100;

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Evidence {
    pub revision: i32,
    pub terms: Vec<String>,
    pub product_id: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Entry {
    pub term: String,
    pub product_id: String,
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sku: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub barcode: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Edit {
    company_id: u64,
    request_id: String,
    expected_revision: i32,
    term: String,
    // A revocation must include an explicit null, never a missing field.
    #[serde(deserialize_with = "Option::deserialize")]
    product_id: Option<String>,
    reason: String,
}

#[derive(Default)]
struct Snapshot {
    revision: i32,
    entries: Vec<Entry>,
}

// Match scripts/import_preparation.py::product_term. No accent stripping,
// punctuation removal or numeric folding for product aliases.
pub(super) fn term_key(text: &str) -> String {
    text.nfc()
        .collect::<String>()
        .to_lowercase()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

pub(super) fn valid_text(value: &str) -> bool {
    !value.trim().is_empty()
        && !value.trim().eq_ignore_ascii_case("unknown")
        && value.len() <= 160
        && !value.chars().any(char::is_control)
}

impl Edit {
    fn validate(&self) -> Result<(), ApiError> {
        if self.company_id == 0
            || !tasks::valid_request_id(&self.request_id)
            || !(0..i32::MAX).contains(&self.expected_revision)
            || !valid_text(&self.term)
            || !(3..=500).contains(&self.reason.trim().len())
            || self.reason.chars().any(char::is_control)
            || self.product_id.as_ref().is_some_and(|id| {
                !id.parse::<u64>()
                    .is_ok_and(|value| value > 0 && value.to_string() == *id)
            })
        {
            return Err(ApiError::BadRequest(
                "Invalid product vocabulary change".into(),
            ));
        }
        Ok(())
    }
}

impl Snapshot {
    fn from_row(row: &Row) -> Result<Self, ApiError> {
        Ok(Self {
            revision: row.get("revision"),
            entries: serde_json::from_value(row.get("entries")).map_err(ApiError::internal)?,
        })
    }

    fn view(&self, scope: StorageScope<'_>) -> Value {
        let entries = self
            .entries
            .iter()
            .map(|entry| {
                json!({
                    "term":entry.term, "productId":entry.product_id, "label":entry.label
                })
            })
            .collect::<Vec<_>>();
        json!({"organizationId":scope.organization.to_string(), "companyId":scope.company.to_string(),
            "revision":self.revision, "entries":entries})
    }

    fn edit(&mut self, edit: &Edit, catalog: Option<&Catalog>) -> Result<(), ApiError> {
        if self.revision != edit.expected_revision {
            return Err(ApiError::Conflict(
                "The dictionary changed. Refresh and review the current revision.".into(),
            ));
        }
        let key = term_key(&edit.term);
        let existing = self
            .entries
            .iter()
            .position(|entry| term_key(&entry.term) == key);
        if let Some(product_id) = &edit.product_id {
            if existing.is_some() {
                return Err(ApiError::Conflict(
                    "Revoke the existing rule before reassigning this wording.".into(),
                ));
            }
            if self.entries.len() >= LIMIT {
                return Err(ApiError::BadRequest(format!(
                    "The product dictionary supports {LIMIT} active terms."
                )));
            }
            let target = catalog
                .and_then(|catalog| catalog.vocabulary_entry(edit.term.trim(), product_id))
                .ok_or_else(|| {
                    ApiError::Conflict(
                        "Choose an active product with unique identifiers and wording that does not shadow a catalog entry.".into(),
                    )
                })?;
            self.entries.push(target);
        } else {
            let index = existing
                .ok_or_else(|| ApiError::Conflict("This wording is no longer active.".into()))?;
            self.entries.remove(index);
        }
        self.revision += 1;
        Ok(())
    }
}

async fn latest(
    client: &impl GenericClient,
    scope: StorageScope<'_>,
) -> Result<Snapshot, ApiError> {
    let row = client
        .query_opt(
            "SELECT revision, entries FROM lumiere_platform.import_product_vocabulary
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
         ORDER BY revision DESC LIMIT 1",
            &[&scope.organization.to_string(), &scope.company.to_string()],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(row
        .as_ref()
        .map(Snapshot::from_row)
        .transpose()?
        .unwrap_or_default())
}

pub(super) async fn read(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Query(query): Query<Scope>,
) -> Result<Json<Value>, ApiError> {
    let context = scope(&state, &session, query.company_id).await?;
    let scoped = StorageScope {
        organization: context.organization_id(),
        company: query.company_id,
        actor: context.actor_identity(),
    };
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let client = pool.get().await.map_err(ApiError::internal)?;
    Ok(Json(latest(&**client, scoped).await?.view(scoped)))
}

pub(super) async fn publish(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(body): Json<Edit>,
) -> Result<Json<Value>, ApiError> {
    body.validate()?;
    let context = scope(&state, &session, body.company_id).await?;
    // Revoking an obsolete rule must remain possible after its product is archived.
    let catalog = if body.product_id.is_some() {
        Some(Catalog::load(&context, body.company_id).await?)
    } else {
        None
    };
    context.require_current_placement(&state.organization_placements)?;
    let scoped = StorageScope {
        organization: context.organization_id(),
        company: body.company_id,
        actor: context.actor_identity(),
    };
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let saved = save(&tx, scoped, &body, catalog.as_ref()).await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(Json(saved.view(scoped)))
}

async fn save(
    tx: &Transaction<'_>,
    scope: StorageScope<'_>,
    edit: &Edit,
    catalog: Option<&Catalog>,
) -> Result<Snapshot, ApiError> {
    let org = scope.organization.to_string();
    let company = scope.company.to_string();
    // Serialize publication with the existing check-and-write of reviewed shop sales.
    lock_shop_sales(tx, &org, &company).await?;
    let digest = hex::encode(Sha256::digest(
        serde_json::to_vec(edit).map_err(ApiError::internal)?,
    ));
    if let Some(row) = tx.query_opt(
        "SELECT revision, entries, request_sha256 FROM lumiere_platform.import_product_vocabulary
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
           AND actor_identity=$3 AND request_id=$4",
        &[&org,&company,&scope.actor,&edit.request_id],
    ).await.map_err(ApiError::internal)? {
        if row.get::<_, String>("request_sha256") != digest {
            return Err(ApiError::Conflict("This request already identifies a different vocabulary change.".into()));
        }
        return Snapshot::from_row(&row);
    }
    let mut next = latest(tx, scope).await?;
    next.edit(edit, catalog)?;
    tx.execute(
        "INSERT INTO lumiere_platform.import_product_vocabulary
         (organization_id,company_id,revision,actor_identity,request_id,request_sha256,term,product_id,reason,entries)
         VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6,$7,$8::text::numeric,$9,$10)",
        &[&org,&company,&next.revision,&scope.actor,&edit.request_id,&digest,
          &edit.term.trim(),&edit.product_id,&edit.reason.trim(),&json!(next.entries)],
    ).await.map_err(ApiError::internal)?;
    Ok(next)
}

/// Bound server-only worker input. Never trust a vocabulary from a submitted recipe.
pub(super) async fn for_task(
    client: &impl GenericClient,
    scope: StorageScope<'_>,
    request: &str,
) -> Result<Option<Value>, ApiError> {
    let row = client.query_opt(
        "SELECT v.revision, v.entries FROM lumiere_platform.import_task t
         JOIN lumiere_platform.import_product_vocabulary v
           ON (t.organization_id,t.company_id,t.product_vocabulary_revision)=(v.organization_id,v.company_id,v.revision)
         WHERE t.organization_id=$1::text::numeric AND t.company_id=$2::text::numeric
           AND t.actor_identity=$3 AND t.request_id=$4",
        &[&scope.organization.to_string(),&scope.company.to_string(),&scope.actor,&request],
    ).await.map_err(ApiError::internal)?;
    Ok(row.map(|row| json!({
        "version":1, "organizationId":scope.organization.to_string(), "companyId":scope.company.to_string(),
        "revision":row.get::<_,i32>("revision"), "entries":row.get::<_,Value>("entries")
    })))
}

/// Compare only the rules used by this row. An unrelated publication must
/// not invalidate other reviewed rows. Resolve the current catalog just once.
pub(super) struct Review {
    pinned: Snapshot,
    current: Snapshot,
}

impl Review {
    pub(super) async fn load(
        tx: &Transaction<'_>,
        scope: StorageScope<'_>,
        batch: i64,
    ) -> Result<Self, ApiError> {
        let row = tx.query_opt(
            "SELECT v.revision, v.entries FROM lumiere_platform.import_task_review r
             JOIN lumiere_platform.import_task t USING (organization_id,company_id,actor_identity,request_id)
             JOIN lumiere_platform.import_product_vocabulary v
               ON (t.organization_id,t.company_id,t.product_vocabulary_revision)=(v.organization_id,v.company_id,v.revision)
             WHERE r.organization_id=$1::text::numeric AND r.company_id=$2::text::numeric
               AND r.batch_id=$3 AND NOT r.from_inspection",
            &[&scope.organization.to_string(),&scope.company.to_string(),&batch],
        ).await.map_err(ApiError::internal)?;
        let mut pinned = row
            .as_ref()
            .map(Snapshot::from_row)
            .transpose()?
            .unwrap_or_default();
        let current = latest(tx, scope).await?;
        // A republished alias starts a new approval even when its spelling,
        // product and catalog details match the original snapshot exactly.
        // Unrelated changes leave previously reviewed terms intact.
        if current.revision > pinned.revision && !pinned.entries.is_empty() {
            let terms: Vec<_> = pinned.entries.iter().map(|e| e.term.as_str()).collect();
            let changed = tx
                .query(
                    "SELECT DISTINCT term FROM lumiere_platform.import_product_vocabulary
                     WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
                       AND revision > $3 AND product_id IS NOT NULL AND term=ANY($4::text[])",
                    &[
                        &scope.organization.to_string(),
                        &scope.company.to_string(),
                        &pinned.revision,
                        &terms,
                    ],
                )
                .await
                .map_err(ApiError::internal)?;
            pinned.entries.retain(|entry| {
                !changed
                    .iter()
                    .any(|row| row.get::<_, &str>("term") == entry.term)
            });
        }
        Ok(Self { pinned, current })
    }

    pub(super) fn matches(&self, evidence: &Evidence, catalog: &Catalog, facts: &Value) -> bool {
        self.pinned.revision == evidence.revision
            && facts["productId"].as_str() == Some(evidence.product_id.as_str())
            && facts.get("variantId").is_none()
            && !evidence.terms.is_empty()
            && evidence.terms.iter().all(|term| {
                self.pinned.entries.iter().any(|entry| {
                    &entry.term == term
                        && entry.product_id == evidence.product_id
                        && self.current.entries.contains(entry)
                        && catalog.vocabulary_entry(term, &entry.product_id).as_ref() == Some(entry)
                })
            })
    }
}
