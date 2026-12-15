//! Typed operation and compatibility reducer handlers.

use crate::commands::{
    authorize_reducer_company_scope, execute_reducer_call, named_command_args,
    session_operation_contract, session_reducer_contract, validate_reducer_scope,
};
use crate::error::ApiError;
use crate::session::{parse_stdb_identity_hex, resolve_api_session};
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::stdb_identity_hex_hint;
use axum::{
    extract::{Path, State},
    http::{header::AUTHORIZATION, HeaderMap},
    response::{IntoResponse, Response},
    Json,
};
use lumiere_auth_context::ORGANIZATION_HEADER;
use serde_json::Value;
use std::sync::Arc;

pub(crate) const EXPECTED_ACTOR_HEADER: &str = "x-lumiere-expected-actor";

/// An untyped reducer rejection and a malformed operation both use 422.
/// Only the latter is known to be validation without inspecting user-facing text.
#[derive(Debug)]
pub(crate) enum OperationError {
    Preflight(ApiError),
    Dispatch(ApiError),
}

impl From<ApiError> for OperationError {
    fn from(error: ApiError) -> Self {
        Self::Preflight(error)
    }
}

impl IntoResponse for OperationError {
    fn into_response(self) -> Response {
        let error = match self {
            Self::Dispatch(error @ ApiError::Unprocessable(_)) => return error.into_response(),
            Self::Preflight(error) | Self::Dispatch(error) => error,
        };
        let code = match &error {
            ApiError::Unauthorized | ApiError::Forbidden(_) => Some("permission_denied"),
            ApiError::BadRequest(_) | ApiError::Unprocessable(_) => Some("validation"),
            ApiError::Conflict(_) => Some("conflict"),
            ApiError::Gone(_) | ApiError::NotFound(_) => Some("not_found"),
            _ => None,
        };
        error.into_response_with_code(code)
    }
}

pub(crate) async fn post_operation(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    Path(operation): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, OperationError> {
    let operation_id = operation.clone();
    match post_operation_inner(state, headers, cookies, operation, body).await {
        Ok(response) => {
            tracing::info!(operation = %operation_id, outcome = "success", "typed operation completed");
            Ok(response)
        }
        Err(error) => {
            tracing::info!(operation = %operation_id, outcome = "error", "typed operation rejected");
            Err(error)
        }
    }
}

async fn post_operation_inner(
    state: Arc<AppState>,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    operation: String,
    body: Value,
) -> Result<Json<Value>, OperationError> {
    let auth = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok());
    let id_hint = stdb_identity_hex_hint(&headers, &cookies);
    let cookie_tok = cookies.get("stdb_token").map(|c| c.value().to_string());
    let session = resolve_api_session(&state, auth, cookie_tok.as_deref(), id_hint.as_deref())
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let contract = session_operation_contract(&operation)?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        &session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let organization_id = context.organization_id();
    require_command_account(
        &headers,
        contract.name,
        organization_id,
        context.actor_identity(),
    )?;
    if !body.is_object() {
        return Err(ApiError::Unprocessable("Operation body must be a named object".into()).into());
    }
    let args = named_command_args(contract, body, organization_id)?;
    let company_scope = validate_reducer_scope(contract, &args, organization_id)?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;

    let correlation_id = context.correlation_id().to_string();
    let index_target = crate::ai_index_queue::indexable_target(contract, &args);
    let formality = if matches!(contract.name, "change_formality" | "change_formality_rule") {
        require_expected_account(&headers, organization_id, context.actor_identity())?;
        let company = args
            .get(1)
            .and_then(Value::as_u64)
            .ok_or_else(|| ApiError::BadRequest("Company required".into()))?;
        let request = args
            .get(4)
            .and_then(Value::as_str)
            .ok_or_else(|| ApiError::BadRequest("Request ID required".into()))?;
        Some((company, request.to_owned()))
    } else {
        None
    };
    let mut response = execute_reducer_call(&context, contract, args)
        .await
        .map_err(|err| match err {
            ApiError::Unprocessable(ref message)
                if formality.is_some() && message.contains("Conflict:") =>
            {
                OperationError::Dispatch(ApiError::Conflict(
                    "Duty changed. Reload and review before retrying.".into(),
                ))
            }
            _ => OperationError::Dispatch(err),
        })?;
    if let Some((company, request)) = formality {
        response.0["outcome"] = if contract.name == "change_formality_rule" {
            crate::document_blobs::publications::formalities::rule_result(
                &state, &session, company, &request,
            )
            .await
            .map_err(OperationError::Dispatch)?
        } else {
            crate::document_blobs::publications::formalities::result(
                &state, &session, company, &request,
            )
            .await
            .map_err(OperationError::Dispatch)?
        };
    }
    if let Some(target) = index_target {
        enqueue_ai_index_job(&context, target).await;
    }
    attach_operation_receipt(
        response,
        contract.contract_operation_id,
        correlation_id.as_str(),
    )
    .map_err(OperationError::Dispatch)
}

/// Queue the committed record for actor-authorized AI indexing. Strictly best
/// effort: a queue or scope failure is logged and never fails the ERP write.
async fn enqueue_ai_index_job(
    context: &TrustedOperationContext,
    target: crate::ai_index_queue::IndexTarget,
) {
    let organization_id = context.organization_id();
    let company_id = match target.company_id {
        Some(company_id) => Ok(company_id),
        None => crate::query_exec::resolve_membership_company_id(
            context.client(),
            organization_id,
            context.actor_identity(),
            None,
            "AI indexing company scope mismatch",
        )
        .await
        .map_err(|_| ()),
    };
    let queued = match (company_id, crate::cold_tier::pg_pool::shared_pool()) {
        (Ok(company_id), Some(pool)) => crate::ai_index_queue::enqueue(
            pool,
            organization_id,
            company_id,
            context.actor_identity(),
            &target,
        )
        .await
        .map_err(|_| ()),
        _ => Err(()),
    };
    if queued.is_err() {
        tracing::warn!(
            organization_id,
            resource_kind = target.kind,
            "AI index job was not queued; the ERP write is unaffected"
        );
    }
}

/// This optional precondition can only narrow the authenticated session scope.
/// A session that changes organization after preflight must not redirect a write.
fn require_expected_organization(
    headers: &HeaderMap,
    organization_id: u64,
) -> Result<(), ApiError> {
    let mut values = headers.get_all(ORGANIZATION_HEADER).iter();
    let Some(value) = values.next() else {
        return Ok(());
    };
    let invalid = || {
        ApiError::Unprocessable(format!(
            "{ORGANIZATION_HEADER} must contain one positive organization ID"
        ))
    };
    if values.next().is_some() {
        return Err(invalid());
    }
    let expected = value
        .to_str()
        .ok()
        .filter(|value| !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_digit()))
        .and_then(|value| value.parse::<u64>().ok())
        .filter(|id| *id > 0)
        .ok_or_else(invalid)?;
    if expected != organization_id {
        return Err(ApiError::Forbidden(
            "requested organization does not match the authenticated session".into(),
        ));
    }
    Ok(())
}

fn warehouse_observation(reducer: &str) -> bool {
    use stdb_client::reducer_names::{
        APPLY_WAREHOUSE_SYNC_INTENT, CREATE_WAREHOUSE_SYNC_INTENT, FAIL_WAREHOUSE_SYNC_INTENT,
    };
    reducer == CREATE_WAREHOUSE_SYNC_INTENT.as_str()
        || reducer == APPLY_WAREHOUSE_SYNC_INTENT.as_str()
        || reducer == FAIL_WAREHOUSE_SYNC_INTENT.as_str()
}

/// Existing interactive commands may carry only the organization precondition.
/// Queued observations opt in by supplying the expected actor and must bind both.
fn require_command_account(
    headers: &HeaderMap,
    reducer: &str,
    organization_id: u64,
    actor: &str,
) -> Result<(), ApiError> {
    if warehouse_observation(reducer) && headers.contains_key(EXPECTED_ACTOR_HEADER) {
        return require_expected_account(headers, organization_id, actor);
    }
    require_expected_organization(headers, organization_id)
}

/// Caller-supplied expectations can narrow, never grant, server scope. Receipt
/// reads must enforce both before a missing row can mean "safe to submit".
pub(super) fn require_expected_account(
    headers: &HeaderMap,
    organization_id: u64,
    actor: &str,
) -> Result<(), ApiError> {
    let mismatch = || ApiError::Conflict("Warehouse observation account changed".into());
    let mut actors = headers.get_all(EXPECTED_ACTOR_HEADER).iter();
    let expected = actors
        .next()
        .and_then(|value| value.to_str().ok())
        .and_then(parse_stdb_identity_hex);
    if actors.next().is_some()
        || expected.as_deref() != Some(actor)
        || !headers.contains_key(ORGANIZATION_HEADER)
    {
        return Err(mismatch());
    }
    require_expected_organization(headers, organization_id).map_err(|_| mismatch())
}

fn attach_operation_receipt(
    mut response: Json<Value>,
    operation_id: &str,
    correlation_id: &str,
) -> Result<Json<Value>, ApiError> {
    let object = response.0.as_object_mut().ok_or_else(|| {
        ApiError::Internal("trusted operation acknowledgement must be a JSON object".into())
    })?;
    object.insert(
        "operationId".to_string(),
        Value::String(operation_id.to_string()),
    );
    object.insert(
        "correlationId".to_string(),
        Value::String(correlation_id.to_string()),
    );
    Ok(response)
}

pub(crate) async fn post_compat_reducer(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: tower_cookies::Cookies,
    Path(reducer): Path<String>,
    Json(body): Json<Value>,
) -> Result<Json<Value>, ApiError> {
    let auth = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok());
    let id_hint = stdb_identity_hex_hint(&headers, &cookies);
    let cookie_tok = cookies.get("stdb_token").map(|c| c.value().to_string());
    let session = resolve_api_session(&state, auth, cookie_tok.as_deref(), id_hint.as_deref())
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let contract = session_reducer_contract(&reducer)?;
    if matches!(contract.name, "change_formality" | "change_formality_rule") {
        return Err(ApiError::Forbidden(
            "Use the named formalities command".into(),
        ));
    }
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        &session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    if warehouse_observation(contract.name) {
        require_command_account(
            &headers,
            contract.name,
            context.organization_id(),
            context.actor_identity(),
        )?;
    }
    let args = body.as_array().cloned().ok_or_else(|| {
        ApiError::Unprocessable(
            "Compatibility reducer body must be a positional argument array".into(),
        )
    })?;
    let organization_id = context.organization_id();
    let company_scope = validate_reducer_scope(contract, &args, organization_id)?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let index_target = crate::ai_index_queue::indexable_target(contract, &args);
    let response = execute_reducer_call(&context, contract, args).await?;
    if let Some(target) = index_target {
        enqueue_ai_index_job(&context, target).await;
    }
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::to_bytes,
        http::{HeaderValue, StatusCode},
    };
    use serde_json::json;

    #[tokio::test]
    async fn operation_codes_preserve_legacy_rejections_and_redaction() {
        let rejected = || ApiError::Unprocessable("Picking already validated".into());
        for (error, status, expected) in [
            (
                OperationError::from(rejected()),
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({"code": "validation", "error": "Picking already validated"}),
            ),
            (
                OperationError::Dispatch(rejected()),
                StatusCode::UNPROCESSABLE_ENTITY,
                json!({"error": "Picking already validated"}),
            ),
            (
                OperationError::Dispatch(ApiError::Forbidden("Refusé".into())),
                StatusCode::FORBIDDEN,
                json!({"code": "permission_denied", "error": "Refusé"}),
            ),
            (
                OperationError::from(ApiError::Conflict("Verouderd".into())),
                StatusCode::CONFLICT,
                json!({"code": "conflict", "error": "Verouderd"}),
            ),
            (
                OperationError::Dispatch(ApiError::Internal("private details".into())),
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({"error": "Internal server error"}),
            ),
        ] {
            let response = error.into_response();
            assert_eq!(response.status(), status);
            let bytes = to_bytes(response.into_body(), 1024).await.unwrap();
            assert_eq!(serde_json::from_slice::<Value>(&bytes).unwrap(), expected);
        }
    }

    fn organization_header(value: &str) -> HeaderMap {
        let mut headers = HeaderMap::new();
        headers.insert(
            ORGANIZATION_HEADER,
            HeaderValue::from_str(value).expect("test organization header"),
        );
        headers
    }

    #[test]
    fn typed_operation_accepts_absent_or_matching_organization_precondition() {
        assert!(require_expected_organization(&HeaderMap::new(), 7).is_ok());
        assert!(require_expected_organization(&organization_header("7"), 7).is_ok());
        assert!(require_expected_organization(
            &organization_header(&u64::MAX.to_string()),
            u64::MAX
        )
        .is_ok());
    }

    #[test]
    fn typed_operation_rejects_a_session_organization_change() {
        let error = require_expected_organization(&organization_header("7"), 8)
            .expect_err("preflight organization must match the current session");
        assert_eq!(error.into_response().status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn typed_operation_rejects_malformed_organization_preconditions() {
        for value in [
            "",
            "0",
            "-7",
            "+7",
            "7.0",
            "7, 7",
            " 7 ",
            "18446744073709551616",
        ] {
            let error = require_expected_organization(&organization_header(value), 7)
                .expect_err("organization precondition must be a positive u64");
            assert_eq!(
                error.into_response().status(),
                StatusCode::UNPROCESSABLE_ENTITY,
                "header value: {value:?}"
            );
        }
        let mut headers = HeaderMap::new();
        headers.insert(
            ORGANIZATION_HEADER,
            HeaderValue::from_bytes(b"\xff").expect("opaque header value"),
        );
        let error = require_expected_organization(&headers, 7)
            .expect_err("non-text organization precondition must fail closed");
        assert_eq!(
            error.into_response().status(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }

    #[test]
    fn typed_operation_rejects_duplicate_organization_preconditions() {
        for second in ["7", "8"] {
            let mut headers = organization_header("7");
            headers.append(ORGANIZATION_HEADER, HeaderValue::from_static(second));
            let error = require_expected_organization(&headers, 7)
                .expect_err("duplicate scope preconditions must fail closed");
            assert_eq!(
                error.into_response().status(),
                StatusCode::UNPROCESSABLE_ENTITY
            );
        }
    }

    #[test]
    fn queued_warehouse_commands_cannot_cross_accounts() {
        let actor = "ab".repeat(32);
        for command in [
            "create_warehouse_sync_intent",
            "apply_warehouse_sync_intent",
            "fail_warehouse_sync_intent",
        ] {
            let mut headers = organization_header("7");
            require_command_account(&headers, command, 7, &actor).unwrap();
            headers.insert(
                EXPECTED_ACTOR_HEADER,
                HeaderValue::from_str(&actor).unwrap(),
            );
            require_command_account(&headers, command, 7, &actor).unwrap();
            assert!(require_command_account(&headers, command, 8, &actor).is_err());
            assert!(require_command_account(&headers, command, 7, &"cd".repeat(32)).is_err());
            headers.append(
                EXPECTED_ACTOR_HEADER,
                HeaderValue::from_str(&actor).unwrap(),
            );
            assert!(require_command_account(&headers, command, 7, &actor).is_err());
            headers.remove(ORGANIZATION_HEADER);
            headers.insert(
                EXPECTED_ACTOR_HEADER,
                HeaderValue::from_str(&actor).unwrap(),
            );
            assert!(require_command_account(&headers, command, 7, &actor).is_err());
        }
    }

    #[test]
    fn typed_operation_receipt_preserves_ack_and_adds_server_metadata() {
        let receipt = attach_operation_receipt(
            Json(json!({ "ok": true })),
            "erp.convert_opportunity_to_sale_order",
            "corr-test-1",
        )
        .expect("receipt");

        assert_eq!(
            receipt.0,
            json!({
                "ok": true,
                "operationId": "erp.convert_opportunity_to_sale_order",
                "correlationId": "corr-test-1"
            })
        );
    }

    #[test]
    fn typed_operation_receipt_rejects_non_object_acknowledgement() {
        let error = attach_operation_receipt(
            Json(Value::Null),
            "erp.convert_opportunity_to_sale_order",
            "corr-test-2",
        )
        .expect_err("non-object acknowledgement must fail closed");

        assert!(matches!(error, ApiError::Internal(_)));
    }
}
