//! Administrator action that links this server to one enrolled WhatsApp sender,
//! or lists what still has to be configured. It never returns secret values.
use std::sync::Arc;

use axum::{
    extract::{Path, State},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};

use super::{
    connection, enabled,
    operator::{sending_switched_on, source},
    protocol::{absent, field, optional_id, row_u64},
    secret, store,
};
use crate::{
    auth_password::is_usable_admin_token, cold_tier::pg_pool,
    commands::dispatch_crm_provider_principal_registration, error::ApiError,
    query_exec::resolve_membership_company_id, state::AppState,
    trusted_context::TrustedOperationContext, web_session::OrgSession,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ConnectRequest {
    company_id: String,
}

/// Something an administrator or operator still has to do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
struct Gap {
    code: &'static str,
    message: &'static str,
}

const fn gap(code: &'static str, message: &'static str) -> Gap {
    Gap { code, message }
}

fn is_true(row: &Value, name: &str) -> bool {
    field(row, name).and_then(Value::as_bool) == Some(true)
}

/// Settings an administrator controls on the account itself.
fn account_gaps(row: &Value) -> Vec<Gap> {
    let events: Vec<&str> = field(row, "subscribed_webhook_events")
        .and_then(Value::as_array)
        .map(|events| events.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let mut gaps = Vec::new();
    if !is_true(row, "is_active") || !field(row, "deleted_at").is_some_and(absent) {
        gaps.push(gap(
            "account_inactive",
            "The WhatsApp account is inactive or deleted.",
        ));
    }
    if !is_true(row, "messaging_enabled") {
        gaps.push(gap(
            "messaging_disabled",
            "Turn on Messaging for the account.",
        ));
    }
    if !is_true(row, "webhook_enabled") {
        gaps.push(gap(
            "webhook_disabled",
            "Turn on Webhook enabled for the account.",
        ));
    }
    if !["messages", "message_status"]
        .iter()
        .all(|event| events.contains(event))
    {
        gaps.push(gap(
            "events_missing",
            "Subscribe the account to messages and message_status.",
        ));
    }
    gaps
}

fn enrolled(row: &Value, organization: u64, account: u64) -> bool {
    let text = |name| field(row, name).and_then(Value::as_str).unwrap_or_default();
    connection::binding(text("business_account_id"), text("phone_number_id")).is_ok_and(|bound| {
        bound.organization_id == organization
            && bound.account_id == account
            && bound.credentials_reference == text("credentials_reference")
    })
}

/// Settings the platform operator controls on the server.
async fn server_gaps(state: &AppState) -> Vec<Gap> {
    let mut gaps = Vec::new();
    if !enabled() {
        gaps.push(gap(
            "transport_disabled",
            "WhatsApp is switched off on the server.",
        ));
    }
    if secret("LUMIERE_WHATSAPP_WEBHOOK_APP_SECRET").is_err()
        || secret("LUMIERE_WHATSAPP_META_VERIFY_TOKEN").is_err()
    {
        gaps.push(gap(
            "webhook_secrets_missing",
            "The Meta app secret or verify token is not set on the server.",
        ));
    }
    let stored = match pg_pool::required_pool() {
        Ok(pool) => store::verify(pool).await.is_ok(),
        Err(_) => false,
    };
    if !stored {
        gaps.push(gap(
            "storage_unavailable",
            "WhatsApp message storage is not installed or reachable.",
        ));
    }
    if !state
        .config
        .stdb_server_token
        .as_deref()
        .is_some_and(is_usable_admin_token)
    {
        gaps.push(gap(
            "server_identity_missing",
            "The server has no identity to link.",
        ));
    }
    gaps
}

fn sending_gaps(organization: u64, account: u64) -> Vec<Gap> {
    let mut gaps = Vec::new();
    if !sending_switched_on() {
        gaps.push(gap(
            "sending_disabled",
            "Sending is switched off on the server.",
        ));
    }
    if source::transport().is_err() {
        gaps.push(gap(
            "graph_version_missing",
            "The Meta Graph version is not set on the server.",
        ));
    }
    if source::sender_timezone(organization, account).is_err() {
        gaps.push(gap(
            "timezone_missing",
            "This account has no time zone for quiet hours on the server.",
        ));
    }
    gaps
}

fn identity_text(value: &Value) -> Option<String> {
    value
        .as_str()
        .or_else(|| value.get("__identity__").and_then(Value::as_str))
        .and_then(stdb_client::normalize_spacetime_identity_header)
}

async fn already_linked(
    state: &AppState,
    organization: u64,
    account: u64,
    server: &str,
) -> Result<bool, ApiError> {
    let rows = state
        .stdb
        .query_sql(&format!(
            "SELECT executor_identity FROM crm_provider_principal \
             WHERE organization_id = {organization} AND provider_account_id = {account} \
             AND is_active = true LIMIT 2"
        ))
        .await
        .map_err(ApiError::unavailable)?;
    let [row] = rows.as_slice() else {
        return Ok(false);
    };
    Ok(field(row, "executor_identity")
        .and_then(identity_text)
        .as_deref()
        == Some(server))
}

async fn connect(
    State(state): State<Arc<AppState>>,
    Path(account): Path<u64>,
    OrgSession {
        session,
        organization_id: organization,
    }: OrgSession,
    Json(request): Json<ConnectRequest>,
) -> Result<Json<Value>, ApiError> {
    let requested = super::operator::company(&request.company_id)?;
    let context = TrustedOperationContext::for_resource_read(&state, &session)?;
    let company = resolve_membership_company_id(
        context.client(),
        organization,
        context.actor_identity(),
        Some(requested),
        "WhatsApp company scope mismatch",
    )
    .await?;
    if !stdb_auth::permission_allowed(context.field_access(), "integrations", "write") {
        return Err(ApiError::Forbidden(
            "missing permission integrations:write".into(),
        ));
    }
    let rows = state
        .stdb
        .query_sql(&format!(
            "SELECT * FROM whatsapp_business_account \
             WHERE organization_id = {organization} AND id = {account} LIMIT 2"
        ))
        .await
        .map_err(ApiError::unavailable)?;
    let [row] = rows.as_slice() else {
        return Err(ApiError::NotFound("WhatsApp account not found".into()));
    };
    if row_u64(row, "organization_id") != Some(organization)
        || optional_id(row, "company_id")?.is_some_and(|owner| owner != company)
    {
        return Err(ApiError::NotFound("WhatsApp account not found".into()));
    }

    let mut missing = account_gaps(row);
    if !enrolled(row, organization, account) {
        missing.push(gap(
            "not_enrolled",
            "The server's enrollment does not match this account's business account ID, phone number ID and credentials reference.",
        ));
    }
    missing.extend(server_gaps(&state).await);

    let connected = missing.is_empty();
    if connected {
        let server = state
            .stdb
            .authenticated_identity()
            .await
            .map_err(ApiError::unavailable)?;
        // Registration retires the current link, so leave a correct one alone.
        if !already_linked(&state, organization, account, &server).await? {
            dispatch_crm_provider_principal_registration(
                &state, &session, company, account, &server,
            )
            .await?;
        }
    }
    let sending_missing = sending_gaps(organization, account);
    Ok(Json(json!({
        "accountId": account.to_string(),
        "connected": connected,
        "missing": missing,
        "sendingReady": connected && sending_missing.is_empty(),
        "sendingMissing": sending_missing,
    })))
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new().route("/whatsapp/accounts/:account_id/connect", post(connect))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account() -> Value {
        json!({
            "is_active": true, "deleted_at": {"none": []}, "messaging_enabled": true,
            "webhook_enabled": true, "subscribed_webhook_events": ["messages", "message_status"],
        })
    }

    fn codes(row: &Value) -> Vec<&'static str> {
        account_gaps(row).iter().map(|gap| gap.code).collect()
    }

    #[test]
    fn a_complete_account_has_no_gaps() {
        assert!(codes(&account()).is_empty());
    }

    #[test]
    fn every_unfinished_account_setting_is_reported_together() {
        let mut row = account();
        row["deleted_at"] = json!({"some": 1});
        row["messaging_enabled"] = json!(false);
        row["webhook_enabled"] = json!(false);
        row["subscribed_webhook_events"] = json!(["messages"]);
        assert_eq!(
            codes(&row),
            [
                "account_inactive",
                "messaging_disabled",
                "webhook_disabled",
                "events_missing"
            ]
        );
        assert_eq!(codes(&json!({})).len(), 4);
    }

    #[test]
    fn requests_cannot_choose_the_linked_identity() {
        assert!(serde_json::from_value::<ConnectRequest>(
            json!({"companyId": "1", "executorIdentity": "0xabc"})
        )
        .is_err());
    }
}
