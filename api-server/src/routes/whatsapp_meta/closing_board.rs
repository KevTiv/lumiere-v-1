//! Daily closing board & cash/register discrepancy linking.
//! Links WhatsApp-reported discrepancies directly to the daily closing board
//! and accountable staff member while enforcing cleared-attachment gating and
//! preserving an append-only revision history.
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::{Arc, OnceLock, RwLock},
};

use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tower_cookies::Cookies;

use super::{
    attachment_review::{shared_store as shared_attachment_store, AttachmentReviewStore},
    missing_report_followup::ReportSourceChannel,
    operator::source,
};
use crate::{error::ApiError, state::AppState};

const MAX_MINOR_VALUE: i64 = 9_007_199_254_740_991;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum DiscrepancyKind {
    Matched,
    Shortage,
    Overage,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ClosingEntryStatus {
    Open,
    Escalated,
    Reconciled,
    Closed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ClosingRevisionAction {
    Reported,
    Corrected,
    Escalated,
    Reconciled,
    Closed,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClosingRevision {
    pub revision: u32,
    pub action: ClosingRevisionAction,
    pub actor_id: String,
    pub reason: String,
    pub recorded_at_epoch: u64,
    pub expected_minor: i64,
    pub counted_minor: i64,
    pub variance_minor: i64,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub linked_attachment_ids: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ClosingDiscrepancyEntry {
    pub entry_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub business_date: String,
    pub store_id: String,
    pub store_name: String,
    pub till_id: String,
    pub till_label: String,
    pub pos_session_id: Option<String>,
    pub source_channel: ReportSourceChannel,
    pub source_message_id: String,
    pub currency_code: String,
    pub expected_minor: i64,
    pub counted_minor: i64,
    pub variance_minor: i64,
    pub discrepancy_kind: DiscrepancyKind,
    pub material_discrepancy: bool,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub linked_attachment_ids: Vec<String>,
    pub status: ClosingEntryStatus,
    pub revision: u32,
    pub history: Vec<ClosingRevision>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LinkDiscrepancyInput {
    pub entry_id: String,
    pub business_date: String,
    pub store_id: String,
    pub store_name: String,
    pub till_id: String,
    pub till_label: String,
    pub pos_session_id: Option<String>,
    pub source_channel: ReportSourceChannel,
    pub source_message_id: String,
    pub currency_code: String,
    pub expected_minor: i64,
    pub counted_minor: i64,
    pub material_threshold_minor: i64,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub attachment_ids: Vec<String>,
    pub reason: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AppendRevisionInput {
    pub expected_revision: u32,
    pub action: ClosingRevisionAction,
    pub expected_minor: Option<i64>,
    pub counted_minor: Option<i64>,
    pub accountable_staff_id: Option<String>,
    pub accountable_staff_name: Option<String>,
    pub attachment_ids: Option<Vec<String>>,
    pub reason: String,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct DailyClosingBoardStore {
    entries: BTreeMap<(u64, u64, String), ClosingDiscrepancyEntry>,
    linked_sources: BTreeMap<(u64, u64, String), String>,
}

fn classify_variance(variance_minor: i64) -> DiscrepancyKind {
    if variance_minor < 0 {
        DiscrepancyKind::Shortage
    } else if variance_minor > 0 {
        DiscrepancyKind::Overage
    } else {
        DiscrepancyKind::Matched
    }
}

fn validate_money_bounds(expected_minor: i64, counted_minor: i64) -> Result<i64, ApiError> {
    if !(0..=MAX_MINOR_VALUE).contains(&expected_minor)
        || !(0..=MAX_MINOR_VALUE).contains(&counted_minor)
    {
        return Err(ApiError::Unprocessable(
            "closing cash amounts are out of supported range".into(),
        ));
    }
    counted_minor
        .checked_sub(expected_minor)
        .ok_or_else(|| ApiError::Unprocessable("closing cash variance overflow".into()))
}

fn validate_attachments_cleared(
    attachments: &AttachmentReviewStore,
    organization_id: u64,
    company_id: u64,
    attachment_ids: &[String],
) -> Result<Vec<String>, ApiError> {
    let mut unique = BTreeSet::new();
    let mut cleared = Vec::with_capacity(attachment_ids.len());
    for id in attachment_ids {
        let trimmed = id.trim();
        if trimmed.is_empty() || !unique.insert(trimmed.to_owned()) {
            return Err(ApiError::BadRequest(
                "duplicate or empty attachment identifier".into(),
            ));
        }
        attachments
            .verify_for_link(organization_id, company_id, trimmed, None)
            .map_err(|error| ApiError::Conflict(error.to_string()))?;
        cleared.push(trimmed.to_owned());
    }
    Ok(cleared)
}

impl DailyClosingBoardStore {
    pub(crate) fn link_discrepancy(
        &mut self,
        organization_id: u64,
        company_id: u64,
        actor_id: &str,
        input: LinkDiscrepancyInput,
        attachments: &AttachmentReviewStore,
        now_epoch: u64,
    ) -> Result<ClosingDiscrepancyEntry, ApiError> {
        if organization_id == 0
            || company_id == 0
            || actor_id.trim().is_empty()
            || input.entry_id.trim().is_empty()
            || input.store_id.trim().is_empty()
            || input.till_id.trim().is_empty()
            || input.source_message_id.trim().is_empty()
            || input.accountable_staff_id.trim().is_empty()
            || input.accountable_staff_name.trim().is_empty()
            || input.currency_code.len() != 3
            || !input
                .currency_code
                .bytes()
                .all(|byte| byte.is_ascii_uppercase())
            || chrono::NaiveDate::parse_from_str(&input.business_date, "%Y-%m-%d").is_err()
        {
            return Err(ApiError::BadRequest(
                "invalid daily closing discrepancy input".into(),
            ));
        }
        let source_key = (organization_id, company_id, input.source_message_id.clone());
        if let Some(existing_entry_id) = self.linked_sources.get(&source_key) {
            if existing_entry_id != &input.entry_id {
                return Err(ApiError::Conflict(
                    "source message is already linked to another closing discrepancy".into(),
                ));
            }
            if let Some(existing) =
                self.entries
                    .get(&(organization_id, company_id, existing_entry_id.clone()))
            {
                return Ok(existing.clone());
            }
        }
        let entry_key = (organization_id, company_id, input.entry_id.clone());
        if self.entries.contains_key(&entry_key) {
            return Err(ApiError::Conflict(
                "closing board entry already exists; append a revision instead".into(),
            ));
        }

        let cleared_attachments = validate_attachments_cleared(
            attachments,
            organization_id,
            company_id,
            &input.attachment_ids,
        )?;
        let variance_minor = validate_money_bounds(input.expected_minor, input.counted_minor)?;
        let discrepancy_kind = classify_variance(variance_minor);
        let threshold = input.material_threshold_minor.max(0);
        let material_discrepancy = variance_minor.unsigned_abs() > threshold as u64;
        let reason = if input.reason.trim().is_empty() {
            "initial_whatsapp_closing_report".to_owned()
        } else {
            input.reason.trim().to_owned()
        };

        let first_revision = ClosingRevision {
            revision: 1,
            action: ClosingRevisionAction::Reported,
            actor_id: actor_id.to_owned(),
            reason,
            recorded_at_epoch: now_epoch,
            expected_minor: input.expected_minor,
            counted_minor: input.counted_minor,
            variance_minor,
            accountable_staff_id: input.accountable_staff_id.clone(),
            accountable_staff_name: input.accountable_staff_name.clone(),
            linked_attachment_ids: cleared_attachments.clone(),
        };

        let entry = ClosingDiscrepancyEntry {
            entry_id: input.entry_id.clone(),
            organization_id,
            company_id,
            business_date: input.business_date,
            store_id: input.store_id,
            store_name: input.store_name,
            till_id: input.till_id,
            till_label: input.till_label,
            pos_session_id: input.pos_session_id,
            source_channel: input.source_channel,
            source_message_id: input.source_message_id,
            currency_code: input.currency_code,
            expected_minor: input.expected_minor,
            counted_minor: input.counted_minor,
            variance_minor,
            discrepancy_kind,
            material_discrepancy,
            accountable_staff_id: input.accountable_staff_id,
            accountable_staff_name: input.accountable_staff_name,
            linked_attachment_ids: cleared_attachments,
            status: ClosingEntryStatus::Open,
            revision: 1,
            history: vec![first_revision],
        };

        self.linked_sources.insert(source_key, input.entry_id);
        self.entries.insert(entry_key, entry.clone());
        Ok(entry)
    }

    /// Append an immutable revision to an existing closing board entry.
    /// Prior revisions are never mutated or deleted.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn append_revision(
        &mut self,
        organization_id: u64,
        company_id: u64,
        entry_id: &str,
        actor_id: &str,
        input: AppendRevisionInput,
        attachments: &AttachmentReviewStore,
        now_epoch: u64,
    ) -> Result<ClosingDiscrepancyEntry, ApiError> {
        let trimmed_reason = input.reason.trim();
        if actor_id.trim().is_empty()
            || trimmed_reason.is_empty()
            || trimmed_reason.len() > 500
            || trimmed_reason.contains('\0')
        {
            return Err(ApiError::Unprocessable(
                "a revision reason of up to 500 characters is required".into(),
            ));
        }
        if input.action == ClosingRevisionAction::Reported {
            return Err(ApiError::BadRequest(
                "reported action is reserved for revision 1".into(),
            ));
        }
        let key = (organization_id, company_id, entry_id.to_owned());
        let entry = self
            .entries
            .get_mut(&key)
            .ok_or_else(|| ApiError::NotFound("closing discrepancy entry not found".into()))?;
        if entry.revision != input.expected_revision {
            return Err(ApiError::Conflict(
                "closing entry changed; refresh before submitting a revision".into(),
            ));
        }
        if entry.status == ClosingEntryStatus::Closed {
            return Err(ApiError::Conflict(
                "closed discrepancy entry cannot be modified".into(),
            ));
        }

        let next_expected = input.expected_minor.unwrap_or(entry.expected_minor);
        let next_counted = input.counted_minor.unwrap_or(entry.counted_minor);
        let next_variance = validate_money_bounds(next_expected, next_counted)?;

        let next_staff_id = input
            .accountable_staff_id
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| entry.accountable_staff_id.clone());
        let next_staff_name = input
            .accountable_staff_name
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| entry.accountable_staff_name.clone());

        let next_attachments = match input.attachment_ids {
            Some(ids) => {
                validate_attachments_cleared(attachments, organization_id, company_id, &ids)?
            }
            None => entry.linked_attachment_ids.clone(),
        };

        let next_status = match input.action {
            ClosingRevisionAction::Corrected => ClosingEntryStatus::Open,
            ClosingRevisionAction::Escalated => ClosingEntryStatus::Escalated,
            ClosingRevisionAction::Reconciled => ClosingEntryStatus::Reconciled,
            ClosingRevisionAction::Closed => ClosingEntryStatus::Closed,
            ClosingRevisionAction::Reported => entry.status,
        };

        let next_revision = entry
            .revision
            .checked_add(1)
            .ok_or_else(|| ApiError::Conflict("revision counter overflow".into()))?;

        entry.expected_minor = next_expected;
        entry.counted_minor = next_counted;
        entry.variance_minor = next_variance;
        entry.discrepancy_kind = classify_variance(next_variance);
        entry.accountable_staff_id = next_staff_id.clone();
        entry.accountable_staff_name = next_staff_name.clone();
        entry.linked_attachment_ids = next_attachments.clone();
        entry.status = next_status;
        entry.revision = next_revision;
        entry.history.push(ClosingRevision {
            revision: next_revision,
            action: input.action,
            actor_id: actor_id.to_owned(),
            reason: trimmed_reason.to_owned(),
            recorded_at_epoch: now_epoch,
            expected_minor: next_expected,
            counted_minor: next_counted,
            variance_minor: next_variance,
            accountable_staff_id: next_staff_id,
            accountable_staff_name: next_staff_name,
            linked_attachment_ids: next_attachments,
        });
        Ok(entry.clone())
    }

    pub(crate) fn board(
        &self,
        organization_id: u64,
        company_id: u64,
        business_date: Option<&str>,
    ) -> Vec<ClosingDiscrepancyEntry> {
        self.entries
            .values()
            .filter(|entry| {
                entry.organization_id == organization_id
                    && entry.company_id == company_id
                    && business_date.is_none_or(|date| entry.business_date == date)
            })
            .cloned()
            .collect()
    }
}

fn shared_board_store() -> &'static RwLock<DailyClosingBoardStore> {
    static STORE: OnceLock<RwLock<DailyClosingBoardStore>> = OnceLock::new();
    STORE.get_or_init(|| RwLock::new(DailyClosingBoardStore::default()))
}

fn now_epoch() -> u64 {
    chrono::Utc::now().timestamp().max(0) as u64
}

fn private_json(value: Value) -> (HeaderMap, Json<Value>) {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    (headers, Json(value))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct BoardQuery {
    company_id: u64,
    business_date: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LinkDiscrepancyRequest {
    company_id: u64,
    #[serde(flatten)]
    input: LinkDiscrepancyInput,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppendRevisionRequest {
    company_id: u64,
    #[serde(flatten)]
    input: AppendRevisionInput,
}

async fn get_closing_board(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(query): Query<BoardQuery>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, query.company_id, false).await?;
    let entries = shared_board_store()
        .read()
        .map_err(|_| ApiError::Unavailable("closing board storage unavailable".into()))?
        .board(
            context.organization_id(),
            query.company_id,
            query.business_date.as_deref(),
        );
    let open_discrepancies = entries
        .iter()
        .filter(|entry| entry.variance_minor != 0 && entry.status != ClosingEntryStatus::Closed)
        .count();
    Ok(private_json(json!({
        "entries": entries,
        "openDiscrepancyCount": open_discrepancies,
    })))
}

async fn post_link_discrepancy(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<LinkDiscrepancyRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, req.company_id, false).await?;
    if !stdb_auth::permission_allowed(context.field_access(), "pos_session", "write")
        && !stdb_auth::permission_allowed(context.field_access(), "pos_session", "close")
    {
        return Err(ApiError::Forbidden(
            "linking closing discrepancies requires POS session write or close permission".into(),
        ));
    }
    let attachments = shared_attachment_store()
        .read()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?;
    let entry = shared_board_store()
        .write()
        .map_err(|_| ApiError::Unavailable("closing board storage unavailable".into()))?
        .link_discrepancy(
            context.organization_id(),
            req.company_id,
            context.actor_identity(),
            req.input,
            &attachments,
            now_epoch(),
        )?;
    Ok(private_json(json!({ "entry": entry })))
}

async fn post_append_revision(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(entry_id): Path<String>,
    Json(req): Json<AppendRevisionRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let context = source::context(&state, &headers, &cookies, req.company_id, false).await?;
    let needs_close = matches!(
        req.input.action,
        ClosingRevisionAction::Reconciled | ClosingRevisionAction::Closed
    );
    let allowed = if needs_close {
        stdb_auth::permission_allowed(context.field_access(), "pos_session", "close")
    } else {
        stdb_auth::permission_allowed(context.field_access(), "pos_session", "write")
            || stdb_auth::permission_allowed(context.field_access(), "pos_session", "close")
    };
    if !allowed {
        return Err(ApiError::Forbidden(
            "insufficient POS session permission for this closing revision".into(),
        ));
    }
    let attachments = shared_attachment_store()
        .read()
        .map_err(|_| ApiError::Unavailable("attachment review store unavailable".into()))?;
    let entry = shared_board_store()
        .write()
        .map_err(|_| ApiError::Unavailable("closing board storage unavailable".into()))?
        .append_revision(
            context.organization_id(),
            req.company_id,
            &entry_id,
            context.actor_identity(),
            req.input,
            &attachments,
            now_epoch(),
        )?;
    Ok(private_json(json!({ "entry": entry })))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/messaging/whatsapp/closing/board", get(get_closing_board))
        .route(
            "/messaging/whatsapp/closing/discrepancies",
            post(post_link_discrepancy),
        )
        .route(
            "/messaging/whatsapp/closing/discrepancies/:entry_id/revisions",
            post(post_append_revision),
        )
}
