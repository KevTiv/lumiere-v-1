//! Tenant-owned privacy settings and live, scope-bound harness policy evaluation.
use std::{
    collections::{BTreeMap, BTreeSet},
    sync::Arc,
};

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::{header::CACHE_CONTROL, HeaderValue, Request},
    middleware::{self, Next},
    response::Response,
    routing::get,
    Json, Router,
};
use lumiere_policy_core::tenant_privacy::{
    EffectivePrivacy, PrivacyPolicyDocument, ProtectedOperation, ProtectedOperationDescriptor,
    ProtectedRelease, TenantPrivacyPolicy, PROTECTED_OPERATIONS,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use crate::{
    commands::dispatch_session_reducer,
    error::ApiError,
    query_exec::resolve_membership_company_id,
    session::{load_field_access_context, ApiSession},
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/ai/harness/privacy-policy",
            get(get_policy).put(put_policy).post(preview_policy),
        )
        .route("/ai/harness/privacy-policy/effective", get(get_effective))
        .layer(DefaultBodyLimit::max(40_960))
        .route_layer(middleware::from_fn(no_store))
}

async fn no_store(request: Request<Body>, next: Next) -> Response {
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PolicyResponse {
    organization_id: String,
    #[serde(flatten)]
    document: PrivacyPolicyDocument,
    field_catalog: &'static BTreeSet<String>,
    operation_catalog: &'static [ProtectedOperationDescriptor],
}

impl PolicyResponse {
    fn new(organization_id: u64, document: PrivacyPolicyDocument) -> Self {
        Self {
            organization_id: organization_id.to_string(),
            document,
            field_catalog: stdb_auth::harness_privacy_fields(),
            operation_catalog: PROTECTED_OPERATIONS,
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct SavePolicy {
    expected_organization_id: String,
    expected_revision: u64,
    policy: TenantPrivacyPolicy,
}

fn require_expected_organization(expected: &str, current: u64) -> Result<(), ApiError> {
    let expected = expected
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && id.to_string() == expected)
        .ok_or_else(|| ApiError::BadRequest("Invalid expected organization ID".into()))?;
    if expected != current {
        return Err(ApiError::Conflict(
            "The session organization changed. Reload the current organization's privacy policy."
                .into(),
        ));
    }
    Ok(())
}

async fn require_policy_admin(
    state: &AppState,
    context: &TrustedOperationContext,
) -> Result<(), ApiError> {
    let denied =
        || ApiError::Forbidden("Harness setup requires organization settings authority".into());
    if !stdb_auth::permission_allowed(context.field_access(), "organization", "write") {
        return Err(denied());
    }
    context.require_current_placement(&state.organization_placements)?;
    let org = context.organization_id();
    let identity =
        stdb_auth::identity_sql_literal(context.actor_identity()).map_err(ApiError::Internal)?;
    let delegates = context.client().query_sql(&format!(
        "SELECT id FROM delegated_admin_scope WHERE organization_id = {org} AND user_identity = {identity} AND is_active = true LIMIT 1"
    ))
    .await
    .map_err(ApiError::unavailable)?;
    if !delegates.is_empty() {
        return Err(denied());
    }
    Ok(())
}

async fn read_policy(state: &AppState, org: u64) -> Result<PrivacyPolicyDocument, ApiError> {
    let rows = state
        .stdb
        .with_query_limits(2, 262_144)
        .map_err(ApiError::internal)?
        .query_sql(&format!(
            "SELECT feature_flags FROM organization_settings WHERE organization_id = {org} LIMIT 2"
        ))
        .await
        .map_err(ApiError::unavailable)?;
    stdb_auth::harness_privacy_document(&rows)
        .map_err(|detail| ApiError::Unavailable(detail.into()))
}

pub(crate) async fn resolve_effective(
    state: &AppState,
    context: &TrustedOperationContext,
) -> Result<EffectivePrivacy, ApiError> {
    context.require_current_placement(&state.organization_placements)?;
    let document = read_policy(state, context.organization_id()).await?;
    let access = context.field_access();
    Ok(document.for_actor(&access.role_ids, context.actor_identity()))
}

pub(super) fn operation_allowed(
    access: &stdb_auth::FieldAccessContext,
    privacy: &EffectivePrivacy,
    operation: ProtectedOperation,
) -> bool {
    if !privacy.allows(operation) {
        return false;
    }
    let reads = |resource, fields: &[&str]| {
        fields.iter().all(|field| {
            stdb_auth::has_resource_field_read_permission(Some(access), resource, field)
        })
    };
    match operation {
        ProtectedOperation::ProductDiscountComparisonV1 => reads("products", &["id", "name"]),
        ProtectedOperation::ExpensePostingReviewV1 => {
            stdb_auth::permission_allowed(access, "report", "read")
                && reads(
                    "expenses",
                    &[
                        "id",
                        "state",
                        "sheet_id",
                        "date",
                        "total_amount",
                        "currency_id",
                        "line_kind",
                        "has_receipt",
                        "policy_hold",
                        "fraud_hold",
                    ],
                )
                && reads("expense-sheets", &["id", "account_move_id"])
                && reads("account-moves", &["id", "state"])
        }
    }
}

pub(crate) async fn authorize_operation(
    state: &AppState,
    session: &ApiSession,
    company_id: u64,
    operation: ProtectedOperation,
) -> Result<(TrustedOperationContext, u64), ApiError> {
    let context = TrustedOperationContext::for_resource_read(state, session)?;
    context.require_current_placement(&state.organization_placements)?;
    let company_id = resolve_membership_company_id(
        &state.stdb,
        context.organization_id(),
        context.actor_identity(),
        Some(company_id),
        "Protected operation company scope mismatch",
    )
    .await?;
    let context = context.with_company_scope(vec![company_id])?;
    let privacy = resolve_effective(state, &context).await?;
    if !operation_allowed(context.field_access(), &privacy, operation) {
        return Err(ApiError::Forbidden(
            "This protected operation is unavailable for your role".into(),
        ));
    }
    Ok((context, privacy.revision))
}

pub(crate) async fn reauthorize_operation(
    state: &AppState,
    session: &mut ApiSession,
    company_id: u64,
    operation: ProtectedOperation,
    admitted: &TrustedOperationContext,
    policy_revision: u64,
) -> Result<TrustedOperationContext, ApiError> {
    admitted.require_company_scope(&[company_id])?;
    session.field_access = load_field_access_context(
        &state.stdb,
        admitted.actor_identity(),
        admitted.organization_id(),
    )
    .await
    .map_err(ApiError::Internal)?;
    let (fresh, fresh_revision) =
        authorize_operation(state, session, company_id, operation).await?;
    if fresh_revision != policy_revision
        || fresh.actor_identity() != admitted.actor_identity()
        || fresh.organization_id() != admitted.organization_id()
        || fresh.placement_generation()? != admitted.placement_generation()?
    {
        return Err(ApiError::Forbidden(
            "Protected operation authority changed. Run the operation again.".into(),
        ));
    }
    fresh.require_current_placement(&state.organization_placements)?;
    Ok(fresh)
}

async fn get_policy(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
) -> Result<Json<PolicyResponse>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    require_policy_admin(&state, &context).await?;
    let organization_id = context.organization_id();
    Ok(Json(PolicyResponse::new(
        organization_id,
        read_policy(&state, organization_id).await?,
    )))
}

async fn put_policy(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(request): Json<SavePolicy>,
) -> Result<Json<PolicyResponse>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let org = context.organization_id();
    require_expected_organization(&request.expected_organization_id, org)?;
    require_policy_admin(&state, &context).await?;
    stdb_auth::validate_harness_privacy_fields(&request.policy)
        .map_err(|detail| ApiError::BadRequest(detail.into()))?;
    let previous = read_policy(&state, org).await?;
    let revision_conflict = || {
        ApiError::Conflict(
            "Harness privacy policy changed. Reload the current policy and retry.".into(),
        )
    };
    if previous.revision != request.expected_revision {
        return Err(revision_conflict());
    }
    let document = PrivacyPolicyDocument {
        revision: previous
            .revision
            .checked_add(1)
            .ok_or_else(revision_conflict)?,
        policy: request.policy,
    };
    let flag = document
        .encode_flag()
        .map_err(|detail| ApiError::BadRequest(detail.into()))?;
    context.require_current_placement(&state.organization_placements)?;
    let result = dispatch_session_reducer(
        &state,
        &session,
        "upsert_organization_settings",
        json!([org, {
            "module_config": {"none": []},
            "feature_flags": [flag],
            "integration_keys": {"none": []},
            "metadata": {"none": []}
        }]),
    )
    .await;
    let persisted = read_policy(&state, org).await?;
    if persisted == document {
        return Ok(Json(PolicyResponse::new(org, persisted)));
    }
    if persisted.revision != request.expected_revision {
        return Err(revision_conflict());
    }
    result
        .map_err(|_| ApiError::Unavailable("Harness privacy policy could not be saved".into()))?;
    Err(ApiError::Unavailable(
        "Harness privacy policy write could not be verified".into(),
    ))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PreviewPolicy {
    expected_organization_id: String,
    company_id: String,
    actor_identity: String,
    policy: TenantPrivacyPolicy,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PrivacyPreview {
    privacy: EffectivePrivacy,
    may_read_buying_price: bool,
    may_compare_margin: bool,
    may_see_winner: bool,
    may_release_winner_to_model: bool,
    operations: BTreeMap<ProtectedOperation, OperationPreview>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OperationPreview {
    allowed: bool,
    external_release: bool,
}

async fn preview_policy(
    State(state): State<Arc<AppState>>,
    OrgSession { session, .. }: OrgSession,
    Json(request): Json<PreviewPolicy>,
) -> Result<Json<PrivacyPreview>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    require_expected_organization(&request.expected_organization_id, context.organization_id())?;
    require_policy_admin(&state, &context).await?;
    let company_id = request
        .company_id
        .parse::<u64>()
        .ok()
        .filter(|id| *id != 0 && id.to_string() == request.company_id)
        .ok_or_else(|| ApiError::BadRequest("Invalid company ID".into()))?;
    let actor_identity = request.actor_identity.trim().to_ascii_lowercase();
    let actor_identity = actor_identity.strip_prefix("0x").unwrap_or(&actor_identity);
    if actor_identity.len() != 64 || !actor_identity.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::BadRequest("Invalid member identity".into()));
    }
    let document = PrivacyPolicyDocument {
        revision: 1,
        policy: request.policy,
    };
    stdb_auth::validate_harness_privacy_fields(&document.policy)
        .map_err(|detail| ApiError::BadRequest(detail.into()))?;
    document
        .encode_flag()
        .map_err(|detail| ApiError::BadRequest(detail.into()))?;
    let org = context.organization_id();
    let access = load_field_access_context(&state.stdb, actor_identity, org)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(|| ApiError::NotFound("Active organization member not found".into()))?;
    resolve_membership_company_id(
        &state.stdb,
        org,
        actor_identity,
        Some(company_id),
        "Member cannot use the selected company",
    )
    .await?;
    context.require_current_placement(&state.organization_placements)?;
    let privacy = document.for_actor(&access.role_ids, actor_identity);
    let operations: BTreeMap<_, _> = PROTECTED_OPERATIONS
        .iter()
        .map(|descriptor| {
            let external_release = match descriptor.release {
                ProtectedRelease::InitiatingActor => false,
            };
            (
                descriptor.id,
                OperationPreview {
                    allowed: operation_allowed(&access, &privacy, descriptor.id),
                    external_release,
                },
            )
        })
        .collect();
    let margin = &operations[&ProtectedOperation::ProductDiscountComparisonV1];
    Ok(Json(PrivacyPreview {
        privacy,
        may_read_buying_price: stdb_auth::has_resource_field_read_permission(
            Some(&access),
            "products",
            "standard_price",
        ),
        may_compare_margin: margin.allowed,
        may_see_winner: margin.allowed,
        may_release_winner_to_model: margin.external_release,
        operations,
    }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct EffectiveQuery {
    company_id: u64,
    operation: Option<ProtectedOperation>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopedOperation {
    id: ProtectedOperation,
    allowed: bool,
    external_release: bool,
    placement_generation: u64,
    policy_revision: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ScopedPrivacy {
    organization_id: u64,
    company_id: u64,
    actor_identity: String,
    privacy: EffectivePrivacy,
    #[serde(skip_serializing_if = "Option::is_none")]
    operation: Option<ScopedOperation>,
}

async fn get_effective(
    State(state): State<Arc<AppState>>,
    Query(query): Query<EffectiveQuery>,
    OrgSession { session, .. }: OrgSession,
) -> Result<Json<ScopedPrivacy>, ApiError> {
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company_id = resolve_membership_company_id(
        &state.stdb,
        context.organization_id(),
        context.actor_identity(),
        Some(query.company_id),
        "Harness privacy policy company scope mismatch",
    )
    .await?;
    let privacy = resolve_effective(&state, &context).await?;
    let operation = query
        .operation
        .map(|id| {
            Ok::<_, ApiError>(ScopedOperation {
                id,
                allowed: operation_allowed(context.field_access(), &privacy, id),
                external_release: match id.descriptor().release {
                    ProtectedRelease::InitiatingActor => false,
                },
                placement_generation: context.placement_generation()?.get(),
                policy_revision: privacy.revision,
            })
        })
        .transpose()?;
    Ok(Json(ScopedPrivacy {
        organization_id: context.organization_id(),
        company_id,
        actor_identity: context.actor_identity().to_owned(),
        privacy,
        operation,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn stale_organization_draft_cannot_save_or_preview() {
        crate::install_rustls_crypto_provider();
        let state = Arc::new(AppState::new(crate::session::test_support::test_config(
            Some("synthetic-authority"),
        )));
        let session = || {
            let identity = "ab".repeat(32);
            OrgSession {
                session: ApiSession {
                    stdb_token: "synthetic-actor".into(),
                    identity_hex: identity.clone(),
                    organization_id: Some(1),
                    field_access: Some(stdb_auth::FieldAccessContext {
                        organization_id: 1,
                        identity_hex: identity,
                        is_superuser: true,
                        ..Default::default()
                    }),
                },
                organization_id: 1,
            }
        };
        let save = put_policy(
            State(state.clone()),
            session(),
            Json(SavePolicy {
                expected_organization_id: "2".into(),
                expected_revision: 0,
                policy: TenantPrivacyPolicy::default(),
            }),
        )
        .await;
        assert!(matches!(save, Err(ApiError::Conflict(_))));
        let preview = preview_policy(
            State(state),
            session(),
            Json(PreviewPolicy {
                expected_organization_id: "2".into(),
                company_id: "1".into(),
                actor_identity: "ab".repeat(32),
                policy: TenantPrivacyPolicy::default(),
            }),
        )
        .await;
        assert!(matches!(preview, Err(ApiError::Conflict(_))));
        assert!(require_expected_organization(&u64::MAX.to_string(), u64::MAX).is_ok());
        assert!(require_expected_organization("01", 1).is_err());
        assert_eq!(
            serde_json::to_value(PolicyResponse::new(
                u64::MAX,
                PrivacyPolicyDocument::default()
            ))
            .unwrap()["organizationId"],
            u64::MAX.to_string()
        );
    }

    #[test]
    fn expense_review_requires_its_own_grant_and_permission_to_read_evidence() {
        let operation = ProtectedOperation::ExpensePostingReviewV1;
        let privacy = PrivacyPolicyDocument {
            revision: 1,
            policy: TenantPrivacyPolicy {
                operation_grants: BTreeMap::from([(operation, true)]),
                ..Default::default()
            },
        }
        .for_actor(&[], "");
        let mut access = stdb_auth::FieldAccessContext {
            role_id: 7,
            role_permissions: vec![
                "report:read".into(),
                "hr_expense:read".into(),
                "expense_sheet:read".into(),
            ],
            ..Default::default()
        };
        assert!(!operation_allowed(&access, &privacy, operation));
        access.role_permissions.push("account_move:read".into());
        assert!(operation_allowed(&access, &privacy, operation));
        access
            .field_permissions
            .push(stdb_auth::FieldPermissionLike {
                id: None,
                organization_id: None,
                role_id: Some(access.role_id),
                resource: "expense_sheet".into(),
                action: "read".into(),
                allowed_fields: vec!["state".into()],
                subject_user_hex: None,
                subject_role_id: None,
            });
        assert!(!operation_allowed(&access, &privacy, operation));
        let absent = PrivacyPolicyDocument::default().for_actor(&[], "");
        access.is_superuser = true;
        assert!(!operation_allowed(&access, &absent, operation));
    }
}
