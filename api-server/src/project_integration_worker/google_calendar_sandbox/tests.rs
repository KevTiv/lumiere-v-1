use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use axum::{body::to_bytes, extract::Request, http::Method, Json, Router};

use super::*;

const CALENDAR_NAME: &str = "Lumiere project integration sandbox";
const TEST_ID: &str = "secondary123@group.calendar.google.com";

fn sandbox() -> CalendarRequest {
    sandbox_request(TEST_ID.into(), "offline-test").expect("synthetic sandbox")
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
        assert!(sandbox_request(id.into(), "offline-test").is_err());
    }
    assert!(sandbox_request(TEST_ID.into(), "").is_err());
    assert!(sandbox_request(TEST_ID.into(), "not a token").is_err());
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
        ("recurringEventId", json!("parent")),
        ("reminders", json!({"useDefault":true})),
        (
            "reminders",
            json!({"useDefault":false,"overrides":[{"method":"email","minutes":5}]}),
        ),
        ("etag", Value::Null),
        ("etag", json!("stub:legacy")),
        ("etag", json!("synthetic-id")),
        ("etag", json!(adapter.event_id)),
        ("etag", json!("\"mock:123\"")),
        ("etag", json!("x".repeat(201))),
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
    let different =
        sandbox_request("other@group.calendar.google.com".into(), "offline-test").unwrap();
    assert_ne!(adapter.event_id, different.event_id);
}

enum Reply {
    Json(Value),
    Status(StatusCode),
    Timeout,
}

struct Fixture {
    adapter: CalendarRequest,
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

fn scoped() -> (GoogleCalendar, Delivery) {
    let adapter = GoogleCalendar {
        binding: Binding {
            organization_id: 17,
            company_id: 9,
            calendar_id: TEST_ID.into(),
            calendar_name: "Studio schedule".into(),
        },
        token: Token::Inline("offline-test".into()),
    };
    let intent = Delivery { id:29, organization_id:17, company_id:9, project_id:41, intent_type:"calendar_sync".into(), status:"delivery_queued".into(),
        payload:json!({"summary":"Project milestone", "start":"2030-01-15T10:00:00Z", "end":"2030-01-15T10:15:00Z"}).to_string(),
    };
    (adapter, intent)
}

#[test]
fn rejects_duplicate_calendar_ids_or_scope_and_credential_injection() {
    let valid = json!({"organization_id":17,"company_id":9,"calendar_id":TEST_ID,"calendar_name":"Studio schedule"});
    assert!(bindings("[]").unwrap().is_empty());
    assert_eq!(bindings(&json!([valid]).to_string()).unwrap().len(), 1);
    let mut other = valid.clone();
    other["organization_id"] = json!(18);
    assert!(bindings(&json!([valid, other]).to_string()).is_err());
    let mut other = valid.clone();
    other["calendar_id"] = json!("other@group.calendar.google.com");
    assert!(bindings(&json!([valid, other]).to_string()).is_err());
    other["access_token"] = json!("client-supplied");
    assert!(bindings(&json!([other]).to_string()).is_err());
}

#[tokio::test]
async fn production_request_requires_scoped_strict_event_and_exact_key() {
    let (adapter, mut intent) = scoped();
    let key = adapter.delivery_id(&intent);
    assert_eq!(
        key,
        "634ed5977e03bb19e2ad7b8df9a58df74b7172c9a08d48399d7b4f1d3b2d5416"
    );
    assert!(adapter.request(&intent, "other").await.is_err());
    intent.company_id = 10;
    assert!(adapter.request(&intent, &key).await.is_err());
    intent.company_id = 9;
    let valid: Value = serde_json::from_str(&intent.payload).unwrap();
    for (field, invalid) in [
        ("start", json!("2030-01-15T10:00:00+00:00")),
        ("end", json!("2030-01-15T09:00:00Z")),
        ("summary", json!("\n")),
        ("summary", json!("x".repeat(257))),
        ("attendees", json!([])),
        ("calendar_id", json!("primary")),
        ("token", json!("client-supplied")),
    ] {
        let mut changed = valid.clone();
        changed[field] = invalid;
        intent.payload = changed.to_string();
        assert!(adapter.request(&intent, &key).await.is_err(), "{field}");
    }
}

#[tokio::test]
async fn calendar_scope_marker_precedes_lookup_and_verified_event_readback() {
    let (adapter, intent) = scoped();
    let key = adapter.delivery_id(&intent);
    let mut request = adapter.request(&intent, &key).await.unwrap();
    let mut metadata = json!({"id": TEST_ID, "kind":"calendar#calendar", "summary":"Studio schedule",
        "description":"lumiere:project:calendar:v1:17:8"});
    let wrong = fixture([Reply::Json(metadata.clone())]).await;
    request.calendar_url = wrong.adapter.calendar_url;
    assert_eq!(
        request.run(Action::CreateOnce).await.err(),
        Some(Failure::WrongCalendar)
    );
    assert_eq!(wrong.calls.lock().unwrap().len(), 1);

    metadata["description"] = json!("lumiere:project:calendar:v1:17:9");
    let mut event = request.event();
    event["kind"] = json!("calendar#event");
    event["status"] = json!("confirmed");
    event["etag"] = json!("\"revision-2\"");
    let matched = fixture([
        Reply::Json(metadata),
        Reply::Status(StatusCode::NOT_FOUND),
        Reply::Status(StatusCode::CONFLICT),
        Reply::Json(event),
    ])
    .await;
    request.calendar_url = matched.adapter.calendar_url;
    let receipt = request.run(Action::CreateOnce).await.unwrap();
    assert_eq!(receipt.event_id, key);
    assert_eq!(receipt.etag, "\"revision-2\"");
    let calls = matched.calls.lock().unwrap();
    assert_eq!(calls[2].2["summary"], "Project milestone");
    assert_eq!(calls[2].2["id"], key);
    assert!(calls[2].2.get("attendees").is_none());
}
