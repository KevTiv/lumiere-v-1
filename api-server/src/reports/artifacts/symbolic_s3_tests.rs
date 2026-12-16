//! Exercise the real signed S3 transport against a loopback object store.
use super::*;
use axum::{
    body::Bytes,
    extract::{Path as ObjectPath, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};

#[derive(Default)]
struct Bucket {
    objects: HashMap<String, Bytes>,
    deny_pdf_delete: bool,
}

async fn object(
    State(bucket): State<Arc<Mutex<Bucket>>>,
    ObjectPath(key): ObjectPath<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    assert!(headers[header::AUTHORIZATION]
        .to_str()
        .unwrap()
        .starts_with("AWS4-HMAC-SHA256 Credential=fixture/"));
    let mut bucket = bucket.lock().unwrap();
    match method {
        Method::PUT => {
            let mime = if key.ends_with(".pdf") {
                "application/pdf"
            } else {
                "application/json"
            };
            assert_eq!(headers[header::CONTENT_TYPE], mime);
            assert!(bucket.objects.insert(key, body).is_none());
            ([(header::ETAG, "\"fixture\"")], ()).into_response()
        }
        Method::GET | Method::HEAD => bucket
            .objects
            .get(&key)
            .map(|bytes| bytes.clone().into_response())
            .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response()),
        Method::DELETE if bucket.deny_pdf_delete && key.ends_with(".pdf") => {
            StatusCode::FORBIDDEN.into_response()
        }
        Method::DELETE => {
            if bucket.objects.remove(&key).is_some() {
                StatusCode::NO_CONTENT.into_response()
            } else {
                StatusCode::NOT_FOUND.into_response()
            }
        }
        _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
    }
}

#[tokio::test]
async fn symbolic_s3_pair_fails_closed_recovers_and_retries_partial_retention() {
    crate::install_rustls_crypto_provider();
    let bucket = Arc::new(Mutex::new(Bucket::default()));
    let router = Router::new()
        .route("/reports/:key", any(object))
        .with_state(bucket.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    // rust-s3 prepends the bucket to the endpoint host. Verify the complete
    // URL before issuing even the first HEAD with synthetic credentials.
    let config = ReportArtifactS3Config {
        endpoint: format!("http://0.0.1:{}", address.port()),
        bucket: "127".into(),
        region: "us-east-1".into(),
        access_key_id: "fixture".into(),
        secret_access_key: "test-only".into(),
        prefix: "reports".into(),
    };
    assert_eq!(
        s3_bucket(&config).unwrap().url(),
        format!("http://{address}")
    );
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let store = ReportArtifactStoreConfig::S3(config);
    let preview =
        ReportPreview::ExpensePostingReviewV1(crate::reports::symbolic::fixtures::missing());
    let save = || SymbolicSave::prepare(&preview, 7, None).unwrap();
    let context = save();
    let parameters = context.parameters.to_string();
    let owner = "a".repeat(64);
    let scope = symbolic_scope(
        &protected_artifact_scope(7, 42, &owner).unwrap(),
        &parameters,
    );
    let pdf = b"%PDF-1.7 private fixture";
    let hash = hex::encode(Sha256::digest(pdf));
    let row = GeneratedOwnerReportArtifactRow {
        company_id: 42,
        report_key: ReportKey::ExpensePostingReviewV1.to_string(),
        schema_version: 1,
        renderer_version: RENDERER.into(),
        artifact_key: artifact_object_key(Some(&scope), &hash),
        output_hash: format!("sha256:{hash}"),
        parameters_json: parameters,
    };
    let key = &row.artifact_key;
    let sidecar = format!("{key}.private.json");
    let rerun = || symbolic_rerun_request(&store, &row, 7, &owner);
    put_artifact(&store, key, pdf).await.unwrap();
    assert!(rerun().await.is_err());
    put_artifact(&store, &sidecar, &save().bytes).await.unwrap();
    assert!(rerun().await.is_err());
    assert_eq!(
        put_artifact(&store, &sidecar, &context.bytes)
            .await
            .unwrap(),
        ArtifactPut::Existing
    );
    assert!(rerun().await.is_err());

    // Explicit recovery restores the original pair. Retries cannot overwrite
    // either object, even when the caller supplies different bytes.
    cleanup_artifact(&store, key).await.unwrap();
    for (name, bytes) in [(key, pdf.as_slice()), (&sidecar, context.bytes.as_slice())] {
        assert_eq!(
            put_artifact(&store, name, bytes).await.unwrap(),
            ArtifactPut::Created
        );
        assert_eq!(
            put_artifact(&store, name, b"wrong").await.unwrap(),
            ArtifactPut::Existing
        );
        assert_eq!(
            read_artifact(&store, name).await.unwrap().as_deref(),
            Some(bytes)
        );
    }
    assert_eq!(rerun().await.unwrap().date, "2026-03-01");
    verify_artifact_bytes(&row, &read_artifact(&store, key).await.unwrap().unwrap()).unwrap();

    bucket.lock().unwrap().deny_pdf_delete = true;
    assert!(cleanup_artifact(&store, key).await.is_err());
    assert!(artifact_exists(&store, key).await.unwrap());
    assert!(!artifact_exists(&store, &sidecar).await.unwrap());
    assert!(rerun().await.is_err());
    bucket.lock().unwrap().deny_pdf_delete = false;
    cleanup_artifact(&store, key).await.unwrap();
    cleanup_artifact(&store, key).await.unwrap();
    assert!(bucket.lock().unwrap().objects.is_empty());
    server.abort();
}
