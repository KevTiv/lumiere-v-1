use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{header::CACHE_CONTROL, HeaderName},
    routing::post,
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use stdb_auth::has_resource_read_permission;

use crate::{
    error::ApiError,
    file_extraction::{writeback_workbook, MAX_WORKBOOK_BYTES, MAX_WRITEBACK_REQUEST_BYTES},
    query_exec::resolve_sales_company_id,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackSource {
    pub(crate) name: String,
    pub(crate) sha256: String,
    pub(crate) content_base64: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackEdit {
    pub(crate) key: String,
    pub(crate) value: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) expected_previous: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackInput {
    pub(crate) source: WritebackSource,
    pub(crate) sheet_name: Option<String>,
    pub(crate) delimiter: Option<String>,
    pub(crate) match_header: String,
    pub(crate) value_header: String,
    pub(crate) updates: Vec<WritebackEdit>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackChange {
    pub(crate) coordinate: String,
    pub(crate) key: String,
    pub(crate) previous: String,
    pub(crate) value: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackResult {
    pub(crate) source_sha256: String,
    pub(crate) updated_sha256: String,
    pub(crate) content_base64: String,
    pub(crate) changes: Vec<WritebackChange>,
}

impl WritebackResult {
    pub(crate) fn bytes(&self) -> Result<Vec<u8>, ApiError> {
        STANDARD
            .decode(&self.content_base64)
            .ok()
            .filter(|bytes| !bytes.is_empty() && bytes.len() <= MAX_WORKBOOK_BYTES)
            .ok_or_else(invalid_result)
    }
}

fn invalid_result() -> ApiError {
    ApiError::Unavailable("Spreadsheet writeback returned an invalid result".into())
}

pub(crate) async fn prepare(input: &WritebackInput) -> Result<WritebackResult, ApiError> {
    if input.updates.is_empty() || input.updates.len() > 1_000 {
        return Err(ApiError::BadRequest(
            "Invalid spreadsheet update count".into(),
        ));
    }
    let source = STANDARD
        .decode(&input.source.content_base64)
        .ok()
        .filter(|bytes| !bytes.is_empty() && bytes.len() <= MAX_WORKBOOK_BYTES)
        .ok_or_else(|| ApiError::BadRequest("Invalid spreadsheet source bytes".into()))?;
    if hex::encode(Sha256::digest(&source)) != input.source.sha256 {
        return Err(ApiError::Conflict(
            "The selected spreadsheet version changed".into(),
        ));
    }
    let bytes = serde_json::to_vec(input).map_err(ApiError::internal)?;
    let output = match writeback_workbook(&bytes).await {
        Err(ApiError::BadRequest(message)) if message.ends_with("writeback_previous_changed") => {
            return Err(ApiError::Conflict(
                "A workbook output cell no longer matches the previously published value.".into(),
            ));
        }
        result => result?,
    };
    let result: WritebackResult = serde_json::from_slice(&output).map_err(|_| invalid_result())?;
    let requested: BTreeMap<_, _> = input
        .updates
        .iter()
        .map(|edit| (edit.key.as_str(), edit))
        .collect();
    let applied: BTreeSet<_> = result.changes.iter().map(|edit| &edit.key).collect();
    if result.source_sha256 != input.source.sha256
        || hex::encode(Sha256::digest(result.bytes()?)) != result.updated_sha256
        || applied.len() != requested.len()
        || result.changes.len() != input.updates.len()
        || result.changes.iter().any(|edit| {
            edit.coordinate.is_empty()
                || edit.coordinate.len() > 12
                || requested.get(edit.key.as_str()).is_none_or(|request| {
                    edit.value != request.value
                        || match &request.expected_previous {
                            Some(expected) => edit.previous != *expected,
                            None => !edit.previous.is_empty() && edit.previous != edit.value,
                        }
                })
        })
    {
        return Err(invalid_result());
    }
    Ok(result)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scope {
    company_id: u64,
}

async fn preview(
    State(state): State<Arc<AppState>>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Query(scope): Query<Scope>,
    Json(input): Json<WritebackInput>,
) -> Result<([(HeaderName, &'static str); 1], Json<WritebackResult>), ApiError> {
    if input
        .updates
        .iter()
        .any(|edit| edit.expected_previous.is_some())
    {
        return Err(ApiError::BadRequest(
            "Prior output values must come from a saved publication".into(),
        ));
    }
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    if !has_resource_read_permission(Some(context.field_access()), "sale-orders") {
        return Err(ApiError::Forbidden("Sales read permission required".into()));
    }
    resolve_sales_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(scope.company_id),
    )
    .await?;
    let result = prepare(&input).await?;
    context.require_current_placement(&state.organization_placements)?;
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(result)))
}

pub(crate) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/sales/spreadsheet-writeback", post(preview))
        .layer(DefaultBodyLimit::max(MAX_WRITEBACK_REQUEST_BYTES))
}
