//! Background calendar work requires both server secrets, an explicitly
//! enrolled platform user and a short-lived, exclusive job for this account.
use super::{
    allowed, conflict, db_error, denied, exchange, invalid, load_blocks, opaque_correlation_id,
    work_store, Action, ApiError, AppState, HeaderMap, Request, TrustedOperationContext, PREDICATE,
};
use crate::{query_exec::resolve_membership_company_id, session::calendar::Scope};
use chrono::{SecondsFormat, Utc};
use deadpool_postgres::{Client, GenericClient};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::future::ready;

pub(super) const HEADER: &str = "x-lumiere-calendar-worker";

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Outcome {
    Ok,
    Review,
    Error,
}

struct Settings {
    secret: String,
    key: [u8; 32],
}

fn config(state: &AppState) -> Option<Settings> {
    let secret = std::env::var("LUMIERE_CALENDAR_WORKER_SECRET").ok()?;
    let encoded = std::env::var("LUMIERE_CALENDAR_DELEGATION_KEY").ok()?;
    let bridge = std::env::var("LUMIERE_WORK_BRIDGE_SECRET").ok()?;
    let key: [u8; 32] = hex::decode(&encoded).ok()?.try_into().ok()?;
    if secret.len() < 32
        || secret.trim() != secret
        || secret == bridge
        || encoded.eq_ignore_ascii_case(&secret)
        || encoded.eq_ignore_ascii_case(&bridge)
        || state.config.stdb_credential_encryption_key.as_ref()? == &key
        || key == [0; 32]
    {
        return None;
    }
    Some(Settings { secret, key })
}

pub(super) async fn consent(
    state: &AppState,
    scope: &Scope<'_>,
    context: &TrustedOperationContext,
) -> Option<String> {
    let cfg = config(state)?;
    scope.consent(state, context, &cfg.key).await.ok()
}

fn require_worker(headers: &HeaderMap, secret: &str) -> Result<(), ApiError> {
    let mut values = headers.get_all(HEADER).iter();
    let presented = values.next().ok_or(ApiError::Unauthorized)?;
    let a = Sha256::digest(presented.as_bytes());
    let b = Sha256::digest(secret.as_bytes());
    if values.next().is_some() || a.iter().zip(b).fold(0u8, |n, (x, y)| n | (x ^ y)) != 0 {
        return Err(ApiError::Unauthorized);
    }
    Ok(())
}

pub(super) async fn settings(
    db: &impl GenericClient,
    req: &Request,
    grant: Option<&str>,
) -> Result<Value, ApiError> {
    let [o, c, a, k] = req.params();
    // Revocation also invalidates a batch already in progress. Do not lose
    // the provider id of an in-flight write by revoking its individual lease.
    match req.action {
        Action::Enable | Action::Disable => {
            let enabled = req.action == Action::Enable;
            db.query_opt(
                "INSERT INTO work.calendar_bindings AS b (organization_id,company_id,actor_id,connection_key,enabled) VALUES ($1,$2,$3,$4,$5)
                 ON CONFLICT (organization_id,company_id,actor_id,connection_key) DO UPDATE SET
                 enabled=EXCLUDED.enabled,
                 revoked_at=CASE WHEN $5 THEN NULL ELSE COALESCE(b.revoked_at, now()) END,
                 background_grant=CASE WHEN $5 THEN b.background_grant END,
                 job_token=CASE WHEN $5 THEN b.job_token END,
                 job_until=CASE WHEN $5 THEN b.job_until END,
                 last_run=CASE WHEN $5 THEN b.last_run END,
                 outcome=CASE WHEN $5 THEN b.outcome END
                 WHERE b.lease_until IS NULL OR b.lease_until <= now() RETURNING enabled",
                &[o,c,a,k,&enabled]).await.map_err(db_error)?.ok_or_else(conflict)?;
        }
        Action::BackgroundOn | Action::BackgroundOff => {
            let consent = if req.action == Action::BackgroundOn {
                Some(grant.ok_or_else(denied)?)
            } else {
                None
            };
            db.query_opt(&format!(
                "UPDATE work.calendar_bindings SET background_grant=$5, job_token=NULL, job_until=NULL, last_run=NULL, outcome=NULL
                 WHERE {PREDICATE} AND enabled AND (lease_until IS NULL OR lease_until<=now())
                 AND ($5::text IS NULL OR job_until IS NULL OR job_until<=now()) RETURNING enabled"),
                &[o,c,a,k,&consent]).await.map_err(db_error)?.ok_or_else(conflict)?;
        }
        Action::Status => {}
        _ => return Err(invalid()),
    }
    let row = db.query_opt(&format!(
        "SELECT enabled, background_grant IS NOT NULL,
            to_char((CASE WHEN job_until<=now() THEN job_until ELSE last_run END) AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"'),
            CASE WHEN job_until<=now() THEN 'error' ELSE outcome END
         FROM work.calendar_bindings WHERE {PREDICATE}"), &req.params()).await.map_err(db_error)?;
    let row = row.as_ref();
    Ok(json!({
        "enabled": row.is_some_and(|r| r.get::<_,bool>(0)),
        "backgroundAvailable": grant.is_some(),
        "background": row.is_some_and(|r| r.get::<_,bool>(1)),
        "lastRun": row.and_then(|r| r.get::<_,Option<String>>(2)),
        "outcome": row.and_then(|r| r.get::<_,Option<String>>(3)),
    }))
}

// Claim is one compare-and-set. A crashed worker's lease can be reclaimed.
// Identity and calendar data are not returned until full authorization below.
async fn claim(db: &Client, req: &Request, job: &str) -> Result<Option<String>, ApiError> {
    let [o, c, a, k] = req.params();
    let row = db.query_opt(&format!(
        "UPDATE work.calendar_bindings SET job_token=$5, job_until=now()+interval '180 seconds'
         WHERE {PREDICATE} AND enabled AND revoked_at IS NULL AND background_grant IS NOT NULL
           AND NOT EXISTS (
               SELECT 1 FROM work.calendar_connections cc
               WHERE cc.organization_id = work.calendar_bindings.organization_id
                 AND cc.company_id = work.calendar_bindings.company_id
                 AND cc.actor_id = work.calendar_bindings.actor_id
                 AND cc.connection_key = work.calendar_bindings.connection_key
                 AND cc.status = 'revoked'
           )
           AND (job_until IS NULL OR job_until<=now()) AND (lease_until IS NULL OR lease_until<=now())
           AND (last_run IS NULL OR last_run<=now()-interval '5 minutes')
         RETURNING background_grant"),
        &[o,c,a,k,&job]).await.map_err(db_error)?;
    Ok(row.map(|r| r.get(0)))
}

async fn finish(
    db: &impl GenericClient,
    req: &Request,
    job: &str,
    outcome: Outcome,
) -> Result<Value, ApiError> {
    let [o, c, a, k] = req.params();
    let result = match outcome {
        Outcome::Ok => "ok",
        Outcome::Review => "review",
        Outcome::Error => "error",
    };
    db.query_opt(
        &format!(
        "UPDATE work.calendar_bindings SET job_token=NULL, job_until=NULL,last_run=now(),outcome=$6
         WHERE {PREDICATE} AND enabled AND background_grant IS NOT NULL
           AND job_token=$5 AND job_until>now() RETURNING enabled"),
        &[o, c, a, k, &job, &result],
    )
    .await
    .map_err(db_error)?
    .ok_or_else(conflict)?;
    Ok(json!({"ok":true}))
}

pub(super) async fn worker(
    state: &AppState,
    headers: &HeaderMap,
    req: &Request,
    scope: &Scope<'_>,
) -> Result<Value, ApiError> {
    let cfg = config(state).ok_or_else(denied)?;
    require_worker(headers, &cfg.secret)?;
    if matches!(
        req.action,
        Action::Status
            | Action::Enable
            | Action::Disable
            | Action::BackgroundOn
            | Action::BackgroundOff
    ) || (req.action == Action::Claim) != req.job.is_none()
        || (req.action == Action::Finish) != req.outcome.is_some()
    {
        return Err(denied());
    }
    let db = work_store::connection().await?;
    let job = req.job.clone().unwrap_or_else(opaque_correlation_id);
    let consent = if req.action == Action::Claim {
        let Some(grant) = claim(&db, req, &job).await? else {
            return Ok(json!({"job":null,"blocks":{}}));
        };
        grant
    } else {
        let [o, c, a, k] = req.params();
        db.query_opt(
            &format!(
                "SELECT background_grant FROM work.calendar_bindings WHERE {PREDICATE}
             AND enabled AND background_grant IS NOT NULL AND job_token=$5 AND job_until>now()"
            ),
            &[o, c, a, k, &job],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(conflict)?
        .get(0)
    };
    // Never hold a work-store connection during external identity lookups.
    drop(db);
    let result = run(state, req, scope, &cfg.key, &job, &consent).await;
    // A failure before the worker receives its job token must still be visible.
    if req.action == Action::Claim && result.is_err() {
        let db = work_store::connection().await?;
        let _ = finish(&db, req, &job, Outcome::Error).await;
    }
    result
}

async fn run(
    state: &AppState,
    req: &Request,
    scope: &Scope<'_>,
    key: &[u8; 32],
    job: &str,
    consent: &str,
) -> Result<Value, ApiError> {
    let session = scope.authorize(state, consent, key).await?;
    let context = TrustedOperationContext::for_resource_read(state, &session)?;
    context.require_current_placement(&state.organization_placements)?;
    if context.actor_identity() != scope.actor
        || context.organization_id() != scope.organization
        || !allowed(context.field_access(), Action::Claim)
        || resolve_membership_company_id(
            context.client(),
            scope.organization,
            scope.actor,
            Some(scope.company),
            "Company access denied",
        )
        .await?
            != scope.company
    {
        return Err(denied());
    }
    let blocks = match req.action {
        Action::Claim
        | Action::Pull
        | Action::Push
        | Action::Remove
        | Action::Accept
        | Action::Receive
        | Action::Verify => load_blocks(state, &context, req.local()?).await?,
        _ => Value::Null,
    };
    // Recheck the grant and lease atomically with every read or mutation.
    // These locks cover database work only, never provider requests.
    let mut db = work_store::connection().await?;
    let tx = db.transaction().await.map_err(db_error)?;
    context.require_current_placement(&state.organization_placements)?;
    if req.action == Action::Receive {
        let local_id = req.local_id.as_deref().ok_or_else(invalid)?;
        let local = blocks.get(local_id).ok_or_else(denied)?;
        let remote = req.binding.as_ref().ok_or_else(invalid)?;
        let binding = reserve_inbound(&tx, req, job, consent, local, remote).await?;
        tx.commit().await.map_err(db_error)?;
        drop(db);
        // Only the guarded actor reducer can change the ERP event. A
        // successful change must subsequently commit the exact same target.
        let result = super::receive::receive(
            state,
            &session,
            req,
            local,
            &binding,
            (!remote.is_null()).then_some(remote),
        )
        .await?;
        context.require_current_placement(&state.organization_placements)?;
        let db = work_store::connection().await?;
        received(&db, req, job, consent, remote).await?;
        return Ok(result);
    }
    let result = apply(&tx, req, job, consent, blocks).await?;
    tx.commit().await.map_err(db_error)?;
    Ok(result)
}

fn validate_target(local: &Value, binding: &Value, remote: &Value) -> Result<(), ApiError> {
    let present = |v: &Value| v.as_str().is_some_and(|s| !s.trim().is_empty());
    if !present(&binding["remoteId"])
        || !present(&binding["lastVersion"])
        || local["cancelled"] != false
        || !present(&local["start"])
        || !present(&local["stop"])
        || local["start"] != binding["baseline"]["start"]
        || local["stop"] != binding["baseline"]["stop"]
    {
        return Err(conflict());
    }
    if !remote.is_null()
        && (remote.to_string().len() > 8192
            || remote["remoteId"] != binding["remoteId"]
            || !present(&remote["lastVersion"])
            || remote["lastVersion"] == binding["lastVersion"]
            || !present(&remote["baseline"]["start"])
            || !present(&remote["baseline"]["stop"])
            || remote["baseline"] == binding["baseline"])
    {
        return Err(conflict());
    }
    Ok(())
}

async fn reserve_inbound(
    tx: &deadpool_postgres::Transaction<'_>,
    req: &Request,
    job: &str,
    consent: &str,
    local: &Value,
    remote: &Value,
) -> Result<Value, ApiError> {
    let [o, c, a, k] = req.params();
    let local_id = req.local_id.as_deref().ok_or_else(invalid)?;
    let lease = req.lease.as_deref().ok_or_else(invalid)?;
    let row = tx
        .query_opt(
            &format!(
                "UPDATE work.calendar_bindings SET pending_receive=$9,lease_action='receiving'
         WHERE {PREDICATE} AND enabled AND job_token=$5 AND background_grant=$6
           AND job_until>clock_timestamp()+interval '30 seconds'
           AND lease_local_id=$7 AND lease_token=$8 AND lease_action='verified_accept'
           AND lease_until>clock_timestamp()+interval '30 seconds' AND bindings ? $7::text
         RETURNING bindings -> $7::text"
            ),
            &[o, c, a, k, &job, &consent, &local_id, &lease, &remote],
        )
        .await
        .map_err(db_error)?
        .ok_or_else(conflict)?;
    let binding: Value = row.get(0);
    validate_target(local, &binding, remote)?;
    Ok(binding)
}

async fn received(
    db: &Client,
    req: &Request,
    job: &str,
    consent: &str,
    remote: &Value,
) -> Result<(), ApiError> {
    let [o, c, a, k] = req.params();
    db.query_opt(
        &format!(
            "UPDATE work.calendar_bindings SET lease_action='received'
         WHERE {PREDICATE} AND enabled AND job_token=$5 AND background_grant=$6
           AND job_until>clock_timestamp() AND lease_until>clock_timestamp()
           AND lease_local_id=$7 AND lease_token=$8 AND lease_action='receiving'
           AND pending_receive=$9 RETURNING enabled"
        ),
        &[
            o,
            c,
            a,
            k,
            &job,
            &consent,
            &req.local_id,
            &req.lease,
            &remote,
        ],
    )
    .await
    .map_err(db_error)?
    .ok_or_else(conflict)?;
    Ok(())
}

async fn apply(
    tx: &deadpool_postgres::Transaction<'_>,
    req: &Request,
    job: &str,
    consent: &str,
    mut blocks: Value,
) -> Result<Value, ApiError> {
    let [o, c, a, k] = req.params();
    let verify = req.action == Action::Verify;
    let locked = tx.query_opt(&format!(
        "SELECT bindings FROM work.calendar_bindings WHERE {PREDICATE} AND enabled AND background_grant=$6
         AND job_token=$5 AND job_until>clock_timestamp() + CASE WHEN $7 THEN interval '30 seconds' ELSE interval '0 seconds' END FOR UPDATE"),
        &[o,c,a,k,&job,&consent,&verify]).await.map_err(db_error)?.ok_or_else(conflict)?;
    match req.action {
        Action::Claim => {
            let bindings: Value = locked.get(0);
            let now = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
            blocks
                .as_object_mut()
                .ok_or_else(conflict)?
                .retain(|id, block| {
                    block["stop"].as_str() > Some(now.as_str())
                        || bindings[id]["baseline"]["stop"].as_str() > Some(now.as_str())
                });
            Ok(json!({"job":job,"blocks":blocks}))
        }
        Action::Finish => finish(tx, req, job, req.outcome.ok_or_else(invalid)?).await,
        _ => exchange(tx, req, ready(Ok(blocks)), None).await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn worker_header_rejects_missing_invalid_and_duplicate_credentials() {
        let mut headers = HeaderMap::new();
        assert!(require_worker(&headers, "worker").is_err());
        headers.insert(HEADER, HeaderValue::from_static("bridge"));
        assert!(require_worker(&headers, "worker").is_err());
        headers.insert(HEADER, HeaderValue::from_static("worker"));
        assert!(require_worker(&headers, "worker").is_ok());
        headers.append(HEADER, HeaderValue::from_static("worker"));
        assert!(require_worker(&headers, "worker").is_err());
    }

    #[test]
    fn receiving_requires_an_unchanged_owned_binding_and_explicit_target() {
        let local = json!({"start":"a","stop":"b","cancelled":false});
        let binding =
            json!({"remoteId":"event","lastVersion":"1","baseline":{"start":"a","stop":"b"}});
        let remote =
            json!({"remoteId":"event","lastVersion":"2","baseline":{"start":"b","stop":"c"}});
        assert!(validate_target(&local, &binding, &remote).is_ok());
        assert!(validate_target(&local, &binding, &Value::Null).is_ok());
        assert!(validate_target(&local, &binding, &binding).is_err());
        assert!(validate_target(&local, &remote, &Value::Null).is_err());
        let mut wrong = remote.clone();
        wrong["remoteId"] = json!("elsewhere");
        assert!(validate_target(&local, &binding, &wrong).is_err());
        let mut cancelled = local;
        cancelled["cancelled"] = json!(true);
        assert!(validate_target(&cancelled, &binding, &remote).is_err());
        let mut input = json!({
            "organizationId":"1","companyId":"2","actor":"ab".repeat(32),
            "connection":"cc".repeat(32),"action":"receive",
        });
        let missing: Request = serde_json::from_value(input.clone()).unwrap();
        assert_eq!(missing.binding, None);
        input["binding"] = Value::Null;
        let cancellation: Request = serde_json::from_value(input).unwrap();
        assert_eq!(cancellation.binding, Some(Value::Null));
    }

    #[tokio::test]
    async fn inbound_lease_can_apply_only_once_and_only_commit_the_approved_target() {
        let Some(mut db) = work_store::test_connection().await else {
            return;
        };
        let local = json!({"start":"2099-01-02T00:00:00.000Z","stop":"2099-01-02T01:00:00.000Z","cancelled":false});
        let binding = json!({"remoteId":"event","lastVersion":"1","baseline":{"start":local["start"],"stop":local["stop"]}});
        let remote = json!({"remoteId":"event","lastVersion":"2","baseline":{"start":"2099-01-02T01:00:00.000Z","stop":"2099-01-02T02:00:00.000Z"}});
        let mut req: Request = serde_json::from_value(json!({
            "organizationId": opaque_correlation_id(), "companyId":"2","actor":"ab".repeat(32),
            "connection":"cc".repeat(32),"action":"enable","localId":"9",
        }))
        .unwrap();
        settings(&db, &req, None).await.unwrap();
        req.action = Action::BackgroundOn;
        settings(&db, &req, Some("consent")).await.unwrap();
        let [o, c, a, k] = req.params();
        db.execute(
            &format!("UPDATE work.calendar_bindings SET bindings=$5 WHERE {PREDICATE}"),
            &[o, c, a, k, &json!({"9":binding})],
        )
        .await
        .unwrap();
        assert!(claim(&db, &req, "job").await.unwrap().is_some());
        req.job = Some("job".into());
        req.action = Action::Accept;
        let blocks = json!({"9":local});
        let tx = db.transaction().await.unwrap();
        let reservation = apply(&tx, &req, "job", "consent", blocks.clone())
            .await
            .unwrap();
        req.lease = Some(reservation["lease"].as_str().unwrap().into());
        assert!(
            reserve_inbound(&tx, &req, "job", "consent", &local, &remote)
                .await
                .is_err()
        );
        req.action = Action::Verify;
        apply(&tx, &req, "job", "consent", blocks).await.unwrap();
        req.action = Action::Receive;
        assert!(
            reserve_inbound(&tx, &req, "wrong", "consent", &local, &remote)
                .await
                .is_err()
        );
        assert_eq!(
            reserve_inbound(&tx, &req, "job", "consent", &local, &remote)
                .await
                .unwrap(),
            binding
        );
        assert!(
            reserve_inbound(&tx, &req, "job", "consent", &local, &remote)
                .await
                .is_err()
        );
        req.action = Action::Commit;
        req.binding = Some(remote.clone());
        assert!(apply(&tx, &req, "job", "consent", Value::Null)
            .await
            .is_err());
        tx.commit().await.unwrap();
        assert!(received(&db, &req, "job", "consent", &Value::Null)
            .await
            .is_err());
        received(&db, &req, "job", "consent", &remote)
            .await
            .unwrap();
        let tx = db.transaction().await.unwrap();
        req.binding = Some(Value::Null);
        assert!(apply(&tx, &req, "job", "consent", Value::Null)
            .await
            .is_err());
        req.binding = Some(remote);
        apply(&tx, &req, "job", "consent", Value::Null)
            .await
            .unwrap();
        tx.commit().await.unwrap();
        db.execute(
            &format!("DELETE FROM work.calendar_bindings WHERE {PREDICATE}"),
            &req.params(),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn database_background_consent_leases_and_revocation() {
        let Some(mut db) = work_store::test_connection().await else {
            return;
        };
        let mut req: Request = serde_json::from_value(json!({
            "organizationId": opaque_correlation_id(), "companyId":"2","actor":"ab".repeat(32),
            "connection":"cc".repeat(32),"action":"backgroundon",
        }))
        .unwrap();
        let grant = Some("grant");
        assert!(settings(&db, &req, grant).await.is_err());
        req.action = Action::Enable;
        let enabled = settings(&db, &req, grant).await.unwrap();
        assert_eq!(enabled["backgroundAvailable"], true);
        assert_eq!(enabled["background"], false);
        assert!(claim(&db, &req, "no-consent").await.unwrap().is_none());
        req.action = Action::BackgroundOn;
        assert!(settings(&db, &req, None).await.is_err());
        let background = settings(&db, &req, grant).await.unwrap();
        assert_eq!(background["background"], true);
        assert!(background["lastRun"].is_null());
        req.action = Action::Claim;
        req.company_id = "3".into();
        assert!(claim(&db, &req, "other").await.unwrap().is_none());
        req.company_id = "2".into();
        let (one, two) = tokio::join!(claim(&db, &req, "one"), claim(&db, &req, "two"));
        let claims = [one.unwrap(), two.unwrap()];
        assert_eq!(claims.iter().flatten().count(), 1);
        let job = if claims[0].is_some() { "one" } else { "two" };
        let blocks = json!({
            "9":{"cancelled":false,"stop":"2099-01-02T00:00:00.000Z"},
            "10":{"cancelled":false,"stop":"2001-01-02T00:00:00.000Z"}
        });
        let tx = db.transaction().await.unwrap();
        assert!(apply(&tx, &req, "wrong", "grant", blocks.clone())
            .await
            .is_err());
        assert!(apply(&tx, &req, job, "revoked", blocks.clone())
            .await
            .is_err());
        let data = apply(&tx, &req, job, "grant", blocks.clone())
            .await
            .unwrap();
        assert_eq!(data["blocks"].as_object().unwrap().len(), 1);
        assert_eq!(data["blocks"]["9"], blocks["9"]);
        tx.commit().await.unwrap();
        req.local_id = Some("9".into());
        req.action = Action::Push;
        assert!(exchange(&db, &req, ready(Ok(blocks.clone())), None)
            .await
            .is_err());
        req.job = Some(job.into());
        let tx = db.transaction().await.unwrap();
        let reservation = apply(&tx, &req, job, "grant", blocks.clone())
            .await
            .unwrap();
        req.lease = Some(reservation["lease"].as_str().unwrap().into());
        req.action = Action::Verify;
        let verified = apply(&tx, &req, job, "grant", blocks).await.unwrap();
        assert_eq!(verified["local"], reservation["local"]);
        req.action = Action::Release;
        apply(&tx, &req, job, "grant", Value::Null).await.unwrap();
        tx.commit().await.unwrap();
        assert!(finish(&db, &req, "wrong", Outcome::Ok).await.is_err());
        finish(&db, &req, job, Outcome::Review).await.unwrap();
        assert!(claim(&db, &req, "early").await.unwrap().is_none());
        req.action = Action::Status;
        req.job = None;
        let completed = settings(&db, &req, grant).await.unwrap();
        assert_eq!(completed["outcome"], "review");
        chrono::DateTime::parse_from_rfc3339(completed["lastRun"].as_str().unwrap()).unwrap();
        db.execute(&format!("UPDATE work.calendar_bindings SET last_run=now()-interval '6 minutes' WHERE {PREDICATE}"), &req.params()).await.unwrap();
        assert!(claim(&db, &req, "expired").await.unwrap().is_some());
        db.execute(&format!("UPDATE work.calendar_bindings SET job_until=now()-interval '1 second' WHERE {PREDICATE}"), &req.params()).await.unwrap();
        assert!(finish(&db, &req, "expired", Outcome::Ok).await.is_err());
        assert_eq!(
            settings(&db, &req, grant).await.unwrap()["outcome"],
            "error"
        );
        assert!(claim(&db, &req, "next").await.unwrap().is_some());
        req.action = Action::BackgroundOff;
        let revoked = settings(&db, &req, None).await.unwrap();
        assert_eq!(revoked["background"], false);
        assert_eq!(revoked["enabled"], true);
        assert!(finish(&db, &req, "next", Outcome::Ok).await.is_err());
        assert!(claim(&db, &req, "revoked").await.unwrap().is_none());
        req.action = Action::BackgroundOn;
        settings(&db, &req, grant).await.unwrap();
        req.action = Action::Disable;
        settings(&db, &req, None).await.unwrap();
        req.action = Action::Enable;
        assert_eq!(
            settings(&db, &req, grant).await.unwrap()["background"],
            false
        );
        db.execute(
            &format!("DELETE FROM work.calendar_bindings WHERE {PREDICATE}"),
            &req.params(),
        )
        .await
        .unwrap();
    }
}
