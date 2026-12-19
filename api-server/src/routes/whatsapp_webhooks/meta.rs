//! Meta Cloud API transport. Only direct text messages for verified CRM
//! identities and receipts for already-linked outbound intents are accepted.
use std::{collections::HashSet, sync::Arc};

use crate::routes::{meta_groups, meta_outbound};
use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::HeaderMap,
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use stdb_client::{normalize_spacetime_identity_header, StdbClient};

use super::{
    constant_time_eq_32, dispatch_event, verify_request, WhatsAppWebhookEvent,
    MAX_WEBHOOK_FUTURE_SKEW_SECONDS,
};
use crate::{
    auth_password::is_usable_admin_token, error::ApiError,
    organization_placement::OrganizationPlacementResolver, state::AppState,
    trusted_context::TrustedOperationContext,
};

const BINDINGS: &str = "LUMIERE_WHATSAPP_META_BINDINGS";
const VERIFY_TOKEN: &str = "LUMIERE_WHATSAPP_WEBHOOK_VERIFY_TOKEN";
// Meta retries undelivered notifications for up to seven days. The CRM
// reducer keeps permanent, per-event receipts across batch retries.
const MAX_RETRY_AGE: u64 = 7 * 24 * 60 * 60;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    #[serde(deserialize_with = "configured_id")]
    organization_id: u64,
    #[serde(deserialize_with = "configured_id")]
    company_id: u64,
    #[serde(deserialize_with = "configured_id")]
    account_id: u64,
    business_account_id: String,
    phone_number_id: String,
}

fn positive_digits(s: &str) -> bool {
    // Keep Meta IDs as opaque decimal strings, matching the web SDK reader.
    (1..=32).contains(&s.len()) && !s.starts_with('0') && s.bytes().all(|d| d.is_ascii_digit())
}

fn configured_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<u64, D::Error> {
    let value = String::deserialize(d)?;
    if !positive_digits(&value) {
        return Err(serde::de::Error::custom("expected a positive decimal ID"));
    }
    value.parse().map_err(serde::de::Error::custom)
}

fn parse_bindings(value: &str) -> Result<Vec<Binding>, ApiError> {
    let invalid =
        || ApiError::Unavailable("invalid WhatsApp business account configuration".into());
    let bindings: Vec<Binding> = serde_json::from_str(value).map_err(|_| invalid())?;
    let mut numbers = HashSet::new();
    let mut accounts = HashSet::new();
    for b in &bindings {
        if !positive_digits(&b.phone_number_id)
            || !positive_digits(&b.business_account_id)
            || !numbers.insert(b.phone_number_id.as_str())
            || !accounts.insert((b.organization_id, b.account_id))
        {
            return Err(invalid());
        }
    }
    Ok(bindings)
}

fn bindings() -> Result<Vec<Binding>, ApiError> {
    match std::env::var(BINDINGS) {
        Ok(value) => parse_bindings(&value),
        Err(std::env::VarError::NotPresent) => Ok(vec![]),
        Err(_) => Err(ApiError::Unavailable(
            "invalid WhatsApp configuration".into(),
        )),
    }
}

pub(in crate::routes) fn bound_number(
    org: u64,
    company: u64,
    account: u64,
) -> Result<Option<(String, String)>, ApiError> {
    Ok(bindings()?
        .into_iter()
        .find(|b| b.organization_id == org && b.company_id == company && b.account_id == account)
        .map(|b| (b.business_account_id, b.phone_number_id)))
}

fn lookup_failed() -> ApiError {
    ApiError::Unavailable("WhatsApp provider lookup unavailable".into())
}

// Group administrators can test whether the provider is registered for their
// authorized account. Private contact lookup is reserved for signed callbacks.
fn provider_client(state: &AppState, org: u64) -> Result<StdbClient, ApiError> {
    if !state
        .organization_placements
        .resolve(org)
        .map_err(|_| lookup_failed())?
        .lifecycle()
        .permits_business_execution()
        || !state
            .config
            .stdb_server_token
            .as_deref()
            .is_some_and(is_usable_admin_token)
    {
        return Err(lookup_failed());
    }
    state
        .stdb
        .with_query_limits(1024, 512 * 1024)
        .map_err(|_| lookup_failed())
}

impl Binding {
    fn matches_account(&self, row: &Value) -> bool {
        row["id"] == self.account_id
            && row["organizationId"] == self.organization_id
            && row["companyId"] == self.company_id
            && row["businessAccountId"] == self.business_account_id
            && row["phoneNumberId"] == self.phone_number_id
            && row["messagingEnabled"] == true
            && row["webhookEnabled"] == true
            // is_active remains true when Meta suspends or revokes the number.
            && row["isActive"] == true
            && row["status"] == "Active"
            && row["verificationStatus"] == "Approved"
            && row.get("deletedAt") == Some(&Value::Null)
    }

    async fn account(&self, client: &StdbClient) -> Result<Option<Value>, ApiError> {
        let sql = format!(
            "SELECT id, organization_id, company_id, business_account_id, phone_number_id, \
             messaging_enabled, webhook_enabled, is_active, status, verification_status, deleted_at, subscribed_webhook_events FROM whatsapp_business_account \
             WHERE organization_id = {} AND id = {}",
            self.organization_id, self.account_id,
        );
        let rows = client.query_sql(&sql).await.map_err(|_| lookup_failed())?;
        Ok(match rows.as_slice() {
            [row] if self.matches_account(row) => rows.into_iter().next(),
            _ => None,
        })
    }
}

fn subscribed(account: &Value, event: &str) -> bool {
    account["subscribedWebhookEvents"]
        .as_array()
        .is_some_and(|events| events.iter().any(|e| e == event))
}

pub(in crate::routes) async fn group_source_ready(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
    account: u64,
) -> Result<bool, ApiError> {
    let org = context.organization_id();
    let Some(binding) = bindings()?
        .into_iter()
        .find(|b| b.organization_id == org && b.company_id == company && b.account_id == account)
    else {
        return Ok(false);
    };
    let Some(row) = binding.account(context.client()).await? else {
        return Ok(false);
    };
    if !subscribed(&row, "messages") {
        return Ok(false);
    }
    verify_principal(&provider_client(state, org)?, &binding).await
}

pub(in crate::routes) async fn active_meta_numbers(
    context: &TrustedOperationContext,
    company_id: u64,
) -> Result<Vec<(u64, String, String)>, ApiError> {
    let mut result = Vec::new();
    for binding in bindings()?
        .into_iter()
        .filter(|b| b.organization_id == context.organization_id() && b.company_id == company_id)
    {
        if binding.account(context.client()).await?.is_some() {
            result.push((
                binding.account_id,
                binding.business_account_id,
                binding.phone_number_id,
            ));
        }
    }
    Ok(result)
}

#[derive(Deserialize)]
struct Verification {
    #[serde(rename = "hub.mode")]
    mode: String,
    #[serde(rename = "hub.verify_token")]
    token: String,
    #[serde(rename = "hub.challenge")]
    challenge: String,
}

fn verify_challenge(query: Verification, expected: &str) -> Result<String, ApiError> {
    if expected.trim().is_empty()
        || query.mode != "subscribe"
        || query.challenge.is_empty()
        || query.challenge.len() > 256
        || !constant_time_eq_32(
            &Sha256::digest(expected).into(),
            &Sha256::digest(query.token).into(),
        )
    {
        return Err(ApiError::Unauthorized);
    }
    Ok(query.challenge)
}

async fn challenge(Query(query): Query<Verification>) -> Result<String, ApiError> {
    let token = std::env::var(VERIFY_TOKEN).map_err(|_| ApiError::Unauthorized)?;
    verify_challenge(query, &token)
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/webhooks/whatsapp/reports", get(challenge).post(receive))
        .layer(DefaultBodyLimit::max(1024 * 1024))
}

#[derive(Deserialize)]
struct Envelope {
    object: String,
    entry: Vec<Entry>,
}

#[derive(Deserialize)]
struct Entry {
    id: String,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
struct Change {
    field: String,
    value: Value,
}

#[derive(Clone, Copy)]
struct Contact {
    id: u64,
    phone_id: u64,
}

fn unique_contact(rows: &[Value], company_id: u64) -> Option<Contact> {
    let mut candidates = rows.iter().filter(|row| {
        row["companyId"] == company_id
            && row.get("archivedAt") == Some(&Value::Null)
            && matches!(row["kind"].as_str(), Some("Primary" | "WhatsApp"))
    });
    let row = candidates.next()?;
    if candidates.next().is_some() || row["verificationState"] != "Verified" {
        return None;
    }
    Some(Contact {
        id: row["contactId"].as_u64()?,
        phone_id: row["id"].as_u64()?,
    })
}

fn digest(parts: &[&str]) -> String {
    // Length-prefix each value to keep distinct provider fields unambiguous.
    let mut hash = Sha256::new();
    for part in parts {
        hash.update((part.len() as u64).to_be_bytes());
        hash.update(part.as_bytes());
    }
    hex::encode(hash.finalize())
}

async fn verify_principal(client: &StdbClient, binding: &Binding) -> Result<bool, ApiError> {
    // Direct callbacks receive this check in the CRM reducer. Group storage
    // must independently check the registered STDB identity before writing.
    let rows = client
        .query_sql(&format!(
            "SELECT executor_identity FROM crm_provider_principal WHERE organization_id = {}
         AND provider_account_id = {} AND is_active = true",
            binding.organization_id, binding.account_id
        ))
        .await
        .map_err(|_| lookup_failed())?;
    let [row] = rows.as_slice() else {
        return Ok(false);
    };
    let identity = &row["executorIdentity"];
    let Some(registered) = identity
        .as_str()
        .or_else(|| identity["__identity__"].as_str())
        .and_then(normalize_spacetime_identity_header)
    else {
        return Ok(false);
    };
    Ok(registered
        == client
            .authenticated_identity()
            .await
            .map_err(|_| lookup_failed())?)
}

async fn active_contact(
    client: &StdbClient,
    binding: &Binding,
    contact_id: u64,
) -> Result<bool, ApiError> {
    let org = binding.organization_id;
    let company = binding.company_id;
    let rows = client
        .query_sql(&format!(
            "SELECT company_id, deleted_at, merge_target_id FROM contact
         WHERE organization_id = {org} AND id = {}",
            contact_id
        ))
        .await
        .map_err(|_| lookup_failed())?;
    if !matches!(rows.as_slice(), [row] if row["companyId"]==company
        && row.get("deletedAt")==Some(&Value::Null) && row.get("mergeTargetId")==Some(&Value::Null))
    {
        return Ok(false);
    }
    Ok(true)
}

mod group;
use group::handle_group;

fn event_header(row: &Value, now: u64) -> Option<(&str, u64)> {
    let id = row["id"]
        .as_str()
        .filter(|id| !id.trim().is_empty() && id.len() <= 255 && !id.contains('\0'))?;
    let timestamp = row["timestamp"].as_str()?.parse().ok()?;
    if timestamp > now.saturating_add(MAX_WEBHOOK_FUTURE_SKEW_SECONDS)
        || now.saturating_sub(timestamp) > MAX_RETRY_AGE
    {
        return None;
    }
    Some((id, timestamp))
}

fn delivery_status(row: &Value) -> Option<&str> {
    match row["status"].as_str()? {
        "read" | "delivered" => Some("delivered"),
        "sent" => Some("sent"),
        "failed" => Some("failed"),
        _ => None,
    }
}

struct Item<'a> {
    id: &'a str,
    phone: &'a str,
    timestamp: u64,
    kind: Kind<'a>,
}

enum Kind<'a> {
    Text(&'a str),
    Status(&'a str),
}

// Meta puts group_id on the message and recipient_type on a status. Also
// reject group markers in shared metadata, contacts or reply context. Never
// scan free text for identifiers or classify a whole mixed batch by one row.
fn group_scoped(value: &Value) -> bool {
    match value {
        Value::Array(items) => items.iter().any(group_scoped),
        Value::Object(fields) => fields.iter().any(|(key, value)| match key.as_str() {
            "group_id"
            | "groupId"
            | "group"
            | "recipient_participant_id"
            | "recipient_participant_user_id" => true,
            "recipient_type" | "recipientType" => value != "individual",
            "messages" | "statuses" => false, // Checked individually by Item::parse.
            _ => group_scoped(value),
        }),
        _ => false,
    }
}

impl<'a> Item<'a> {
    fn parse(row: &'a Value, is_status: bool, now: u64) -> Option<Self> {
        // Group webhooks name the participant in "from". Treating that as a
        // direct chat would leak the group's content to the contact inbox.
        if group_scoped(row) {
            return None;
        }
        Self::fields(row, is_status, now)
    }

    fn fields(row: &'a Value, is_status: bool, now: u64) -> Option<Self> {
        let (id, timestamp) = event_header(row, now)?;
        let (phone, kind) = if is_status {
            let status = delivery_status(row)?;
            (row["recipient_id"].as_str()?, Kind::Status(status))
        } else {
            if row["type"] != "text" {
                return None;
            }
            let body = row["text"]["body"]
                .as_str()
                .filter(|s| !s.trim().is_empty() && s.len() <= 4000 && !s.contains('\0'))?;
            (row["from"].as_str()?, Kind::Text(body))
        };
        // Accept only Meta's international digits. Usernames and business-
        // scoped IDs cannot be guessed from a display name or callback data.
        if !positive_digits(phone) || phone.len() > 15 {
            return None;
        }
        Some(Self {
            id,
            phone,
            timestamp,
            kind,
        })
    }

    fn key(&self, binding: &Binding) -> (String, String) {
        let (operation, payload) = match self.kind {
            Kind::Text(body) => ("text", body),
            Kind::Status(status) => (status, ""),
        };
        let id = digest(&[&binding.phone_number_id, self.id, operation]);
        // Delivery and read can both prove delivery with different timestamps.
        // Metadata and aggregation order are not part of the business fact.
        let fingerprint = digest(&[&id, self.phone, payload]);
        (format!("meta-{id}"), fingerprint)
    }

    async fn contact(
        &self,
        client: &StdbClient,
        binding: &Binding,
    ) -> Result<Option<Contact>, ApiError> {
        let org = binding.organization_id;
        // Only digits from Item::parse can enter this exact E.164 lookup.
        let rows = client
            .query_sql(&format!(
                "SELECT id, contact_id, company_id, kind, archived_at, verification_state \
             FROM contact_phone_identity WHERE organization_id = {org} AND normalized_e164 = '+{}'",
                self.phone
            ))
            .await
            .map_err(|_| lookup_failed())?;
        Ok(unique_contact(&rows, binding.company_id))
    }

    async fn resolve(
        &self,
        client: &StdbClient,
        binding: &Binding,
    ) -> Result<Option<(WhatsAppWebhookEvent, String)>, ApiError> {
        let account_id = binding.account_id;
        let Some(contact) = self.contact(client, binding).await? else {
            return Ok(None);
        };
        let (event_id, fingerprint) = self.key(binding);
        let event = match self.kind {
            Kind::Text(body) => WhatsAppWebhookEvent::InboundMessage {
                account_id,
                occurred_at_unix_seconds: self.timestamp,
                event_id,
                contact_id: contact.id,
                phone_identity_id: contact.phone_id,
                external_thread_id: format!("meta-{account_id}-{}", contact.phone_id),
                provider_message_id: self.id.to_owned(),
                body: body.to_owned(),
            },
            Kind::Status(status) => {
                let Some((conversation_id, conversation_message_id, operational_message_id)) =
                    find_outbound(client, binding, contact, self.id).await?
                else {
                    return Ok(None);
                };
                WhatsAppWebhookEvent::Delivery {
                    account_id,
                    occurred_at_unix_seconds: self.timestamp,
                    event_id,
                    conversation_id,
                    conversation_message_id,
                    provider_message_id: self.id.to_owned(),
                    operational_message_id,
                    status: status.to_owned(),
                    failure_reason: (status == "failed")
                        .then(|| "Meta reported delivery failure".into()),
                }
            }
        };
        Ok(Some((event, fingerprint)))
    }
}

// STDB cannot compare Option<String> provider IDs with a string literal.
// Narrow by the verified phone's CRM threads, then compare IDs exactly. Never
// bind a receipt by chat order, customer-provided IDs or callback metadata.
async fn find_outbound(
    client: &StdbClient,
    binding: &Binding,
    contact: Contact,
    wamid: &str,
) -> Result<Option<(u64, u64, u64)>, ApiError> {
    let org = binding.organization_id;
    let company = binding.company_id;
    let threads = client
        .query_sql(&format!(
            "SELECT id, provider_account_id, phone_identity_id FROM crm_conversation \
         WHERE organization_id = {org} AND company_id = {company} AND contact_id = {}",
            contact.id
        ))
        .await
        .map_err(|_| lookup_failed())?;
    let mut found = None;
    for thread in threads.iter().filter(|t| {
        t["providerAccountId"] == binding.account_id && t["phoneIdentityId"] == contact.phone_id
    }) {
        let conversation = thread["id"].as_u64().ok_or_else(lookup_failed)?;
        let messages = client.query_sql(&format!(
            "SELECT id, provider_message_id, operational_message_id FROM crm_conversation_message \
             WHERE organization_id = {org} AND company_id = {company} AND conversation_id = {conversation} AND direction = 'outbound'"
        )).await.map_err(|_| lookup_failed())?;
        for message in messages.iter().filter(|m| m["providerMessageId"] == wamid) {
            if found.is_some() {
                return Err(lookup_failed());
            }
            let Some(operational) = message["operationalMessageId"].as_u64() else {
                return Ok(None);
            };
            found = Some((
                conversation,
                message["id"].as_u64().ok_or_else(lookup_failed)?,
                operational,
            ));
        }
    }
    Ok(found)
}

fn parse_batch(body: &[u8]) -> Result<Envelope, ApiError> {
    let invalid = || ApiError::BadRequest("invalid Meta WhatsApp callback".into());
    let envelope: Envelope = serde_json::from_slice(body).map_err(|_| invalid())?;
    if envelope.object != "whatsapp_business_account" || envelope.entry.is_empty() {
        return Err(invalid());
    }
    Ok(envelope)
}

async fn receive(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<Value>, ApiError> {
    let now = verify_request(&headers, &body)?;
    let envelope = parse_batch(&body)?;
    process_batch(&state, envelope, &bindings()?, now).await
}

async fn process_batch(
    state: &AppState,
    envelope: Envelope,
    bindings: &[Binding],
    now: u64,
) -> Result<Json<Value>, ApiError> {
    if bindings.is_empty() {
        return Err(lookup_failed());
    }
    let mut processed = 0;
    let mut skipped = 0;
    for entry in envelope.entry {
        for change in entry.changes {
            let value = &change.value;
            let number = &value["metadata"]["phone_number_id"];
            if change.field != "messages"
                || value["messaging_product"] != "whatsapp"
                || group_scoped(value)
            {
                skipped += 1;
                continue;
            }
            let Some(binding) = bindings
                .iter()
                .find(|b| b.business_account_id == entry.id && number == &b.phone_number_id)
            else {
                skipped += 1;
                continue;
            };
            let client = provider_client(state, binding.organization_id)?;
            let Some(account) = binding.account(&client).await? else {
                skipped += 1;
                continue;
            };
            for field in ["messages", "statuses"] {
                let Some(rows) = value[field].as_array() else {
                    continue;
                };
                let subscription = if field == "messages" {
                    "messages"
                } else {
                    "message_status"
                };
                if !subscribed(&account, subscription) {
                    skipped += rows.len();
                    continue;
                }
                for row in rows {
                    if group_scoped(row) {
                        if handle_group(&client, binding, row, field == "statuses", now).await? {
                            processed += 1;
                        } else {
                            skipped += 1;
                        }
                        continue;
                    }
                    let Some(item) = Item::parse(row, field == "statuses", now) else {
                        skipped += 1;
                        continue;
                    };
                    if let Kind::Status(status) = item.kind {
                        if meta_outbound::receipt(
                            binding.organization_id,
                            binding.company_id,
                            binding.account_id,
                            item.id,
                            status,
                        )
                        .await?
                        {
                            processed += 1;
                            continue;
                        }
                    }
                    let Some((event, fingerprint)) = item.resolve(&client, binding).await? else {
                        skipped += 1;
                        continue;
                    };
                    dispatch_event(
                        state,
                        binding.organization_id,
                        binding.account_id,
                        event,
                        fingerprint,
                    )
                    .await
                    .map_err(|_| ApiError::Unavailable("WhatsApp callback not committed".into()))?;
                    if let Kind::Text(_) = item.kind {
                        meta_outbound::remember_direct(
                            binding.organization_id,
                            binding.company_id,
                            binding.account_id,
                            item.id,
                            item.timestamp,
                            item.phone,
                        )
                        .await?;
                    }
                    processed += 1;
                }
            }
        }
    }
    if skipped > 0 {
        tracing::warn!(
            skipped,
            processed,
            "ignored unsupported or unmatched WhatsApp updates"
        );
    }
    Ok(Json(json!({"processed":processed,"skipped":skipped})))
}

#[cfg(test)]
mod tests;
