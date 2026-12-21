//! Server-only calendar bridge. The web provider adapter holds the credentials,
//! Rust independently resolves the actor, permissions and local source block.
use crate::{
    error::ApiError,
    state::AppState,
    trusted_context::{opaque_correlation_id, TrustedOperationContext},
    work_store::{self, db_error},
};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue},
    routing::post,
    Json, Router,
};
use chrono::{DateTime, SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;
use stdb_auth::{
    has_resource_read_permission, identity_sql_literal, permission_allowed,
    resolve_http_sql_columns, FieldAccessContext,
};
use tower_cookies::Cookies;

mod background;
pub(crate) mod conflict_review;
pub(crate) mod connectors;
pub(crate) mod icloud_caldav;
pub(crate) mod oauth_pkce;
mod receive;

const PREDICATE: &str =
    "organization_id=$1 AND company_id=$2 AND actor_id=$3 AND connection_key=$4";

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/calendar/bridge", post(bridge))
        .merge(connectors::router())
}

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Action {
    Status,
    Enable,
    Disable,
    BackgroundOn,
    BackgroundOff,
    Claim,
    Finish,
    Busy,
    Pull,
    Push,
    Remove,
    Accept,
    Verify,
    Receive,
    Commit,
    Release,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    organization_id: String,
    company_id: String,
    actor: String,
    connection: String,
    action: Action,
    local_id: Option<String>,
    lease: Option<String>,
    #[serde(default, deserialize_with = "present_binding")]
    binding: Option<Value>,
    job: Option<String>,
    outcome: Option<background::Outcome>,
}

// An explicit JSON null represents a remote cancellation. A missing field
// must never be treated as a request to cancel a local event.
fn present_binding<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

impl Request {
    fn params(&self) -> [&(dyn tokio_postgres::types::ToSql + Sync); 4] {
        [
            &self.organization_id,
            &self.company_id,
            &self.actor,
            &self.connection,
        ]
    }

    fn local(&self) -> Result<Option<u64>, ApiError> {
        if matches!(
            self.action,
            Action::Push | Action::Remove | Action::Accept | Action::Verify | Action::Receive
        ) {
            return Ok(Some(id(self.local_id.as_deref().ok_or_else(invalid)?)?));
        }
        Ok(None)
    }
}

fn invalid() -> ApiError {
    ApiError::BadRequest("Invalid calendar request".into())
}
fn conflict() -> ApiError {
    ApiError::Conflict("Calendar changed".into())
}
fn denied() -> ApiError {
    ApiError::Forbidden("Calendar access denied".into())
}

fn id(s: &str) -> Result<u64, ApiError> {
    s.parse::<u64>()
        .ok()
        .filter(|n| *n != 0 && n.to_string() == s)
        .ok_or_else(invalid)
}

fn allowed(access: &FieldAccessContext, action: Action) -> bool {
    if !has_resource_read_permission(Some(access), "calendar-events") {
        return false;
    }
    if matches!(
        action,
        Action::Status | Action::Disable | Action::BackgroundOff | Action::Release
    ) {
        return true;
    }
    // Remote calendar data is never a way around hidden activity or event fields.
    let Ok(columns) = resolve_http_sql_columns("calendar-events", Some(access)) else {
        return false;
    };
    let required = [
        "start",
        "stop",
        "user_id",
        "state",
        "privacy",
        "description",
        "show_as",
        "allday",
        "recurrency",
    ];
    required
        .iter()
        .all(|field| columns.iter().any(|c| c == field))
        && has_resource_read_permission(Some(access), "activities")
        && (matches!(action, Action::Pull | Action::Busy)
            || permission_allowed(access, "calendar_event", "write"))
}

fn event_time(value: &Value) -> Option<String> {
    let v = value
        .get("microsSinceUnixEpoch")
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__"))?;
    let micros = v.as_i64().or_else(|| v.as_str()?.parse().ok())?;
    if micros % 1_000_000 != 0 {
        return None;
    }
    Some(
        DateTime::<Utc>::from_timestamp_micros(micros)?
            .to_rfc3339_opts(SecondsFormat::Millis, true),
    )
}

/// Scope is pinned by SQL and checked again before the only permitted export:
/// a private, individually owned block's time range and cancellation flag.
fn local_block(row: &Value, actor: &str, organization: u64) -> Option<(String, Value)> {
    let number = |name: &str| row[name].as_u64().or_else(|| id(row[name].as_str()?).ok());
    let mine = |key: &str| {
        identity_sql_literal(row[key].as_str()?)
            .ok()
            .map(|value| &value[2..] == actor)
    };
    let block_id = number("id").filter(|n| *n > 0)?.to_string();
    let source = row["description"]
        .as_str()?
        .strip_prefix("lumiere:activity-block:v1:")?;
    id(source).ok()?;
    if number("organizationId") != Some(organization)
        || !mine("userId")?
        || !mine("createdBy")?
        || row["privacy"] != "private"
        || row["allday"] != false
        || row["recurrency"] != false
        || row["showAs"] != "busy"
        || !matches!(row["state"].as_str()?, "confirmed" | "cancelled")
        || !row["partnerIds"].as_array()?.is_empty()
    {
        return None;
    }
    let start = event_time(&row["start"])?;
    let stop = event_time(&row["stop"])?;
    (start < stop).then(|| {
        (
            block_id,
            json!({"start":start,"stop":stop,"cancelled":row["state"] == "cancelled","activityId":source}),
        )
    })
}

async fn load_blocks(
    state: &AppState,
    context: &TrustedOperationContext,
    local: Option<u64>,
) -> Result<Value, ApiError> {
    context.require_current_placement(&state.organization_placements)?;
    let org = context.organization_id();
    let actor = context.actor_identity();
    let identity = identity_sql_literal(actor).map_err(|_| denied())?;
    let filter = local.map(|n| format!(" AND id = {n}")).unwrap_or_default();
    let rows = state.stdb.query_sql(&format!(
        "SELECT id, organization_id, user_id, created_by, privacy, state, description, \"start\", \"stop\", show_as, allday, recurrency, partner_ids \
         FROM calendar_event WHERE organization_id = {org} AND created_by = {identity} AND privacy = 'private'{filter}"
    )).await.map_err(ApiError::internal)?;
    Ok(Value::Object(
        rows.iter()
            .filter_map(|row| local_block(row, actor, org))
            .collect(),
    ))
}

async fn bridge(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Json(req): Json<Request>,
) -> Result<(HeaderMap, Json<Value>), ApiError> {
    work_store::require_bridge(&headers)?;
    let org = id(&req.organization_id)?;
    let company = id(&req.company_id)?;
    if req.connection.len() != 64
        || !req.connection.bytes().all(|b| b.is_ascii_hexdigit())
        || crate::session::parse_stdb_identity_hex(&req.actor).as_ref() != Some(&req.actor)
    {
        return Err(denied());
    }
    let scope = crate::session::calendar::Scope {
        organization: org,
        company,
        actor: &req.actor,
        connection: &req.connection,
    };
    let detail = if headers.contains_key(background::HEADER) {
        background::worker(&state, &headers, &req, &scope).await?
    } else {
        if req.job.is_some()
            || req.outcome.is_some()
            || matches!(req.action, Action::Claim | Action::Finish | Action::Receive)
        {
            return Err(denied());
        }
        let context = work_store::authorize(&state, &headers, &cookies, org, company).await?;
        if context.actor_identity() != req.actor || !allowed(context.field_access(), req.action) {
            return Err(denied());
        }
        let grant = if matches!(
            req.action,
            Action::Status
                | Action::Enable
                | Action::Disable
                | Action::BackgroundOn
                | Action::BackgroundOff
        ) && allowed(context.field_access(), Action::BackgroundOn)
        {
            background::consent(&state, &scope, &context).await
        } else {
            None
        };
        let db = work_store::connection().await?;
        let detail = exchange(
            &db,
            &req,
            load_blocks(&state, &context, req.local()?),
            grant.as_deref(),
        )
        .await?;
        context.require_current_placement(&state.organization_placements)?;
        detail
    };
    let mut headers = HeaderMap::new();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-store"),
    );
    Ok((headers, Json(detail)))
}

async fn exchange(
    db: &impl deadpool_postgres::GenericClient,
    req: &Request,
    source: impl std::future::Future<Output = Result<Value, ApiError>>,
    grant: Option<&str>,
) -> Result<Value, ApiError> {
    let [o, c, a, k] = req.params();
    let predicate = PREDICATE;
    // The worker has already taken a row lock and rechecked the current job.
    // Interactive writes cannot take a provider lease during that job.
    let lease_clear = if req.job.is_some() {
        "(lease_until IS NULL OR lease_until <= now())"
    } else {
        "(lease_until IS NULL OR lease_until <= now()) AND (job_until IS NULL OR job_until <= now())"
    };
    let current_lease = "enabled AND lease_local_id=$5 AND lease_token=$6 AND lease_until>now()";
    let local_id = req.local_id.as_deref().unwrap_or("");
    let token = req.lease.as_deref().unwrap_or("");
    let detail = match req.action {
        Action::Status
        | Action::Enable
        | Action::Disable
        | Action::BackgroundOn
        | Action::BackgroundOff => background::settings(db, req, grant).await?,
        Action::Claim | Action::Finish | Action::Receive => return Err(invalid()),
        Action::Busy | Action::Pull => {
            let row = db
                .query_opt(
                    &format!(
                        "SELECT enabled,bindings,job_until > now() AS running FROM work.calendar_bindings WHERE {predicate}"
                    ),
                    &req.params(),
                )
                .await
                .map_err(db_error)?;
            let enabled = row.as_ref().is_some_and(|r| r.get::<_, bool>(0));
            if !enabled {
                return Err(denied());
            }
            if req.action == Action::Pull {
                let row = row.ok_or_else(denied)?;
                if req.job.is_none() && row.get::<_, Option<bool>>("running") == Some(true) {
                    return Err(conflict());
                }
                let mut bindings: Value = row.get(1);
                let blocks = source.await?;
                let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
                bindings
                    .as_object_mut()
                    .ok_or_else(conflict)?
                    .retain(|key, binding| {
                        let Some(block) = blocks.get(key) else {
                            return false;
                        };
                        block["stop"].as_str() > Some(now.as_str())
                            || binding["baseline"]["stop"].as_str() > Some(now.as_str())
                    });
                json!({"enabled":enabled,"bindings":bindings})
            } else {
                json!({"enabled":enabled})
            }
        }
        Action::Push | Action::Remove | Action::Accept | Action::Verify => {
            let blocks = source.await?;
            let local = blocks.get(local_id).ok_or_else(denied)?;
            if (req.action == Action::Push && local["cancelled"] == true)
                || (req.action == Action::Remove && local["cancelled"] != true)
            {
                return Err(conflict());
            }
            if req.action == Action::Verify {
                db.query_opt(&format!("UPDATE work.calendar_bindings SET lease_action=CASE WHEN lease_action='accept' THEN 'verified_accept' ELSE lease_action END
                     WHERE {predicate} AND {current_lease} AND lease_until>now()+interval '30 seconds' RETURNING enabled"),
                    &[o,c,a,k,&local_id,&token]).await.map_err(db_error)?.ok_or_else(conflict)?;
                json!({"local":local})
            } else {
                let lease = opaque_correlation_id();
                let action = if req.action == Action::Accept {
                    "accept"
                } else {
                    "publish"
                };
                let row = db.query_opt(&format!(
                    "UPDATE work.calendar_bindings SET lease_token=$6, lease_action=$7, pending_receive=NULL, lease_local_id=$5, lease_until=now()+interval '90 seconds'
                     WHERE {predicate} AND enabled AND {lease_clear}
                       AND (bindings ? $5::text OR
                           (SELECT count(*) FROM jsonb_each(bindings) AS item
                             WHERE (item.value #>> '{{baseline,stop}}')::timestamptz > now()) < 50)
                     RETURNING bindings -> $5::text"),
                    &[o,c,a,k,&local_id,&lease,&action]).await.map_err(db_error)?.ok_or_else(conflict)?;
                let binding: Option<Value> = row.get(0);
                json!({"local":local,"lease":lease,"binding":binding})
            }
        }
        Action::Commit | Action::Release => {
            id(local_id)?;
            let save = req.action == Action::Commit;
            if save && req.binding.is_none() {
                return Err(invalid());
            }
            let value = req.binding.as_ref().unwrap_or(&Value::Null);
            if save && !value.is_null() && (!value.is_object() || value.to_string().len() > 8192) {
                return Err(invalid());
            }
            let count = db.execute(&format!(
                "UPDATE work.calendar_bindings SET lease_token=NULL,lease_local_id=NULL,lease_until=NULL,lease_action=NULL,pending_receive=NULL,
                 bindings=CASE WHEN NOT $7::boolean THEN bindings WHEN $8::jsonb='null'::jsonb THEN bindings - $5::text
                 ELSE bindings || jsonb_build_object($5::text,$8::jsonb) END WHERE {predicate} AND {current_lease}
                 AND (NOT $7::boolean OR pending_receive IS NULL OR (lease_action='received' AND pending_receive=$8::jsonb))"),
                &[o,c,a,k,&local_id,&token,&save,&value]).await.map_err(db_error)?;
            if count != 1 {
                return Err(conflict());
            }
            json!({"ok":true})
        }
    };
    Ok(detail)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_owned_private_activity_blocks_supply_sync_times() {
        let actor = "ab".repeat(32);
        let row = json!({
            "organizationId":42,"id":"18446744073709551615","createdBy":actor,"userId":format!("0x{actor}"),
            "privacy":"private","state":"confirmed","allday":false,"recurrency":false,"showAs":"busy",
            "partnerIds":[],"description":"lumiere:activity-block:v1:9",
            "start":{"microsSinceUnixEpoch":1000000},"stop":{"microsSinceUnixEpoch":2000000}
        });
        let (key, block) = local_block(&row, &actor, 42).unwrap();
        assert_eq!(key, u64::MAX.to_string());
        assert_eq!(
            block,
            json!({"start":"1970-01-01T00:00:01.000Z","stop":"1970-01-01T00:00:02.000Z","cancelled":false,"activityId":"9"})
        );
        for (field, invalid) in [
            ("organizationId", json!(41)),
            ("createdBy", json!("cd".repeat(32))),
            ("userId", json!(null)),
            ("privacy", json!("public")),
            ("state", json!("draft")),
            ("partnerIds", json!([3])),
            ("showAs", json!("free")),
            ("recurrency", json!(true)),
            ("description", json!("lumiere:activity-block:v1:01")),
            ("description", json!("ordinary event")),
            ("stop", json!({"microsSinceUnixEpoch":2000001})),
        ] {
            let mut changed = row.clone();
            changed[field] = invalid;
            assert!(local_block(&changed, &actor, 42).is_none(), "{field}");
        }
    }

    #[test]
    fn remote_writes_require_current_calendar_and_activity_permissions() {
        let mut access = FieldAccessContext {
            organization_id: 7,
            role_id: 1,
            role_permissions: vec!["calendar_event:read".into(), "activity:read".into()],
            ..Default::default()
        };
        assert!(allowed(&access, Action::Busy));
        assert!(!allowed(&access, Action::Push));
        assert!(!allowed(&access, Action::BackgroundOn));
        assert!(!allowed(&access, Action::Claim));
        assert!(allowed(&access, Action::BackgroundOff));
        access.role_permissions.push("calendar_event:write".into());
        assert!(allowed(&access, Action::Push));
        assert!(allowed(&access, Action::Claim));
        access.field_permissions.push(serde_json::from_value(json!({
            "organizationId":7,"roleId":1,"resource":"calendar-events","action":"read","allowedFields":["name"]
        })).unwrap());
        assert!(!allowed(&access, Action::Push));
        assert!(!allowed(&access, Action::Pull));
        assert!(!allowed(&access, Action::Claim));
        assert!(allowed(&access, Action::Disable));
    }

    #[tokio::test]
    async fn database_serializes_writes_and_isolates_actor_company_and_connection() {
        let Some(db) = work_store::test_connection().await else {
            return;
        };
        let org = opaque_correlation_id();
        let mut req = Request {
            organization_id: org.clone(),
            company_id: "2".into(),
            actor: "ab".repeat(32),
            connection: "cc".repeat(32),
            action: Action::Status,
            local_id: Some("9".into()),
            lease: None,
            binding: None,
            job: None,
            outcome: None,
        };
        let source =
            || async { Ok(json!({"9":{"cancelled":false,"stop":"2099-01-02T00:00:00.000Z"}})) };
        assert_eq!(
            exchange(&db, &req, source(), None).await.unwrap()["enabled"],
            false
        );
        req.action = Action::Push;
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.action = Action::Enable;
        exchange(&db, &req, source(), None).await.unwrap();
        req.action = Action::Push;
        let grant = exchange(&db, &req, source(), None).await.unwrap();
        assert!(grant["binding"].is_null());
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.action = Action::Disable;
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.action = Action::Commit;
        req.lease = Some("wrong".into());
        req.binding = Some(
            json!({"remoteId":"event","lastVersion":"etag","baseline":{"stop":"2099-01-02T00:00:00.000Z"}}),
        );
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.lease = Some(grant["lease"].as_str().unwrap().into());
        exchange(&db, &req, source(), None).await.unwrap();
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.action = Action::Pull;
        assert_eq!(
            exchange(&db, &req, source(), None).await.unwrap()["bindings"]["9"]["lastVersion"],
            "etag"
        );
        req.company_id = "3".into();
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.company_id = "2".into();
        req.actor = "bd".repeat(32);
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.actor = "ab".repeat(32);
        req.connection = "dd".repeat(32);
        assert!(exchange(&db, &req, source(), None).await.is_err());
        req.connection = "cc".repeat(32);
        req.action = Action::Disable;
        exchange(&db, &req, source(), None).await.unwrap();
        req.action = Action::Pull;
        assert!(exchange(&db, &req, source(), None).await.is_err());
        db.execute(
            "DELETE FROM work.calendar_bindings WHERE organization_id=$1",
            &[&org],
        )
        .await
        .unwrap();
    }
}
