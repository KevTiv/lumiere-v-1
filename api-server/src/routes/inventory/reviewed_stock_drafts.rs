//! A receipt identifies the exact reviewed draft, even after a lost response.
use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use stdb_auth::{has_resource_read_permission, identity_sql_literal};

use crate::commands::dispatch_session_reducer;
use crate::error::ApiError;
use crate::query_exec::{execute_authorized_resource_record, resolve_membership_company_id};
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::OrgSession;

const ACTION: &str = "create_reviewed_stock_draft";

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new().route(
        "/inventory/reviewed-stock-drafts/:company_id/:idempotency_key",
        get(lookup).post(create),
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Scope {
    organization_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Draft {
    organization_id: String,
    review: Value,
}

fn validate(organization: u64, supplied: &str, company: u64, key: &str) -> Result<(), ApiError> {
    if organization == 0 || organization.to_string() != supplied || company == 0 {
        return Err(ApiError::Forbidden("Stock draft scope mismatch".into()));
    }
    if key.len() != 36
        || !key.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_digit() || (b'a'..=b'f').contains(&b),
        })
    {
        return Err(ApiError::BadRequest(
            "Invalid stock draft request key".into(),
        ));
    }
    Ok(())
}

async fn lookup(
    State(state): State<Arc<AppState>>,
    Path((company, key)): Path<(u64, String)>,
    Query(query): Query<Scope>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
) -> Result<Json<Value>, ApiError> {
    validate(organization_id, &query.organization_id, company, &key)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company = resolve_membership_company_id(
        context.client(),
        organization_id,
        context.actor_identity(),
        Some(company),
        "Stock draft company scope mismatch",
    )
    .await?;
    read_receipt(&state, &context, company, &key)
        .await
        .map(Json)
}

fn command_error(error: ApiError) -> ApiError {
    match error {
        ApiError::Unprocessable(msg) if msg.contains("stock_review_stale") => {
            ApiError::Conflict("stock_review_stale".into())
        }
        ApiError::Unprocessable(msg) if msg.contains("stock_review_conflict") => {
            ApiError::Conflict("stock_review_conflict".into())
        }
        ApiError::Unprocessable(_) => ApiError::Unprocessable("stock_review_invalid".into()),
        other => other,
    }
}

async fn create(
    State(state): State<Arc<AppState>>,
    Path((company, key)): Path<(u64, String)>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(body): Json<Draft>,
) -> Result<Json<Value>, ApiError> {
    validate(organization_id, &body.organization_id, company, &key)?;
    let review = body.review.to_string();
    if !body.review.is_object() || review.len() > 8192 {
        return Err(ApiError::Unprocessable("stock_review_invalid".into()));
    }
    let context = dispatch_session_reducer(
        &state,
        &session,
        ACTION,
        json!([organization_id, company, key, review]),
    )
    .await
    .map_err(command_error)?;
    let receipt = read_receipt(&state, &context, company, &key).await?;
    if receipt.is_null() {
        return Err(ApiError::Unavailable("Stock draft receipt pending".into()));
    }
    Ok(Json(receipt))
}

fn decode_receipt(rows: &[Value]) -> Result<Option<(&'static str, &'static str, u64)>, ApiError> {
    let invalid = || ApiError::Internal("Unexpected stock draft receipt".into());
    let row = match rows {
        [] => return Ok(None),
        [row] => row,
        _ => return Err(invalid()),
    };
    let (kind, resource) = match row
        .get("result_table")
        .or_else(|| row.get("resultTable"))
        .and_then(Value::as_str)
    {
        Some("purchase_order") => ("purchase", "purchase-orders"),
        Some("stock_picking") => ("transfer", "stock-pickings"),
        _ => return Err(invalid()),
    };
    let value = row
        .get("result_id")
        .or_else(|| row.get("resultId"))
        .ok_or_else(invalid)?;
    let id = value
        .as_u64()
        .or_else(|| value.as_str()?.parse().ok())
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?;
    Ok(Some((kind, resource, id)))
}

async fn read_receipt(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
    key: &str,
) -> Result<Value, ApiError> {
    let org = context.organization_id();
    let actor =
        identity_sql_literal(context.actor_identity()).map_err(|_| ApiError::Unauthorized)?;
    context.require_current_placement(&state.organization_placements)?;
    // The receipt table is private. Limit this lookup to the authenticated creator,
    // then re-read the resulting record with their own current permissions.
    let rows = state.stdb.query_sql(&format!(
        "SELECT result_table, result_id FROM accounting_operation_receipt WHERE organization_id = {org} AND company_id = {company} AND action_kind = '{ACTION}' AND idempotency_key = '{key}' AND created_by = {actor}"
    )).await.map_err(ApiError::internal)?;
    let Some((kind, resource, id)) = decode_receipt(&rows)? else {
        return Ok(Value::Null);
    };
    let access = Some(context.field_access());
    if !has_resource_read_permission(access, resource)
        || execute_authorized_resource_record(context.client(), resource, org, company, id, access)
            .await?
            .is_none()
    {
        return Err(ApiError::Forbidden("Stock draft unavailable".into()));
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok(json!({
        "organizationId": org.to_string(), "companyId": company.to_string(),
        "idempotencyKey": key, "kind": kind, "id": id.to_string(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accepts_canonical_scope_and_request_key() {
        let key = "123e4567-e89b-12d3-a456-426614174000";
        assert!(validate(1, "1", 9, key).is_ok());
        for malformed in [
            key.to_uppercase(),
            key.replace('-', "0"),
            key.replace('e', "'"),
        ] {
            assert!(validate(1, "1", 9, &malformed).is_err());
        }
        assert!(validate(1, "2", 9, key).is_err());
        assert!(validate(1, "1", 0, key).is_err());
    }
    #[test]
    fn receipt_must_uniquely_identify_a_native_draft() {
        let record = json!({"result_table":"stock_picking","result_id":"18446744073709551615"});
        assert_eq!(
            decode_receipt(std::slice::from_ref(&record)).unwrap(),
            Some(("transfer", "stock-pickings", u64::MAX))
        );
        assert_eq!(
            decode_receipt(&[json!({"resultTable":"purchase_order","resultId":7})]).unwrap(),
            Some(("purchase", "purchase-orders", 7))
        );
        assert!(decode_receipt(&[record.clone(), record]).is_err());
        assert!(decode_receipt(&[json!({"result_table":"account_move","result_id":7})]).is_err());
        assert!(decode_receipt(&[json!({"result_table":"purchase_order","result_id":0})]).is_err());
        assert_eq!(decode_receipt(&[]).unwrap(), None);
    }
    #[test]
    fn a_lost_response_is_never_reported_as_stale() {
        assert!(matches!(
            command_error(ApiError::Unavailable("stock_review_stale".into())),
            ApiError::Unavailable(_)
        ));
        assert!(
            matches!(command_error(ApiError::Unprocessable("reducer failed: stock_review_stale".into())),ApiError::Conflict(reason) if reason=="stock_review_stale")
        );
    }
}
