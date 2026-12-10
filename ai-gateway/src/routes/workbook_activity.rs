//! Deterministic consumption of the current actor's Sales workbook activity.
use std::time::Duration;

use axum::{
    extract::{Query, State},
    http::{header::CACHE_CONTROL, HeaderMap, HeaderName, StatusCode},
    Json,
};
use futures::StreamExt;
use lumiere_auth_context::ActorContext;
use serde::{Deserialize, Serialize};

use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

const PAGE_SIZE: usize = 50;
const MAX_RESPONSE_BYTES: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(6);

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct ActivityQuery {
    after: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivityPage {
    organization_id: String,
    company_id: String,
    events: Vec<SourceEvent>,
    has_more: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SourceEvent {
    review_available: Option<bool>,
    position: String,
    workbook_id: String,
    #[serde(rename = "name")]
    _name: String,
    kind: EventKind,
    revision: Option<i32>,
    proposal_id: Option<String>,
    occurred_at: String,
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum EventKind {
    Connected,
    ReviewPrepared,
    RevisionApplied,
    RemoteLinked,
    RemotePulled,
    RemotePublished,
    RemoteChangeReported,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
enum Action {
    ReviewProposal,
    InspectReceipt,
    CheckOriginal,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ConsumptionEvent {
    position: String,
    workbook_id: String,
    kind: EventKind,
    revision: Option<i32>,
    proposal_id: Option<String>,
    occurred_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    action: Option<Action>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConsumptionPage {
    organization_id: String,
    company_id: String,
    next_cursor: String,
    has_more: bool,
    events: Vec<ConsumptionEvent>,
}

fn unavailable() -> AppError {
    AppError::Unavailable("Sales workbook activity is unavailable".into())
}

pub(super) fn valid_id(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn consume(actor: &ActorContext, after: i64, page: ActivityPage) -> AppResult<ConsumptionPage> {
    if page.organization_id != actor.organization_id.to_string()
        || page.company_id != actor.company_id.to_string()
    {
        return Err(AppError::Forbidden(
            "Workbook activity scope changed".into(),
        ));
    }
    if page.events.len() > PAGE_SIZE || (page.has_more && page.events.len() != PAGE_SIZE) {
        return Err(unavailable());
    }

    let mut cursor = after;
    let mut events = Vec::with_capacity(page.events.len());
    for event in page.events {
        let next = cursor.checked_add(1).ok_or_else(unavailable)?;
        if event.position != next.to_string()
            || !valid_id(&event.workbook_id)
            || event.proposal_id.as_deref().is_some_and(|id| !valid_id(id))
            || event.revision.is_some_and(|revision| revision < 0)
            || chrono::DateTime::parse_from_rfc3339(&event.occurred_at)
                .ok()
                .is_none_or(|date| date.offset().local_minus_utc() != 0)
        {
            return Err(unavailable());
        }
        let action = match event.kind {
            EventKind::ReviewPrepared
                if event.proposal_id.is_some() && event.revision.is_some() =>
            {
                (event.review_available != Some(false)).then_some(Action::ReviewProposal)
            }
            EventKind::RevisionApplied
                if event.proposal_id.is_some() && event.revision.is_some_and(|r| r > 0) =>
            {
                Some(Action::InspectReceipt)
            }
            EventKind::ReviewPrepared | EventKind::RevisionApplied => return Err(unavailable()),
            EventKind::RemoteChangeReported => Some(Action::CheckOriginal),
            _ => None,
        };
        events.push(ConsumptionEvent {
            position: event.position,
            workbook_id: event.workbook_id,
            kind: event.kind,
            revision: event.revision,
            proposal_id: event.proposal_id,
            occurred_at: event.occurred_at,
            action,
        });
        cursor = next;
    }
    Ok(ConsumptionPage {
        organization_id: page.organization_id,
        company_id: page.company_id,
        next_cursor: cursor.to_string(),
        has_more: page.has_more,
        events,
    })
}

async fn load_activity(
    http: &reqwest::Client,
    base: &str,
    actor: &ActorContext,
    after: i64,
) -> AppResult<ConsumptionPage> {
    let response = http
        .get(format!(
            "{}/v1/sales-workbook-activity",
            base.trim_end_matches('/')
        ))
        .query(&[
            ("companyId", actor.company_id.to_string()),
            ("after", after.to_string()),
        ])
        .bearer_auth(&actor.token)
        .header("x-stdb-identity", &actor.identity)
        .timeout(TIMEOUT)
        .send()
        .await
        .map_err(|_| unavailable())?;
    if matches!(
        response.status(),
        StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN
    ) {
        return Err(AppError::Forbidden(
            "Workbook activity access denied".into(),
        ));
    }
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|len| len > MAX_RESPONSE_BYTES as u64)
    {
        return Err(unavailable());
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| unavailable())?;
        if bytes.len().saturating_add(chunk.len()) > MAX_RESPONSE_BYTES {
            return Err(unavailable());
        }
        bytes.extend_from_slice(&chunk);
    }
    consume(
        actor,
        after,
        serde_json::from_slice(&bytes).map_err(|_| unavailable())?,
    )
}

/// The gateway secret authenticates the calling service. The source API
/// checks the actor's current authorization before returning a scoped page.
pub(crate) async fn get_activity(
    State(state): State<AppState>,
    Query(query): Query<ActivityQuery>,
    headers: HeaderMap,
) -> AppResult<([(HeaderName, &'static str); 1], Json<ConsumptionPage>)> {
    let actor = ActorContext::from_headers(&headers)?;
    let after = query.after.unwrap_or_default();
    if after < 0 {
        return Err(AppError::BadRequest(
            "Invalid workbook activity cursor".into(),
        ));
    }
    let base = state
        .config
        .api_server_url
        .as_deref()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .ok_or_else(unavailable)?;
    let page = load_activity(&state.http, base, &actor, after).await?;
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(page)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn actor() -> ActorContext {
        ActorContext::new(&"a".repeat(64), "test-user-token", 7, 42).unwrap()
    }

    fn page() -> Value {
        let workbook = "a".repeat(32);
        let proposal = "b".repeat(32);
        json!({"organizationId":"7","companyId":"42","hasMore":false,"events":[
            {"position":"5","workbookId":workbook,"kind":"review_prepared","name":"Raw source name",
                "revision":0,"proposalId":proposal,"occurredAt":"2026-12-09T15:00:00Z"},
            {"position":"6","workbookId":workbook,"kind":"revision_applied","name":"Raw source name",
                "revision":1,"proposalId":proposal,"occurredAt":"2026-12-09T15:00:01.100000Z"},
            {"position":"7","workbookId":workbook,"kind":"remote_published","name":"Raw source name",
                "revision":1,"proposalId":null,"occurredAt":"2026-12-09T15:00:03Z"}
        ]})
    }

    #[test]
    fn change_notifications_prompt_a_check_and_closed_reviews_have_no_pending_action() {
        let mut value = page();
        value["events"][0]["reviewAvailable"] = json!(false);
        value["events"][2]["kind"] = json!("remote_change_reported");
        let page = consume(&actor(), 4, serde_json::from_value(value).unwrap()).unwrap();
        let reply = serde_json::to_value(page).unwrap();
        assert!(reply["events"][0].get("action").is_none());
        assert_eq!(reply["events"][2]["action"], "checkOriginal");
        assert_eq!(reply["nextCursor"], "7");
    }

    #[test]
    fn replay_is_deterministic_and_emits_only_read_actions() {
        let take = || {
            serde_json::to_value(
                consume(&actor(), 4, serde_json::from_value(page()).unwrap()).unwrap(),
            )
            .unwrap()
        };
        let first = take();
        assert_eq!(first, take());
        assert_eq!(first["events"][0]["action"], "reviewProposal");
        assert_eq!(first["events"][0]["revision"], 0);
        assert_eq!(first["events"][1]["action"], "inspectReceipt");
        assert_eq!(first["events"][1]["proposalId"], "b".repeat(32));
        assert!(first["events"][2].get("action").is_none());
        assert_eq!(first["nextCursor"], "7");
        assert!(!first.to_string().contains("Raw source name"));
    }

    #[test]
    fn rejects_scope_gaps_duplicate_positions_and_missing_anchors() {
        let parse = |value| consume(&actor(), 4, serde_json::from_value(value).unwrap());
        let mut wrong = page();
        wrong["companyId"] = json!("99");
        assert!(matches!(parse(wrong), Err(AppError::Forbidden(_))));
        let mut wrong = page();
        wrong["events"][1]["position"] = json!("5");
        assert!(parse(wrong).is_err());
        let mut wrong = page();
        wrong["events"][0]["position"] = json!("7");
        assert!(parse(wrong).is_err());
        let mut wrong = page();
        wrong["events"][0]["proposalId"] = Value::Null;
        assert!(parse(wrong).is_err());
        let mut wrong = page();
        wrong["events"][1]["workbookId"] = json!("bogus");
        assert!(parse(wrong).is_err());
    }

    #[tokio::test]
    async fn uses_the_original_actor_credential_and_ascending_cursor() {
        use axum::{routing::get, Router};
        use std::collections::BTreeMap;

        let server = Router::new().route(
            "/v1/sales-workbook-activity",
            get(
                |headers: HeaderMap, Query(query): Query<BTreeMap<String, String>>| async move {
                    assert_eq!(headers["authorization"], "Bearer test-user-token");
                    assert_eq!(headers["x-stdb-identity"], "a".repeat(64));
                    assert_eq!(query.get("companyId").map(String::as_str), Some("42"));
                    assert_eq!(query.get("after").map(String::as_str), Some("4"));
                    Json(page())
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let handle = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let result = load_activity(
            &reqwest::Client::builder().no_proxy().build().unwrap(),
            &origin,
            &actor(),
            4,
        )
        .await
        .unwrap();
        assert_eq!(result.next_cursor, "7");
        handle.abort();
    }
}
