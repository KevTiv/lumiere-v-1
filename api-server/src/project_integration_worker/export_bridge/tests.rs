use std::{
    collections::VecDeque,
    sync::{Arc, Mutex},
};

use axum::{body::to_bytes, extract::Request, http::Method, Json, Router};
use serde_json::{json, Value};

use super::*;

const PAYROLL_ID: &str = "9b14c65586864d5644d6501e0916f007c8806bda7f87c07c7492668ec67e0ede";
const INVOICE_ID: &str = "6014769ea68e497a0746d1cab6fe6b5ff5bfc1792433b00a054545468dccbe4e";

fn settings(key: &str) -> Option<OsString> {
    let value = match key.rsplit('_').next()? {
        "ID" if key.ends_with("ORGANIZATION_ID") => "7",
        "ID" => "9",
        "URL" => "https://gateway.example.test",
        "TOKEN" => "synthetic-fixture-token",
        _ => return None,
    };
    Some(value.into())
}

fn bridge(kind: Operation) -> ExportBridge {
    ExportBridge::configured(kind, settings).unwrap().unwrap()
}

fn intent(bridge: &ExportBridge) -> Delivery {
    Delivery {
        id: 17,
        organization_id: 7,
        company_id: 9,
        project_id: u64::MAX,
        intent_type: bridge.intent_type().into(),
        status: "delivery_queued".into(),
        payload: json!({"provider":bridge.provider_key(), "document_id":"file_7-v1",
            "document_sha256":"a".repeat(64)})
        .to_string(),
    }
}

#[test]
fn disabled_by_default_and_rejects_partial_or_unsafe_bindings() {
    for kind in [Operation::Payroll, Operation::EInvoice] {
        assert!(ExportBridge::configured(kind, |_| None).unwrap().is_none());
        for (key, value) in [
            ("_TOKEN", None),
            ("_TOKEN", Some("private token")),
            ("_ORGANIZATION_ID", Some("0")),
            ("_COMPANY_ID", Some(" 7")),
            ("_URL", Some("http://gateway.example.test")),
            ("_URL", Some("https://secret@gateway.example.test")),
            ("_URL", Some("https://gateway.example.test/path")),
            ("_URL", Some("https://gateway.example.test/?token=secret")),
            ("_URL", Some("https://gateway.example.test/#secret")),
        ] {
            let error = ExportBridge::configured(kind, |name| {
                if name.ends_with(key) {
                    value.map(Into::into)
                } else {
                    settings(name)
                }
            })
            .err()
            .unwrap()
            .to_string();
            assert!(!error.contains("secret") && !error.contains("private token"));
        }
    }
}

#[test]
fn each_operation_has_a_distinct_id_and_strict_scoped_payload() {
    for (kind, expected) in [
        (Operation::Payroll, PAYROLL_ID),
        (Operation::EInvoice, INVOICE_ID),
    ] {
        let adapter = bridge(kind);
        let mut row = intent(&adapter);
        assert_eq!(adapter.delivery_id(&row), expected);
        let outbound = adapter.submission(&row, expected).unwrap();
        assert_eq!(outbound.project_id, u64::MAX.to_string());
        assert_eq!(adapter.organization_id(), 7);
        assert_eq!(adapter.company_id(), 9);
        row.organization_id += 1;
        assert!(adapter.submission(&row, expected).is_err());
        row.organization_id -= 1;
        row.company_id += 1;
        assert!(adapter.submission(&row, expected).is_err());
        row.company_id -= 1;
        assert!(adapter.submission(&row, "wrong-key").is_err());
        let payload: Value = serde_json::from_str(&row.payload).unwrap();
        for (field, invalid) in [
            ("provider", json!("other")),
            ("document_id", json!(".")),
            ("document_id", json!("..")),
            ("document_id", json!("https://example.test/")),
            ("document_id", json!("a".repeat(129))),
            ("document_sha256", json!("A".repeat(64))),
            ("document_sha256", json!("f".repeat(63))),
            ("provider_reference", json!("caller-supplied")),
            ("salary", json!(1)),
        ] {
            let mut changed = payload.clone();
            changed[field] = invalid;
            row.payload = changed.to_string();
            assert!(adapter.submission(&row, expected).is_err(), "{field}");
        }
    }
}

struct Call {
    method: Method,
    path: String,
    body: Value,
    token_present: bool,
    key: Option<String>,
}

enum Reply {
    Json(StatusCode, Value),
    Timeout,
}

fn absent(id: &str) -> Reply {
    Reply::Json(
        StatusCode::NOT_FOUND,
        json!({"status":"not_found", "delivery_id":id}),
    )
}

fn receipt(adapter: &ExportBridge) -> Value {
    let row = intent(adapter);
    let request = adapter
        .submission(&row, &adapter.delivery_id(&row))
        .unwrap();
    json!({"status":"verified", "submission":request, "provider_reference":"provider-7342"})
}

/// Loopback only. No configuration is loaded from the test process environment.
async fn fixture(adapter: &mut ExportBridge, replies: Vec<Reply>) -> Arc<Mutex<Vec<Call>>> {
    let replies = Arc::new(Mutex::new(VecDeque::from(replies)));
    let calls = Arc::new(Mutex::new(Vec::new()));
    let recorded = calls.clone();
    let app = Router::new().fallback(move |request: Request| {
        let replies = replies.clone();
        let recorded = recorded.clone();
        async move {
            let (parts, body) = request.into_parts();
            let bytes = to_bytes(body, MAX_REPLY).await.unwrap();
            recorded.lock().unwrap().push(Call {
                method: parts.method,
                path: parts.uri.to_string(),
                body: if bytes.is_empty() {
                    Value::Null
                } else {
                    serde_json::from_slice(&bytes).unwrap()
                },
                token_present: parts
                    .headers
                    .get("authorization")
                    .is_some_and(|v| v == "Bearer synthetic-fixture-token"),
                key: parts
                    .headers
                    .get("idempotency-key")
                    .map(|v| v.to_str().unwrap().to_owned()),
            });
            let next = replies.lock().unwrap().pop_front();
            match next {
                Some(Reply::Json(code, value)) => (code, Json(value)),
                Some(Reply::Timeout) => std::future::pending().await,
                None => (StatusCode::BAD_REQUEST, Json(Value::Null)),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    adapter.origin = Url::parse(&format!("http://{address}")).unwrap();
    adapter.submit_timeout = Duration::from_millis(250);
    calls
}

#[tokio::test]
async fn verifies_remote_acceptance_after_timeout_and_conflict_then_recovers_by_lookup() {
    for (kind, submission) in [
        (Operation::Payroll, Reply::Timeout),
        (
            Operation::EInvoice,
            Reply::Json(StatusCode::CONFLICT, Value::Null),
        ),
    ] {
        let mut adapter = bridge(kind);
        let mut row = intent(&adapter);
        let id = adapter.delivery_id(&row);
        let verified = receipt(&adapter);
        let replies = vec![
            absent(&id),
            submission,
            Reply::Json(StatusCode::OK, verified.clone()),
            Reply::Json(StatusCode::OK, verified.clone()),
        ];
        let calls = fixture(&mut adapter, replies).await;
        assert_eq!(
            adapter.deliver(&row, &id, false).await.unwrap(),
            "provider-7342"
        );
        row.status = "delivery_claimed".into();
        assert_eq!(
            adapter.deliver(&row, &id, true).await.unwrap(),
            "provider-7342"
        );
        let calls = calls.lock().unwrap();
        assert_eq!(
            calls
                .iter()
                .map(|call| call.method.clone())
                .collect::<Vec<_>>(),
            [Method::GET, Method::POST, Method::GET, Method::GET]
        );
        assert!(calls
            .iter()
            .all(|c| c.token_present && c.path == format!("/v1/project-deliveries/{id}")));
        assert_eq!(calls[1].key.as_ref(), Some(&id));
        assert_eq!(calls[1].body, verified["submission"]);
        assert!(calls
            .iter()
            .filter(|c| c.method == Method::GET)
            .all(|c| c.body.is_null()));
    }
}

#[tokio::test]
async fn a_successful_post_or_missing_claimed_record_never_authorizes_completion_or_resend() {
    let mut adapter = bridge(Operation::Payroll);
    let mut row = intent(&adapter);
    let replies = vec![
        absent(PAYROLL_ID),
        Reply::Json(StatusCode::OK, receipt(&adapter)),
        absent(PAYROLL_ID),
        absent(PAYROLL_ID),
    ];
    let calls = fixture(&mut adapter, replies).await;
    assert!(adapter.deliver(&row, PAYROLL_ID, false).await.is_err());
    row.status = "delivery_claimed".into();
    assert!(adapter.deliver(&row, PAYROLL_ID, true).await.is_err());
    assert!(adapter.deliver(&row, PAYROLL_ID, false).await.is_err());
    row.status = "unavailable".into();
    assert!(adapter.deliver(&row, PAYROLL_ID, false).await.is_err());
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 4);
    assert_eq!(
        calls
            .iter()
            .filter(|call| call.method == Method::POST)
            .count(),
        1
    );
}

#[tokio::test]
async fn accepts_only_an_exact_provider_receipt_and_never_submits_after_an_uncertain_read() {
    let mut adapter = bridge(Operation::EInvoice);
    let row = intent(&adapter);
    let good = receipt(&adapter);
    let mut replies = vec![
        absent("wrong-key"),
        Reply::Json(StatusCode::NOT_FOUND, json!({"error":"private data"})),
        Reply::Json(StatusCode::TEMPORARY_REDIRECT, good.clone()),
        Reply::Json(StatusCode::OK, json!({"status":"pending"})),
        Reply::Json(StatusCode::OK, json!({"unexpected":"x".repeat(MAX_REPLY)})),
    ];
    let mut extra = good.clone();
    extra["submission"]["unexpected"] = json!("foreign");
    replies.push(Reply::Json(StatusCode::OK, extra));
    for field in [
        "provider",
        "operation",
        "organization_id",
        "company_id",
        "project_id",
        "intent_id",
        "delivery_id",
        "document_id",
        "document_sha256",
    ] {
        let mut bad = good.clone();
        bad["submission"][field] = json!("foreign");
        replies.push(Reply::Json(StatusCode::OK, bad));
    }
    for reference in [
        "",
        "stub:invoice",
        "FAKE-123",
        " pending",
        "accepted",
        "queued",
        "simulated:bill",
        "abc\n123",
        "file_7-v1",
        INVOICE_ID,
        &"x".repeat(201),
    ] {
        let mut bad = good.clone();
        bad["provider_reference"] = json!(reference);
        replies.push(Reply::Json(StatusCode::OK, bad));
    }
    let count = replies.len();
    replies.push(Reply::Json(StatusCode::OK, good));
    let calls = fixture(&mut adapter, replies).await;
    for _ in 0..count {
        let error = adapter.deliver(&row, INVOICE_ID, false).await.unwrap_err();
        assert_eq!(error.to_string(), REVIEW);
    }
    assert!(adapter.deliver(&row, INVOICE_ID, false).await.is_ok());
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), count + 1);
    assert!(calls.iter().all(|call| call.method == Method::GET));
}
