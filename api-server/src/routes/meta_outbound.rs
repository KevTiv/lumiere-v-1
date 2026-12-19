//! Permission-checked single replies. Only a trusted server bridge can obtain
//! delivery coordinates. Nothing can enqueue or drain historical ERP messages.
use super::{meta_groups, whatsapp_webhooks::active_meta_numbers};
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::TrustedOperationContext,
    work_store::{self, connection, db_error},
};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue},
    routing::post,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use stdb_auth::permission_allowed;
use tokio_postgres::Client;
use tower_cookies::Cookies;

pub(super) async fn remember_direct(
    org: u64,
    company: u64,
    account: u64,
    wamid: &str,
    timestamp: u64,
    digits: &str,
) -> Result<(), ApiError> {
    if !work_store::configured() {
        return Ok(());
    }
    let epoch = i64::try_from(timestamp).map_err(|_| invalid())?;
    let sql = "INSERT INTO work.meta_source
        (organization_id,company_id,account_id,provider_id,received_epoch,sender_hash)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING";
    let sender = hex::encode(Sha256::digest(digits.as_bytes()));
    connection()
        .await?
        .execute(
            sql,
            &[
                &org.to_string(),
                &company.to_string(),
                &account.to_string(),
                &wamid,
                &epoch,
                &sender,
            ],
        )
        .await
        .map_err(db_error)?;
    Ok(())
}

pub(super) async fn receipt(
    org: u64,
    company: u64,
    account: u64,
    wamid: &str,
    status: &str,
) -> Result<bool, ApiError> {
    if !work_store::configured() || !matches!(status, "sent" | "delivered" | "failed") {
        return Ok(false);
    }
    let db = connection().await?;
    apply_receipt(
        &db,
        &org.to_string(),
        &company.to_string(),
        &account.to_string(),
        wamid,
        status,
    )
    .await
}

async fn apply_receipt(
    db: &Client,
    org: &str,
    company: &str,
    account: &str,
    wamid: &str,
    status: &str,
) -> Result<bool, ApiError> {
    // A late 'sent' cannot downgrade a terminal state. Repeat notices never
    // fall through to an unrelated legacy operational intent.
    let sql = "UPDATE work.meta_dispatch SET
        state = CASE WHEN state IN ('delivered','failed') THEN state ELSE $5 END,
        updated_at=clock_timestamp()
        WHERE organization_id=$1 AND company_id=$2 AND account_id=$3
          AND provider_id=$4 AND kind <> 'create_group'";
    let updated = db
        .execute(sql, &[&org, &company, &account, &wamid, &status])
        .await
        .map_err(db_error)?;
    Ok(updated == 1)
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid WhatsApp request".into())
}
fn denied() -> ApiError {
    ApiError::Forbidden("WhatsApp reply unavailable".into())
}
fn restricted() -> ApiError {
    ApiError::Forbidden("No verified opt-in or active reply window".into())
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/messaging/whatsapp/outbound", post(handle))
        .layer(axum::extract::DefaultBodyLimit::max(16384))
}

#[derive(Deserialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Action {
    History,
    Preview,
    Claim,
    Settle,
    Status,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    action: Action,
    organization_id: String,
    company_id: String,
    #[serde(default)]
    account_id: Option<String>,
    #[serde(default)]
    message_id: Option<String>,
    #[serde(default)]
    group_id: Option<String>,
    #[serde(default)]
    source_message_id: Option<String>,
    #[serde(default)]
    subject: Option<String>,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    effect: Option<String>,
    #[serde(default)]
    provider_id: Option<String>,
    #[serde(default)]
    failed: bool,
}

fn id(value: &str) -> Result<u64, ApiError> {
    value
        .parse::<u64>()
        .ok()
        .filter(|n| *n > 0 && n.to_string() == value)
        .ok_or_else(invalid)
}

struct Target {
    grant: Option<i64>,
    account: u64,
    kind: &'static str,
    phone: String,
    destination: String,
    source: String,
    label: String,
}

async fn one(ctx: &TrustedOperationContext, sql: String) -> Result<Value, ApiError> {
    let mut rows = ctx
        .client()
        .query_sql(&sql)
        .await
        .map_err(|_| ApiError::Unavailable("WhatsApp access could not be verified".into()))?;
    if rows.len() != 1 {
        return Err(denied());
    }
    rows.pop().ok_or_else(denied)
}

fn u64_field(row: &Value, key: &str) -> Result<u64, ApiError> {
    row[key].as_u64().filter(|v| *v != 0).ok_or_else(denied)
}
fn field<'a>(row: &'a Value, key: &str) -> Result<&'a str, ApiError> {
    row[key]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(denied)
}

fn positive_consent(rows: &[Value], company: u64) -> bool {
    // Fail closed on ambiguous preferences or a quiet-hours policy for which
    // the contact time zone is unavailable.
    let mut prefs = rows
        .iter()
        .filter(|p| p["companyId"] == company && p["channel"] == "WhatsApp");
    let Some(pref) = prefs.next() else {
        return false;
    };
    prefs.next().is_none()
        && pref["optedIn"] == true
        && pref.get("quietHoursStart") == Some(&Value::Null)
        && pref.get("quietHoursEnd") == Some(&Value::Null)
}

async fn direct(
    ctx: &TrustedOperationContext,
    db: &Client,
    company: u64,
    message: u64,
    history: bool,
) -> Result<Target, ApiError> {
    let access = ctx.field_access();
    if !permission_allowed(access, "contact", "read")
        || ![
            ("crm-conversation-messages", "body"),
            ("crm-conversation-messages", "provider_message_id"),
            ("crm-conversations", "contact_id"),
            ("contacts", "name"),
        ]
        .iter()
        .all(|(resource, column)| {
            stdb_auth::has_resource_field_read_permission(Some(access), resource, column)
        })
    {
        return Err(denied());
    }
    let org = ctx.organization_id();
    let scope = format!("organization_id = {org} AND company_id = {company}");
    let msg = one(
        ctx,
        format!(
            "SELECT conversation_id,provider_message_id FROM crm_conversation_message
          WHERE {scope} AND id = {message} AND direction = 'inbound' AND status = 'received'"
        ),
    )
    .await?;
    let source = field(&msg, "providerMessageId")?;
    let conversation = u64_field(&msg, "conversationId")?;
    let thread = one(
        ctx,
        format!(
            "SELECT contact_id,channel,phone_identity_id,provider_account_id FROM crm_conversation
          WHERE {scope} AND id = {conversation} AND status = 'open'"
        ),
    )
    .await?;
    if thread["channel"] != "WhatsApp" {
        return Err(denied());
    }
    let account = u64_field(&thread, "providerAccountId")?;
    let contact = u64_field(&thread, "contactId")?;
    let identity = u64_field(&thread, "phoneIdentityId")?;
    let (_, _, phone) = active_meta_numbers(ctx, company)
        .await?
        .into_iter()
        .find(|row| row.0 == account)
        .ok_or_else(denied)?;
    let sql = "SELECT sender_hash FROM work.meta_source
        WHERE organization_id=$1 AND company_id=$2 AND account_id=$3 AND provider_id=$4
          AND ($5 OR (received_epoch > EXTRACT(EPOCH FROM clock_timestamp()) - 86370
                      AND received_epoch <= EXTRACT(EPOCH FROM clock_timestamp())))";
    let window = db
        .query_opt(
            sql,
            &[
                &org.to_string(),
                &company.to_string(),
                &account.to_string(),
                &source,
                &history,
            ],
        )
        .await
        .map_err(db_error)?;
    let source_hash = window.ok_or_else(restricted)?.get::<_, String>(0);
    let person = one(
        ctx,
        format!(
            "SELECT name,company_id,deleted_at,merge_target_id FROM contact
          WHERE organization_id = {org} AND id = {contact}"
        ),
    )
    .await?;
    if person["companyId"] != company
        || person.get("deletedAt") != Some(&Value::Null)
        || person.get("mergeTargetId") != Some(&Value::Null)
    {
        return Err(denied());
    }
    if !history {
        let sql = format!(
            "SELECT company_id,channel,opted_in,quiet_hours_start,quiet_hours_end
             FROM contact_communication_preference
             WHERE organization_id = {org} AND contact_id = {contact}"
        );
        let prefs = ctx
            .client()
            .query_sql(&sql)
            .await
            .map_err(|_| restricted())?;
        if !positive_consent(&prefs, company) {
            return Err(restricted());
        }
    }
    let number = one(
        ctx,
        format!(
            "SELECT company_id,kind,normalized_e164,verification_state,archived_at
          FROM contact_phone_identity
          WHERE organization_id = {org} AND id = {identity} AND contact_id = {contact}"
        ),
    )
    .await?;
    if number["companyId"] != company
        || number["verificationState"] != "Verified"
        || !matches!(number["kind"].as_str(), Some("WhatsApp" | "Primary"))
        || number.get("archivedAt") != Some(&Value::Null)
    {
        return Err(denied());
    }
    let digits = field(&number, "normalizedE164")?
        .strip_prefix('+')
        .filter(|s| {
            (7..=15).contains(&s.len())
                && !s.starts_with('0')
                && s.bytes().all(|n| n.is_ascii_digit())
        })
        .ok_or_else(denied)?;
    if source_hash != hex::encode(Sha256::digest(digits.as_bytes())) {
        return Err(denied());
    }
    Ok(Target {
        grant: None,
        account,
        kind: "individual",
        phone,
        destination: digits.into(),
        source: source.into(),
        label: format!(
            "{} · •••{}",
            field(&person, "name")?,
            &digits[digits.len() - 4..]
        ),
    })
}

impl Request {
    fn effect(&self) -> Result<&str, ApiError> {
        self.effect
            .as_deref()
            .filter(|v| v.len() == 64 && v.bytes().all(|n| n.is_ascii_hexdigit()))
            .ok_or_else(invalid)
    }
    fn text(&self) -> Result<&str, ApiError> {
        let s = match (&self.subject, &self.body) {
            (Some(s), None) if s.chars().count() <= 100 && !s.chars().any(char::is_control) => s,
            (None, Some(s)) if s.len() <= 4000 => s,
            _ => return Err(invalid()),
        };
        if s.trim().is_empty() || s.trim() != s || s.contains('\0') {
            return Err(invalid());
        }
        Ok(s)
    }
    async fn target(
        &self,
        ctx: &TrustedOperationContext,
        db: &Client,
        company: u64,
    ) -> Result<Target, ApiError> {
        let access = ctx.field_access();
        if let Some(message) = self.message_id.as_deref() {
            if self.account_id.is_some()
                || self.group_id.is_some()
                || self.source_message_id.is_some()
                || self.subject.is_some()
            {
                return Err(invalid());
            }
            return direct(
                ctx,
                db,
                company,
                id(message)?,
                self.action == Action::History,
            )
            .await;
        }
        let account = id(self.account_id.as_deref().ok_or_else(invalid)?)?;
        if !permission_allowed(access, "integrations", "read") {
            return Err(denied());
        }
        let (_, waba, phone) = active_meta_numbers(ctx, company)
            .await?
            .into_iter()
            .find(|row| row.0 == account)
            .ok_or_else(denied)?;
        if let Some(subject) = &self.subject {
            if self.group_id.is_some()
                || self.source_message_id.is_some()
                || !permission_allowed(access, "integrations", "write")
            {
                return Err(denied());
            }
            return Ok(Target {
                grant: None,
                account,
                phone,
                kind: "create_group",
                source: String::new(),
                destination: waba,
                label: subject.clone(),
            });
        }
        let group = self
            .group_id
            .as_deref()
            .filter(|s| meta_groups::valid_group_id(s))
            .ok_or_else(invalid)?;
        let source = self
            .source_message_id
            .as_deref()
            .filter(|s| !s.is_empty() && s.len() <= 255)
            .ok_or_else(invalid)?;
        let (grant, label) = meta_groups::reply_target(
            db,
            ctx.organization_id(),
            company,
            account,
            group,
            source,
            self.action == Action::History,
        )
        .await?;
        Ok(Target {
            grant: Some(grant),
            account,
            phone,
            kind: "group",
            source: source.into(),
            destination: group.into(),
            label,
        })
    }
}

// A stable business key prevents double-clicks, competing operators and
// retries from duplicating the same reply to the same signed source.
fn effect_key(org: &str, company: &str, target: &Target, body: &str) -> String {
    let parts = [
        org,
        company,
        &target.account.to_string(),
        &target.phone,
        target.kind,
        &target.destination,
        &target.source,
        body,
    ];
    let mut hash = Sha256::new();
    for p in parts {
        hash.update((p.len() as u64).to_be_bytes());
        hash.update(p.as_bytes());
    }
    hex::encode(hash.finalize())
}

async fn claim(
    db: &Client,
    org: &str,
    company: &str,
    actor: &str,
    target: &Target,
    body: &str,
    effect: &str,
) -> Result<bool, ApiError> {
    // A grant can change between preview and confirmation. Lock the exact
    // grant for the duration of the insert so revocation and claim serialize.
    let sql = "INSERT INTO work.meta_dispatch
        (organization_id,company_id,account_id,effect,actor_id,kind,source_id,body)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8
        WHERE $9::bigint IS NULL OR EXISTS (
            SELECT 1 FROM work.meta_group_access
            WHERE id=$9 AND organization_id=$1 AND company_id=$2 AND account_id=$3
              AND phone_number_id=$10 AND group_id=$11 AND disabled_at IS NULL AND allow_replies
            FOR SHARE
        )
        ON CONFLICT (organization_id,company_id,effect) DO NOTHING";
    let inserted = db
        .execute(
            sql,
            &[
                &org,
                &company,
                &target.account.to_string(),
                &effect,
                &actor,
                &target.kind,
                &target.source,
                &body,
                &target.grant,
                &target.phone,
                &target.destination,
            ],
        )
        .await
        .map_err(db_error)?;
    Ok(inserted == 1)
}

async fn status(db: &Client, org: &str, company: &str, effect: &str) -> Result<Value, ApiError> {
    let sql = "SELECT state FROM work.meta_dispatch
        WHERE organization_id=$1 AND company_id=$2 AND effect=$3";
    let row = db
        .query_opt(sql, &[&org, &company, &effect])
        .await
        .map_err(db_error)?;
    let status = row
        .map(|r| r.get::<_, String>(0))
        .unwrap_or_else(|| "missing".into());
    Ok(json!({"effect":effect,"status":status}))
}

async fn run(
    state: &AppState,
    ctx: &TrustedOperationContext,
    company_id: u64,
    req: &Request,
) -> Result<Value, ApiError> {
    let access = ctx.field_access();
    if !permission_allowed(access, "operational_message", "create")
        || !permission_allowed(access, "operational_message", "read")
    {
        return Err(denied());
    }
    let db = connection().await?;
    let org = &req.organization_id;
    let company = &req.company_id;
    let actor = ctx.actor_identity();
    if matches!(req.action, Action::Settle | Action::Status) {
        let effect = req.effect()?;
        if req.action == Action::Settle {
            let provider = req.provider_id.as_deref();
            if (req.failed && provider.is_some())
                || (!req.failed
                    && !provider.is_some_and(|s| {
                        !s.is_empty() && s.len() <= 512 && !s.chars().any(char::is_control)
                    }))
            {
                return Err(invalid());
            }
            let result = if req.failed { "failed" } else { "accepted" };
            let sql = "UPDATE work.meta_dispatch
                SET state=$5, provider_id=$6, updated_at=clock_timestamp()
                WHERE organization_id=$1 AND company_id=$2 AND effect=$3 AND actor_id=$4
                AND state='uncertain' AND provider_id IS NULL";
            db.execute(sql, &[org, company, &effect, &actor, &result, &provider])
                .await
                .map_err(db_error)?;
        }
        return status(&db, org, company, effect).await;
    }
    let target = req.target(ctx, &db, company_id).await?;
    if !super::whatsapp_webhooks::group_source_ready(state, ctx, company_id, target.account).await?
    {
        return Err(denied());
    }
    ctx.require_current_placement(&state.organization_placements)?;
    if req.action == Action::History {
        if target.kind == "create_group" {
            return Err(invalid());
        }
        let rows = db.query(
            "SELECT body,state,EXTRACT(EPOCH FROM claimed_at)::bigint FROM work.meta_dispatch
             WHERE organization_id=$1 AND company_id=$2 AND account_id=$3 AND source_id=$4 AND actor_id=$5 AND kind=$6
             ORDER BY claimed_at DESC LIMIT 50",
            &[org,company,&target.account.to_string(),&target.source,&actor,&target.kind],
        ).await.map_err(db_error)?;
        let replies: Vec<_> = rows.into_iter().map(|r| json!({
            "body":r.get::<_,String>(0), "status":r.get::<_,String>(1), "time":r.get::<_,i64>(2)
        })).collect();
        return Ok(json!({"replies":replies}));
    }
    let body = req.text()?;
    let effect = effect_key(org, company, &target, body);
    if req.action == Action::Preview {
        let existing = status(&db, org, company, &effect).await?;
        return Ok(
            json!({"effect":effect,"kind":target.kind,"phoneNumberId":target.phone,"label":target.label,"status":existing["status"]}),
        );
    }
    if req.effect()? != effect {
        return Err(ApiError::Conflict(
            "The destination or reply changed".into(),
        ));
    }
    if !claim(&db, org, company, actor, &target, body, &effect).await? {
        return status(&db, org, company, &effect).await;
    }
    Ok(
        json!({"effect":effect,"kind":target.kind,"phoneNumberId":target.phone,"to":target.destination,"source":target.source,"body":body,"status":"claimed"}),
    )
}

async fn handle(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<Request>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    work_store::require_bridge(&headers)?;
    let company = id(&req.company_id)?;
    let ctx = work_store::authorize(
        &state,
        &headers,
        &cookies,
        id(&req.organization_id)?,
        company,
    )
    .await?;
    let body = run(&state, &ctx, company, &req).await?;
    ctx.require_current_placement(&state.organization_placements)?;
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok((headers, Json(body)))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn target() -> Target {
        Target {
            grant: None,
            account: 3,
            kind: "individual",
            phone: "12345".into(),
            destination: "250700000000".into(),
            source: "wamid.example".into(),
            label: "Manager".into(),
        }
    }
    #[test]
    fn only_a_single_exact_whatsapp_opt_in_without_unresolved_quiet_hours_allows_a_reply() {
        let pref = json!({"companyId":2,"channel":"WhatsApp","optedIn":true,"quietHoursStart":null,"quietHoursEnd":null});
        assert!(positive_consent(std::slice::from_ref(&pref), 2));
        assert!(!positive_consent(std::slice::from_ref(&pref), 1));
        assert!(!positive_consent(&[], 2));
        assert!(!positive_consent(&[pref.clone(), pref.clone()], 2));
        for (key, value) in [
            ("channel", json!("Email")),
            ("optedIn", json!(false)),
            ("quietHoursStart", json!("22:00")),
            ("quietHoursEnd", json!("08:00")),
        ] {
            let mut denied = pref.clone();
            denied[key] = value;
            assert!(!positive_consent(&[denied], 2));
        }
    }

    #[test]
    fn approval_binds_scope_exact_recipient_provider_number_inbound_message_and_content() {
        let mut to = target();
        let key = effect_key("1", "2", &to, "a");
        assert_ne!(key, effect_key("1", "2", &to, "b"));
        assert_ne!(key, effect_key("1", "7", &to, "a"));
        assert_ne!(key, effect_key("11", "2", &to, "a"));
        to.destination.push('9');
        assert_ne!(key, effect_key("1", "2", &to, "a"));
        let mut changed = target();
        changed.phone = "7654".into();
        assert_ne!(key, effect_key("1", "2", &changed, "a"));
        changed = target();
        changed.source = "wamid.other".into();
        assert_ne!(key, effect_key("1", "2", &changed, "a"));
        assert!(serde_json::from_value::<Request>(
            json!({"action":"claim","organizationId":"1","companyId":"2","to":"123","body":"x"})
        )
        .is_err());
    }

    #[tokio::test]
    async fn group_claim_needs_the_same_active_reply_grant_at_insert() {
        let Some(db) = work_store::test_connection().await else {
            return;
        };
        db.batch_execute("BEGIN").await.unwrap();
        let org = "774123903";
        let sql = "INSERT INTO work.meta_group_access
            (organization_id,company_id,account_id,business_account_id,phone_number_id,
            group_id,subject,enabled_by,updated_by,allow_replies)
            VALUES($1,'2','3','4','12345','group-id','Managers','owner','owner',true)
            RETURNING id";
        let grant = db.query_one(sql, &[&org]).await.unwrap().get::<_, i64>(0);
        let mut to = target();
        to.kind = "group";
        to.grant = Some(grant);
        to.destination = "group-id".into();
        let key = effect_key(org, "2", &to, "before");
        assert!(claim(&db, org, "2", "author", &to, "before", &key)
            .await
            .unwrap());
        db.execute(
            "UPDATE work.meta_group_access SET allow_replies=false WHERE id=$1",
            &[&grant],
        )
        .await
        .unwrap();
        let after = effect_key(org, "2", &to, "after");
        assert!(!claim(&db, org, "2", "author", &to, "after", &after)
            .await
            .unwrap());
        assert_eq!(
            status(&db, org, "2", &after).await.unwrap()["status"],
            "missing"
        );
        db.batch_execute("ROLLBACK").await.unwrap();
    }

    #[tokio::test]
    async fn database_single_claim_and_scoped_monotonic_receipts() {
        let Some(db) = work_store::test_connection().await else {
            return;
        };
        let org = "774123902";
        db.batch_execute("BEGIN").await.unwrap();
        let to = target();
        let key = effect_key(org, "2", &to, "test");
        assert!(claim(&db, org, "2", "author", &to, "test", &key)
            .await
            .unwrap());
        assert!(!claim(&db, org, "2", "second", &to, "test", &key)
            .await
            .unwrap());
        assert_eq!(
            status(&db, org, "2", &key).await.unwrap()["status"],
            "uncertain"
        );
        assert_eq!(
            status(&db, org, "4", &key).await.unwrap()["status"],
            "missing"
        );
        let sql = "UPDATE work.meta_dispatch SET state='accepted',provider_id='wamid.result'
            WHERE organization_id=$1 AND effect=$2";
        db.execute(sql, &[&org, &key]).await.unwrap();
        assert!(!apply_receipt(&db, org, "4", "3", "wamid.result", "failed")
            .await
            .unwrap());
        assert!(!apply_receipt(&db, org, "2", "8", "wamid.result", "failed")
            .await
            .unwrap());
        assert!(!apply_receipt(&db, org, "2", "3", "wamid.other", "failed")
            .await
            .unwrap());
        for delivery in ["delivered", "sent", "delivered"] {
            assert!(apply_receipt(&db, org, "2", "3", "wamid.result", delivery)
                .await
                .unwrap());
        }
        assert_eq!(
            status(&db, org, "2", &key).await.unwrap()["status"],
            "delivered"
        );
        assert!(!claim(&db, org, "2", "author", &to, "test", &key)
            .await
            .unwrap());
        db.batch_execute("ROLLBACK").await.unwrap();
    }
}
