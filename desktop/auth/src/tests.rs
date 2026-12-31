use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use axum::{Form, Json, Router, routing::post};
use serde_json::json;

use super::*;

#[tokio::test]
async fn device_grant_polls_and_refreshes_using_public_credentials() {
    static POLLS: AtomicUsize = AtomicUsize::new(0);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut workos = WorkOs::new("client_test").unwrap();
    workos.origin = Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let service = Router::new()
        .route(
            "/user_management/authorize/device",
            post(|Form(body): Form<HashMap<String, String>>| async move {
                assert_eq!(body, HashMap::from([("client_id".into(), "client_test".into())]));
                Json(json!({
                    "device_code": "mock-device-code",
                    "user_code": "MOCK-CODE",
                    "verification_uri": "https://auth.example.test/device",
                    "verification_uri_complete": "https://auth.example.test/device?user_code=MOCK-CODE",
                    "expires_in": 20,
                    "interval": 1
                }))
            }),
        )
        .route(
            "/user_management/authenticate",
            post(|Form(body): Form<HashMap<String, String>>| async move {
                assert_eq!(body.len(), 3);
                assert_eq!(body["client_id"], "client_test");
                if body["grant_type"] == "refresh_token" {
                    assert_eq!(body["refresh_token"], "mock-refresh");
                    return (StatusCode::OK, Json(json!({
                        "user": { "id": "user_test" },
                        "access_token": "rotated-access",
                        "refresh_token": "rotated-refresh"
                    })));
                }
                assert_eq!(body["grant_type"], "urn:ietf:params:oauth:grant-type:device_code");
                assert_eq!(body["device_code"], "mock-device-code");
                if POLLS.fetch_add(1, Ordering::SeqCst) == 0 {
                    return (StatusCode::BAD_REQUEST, Json(json!({"error": "authorization_pending"})));
                }
                (StatusCode::OK, Json(json!({
                    "user": { "id": "user_test" },
                    "access_token": "mock-access",
                    "refresh_token": "mock-refresh"
                })))
            }),
        );
    let server = tokio::spawn(async { axum::serve(listener, service).await.unwrap() });

    let code = workos.start().await.unwrap();
    assert_eq!(code.user_code(), "MOCK-CODE");
    assert_eq!(
        code.verification_url(),
        "https://auth.example.test/device?user_code=MOCK-CODE"
    );

    let tokens = workos.complete(code).await.unwrap();
    assert_eq!(tokens.user_id(), "user_test");
    assert_eq!(tokens.access_token(), "mock-access");
    let rotated = workos.refresh(tokens.refresh_token()).await.unwrap();
    assert_eq!(rotated.refresh_token(), "rotated-refresh");

    server.abort();
}

#[tokio::test]
async fn expired_code_is_never_sent_to_the_provider() {
    let workos = WorkOs::new("client_test").unwrap();
    let authorization = DeviceAuthorization {
        device_code: Zeroizing::new("expired".into()),
        user_code: "CODE".into(),
        verification_url: Url::parse("https://auth.example.test/device").unwrap(),
        deadline: Instant::now(),
        interval: DEFAULT_INTERVAL,
        client_id: "client_test".into(),
    };
    assert!(matches!(
        workos.complete(authorization).await,
        Err(AuthError::Expired)
    ));
}

#[test]
fn verification_requires_https_and_prefilled_code_stays_on_the_same_origin() {
    let base = "https://auth.example.test/device";
    assert!(verification_url("http://auth.example.test/device", None).is_err());
    assert_eq!(
        verification_url(base, Some("https://other.example.test/device"))
            .unwrap()
            .as_str(),
        base
    );
}

#[test]
fn logout_targets_workos_and_carries_only_the_session_id() {
    let payload = URL_SAFE_NO_PAD.encode(br#"{"sid":"session_desktop"}"#);
    let token = Tokens {
        user: User {
            id: "user_test".into(),
        },
        access_token: Zeroizing::new(format!("header.{payload}.signature")),
        refresh_token: Zeroizing::new("mock-refresh".into()),
    };
    assert_eq!(
        token.logout_url().unwrap().as_str(),
        "https://api.workos.com/user_management/sessions/logout?session_id=session_desktop"
    );
}
