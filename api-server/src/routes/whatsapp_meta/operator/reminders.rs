//! Queue a single, reviewed staff reminder. A reply is never an ERP decision.
mod target;
#[cfg(test)]
mod tests;

use super::{projection::Detail, send_enabled, source};
use crate::{
    auth_password::identity_cell_to_hex,
    commands::dispatch_session_reducer,
    error::ApiError,
    query_exec::resolve_membership_company_id,
    routes::whatsapp_meta::protocol::{absent, enum_tag, field, row_u64},
    session::load_field_access_context,
    state::AppState,
    trusted_context::TrustedOperationContext,
    web_session::OrgSession,
};
use axum::{
    extract::{Path, State},
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use target::{Kind, Target};

fn denied() -> ApiError {
    ApiError::Forbidden("The review or verified staff recipient is unavailable".into())
}

/// Deployment-owned bindings pin the exact verified number. Neither editable
/// CRM employee fields nor an inbound WhatsApp sender establish staff identity.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    organization_id: u64,
    company_id: u64,
    user_identity: String,
    conversation_id: u64,
    phone_identity_id: u64,
    e164_sha256: String,
}

impl Binding {
    fn select(encoded: &str, org: u64, company: u64, reviewer: &str) -> Result<Self, ApiError> {
        if encoded.len() > 524288 {
            return Err(denied());
        }
        let mut bindings: Vec<Self> = serde_json::from_str(encoded).map_err(|_| denied())?;
        bindings.retain(|entry| entry.organization_id == org && entry.company_id == company);
        let index = bindings
            .iter()
            .position(|entry| entry.user_identity == reviewer)
            .ok_or_else(denied)?;
        let selected = bindings.swap_remove(index);
        if selected.conversation_id == 0
            || selected.phone_identity_id == 0
            || bindings.iter().any(|entry| {
                entry.user_identity == reviewer
                    || entry.conversation_id == selected.conversation_id
                    || entry.phone_identity_id == selected.phone_identity_id
                    || entry.e164_sha256 == selected.e164_sha256
            })
        {
            return Err(denied());
        }
        Ok(selected)
    }

    fn verify(&self, conversation: &Value, phone: &Value) -> Result<(), ApiError> {
        let number = field(phone, "normalized_e164")
            .and_then(Value::as_str)
            .ok_or_else(denied)?;
        let matches = row_u64(conversation, "id") == Some(self.conversation_id)
            && conversation["status"] == "open"
            && enum_tag(&conversation["channel"]) == Some("WhatsApp")
            && row_u64(conversation, "phone_identity_id") == Some(self.phone_identity_id)
            && row_u64(phone, "id") == Some(self.phone_identity_id)
            && row_u64(conversation, "contact_id")
                .is_some_and(|id| id > 0 && row_u64(phone, "contact_id") == Some(id))
            && enum_tag(&phone["kind"]) == Some("WhatsApp")
            && field(phone, "verification_state").and_then(enum_tag) == Some("Verified")
            && field(phone, "archived_at").is_some_and(absent)
            && hex::encode(Sha256::digest(number.as_bytes())) == self.e164_sha256;
        if !matches {
            return Err(denied());
        }
        Ok(())
    }
}

async fn binding(
    state: &AppState,
    context: &TrustedOperationContext,
    target: Target,
) -> Result<Binding, ApiError> {
    let org = context.organization_id();
    context.require_company_scope(&[target.company])?;
    context.require_current_placement(&state.organization_placements)?;
    let reviewer = target.resolve(state, context).await?;
    let encoded = std::env::var("LUMIERE_WHATSAPP_STAFF_BINDINGS").map_err(|_| denied())?;
    let entry = Binding::select(&encoded, org, target.company, &reviewer)?;
    resolve_membership_company_id(
        &state.stdb,
        org,
        &reviewer,
        Some(target.company),
        "Staff company changed",
    )
    .await?;
    let access = load_field_access_context(&state.stdb, &reviewer, org)
        .await
        .map_err(ApiError::Internal)?
        .ok_or_else(denied)?;
    let resource = match target.kind {
        Kind::Warehouse => "warehouse-sync-intents",
        Kind::Task => "workflows",
    };
    if !stdb_auth::has_resource_read_permission(Some(&access), resource) {
        return Err(denied());
    }
    context.require_current_placement(&state.organization_placements)?;
    Ok(entry)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    organization_id: String,
    company_id: String,
    expected_actor: String,
}

pub(super) async fn queue(
    State(state): State<Arc<AppState>>,
    Path((kind, id)): Path<(Kind, u64)>,
    OrgSession {
        session,
        organization_id,
    }: OrgSession,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    send_enabled()?;
    let company = super::company(&request.company_id)?;
    let context = source::session_context(&state, &session, company, true).await?;
    if id == 0
        || request.organization_id != organization_id.to_string()
        || request.expected_actor != context.actor_identity()
        || !stdb_auth::permission_allowed(context.field_access(), "operational_message", "write")
    {
        return Err(denied());
    }
    let target = Target { kind, id, company };
    let entry = binding(&state, &context, target).await?;
    let conversation = source::read(
        &state,
        &context,
        company,
        Detail::Conversation,
        entry.conversation_id,
    )
    .await?;
    let phone = source::read(
        &state,
        &context,
        company,
        Detail::Identity,
        entry.phone_identity_id,
    )
    .await?;
    entry.verify(&conversation, &phone)?;
    let body = target.body(&state.config.app_url)?;
    let key = target.key();
    let actor =
        stdb_auth::identity_sql_literal(context.actor_identity()).map_err(ApiError::Internal)?;
    if ![
        "id",
        "conversation_id",
        "direction",
        "body",
        "metadata",
        "created_by",
        "operational_message_id",
        "status",
    ]
    .iter()
    .all(|field| {
        stdb_auth::has_resource_field_read_permission(
            Some(context.field_access()),
            "crm-conversation-messages",
            field,
        )
    }) {
        return Err(denied());
    }

    dispatch_session_reducer(
        &state,
        &session,
        "append_crm_conversation_message",
        json!([
            organization_id, entry.conversation_id, {
                "direction":"outbound", "body":body, "status":"queued",
                "provider_message_id":{"none":[]}, "operational_message_id":{"none":[]},
                "metadata":{"some":key}
            }
        ]),
    )
    .await?;

    // Read the exact reducer-owned receipt, including after a lost response.
    // Compare the non-optional body in SQL, then check the optional marker in Rust.
    let escaped_body = body.replace('\'', "''");
    let rows = state
        .stdb
        .query_sql(&format!(
        "SELECT id, body, metadata, operational_message_id, status FROM crm_conversation_message \
         WHERE organization_id = {organization_id} AND company_id = {company} \
         AND conversation_id = {} AND created_by = {actor} AND direction = 'outbound' \
         AND body = '{escaped_body}' LIMIT 2", entry.conversation_id
    ))
        .await
        .map_err(ApiError::unavailable)?;
    context.require_current_placement(&state.organization_placements)?;
    let [message] = rows.as_slice() else {
        return Err(denied());
    };
    let message_id = row_u64(message, "id")
        .filter(|id| *id > 0)
        .ok_or_else(denied)?;
    if message["body"] != body
        || message["metadata"] != key
        || message["status"] != "queued"
        || !row_u64(message, "operational_message_id").is_some_and(|id| id > 0)
    {
        return Err(denied());
    }
    Ok(Json(
        json!({"messageId":message_id.to_string(),"companyId":company.to_string(),"body":body}),
    ))
}

pub(super) async fn revalidate(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
    message: &Value,
    conversation: &Value,
    phone: &Value,
) -> Result<(), ApiError> {
    let Some(body) = message["body"]
        .as_str()
        .filter(|value| value.starts_with(target::PREFIX))
    else {
        return Ok(());
    };
    let id = row_u64(message, "id").ok_or_else(denied)?;
    let marker = source::read(state, context, company, Detail::Reminder, id).await?;
    if field(&marker, "created_by")
        .and_then(identity_cell_to_hex)
        .as_deref()
        != Some(context.actor_identity())
    {
        return Err(denied());
    }
    let target = Target::from_key(marker["metadata"].as_str().ok_or_else(denied)?, company)?;
    if target.body(&state.config.app_url)? != body {
        return Err(denied());
    }
    binding(state, context, target)
        .await?
        .verify(conversation, phone)
}
