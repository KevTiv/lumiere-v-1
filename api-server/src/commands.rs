//! Session command contracts, argument normalization, and scoped reducer calls.

use crate::error::ApiError;
use crate::organization_placement::{OrganizationPlacementResolver, PlacementGeneration};
use crate::query_exec::authorize_membership_company_ids;
use crate::session::{normalize_identity_hex_for_sql, ApiSession};
use crate::state::AppState;
use crate::trusted_context::{opaque_correlation_id, TrustedOperationContext};
use axum::Json;
use serde_json::{json, Value};
use stdb_client::{
    Exposure, ReducerCall, ReducerContract, ScalarKind, StdbClient, StdbClientError,
};

pub(crate) mod symbolic_reports;

/// Narrow server-owned authorities for routes that cannot run as an ordinary
/// organization session. Each variant has an explicit reducer allowlist.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum InternalRouteAuthority {
    InvitationCreation,
    InvitationAcceptance,
    PasswordRecovery,
    PlatformProfileProjection,
    ProviderWebhook,
    PaymentProviderWebhook,
}

impl InternalRouteAuthority {
    fn permits(self, reducer: &str) -> bool {
        match self {
            Self::InvitationCreation => reducer == "create_user_invite",
            Self::InvitationAcceptance => matches!(
                reducer,
                "add_org_member"
                    | "bind_user_credential"
                    | "bind_user_profile"
                    | "mark_invite_accepted"
                    | "accept_user_invite"
            ),
            Self::PasswordRecovery => matches!(
                reducer,
                "bind_password_reset_token" | "mark_password_reset_token_projection_used"
            ),
            Self::PlatformProfileProjection => reducer == "project_user_profile",
            Self::ProviderWebhook => matches!(
                reducer,
                "receive_crm_provider_message" | "record_crm_provider_delivery"
            ),
            Self::PaymentProviderWebhook => matches!(
                reducer,
                "record_payment_collection_intent_submission"
                    | "record_payment_provider_verification"
                    | "record_payment_provider_health"
            ),
        }
    }
}

pub(crate) fn session_reducer_contract(
    reducer: &str,
) -> Result<&'static ReducerContract, ApiError> {
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden(format!(
            "Reducer '{reducer}' is not exposed by the module contract"
        ))
    })?;
    if contract.exposure != Exposure::Session {
        return Err(ApiError::Forbidden(format!(
            "Reducer '{reducer}' is not session-exposed"
        )));
    }
    Ok(contract)
}

pub(crate) fn session_operation_contract(
    operation_id: &str,
) -> Result<&'static ReducerContract, ApiError> {
    let contract =
        stdb_client::reducer_contract_by_operation_id(operation_id).ok_or_else(|| {
            ApiError::Forbidden(format!(
                "Operation '{operation_id}' is not exposed by the module contract"
            ))
        })?;
    if contract.exposure != Exposure::Session {
        return Err(ApiError::Forbidden(format!(
            "Operation '{operation_id}' is not session-exposed"
        )));
    }
    Ok(contract)
}

pub(crate) fn named_command_args(
    contract: &'static ReducerContract,
    body: Value,
    organization_id: u64,
) -> Result<Vec<Value>, ApiError> {
    let mut fields = body
        .as_object()
        .cloned()
        .ok_or_else(|| ApiError::Unprocessable("Command body must be a JSON object".into()))?;
    let mut args = Vec::with_capacity(contract.params.len());

    for (position, parameter) in contract.params.iter().enumerate() {
        if Some(position) == contract.organization_position {
            args.push(json!(organization_id));
            continue;
        }
        let camel_name = snake_to_lower_camel(parameter.name);
        let snake_value = fields.remove(parameter.name);
        let camel_value = (camel_name != parameter.name)
            .then(|| fields.remove(&camel_name))
            .flatten();
        if snake_value.is_some() && camel_value.is_some() {
            return Err(ApiError::Unprocessable(format!(
                "Reducer '{}' received both '{}' and '{}'",
                contract.name, parameter.name, camel_name
            )));
        }
        let value = snake_value.or(camel_value).ok_or_else(|| {
            ApiError::Unprocessable(format!(
                "Reducer '{}' requires named field '{}'",
                contract.name, camel_name
            ))
        })?;
        args.push(value);
    }

    if !fields.is_empty() {
        let mut names: Vec<_> = fields.keys().cloned().collect();
        names.sort();
        return Err(ApiError::Unprocessable(format!(
            "Reducer '{}' received unknown or server-owned fields: {}",
            contract.name,
            names.join(", ")
        )));
    }
    Ok(args)
}

fn snake_to_lower_camel(name: &str) -> String {
    let mut result = String::with_capacity(name.len());
    let mut uppercase_next = false;
    for character in name.chars() {
        if character == '_' {
            uppercase_next = true;
        } else if uppercase_next {
            result.extend(character.to_uppercase());
            uppercase_next = false;
        } else {
            result.push(character);
        }
    }
    result
}

fn require_platform_configuration_authority(
    reducer: &str,
    is_superuser: bool,
) -> Result<(), ApiError> {
    if matches!(
        reducer,
        "register_ai_platform_template" | "set_ai_platform_default" | "publish_ai_platform_skill"
    ) && !is_superuser
    {
        return Err(ApiError::Forbidden(
            "Platform administrator required".into(),
        ));
    }
    Ok(())
}

pub(crate) async fn execute_reducer_call(
    context: &TrustedOperationContext,
    contract: &'static ReducerContract,
    args: Vec<Value>,
) -> Result<Json<Value>, ApiError> {
    context.ensure_contract(contract)?;
    require_platform_configuration_authority(contract.name, context.field_access().is_superuser)?;
    let organization_id = context.organization_id();
    let company_ids = validate_reducer_scope(contract, &args, organization_id)?;
    context.require_company_scope(&company_ids)?;
    execute_authorized_reducer_call(context, contract, args).await
}

/// Shared transport for boundaries that already resolved and checked company
/// scope. Generic operations derive it from the contract; fixed private routes
/// bind their typed company intent explicitly before reaching this function.
async fn execute_authorized_reducer_call(
    context: &TrustedOperationContext,
    contract: &'static ReducerContract,
    args: Vec<Value>,
) -> Result<Json<Value>, ApiError> {
    context.ensure_contract(contract)?;
    let organization_id = context.organization_id();
    tracing::info!(
        operation_id = contract.contract_operation_id,
        correlation_id = context.correlation_id(),
        organization_id,
        actor_identity = context.actor_identity(),
        "dispatching trusted reducer operation"
    );
    let call = ReducerCall::from_name(contract.name, Value::Array(args))
        .map_err(|error| ApiError::Unprocessable(error.to_string()))?;
    context
        .client()
        .call_reducer(call)
        .await
        .map_err(map_reducer_error)?;

    Ok(Json(json!({ "ok": true })))
}

/// Resolve a handwritten session route through the same generated reducer
/// contract, tenant-scope checks, and trusted context used by `/operations`.
///
/// The returned context lets a route perform a follow-up read without
/// reconstructing authority or retaining a raw session token.
pub(crate) async fn dispatch_session_reducer(
    state: &AppState,
    session: &ApiSession,
    reducer: &str,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = session_reducer_contract(reducer)?;
    dispatch_scoped_command(state, session, contract, args).await
}

// Reviewed changesets must never open these reducers to generic ERP commands.
// Reject incomplete releases, including any drift in argument names or order.
fn changeset_contract(reducer: &str) -> Option<&'static ReducerContract> {
    let (operation, tail): (&str, &[&str]) = match reducer {
        "assign_import_sku" => ("erp.assign_import_sku", &["idempotency_key", "review_json"]),
        "amend_reviewed_import_draft" => ("erp.amend_reviewed_import_draft", &["request_json"]),
        _ => return None,
    };
    let contract = stdb_client::reducer_contract(reducer)?;
    (contract.name == reducer
        && contract.contract_operation_id == operation
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.company_position == Some(1)
        && contract.params.len() == 2 + tail.len()
        && contract.params[0].name == "organization_id"
        && contract.params[0].kind == ScalarKind::UnsignedInteger
        && contract.params[1].name == "company_id"
        && contract.params[1].kind == ScalarKind::UnsignedInteger
        && contract.params[2..]
            .iter()
            .zip(tail)
            .all(|(param, name)| param.name == *name && param.kind == ScalarKind::String))
    .then_some(contract)
}

pub(crate) fn changeset_mutation_available(reducer: &str) -> bool {
    changeset_contract(reducer).is_some()
}

pub(crate) async fn dispatch_changeset_mutation(
    state: &AppState,
    session: &ApiSession,
    reducer: &str,
    args: Value,
) -> Result<(), ApiError> {
    let contract = changeset_contract(reducer)
        .ok_or_else(|| ApiError::Forbidden("Reviewed command unavailable".into()))?;
    dispatch_scoped_command(state, session, contract, args).await?;
    Ok(())
}

async fn dispatch_scoped_command(
    state: &AppState,
    session: &ApiSession,
    contract: &'static ReducerContract,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("trusted route reducer arguments must be an array".into())
    })?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

pub(crate) fn skill_certification_request_contract() -> Result<&'static ReducerContract, ApiError> {
    const REDUCER: &str = "request_ai_skill_certification";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Forbidden("certification request reducer is absent from the contract".into())
    })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger, None),
        (
            "params",
            ScalarKind::Composite,
            Some("RequestAiSkillCertificationParams"),
        ),
    ];
    if contract.name != REDUCER
        || contract.contract_operation_id != "erp.request_ai_skill_certification"
        || contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position.is_some()
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind, target))| {
                actual.name == name && actual.kind == kind && actual.ref_target == target
            })
    {
        return Err(ApiError::Forbidden(
            "certification request must retain its fixed denied contract".into(),
        ));
    }
    Ok(contract)
}

fn ai_skill_certification_request_args(
    organization_id: u64,
    company_id: u64,
    skill_version_id: u64,
    fixture_id: u64,
    idempotency_key: &str,
) -> Vec<Value> {
    vec![
        json!(organization_id),
        json!({
            "company_id": company_id,
            "skill_version_id": skill_version_id,
            "fixture_id": fixture_id,
            "idempotency_key": idempotency_key,
        }),
    ]
}

/// Admit only a draft test request from the protected certification route.
/// Claim/completion reducers stay private; membership is checked with the
/// session credential before the module derives the requester from ctx.sender().
pub(crate) async fn dispatch_ai_skill_certification_request(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    skill_version_id: u64,
    fixture_id: u64,
    idempotency_key: &str,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = skill_certification_request_contract()?;
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let args = ai_skill_certification_request_args(
        context.organization_id(),
        company_id,
        skill_version_id,
        fixture_id,
        idempotency_key,
    );
    let _ = validate_reducer_scope(contract, &args, context.organization_id())?;
    // The denied contract has a composite company intent, not a top-level
    // company parameter. Bind that exact intent explicitly at this boundary.
    let company_scope = authorize_reducer_company_scope(&context, vec![company_id]).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_company_scope(&[company_id])?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_authorized_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Denied operations that a reviewed route runs as the signed-in user. They
/// must never be reachable through the generic session command surface.
fn fixed_denied_params_contract(
    reducer: &str,
    params_type: &str,
) -> Result<&'static ReducerContract, ApiError> {
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden(format!("Reducer '{reducer}' is absent from the contract"))
    })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger, None),
        ("params", ScalarKind::Composite, Some(params_type)),
    ];
    if contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position.is_some()
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind, target))| {
                actual.name == name && actual.kind == kind && actual.ref_target == target
            })
    {
        return Err(ApiError::Forbidden(format!(
            "operation '{reducer}' must retain its fixed denied contract"
        )));
    }
    Ok(contract)
}

/// Mobile-money route operations.
fn payment_provider_session_contract(reducer: &str) -> Result<&'static ReducerContract, ApiError> {
    let params_type = match reducer {
        "upsert_payment_provider_connection" => "UpsertPaymentProviderConnectionParams",
        "register_payment_provider_principal" => "RegisterPaymentProviderPrincipalParams",
        "create_payment_collection_intent" => "CreatePaymentCollectionIntentParams",
        "materialize_payment_collection_intent" => "MaterializePaymentCollectionIntentParams",
        _ => {
            return Err(ApiError::Forbidden(format!(
                "Reducer '{reducer}' is not a mobile-money operation"
            )))
        }
    };
    fixed_denied_params_contract(reducer, params_type)
}

/// The module still checks the user's permissions and records them in the
/// audit. The denied contracts carry no top-level company; the route's company
/// is authorized against the user's membership here.
async fn dispatch_fixed_denied_command(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    contract: &'static ReducerContract,
    params: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let args = vec![json!(context.organization_id()), params];
    let _ = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, vec![company_id]).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_company_scope(&[company_id])?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_authorized_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Dispatch one reviewed mobile-money operation as the session actor.
pub(crate) async fn dispatch_payment_provider_command(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    reducer: &'static str,
    params: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = payment_provider_session_contract(reducer)?;
    dispatch_fixed_denied_command(state, session, company_id, contract, params).await
}

/// Link a WhatsApp sender to `executor_identity`, which the route must read
/// from the server credential and never from the request.
pub(crate) async fn dispatch_crm_provider_principal_registration(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    provider_account_id: u64,
    executor_identity: &str,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = fixed_denied_params_contract(
        "register_crm_provider_principal",
        "RegisterCrmProviderPrincipalParams",
    )?;
    let executor = executor_identity.trim().trim_start_matches("0x");
    let params = json!({
        "provider_account_id": provider_account_id,
        "executor_identity": { "__identity__": format!("0x{executor}") },
    });
    dispatch_fixed_denied_command(state, session, company_id, contract, params).await
}

/// Only the fixed reviewed-email route may claim provider work. The reducer
/// remains denied to generic operations and runs as the session actor.
pub(crate) async fn dispatch_reviewed_mail_mutation(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    reducer: &'static str,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let expected: &[(&str, ScalarKind)] = match reducer {
        "claim_reviewed_mail_delivery" => &[
            ("organization_id", ScalarKind::UnsignedInteger),
            ("company_id", ScalarKind::UnsignedInteger),
            ("message_id", ScalarKind::UnsignedInteger),
            ("review_id", ScalarKind::String),
            ("request_digest", ScalarKind::String),
        ],
        _ => {
            return Err(ApiError::Forbidden(
                "reviewed mail mutation is not admitted".into(),
            ))
        }
    };
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden("reviewed mail reducer is absent from the contract".into())
    })?;
    if contract.exposure != Exposure::Denied
        || contract.contract_operation_id != format!("erp.{reducer}")
        || contract.organization_position != Some(0)
        || contract.company_position != Some(1)
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind))| {
                actual.name == *name && actual.kind == *kind && actual.ref_target.is_none()
            })
    {
        return Err(ApiError::Forbidden(
            "reviewed mail reducers must retain the fixed denied contract".into(),
        ));
    }
    let args = args
        .as_array()
        .cloned()
        .ok_or_else(|| ApiError::Internal("reviewed mail arguments must be an array".into()))?;
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let _ = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, vec![company_id]).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Narrow, preverified service authority for provider acceptance receipts.
/// It exposes no arbitrary reducer, scope or metadata arguments to callers.
pub(crate) struct ReviewedMailDeliveryAuthority {
    client: StdbClient,
    organization_id: u64,
}

impl ReviewedMailDeliveryAuthority {
    /// Verify dedicated credentials and the organization's active service binding
    /// before the route can claim a message or contact the email provider.
    pub(crate) async fn prepare(state: &AppState, organization_id: u64) -> Result<Self, ApiError> {
        let token = std::env::var("LUMIERE_REVIEWED_MAIL_STDB_TOKEN").unwrap_or_default();
        let token = token.trim();
        if token.is_empty()
            || state.config.stdb_server_token.as_deref().map(str::trim) == Some(token)
        {
            return Err(ApiError::Unavailable(
                "a dedicated reviewed email dispatcher credential is required".into(),
            ));
        }
        let client = state.client_with_token(token);
        crate::service_identity::verify_registered_service_identity(
            &client,
            organization_id,
            crate::service_identity::REVIEWED_MAIL_DISPATCHER_SERVICE,
        )
        .await
        .map_err(|_| {
            ApiError::Unavailable(
                "reviewed email dispatcher identity is unavailable for this organization".into(),
            )
        })?;
        reviewed_mail_receipt_contract()?;
        require_active_placement(state, organization_id)?;
        Ok(Self {
            client,
            organization_id,
        })
    }

    pub(crate) async fn record_acceptance(
        &self,
        state: &AppState,
        message_id: u64,
        review_id: &str,
        request_digest: &str,
        provider_id: Option<String>,
    ) -> Result<(), ApiError> {
        let contract = reviewed_mail_receipt_contract()?;
        require_active_placement(state, self.organization_id)?;
        let receipt = json!({"dispatch_review_id":review_id, "dispatch_request_digest":request_digest, "provider_message_id":provider_id}).to_string();
        self.client
            .call_reducer(
                ReducerCall::from_name(
                    contract.name,
                    json!([self.organization_id, message_id, receipt]),
                )
                .map_err(|error| ApiError::Internal(error.to_string()))?,
            )
            .await
            .map_err(map_reducer_error)
    }
}

fn reviewed_mail_receipt_contract() -> Result<&'static ReducerContract, ApiError> {
    let contract =
        stdb_client::reducer_contract("mark_mail_message_delivered").ok_or_else(|| {
            ApiError::Forbidden("reviewed mail receipt reducer is absent from the contract".into())
        })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger),
        ("message_id", ScalarKind::UnsignedInteger),
        ("delivery_metadata", ScalarKind::OptionalString),
    ];
    if contract.exposure != Exposure::Denied
        || contract.contract_operation_id != "erp.mark_mail_message_delivered"
        || contract.organization_position != Some(0)
        || contract.company_position.is_some()
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind))| {
                actual.name == name && actual.kind == kind && actual.ref_target.is_none()
            })
    {
        return Err(ApiError::Forbidden(
            "reviewed mail receipt reducer must retain its fixed denied contract".into(),
        ));
    }
    Ok(contract)
}

/// Dispatch the presentation draft save through an explicit API-only path.
///
/// The reducer intentionally remains `Exposure::Denied`: it must not become a
/// generic operation merely because the presentation route needs persistence.
/// This path retains the authenticated session token so SpacetimeDB derives
/// the personal owner from `ctx.sender()`.
pub(crate) async fn dispatch_presentation_save(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    const REDUCER: &str = "save_presentation_module";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Forbidden("presentation save reducer is absent from the module contract".into())
    })?;
    let signature_ok = contract.name == REDUCER
        && contract.contract_operation_id == "erp.save_presentation_module"
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.params.len() == 3
        && contract
            .params
            .iter()
            .zip([
                ("organization_id", ScalarKind::UnsignedInteger),
                ("expected_revision", ScalarKind::OptionalUnsignedInteger),
                ("definition_json", ScalarKind::String),
            ])
            .all(|(actual, (name, kind))| {
                actual.name == name && actual.kind == kind && actual.ref_target.is_none()
            });
    if !signature_ok {
        return Err(ApiError::Forbidden(
            "presentation save reducer must remain denied to generic operations".into(),
        ));
    }
    let args = args
        .as_array()
        .cloned()
        .ok_or_else(|| ApiError::Internal("presentation save arguments must be an array".into()))?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Dispatch only the released, denied personal-page preference command.
/// The session token is retained so the native owner remains `ctx.sender()`.
pub(crate) async fn dispatch_personal_page_layout_save(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    const REDUCER: &str = "save_personal_page_layout";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Unavailable(
            "personal page layouts require the released native layout contract".into(),
        )
    })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger),
        ("company_id", ScalarKind::UnsignedInteger),
        ("module_id", ScalarKind::String),
        ("page_id", ScalarKind::String),
        ("expected_revision", ScalarKind::OptionalUnsignedInteger),
        ("layout_json", ScalarKind::String),
    ];
    if contract.name != REDUCER
        || contract.contract_operation_id != "erp.save_personal_page_layout"
        || contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position != Some(1)
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind))| {
                actual.name == name && actual.kind == kind && actual.ref_target.is_none()
            })
    {
        return Err(ApiError::Forbidden(
            "personal page layout save must retain its fixed API-only contract".into(),
        ));
    }
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("personal page layout arguments must be an array".into())
    })?;
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let companies = validate_reducer_scope(contract, &args, context.organization_id())?;
    let companies = authorize_reducer_company_scope(&context, companies).await?;
    let context = context.with_company_scope(companies)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Keep the four submission reducers unavailable to generic BFF calls. Verify
/// their released signatures before passing the authenticated caller through.
pub(crate) async fn dispatch_submission_command(
    state: &AppState,
    session: &ApiSession,
    command: &str,
    organization: u64,
    company: u64,
    payload: Value,
) -> Result<(), ApiError> {
    if !matches!(
        command,
        "resubmit_timesheet"
            | "decide_timesheet_submissions"
            | "resubmit_leave"
            | "decide_leave_submission"
    ) || !payload.is_object()
        || organization == 0
        || company == 0
    {
        return Err(ApiError::BadRequest("Invalid submission command".into()));
    }
    let contract = stdb_client::reducer_contract(command).ok_or_else(|| {
        ApiError::Unavailable("Submission commands require the released contract".into())
    })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger),
        ("company_id", ScalarKind::UnsignedInteger),
        ("payload_json", ScalarKind::String),
    ];
    if contract.name != command
        || contract.contract_operation_id != format!("erp.{command}")
        || contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position != Some(1)
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(param, (name, kind))| {
                param.name == name && param.kind == kind && param.ref_target.is_none()
            })
    {
        return Err(ApiError::Forbidden(
            "Unexpected submission command contract".into(),
        ));
    }
    let args = vec![
        json!(organization),
        json!(company),
        Value::String(payload.to_string()),
    ];
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let companies = validate_reducer_scope(contract, &args, context.organization_id())?;
    let companies = authorize_reducer_company_scope(&context, companies).await?;
    let context = context.with_company_scope(companies)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(())
}

/// Dispatch the user evidence-contribution reducer through one explicit API
/// boundary while it remains denied to generic session operations.
pub(crate) async fn dispatch_user_evidence_contribution(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    const REDUCER: &str = "record_ai_evidence_contribution";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Forbidden("evidence contribution reducer is absent from the contract".into())
    })?;
    let signature_ok = contract.name == REDUCER
        && contract.contract_operation_id == "erp.record_ai_evidence_contribution"
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.company_position == Some(1)
        && contract.params.len() == 3
        && contract.params[0].name == "organization_id"
        && contract.params[0].kind == ScalarKind::UnsignedInteger
        && contract.params[1].name == "company_id"
        && contract.params[1].kind == ScalarKind::UnsignedInteger
        && contract.params[2].name == "params"
        && contract.params[2].kind == ScalarKind::Composite
        && contract.params[2].ref_target == Some("RecordAiEvidenceContributionParams");
    if !signature_ok {
        return Err(ApiError::Forbidden(
            "evidence contribution reducer must remain denied to generic operations".into(),
        ));
    }
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("evidence contribution arguments must be an array".into())
    })?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

pub(crate) fn historical_payment_allocations_contract() -> Result<&'static ReducerContract, ApiError>
{
    const REDUCER: &str = "apply_historical_payment_allocations";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Forbidden(
            "historical payment allocation reducer is absent from the contract".into(),
        )
    })?;
    let company_scope_paths = stdb_client::company_scope_paths(REDUCER);
    let company_scope_ok = matches!(
        company_scope_paths,
        [scope]
            if scope.parameter_position == 1
                && scope.path == ["company_id"]
                && scope.required
                && !scope.nullable
    );
    let signature_ok = contract.name == REDUCER
        && contract.contract_operation_id == "erp.apply_historical_payment_allocations"
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.company_position.is_none()
        && contract.params.len() == 2
        && contract.params[0].name == "organization_id"
        && contract.params[0].kind == ScalarKind::UnsignedInteger
        && contract.params[0].ref_target.is_none()
        && contract.params[1].name == "params"
        && contract.params[1].kind == ScalarKind::Composite
        && contract.params[1].ref_target == Some("ApplyHistoricalPaymentAllocationsParams")
        && company_scope_ok;
    if !signature_ok {
        return Err(ApiError::Forbidden(
            "historical payment allocation contract no longer matches the admitted boundary".into(),
        ));
    }
    Ok(contract)
}

/// Dispatch original-total historical payment replay through one fixed BFF
/// boundary while the reducer remains denied to generic session operations.
pub(crate) async fn dispatch_historical_payment_allocations(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = historical_payment_allocations_contract()?;
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("historical payment allocation arguments must be an array".into())
    })?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

pub(crate) fn knowledge_guide_review_contract() -> Result<&'static ReducerContract, ApiError> {
    const REDUCER: &str = "review_ai_knowledge_entry_version";
    let contract = stdb_client::reducer_contract(REDUCER).ok_or_else(|| {
        ApiError::Forbidden("guide review reducer is absent from the contract".into())
    })?;
    let expected = [
        ("organization_id", ScalarKind::UnsignedInteger, None),
        ("company_id", ScalarKind::UnsignedInteger, None),
        ("version_id", ScalarKind::UnsignedInteger, None),
        (
            "params",
            ScalarKind::Composite,
            Some("ReviewAiKnowledgeEntryVersionParams"),
        ),
    ];
    if contract.name != REDUCER
        || contract.contract_operation_id != "erp.review_ai_knowledge_entry_version"
        || contract.exposure != Exposure::Denied
        || contract.organization_position != Some(0)
        || contract.company_position != Some(1)
        || contract.params.len() != expected.len()
        || !contract
            .params
            .iter()
            .zip(expected)
            .all(|(actual, (name, kind, target))| {
                actual.name == name && actual.kind == kind && actual.ref_target == target
            })
    {
        return Err(ApiError::Forbidden(
            "guide review reducer must retain its fixed denied contract".into(),
        ));
    }
    Ok(contract)
}

/// Only the dedicated guide review route admits this fixed native operation.
/// Keep the human session token so native membership and independent-review
/// checks still derive their actor from ctx.sender(). Generic operations deny it.
pub(crate) async fn dispatch_knowledge_guide_review(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let contract = knowledge_guide_review_contract()?;
    let args = args
        .as_array()
        .cloned()
        .ok_or_else(|| ApiError::Internal("guide review arguments must be an array".into()))?;
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        state.client_with_token(&session.stdb_token),
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Fixed, deny-by-default evidence mutations admitted only by dedicated BFF
/// routes. The browser never selects a reducer or operation id.
pub(crate) async fn dispatch_ai_evidence_mutation(
    state: &AppState,
    session: &ApiSession,
    reducer: &'static str,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let (operation_id, id_parameter, params_type) = match reducer {
        "record_ai_evidence_source" => (
            "erp.record_ai_evidence_source",
            None,
            "RecordAiEvidenceSourceParams",
        ),
        "record_ai_evidence_source_version" => (
            "erp.record_ai_evidence_source_version",
            Some("source_id"),
            "RecordAiEvidenceSourceVersionParams",
        ),
        "record_ai_evidence_passage" => (
            "erp.record_ai_evidence_passage",
            None,
            "RecordAiEvidencePassageParams",
        ),
        "record_ai_evidence_decision" => (
            "erp.record_ai_evidence_decision",
            None,
            "RecordAiEvidenceDecisionParams",
        ),
        "review_ai_evidence_claim" => (
            "erp.review_ai_evidence_claim",
            Some("claim_id"),
            "ReviewAiEvidenceClaimParams",
        ),
        "review_ai_evidence_decision" => (
            "erp.review_ai_evidence_decision",
            Some("decision_id"),
            "ReviewAiEvidenceDecisionParams",
        ),
        "record_ai_evidence_source_change" => (
            "erp.record_ai_evidence_source_change",
            Some("source_version_id"),
            "RecordAiEvidenceSourceChangeParams",
        ),
        "review_ai_artifact_component_links" => (
            "erp.review_ai_artifact_component_links",
            Some("component_id"),
            "ReviewAiArtifactComponentLinksParams",
        ),
        _ => {
            return Err(ApiError::Forbidden(
                "reducer is not an admitted evidence mutation".into(),
            ));
        }
    };
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden("evidence reducer is absent from the contract".into())
    })?;
    let expected_len = if id_parameter.is_some() { 4 } else { 3 };
    let id_signature_ok = id_parameter.is_none_or(|name| {
        contract.params[2].name == name
            && contract.params[2].kind == ScalarKind::UnsignedInteger
            && contract.params[2].ref_target.is_none()
    });
    let params_position = expected_len - 1;
    let signature_ok = contract.name == reducer
        && contract.contract_operation_id == operation_id
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.company_position == Some(1)
        && contract.params.len() == expected_len
        && contract.params[0].name == "organization_id"
        && contract.params[0].kind == ScalarKind::UnsignedInteger
        && contract.params[1].name == "company_id"
        && contract.params[1].kind == ScalarKind::UnsignedInteger
        && id_signature_ok
        && contract.params[params_position].name == "params"
        && contract.params[params_position].kind == ScalarKind::Composite
        && contract.params[params_position].ref_target == Some(params_type);
    if !signature_ok {
        return Err(ApiError::Forbidden(
            "evidence reducer contract no longer matches the admitted boundary".into(),
        ));
    }
    let args = args
        .as_array()
        .cloned()
        .ok_or_else(|| ApiError::Internal("evidence mutation arguments must be an array".into()))?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Fixed semantic-index mutations used only after the trusted evidence route
/// has persisted or revoked an authoritative passage.
pub(crate) async fn dispatch_ai_evidence_search_mutation(
    state: &AppState,
    session: &ApiSession,
    reducer: &'static str,
    args: Value,
) -> Result<TrustedOperationContext, ApiError> {
    let (operation_id, signature_ok) = match reducer {
        "upsert_search_embedding" => {
            let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
                ApiError::Forbidden("search embedding reducer is absent from the contract".into())
            })?;
            (
                "erp.upsert_search_embedding",
                contract.params.len() == 3
                    && contract.params[2].name == "params"
                    && contract.params[2].kind == ScalarKind::Composite
                    && contract.params[2].ref_target == Some("UpsertSearchEmbeddingParams"),
            )
        }
        "request_embedding_job" => {
            let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
                ApiError::Forbidden("embedding job reducer is absent from the contract".into())
            })?;
            (
                "erp.request_embedding_job",
                contract.params.len() == 6
                    && contract.params[2].name == "content_type"
                    && contract.params[2].kind == ScalarKind::String
                    && contract.params[3].name == "content_id"
                    && contract.params[3].kind == ScalarKind::UnsignedInteger
                    && contract.params[4].name == "expected_fingerprint"
                    && contract.params[4].kind == ScalarKind::String
                    && contract.params[5].name == "index_generation"
                    && contract.params[5].kind == ScalarKind::String,
            )
        }
        _ => {
            return Err(ApiError::Forbidden(
                "reducer is not an admitted evidence search mutation".into(),
            ));
        }
    };
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden("search embedding reducer is absent from the contract".into())
    })?;
    let signature_ok = signature_ok
        && contract.name == reducer
        && contract.contract_operation_id == operation_id
        && contract.exposure == Exposure::Denied
        && contract.organization_position == Some(0)
        && contract.company_position == Some(1)
        && contract.params[0].name == "organization_id"
        && contract.params[0].kind == ScalarKind::UnsignedInteger
        && contract.params[1].name == "company_id"
        && contract.params[1].kind == ScalarKind::OptionalUnsignedInteger;
    if !signature_ok {
        return Err(ApiError::Forbidden(
            "evidence search reducer contract no longer matches the admitted boundary".into(),
        ));
    }
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("evidence search mutation arguments must be an array".into())
    })?;
    let client = state.client_with_token(&session.stdb_token);
    let context = TrustedOperationContext::from_session_with_placement(
        session,
        client,
        contract.contract_operation_id,
        &state.organization_placements,
    )?;
    let company_scope = validate_reducer_scope(contract, &args, context.organization_id())?;
    let company_scope = authorize_reducer_company_scope(&context, company_scope).await?;
    let context = context.with_company_scope(company_scope)?;
    context.require_current_placement(&state.organization_placements)?;
    let _ = execute_reducer_call(&context, contract, args).await?;
    Ok(context)
}

/// Dispatch a deny-by-default reducer from the configured server identity.
/// The caller must choose a narrow authority variant and provide any resolved
/// organization scope separately from the reducer payload.
pub(crate) async fn dispatch_internal_reducer(
    state: &AppState,
    authority: InternalRouteAuthority,
    organization_id: Option<u64>,
    reducer: &str,
    args: Value,
) -> Result<(), ApiError> {
    if !authority.permits(reducer) {
        return Err(ApiError::Forbidden(format!(
            "internal authority {authority:?} cannot invoke reducer '{reducer}'"
        )));
    }
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden(format!("Reducer '{reducer}' is absent from the contract"))
    })?;
    let invitation_membership = authority == InternalRouteAuthority::InvitationAcceptance
        && reducer == "add_org_member"
        && contract.exposure == Exposure::Session;
    // Invitation creation has a generated session contract, but the module
    // requires a trusted issuer. Only the validated invitation route may use
    // this exception; ordinary session dispatch retains its original actor.
    let invitation_creation = authority == InternalRouteAuthority::InvitationCreation
        && reducer == "create_user_invite"
        && organization_id.is_some()
        && contract.exposure == Exposure::Session;
    if contract.exposure != Exposure::Denied && !invitation_membership && !invitation_creation {
        return Err(ApiError::Forbidden(format!(
            "internal reducer '{reducer}' must be denied to sessions"
        )));
    }
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("trusted internal reducer arguments must be an array".into())
    })?;
    validate_internal_organization_scope(contract, &args, organization_id)?;
    let placement_generation = organization_id
        .map(|organization_id| require_active_placement(state, organization_id))
        .transpose()?;

    let token = state
        .config
        .stdb_server_token
        .as_deref()
        .filter(|token| crate::auth_password::is_usable_admin_token(token))
        .ok_or_else(|| ApiError::Internal("STDB_SERVER_TOKEN is not configured".into()))?;
    let correlation_id = opaque_correlation_id();
    tracing::info!(
        operation_id = contract.contract_operation_id,
        correlation_id,
        authority = ?authority,
        organization_id,
        placement_generation = placement_generation.map(PlacementGeneration::get),
        "dispatching trusted internal reducer operation"
    );
    state
        .client_with_token(token)
        .call_reducer(
            ReducerCall::from_name(contract.name, Value::Array(args))
                .map_err(|error| ApiError::Internal(error.to_string()))?,
        )
        .await
        .map_err(map_reducer_error)
}

/// Dispatch the one operator-only reducer that intentionally preserves the
/// authenticated superuser as the SpacetimeDB audit identity.
pub(crate) async fn dispatch_superuser_reducer(
    state: &AppState,
    session: &ApiSession,
    organization_id: u64,
    reducer: &str,
    args: Value,
) -> Result<(), ApiError> {
    if reducer != "set_billing_status"
        || !session
            .field_access
            .as_ref()
            .is_some_and(|access| access.is_superuser)
    {
        return Err(ApiError::Forbidden(
            "trusted superuser authority is required".into(),
        ));
    }
    let contract = stdb_client::reducer_contract(reducer).ok_or_else(|| {
        ApiError::Forbidden(format!("Reducer '{reducer}' is absent from the contract"))
    })?;
    if contract.exposure != Exposure::Denied {
        return Err(ApiError::Forbidden(
            "superuser reducer must be denied to ordinary sessions".into(),
        ));
    }
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("trusted superuser reducer arguments must be an array".into())
    })?;
    validate_internal_organization_scope(contract, &args, Some(organization_id))?;
    let placement_generation = require_active_placement(state, organization_id)?;
    let correlation_id = opaque_correlation_id();
    tracing::info!(
        operation_id = contract.contract_operation_id,
        correlation_id,
        actor_identity = session.identity_hex,
        organization_id,
        placement_generation = placement_generation.get(),
        "dispatching trusted superuser reducer operation"
    );
    state
        .client_with_token(&session.stdb_token)
        .call_reducer(
            ReducerCall::from_name(contract.name, Value::Array(args))
                .map_err(|error| ApiError::Internal(error.to_string()))?,
        )
        .await
        .map_err(map_reducer_error)
}

/// Bootstrap is the sole authenticated pre-membership route. It deliberately
/// cannot invoke any other reducer and retains the authenticated user's token.
pub(crate) async fn dispatch_tenant_bootstrap(
    state: &AppState,
    session: &ApiSession,
    args: Value,
) -> Result<(), ApiError> {
    let contract = stdb_client::reducer_contract("bootstrap_new_tenant").ok_or_else(|| {
        ApiError::Forbidden("bootstrap reducer is absent from the contract".into())
    })?;
    if contract.exposure != Exposure::Denied {
        return Err(ApiError::Forbidden(
            "bootstrap reducer must be denied to generic sessions".into(),
        ));
    }
    let identity = normalize_identity_hex_for_sql(&session.identity_hex);
    if identity.is_empty() || session.stdb_token.trim().is_empty() {
        return Err(ApiError::Unauthorized);
    }
    let correlation_id = opaque_correlation_id();
    tracing::info!(
        operation_id = contract.contract_operation_id,
        correlation_id,
        actor_identity = identity,
        "dispatching trusted tenant bootstrap"
    );
    state
        .client_with_token(&session.stdb_token)
        .call_reducer(
            ReducerCall::from_name(contract.name, args)
                .map_err(|error| ApiError::Internal(error.to_string()))?,
        )
        .await
        .map_err(map_reducer_error)
}

fn validate_internal_organization_scope(
    contract: &'static ReducerContract,
    args: &[Value],
    organization_id: Option<u64>,
) -> Result<(), ApiError> {
    let Some(position) = contract.organization_position else {
        return Ok(());
    };
    let expected = organization_id.ok_or_else(|| {
        ApiError::Forbidden(format!(
            "internal reducer '{}' requires resolved organization scope",
            contract.name
        ))
    })?;
    let actual = args.get(position).and_then(Value::as_u64).ok_or_else(|| {
        ApiError::Unprocessable(format!(
            "internal reducer '{}' has an invalid organization argument",
            contract.name
        ))
    })?;
    if actual == expected {
        Ok(())
    } else {
        Err(ApiError::Forbidden(
            "internal reducer organization scope mismatch".into(),
        ))
    }
}

fn require_active_placement(
    state: &AppState,
    organization_id: u64,
) -> Result<PlacementGeneration, ApiError> {
    let placement = state
        .organization_placements
        .resolve(organization_id)
        .map_err(|error| {
            ApiError::Internal(format!(
                "resolve authoritative organization placement: {error}"
            ))
        })?;
    if !placement.lifecycle().permits_business_execution() {
        return Err(ApiError::Conflict(
            "organization placement is fenced for trusted operation".into(),
        ));
    }
    Ok(placement.generation())
}

/// Resolve every reducer company reference against the authenticated actor's
/// active membership. Organization membership currently grants one company;
/// passing multiple distinct company ids therefore fails closed.
pub(crate) async fn authorize_reducer_company_scope(
    context: &TrustedOperationContext,
    company_ids: Vec<u64>,
) -> Result<Vec<u64>, ApiError> {
    authorize_membership_company_ids(
        context.client(),
        context.organization_id(),
        context.actor_identity(),
        &company_ids,
        "company scope mismatch for reducer call",
    )
    .await?;
    Ok(company_ids)
}

/// Preserve reducer-level authorization and validation failures at the BFF
/// boundary. SpacetimeDB uses HTTP 530 for reducer errors, including the
/// permission denial that callers must see as HTTP 403. Unknown upstream
/// failures remain internal and keep their source for diagnostics.
fn map_reducer_error(error: anyhow::Error) -> ApiError {
    let Some(client_error) = error.downcast_ref::<StdbClientError>() else {
        return ApiError::internal(error);
    };
    let Some(body) = client_error.response_body() else {
        return ApiError::internal(error);
    };
    if client_error.status_code() != Some(530) {
        return ApiError::internal(error);
    }
    if body.to_ascii_lowercase().contains("permission denied") {
        ApiError::Forbidden(body.to_owned())
    } else {
        ApiError::Unprocessable(body.to_owned())
    }
}

pub(crate) fn validate_reducer_scope(
    contract: &'static ReducerContract,
    args: &[Value],
    session_organization_id: u64,
) -> Result<Vec<u64>, ApiError> {
    let company_scope_paths = stdb_client::company_scope_paths(contract.name);
    if let Some(position) = contract.organization_position {
        let requested_organization =
            args.get(position).and_then(Value::as_u64).ok_or_else(|| {
                ApiError::Unprocessable(format!(
                    "Reducer '{}' requires an organization_id at argument {position}",
                    contract.name
                ))
            })?;
        if requested_organization != session_organization_id {
            return Err(ApiError::Forbidden(
                "organization scope mismatch for reducer call".into(),
            ));
        }
    } else if contract.company_position.is_none()
        && company_scope_paths.is_empty()
        && contract.unscoped_reason.is_none()
    {
        return Err(ApiError::Forbidden(format!(
            "Reducer '{}' has no reviewed tenant scope",
            contract.name
        )));
    }

    let mut company_ids = Vec::new();
    if company_scope_paths.is_empty() {
        if let Some(position) = contract.company_position {
            let value = args.get(position).ok_or_else(|| {
                ApiError::Unprocessable(format!(
                    "Reducer '{}' requires company scope at argument {position}",
                    contract.name
                ))
            })?;
            if let Some(company_id) = decode_company_id(contract.name, value, false)? {
                company_ids.push(company_id);
            }
        }
    } else {
        for company_path in company_scope_paths {
            let mut value = args.get(company_path.parameter_position);
            for segment in company_path.path {
                value = match value {
                    Some(value) => nested_contract_field(
                        contract.name,
                        value,
                        segment,
                        company_path.parameter_position,
                    )?,
                    None => None,
                };
            }
            let Some(value) = value else {
                if company_path.required {
                    return Err(ApiError::Unprocessable(format!(
                        "Reducer '{}' requires company scope at argument {} path {}",
                        contract.name,
                        company_path.parameter_position,
                        company_path.path.join(".")
                    )));
                }
                continue;
            };
            if let Some(company_id) =
                decode_company_id(contract.name, value, company_path.nullable)?
            {
                if !company_ids.contains(&company_id) {
                    company_ids.push(company_id);
                }
            }
        }
    }
    if contract.organization_position.is_none()
        && (contract.company_position.is_some() || !company_scope_paths.is_empty())
        && company_ids.is_empty()
    {
        return Err(ApiError::Unprocessable(format!(
            "Reducer '{}' requires a company_id scope",
            contract.name
        )));
    }
    Ok(company_ids)
}

/// Generated TypeScript commands serialize nested fields as lower camel case,
/// while contract scope metadata deliberately retains the canonical Rust/SQL
/// snake-case field name. Accept either representation, but fail closed when
/// a caller supplies both spellings because scope authority would otherwise be
/// ambiguous.
fn nested_contract_field<'a>(
    reducer_name: &str,
    value: &'a Value,
    snake_name: &str,
    parameter_position: usize,
) -> Result<Option<&'a Value>, ApiError> {
    let Some(fields) = value.as_object() else {
        return Ok(None);
    };
    let camel_name = snake_to_lower_camel(snake_name);
    let snake_value = fields.get(snake_name);
    let camel_value = (camel_name != snake_name)
        .then(|| fields.get(&camel_name))
        .flatten();
    if snake_value.is_some() && camel_value.is_some() {
        return Err(ApiError::Unprocessable(format!(
            "Reducer '{}' received both '{}' and '{}' for company scope at argument {}",
            reducer_name, snake_name, camel_name, parameter_position
        )));
    }
    Ok(snake_value.or(camel_value))
}

fn decode_company_id(
    reducer_name: &str,
    value: &Value,
    nullable: bool,
) -> Result<Option<u64>, ApiError> {
    if let Some(company_id) = value.as_u64() {
        return Ok(Some(company_id));
    }
    if value.is_null() || value.get("none").is_some() {
        return if nullable {
            Ok(None)
        } else {
            Err(ApiError::Unprocessable(format!(
                "Reducer '{reducer_name}' requires a non-null company_id"
            )))
        };
    }
    if let Some(some) = value.get("some") {
        return some.as_u64().map(Some).ok_or_else(|| {
            ApiError::Unprocessable(format!(
                "Reducer '{reducer_name}' has an invalid company_id option"
            ))
        });
    }
    Err(ApiError::Unprocessable(format!(
        "Reducer '{reducer_name}' has an invalid company_id"
    )))
}

#[cfg(test)]
#[path = "commands_tests.rs"]
mod tests;
