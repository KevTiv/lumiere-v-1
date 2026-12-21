//! Loopback peer for the API's protected expense pilot test. Only the two
//! native storage fixtures and the API's document service are synthetic.
use std::{fs, num::NonZeroU16, path::PathBuf};

use axum::body::{to_bytes, Body};

use super::*;

pub(super) const SCOPE: (u64, u64, u64) = (42, 7, 88);

pub(super) struct Run {
    pub(super) run_key: String,
    request: Uuid,
    nonce: Uuid,
}

impl Run {
    fn new(request: &Request) -> Self {
        let (org, company, _) = SCOPE;
        let intent = Sha256::digest(format!(
            "symbolic:intent:v1:{org}:{company}:{}:{}",
            "ab".repeat(32),
            request.request_id
        ));
        Self {
            run_key: format!(
                "symbolic-{:x}",
                Sha256::digest(format!("symbolic:run:v1:{intent:x}"))
            ),
            request: request.request_id,
            nonce: request.nonce,
        }
    }

    pub(super) fn assert_private(&self, args: &Value) {
        let text = args.to_string();
        for marker in [
            "report-actor",
            &self.request.to_string(),
            &self.nonce.to_string(),
            &"ab".repeat(32),
            "2026-07",
            "1234.125",
            "Expense 991",
            "%PDF-",
            "sourceRows",
        ] {
            assert!(!text.contains(marker));
        }
    }
}

// The API chooses a fresh UUID during reservation. Model the public native
// run key in this process without sharing the API's private reservation.
async fn capture(
    State(shared): State<Shared>,
    request: axum::http::Request<Body>,
    next: middleware::Next,
) -> Response {
    let (parts, body) = request.into_parts();
    let actor = ActorContext::from_headers(&parts.headers).unwrap();
    assert_eq!(actor.identity, "ab".repeat(32));
    assert_eq!(actor.token, "report-actor");
    let body = to_bytes(body, 2048).await.unwrap();
    let input: Request = serde_json::from_slice(&body).unwrap();
    assert_eq!(input.organization_id, SCOPE.0);
    assert_eq!(input.company_id, SCOPE.1);
    let expected = {
        let mut fixture = shared.lock().unwrap();
        if let Some(run) = &fixture.paired {
            assert!(input.action == Action::Resume);
            assert_eq!(run.request, input.request_id);
            assert_eq!(run.nonce, input.nonce);
            assert!(!fixture.lose_ack);
            assert_eq!(fixture.execution.as_ref().unwrap()["status"], "claimed");
            fixture.calls.push("resume".into());
            StatusCode::OK
        } else {
            assert!(input.action == Action::Confirm);
            fixture.paired = Some(Run::new(&input));
            fixture.calls.push("confirm".into());
            StatusCode::SERVICE_UNAVAILABLE
        }
    };
    let response = next
        .run(axum::http::Request::from_parts(parts, Body::from(body)))
        .await;
    assert_eq!(response.status(), expected);
    assert_eq!(
        response.headers()[header::CACHE_CONTROL],
        "private, no-store"
    );
    response
}

#[tokio::test]
#[ignore = "requires the paired API pilot process and an isolated port directory"]
async fn paired_symbolic_gateway() {
    let directory = PathBuf::from(std::env::var_os("LUMIERE_TEST_PILOT_DIR").unwrap());
    let port: NonZeroU16 = fs::read_to_string(directory.join("api.port"))
        .unwrap()
        .trim()
        .parse()
        .unwrap();
    assert!(!directory.join("done").exists());
    let secret = std::env::var("LUMIERE_AI_GATEWAY_INTERNAL_SECRET").unwrap();
    assert_eq!(secret, "test-gateway-secret");
    let fixture = Arc::new(Mutex::new(Fixture {
        lose_ack: true,
        ..Default::default()
    }));
    let stdb = serve(ledger().with_state(fixture.clone())).await;
    let state = gateway_state(format!("http://127.0.0.1:{port}"), stdb, &secret).await;
    let app = Router::new()
        .route(
            "/v1/internal/harness/symbolic-expense",
            symbolic_expense_route(),
        )
        .route_layer(middleware::from_fn_with_state(fixture.clone(), capture))
        .route_layer(middleware::from_fn(crate::trace_ai_request))
        .route_layer(middleware::from_fn_with_state(
            state.clone(),
            crate::require_gateway_secret,
        ))
        .with_state(state);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let pending = directory.join("gateway.port.tmp");
    fs::write(&pending, listener.local_addr().unwrap().port().to_string()).unwrap();
    fs::rename(pending, directory.join("gateway.port")).unwrap();
    let server = axum::serve(listener, app).with_graceful_shutdown(async move {
        while !directory.join("done").exists() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    });
    tokio::time::timeout(Duration::from_secs(60), async move { server.await })
        .await
        .expect("paired API pilot timed out")
        .unwrap();
    let fixture = fixture.lock().unwrap();
    assert_eq!(fixture.calls, ["confirm", "resume"]);
    assert!(fixture.checkpoint.is_some());
    assert_eq!(fixture.execution.as_ref().unwrap()["status"], "succeeded");
}
