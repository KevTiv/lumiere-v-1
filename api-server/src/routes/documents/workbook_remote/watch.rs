//! A Drive notification is a signal to review an original workbook.

use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    http::{header::CACHE_CONTROL, HeaderMap, HeaderName, StatusCode},
    routing::{get, post},
    Json, Router,
};
use chrono::Utc;
use deadpool_postgres::GenericClient;
use rand::{rngs::OsRng, RngCore};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use super::{access, changed, db, drive::WatchChannel, unlinked, Book, Scope, KEY};
use crate::{error::ApiError, state::AppState, web_session::OrgSession};

const CALLBACK_PATH: &str = "/api/documents/workbook-remote/notifications";
const LEASE_MILLIS: i64 = 3_600_000;
const PENDING_SECONDS: i64 = 90;
const TABLE: &str = "lumiere_platform.sales_workbook_remote_watch";
const REPORTED: &str = "remote_change_reported";

pub(super) type StatusResponse = ([(HeaderName, &'static str); 1], Json<Value>);

pub(super) fn private(value: Value) -> StatusResponse {
    ([(CACHE_CONTROL, "private, no-store")], Json(value))
}

fn callback_url(origin: &str) -> Option<String> {
    let url = reqwest::Url::parse(origin).ok()?;
    if url.scheme() != "https"
        || url.domain().is_none_or(|domain| !domain.contains('.'))
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    Some(format!(
        "{}{CALLBACK_PATH}",
        url.origin().ascii_serialization()
    ))
}

fn configured_callback() -> Option<String> {
    callback_url(&std::env::var("LUMIERE_WORKBOOK_DRIVE_WEBHOOK_BASE").ok()?)
}

fn random_hex<const N: usize>() -> String {
    let mut random = [0; N];
    OsRng.fill_bytes(&mut random);
    hex::encode(random)
}

fn lower_hex(value: &str, len: usize) -> bool {
    value.len() == len
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn resource_id_valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 256
        && value
            .bytes()
            .all(|byte| byte.is_ascii_graphic() && byte != b',')
}

enum Signal {
    Sync,
    Changed,
}

struct Notice<'a> {
    channel: &'a str,
    token_digest: [u8; 32],
    resource: &'a str,
    number: u64,
    signal: Signal,
}

impl<'a> Notice<'a> {
    fn parse(headers: &'a HeaderMap) -> Option<Self> {
        fn single<'a>(headers: &'a HeaderMap, key: &'static str) -> Option<&'a str> {
            let all = headers.get_all(key);
            let mut values = all.iter();
            let value = values.next()?.to_str().ok()?;
            values.next().is_none().then_some(value)
        }
        let channel = single(headers, "x-goog-channel-id")?;
        let token = single(headers, "x-goog-channel-token")?;
        let resource = single(headers, "x-goog-resource-id")?;
        let raw_number = single(headers, "x-goog-message-number")?;
        let number = raw_number.parse::<u64>().ok()?;
        let signal = match single(headers, "x-goog-resource-state")? {
            "sync" => Signal::Sync,
            "change" | "update" | "exists" | "not_exists" | "add" | "remove" | "trash"
            | "untrash" => Signal::Changed,
            _ => return None,
        };
        if !lower_hex(channel, 32)
            || !lower_hex(token, 64)
            || !resource_id_valid(resource)
            || number == 0
            || raw_number != number.to_string()
        {
            return None;
        }
        Some(Self {
            channel,
            token_digest: Sha256::digest(token.as_bytes()).into(),
            resource,
            number,
            signal,
        })
    }
}

fn digest_matches(stored: &[u8], offered: &[u8; 32]) -> bool {
    stored.len() == offered.len()
        && stored
            .iter()
            .zip(offered)
            .fold(0, |diff, (a, b)| diff | (a ^ b))
            == 0
}

#[derive(Debug, PartialEq, Eq)]
enum Transition {
    Ignore,
    Hold,
    Advance,
    Report,
}

fn transition(
    notice: &Notice<'_>,
    active_resource: Option<&str>,
    pending_resource: Option<&str>,
    last_number: Option<u64>,
    live: bool,
) -> Transition {
    if !live
        || last_number.is_some_and(|last| notice.number <= last)
        || active_resource
            .or(pending_resource)
            .is_some_and(|resource| resource != notice.resource)
    {
        return Transition::Ignore;
    }
    match (active_resource, &notice.signal) {
        (None, _) => Transition::Hold,
        (Some(_), Signal::Sync) => Transition::Advance,
        (Some(_), Signal::Changed) => Transition::Report,
    }
}

fn verified_expiration(
    channel: &WatchChannel,
    requested_id: &str,
    maximum: i64,
    now: i64,
) -> Option<i64> {
    let expires = channel.expiration.parse::<i64>().ok()?;
    (channel.id == requested_id
        && resource_id_valid(&channel.resource_id)
        && expires > now
        && expires <= maximum)
        .then_some(expires)
}

async fn watch_state(book: &Book) -> Result<StatusResponse, ApiError> {
    let row = db().await?.query_opt(
        &format!("SELECT (expires_at > clock_timestamp()) AS live, resource_id IS NOT NULL AS ready,
            to_char(expires_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS expires,
            to_char(last_change_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') AS last_change
            FROM {TABLE} WHERE {KEY}
            ORDER BY (expires_at > clock_timestamp()) DESC, (resource_id IS NOT NULL) DESC, expires_at DESC LIMIT 1"),
        &[&book.org, &book.company, &book.id],
    ).await.map_err(ApiError::internal)?;
    let (state, expires, last_change) = row.as_ref().map_or(("off", None, None), |row| {
        let state = match (row.get::<_, bool>("live"), row.get::<_, bool>("ready")) {
            (false, _) => "expired",
            (true, false) => "starting",
            (true, true) => "active",
        };
        (
            state,
            Some(row.get::<_, &str>("expires")),
            row.get::<_, Option<&str>>("last_change"),
        )
    });
    Ok(private(json!({
        "available": configured_callback().is_some(),
        "state": state,
        "expiresAt": expires,
        "lastChangeAt": last_change,
    })))
}

async fn status(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<StatusResponse, ApiError> {
    let book = Book::read(&state, &session, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    access::require_document(&state, &session.session, q.company_id, target.document).await?;
    watch_state(&book).await
}

async fn stop_pending(channel: &str) -> Result<(), ApiError> {
    db().await?
        .execute(
            &format!("DELETE FROM {TABLE} WHERE channel_id=$1 AND resource_id IS NULL"),
            &[&channel],
        )
        .await
        .map_err(ApiError::internal)?;
    Ok(())
}

async fn book_revision(
    transaction: &impl GenericClient,
    organization: &str,
    company: &str,
    workbook: &str,
) -> Result<Option<i32>, ApiError> {
    transaction.query_opt(
        "SELECT revision FROM lumiere_platform.sales_workbook
         WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND id=$3 FOR UPDATE",
        &[&organization, &company, &workbook],
    ).await.map(|row| row.map(|row| row.get("revision"))).map_err(ApiError::internal)
}

async fn check_renewal(
    tx: &impl GenericClient,
    book: &Book,
    lease: Option<&str>,
) -> Result<(), ApiError> {
    if let Some(lease) = lease {
        tx.query_opt(&format!("SELECT 1 FROM lumiere_platform.sales_workbook_automation
            WHERE {KEY} AND enabled AND renew_watch AND lease_id=$4 AND lease_until>clock_timestamp() FOR SHARE"),
            &[&book.org,&book.company,&book.id,&lease]).await.map_err(ApiError::internal)?.ok_or_else(changed)?;
    }
    Ok(())
}

async fn begin_registration(
    book: &Book,
    target: &access::Target,
    channel: &str,
    digest: &[u8],
    lease: Option<&str>,
) -> Result<(), ApiError> {
    let mut client = db().await?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    if book.binding(&tx).await?.as_ref() != Some(target) {
        return Err(unlinked());
    }
    check_renewal(&tx, book, lease).await?;
    tx.execute(
        &format!("DELETE FROM {TABLE} WHERE {KEY} AND expires_at <= clock_timestamp()"),
        &[&book.org, &book.company, &book.id],
    )
    .await
    .map_err(ApiError::internal)?;
    let inserted = tx
        .execute(
            &format!(
                "INSERT INTO {TABLE} (organization_id, company_id, workbook_id,
                   channel_id, document_id, connection_id, external_id, token_sha256, expires_at)
                 VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5::text::numeric,
                    $6::text::numeric,$7,$8,clock_timestamp() + $9 * interval '1 second')
                 ON CONFLICT DO NOTHING"
            ),
            &[
                &book.org,
                &book.company,
                &book.id,
                &channel,
                &target.document.to_string(),
                &target.connection.to_string(),
                &target.file,
                &digest,
                &(PENDING_SECONDS as f64),
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    if inserted != 1 {
        return Err(ApiError::Conflict(
            "A Drive notification registration is already running.".into(),
        ));
    }
    tx.commit().await.map_err(ApiError::internal)
}

async fn activate(
    book: &Book,
    target: &access::Target,
    channel: &WatchChannel,
    expires_millis: i64,
    lease: Option<&str>,
) -> Result<Option<(String, String)>, ApiError> {
    let mut client = db().await?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    // Both the callback and registration lock the workbook before the channel.
    let revision = book_revision(&tx, &book.org, &book.company, &book.id)
        .await?
        .ok_or_else(changed)?;
    if book.binding(&tx).await?.as_ref() != Some(target) {
        return Err(unlinked());
    }
    let pending = tx.query_opt(
        &format!("SELECT pending_resource_id, pending_change FROM {TABLE} WHERE {KEY}
                  AND channel_id=$4 AND resource_id IS NULL AND expires_at > clock_timestamp() FOR UPDATE"),
        &[&book.org, &book.company, &book.id, &channel.id],
    ).await.map_err(ApiError::internal)?.ok_or_else(changed)?;
    check_renewal(&tx, book, lease).await?;
    let confirmed_pending =
        pending.get::<_, Option<&str>>("pending_resource_id") == Some(channel.resource_id.as_str());
    let report_pending = confirmed_pending && pending.get::<_, bool>("pending_change");
    let retired = tx.query_opt(
        &format!("DELETE FROM {TABLE} WHERE {KEY} AND resource_id IS NOT NULL
            RETURNING channel_id, resource_id, extract(epoch FROM last_change_at)::double precision AS last_change"),
        &[&book.org, &book.company, &book.id],
    ).await.map_err(ApiError::internal)?;
    let last_change = retired
        .as_ref()
        .and_then(|row| row.get::<_, Option<f64>>("last_change"));
    tx.execute(
        &format!(
            "UPDATE {TABLE} SET resource_id=$2, pending_resource_id=NULL, pending_change=false,
            expires_at=to_timestamp($3::double precision / 1000),
            last_message_number=CASE WHEN $4 THEN last_message_number ELSE NULL END,
            last_change_at=CASE WHEN $5 THEN clock_timestamp() ELSE to_timestamp($6) END
            WHERE channel_id=$1"
        ),
        &[
            &channel.id,
            &channel.resource_id,
            &(expires_millis as f64),
            &confirmed_pending,
            &report_pending,
            &last_change,
        ],
    )
    .await
    .map_err(ApiError::internal)?;
    if lease.is_none() {
        tx.execute(&format!("UPDATE lumiere_platform.sales_workbook_automation SET renew_watch=true WHERE {KEY} AND enabled"),
            &[&book.org,&book.company,&book.id]).await.map_err(ApiError::internal)?;
    }
    if report_pending {
        tx.execute(
            super::automation::WAKE,
            &[&book.org, &book.company, &book.id],
        )
        .await
        .map_err(ApiError::internal)?;
        tx.query_one("SELECT lumiere_platform.append_sales_workbook_event($1::text::numeric,$2::text::numeric,$3,$4,$5,NULL)",
            &[&book.org,&book.company,&book.id,&REPORTED,&revision]).await.map_err(ApiError::internal)?;
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(retired.map(|row| (row.get("channel_id"), row.get("resource_id"))))
}

async fn start(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<StatusResponse, ApiError> {
    let book = Book::read(&state, &session, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    register(&state, &session, q.company_id, &book, &target, None).await?;
    watch_state(&book).await
}

pub(super) async fn renew_if_due(
    state: &AppState,
    session: &OrgSession,
    company: u64,
    book: &Book,
    target: &access::Target,
    lease: &str,
) -> Result<(), ApiError> {
    if configured_callback().is_none() {
        return Ok(());
    }
    let sql = format!(
        "SELECT 1 FROM lumiere_platform.sales_workbook_automation WHERE {KEY}
         AND enabled AND renew_watch AND lease_id=$4 AND NOT EXISTS (
            SELECT 1 FROM {TABLE} WHERE {KEY} AND resource_id IS NOT NULL AND expires_at>now()+interval '20 minutes')"
    );
    let due = db()
        .await?
        .query_opt(&sql, &[&book.org, &book.company, &book.id, &lease])
        .await
        .map_err(ApiError::internal)?;
    if due.is_some() {
        register(state, session, company, book, target, Some(lease)).await?;
    }
    Ok(())
}

async fn register(
    state: &AppState,
    session: &OrgSession,
    company: u64,
    book: &Book,
    target: &access::Target,
    lease: Option<&str>,
) -> Result<(), ApiError> {
    let address = configured_callback().ok_or_else(|| {
        ApiError::Unavailable("Drive notifications are unavailable on this deployment.".into())
    })?;
    let (_, drive) = access::open(
        state,
        &session.session,
        company,
        target.document,
        Some(target),
        false,
    )
    .await?;
    let channel_id = random_hex::<16>();
    let token = random_hex::<32>();
    let digest = Sha256::digest(token.as_bytes());
    begin_registration(book, target, &channel_id, digest.as_slice(), lease).await?;
    let requested = Utc::now().timestamp_millis() + LEASE_MILLIS;
    let registered = match drive.watch(&channel_id, &token, &address, requested).await {
        Ok(channel) => channel,
        Err(error) => {
            stop_pending(&channel_id).await?;
            return Err(error);
        }
    };
    let activated = match verified_expiration(
        &registered,
        &channel_id,
        requested,
        Utc::now().timestamp_millis(),
    ) {
        Some(expires) => activate(book, target, &registered, expires, lease).await,
        None => Err(ApiError::Unavailable(
            "Drive returned an invalid notification registration.".into(),
        )),
    };
    match activated {
        Ok(Some((old, resource))) => {
            drive.stop_watch(&old, &resource).await;
        }
        Ok(None) => {}
        Err(error) => {
            if registered.id == channel_id && resource_id_valid(&registered.resource_id) {
                drive.stop_watch(&channel_id, &registered.resource_id).await;
            }
            stop_pending(&channel_id).await?;
            return Err(error);
        }
    }
    Ok(())
}

async fn stop(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Query(q): Query<Scope>,
    session: OrgSession,
) -> Result<StatusResponse, ApiError> {
    let book = Book::read(&state, &session, q.company_id, id).await?;
    let target = book.binding(&db().await?).await?.ok_or_else(unlinked)?;
    access::require_document(&state, &session.session, q.company_id, target.document).await?;
    let mut client = db().await?;
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    book.lock_revision(&tx).await?;
    tx.execute(
        &format!(
            "UPDATE lumiere_platform.sales_workbook_automation SET renew_watch=false WHERE {KEY}"
        ),
        &[&book.org, &book.company, &book.id],
    )
    .await
    .map_err(ApiError::internal)?;
    let removed = tx
        .query(
            &format!("DELETE FROM {TABLE} WHERE {KEY} RETURNING channel_id, resource_id"),
            &[&book.org, &book.company, &book.id],
        )
        .await
        .map_err(ApiError::internal)?;
    tx.commit().await.map_err(ApiError::internal)?;
    let mut provider_stopped = true;
    for row in &removed {
        if let Some(resource) = row.get::<_, Option<&str>>("resource_id") {
            provider_stopped = match access::open(
                &state,
                &session.session,
                q.company_id,
                target.document,
                Some(&target),
                false,
            )
            .await
            {
                Ok((_, drive)) => drive.stop_watch(row.get("channel_id"), resource).await,
                Err(_) => false,
            };
        }
    }
    Ok(private(
        json!({ "available": configured_callback().is_some(), "state": "off",
        "expiresAt": null, "lastChangeAt": null, "providerStopped":provider_stopped }),
    ))
}

async fn receive(headers: HeaderMap) -> Result<StatusCode, ApiError> {
    let Some(notice) = Notice::parse(&headers).filter(|_| configured_callback().is_some()) else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let mut client = db().await?;
    let owner = client
        .query_opt(
            &format!(
                "SELECT organization_id::text, company_id::text, workbook_id, token_sha256
            FROM {TABLE} WHERE channel_id=$1 AND expires_at > clock_timestamp()"
            ),
            &[&notice.channel],
        )
        .await
        .map_err(ApiError::internal)?;
    let Some(owner) =
        owner.filter(|row| digest_matches(row.get("token_sha256"), &notice.token_digest))
    else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let org: &str = owner.get("organization_id");
    let company: &str = owner.get("company_id");
    let workbook: &str = owner.get("workbook_id");
    let tx = client.transaction().await.map_err(ApiError::internal)?;
    let Some(revision) = book_revision(&tx, org, company, workbook).await? else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let row = tx.query_opt(
        &format!("SELECT w.token_sha256, w.resource_id, w.pending_resource_id, w.last_message_number::text,
                 (w.expires_at > clock_timestamp()) AS live
            FROM {TABLE} AS w JOIN lumiere_platform.sales_workbook_remote r
            ON (w.organization_id,w.company_id,w.workbook_id,w.document_id,w.connection_id,w.external_id) =
               (r.organization_id,r.company_id,r.workbook_id,r.document_id,r.connection_id,r.external_id)
            WHERE w.channel_id=$1 FOR UPDATE OF w"),
        &[&notice.channel],
    ).await.map_err(ApiError::internal)?;
    let Some(row) = row.filter(|row| digest_matches(row.get("token_sha256"), &notice.token_digest))
    else {
        return Ok(StatusCode::NO_CONTENT);
    };
    let last = row
        .get::<_, Option<&str>>("last_message_number")
        .map(str::parse::<u64>)
        .transpose()
        .map_err(ApiError::internal)?;
    let step = transition(
        &notice,
        row.get("resource_id"),
        row.get("pending_resource_id"),
        last,
        row.get("live"),
    );
    let number = notice.number.to_string();
    match step {
        Transition::Ignore => return Ok(StatusCode::NO_CONTENT),
        Transition::Hold => {
            tx.execute(&format!("UPDATE {TABLE} SET pending_resource_id=$2, last_message_number=$3::text::numeric,
                        pending_change=pending_change OR $4 WHERE channel_id=$1"),
                        &[&notice.channel, &notice.resource, &number, &matches!(notice.signal, Signal::Changed)])
                .await.map_err(ApiError::internal)?;
        }
        Transition::Advance | Transition::Report => {
            let report = step == Transition::Report;
            tx.execute(&format!("UPDATE {TABLE} SET last_message_number=$2::text::numeric,
                        last_change_at=CASE WHEN $3 THEN clock_timestamp() ELSE last_change_at END WHERE channel_id=$1"),
                        &[&notice.channel, &number, &report])
                .await.map_err(ApiError::internal)?;
            if report {
                tx.execute(super::automation::WAKE, &[&org, &company, &workbook])
                    .await
                    .map_err(ApiError::internal)?;
                tx.query_one("SELECT lumiere_platform.append_sales_workbook_event($1::text::numeric,$2::text::numeric,$3,$4,$5,NULL)",
                             &[&org, &company, &workbook, &REPORTED, &revision])
                    .await.map_err(ApiError::internal)?;
            }
        }
    }
    tx.commit().await.map_err(ApiError::internal)?;
    Ok(StatusCode::NO_CONTENT)
}

pub(super) fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/documents/workbook-remote/notifications", post(receive))
        .route("/documents/workbook-remote/:id/watch-status", get(status))
        .route("/documents/workbook-remote/:id/watch-start", post(start))
        .route("/documents/workbook-remote/:id/watch-stop", post(stop))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn headers() -> HeaderMap {
        let mut headers = HeaderMap::new();
        for (name, value) in [
            ("x-goog-channel-id", "03112233445566778899001122334455"),
            (
                "x-goog-channel-token",
                "0011223344556677889900112233445500112233445566778899001122334455",
            ),
            ("x-goog-resource-id", "drive-resource"),
            ("x-goog-message-number", "18446744073709551615"),
            ("x-goog-resource-state", "update"),
        ] {
            headers.insert(name, value.parse().unwrap());
        }
        headers
    }

    #[test]
    fn early_notifications_are_held_and_verified_before_reporting() {
        let headers = headers();
        let notice = Notice::parse(&headers).unwrap();
        assert_eq!(
            transition(&notice, None, None, None, true),
            Transition::Hold
        );
        assert_eq!(
            transition(&notice, None, Some("other"), None, true),
            Transition::Ignore
        );
        assert_eq!(
            transition(
                &notice,
                Some(notice.resource),
                None,
                Some(notice.number - 1),
                true
            ),
            Transition::Report
        );
        assert_eq!(
            transition(
                &notice,
                Some(notice.resource),
                None,
                Some(notice.number),
                true
            ),
            Transition::Ignore
        );
        assert_eq!(
            transition(&notice, Some(notice.resource), None, None, false),
            Transition::Ignore
        );
        assert!(digest_matches(&notice.token_digest, &notice.token_digest));
        assert!(!digest_matches(&[0; 32], &notice.token_digest));
    }

    #[test]
    fn replays_and_malformed_headers_cannot_report_activity() {
        let mut headers = headers();
        headers.insert("x-goog-message-number", "1".parse().unwrap());
        let notice = Notice::parse(&headers).unwrap();
        assert_eq!(
            transition(&notice, Some(notice.resource), None, Some(93), true),
            Transition::Ignore
        );
        headers.insert("x-goog-resource-state", "sync".parse().unwrap());
        let notice = Notice::parse(&headers).unwrap();
        assert_eq!(
            transition(&notice, Some(notice.resource), None, None, true),
            Transition::Advance
        );
        headers.append("x-goog-message-number", "2".parse().unwrap());
        assert!(Notice::parse(&headers).is_none());
    }

    #[test]
    fn callback_origin_and_provider_expiration_are_bounded() {
        assert_eq!(
            callback_url("https://workbook.example.com/"),
            Some(format!("https://workbook.example.com{CALLBACK_PATH}"))
        );
        for origin in [
            "http://workbook.example.com",
            "https://127.0.0.1",
            "https://workbook.example.com/elsewhere",
            "https://user@workbook.example.com",
        ] {
            assert!(callback_url(origin).is_none());
        }
        let mut response = WatchChannel {
            id: "channel".into(),
            resource_id: "resource".into(),
            expiration: "123".into(),
        };
        assert_eq!(
            verified_expiration(&response, "channel", 123, 100),
            Some(123)
        );
        assert_eq!(verified_expiration(&response, "other", 123, 100), None);
        assert_eq!(verified_expiration(&response, "channel", 122, 100), None);
        assert_eq!(verified_expiration(&response, "channel", 123, 123), None);
        response.resource_id = "".into();
        assert_eq!(verified_expiration(&response, "channel", 123, 100), None);
    }
}
