use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use axum::{body::to_bytes, extract::Request, http::Method, Json, Router};

use super::*;

const TEST_ID: &str = "secondary123@group.calendar.google.com";

fn sandbox() -> Sandbox {
    Sandbox::new(TEST_ID.into(), "offline-test").expect("synthetic sandbox")
}

fn calendar() -> Value {
    json!({ "kind": "calendar#calendar", "id": TEST_ID, "summary": CALENDAR_NAME })
}

fn confirmed() -> Value {
    let mut event = sandbox().event();
    event["kind"] = json!("calendar#event");
    event["status"] = json!("confirmed");
    event["etag"] = json!("\"revision-1\"");
    // Google may render the same instant in the calendar's time zone.
    event["start"]["dateTime"] = json!("2030-01-15T11:00:00+01:00");
    event
}

#[test]
fn rejects_primary_identifiers_and_missing_credentials() {
    for id in [
        "primary",
        "user@example.test",
        "../other@group.calendar.google.com",
        "@group.calendar.google.com",
    ] {
        assert!(Sandbox::new(id.into(), "offline-test").is_err());
    }
    assert!(Sandbox::new(TEST_ID.into(), "").is_err());
    assert!(Sandbox::new(TEST_ID.into(), "not a token").is_err());
}

#[test]
fn only_exact_confirmed_events_yield_receipts() {
    let adapter = sandbox();
    let event = confirmed();
    assert!(adapter.verify(&event).is_ok());
    for (field, invalid) in [
        ("kind", json!("calendar#calendar")),
        ("id", json!("another-id")),
        ("status", json!("cancelled")),
        ("status", json!("tentative")),
        ("summary", json!("Changed event")),
        ("visibility", json!("public")),
        ("transparency", json!("opaque")),
        ("attendees", json!([{"email": "guest@example.test"}])),
        ("recurrence", json!(["RRULE:FREQ=DAILY"])),
        ("reminders", json!({"useDefault":true})),
        ("etag", Value::Null),
        ("start", json!({"date": "2030-01-15"})),
        ("end", json!({"dateTime": "2030-01-15T10:16:00Z"})),
        (
            "extendedProperties",
            json!({"private": {"lumiereProject": "different request"}}),
        ),
    ] {
        let mut changed = event.clone();
        changed[field] = invalid;
        assert_eq!(
            adapter.verify(&changed).err(),
            Some(Failure::ReviewRequired),
            "{field}"
        );
    }
    let different = Sandbox::new("other@group.calendar.google.com".into(), "offline-test").unwrap();
    assert_ne!(adapter.event_id, different.event_id);
}

enum Reply {
    Json(Value),
    Status(StatusCode),
    Timeout,
}

struct Fixture {
    adapter: Sandbox,
    calls: Arc<Mutex<Vec<(Method, String, Value)>>>,
}

impl Fixture {
    fn methods(&self) -> Vec<Method> {
        self.calls
            .lock()
            .unwrap()
            .iter()
            .map(|(method, _, _)| method.clone())
            .collect()
    }
}

// This transport is only used with generated inputs, never the opt-in environment.
async fn fixture(script: impl IntoIterator<Item = Reply>) -> Fixture {
    let replies = Arc::new(Mutex::new(VecDeque::from_iter(script)));
    let calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let app = Router::new().fallback(move |request: Request| {
        let replies = replies.clone();
        let recorded = recorded.clone();
        async move {
            let (parts, body) = request.into_parts();
            let bytes = to_bytes(body, 16 * 1024).await.unwrap();
            let payload = if bytes.is_empty() {
                Value::Null
            } else {
                serde_json::from_slice(&bytes).unwrap()
            };
            recorded
                .lock()
                .unwrap()
                .push((parts.method, parts.uri.to_string(), payload));
            let reply = replies.lock().unwrap().pop_front();
            match reply {
                Some(Reply::Json(value)) => (StatusCode::OK, Json(value)),
                Some(Reply::Status(code)) => (code, Json(json!({"error":"private response"}))),
                Some(Reply::Timeout) => std::future::pending().await,
                None => (StatusCode::BAD_REQUEST, Json(Value::Null)),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut adapter = sandbox();
    adapter.calendar_url = format!("http://{address}/calendar/v3/calendars/{TEST_ID}");
    adapter.insert_timeout = Duration::from_millis(250);
    Fixture { adapter, calls }
}

#[tokio::test]
async fn timeout_after_acceptance_and_conflict_trigger_lookup_without_replay() {
    for insert in [
        Reply::Timeout,
        Reply::Status(StatusCode::CONFLICT),
        Reply::Json(confirmed()),
    ] {
        let test = fixture([
            Reply::Json(calendar()),
            Reply::Status(StatusCode::NOT_FOUND),
            insert,
            Reply::Json(confirmed()),
            Reply::Json(calendar()),
            Reply::Json(confirmed()),
        ])
        .await;
        let receipt = test.adapter.run(Action::CreateOnce).await.unwrap();
        assert_eq!(receipt.event_id, test.adapter.event_id);
        assert_eq!(receipt.etag, "\"revision-1\"");
        assert!(test.adapter.run(Action::CreateOnce).await.is_ok());
        assert_eq!(
            test.methods(),
            [
                Method::GET,
                Method::GET,
                Method::POST,
                Method::GET,
                Method::GET,
                Method::GET
            ]
        );
        let calls = test.calls.lock().unwrap();
        let path = format!("/calendar/v3/calendars/{TEST_ID}/events");
        assert_eq!(calls[2].1, format!("{path}?sendUpdates=none"));
        assert_eq!(calls[2].2, test.adapter.event());
        assert!(calls[2].2.get("attendees").is_none());
        for i in [1, 3, 5] {
            assert!(calls[i]
                .1
                .starts_with(&format!("{path}/{}?", receipt.event_id)));
        }
    }
}

#[tokio::test]
async fn insert_response_alone_never_confirms_and_lookup_never_writes() {
    let test = fixture([
        Reply::Json(calendar()),
        Reply::Status(StatusCode::NOT_FOUND),
        Reply::Json(confirmed()),
        Reply::Status(StatusCode::NOT_FOUND),
        Reply::Json(calendar()),
        Reply::Status(StatusCode::NOT_FOUND),
    ])
    .await;
    for action in [Action::CreateOnce, Action::Lookup] {
        assert_eq!(
            test.adapter.run(action).await.err(),
            Some(Failure::ReviewRequired)
        );
    }
    assert_eq!(
        test.methods(),
        [
            Method::GET,
            Method::GET,
            Method::POST,
            Method::GET,
            Method::GET,
            Method::GET
        ]
    );
}

#[tokio::test]
async fn uncertain_timeout_can_be_reconciled_later_with_read_only_lookup() {
    let test = fixture([
        Reply::Json(calendar()),
        Reply::Status(StatusCode::NOT_FOUND),
        Reply::Timeout,
        Reply::Status(StatusCode::NOT_FOUND),
        Reply::Json(calendar()),
        Reply::Json(confirmed()),
    ])
    .await;
    assert_eq!(
        test.adapter.run(Action::CreateOnce).await.err(),
        Some(Failure::ReviewRequired)
    );
    let receipt = test.adapter.run(Action::Lookup).await.unwrap();
    assert_eq!(receipt.event_id, test.adapter.event_id);
    assert_eq!(
        test.methods()
            .iter()
            .filter(|method| **method == Method::POST)
            .count(),
        1
    );
}

#[tokio::test]
async fn wrong_calendar_or_uncertain_preflight_never_writes() {
    let mut wrong = calendar();
    wrong["summary"] = json!("Sales meetings");
    let test = fixture([Reply::Json(wrong)]).await;
    assert_eq!(
        test.adapter.run(Action::CreateOnce).await.err(),
        Some(Failure::WrongCalendar)
    );
    assert_eq!(test.methods(), [Method::GET]);

    for lookup in [
        Reply::Json(json!({"id":"stub:legacy"})),
        Reply::Status(StatusCode::FORBIDDEN),
        Reply::Status(StatusCode::SERVICE_UNAVAILABLE),
    ] {
        let test = fixture([Reply::Json(calendar()), lookup]).await;
        assert_eq!(
            test.adapter.run(Action::CreateOnce).await.err(),
            Some(Failure::ReviewRequired)
        );
        assert_eq!(test.methods(), [Method::GET, Method::GET]);
    }
}
