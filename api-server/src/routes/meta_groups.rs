//! Read grants for groups discovered on the business number by Meta's SDK.
//! All history belongs to a single grant and becomes inaccessible on revocation.
use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::{header, HeaderMap, HeaderValue},
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::{permission_allowed, FieldAccessContext};
use tokio_postgres::Client;
use tower_cookies::Cookies;

use super::whatsapp_webhooks::{
    active_meta_numbers, bound_number, constant_time_eq_32, group_source_ready, hmac_sha256,
};
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::TrustedOperationContext,
    work_store::{authorize, connection, db_error},
};

mod members;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/messaging/whatsapp/group-access",
            get(read).put(update).post(members::authorize),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Scope {
    organization_id: u64,
    company_id: u64,
    account_id: u64,
    grant_id: Option<i64>,
    before: Option<i64>,
}

pub(super) struct Number {
    org: String,
    company: String,
    account: String,
    waba: String,
    phone: String,
}

impl Number {
    pub(super) fn new(org: u64, company: u64, account: u64, waba: &str, phone: &str) -> Self {
        Self {
            org: org.to_string(),
            company: company.to_string(),
            account: account.to_string(),
            waba: waba.to_owned(),
            phone: phone.to_owned(),
        }
    }

    async fn grants(&self, db: &Client) -> Result<Vec<Value>, ApiError> {
        let grants = db
            .query(
                "SELECT id,group_id,subject,allow_replies,extract(epoch from enabled_at)::bigint
             FROM work.meta_group_access WHERE organization_id=$1 AND company_id=$2
             AND account_id=$3 AND business_account_id=$4 AND phone_number_id=$5
             AND disabled_at IS NULL ORDER BY enabled_at DESC",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                ],
            )
            .await
            .map_err(db_error)?;
        Ok(grants
            .iter()
            .map(|row| {
                json!({
                    "grantId":row.get::<_,i64>(0).to_string(),"id":row.get::<_,&str>(1),
                    "subject":row.get::<_,&str>(2),"allowReplies":row.get::<_,bool>(3),
                    "enabledAt":row.get::<_,i64>(4),
                })
            })
            .collect())
    }

    async fn history(
        &self,
        db: &Client,
        grant: i64,
        before: Option<i64>,
    ) -> Result<Value, ApiError> {
        let rows = db
            .query(
                "SELECT m.id,m.provider_message_id,m.contact_id,m.body,
                    extract(epoch from m.sent_at)::bigint
             FROM work.meta_group_access a JOIN work.meta_group_message m ON m.grant_id=a.id
             WHERE a.organization_id=$1 AND a.company_id=$2 AND a.account_id=$3
             AND a.business_account_id=$4 AND a.phone_number_id=$5 AND a.id=$6
             AND a.disabled_at IS NULL AND ($7::bigint IS NULL OR m.id<$7)
             ORDER BY m.id DESC LIMIT 51",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                    &grant,
                    &before,
                ],
            )
            .await
            .map_err(db_error)?;
        let messages:Vec<_> = rows.iter().take(50).map(|row| json!({
            "id":row.get::<_,i64>(0).to_string(),"providerMessageId":row.get::<_,&str>(1),
            "contactId":row.get::<_,&str>(2),"body":row.get::<_,&str>(3),"sentAt":row.get::<_,i64>(4)
        })).collect();
        let next = (rows.len() > 50).then(|| rows[49].get::<_, i64>(0).to_string());
        Ok(json!({"messages":messages,"before":next}))
    }

    async fn change(&self, db: &Client, actor: &str, change: &Change) -> Result<(), ApiError> {
        let group = &change.group_id;
        let count = if matches!(change.action, Action::Enable) {
            db.execute(
                "INSERT INTO work.meta_group_access
                    (organization_id,company_id,account_id,business_account_id,phone_number_id,
                     group_id,subject,enabled_by,updated_by)
                 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8) ON CONFLICT DO NOTHING",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                    group,
                    &change.subject,
                    &actor,
                ],
            )
            .await
        } else {
            let disable = matches!(change.action, Action::Disable);
            let replies = matches!(change.action, Action::AllowReplies);
            db.execute(
                "UPDATE work.meta_group_access SET updated_by=$8, updated_at=clock_timestamp(),
                    disabled_at=CASE WHEN $9 THEN clock_timestamp() ELSE NULL END, allow_replies=$10
                 WHERE organization_id=$1 AND company_id=$2 AND account_id=$3
                 AND business_account_id=$4 AND phone_number_id=$5 AND group_id=$6
                 AND id=$7 AND disabled_at IS NULL",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                    group,
                    &change.grant_id,
                    &actor,
                    &disable,
                    &replies,
                ],
            )
            .await
        }
        .map_err(db_error)?;
        if count != 1 {
            return Err(ApiError::Conflict(
                "Group access changed. Refresh the list.".into(),
            ));
        }
        Ok(())
    }

    pub(super) async fn accepts(&self, group: &str, timestamp: i64) -> Result<bool, ApiError> {
        let db = connection().await?;
        Ok(db
            .query_opt(
                "SELECT id FROM work.meta_group_access
             WHERE organization_id=$1 AND company_id=$2 AND account_id=$3
             AND business_account_id=$4 AND phone_number_id=$5 AND group_id=$6
             AND disabled_at IS NULL AND enabled_at<=to_timestamp($7::bigint)",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                    &group,
                    &timestamp,
                ],
            )
            .await
            .map_err(db_error)?
            .is_some())
    }

    pub(super) async fn receive(
        &self,
        group: &str,
        message: Incoming<'_>,
    ) -> Result<bool, ApiError> {
        let db = connection().await?;
        self.insert(&db, group, message).await
    }

    async fn insert(
        &self,
        db: &Client,
        group: &str,
        message: Incoming<'_>,
    ) -> Result<bool, ApiError> {
        // The row lock serializes receipt with revocation. Check the original
        // provider timestamp so retries during a later grant cannot backfill.
        let count = db
            .execute(
                "WITH allowed AS (
                SELECT id FROM work.meta_group_access
                WHERE organization_id=$1 AND company_id=$2 AND account_id=$3
                AND business_account_id=$4 AND phone_number_id=$5 AND group_id=$6
                AND disabled_at IS NULL AND enabled_at<=to_timestamp($7::bigint)
                FOR SHARE
             )
             INSERT INTO work.meta_group_message
                (grant_id,provider_message_id,contact_id,phone_identity_id,body,sent_at)
             SELECT id,$8,$9,$10,$11,to_timestamp($7::bigint) FROM allowed
             ON CONFLICT(grant_id,provider_message_id) DO NOTHING",
                &[
                    &self.org,
                    &self.company,
                    &self.account,
                    &self.waba,
                    &self.phone,
                    &group,
                    &message.timestamp,
                    &message.wamid,
                    &message.contact.to_string(),
                    &message.phone_identity.to_string(),
                    &message.body,
                ],
            )
            .await
            .map_err(db_error)?;
        Ok(count == 1)
    }
}

pub(super) struct Incoming<'a> {
    pub(super) wamid: &'a str,
    pub(super) timestamp: i64,
    pub(super) contact: u64,
    pub(super) phone_identity: u64,
    pub(super) body: &'a str,
}

fn denied() -> ApiError {
    ApiError::Forbidden("WhatsApp group access unavailable".into())
}

fn permissions(access: &FieldAccessContext, writing: bool) -> bool {
    permission_allowed(access, "integrations", "read")
        && permission_allowed(access, "operational_message", "read")
        && (!writing || permission_allowed(access, "integrations", "write"))
}

async fn permitted(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    cookies: &Cookies,
    scope: &Scope,
    writing: bool,
) -> Result<(TrustedOperationContext, Number), ApiError> {
    let context = authorize(
        state,
        headers,
        cookies,
        scope.organization_id,
        scope.company_id,
    )
    .await?;
    if !permissions(context.field_access(), writing) {
        return Err(denied());
    }
    let (_, waba, phone) = active_meta_numbers(&context, scope.company_id)
        .await?
        .into_iter()
        .find(|(account, _, _)| *account == scope.account_id)
        .ok_or_else(denied)?;
    context.require_current_placement(&state.organization_placements)?;
    Ok((
        context,
        Number::new(
            scope.organization_id,
            scope.company_id,
            scope.account_id,
            &waba,
            &phone,
        ),
    ))
}

fn private(value: Value) -> (HeaderMap, Json<Value>) {
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    (headers, Json(value))
}

async fn read(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let (context, number) = permitted(&state, &headers, &cookies, &scope, false).await?;
    let db = connection().await?;
    let result = if let Some(grant) = scope.grant_id {
        number.history(&db, grant, scope.before).await?
    } else {
        json!({
            "groups":number.grants(&db).await?,
            "canManage":permissions(context.field_access(),true),
            "canSend":permission_allowed(context.field_access(),"operational_message","create")
        })
    };
    context.require_current_placement(&state.organization_placements)?;
    Ok(private(result))
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "camelCase")]
enum Action {
    Enable,
    Disable,
    AllowReplies,
    StopReplies,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    action: Action,
    group_id: String,
    #[serde(skip)]
    grant_id: Option<i64>,
    subject: Option<String>,
    proof: Option<String>,
    expires_at: Option<i64>,
}

pub(super) fn valid_group_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 512
        && !value.chars().any(|c| c.is_control() || c.is_whitespace())
}

impl Change {
    fn verify(&self, number: &Number, now: i64, secret: &str) -> Result<(), ApiError> {
        if !valid_group_id(&self.group_id)
            || matches!(self.action, Action::Enable) != self.grant_id.is_none()
        {
            return Err(denied());
        }
        // Revocation and stopping replies must work during SDK outages.
        if matches!(self.action, Action::Disable | Action::StopReplies) {
            return Ok(());
        }
        let subject = self
            .subject
            .as_deref()
            .filter(|s| !s.trim().is_empty() && s.len() <= 2048 && !s.contains('\0'))
            .ok_or_else(denied)?;
        let expires_at = self
            .expires_at
            .filter(|&t| t > now && t <= now + 300)
            .ok_or_else(denied)?;
        let proof = self
            .proof
            .as_deref()
            .filter(|p| p.len() == 64)
            .and_then(|p| hex::decode(p).ok())
            .and_then(|p| <[u8; 32]>::try_from(p).ok())
            .ok_or_else(denied)?;
        let bytes = serde_json::to_vec(&[
            "meta-group-v1",
            &number.org,
            &number.company,
            &number.account,
            &number.waba,
            &number.phone,
            &self.group_id,
            subject,
            &expires_at.to_string(),
        ])
        .map_err(|_| denied())?;
        if secret.trim() != secret
            || secret.len() < 32
            || !constant_time_eq_32(&hmac_sha256(secret.as_bytes(), &bytes), &proof)
        {
            return Err(denied());
        }
        Ok(())
    }
}

async fn update(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Query(scope): Query<Scope>,
    Json(mut change): Json<Change>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    let (context, number) = permitted(&state, &headers, &cookies, &scope, true).await?;
    change.grant_id = scope.grant_id;
    let secret = std::env::var("LUMIERE_WORK_BRIDGE_SECRET").unwrap_or_default();
    change.verify(&number, chrono::Utc::now().timestamp(), &secret)?;
    if matches!(change.action, Action::Enable | Action::AllowReplies)
        && !group_source_ready(&state, &context, scope.company_id, scope.account_id).await?
    {
        return Err(denied());
    }
    let db = connection().await?;
    context.require_current_placement(&state.organization_placements)?;
    number
        .change(&db, context.actor_identity(), &change)
        .await?;
    Ok(private(json!({"ok":true})))
}

// Register review supplies the company already authorized by work_store.
// Resolve the message again on each read and save so a stale POS link cannot
// bypass a disabled grant or a reassigned business number.
pub(super) async fn report_source(
    ctx: &TrustedOperationContext,
    company: u64,
    message: i64,
) -> Result<(String, String, u64), ApiError> {
    if company == 0 || message <= 0 || !permissions(ctx.field_access(), false) {
        return Err(denied());
    }
    let active = active_meta_numbers(ctx, company).await?;
    let db = connection().await?;
    current_report(&db, ctx.organization_id(), company, message, &active).await
}

async fn current_report(
    db: &Client,
    org: u64,
    company: u64,
    message: i64,
    active: &[(u64, String, String)],
) -> Result<(String, String, u64), ApiError> {
    let numbers: Vec<_> = active
        .iter()
        .map(|(id, waba, phone)| json!([id.to_string(), waba, phone]))
        .collect();
    let row = db
        .query_opt(
            "SELECT m.provider_message_id, m.body, m.contact_id
             FROM work.meta_group_message m JOIN work.meta_group_access a ON a.id=m.grant_id
             WHERE a.organization_id=$1 AND a.company_id=$2 AND m.id=$3
             AND a.disabled_at IS NULL AND m.sent_at>=a.enabled_at
             AND jsonb_build_array(a.account_id,a.business_account_id,a.phone_number_id)
                 IN (SELECT value FROM jsonb_array_elements($4::jsonb))",
            &[
                &org.to_string(),
                &company.to_string(),
                &message,
                &Value::Array(numbers),
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    let contact = row.get::<_, &str>(2).parse::<u64>().map_err(|_| denied())?;
    if contact == 0 {
        return Err(denied());
    }
    Ok((row.get(0), row.get(1), contact))
}

pub(super) async fn reply_target(
    client: &Client,
    org: u64,
    company: u64,
    account: u64,
    group_id: &str,
    wamid: &str,
    history: bool,
) -> Result<(i64, String), ApiError> {
    let (waba, phone) = bound_number(org, company, account)?.ok_or_else(denied)?;
    check_reply(
        client,
        &Number::new(org, company, account, &waba, &phone),
        group_id,
        wamid,
        history,
    )
    .await
}

// Reading an earlier reply cannot open a new service window. The same active
// grant and provider message are required for both history and delivery.
async fn check_reply(
    client: &Client,
    number: &Number,
    group_id: &str,
    wamid: &str,
    history: bool,
) -> Result<(i64, String), ApiError> {
    let sql = "SELECT a.id, a.subject
         FROM work.meta_group_access a JOIN work.meta_group_message m ON m.grant_id=a.id
         WHERE a.organization_id=$1 AND a.company_id=$2 AND a.account_id=$3
         AND a.business_account_id=$4 AND a.phone_number_id=$5 AND a.group_id=$6
         AND a.disabled_at IS NULL AND m.provider_message_id=$7
         AND m.sent_at>=a.enabled_at AND m.sent_at<=clock_timestamp()
         AND ($8 OR (a.allow_replies AND m.sent_at>clock_timestamp()-interval '86370 seconds'))";
    let row = client
        .query_opt(
            sql,
            &[
                &number.org,
                &number.company,
                &number.account,
                &number.waba,
                &number.phone,
                &group_id,
                &wamid,
                &history,
            ],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(denied)?;
    Ok((row.get(0), row.get(1)))
}

#[cfg(test)]
mod tests;
