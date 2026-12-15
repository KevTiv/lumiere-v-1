//! Supply the web SDK with account identifiers only after actor and company authorization.
use crate::{
    error::ApiError, query_exec::resolve_membership_company_id,
    routes::whatsapp_webhooks::active_meta_numbers, state::AppState,
    trusted_context::TrustedOperationContext, web_session::resolve_session,
};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::{permission_allowed, FieldAccessContext};
use tower_cookies::Cookies;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Scope {
    organization_id: u64,
    company_id: u64,
}

fn authorized(access: &FieldAccessContext, scope: &Scope) -> bool {
    scope.company_id != 0
        && scope.organization_id != 0
        && scope.organization_id == access.organization_id
        && permission_allowed(access, "integrations", "read")
        && permission_allowed(access, "operational_message", "read")
}

pub(super) async fn accounts(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    if !authorized(context.field_access(), &scope) {
        return Err(ApiError::Forbidden("WhatsApp account access denied".into()));
    }

    let org = context.organization_id();
    let company = resolve_membership_company_id(
        context.client(),
        org,
        context.actor_identity(),
        Some(scope.company_id),
        "WhatsApp company access denied",
    )
    .await?;
    let accounts = active_meta_numbers(&context, company).await?;
    context.require_current_placement(&state.organization_placements)?;
    let rows = accounts.into_iter().map(|(account, business, phone)| {
        json!({"accountId":account.to_string(), "businessAccountId":business, "phoneNumberId":phone})
    }).collect::<Vec<_>>();
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok((
        headers,
        Json(json!({
            "organizationId":org.to_string(), "companyId":company.to_string(), "accounts":rows,
        })),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sdk_discovery_requires_both_permissions_and_matching_scope() {
        let mut access = FieldAccessContext {
            organization_id: 7,
            role_permissions: vec!["integrations:read".into()],
            ..Default::default()
        };
        let mut scope = Scope {
            organization_id: 7,
            company_id: 2,
        };
        assert!(!authorized(&access, &scope));
        access
            .role_permissions
            .push("operational_message:read".into());
        assert!(authorized(&access, &scope));
        access.role_permissions.remove(0);
        assert!(!authorized(&access, &scope));
        access.is_superuser = true;
        scope.organization_id = 8;
        assert!(!authorized(&access, &scope));
        scope.organization_id = 7;
        scope.company_id = 0;
        assert!(!authorized(&access, &scope));
    }
}
