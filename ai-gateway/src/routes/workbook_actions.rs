//! Prepare a review using the connected workbook's saved source and mapping.
//! The two directions have separate native reviewer actions for ERP apply and Drive publication.
use axum::{
    extract::{Path, State},
    http::{header::CACHE_CONTROL, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures::StreamExt;
use lumiere_auth_context::ActorContext;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;

use super::workbook_activity::valid_id;
use crate::{
    error::{AppError, AppResult},
    state::AppState,
};

// The native preview contains up to 500 input rows and their before/after differences.
const MAX_REVIEW_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct WritebackPreview {
    value_header: String,
    field: OutputField,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
enum OutputField {
    OrderId,
    ImportStatus,
}

enum Review {
    Import,
    Writeback(WritebackPreview),
}

fn unavailable() -> AppError {
    AppError::Unavailable("Workbook review is unavailable".into())
}

fn checksum(value: &Value) -> bool {
    value
        .as_str()
        .is_some_and(|s| s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')))
}

fn check_response(review: &Review, actor: &ActorContext, id: &str, body: &Value) -> AppResult<()> {
    let verified = match review {
        Review::Import => {
            if body["organizationId"] != actor.organization_id.to_string()
                || body["companyId"] != actor.company_id.to_string()
            {
                return Err(AppError::Forbidden("Workbook review scope changed".into()));
            }
            body["workbookId"] == id
                && body["expectedRevision"]
                    .as_u64()
                    .is_some_and(|n| n <= i32::MAX as u64)
                && checksum(&body["sourceSha256"])
                && match body["status"].as_str() {
                    Some("unchanged") => body["proposal"].is_null(),
                    Some("prepared") => {
                        let proposal = &body["proposal"];
                        proposal["workbookId"] == id
                            && proposal["proposalId"].as_str().is_some_and(valid_id)
                            && proposal["expectedRevision"] == body["expectedRevision"]
                            && proposal["sourceSha256"] == body["sourceSha256"]
                            && proposal["rows"].is_array()
                    }
                    _ => false,
                }
        }
        Review::Writeback(_) => {
            body["reviewId"].as_str().is_some_and(valid_id)
                && checksum(&body["sourceSha256"])
                && checksum(&body["outputSha256"])
                && body["changes"].is_array()
        }
    };
    if verified {
        Ok(())
    } else {
        Err(unavailable())
    }
}

async fn run(
    state: &AppState,
    headers: &HeaderMap,
    id: &str,
    review: Review,
) -> AppResult<Response> {
    let actor = ActorContext::from_headers(headers)?;
    if !valid_id(id) {
        return Err(AppError::BadRequest("Invalid Sales workbook ID".into()));
    }
    let base = state
        .config
        .api_server_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(unavailable)?
        .trim_end_matches('/');
    let req = match &review {
        Review::Import => state.http.post(format!(
            "{base}/v1/import/sale-order-workbooks/{id}/prepare"
        )),
        Review::Writeback(input) => {
            if input.value_header.trim().is_empty() || input.value_header.len() > 255 {
                return Err(AppError::BadRequest(
                    "Invalid workbook output column".into(),
                ));
            }
            state
                .http
                .post(format!("{base}/v1/documents/workbook-remote/{id}/preview"))
                .json(input)
        }
    };
    let response = req
        .query(&[("companyId", actor.company_id)])
        .bearer_auth(&actor.token)
        .header("x-stdb-identity", &actor.identity)
        .timeout(Duration::from_secs(120))
        .send()
        .await
        .map_err(|_| unavailable())?;
    if !response.status().is_success() {
        let (status, message) = match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => (StatusCode::FORBIDDEN, "Workbook access denied"),
            StatusCode::NOT_FOUND => (StatusCode::NOT_FOUND, "Connected workbook or original file not found"),
            StatusCode::CONFLICT => (StatusCode::CONFLICT, "The workbook needs review. Open the guided import to check the source and revision."),
            StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => (response.status(), "The file could not be prepared with its saved workbook settings. Open the guided import to review it."),
            _ => return Err(unavailable()),
        };
        return Ok((
            status,
            [(CACHE_CONTROL, "private, no-store")],
            Json(json!({"error":message})),
        )
            .into_response());
    }
    if response
        .content_length()
        .is_some_and(|n| n > MAX_REVIEW_BYTES as u64)
    {
        return Err(unavailable());
    }
    let mut bytes = Vec::new();
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| unavailable())?;
        if bytes.len().saturating_add(chunk.len()) > MAX_REVIEW_BYTES {
            return Err(unavailable());
        }
        bytes.extend_from_slice(&chunk);
    }
    let body: Value = serde_json::from_slice(&bytes).map_err(|_| unavailable())?;
    check_response(&review, &actor, id, &body)?;
    Ok(([(CACHE_CONTROL, "private, no-store")], Json(body)).into_response())
}

pub(crate) async fn prepare(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> AppResult<Response> {
    run(&state, &headers, &id, Review::Import).await
}

pub(crate) async fn preview_writeback(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<WritebackPreview>,
) -> AppResult<Response> {
    run(&state, &headers, &id, Review::Writeback(input)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::harness_descriptor::test_support;
    use axum::{body::to_bytes, extract::Query, routing::post, Router};
    use std::collections::BTreeMap;

    fn proposal(id: &str) -> Value {
        let hash = "c".repeat(64);
        json!({"organizationId": "7", "companyId": "42", "workbookId": id, "expectedRevision": 1,
            "sourceSha256": hash, "status": "prepared", "proposal": {"workbookId": id, "proposalId": "b".repeat(32),
            "expectedRevision": 1, "sourceSha256": hash, "rows":[]}})
    }

    #[test]
    fn verify_scope_and_exact_proposal_before_returning_review() {
        let id = "a".repeat(32);
        let actor = ActorContext::new(&"a".repeat(64), "token", 7, 42).unwrap();
        let body = proposal(&id);
        assert!(check_response(&Review::Import, &actor, &id, &body).is_ok());
        for (path, value) in [
            ("/organizationId", json!("1")),
            ("/companyId", json!("7")),
            ("/proposal/workbookId", json!("b".repeat(32))),
            ("/proposal/proposalId", json!("bad")),
            ("/proposal/expectedRevision", json!(0)),
            ("/proposal/sourceSha256", json!("b".repeat(64))),
            ("/status", json!("unchanged")),
        ] {
            let mut mismatch = body.clone();
            *mismatch.pointer_mut(path).unwrap() = value;
            assert!(check_response(&Review::Import, &actor, &id, &mismatch).is_err());
        }
        let mut unchanged = body;
        unchanged["status"] = json!("unchanged");
        unchanged.as_object_mut().unwrap().remove("proposal");
        assert!(check_response(&Review::Import, &actor, &id, &unchanged).is_ok());
    }

    #[tokio::test]
    async fn dispatches_only_native_preparation_with_the_callers_credentials() {
        let id = "a".repeat(32);
        let actor = ActorContext::new(&"d".repeat(64), "user-token", 7, 42).unwrap();
        let handler = |Path(id): Path<String>,
                       headers: HeaderMap,
                       Query(query): Query<BTreeMap<String, String>>| async move {
            assert_eq!(headers["authorization"], "Bearer user-token");
            assert_eq!(headers["x-stdb-identity"], "d".repeat(64));
            assert_eq!(query, BTreeMap::from([("companyId".into(), "42".into())]));
            Json(proposal(&id))
        };
        let server = Router::new()
            .route("/v1/import/sale-order-workbooks/:id/prepare", post(handler))
            .route(
                "/v1/documents/workbook-remote/:id/preview",
                post(
                    |headers: HeaderMap,
                     Query(scope): Query<BTreeMap<String, String>>,
                     Json(body): Json<Value>| async move {
                        assert_eq!(headers["authorization"], "Bearer user-token");
                        assert_eq!(scope["companyId"], "42");
                        assert_eq!(body, json!({"valueHeader":"ERP result","field":"orderId"}));
                        (
                            StatusCode::CONFLICT,
                            Json(json!({"error":"private upstream detail"})),
                        )
                    },
                ),
            );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut config = test_support::config();
        config.api_server_url = Some(format!("http://{}", listener.local_addr().unwrap()));
        let server = tokio::spawn(async move { axum::serve(listener, server).await.unwrap() });
        let state = test_support::state(config).await;
        assert!(matches!(
            run(&state, &actor.headers().unwrap(), "../bad", Review::Import).await,
            Err(AppError::BadRequest(_))
        ));
        let response = run(&state, &actor.headers().unwrap(), &id, Review::Import)
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let actual: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 4096).await.unwrap()).unwrap();
        assert_eq!(actual, proposal(&id));
        let input = WritebackPreview {
            value_header: "ERP result".into(),
            field: OutputField::OrderId,
        };
        let response = run(
            &state,
            &actor.headers().unwrap(),
            &id,
            Review::Writeback(input),
        )
        .await
        .unwrap();
        assert_eq!(response.status(), StatusCode::CONFLICT);
        let body = to_bytes(response.into_body(), 4096).await.unwrap();
        assert!(!std::str::from_utf8(&body)
            .unwrap()
            .contains("private upstream"));
        server.abort();
    }

    #[test]
    fn writeback_tool_accepts_only_review_inputs() {
        let good = json!({"valueHeader":"ERP result","field":"orderId"});
        let preview: WritebackPreview = serde_json::from_value(good.clone()).unwrap();
        let actor = ActorContext::new(&"a".repeat(64), "token", 7, 42).unwrap();
        let review = Review::Writeback(preview);
        let result = json!({"reviewId":"a".repeat(32),"outputSha256":"a".repeat(64),"sourceSha256":"b".repeat(64),"changes":[]});
        assert!(check_response(&review, &actor, "", &result).is_ok());
        assert!(check_response(
            &review,
            &actor,
            "",
            &json!({"publishedSha256":"a".repeat(64)})
        )
        .is_err());
        for (key, value) in [
            ("confirm", json!(true)),
            ("reviewId", json!("a".repeat(32))),
            ("field", json!("arbitrary")),
        ] {
            let mut input = good.clone();
            input[key] = value;
            assert!(serde_json::from_value::<WritebackPreview>(input).is_err());
        }
    }
}
