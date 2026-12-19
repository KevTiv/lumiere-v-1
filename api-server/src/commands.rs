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
    let args = args.as_array().cloned().ok_or_else(|| {
        ApiError::Internal("trusted route reducer arguments must be an array".into())
    })?;
    let contract = session_reducer_contract(reducer)?;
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
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn identity_first_reducer_uses_manifest_organization_position() {
        let contract = stdb_client::reducer_contract("assign_role").expect("assign_role");
        assert!(
            validate_reducer_scope(contract, &[json!({}), json!(9), json!(7), json!({})], 7)
                .is_ok()
        );
        assert!(matches!(
            validate_reducer_scope(contract, &[json!({}), json!(9), json!(8), json!({})], 7),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn company_first_reducer_is_not_compared_directly_to_organization() {
        let contract = stdb_client::reducer_contract("delete_company").expect("delete_company");
        assert_eq!(
            validate_reducer_scope(contract, &[json!(42)], 7).unwrap(),
            vec![42]
        );
    }

    #[test]
    fn nested_optional_company_scope_decodes_stdb_option_json() {
        let contract = stdb_client::reducer_contract("create_contact").expect("create_contact");
        assert_eq!(
            validate_reducer_scope(
                contract,
                &[json!(7), json!({ "company_id": { "some": 42 } })],
                7,
            )
            .unwrap(),
            vec![42]
        );
        assert_eq!(
            validate_reducer_scope(
                contract,
                &[json!(7), json!({ "company_id": { "none": [] } })],
                7,
            )
            .unwrap(),
            Vec::<u64>::new()
        );
        assert!(matches!(
            validate_reducer_scope(contract, &[json!(7), json!({ "company_id": "wrong" })], 7,),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[test]
    fn certification_enqueue_has_one_private_actor_scoped_boundary() {
        let contract =
            skill_certification_request_contract().expect("certification request contract");
        assert_eq!(contract.exposure, Exposure::Denied);
        assert!(session_reducer_contract(contract.name).is_err());
        assert!(session_operation_contract(contract.contract_operation_id).is_err());

        let args = ai_skill_certification_request_args(7, 42, 11, 3, "retry-key");
        assert_eq!(args[0], json!(7));
        assert_eq!(
            args[1],
            json!({
                "company_id": 42,
                "skill_version_id": 11,
                "fixture_id": 3,
                "idempotency_key": "retry-key",
            })
        );
        assert!(validate_reducer_scope(contract, &args, 7).is_ok());
        assert!(matches!(
            validate_reducer_scope(contract, &args, 8),
            Err(ApiError::Forbidden(_))
        ));
        assert!(ReducerCall::from_name(contract.name, Value::Array(args)).is_ok());

        for reducer in [
            "claim_ai_skill_certification",
            "complete_ai_skill_certification",
            "fail_ai_skill_certification",
        ] {
            assert!(session_reducer_contract(reducer).is_err(), "{reducer}");
        }
    }

    #[tokio::test]
    async fn certification_enqueue_rechecks_company_and_uses_only_the_actor_credential() {
        use axum::{http::HeaderMap, routing::post, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        let calls = Arc::new(AtomicUsize::new(0));
        let observed_calls = Arc::clone(&calls);
        let app = Router::new()
            .route(
                "/v1/database/test-module/sql",
                post(|headers: HeaderMap, sql: String| async move {
                    assert_eq!(headers["authorization"], "Bearer certification-session");
                    assert!(sql.contains("organization_id = 7"), "{sql}");
                    let (names, rows) = if sql.contains("FROM user_organization") {
                        if sql.starts_with("SELECT role_id ") {
                            (vec!["role_id"], vec![vec![json!(1)]])
                        } else {
                            (
                                vec!["id", "organization_id", "company_id", "is_active"],
                                vec![vec![json!(1), json!(7), json!(42), json!(true)]],
                            )
                        }
                    } else {
                        (vec!["id"], vec![])
                    };
                    Json(json!([{
                        "schema": {"elements": names.into_iter().map(|name|
                            json!({"name": {"some": name}})
                        ).collect::<Vec<_>>()},
                        "rows": rows,
                    }]))
                }),
            )
            .route(
                "/v1/database/test-module/call/request_ai_skill_certification",
                post(move |headers: HeaderMap, Json(args): Json<Value>| {
                    let calls = Arc::clone(&observed_calls);
                    async move {
                        assert_eq!(headers["authorization"], "Bearer certification-session");
                        assert_eq!(
                            args,
                            Value::Array(ai_skill_certification_request_args(
                                7,
                                42,
                                11,
                                3,
                                "retry-key",
                            ))
                        );
                        calls.fetch_add(1, Ordering::SeqCst);
                        ""
                    }
                }),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("listener");
        let mut config =
            crate::session::test_support::test_config(Some("server-token-must-not-be-used"));
        config.stdb_host = format!("http://{}", listener.local_addr().expect("address"));
        let state = AppState::new(config);
        let identity = "a".repeat(64);
        let session = ApiSession {
            stdb_token: "certification-session".into(),
            identity_hex: identity.clone(),
            organization_id: Some(7),
            field_access: Some(stdb_auth::FieldAccessContext {
                organization_id: 7,
                role_id: 1,
                role_name: "skill-admin".into(),
                is_superuser: false,
                role_permissions: vec!["ai_skill:write".into()],
                identity_hex: identity,
                field_permissions: vec![],
                role_ids: vec![],
                org_permissions: vec![],
            }),
        };
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.expect("test server");
        });
        let accepted =
            dispatch_ai_skill_certification_request(&state, &session, 42, 11, 3, "retry-key")
                .await
                .expect("authorized enqueue");
        assert_eq!(accepted.actor_identity(), session.identity_hex);
        assert_eq!(accepted.company_scope().ids(), &[42]);
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        assert!(matches!(
            dispatch_ai_skill_certification_request(&state, &session, 43, 11, 3, "other-key").await,
            Err(ApiError::Forbidden(_))
        ));
        let mut unaffiliated = session;
        unaffiliated.organization_id = None;
        assert!(dispatch_ai_skill_certification_request(
            &state,
            &unaffiliated,
            42,
            11,
            3,
            "no-org",
        )
        .await
        .is_err());
        assert_eq!(calls.load(Ordering::SeqCst), 1);
        server.abort();
    }

    #[test]
    fn zero_arg_and_unknown_reducers_are_not_session_exposed() {
        let zero_arg = stdb_client::reducer_contract("apply_global_migrations")
            .expect("apply_global_migrations");
        assert!(zero_arg.params.is_empty());
        assert_eq!(zero_arg.exposure, Exposure::Denied);
        assert!(stdb_client::reducer_contract("not_a_reducer").is_none());
    }

    #[test]
    fn typed_operation_resolves_locked_identity_and_not_reducer_name() {
        let contract = session_operation_contract("erp.create_account_account")
            .expect("session operation identity");
        assert_eq!(contract.name, "create_account_account");
        assert!(session_operation_contract("create_account_account").is_err());
        assert!(session_operation_contract("erp.apply_global_migrations").is_err());
    }

    #[test]
    fn workflow_design_uses_session_scope_while_schedule_ticks_stay_private() {
        let contract = session_operation_contract("erp.save_workflow_design")
            .expect("designer session operation");
        let params = json!({
            "workflow_key": "review",
            "model": "purchase_order",
            "name": "Review",
            "design": {
                "steps": [{
                    "key": "inspect", "name": "Inspect", "kind": {"task": []},
                    "role_id": 9, "delay_minutes": 0, "reject_to": "",
                    "parallel_role_ids": [11], "escalate_after_minutes": 60,
                    "escalation_role_id": 12, "condition_field": "", "condition_op": "",
                    "condition_value": "", "condition_currency": "", "mapped_fields": []
                }],
                "layout": [],
                "sales_shortage": false, "record_event": false,
                "purchase_gate": {"none": []},
                "schedule": {"some": {"cron": "0 9 * * 1-5", "timezone": "UTC", "subject_id": 23}}
            }
        });
        let mut body = json!({
            "companyId": 42, "workflowVersionId": null,
            "expectedRevision": 0, "params": params
        });
        let args = named_command_args(contract, body.clone(), 7).expect("named design arguments");
        assert_eq!(
            validate_reducer_scope(contract, &args, 7).unwrap(),
            vec![42]
        );
        assert!(validate_reducer_scope(contract, &args, 8).is_err());
        let call = ReducerCall::from_name(contract.name, Value::Array(args)).unwrap();
        assert_eq!(
            call.args(),
            &[json!(7), json!(42), Value::Null, json!(0), params]
        );
        body["organizationId"] = json!(8);
        assert!(named_command_args(contract, body, 7).is_err());

        let control = session_operation_contract("erp.control_workflow_schedule")
            .expect("schedule control session operation");
        let body = json!({
            "companyId": 42, "workflowVersionId": 11,
            "expectedRevision": 3, "action": "pause"
        });
        let args = named_command_args(control, body, 7).expect("named schedule arguments");
        assert_eq!(validate_reducer_scope(control, &args, 7).unwrap(), vec![42]);
        assert_eq!(
            args,
            vec![json!(7), json!(42), json!(11), json!(3), json!("pause")]
        );
        assert!(session_operation_contract("erp.run_workflow_schedule").is_err());
        assert!(session_reducer_contract("run_workflow_schedule").is_err());
        assert!(ReducerCall::from_name("run_workflow_schedule", json!([7, 42])).is_ok());
    }

    #[test]
    fn platform_profile_operations_require_superuser_before_dispatch() {
        for name in [
            "register_ai_platform_template",
            "set_ai_platform_default",
            "publish_ai_platform_skill",
        ] {
            assert!(matches!(
                require_platform_configuration_authority(name, false),
                Err(ApiError::Forbidden(_))
            ));
            assert!(require_platform_configuration_authority(name, true).is_ok());
            let contract = session_operation_contract(&format!("erp.{name}")).unwrap();
            assert!(contract.organization_position.is_none());
            assert!(contract.unscoped_reason.is_some());
        }
        let enrollment = session_operation_contract("erp.enroll_ai_company_defaults").unwrap();
        assert_eq!(enrollment.organization_position, Some(0));
        assert_eq!(enrollment.company_position, Some(1));
    }

    #[test]
    fn company_ai_defaults_use_session_scope_and_reject_scope_injection() {
        let contract = session_operation_contract("erp.provision_ai_company_defaults")
            .expect("managed AI setup operation");
        assert_eq!(contract.organization_position, Some(0));
        assert_eq!(contract.company_position, Some(1));
        let body = json!({"companyId": 42, "agentId": 9, "intelligencePolicyRef": "alpha@1"});
        let args = named_command_args(contract, body.clone(), 7).expect("named setup arguments");
        assert_eq!(args, vec![json!(7), json!(42), json!(9), json!("alpha@1")]);
        assert_eq!(
            validate_reducer_scope(contract, &args, 7).unwrap(),
            vec![42]
        );
        assert!(validate_reducer_scope(contract, &args, 8).is_err());
        let mut injected = body.clone();
        injected["organizationId"] = json!(8);
        assert!(named_command_args(contract, injected, 7).is_err());
        let mut missing = body.clone();
        missing.as_object_mut().unwrap().remove("companyId");
        assert!(named_command_args(contract, missing, 7).is_err());
        let mut duplicate = body;
        duplicate["company_id"] = json!(43);
        assert!(named_command_args(contract, duplicate, 7).is_err());
        assert!(session_operation_contract("provision_ai_company_defaults").is_err());
    }

    #[test]
    fn historical_payment_replay_has_one_signature_pinned_bff_boundary() {
        let contract = historical_payment_allocations_contract().expect("historical payment");
        assert_eq!(contract.exposure, Exposure::Denied);
        assert!(session_reducer_contract(contract.name).is_err());
        assert!(session_operation_contract(contract.contract_operation_id).is_err());

        let [company_scope] = stdb_client::company_scope_paths(contract.name) else {
            panic!("historical payment requires exactly one company scope path");
        };
        assert_eq!(company_scope.parameter_position, 1);
        assert_eq!(company_scope.path, ["company_id"]);
        assert!(company_scope.required);
        assert!(!company_scope.nullable);

        let args = [
            json!(7),
            json!({
                "company_id": 42,
                "payment_transaction_id": 11,
                "currency_id": 3,
                "allocations": [],
                "idempotency_key": "history-1",
                "metadata": { "none": [] }
            }),
        ];
        assert_eq!(
            validate_reducer_scope(contract, &args, 7).expect("valid nested company scope"),
            vec![42]
        );
        assert!(matches!(
            validate_reducer_scope(contract, &args, 8),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn account_create_requires_and_validates_the_selected_company() {
        let contract = session_operation_contract("erp.create_account_account")
            .expect("account create operation");
        let args = named_command_args(
            contract,
            json!({ "params": { "company_id": { "some": 42 } } }),
            7,
        )
        .expect("named account create input");
        assert_eq!(args[0], json!(7));
        assert_eq!(
            validate_reducer_scope(contract, &args, 7).unwrap(),
            vec![42]
        );
        assert!(matches!(
            validate_reducer_scope(
                contract,
                &[json!(7), json!({ "company_id": { "none": [] } })],
                7,
            ),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[test]
    fn manual_invoice_scope_accepts_generated_camel_case_and_rejects_ambiguity() {
        let contract = session_operation_contract("erp.create_manual_account_invoice")
            .expect("manual invoice operation");
        assert_eq!(
            validate_reducer_scope(contract, &[json!(7), json!({ "companyId": 42 })], 7).unwrap(),
            vec![42]
        );
        assert!(matches!(
            validate_reducer_scope(
                contract,
                &[json!(7), json!({ "company_id": 42, "companyId": 42 })],
                7,
            ),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[test]
    fn form_configuration_mutators_are_session_exposed_and_org_scoped() {
        for reducer in [
            "add_user_custom_field",
            "add_form_field",
            "delete_user_custom_field",
            "delete_form_field",
            "initialize_default_form_configs",
            "publish_form_configuration",
            "set_form_role_config",
            "update_form_field",
        ] {
            let contract = stdb_client::reducer_contract(reducer).expect(reducer);
            assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
            assert_eq!(contract.organization_position, Some(0), "{reducer}");
            assert_eq!(contract.company_position, None, "{reducer}");
        }

        let seed = stdb_client::reducer_contract("seed_organization_form_configs")
            .expect("seed_organization_form_configs");
        assert_eq!(seed.exposure, Exposure::Denied);
        assert_eq!(seed.organization_position, Some(0));
        assert_eq!(seed.company_position, None);

        for reducer in [
            "delete_record_custom_field_values",
            "set_record_custom_field_values",
        ] {
            let contract = stdb_client::reducer_contract(reducer).expect(reducer);
            assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
            assert_eq!(contract.organization_position, Some(0), "{reducer}");
            assert_eq!(contract.company_position, Some(1), "{reducer}");
        }
    }

    #[test]
    fn interactive_integration_operations_are_exposed_but_machine_callbacks_are_denied() {
        for reducer in [
            "create_whatsapp_business_account",
            "delete_integration",
            "delete_whatsapp_business_account",
            "set_whatsapp_primary_account",
            "update_whatsapp_business_account",
        ] {
            let contract = stdb_client::reducer_contract(reducer).expect(reducer);
            assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
            assert_eq!(contract.organization_position, Some(0), "{reducer}");
            assert_eq!(contract.company_position, None, "{reducer}");
        }

        let create_drive = stdb_client::reducer_contract("create_google_drive_connection")
            .expect("create_google_drive_connection");
        assert_eq!(create_drive.exposure, Exposure::Session);
        assert_eq!(create_drive.organization_position, Some(0));
        assert_eq!(create_drive.company_position, Some(1));

        let update_drive = stdb_client::reducer_contract("update_google_drive_connection")
            .expect("update_google_drive_connection");
        assert_eq!(update_drive.exposure, Exposure::Session);
        assert_eq!(update_drive.organization_position, Some(1));
        assert_eq!(update_drive.company_position, None);

        let archive = stdb_client::reducer_contract("archive_ai_chat_session")
            .expect("archive_ai_chat_session");
        assert_eq!(archive.exposure, Exposure::Session);
        assert_eq!(archive.organization_position, Some(0));
        assert_eq!(archive.company_position, Some(1));

        assert_eq!(
            stdb_client::company_scope_paths("create_whatsapp_business_account").len(),
            1
        );

        for reducer in [
            "record_google_drive_sync",
            "record_google_drive_sync_error",
            "record_whatsapp_health_check",
            "record_whatsapp_message_sent",
            "update_integration_status",
            "update_whatsapp_verification_status",
        ] {
            let contract = stdb_client::reducer_contract(reducer).expect(reducer);
            assert_eq!(contract.exposure, Exposure::Denied, "{reducer}");
        }
    }

    #[test]
    fn internal_route_authorities_are_narrow_and_non_interchangeable() {
        assert!(InternalRouteAuthority::InvitationCreation.permits("create_user_invite"));
        assert!(!InternalRouteAuthority::InvitationCreation.permits("add_org_member"));
        assert!(!InternalRouteAuthority::InvitationAcceptance.permits("create_user_invite"));
        assert!(InternalRouteAuthority::PasswordRecovery.permits("bind_password_reset_token"));
        assert!(!InternalRouteAuthority::PasswordRecovery.permits("project_user_profile"));
        assert!(InternalRouteAuthority::ProviderWebhook.permits("receive_crm_provider_message"));
        assert!(!InternalRouteAuthority::ProviderWebhook.permits("add_org_member"));
        assert!(InternalRouteAuthority::InvitationAcceptance.permits("bind_user_profile"));
        assert!(!InternalRouteAuthority::InvitationAcceptance.permits("set_billing_status"));
    }

    #[test]
    fn internal_route_scope_rejects_missing_or_foreign_organization() {
        let contract = stdb_client::reducer_contract("record_crm_provider_delivery")
            .expect("provider delivery contract");
        let args = [json!(42), json!({})];
        assert!(validate_internal_organization_scope(contract, &args, Some(42)).is_ok());
        assert!(matches!(
            validate_internal_organization_scope(contract, &args, Some(43)),
            Err(ApiError::Forbidden(_))
        ));
        assert!(matches!(
            validate_internal_organization_scope(contract, &args, None),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn organization_seeded_reference_reducer_is_session_scoped() {
        let contract = stdb_client::reducer_contract("create_country").expect("create_country");
        assert_eq!(contract.exposure, Exposure::Session);
        assert_eq!(contract.organization_position, Some(0));
        assert!(contract.company_position.is_none());
        assert!(contract.unscoped_reason.is_none());
        assert!(validate_reducer_scope(contract, &[json!(7)], 7).is_ok());
        assert!(matches!(
            validate_reducer_scope(contract, &[json!(8)], 7),
            Err(ApiError::Forbidden(_))
        ));
    }

    #[test]
    fn named_command_injects_organization_at_the_contract_position() {
        let contract = stdb_client::reducer_contract("assign_role").expect("assign_role");
        let args = named_command_args(
            contract,
            json!({
                "user_identity": {},
                "role_id": 9,
                "params": {}
            }),
            7,
        )
        .expect("valid named command");

        assert_eq!(args, vec![json!({}), json!(9), json!(7), json!({})]);
    }

    #[test]
    fn reducer_permission_denial_maps_upstream_530_to_forbidden() {
        let error = anyhow::Error::new(StdbClientError::Http(
            "530 <unknown status code>".into(),
            "Permission denied: write on account_move".into(),
        ));
        assert!(matches!(
            map_reducer_error(error),
            ApiError::Forbidden(message) if message == "Permission denied: write on account_move"
        ));
    }

    #[test]
    fn reducer_validation_maps_upstream_530_to_unprocessable() {
        let error = anyhow::Error::new(StdbClientError::Http(
            "530 <unknown status code>".into(),
            "currency_id is required".into(),
        ));
        assert!(matches!(
            map_reducer_error(error),
            ApiError::Unprocessable(message) if message == "currency_id is required"
        ));
    }

    #[test]
    fn named_command_rejects_client_supplied_tenant_and_missing_fields() {
        let contract = stdb_client::reducer_contract("create_lead").expect("create_lead");
        assert!(matches!(
            named_command_args(contract, json!({ "organization_id": 99, "params": {} }), 7,),
            Err(ApiError::Unprocessable(_))
        ));
        assert!(matches!(
            named_command_args(contract, json!({}), 7),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[test]
    fn named_command_rejects_camel_case_forged_organization_field() {
        let contract = stdb_client::reducer_contract("create_lead").expect("create_lead");
        assert!(matches!(
            named_command_args(
                contract,
                json!({ "organizationId": 99, "params": {} }),
                7,
            ),
            Err(ApiError::Unprocessable(message))
                if message.contains("server-owned fields")
        ));
    }

    #[test]
    fn named_command_accepts_camel_case_without_allowing_alias_duplicates() {
        let contract =
            stdb_client::reducer_contract("confirm_sales_order").expect("confirm_sales_order");
        let args = named_command_args(contract, json!({ "companyId": 9, "orderId": 12 }), 7)
            .expect("camel-case input");
        assert_eq!(args, vec![json!(7), json!(9), json!(12)]);
        assert!(matches!(
            named_command_args(
                contract,
                json!({ "companyId": 9, "company_id": 9, "orderId": 12 }),
                7,
            ),
            Err(ApiError::Unprocessable(_))
        ));
    }

    #[test]
    fn named_command_preserves_sats_options_for_central_contract_normalization() {
        let contract = stdb_client::reducer_contract("create_workflow").expect("create_workflow");
        let args = named_command_args(
            contract,
            json!({
                "companyId": { "some": 42 },
                "params": { "metadata": { "none": [] } }
            }),
            7,
        )
        .expect("valid named command");
        assert_eq!(args[0], json!(7));
        assert_eq!(args[1], json!({ "some": 42 }));
        // Composite fields must retain SATS option encoding for SpacetimeDB.
        assert_eq!(args[2]["metadata"], json!({ "none": [] }));

        let args = named_command_args(
            contract,
            json!({
                "companyId": { "none": [] },
                "params": { "metadata": null }
            }),
            7,
        )
        .expect("nullable named command");
        assert_eq!(args[1], json!({ "none": [] }));
    }
}
