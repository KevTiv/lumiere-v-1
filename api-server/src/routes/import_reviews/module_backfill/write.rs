use std::{collections::BTreeMap, sync::Arc};

use axum::{
    extract::{Path, State},
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::super::{model::ReviewItem, product_vocabulary, rollout_guard, scope, StorageScope};
use super::{
    catalog, duplicate_review,
    prepare::{load_customers, prepare},
    reconciliation, BackfillLookups, BackfillRow, Catalog, DuplicateApproval, Existing, Facts,
    Module, PreparedTask, ReviewedFacts, WriteBody,
};
use crate::{
    cold_tier::pg_pool, error::ApiError, state::AppState, trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};

/// Route entry for previews and saves. A paused deployment, or a writer whose
/// migration catalog differs from the database, answers 503 before any query
/// that depends on the worksheet-aware schema.
pub(in crate::routes::import_reviews) async fn write(
    State(state): State<Arc<AppState>>,
    session: OrgSession,
    Path(batch): Path<i64>,
    Json(body): Json<WriteBody>,
) -> Response {
    if let Some(refusal) = rollout_guard::refusal().await {
        return refusal.into_response();
    }
    write_reviewed(state, session, batch, body)
        .await
        .into_response()
}

async fn write_reviewed(
    state: Arc<AppState>,
    OrgSession { session, .. }: OrgSession,
    batch: i64,
    body: WriteBody,
) -> Result<Json<Value>, ApiError> {
    let ctx = scope(&state, &session, body.company_id).await?;
    Ok(Json(
        write_reviewed_rows(&state, &ctx, batch, body, None).await?,
    ))
}

pub(super) fn preview_digest(
    evidence: (i64, i32, &str, &str, &Value),
    approval: Option<&DuplicateApproval>,
) -> Result<String, ApiError> {
    let bytes = match approval {
        Some(approval) => serde_json::to_vec(&(evidence, approval)),
        None => serde_json::to_vec(&evidence),
    }
    .map_err(ApiError::internal)?;
    Ok(hex::encode(Sha256::digest(bytes)))
}

pub(super) async fn write_reviewed_rows(
    state: &AppState,
    ctx: &TrustedOperationContext,
    batch: i64,
    body: WriteBody,
    task: Option<PreparedTask<'_>>,
) -> Result<Value, ApiError> {
    let company = body.company_id;
    ctx.require_company_scope(&[company])?;
    let mut lookups = BackfillLookups::default();
    match body.module {
        Module::Sales => lookups.contacts = load_customers(state, ctx, company).await?,
        Module::ShopSales => match Catalog::load(ctx, company).await {
            Ok(catalog) => lookups.catalog = catalog,
            Err(error) => {
                tracing::warn!(
                    ?error,
                    organization = ctx.organization_id(),
                    "Shop Sales catalog unavailable"
                );
            }
        },
        Module::Warehouse => (),
    }
    let pool = pg_pool::required_pool().map_err(ApiError::unavailable)?;
    let mut client = pool.get().await.map_err(ApiError::internal)?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let result = apply_reviewed_rows(
        &tx,
        StorageScope {
            organization: ctx.organization_id(),
            company,
            actor: ctx.actor_identity(),
        },
        batch,
        body,
        task,
        &lookups,
    )
    .await?;
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(result)
}

pub(super) async fn apply_reviewed_rows(
    tx: &tokio_postgres::Transaction<'_>,
    scope: StorageScope<'_>,
    batch: i64,
    body: WriteBody,
    task: Option<PreparedTask<'_>>,
    lookups: &BackfillLookups,
) -> Result<Value, ApiError> {
    apply_rows(tx, scope, batch, body, task, lookups, None).await
}

// Only the server-derived journal bundle can opt in to group review. Ordinary
// CSV review and durable imports retain their existing field-level requirements.
pub(super) async fn apply_rows(
    tx: &tokio_postgres::Transaction<'_>,
    scope: StorageScope<'_>,
    batch: i64,
    body: WriteBody,
    task: Option<PreparedTask<'_>>,
    lookups: &BackfillLookups,
    evidence: Option<&super::changeset::Evidence>,
) -> Result<Value, ApiError> {
    if batch <= 0 || body.rows.is_empty() || body.rows.len() > 200 {
        return Err(ApiError::BadRequest("select 1–200 reviewed rows".into()));
    }
    let selected = body
        .rows
        .iter()
        .map(|row| {
            if !catalog::valid_selection(
                body.module,
                row.product_id.as_deref(),
                row.variant_id.as_deref(),
            ) {
                return Err(ApiError::BadRequest(
                    "Invalid Shop Sales catalog selection".into(),
                ));
            }
            if row
                .duplicate_approval
                .as_ref()
                .is_some_and(|approval| !approval.valid(body.module))
            {
                return Err(ApiError::BadRequest(
                    "Invalid Shop Sales duplicate approval".into(),
                ));
            }
            let id = row
                .item_id
                .parse::<i64>()
                .ok()
                .filter(|id| *id > 0)
                .ok_or_else(|| ApiError::BadRequest("invalid reviewed row ID".into()))?;
            Ok((id, row))
        })
        .collect::<Result<BTreeMap<_, _>, ApiError>>()?;
    if selected.len() != body.rows.len() {
        return Err(ApiError::BadRequest("duplicate reviewed row IDs".into()));
    }
    let org = scope.organization.to_string();
    let company = scope.company.to_string();
    let ids: Vec<_> = selected.keys().copied().collect();
    let durable = task.is_some();
    if matches!(body.module, Module::ShopSales) && !body.preview {
        reconciliation::lock_shop_sales(tx, &org, &company).await?;
    }
    // Preserve the native approval scope through the write.
    let eligible = if let Some(task) = task {
        tx.query_opt(
            "SELECT 1 FROM lumiere_platform.import_task_review link
             JOIN lumiere_platform.import_task task USING
                 (organization_id, company_id, actor_identity, request_id)
             WHERE link.organization_id=$1::text::numeric
               AND link.company_id=$2::text::numeric AND link.batch_id=$3
               AND link.actor_identity=$4 AND link.request_id=$5 AND NOT link.from_inspection
               AND task.approved_mode='prepare_import' AND task.state='needs_review'
             LIMIT 1 FOR SHARE OF link, task",
            &[&org, &company, &batch, &task.actor, &task.request],
        )
        .await
        .map_err(ApiError::internal)?
        .is_some()
    } else {
        tx.query_one(
            "WITH links AS (
                 SELECT link.from_inspection, task.approved_mode, task.state
                 FROM lumiere_platform.import_task_review link
                 JOIN lumiere_platform.import_task task USING
                     (organization_id, company_id, actor_identity, request_id)
                 WHERE link.organization_id=$1::text::numeric
                   AND link.company_id=$2::text::numeric AND link.batch_id=$3
             )
             SELECT NOT EXISTS (SELECT 1 FROM links)
                 OR EXISTS (SELECT 1 FROM links WHERE NOT from_inspection
                     AND approved_mode='prepare_import' AND state='needs_review')",
            &[&org, &company, &batch],
        )
        .await
        .map_err(ApiError::internal)?
        .get(0)
    };
    if !eligible {
        return Err(ApiError::Conflict(
            "Prepare the import before previewing or saving ERP records.".into(),
        ));
    }
    let items = tx
        .query(
            "SELECT item.id, item.revision, item.state, item.source_json, item.proposed_json, item.confirmed_fields
             FROM lumiere_platform.import_review_item item
             JOIN lumiere_platform.import_review_batch batch
               ON batch.organization_id=item.organization_id AND batch.company_id=item.company_id AND batch.id=item.batch_id
             WHERE item.organization_id=$1::text::numeric AND item.company_id=$2::text::numeric
               AND item.batch_id=$3 AND item.id=ANY($4::bigint[]) AND batch.target_entity='source_observation'
             ORDER BY item.id FOR SHARE OF item",
            &[&org, &company, &batch, &ids],
        )
        .await
        .map_err(ApiError::internal)?;
    if items.len() != ids.len() {
        return Err(ApiError::Conflict(
            "selected rows are outside this source review".into(),
        ));
    }
    let mut vocabulary = None;
    let mut results = Vec::with_capacity(items.len());
    for item in items {
        let id: i64 = item.get("id");
        let revision: i32 = item.get("revision");
        let state: String = item.get("state");
        let selection = selected
            .get(&id)
            .ok_or_else(|| ApiError::Conflict("selected row changed".into()))?;
        if selection.revision != revision || state == "excluded" {
            results.push(json!({"itemId":id.to_string(),"status":"held","reason":"Source review changed. Refresh before saving."}));
            continue;
        }
        let mut original: ReviewItem =
            serde_json::from_value(item.get("source_json")).map_err(ApiError::internal)?;
        let mut values =
            serde_json::from_value(item.get("proposed_json")).map_err(ApiError::internal)?;
        let confirmed: Vec<String> =
            serde_json::from_value(item.get("confirmed_fields")).map_err(ApiError::internal)?;
        let group = evidence.and_then(|rows| rows.get(&id));
        if state == "confirmed" {
            if let Some(changes) = group {
                super::changeset::project_legacy(&mut original, &mut values, changes);
            }
        }
        let reviewed = ReviewedFacts {
            original: &original,
            values: &values,
            confirmed: &confirmed,
            fully_confirmed: state == "confirmed"
                || (group.is_some()
                    && matches!(body.module, Module::ShopSales)
                    && state == "needs_review"
                    && original.proposed == values),
        };
        let (start, end, mut facts) = match prepare(
            body.module,
            reviewed,
            &lookups.contacts,
            selection.customer_id.as_deref(),
        ) {
            Ok(ready) => ready,
            Err(reason) => {
                results.push(json!({"itemId":id.to_string(),"status":"held","reason":reason}));
                continue;
            }
        };
        let mut has_catalog_mapping = false;
        let mut catalog_hold = None;
        if let Facts::ShopSale {
            product, catalog, ..
        } = &mut facts
        {
            match lookups.catalog.resolve(
                &reviewed,
                product,
                selection.product_id.as_deref(),
                selection.variant_id.as_deref(),
            ) {
                Ok(mapping) => {
                    has_catalog_mapping = mapping.is_some();
                    *catalog = mapping;
                }
                Err(hold) => catalog_hold = Some(hold),
            }
        }
        let start = start.to_string();
        let end = end.to_string();
        let facts = serde_json::to_value(facts).map_err(ApiError::internal)?;
        if let (Module::ShopSales, Some(evidence)) = (body.module, &original.product_vocabulary) {
            let review = match &vocabulary {
                Some(review) => review,
                None => {
                    vocabulary.insert(product_vocabulary::Review::load(tx, scope, batch).await?)
                }
            };
            if !review.matches(evidence, &lookups.catalog, &facts) {
                catalog_hold = Some(catalog::Hold {
                    reason: "The company wording or product changed. Prepare the source again before saving this sale.",
                    candidates: Vec::new(),
                });
            }
        }
        let digest = preview_digest(
            (id, revision, &start, &end, &facts),
            selection.duplicate_approval.as_ref(),
        )?;
        let row = BackfillRow {
            organization: &org,
            company: &company,
            module: body.module,
            source: &original.source,
            period_start: &start,
            period_end: &end,
            facts: &facts,
        };
        let expected = selection.expected_digest.as_deref();
        let stale_preview = !body.preview && expected != Some(digest.as_str());
        if (catalog_hold.is_some() || stale_preview)
            && durable
            && !body.preview
            && selection.duplicate_approval.is_none()
        {
            if let Some(expected) = expected {
                if let Some(record_id) = row
                    .recover_commit(tx, batch, id, revision, expected)
                    .await?
                {
                    results.push(json!({"itemId":id.to_string(),"status":"saved","recordId":record_id.to_string()}));
                    continue;
                }
            }
        }
        if let Some(hold) = catalog_hold {
            let mut result = json!({"itemId":id.to_string(),"status":"held","reason":hold.reason});
            if body.preview && !hold.candidates.is_empty() {
                result["productCandidates"] = json!(hold.candidates);
            }
            results.push(result);
            continue;
        }
        if stale_preview {
            results.push(json!({"itemId":id.to_string(),"status":"held","reason":"The mapped record changed. Preview it again."}));
            continue;
        }
        let key = row.business_key()?;
        let mut existing = row.existing(tx, &key).await?;
        let mut duplicate_review = None;
        let mut entered_approval = None;
        if matches!(body.module, Module::ShopSales)
            && matches!(existing, Existing::None | Existing::Matched(_))
        {
            let matched = match &existing {
                Existing::Matched(record) => Some(record),
                _ => None,
            };
            let peers = row
                .suspected_duplicates(tx, matched.map(|record| record.id))
                .await?;
            let approval = selection.duplicate_approval.as_ref();
            let stored_note = match matched {
                Some(record) => duplicate_review::existing_note(tx, &row, record, &peers).await?,
                None => None,
            };
            if approval.is_some_and(|approval| approval.record_ids != peers) {
                results.push(json!({
                    "itemId":id.to_string(), "status":"held",
                    "reason":"The possible duplicates changed. Review the current records before approving.",
                    "duplicateReview": {"recordIds":peers}
                }));
                continue;
            }
            if !peers.is_empty() && stored_note.is_none() && approval.is_none() {
                results.push(json!({
                    "itemId":id.to_string(), "status":"held",
                    "reason":"These sales may be duplicates. An administrator must review the records and supply a note to keep them separate.",
                    "recordId": matched.map(|record| record.id.to_string()),
                    "duplicateReview": {"recordIds":peers}
                }));
                continue;
            }
            if !peers.is_empty() {
                let note = stored_note
                    .as_deref()
                    .or_else(|| approval.map(|approval| approval.note.trim()));
                duplicate_review = Some(json!({"recordIds":peers, "approvalNote":note}));
                if stored_note.is_none() {
                    entered_approval = approval;
                }
            }
        }
        let mut saved_id = None;
        if !body.preview && matches!(existing, Existing::None) {
            saved_id = row.save(tx, batch, id, revision, scope.actor, &key).await?;
            if saved_id.is_none() {
                existing = row.existing(tx, &key).await?;
            } else if (durable || has_catalog_mapping)
                && !matches!(
                    row.existing(tx, &key).await?,
                    Existing::Matched(record)
                        if Some(record.id) == saved_id && record.item == id && record.revision == revision
                )
            {
                return Err(ApiError::Conflict(
                    "saved backfill could not be verified".into(),
                ));
            }
        }
        let saved = match existing {
            Existing::None => None,
            Existing::Matched(saved) => Some(saved),
            Existing::Held(reason) => {
                results.push(json!({"itemId":id.to_string(),"status":"held","reason":reason}));
                continue;
            }
            Existing::Conflict {
                reason,
                mapping_change,
            } => {
                let mut result =
                    json!({"itemId":id.to_string(),"status":"conflict","reason":reason});
                if let (true, Some(mapping_change)) = (body.preview, mapping_change) {
                    result["mappingChange"] = json!(mapping_change);
                }
                results.push(result);
                continue;
            }
        };
        if body.preview {
            let mut result = json!({
                "itemId":id.to_string(), "status":"ready", "periodStart":start, "periodEnd":end,
                "facts":facts, "digest":digest, "recordId":saved.map(|record| record.id.to_string())
            });
            if let Some(duplicate_review) = duplicate_review {
                result["duplicateReview"] = duplicate_review;
            }
            if matches!(body.module, Module::ShopSales) && !has_catalog_mapping {
                let candidates = lookups.catalog.small_catalog_candidates();
                if !candidates.is_empty() {
                    result["productCandidates"] = json!(candidates);
                }
            }
            results.push(result);
            continue;
        }
        let (status, record_id) = if let Some(record_id) = saved_id {
            ("saved", record_id)
        } else if let Some(saved) = saved {
            if (saved.item, saved.revision) != (id, revision) {
                tx.execute(
                    "INSERT INTO lumiere_platform.module_backfill_review_match
                     (organization_id, company_id, batch_id, item_id, source_revision, record_id)
                     VALUES ($1::text::numeric, $2::text::numeric, $3, $4, $5, $6) ON CONFLICT DO NOTHING",
                    &[&org, &company, &batch, &id, &revision, &saved.id],
                )
                .await
                .map_err(ApiError::internal)?;
            }
            let same_source = (saved.item, saved.revision) == (id, revision);
            (
                if durable && same_source {
                    "saved"
                } else {
                    "matched"
                },
                saved.id,
            )
        } else {
            return Err(ApiError::Conflict(
                "The saved import changed. Preview the affected row again.".into(),
            ));
        };
        if let Some(approval) = entered_approval {
            duplicate_review::save_note(tx, &row, record_id, scope.actor, approval).await?;
        }
        results.push(
            json!({"itemId":id.to_string(),"status":status,"recordId":record_id.to_string()}),
        );
    }
    let mut result = json!({"module":body.module,"results":results});
    if body.preview && matches!(body.module, Module::ShopSales) && !lookups.catalog.available {
        result["catalogAvailable"] = json!(false);
    }
    Ok(result)
}
