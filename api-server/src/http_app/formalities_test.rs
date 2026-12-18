//! Run the actual HTTP routes against the disposable module and temporary
//! managed blob supplied on stdin by scripts/test-formalities-register.py.
use super::{router, AppState, Arc};
use axum::{
    body::{to_bytes, Body, Bytes},
    http::{Request, StatusCode},
    Router,
};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tower::ServiceExt;
use tower_http::cors::CorsLayer;

async fn request(
    app: &Router,
    fixture: &Value,
    who: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Bytes) {
    let identity = fixture[who]["identity"].as_str().unwrap();
    let token = fixture[who]["token"].as_str().unwrap();
    let req = Request::builder()
        .method(if body.is_some() { "POST" } else { "GET" })
        .uri(format!("/v1/{path}"))
        .header("authorization", format!("Bearer {token}"))
        .header("x-lumiere-organization-id", fixture["org"].to_string())
        .header(
            "x-lumiere-expected-actor",
            identity.trim_start_matches("0x"),
        )
        .header("content-type", "application/json")
        .body(body.map_or_else(Body::empty, |v| Body::from(v.to_string())))
        .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = to_bytes(res.into_body(), 1024 * 1024).await.unwrap();
    (status, bytes)
}

fn success((status, bytes): (StatusCode, Bytes)) -> Value {
    assert_eq!(status, StatusCode::OK, "{bytes:?}");
    serde_json::from_slice(&bytes).unwrap()
}

fn denied((status, bytes): (StatusCode, Bytes)) {
    assert!(
        matches!(status.as_u16(), 401 | 403 | 404 | 422),
        "{status} {bytes:?}"
    );
    assert!(!String::from_utf8_lossy(&bytes).contains("Private review"));
}

#[tokio::test]
#[ignore = "requires scripts/test-formalities-register.py --api-test"]
async fn live_formality_readers() {
    let f: Value = serde_json::from_reader(std::io::stdin()).unwrap();
    let org = f["org"].as_u64().unwrap();
    let company = f["company"].as_u64().unwrap();
    let id = f["id"].as_u64().unwrap();
    let version = f["version"].as_u64().unwrap();
    let mut config = crate::session::test_support::test_config(f["owner"]["token"].as_str());
    config.stdb_host = format!("http://127.0.0.1:{}", f["port"].as_u64().unwrap());
    config.stdb_module = f["database"].as_str().unwrap().to_string();
    config.document_blob_store = crate::config::DocumentBlobStoreConfig::Local {
        root: f["root"].as_str().unwrap().into(),
    };
    let app = router::app(Arc::new(AppState::new(config)), CorsLayer::new());
    let list = format!("query/formalities?organizationId={org}&companyId={company}");
    let detail = format!("authoritative/formalities/{id}?companyId={company}");
    let proof = format!("documents/formality-review?organizationId={org}&companyId={company}&occurrenceId={id}&revision=4&versionId={version}");
    let operation = "operations/erp.change_formality";
    if let Some(replay) = f.get("ruleReplay") {
        let rules = format!("{list}&workView=rules");
        let page = success(request(&app, &f, "owner", &rules, None).await);
        assert!(page["data"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["stage"] == "active"));
        let register = success(request(&app, &f, "owner", &list, None).await);
        let cases: Vec<_> = register["data"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|r| r["kind"] == "Scheduled")
            .collect();
        assert_eq!(cases.len(), 3);
        for case in cases {
            assert!(case["schedule"]["workflow"].is_number());
            assert_eq!(case["schedule"]["inbox"], 1);
            let record = success(
                request(
                    &app,
                    &f,
                    "reviewer",
                    &format!(
                        "authoritative/formalities/{}?companyId={company}",
                        case["id"].as_str().unwrap()
                    ),
                    None,
                )
                .await,
            );
            assert_eq!(case["dueMicros"], record["data"]["dueMicros"]);
            assert_eq!(record["data"]["schedule"]["inbox"], 0);
        }
        let outcome = success(
            request(
                &app,
                &f,
                "owner",
                "operations/erp.change_formality_rule",
                Some(replay.clone()),
            )
            .await,
        );
        assert_eq!(outcome["outcome"]["stage"], "active");
        return;
    }
    let preview = success(
        request(
            &app,
            &f,
            "owner",
            &format!("{list}&workView=tax-preview"),
            None,
        )
        .await,
    );
    let options = preview["data"].as_array().unwrap();
    if f["reversed"] == true {
        assert_eq!(options.len(), 1);
        assert_eq!(options[0]["id"], f["tax"].to_string());
        assert_eq!(options[0]["due"], f["due"].to_string());
        assert_eq!(options[0]["periodWarning"], "Missing fiscal period");
        return;
    }
    assert!(
        options.is_empty(),
        "linked deadlines cannot be imported again"
    );
    let mut first = None;
    for who in ["owner", "reviewer", "other"] {
        let foreign = format!("authoritative/formalities/{id}?companyId={}", f["sibling"]);
        denied(request(&app, &f, who, &foreign, None).await);
        let watched = request(&app, &f, who, &list, None).await;
        let found = request(
            &app,
            &f,
            who,
            &format!("{list}&search=private%20review"),
            None,
        )
        .await;
        let record = request(&app, &f, who, &detail, None).await;
        let file = request(&app, &f, who, &proof, None).await;
        let retry = if who == "owner" {
            json!({"companyId":company,"occurrenceId":0,"expectedRevision":0,
                "requestId":"import","actionJson":f["create"]})
        } else {
            json!({"companyId":company,"occurrenceId":id,"expectedRevision":3,
                "requestId":"accept","actionJson":r#"{"action":"Verify"}"#})
        };
        let outcome = request(&app, &f, who, operation, Some(retry.clone())).await;
        if who == "reviewer" && f["revoked"] == true {
            for response in [watched, found, record, file, outcome] {
                denied(response);
            }
            continue;
        }
        let page = success(watched);
        assert!(page["cursor"].is_string());
        assert_eq!(page["data"], success(found)["data"]);
        if who == "other" || f["locked"] == true {
            assert_eq!(page["data"], json!([]));
            assert_eq!(page["actionableCount"], 0);
            for response in [record, file, outcome] {
                denied(response);
            }
            continue;
        }
        let row = success(record)["data"].clone();
        assert_eq!(page["data"][0]["state"], "Verified");
        assert_eq!(row["history"].as_array().unwrap().len(), 4);
        assert_eq!(row, *first.get_or_insert(row.clone()));
        assert_eq!(file.0, StatusCode::OK);
        assert_eq!(hex::encode(Sha256::digest(&file.1)), f["digest"]);
        // The owner still sees the original decision, but replaying its
        // assignment must now fail because the reviewer is no longer a member.
        if f["revoked"] == true {
            assert_eq!(who, "owner");
            assert_eq!(outcome.0, StatusCode::UNPROCESSABLE_ENTITY);
            denied(outcome);
            continue;
        }
        assert_eq!(
            success(outcome)["outcome"]["revision"],
            if who == "owner" { 1 } else { 4 }
        );
        if who == "reviewer" {
            let mut stale = retry;
            stale["requestId"] = json!("stale-review");
            let conflict = request(&app, &f, who, operation, Some(stale)).await;
            assert_eq!(conflict.0, StatusCode::CONFLICT, "{:?}", conflict.1);
        }
    }
}
