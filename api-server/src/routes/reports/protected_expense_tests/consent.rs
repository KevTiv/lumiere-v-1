//! Exercise the authenticated HTTP consent routes:
//! - POST /reports/expense_posting_review_v1/symbolic/consent/list
//! - POST /reports/expense_posting_review_v1/symbolic/consent/endpoint
//! - POST /reports/expense_posting_review_v1/symbolic/consent/activation
//! - POST /reports/expense_posting_review_v1/symbolic/consent/grant
use super::*;

const CONSENT_BASE: &str = "/reports/expense_posting_review_v1/symbolic/consent";

#[derive(Default)]
struct ConsentLedger {
    deny_list: bool,
    deny_reducer: bool,
    endpoint_revision: u64,
    endpoint_enabled: bool,
    grant_revision: u64,
    grant_revoked: bool,
    calls: Vec<(String, Value)>,
}

async fn mock_consent_sql(
    State(ledger): State<Arc<Mutex<ConsentLedger>>>,
    headers: HeaderMap,
    sql: String,
) -> Response {
    let _ = ledger;
    let sql = sql.split_whitespace().collect::<Vec<_>>().join(" ");
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    let is_operator = token == "Bearer platform-operator";
    let identity = if is_operator { OTHER_ACTOR } else { ACTOR };
    let rows = if sql.contains(" FROM user_organization ") {
        vec![json!({
            "organizationId": 42,
            "companyId": 7,
            "roleId": if is_operator { 2 } else { 1 },
            "isActive": true,
            "isDefault": true
        })]
    } else if sql.contains(" FROM user_profile ") {
        vec![json!({
            "isActive": true,
            "isSuperuser": is_operator
        })]
    } else if sql.contains(" FROM role ") {
        // Deliberately omit hr_expense / account_move / report:export permissions
        // to prove consent routes do not over-restrict platform operators or admins.
        vec![
            json!({"id": 1, "organizationId": 42, "isActive": true, "permissions": ["organization:write", "ai_work_program:write"]}),
            json!({"id": 2, "organizationId": 42, "isActive": true, "permissions": ["organization:read"]}),
        ]
    } else if sql.contains(" FROM company ") {
        vec![json!({"id": 7, "organizationId": 42, "name": "Fixture", "currencyId": 3})]
    } else {
        vec![]
    };
    sql_rows(&rows, identity)
}

async fn mock_consent_call(
    State(ledger): State<Arc<Mutex<ConsentLedger>>>,
    Path(name): Path<String>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> Response {
    let auth = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .unwrap_or_default();
    assert!(
        auth == "Bearer report-actor" || auth == "Bearer platform-operator",
        "unexpected auth header: {auth}"
    );
    assert_eq!(args[0], 42);
    let mut ledger = ledger.lock().unwrap();
    ledger.calls.push((name.clone(), args.clone()));
    match name.as_str() {
        "list_ai_symbolic_consent" => {
            if ledger.deny_list || args[1] != 7 {
                return Json("null".to_string()).into_response();
            }
            let payload = json!({
                "companyId": 7,
                "endpoints": if ledger.endpoint_revision > 0 {
                    vec![json!({
                        "endpointId": "partner-mcp-v1",
                        "issuer": "https://id.partner.example",
                        "audience": "https://mcp.partner.example/v1",
                        "clientId": "partner-client-1",
                        "placementGeneration": 1,
                        "enabled": ledger.endpoint_enabled,
                        "revision": ledger.endpoint_revision,
                    })]
                } else {
                    vec![]
                },
                "grants": if ledger.grant_revision > 0 {
                    vec![json!({
                        "endpointId": "partner-mcp-v1",
                        "revision": ledger.grant_revision,
                        "revoked": ledger.grant_revoked,
                    })]
                } else {
                    vec![]
                }
            });
            Json(payload.to_string()).into_response()
        }
        "configure_ai_symbolic_endpoint" => {
            if ledger.deny_reducer {
                return (StatusCode::BAD_REQUEST, "symbolic proposal denied").into_response();
            }
            let params = &args[1];
            assert_eq!(params["company_id"], 7);
            assert_eq!(params["endpoint_id"], "partner-mcp-v1");
            assert_eq!(params["expected_revision"], ledger.endpoint_revision);
            assert_eq!(params["issuer"], "https://id.partner.example");
            assert_eq!(params["audience"], "https://mcp.partner.example/v1");
            assert_eq!(params["client_id"], "partner-client-1");
            assert_eq!(params["placement_generation"], 1);
            assert_eq!(params["zero_retention"], true);
            ledger.endpoint_revision += 1;
            ledger.endpoint_enabled = false;
            StatusCode::NO_CONTENT.into_response()
        }
        "set_ai_symbolic_endpoint_enabled" => {
            if ledger.deny_reducer {
                return (StatusCode::BAD_REQUEST, "symbolic proposal denied").into_response();
            }
            let params = &args[1];
            assert_eq!(params["company_id"], 7);
            assert_eq!(params["endpoint_id"], "partner-mcp-v1");
            assert_eq!(params["expected_revision"], ledger.endpoint_revision);
            ledger.endpoint_revision += 1;
            ledger.endpoint_enabled = params["enabled"].as_bool().unwrap();
            StatusCode::NO_CONTENT.into_response()
        }
        "set_ai_symbolic_grant" => {
            if ledger.deny_reducer {
                return (StatusCode::BAD_REQUEST, "symbolic proposal denied").into_response();
            }
            let params = &args[1];
            assert_eq!(params["company_id"], 7);
            assert_eq!(params["endpoint_id"], "partner-mcp-v1");
            assert_eq!(params["expected_revision"], ledger.grant_revision);
            ledger.grant_revision += 1;
            ledger.grant_revoked = params["revoke"].as_bool().unwrap();
            StatusCode::NO_CONTENT.into_response()
        }
        other => panic!("unexpected native call: {other}"),
    }
}

async fn consent_app(
    ledger: &Arc<Mutex<ConsentLedger>>,
    pilot_enabled: bool,
) -> (Router, tokio::task::JoinHandle<()>) {
    crate::install_rustls_crypto_provider();
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(mock_consent_sql))
        .route(
            "/v1/database/test-module/call/:name",
            post(mock_consent_call),
        )
        .with_state(ledger.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let mut config = crate::session::test_support::test_config(Some("report-authority"));
    config.dev_mock_org_id = Some(42);
    config.stdb_host = base;
    let router = if pilot_enabled {
        proposals::test_router()
    } else {
        proposals::router()
    };
    let app = router
        .with_state(Arc::new(AppState::new(config)))
        .layer(CookieManagerLayer::new());
    (app, server)
}

#[tokio::test]
async fn consent_routes_enforce_lifecycle_validation_scope_and_pilot_gate() {
    let ledger = Arc::new(Mutex::new(ConsentLedger::default()));
    let (app, server) = consent_app(&ledger, true).await;
    let now = Utc::now().timestamp();

    let post_as = |action: &'static str,
                   body: Value,
                   token: &'static str,
                   expected: Option<(&'static str, &'static str)>| {
        let path = format!("{CONSENT_BASE}/{action}");
        let router = app.clone();
        async move {
            request_with_scope(&router, Method::POST, &path, Some(body), token, expected).await
        }
    };

    // 1. Initial consent list works without hr_expense/account_move/report:export permissions.
    let (status, headers, body) = post_as(
        "list",
        json!({"companyId": 7}),
        "platform-operator",
        Some(("42", OTHER_ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert!(headers[header::CACHE_CONTROL]
        .to_str()
        .unwrap()
        .contains("no-store"));
    let listed: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(listed["companyId"], 7);
    assert_eq!(listed["endpoints"], json!([]));

    // 2. Endpoint configuration validates HTTPS URLs (no http/credentials/query/fragment) and unknown fields.
    let valid_endpoint = json!({
        "companyId": 7,
        "endpointId": "partner-mcp-v1",
        "expectedRevision": 0,
        "issuer": "https://id.partner.example",
        "audience": "https://mcp.partner.example/v1",
        "clientId": "partner-client-1",
        "placementGeneration": 1,
        "validUntilUnix": now + 86_400,
        "zeroRetention": true
    });
    for (field, bad) in [
        ("issuer", json!("http://id.partner.example")),
        ("issuer", json!("https://user:pass@id.partner.example")),
        ("issuer", json!("https://id.partner.example?x=1")),
        ("audience", json!("https://mcp.partner.example/v1#frag")),
        ("audience", json!("https://user@mcp.partner.example/v1")),
        ("endpointId", json!("bad/endpoint")),
        ("companyId", json!(0)),
        ("placementGeneration", json!(0)),
        ("validUntilUnix", json!(now - 10)),
        ("unknownField", json!("rejected")),
    ] {
        let mut mutated = valid_endpoint.clone();
        mutated[field] = bad;
        let (status, _, _) = post_as(
            "endpoint",
            mutated,
            "platform-operator",
            Some(("42", OTHER_ACTOR)),
        )
        .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "field={field}");
    }
    assert_eq!(ledger.lock().unwrap().calls.len(), 1);

    // Valid endpoint configuration succeeds with 204 No Content.
    let (status, headers, _) = post_as(
        "endpoint",
        valid_endpoint,
        "platform-operator",
        Some(("42", OTHER_ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(headers[header::CACHE_CONTROL]
        .to_str()
        .unwrap()
        .contains("no-store"));
    assert_eq!(ledger.lock().unwrap().endpoint_revision, 1);
    assert!(!ledger.lock().unwrap().endpoint_enabled);

    // 3. Tenant admin enables the endpoint via activation route -> 204 No Content.
    let (status, _, _) = post_as(
        "activation",
        json!({
            "companyId": 7,
            "endpointId": "partner-mcp-v1",
            "expectedRevision": 1,
            "enabled": true
        }),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(ledger.lock().unwrap().endpoint_revision, 2);
    assert!(ledger.lock().unwrap().endpoint_enabled);

    // 4. Individual member grants consent -> 204 No Content.
    // Invalid grant (expired or >30 days or endpointRevision == 0) is rejected before native call.
    for bad_grant in [
        json!({"companyId":7,"endpointId":"partner-mcp-v1","endpointRevision":0,"expectedRevision":0,"expiresAtUnix":now+3600,"revoke":false}),
        json!({"companyId":7,"endpointId":"partner-mcp-v1","endpointRevision":2,"expectedRevision":0,"expiresAtUnix":now-1,"revoke":false}),
        json!({"companyId":7,"endpointId":"partner-mcp-v1","endpointRevision":2,"expectedRevision":0,"expiresAtUnix":now+31*86_400,"revoke":false}),
    ] {
        let (status, _, _) = post_as("grant", bad_grant, "report-actor", Some(("42", ACTOR))).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    let (status, _, _) = post_as(
        "grant",
        json!({
            "companyId": 7,
            "endpointId": "partner-mcp-v1",
            "endpointRevision": 2,
            "expectedRevision": 0,
            "expiresAtUnix": now + 7 * 86_400,
            "revoke": false
        }),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(ledger.lock().unwrap().grant_revision, 1);
    assert!(!ledger.lock().unwrap().grant_revoked);

    // Consent list reflects the active endpoint & grant.
    let (status, _, body) = post_as(
        "list",
        json!({"companyId": 7}),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let listed: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(listed["endpoints"][0]["enabled"], true);
    assert_eq!(listed["grants"][0]["revoked"], false);

    // 5. Individual revocation succeeds even with zero endpointRevision / expiresAtUnix.
    let (status, _, _) = post_as(
        "grant",
        json!({
            "companyId": 7,
            "endpointId": "partner-mcp-v1",
            "endpointRevision": 0,
            "expectedRevision": 1,
            "expiresAtUnix": 0,
            "revoke": true
        }),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert_eq!(ledger.lock().unwrap().grant_revision, 2);
    assert!(ledger.lock().unwrap().grant_revoked);

    // 6. Stale session / missing or mismatched expected-account headers -> 409 Conflict.
    for expected in [None, Some(("43", ACTOR)), Some(("42", OTHER_ACTOR))] {
        for (action, payload) in [
            ("list", json!({"companyId": 7})),
            (
                "activation",
                json!({"companyId": 7, "endpointId": "partner-mcp-v1", "expectedRevision": 2, "enabled": false}),
            ),
            (
                "grant",
                json!({"companyId": 7, "endpointId": "partner-mcp-v1", "endpointRevision": 0, "expectedRevision": 2, "expiresAtUnix": 0, "revoke": true}),
            ),
        ] {
            let (status, headers, _) = post_as(action, payload, "report-actor", expected).await;
            assert_eq!(status, StatusCode::CONFLICT, "action={action}");
            assert!(headers[header::CACHE_CONTROL]
                .to_str()
                .unwrap()
                .contains("no-store"));
        }
    }

    // Missing interactive credential -> 401 Unauthorized.
    let unauth = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri(format!("{CONSENT_BASE}/list"))
                .header(header::CONTENT_TYPE, "application/json")
                .header("x-lumiere-organization-id", "42")
                .header("x-lumiere-expected-actor", ACTOR)
                .body(Body::from(json!({"companyId": 7}).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

    // 7. Cross-company rejection:
    // - grant is blocked by company-scope check BEFORE calling SpacetimeDB!
    let calls_before = ledger.lock().unwrap().calls.len();
    let (status, _, _) = post_as(
        "grant",
        json!({
            "companyId": 8,
            "endpointId": "partner-mcp-v1",
            "endpointRevision": 2,
            "expectedRevision": 2,
            "expiresAtUnix": now + 3600,
            "revoke": false
        }),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(ledger.lock().unwrap().calls.len(), calls_before);

    // - list for another company returns native null -> 403 Forbidden.
    let (status, _, _) = post_as(
        "list",
        json!({"companyId": 8}),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // - native reducer denial maps cleanly to 403 without leaking native error text.
    ledger.lock().unwrap().deny_reducer = true;
    let (status, _, body) = post_as(
        "activation",
        json!({"companyId": 7, "endpointId": "partner-mcp-v1", "expectedRevision": 2, "enabled": false}),
        "report-actor",
        Some(("42", ACTOR)),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!body.contains("symbolic proposal denied"));
    ledger.lock().unwrap().deny_reducer = false;

    server.abort();

    // 8. When pilot is disabled, all 4 consent routes return 404 Not Found.
    let (disabled_app, disabled_server) = consent_app(&ledger, false).await;
    for (action, payload) in [
        ("list", json!({"companyId": 7})),
        (
            "endpoint",
            json!({
                "companyId": 7, "endpointId": "partner-mcp-v1", "expectedRevision": 0,
                "issuer": "https://id.partner.example", "audience": "https://mcp.partner.example/v1",
                "clientId": "partner-client-1", "placementGeneration": 1,
                "validUntilUnix": now + 86_400, "zeroRetention": true
            }),
        ),
        (
            "activation",
            json!({"companyId": 7, "endpointId": "partner-mcp-v1", "expectedRevision": 1, "enabled": true}),
        ),
        (
            "grant",
            json!({"companyId": 7, "endpointId": "partner-mcp-v1", "endpointRevision": 1, "expectedRevision": 0, "expiresAtUnix": now + 3600, "revoke": false}),
        ),
    ] {
        let (status, _, _) = request_with_scope(
            &disabled_app,
            Method::POST,
            &format!("{CONSENT_BASE}/{action}"),
            Some(payload),
            "report-actor",
            Some(("42", ACTOR)),
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND, "action={action}");
    }
    disabled_server.abort();
}
