//! Missing daily store/till report detection and reviewed follow-up generation.
//! Follow-ups are strictly previewed drafts bound to accountable staff; they are
//! never auto-sent without explicit operator confirmation.
use std::{collections::BTreeMap, sync::Arc};

use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue},
    routing::post,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tower_cookies::Cookies;

use super::{
    operator::source,
    outbound::{
        meta,
        policy::{
            validate_template_parameters, PermittedRecipients, TemplateParamKind, TemplateSlotSpec,
        },
    },
};
use crate::{error::ApiError, state::AppState};

pub(crate) const MISSING_REPORT_TEMPLATE_BODY: &str =
    "Daily closing reminder: {{1}} ({{2}}) report for {{3}} is overdue. Please submit counted cash.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ReportSourceChannel {
    WhatsappDirect,
    WhatsappGroup,
    WhatsappExport,
    Manual,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ExpectedReportSchedule {
    pub store_id: String,
    pub store_name: String,
    pub till_id: String,
    pub till_label: String,
    pub business_date: String,
    pub cutoff_epoch_seconds: u64,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub accountable_phone_e164: String,
    pub whatsapp_opted_in: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReceivedStoreReport {
    pub report_id: String,
    pub source_channel: ReportSourceChannel,
    pub store_id: String,
    pub till_id: String,
    pub business_date: String,
    pub received_epoch_seconds: u64,
    pub counted_minor: i64,
    pub currency_code: String,
    pub source_message_id: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ScheduleComplianceState {
    Missing,
    Late,
    OnTime,
    PendingCutoff,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MissingReportItem {
    pub store_id: String,
    pub store_name: String,
    pub till_id: String,
    pub till_label: String,
    pub business_date: String,
    pub cutoff_epoch_seconds: u64,
    pub overdue_seconds: u64,
    pub status: ScheduleComplianceState,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub accountable_phone_e164: String,
    pub whatsapp_opted_in: bool,
    pub permitted_recipient: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ReviewedFollowUpDraft {
    pub followup_key: String,
    pub store_id: String,
    pub till_id: String,
    pub business_date: String,
    pub accountable_staff_id: String,
    pub accountable_staff_name: String,
    pub recipient_e164: String,
    pub template_name: String,
    pub template_parameters: Vec<String>,
    pub rendered_preview: String,
    pub can_dispatch_whatsapp: bool,
    pub block_reason: Option<String>,
    pub requires_operator_review: bool,
}

pub(crate) fn missing_report_template_slots() -> Vec<TemplateSlotSpec> {
    vec![
        TemplateSlotSpec {
            name: "store_name".into(),
            kind: TemplateParamKind::Text,
            max_len: 80,
        },
        TemplateSlotSpec {
            name: "till_label".into(),
            kind: TemplateParamKind::Identifier,
            max_len: 40,
        },
        TemplateSlotSpec {
            name: "business_date".into(),
            kind: TemplateParamKind::IsoDate,
            max_len: 10,
        },
    ]
}

/// Detect missing daily store/till reports against the expected reporting schedule.
pub(crate) fn detect_missing_reports(
    schedules: &[ExpectedReportSchedule],
    received: &[ReceivedStoreReport],
    permitted: &PermittedRecipients,
    now_epoch_seconds: u64,
) -> Vec<MissingReportItem> {
    let mut by_slot: BTreeMap<(&str, &str, &str), u64> = BTreeMap::new();
    for report in received {
        let key = (
            report.store_id.as_str(),
            report.till_id.as_str(),
            report.business_date.as_str(),
        );
        by_slot
            .entry(key)
            .and_modify(|earliest| *earliest = (*earliest).min(report.received_epoch_seconds))
            .or_insert(report.received_epoch_seconds);
    }

    let mut missing = Vec::new();
    for schedule in schedules {
        let key = (
            schedule.store_id.as_str(),
            schedule.till_id.as_str(),
            schedule.business_date.as_str(),
        );
        if by_slot.contains_key(&key) {
            continue;
        }
        if now_epoch_seconds <= schedule.cutoff_epoch_seconds {
            continue;
        }
        let overdue_seconds = now_epoch_seconds.saturating_sub(schedule.cutoff_epoch_seconds);
        missing.push(MissingReportItem {
            store_id: schedule.store_id.clone(),
            store_name: schedule.store_name.clone(),
            till_id: schedule.till_id.clone(),
            till_label: schedule.till_label.clone(),
            business_date: schedule.business_date.clone(),
            cutoff_epoch_seconds: schedule.cutoff_epoch_seconds,
            overdue_seconds,
            status: ScheduleComplianceState::Missing,
            accountable_staff_id: schedule.accountable_staff_id.clone(),
            accountable_staff_name: schedule.accountable_staff_name.clone(),
            accountable_phone_e164: schedule.accountable_phone_e164.clone(),
            whatsapp_opted_in: schedule.whatsapp_opted_in,
            permitted_recipient: permitted.allows(&schedule.accountable_phone_e164),
        });
    }

    missing.sort_by(|left, right| {
        right
            .overdue_seconds
            .cmp(&left.overdue_seconds)
            .then_with(|| left.store_id.cmp(&right.store_id))
            .then_with(|| left.till_id.cmp(&right.till_id))
    });
    missing
}

/// Generate reviewed follow-up drafts (never auto-sent) with validated structured parameters.
pub(crate) fn build_reviewed_followup_drafts(
    missing: &[MissingReportItem],
    template_name: &str,
) -> Result<Vec<ReviewedFollowUpDraft>, ApiError> {
    if template_name.trim().is_empty() || template_name.len() > 120 {
        return Err(ApiError::BadRequest(
            "invalid follow-up template name".into(),
        ));
    }
    let slots = missing_report_template_slots();
    let mut drafts = Vec::with_capacity(missing.len());

    for item in missing {
        let params = vec![
            item.store_name.trim().to_owned(),
            item.till_label.trim().to_owned(),
            item.business_date.trim().to_owned(),
        ];
        validate_template_parameters(&slots, &params)
            .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
        let rendered = meta::render(MISSING_REPORT_TEMPLATE_BODY, &params)
            .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
        let (can_dispatch_whatsapp, block_reason) = if !item.whatsapp_opted_in {
            (false, Some("staff_not_opted_in".into()))
        } else if !item.permitted_recipient {
            (false, Some("recipient_not_in_permitted_allowlist".into()))
        } else {
            (true, None)
        };
        drafts.push(ReviewedFollowUpDraft {
            followup_key: format!("{}:{}:{}", item.business_date, item.store_id, item.till_id),
            store_id: item.store_id.clone(),
            till_id: item.till_id.clone(),
            business_date: item.business_date.clone(),
            accountable_staff_id: item.accountable_staff_id.clone(),
            accountable_staff_name: item.accountable_staff_name.clone(),
            recipient_e164: item.accountable_phone_e164.clone(),
            template_name: template_name.trim().to_owned(),
            template_parameters: params,
            rendered_preview: rendered,
            can_dispatch_whatsapp,
            block_reason,
            requires_operator_review: true,
        });
    }

    Ok(drafts)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MissingReportsRequest {
    company_id: u64,
    now_epoch_seconds: Option<u64>,
    #[serde(default = "default_template_name")]
    template_name: String,
    schedules: Vec<ExpectedReportSchedule>,
    received: Vec<ReceivedStoreReport>,
}

fn default_template_name() -> String {
    "daily_closing_report_reminder".into()
}

async fn evaluate_missing_reports(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<MissingReportsRequest>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let _context = source::context(&state, &headers, &cookies, req.company_id, false).await?;
    if req.schedules.len() > 500 || req.received.len() > 2000 {
        return Err(ApiError::BadRequest(
            "schedule or report batch exceeds limit".into(),
        ));
    }
    let permitted = PermittedRecipients::from_env().map_err(|_| {
        ApiError::Unavailable("WhatsApp permitted recipient policy is invalid".into())
    })?;
    let now = req
        .now_epoch_seconds
        .unwrap_or_else(|| chrono::Utc::now().timestamp().max(0) as u64);
    let missing = detect_missing_reports(&req.schedules, &req.received, &permitted, now);
    let followups = build_reviewed_followup_drafts(&missing, &req.template_name)?;
    let mut response_headers = HeaderMap::new();
    response_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok((
        response_headers,
        Json(json!({
            "missingCount": missing.len(),
            "missingReports": missing,
            "reviewedFollowUps": followups,
            "autoSent": false,
        })),
    ))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new().route(
        "/messaging/whatsapp/closing/missing-reports",
        post(evaluate_missing_reports),
    )
}
