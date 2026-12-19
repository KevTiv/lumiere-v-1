//! Exercise real signed S3 transport (GET/PUT/HEAD/DELETE/ListObjectsV2) and
//! local filesystem storage for paired symbolic retention, orphan
//! reconciliation, and backup/restore verification.
use super::*;
use crate::reports::symbolic::program::{Receipt, RunBinding, Witness};
use axum::{
    body::Bytes,
    extract::{Path as ObjectPath, Query, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::{any, get},
    Router,
};
use lumiere_policy_core::symbolic::{
    Block, DesignV1, ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH,
};
use std::{
    collections::{BTreeSet, HashMap},
    sync::{Arc, Mutex},
};

#[derive(Clone)]
struct StoredObject {
    bytes: Bytes,
    last_modified: String,
}

#[derive(Default)]
struct Bucket {
    objects: HashMap<String, StoredObject>,
    deny_pdf_delete: bool,
    deny_sidecar_delete: bool,
    max_list_page_size: Option<usize>,
    default_last_modified: Option<String>,
}

impl Bucket {
    fn timestamp(&self) -> String {
        self.default_last_modified
            .clone()
            .unwrap_or_else(|| "2026-03-01T00:00:00.000Z".into())
    }
}

#[derive(serde::Deserialize)]
struct ListQuery {
    #[serde(rename = "list-type")]
    list_type: Option<String>,
    prefix: Option<String>,
    #[serde(rename = "continuation-token")]
    continuation_token: Option<String>,
    #[serde(rename = "max-keys")]
    max_keys: Option<usize>,
}

fn assert_sigv4(headers: &HeaderMap) {
    assert!(headers[header::AUTHORIZATION]
        .to_str()
        .unwrap()
        .starts_with("AWS4-HMAC-SHA256 Credential=fixture/"));
}

async fn list_objects(
    State(bucket): State<Arc<Mutex<Bucket>>>,
    Query(query): Query<ListQuery>,
    headers: HeaderMap,
) -> Response {
    assert_sigv4(&headers);
    assert_eq!(query.list_type.as_deref(), Some("2"));
    let prefix = query.prefix.unwrap_or_default();
    let bucket = bucket.lock().unwrap();
    let mut matching: Vec<(&String, &StoredObject)> = bucket
        .objects
        .iter()
        .filter(|(key, _)| key.starts_with(&prefix))
        .collect();
    matching.sort_by(|(a, _), (b, _)| a.cmp(b));
    let start = query
        .continuation_token
        .as_deref()
        .and_then(|token| token.parse::<usize>().ok())
        .unwrap_or(0);
    let page_size = bucket
        .max_list_page_size
        .unwrap_or_else(|| query.max_keys.unwrap_or(1000))
        .max(1);
    let slice = if start < matching.len() {
        &matching[start..(start + page_size).min(matching.len())]
    } else {
        &[]
    };
    let next = start + slice.len();
    let truncated = next < matching.len();
    let mut xml = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\
         <ListBucketResult xmlns=\"http://s3.amazonaws.com/doc/2006-03-01/\">\
         <Name>127</Name>",
    );
    xml.push_str(&format!("<Prefix>{prefix}</Prefix>"));
    xml.push_str(&format!("<IsTruncated>{truncated}</IsTruncated>"));
    if truncated {
        xml.push_str(&format!(
            "<NextContinuationToken>{next}</NextContinuationToken>"
        ));
    }
    for (key, stored) in slice {
        xml.push_str(&format!(
            "<Contents><Key>{key}</Key><LastModified>{}</LastModified><ETag>\"fixture\"</ETag><Size>{}</Size></Contents>",
            stored.last_modified,
            stored.bytes.len()
        ));
    }
    xml.push_str("</ListBucketResult>");
    ([(header::CONTENT_TYPE, "application/xml")], xml).into_response()
}

async fn object(
    State(bucket): State<Arc<Mutex<Bucket>>>,
    ObjectPath(key): ObjectPath<String>,
    method: Method,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    assert_sigv4(&headers);
    let mut bucket = bucket.lock().unwrap();
    let full_key = format!("reports/{key}");
    match method {
        Method::PUT => {
            let mime = if key.ends_with(".pdf") {
                "application/pdf"
            } else {
                "application/json"
            };
            assert_eq!(headers[header::CONTENT_TYPE], mime);
            let stored = StoredObject {
                bytes: body,
                last_modified: bucket.timestamp(),
            };
            assert!(bucket.objects.insert(full_key, stored).is_none());
            ([(header::ETAG, "\"fixture\"")], ()).into_response()
        }
        Method::GET | Method::HEAD => bucket
            .objects
            .get(&full_key)
            .map(|stored| stored.bytes.clone().into_response())
            .unwrap_or_else(|| StatusCode::NOT_FOUND.into_response()),
        Method::DELETE if bucket.deny_pdf_delete && key.ends_with(".pdf") => {
            StatusCode::FORBIDDEN.into_response()
        }
        Method::DELETE if bucket.deny_sidecar_delete && key.ends_with(".private.json") => {
            StatusCode::FORBIDDEN.into_response()
        }
        Method::DELETE => {
            if bucket.objects.remove(&full_key).is_some() {
                StatusCode::NO_CONTENT.into_response()
            } else {
                StatusCode::NOT_FOUND.into_response()
            }
        }
        _ => StatusCode::METHOD_NOT_ALLOWED.into_response(),
    }
}

async fn start_s3_fixture() -> (
    ReportArtifactStoreConfig,
    Arc<Mutex<Bucket>>,
    tokio::task::JoinHandle<()>,
) {
    crate::install_rustls_crypto_provider();
    let bucket = Arc::new(Mutex::new(Bucket::default()));
    let router = Router::new()
        .route("/", get(list_objects))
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
    (ReportArtifactStoreConfig::S3(config), bucket, server)
}

fn monthly_pair_fixture(
    owner: &str,
    pdf: &[u8],
) -> (GeneratedOwnerReportArtifactRow, SymbolicSave) {
    let preview =
        ReportPreview::ExpensePostingReviewV1(crate::reports::symbolic::fixtures::missing());
    let context = SymbolicSave::prepare(&preview, 7, None).unwrap();
    let parameters = context.parameters.to_string();
    let scope = symbolic_scope(
        &protected_artifact_scope(7, 42, owner).unwrap(),
        &parameters,
    );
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
    (row, context)
}

fn work_program_pair_fixture(
    owner: &str,
    pdf: &[u8],
) -> (
    GeneratedOwnerReportArtifactRow,
    SymbolicSave,
    RunBinding,
    Receipt,
) {
    let source = crate::reports::symbolic::fixtures::missing();
    let manifest = ManifestV2::new(
        "symbolic-storage-test",
        1,
        APPLICATION_CONTRACT,
        GRAPH_HASH,
        DesignV1::new([Block::Receipts, Block::Posting, Block::CountAndTotal]).unwrap(),
    )
    .unwrap();
    let run = RunBinding {
        organization_id: 7,
        company_id: 42,
        actor_identity: owner.to_owned(),
        run_id: 901,
        manifest_sha256: manifest.content_hash().unwrap(),
        request_sha256: "b".repeat(64),
        observation: "4a17146e-53ad-49f6-b5cc-66b81505cbde".into(),
        placement_generation: 2,
        authorization_revision: 5,
        privacy_revision: 1,
        expires_at_unix: chrono::Utc::now().timestamp() + 300,
    };
    let binding = run.bind(&manifest, &source).unwrap();
    let witness = Witness::new(&run, &manifest, &binding).unwrap();
    let observation_sha256 = witness.observation_digest().unwrap();
    let context = SymbolicSave::encode(
        source.scope.clone(),
        source.source_watermark.queried_at.clone(),
        None,
        Some(witness),
    )
    .unwrap();
    let parameters = context.parameters.to_string();
    let scope = symbolic_scope(
        &protected_artifact_scope(7, 42, owner).unwrap(),
        &parameters,
    );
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
    let receipt = Receipt {
        report_id: 77,
        observation_sha256,
        artifact_sha256: hash,
    };
    (row, context, run, receipt)
}

#[tokio::test]
async fn symbolic_s3_pair_fails_closed_recovers_and_retries_partial_retention() {
    let (store, bucket, server) = start_s3_fixture().await;
    let owner = "a".repeat(64);
    let pdf = b"%PDF-1.7 private fixture";
    let (row, context) = monthly_pair_fixture(&owner, pdf);
    let (_, wrong_context) = monthly_pair_fixture(&owner, pdf);
    let key = &row.artifact_key;
    let sidecar = format!("{key}.private.json");
    let rerun = || symbolic_rerun_request(&store, &row, 7, &owner);
    put_artifact(&store, key, pdf).await.unwrap();
    assert!(rerun().await.is_err());
    put_artifact(&store, &sidecar, &wrong_context.bytes)
        .await
        .unwrap();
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
    let verified = verify_symbolic_artifact_pair(&store, &row, 7, &owner, None)
        .await
        .unwrap();
    assert_eq!(verified.pdf_bytes, pdf);
    assert!(!verified.is_work_program);

    // Partial failure when sidecar deletion fails: neither removed, retry deletes both.
    bucket.lock().unwrap().deny_sidecar_delete = true;
    assert!(delete_symbolic_artifact_pair(&store, key).await.is_err());
    assert!(artifact_exists(&store, key).await.unwrap());
    assert!(artifact_exists(&store, &sidecar).await.unwrap());
    bucket.lock().unwrap().deny_sidecar_delete = false;

    // Partial failure when PDF deletion fails after sidecar is removed: retry deletes remaining PDF.
    bucket.lock().unwrap().deny_pdf_delete = true;
    assert!(delete_symbolic_artifact_pair(&store, key).await.is_err());
    assert!(artifact_exists(&store, key).await.unwrap());
    assert!(!artifact_exists(&store, &sidecar).await.unwrap());
    assert!(rerun().await.is_err());
    assert!(verify_symbolic_artifact_pair(&store, &row, 7, &owner, None)
        .await
        .is_err());
    bucket.lock().unwrap().deny_pdf_delete = false;
    assert_eq!(
        delete_symbolic_artifact_pair(&store, key).await.unwrap(),
        PairedDeletionOutcome {
            pdf_deleted: true,
            sidecar_deleted: false,
        }
    );
    assert_eq!(
        delete_symbolic_artifact_pair(&store, key).await.unwrap(),
        PairedDeletionOutcome {
            pdf_deleted: false,
            sidecar_deleted: false,
        }
    );
    assert!(bucket.lock().unwrap().objects.is_empty());

    // Partial interruption in the opposite order (PDF already deleted, sidecar remains).
    put_artifact(&store, &sidecar, &context.bytes)
        .await
        .unwrap();
    assert_eq!(
        delete_symbolic_artifact_pair(&store, key).await.unwrap(),
        PairedDeletionOutcome {
            pdf_deleted: false,
            sidecar_deleted: true,
        }
    );
    assert!(bucket.lock().unwrap().objects.is_empty());
    assert!(delete_symbolic_artifact_pair(&store, "standard-report.pdf")
        .await
        .is_err());
    server.abort();
}

#[tokio::test]
async fn s3_orphan_reconciliation_preserves_referenced_and_grace_objects_and_cleans_stale_orphans()
{
    let (store, bucket, server) = start_s3_fixture().await;
    // Force multi-page ListObjectsV2 pagination with tiny page size.
    bucket.lock().unwrap().max_list_page_size = Some(2);
    let owner = "a".repeat(64);
    let old_ts = "2026-03-01T00:00:00.000Z";
    let fresh_ts = "2026-03-10T11:55:00.000Z";
    let now_unix = chrono::DateTime::parse_from_rfc3339("2026-03-10T12:00:00Z")
        .unwrap()
        .timestamp();
    let grace_seconds = 600;

    // 1. Referenced complete pair (old, must be preserved).
    bucket.lock().unwrap().default_last_modified = Some(old_ts.into());
    let (ref_row, ref_ctx) = monthly_pair_fixture(&owner, b"%PDF-1.7 referenced");
    let ref_sidecar = format!("{}.private.json", ref_row.artifact_key);
    put_artifact(&store, &ref_row.artifact_key, b"%PDF-1.7 referenced")
        .await
        .unwrap();
    put_artifact(&store, &ref_sidecar, &ref_ctx.bytes)
        .await
        .unwrap();

    // 2. Referenced corrupted pair (PDF present, sidecar missing -> flagged, never deleted).
    let (corrupt_row, _) = monthly_pair_fixture(&owner, b"%PDF-1.7 corrupted-ref");
    put_artifact(&store, &corrupt_row.artifact_key, b"%PDF-1.7 corrupted-ref")
        .await
        .unwrap();

    // 3. Referenced completely missing pair -> flagged, never deleted.
    let (missing_ref_row, _) = monthly_pair_fixture(&owner, b"%PDF-1.7 missing-ref");

    // 4. Stale unreferenced complete pair -> reconciled.
    let (stale_pair_row, stale_pair_ctx) = monthly_pair_fixture(&owner, b"%PDF-1.7 stale-pair");
    let stale_pair_sidecar = format!("{}.private.json", stale_pair_row.artifact_key);
    put_artifact(&store, &stale_pair_row.artifact_key, b"%PDF-1.7 stale-pair")
        .await
        .unwrap();
    put_artifact(&store, &stale_pair_sidecar, &stale_pair_ctx.bytes)
        .await
        .unwrap();

    // 5. Stale half-orphans: PDF-only and sidecar-only -> both reconciled.
    let (pdf_only_row, _) = monthly_pair_fixture(&owner, b"%PDF-1.7 pdf-only-orphan");
    put_artifact(
        &store,
        &pdf_only_row.artifact_key,
        b"%PDF-1.7 pdf-only-orphan",
    )
    .await
    .unwrap();
    let (sidecar_only_row, sidecar_only_ctx) =
        monthly_pair_fixture(&owner, b"%PDF-1.7 sidecar-only-orphan");
    let sidecar_only_key = format!("{}.private.json", sidecar_only_row.artifact_key);
    put_artifact(&store, &sidecar_only_key, &sidecar_only_ctx.bytes)
        .await
        .unwrap();

    // 6. Standard non-symbolic report PDF -> ignored completely.
    put_artifact(&store, "0123456789abcdef.pdf", b"%PDF-1.7 standard")
        .await
        .unwrap();

    // 7. Unreferenced fresh pair (within grace window) -> preserved.
    bucket.lock().unwrap().default_last_modified = Some(fresh_ts.into());
    let (fresh_row, fresh_ctx) = monthly_pair_fixture(&owner, b"%PDF-1.7 in-flight");
    let fresh_sidecar = format!("{}.private.json", fresh_row.artifact_key);
    put_artifact(&store, &fresh_row.artifact_key, b"%PDF-1.7 in-flight")
        .await
        .unwrap();
    put_artifact(&store, &fresh_sidecar, &fresh_ctx.bytes)
        .await
        .unwrap();

    let referenced = BTreeSet::from([
        ref_row.artifact_key.clone(),
        corrupt_row.artifact_key.clone(),
        missing_ref_row.artifact_key.clone(),
    ]);

    // Dry run plans without deleting anything.
    let dry_run = reconcile_symbolic_orphans(
        &store,
        &referenced,
        now_unix,
        grace_seconds,
        OrphanReconciliationMode::DryRun,
    )
    .await
    .unwrap();
    assert_eq!(
        dry_run.unreferenced_pairs,
        vec![stale_pair_row.artifact_key.clone()]
    );
    let mut expected_half = vec![pdf_only_row.artifact_key.clone(), sidecar_only_key.clone()];
    expected_half.sort();
    let mut actual_half = dry_run.unreferenced_half_orphans.clone();
    actual_half.sort();
    assert_eq!(actual_half, expected_half);
    let mut expected_corrupted = vec![
        corrupt_row.artifact_key.clone(),
        missing_ref_row.artifact_key.clone(),
    ];
    expected_corrupted.sort();
    assert_eq!(dry_run.corrupted_referenced_pairs, expected_corrupted);
    assert_eq!(
        dry_run.skipped_within_grace,
        vec![fresh_row.artifact_key.clone()]
    );
    assert!(dry_run.deleted_objects.is_empty());
    assert!(artifact_exists(&store, &stale_pair_row.artifact_key)
        .await
        .unwrap());

    // Delete mode cleans stale orphans while preserving referenced, in-flight, and standard objects.
    let executed = reconcile_symbolic_orphans(
        &store,
        &referenced,
        now_unix,
        grace_seconds,
        OrphanReconciliationMode::Delete,
    )
    .await
    .unwrap();
    assert_eq!(executed.deleted_objects.len(), 4);
    assert!(!artifact_exists(&store, &stale_pair_row.artifact_key)
        .await
        .unwrap());
    assert!(!artifact_exists(&store, &stale_pair_sidecar).await.unwrap());
    assert!(!artifact_exists(&store, &pdf_only_row.artifact_key)
        .await
        .unwrap());
    assert!(!artifact_exists(&store, &sidecar_only_key).await.unwrap());

    assert!(artifact_exists(&store, &ref_row.artifact_key)
        .await
        .unwrap());
    assert!(artifact_exists(&store, &ref_sidecar).await.unwrap());
    assert!(artifact_exists(&store, &corrupt_row.artifact_key)
        .await
        .unwrap());
    assert!(artifact_exists(&store, &fresh_row.artifact_key)
        .await
        .unwrap());
    assert!(artifact_exists(&store, &fresh_sidecar).await.unwrap());
    assert!(artifact_exists(&store, "0123456789abcdef.pdf")
        .await
        .unwrap());

    // Re-running reconciliation is idempotent (no further deletions).
    let second = reconcile_symbolic_orphans(
        &store,
        &referenced,
        now_unix,
        grace_seconds,
        OrphanReconciliationMode::Delete,
    )
    .await
    .unwrap();
    assert!(second.deleted_objects.is_empty());
    assert!(second.unreferenced_pairs.is_empty());
    assert!(second.unreferenced_half_orphans.is_empty());
    assert_eq!(second.corrupted_referenced_pairs, expected_corrupted);
    assert_eq!(second.skipped_within_grace, vec![fresh_row.artifact_key]);
    server.abort();
}

#[tokio::test]
async fn local_store_reconciliation_paired_retention_and_recovery_fail_closed() {
    let temp = std::env::temp_dir().join(format!(
        "lumiere-symbolic-local-store-{}",
        rand::random::<u64>()
    ));
    let store = ReportArtifactStoreConfig::Local { root: temp.clone() };
    let owner = "a".repeat(64);
    let pdf = b"%PDF-1.7 local work program fixture";
    let (row, context, run, receipt) = work_program_pair_fixture(&owner, pdf);
    let sidecar = format!("{}.private.json", row.artifact_key);

    // Missing both -> fails closed.
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );

    // PDF without sidecar -> fails closed.
    put_artifact(&store, &row.artifact_key, pdf).await.unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );

    // Both present -> succeeds.
    put_artifact(&store, &sidecar, &context.bytes)
        .await
        .unwrap();
    let verified = verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
        .await
        .unwrap();
    assert_eq!(verified.pdf_bytes, pdf);
    assert!(verified.is_work_program);

    // Wrong actor / org / run / receipt fail closed.
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 8, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );
    assert!(verify_symbolic_artifact_pair(
        &store,
        &row,
        7,
        &"c".repeat(64),
        Some((&run, &receipt))
    )
    .await
    .is_err());
    let mut wrong_run = run.clone();
    wrong_run.run_id += 1;
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&wrong_run, &receipt)))
            .await
            .is_err()
    );
    let mut wrong_receipt = receipt.clone();
    wrong_receipt.observation_sha256 = "0".repeat(64);
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &wrong_receipt)))
            .await
            .is_err()
    );

    // Truncated or substituted PDF fails closed.
    let pdf_path = temp.join(&row.artifact_key);
    tokio::fs::write(&pdf_path, &pdf[..8]).await.unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );
    tokio::fs::write(&pdf_path, b"%PDF-1.7 substituted fixture")
        .await
        .unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );
    tokio::fs::write(&pdf_path, pdf).await.unwrap();

    // Truncated or substituted sidecar fails closed.
    let sidecar_path = temp.join(&sidecar);
    tokio::fs::write(&sidecar_path, &context.bytes[..12])
        .await
        .unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );
    let (_, other_ctx, _, _) = work_program_pair_fixture(&owner, pdf);
    tokio::fs::write(&sidecar_path, &other_ctx.bytes)
        .await
        .unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_err()
    );
    tokio::fs::write(&sidecar_path, &context.bytes)
        .await
        .unwrap();
    assert!(
        verify_symbolic_artifact_pair(&store, &row, 7, &owner, Some((&run, &receipt)))
            .await
            .is_ok()
    );

    // Local FS reconciliation with grace window + stale unreferenced pair + half-orphan.
    let (orphan_row, orphan_ctx) = monthly_pair_fixture(&owner, b"%PDF-1.7 local-orphan");
    let orphan_sidecar = format!("{}.private.json", orphan_row.artifact_key);
    put_artifact(&store, &orphan_row.artifact_key, b"%PDF-1.7 local-orphan")
        .await
        .unwrap();
    put_artifact(&store, &orphan_sidecar, &orphan_ctx.bytes)
        .await
        .unwrap();
    let (half_row, _) = monthly_pair_fixture(&owner, b"%PDF-1.7 local-half");
    put_artifact(&store, &half_row.artifact_key, b"%PDF-1.7 local-half")
        .await
        .unwrap();
    put_artifact(&store, "standard.pdf", b"%PDF-1.7 standard")
        .await
        .unwrap();

    let referenced = BTreeSet::from([row.artifact_key.clone()]);
    let now = chrono::Utc::now().timestamp();
    // With a large grace window, newly written unreferenced files are protected.
    let protected = reconcile_symbolic_orphans(
        &store,
        &referenced,
        now,
        3600,
        OrphanReconciliationMode::Delete,
    )
    .await
    .unwrap();
    assert!(protected.deleted_objects.is_empty());
    assert_eq!(protected.skipped_within_grace.len(), 2);

    // Once past grace cutoff (future now_unix), unreferenced orphans are deleted.
    let cleaned = reconcile_symbolic_orphans(
        &store,
        &referenced,
        now + 7200,
        3600,
        OrphanReconciliationMode::Delete,
    )
    .await
    .unwrap();
    assert_eq!(
        cleaned.unreferenced_pairs,
        vec![orphan_row.artifact_key.clone()]
    );
    assert_eq!(
        cleaned.unreferenced_half_orphans,
        vec![half_row.artifact_key.clone()]
    );
    assert_eq!(cleaned.deleted_objects.len(), 3);
    assert!(artifact_exists(&store, &row.artifact_key).await.unwrap());
    assert!(artifact_exists(&store, &sidecar).await.unwrap());
    assert!(artifact_exists(&store, "standard.pdf").await.unwrap());

    // Interrupted retention: PDF removed first, retry removes remaining sidecar cleanly.
    tokio::fs::remove_file(&pdf_path).await.unwrap();
    assert_eq!(
        delete_symbolic_artifact_pair(&store, &row.artifact_key)
            .await
            .unwrap(),
        PairedDeletionOutcome {
            pdf_deleted: false,
            sidecar_deleted: true,
        }
    );
    assert!(!artifact_exists(&store, &sidecar).await.unwrap());

    tokio::fs::remove_dir_all(temp).await.unwrap();
}
