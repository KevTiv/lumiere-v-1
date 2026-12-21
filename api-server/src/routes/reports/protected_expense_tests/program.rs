use super::*;
use crate::reports::{
    artifacts::{cleanup_artifact, read_work_program},
    symbolic::program::RunBinding,
};
use crate::routes::reports::{proposals::ReportWriter, symbolic::work_program};
use lumiere_policy_core::symbolic::{
    Block, DesignV1, ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH,
};

const REORDERED: &str =
    "1 line lacks a receipt. 1 expense line totals 1234. No posting evidence is missing.";

fn reservation() -> (ManifestV2, RunBinding) {
    let order = [Block::Receipts, Block::CountAndTotal, Block::Posting];
    let manifest = ManifestV2::new(
        "review-receipts",
        1,
        APPLICATION_CONTRACT,
        GRAPH_HASH,
        DesignV1::new(order).unwrap(),
    )
    .unwrap();
    let run = RunBinding {
        organization_id: 42,
        company_id: 7,
        actor_identity: ACTOR.into(),
        run_id: 81,
        manifest_sha256: manifest.content_hash().unwrap(),
        request_sha256: "f".repeat(64),
        observation: "4a17146e-53ad-49f6-b5cc-66b81505cbde".into(),
        placement_generation: 1,
        authorization_revision: 3,
        privacy_revision: 1,
        expires_at_unix: Utc::now().timestamp() + 300,
    };
    (manifest, run)
}

async fn actor(state: &AppState) -> ApiSession {
    crate::session::resolve_api_session(state, Some("Bearer report-actor"), None, None)
        .await
        .unwrap()
        .unwrap()
}

fn period() -> ReportPreviewRequest {
    serde_json::from_value(monthly_request()).unwrap()
}

pub(super) async fn lookup_report(
    State(fixture): State<Arc<Fixture>>,
    headers: HeaderMap,
    Json(args): Json<Value>,
) -> Json<String> {
    assert_eq!(headers[header::AUTHORIZATION], "Bearer report-actor");
    assert_eq!(args, json!([42, 7, u64::MAX - 1]));
    Json(serde_json::to_string(&*fixture.completion.lock().unwrap()).unwrap())
}

/// Run with a local chromium-worker and poppler installed. Only the synthetic
/// source fixture goes to the loopback renderer. No real credentials required.
#[tokio::test]
#[ignore = "set LUMIERE_TEST_PRIVATE_RENDERER_PORT to a local Chromium worker"]
async fn confirmed_layout_private_chromium_pdf_preserves_evidence() {
    let port: u16 = std::env::var("LUMIERE_TEST_PRIVATE_RENDERER_PORT")
        .unwrap()
        .parse()
        .unwrap();
    let fixture = Arc::new(Fixture::default());
    let (mut state, server, directory) = test_state(&fixture).await;
    Arc::get_mut(&mut Arc::get_mut(&mut state).unwrap().config)
        .unwrap()
        .report_renderer_url = Some(format!("http://127.0.0.1:{port}"));
    let mut session = actor(&state).await;
    let (manifest, run) = reservation();
    let writer = ReportWriter::for_test(&state);
    work_program::render(&state, &mut session, period(), &manifest, &run, &writer)
        .await
        .unwrap();
    let key = fixture.saved.lock().unwrap()[0]["artifactKey"]
        .as_str()
        .unwrap()
        .to_owned();
    let output = std::process::Command::new("pdftotext")
        .arg(directory.join(&key))
        .arg("-")
        .output()
        .unwrap();
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout)
        .unwrap()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    for expected in [
        REORDERED,
        "Source coverage",
        "Currency ID: 3",
        "Expense 991",
        "Posted entry 933",
        "Receipt checks apply to standard expense lines",
    ] {
        assert!(text.contains(expected), "missing {expected}");
    }
    cleanup_artifact(&state.config.report_artifact_store, &key)
        .await
        .unwrap();
    server.abort();
    tokio::fs::remove_dir_all(directory).await.unwrap();
}

#[tokio::test]
async fn confirmed_layout_stays_private_and_staging_does_not_authorize_delivery() {
    let fixture = Arc::new(Fixture {
        expected_summary: Some(REORDERED),
        ..Default::default()
    });
    let (state, server, directory) = test_state(&fixture).await;
    let mut session = actor(&state).await;
    let (manifest, run) = reservation();
    let writer = ReportWriter::for_test(&state);
    let receipt = work_program::render(&state, &mut session, period(), &manifest, &run, &writer)
        .await
        .unwrap();
    let id = receipt.report_id;
    assert_eq!(id, u64::MAX - 1);
    let saved = fixture.saved.lock().unwrap()[0].clone();
    let params: Value = serde_json::from_str(saved["parametersJson"].as_str().unwrap()).unwrap();
    assert_eq!(params["symbolic"]["kind"], "work_program_v2");
    assert_eq!(params["symbolic"].as_object().unwrap().len(), 2);
    assert_eq!(
        params["symbolic"]["privateDigest"].as_str().unwrap().len(),
        64
    );
    for private in [
        ACTOR,
        REORDERED,
        &run.observation,
        &run.manifest_sha256,
        &receipt.observation_sha256,
        "2026-07",
    ] {
        assert!(!saved.to_string().contains(private));
    }
    assert!(saved["correlationId"]
        .as_str()
        .unwrap()
        .ends_with(&run.correlation_suffix()));
    let owner = ProtectedReportAdmission::for_expense(&state, &session, 7, ReportAccess::Export)
        .await
        .unwrap();
    let stored = read_work_program(&state, &owner.context, &run, &receipt)
        .await
        .unwrap();
    assert!(stored.starts_with(b"%PDF-"));
    let mut other = run.clone();
    other.run_id += 1;
    assert!(read_work_program(&state, &owner.context, &other, &receipt)
        .await
        .is_err());
    let mut changed = receipt.clone();
    changed.observation_sha256 = "0".repeat(64);
    assert!(read_work_program(&state, &owner.context, &run, &changed)
        .await
        .is_err());

    // The native completion receipt is absent. The registration row and
    // valid private files alone must not grant access or start a fresh read.
    let app = router()
        .with_state(state.clone())
        .layer(CookieManagerLayer::new());
    let reopen = format!("/reports/history/{id}/pdf");
    let rerun = format!("/reports/history/{id}/rerun");
    let history = format!("/reports/history?companyId=7&preferredReportId={id}");
    let (_, _, metadata) = request(&app, Method::GET, &history, None).await;
    assert_eq!(metadata, "[]");
    let (status, _, body) = request(&app, Method::GET, &reopen, None).await;
    assert!(!status.is_success());
    assert!(!body.contains("%PDF-"));
    assert_eq!(
        request(&app, Method::POST, &rerun, None).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    *fixture.completion.lock().unwrap() = Some(json!({
        "binding": run, "state": "completed", "confirmed": true,
        "month": "2026-07", "timezone": "UTC", "programVersionId": 15,
        "manifestJson": manifest.canonical().unwrap(), "nonce": "test-only",
        "reportId": id, "observationSha256": receipt.observation_sha256,
        "artifactSha256": receipt.artifact_sha256
    }));
    let (_, _, metadata) = request(&app, Method::GET, &history, None).await;
    let history_rows: Value = serde_json::from_str(&metadata).unwrap();
    assert_eq!(history_rows[0]["requiresConfirmation"], true);
    assert!(history_rows[0].get("parametersJson").is_none());
    assert!(!metadata.contains("privateDigest"));
    let (status, headers, body) = request(&app, Method::GET, &reopen, None).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body.as_bytes(), stored);
    assert_eq!(headers[header::CACHE_CONTROL], "private, no-store");
    assert_eq!(
        request(&app, Method::POST, &rerun, None).await.0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    fixture.completion.lock().unwrap().as_mut().unwrap()["observationSha256"] =
        Value::String("0".repeat(64));
    let (status, _, body) = request(&app, Method::GET, &reopen, None).await;
    assert!(!status.is_success());
    assert!(!body.contains("%PDF-"));

    let key = saved["artifactKey"].as_str().unwrap();
    for path in [
        directory.join(key),
        directory.join(format!("{key}.private.json")),
    ] {
        let original = tokio::fs::read(&path).await.unwrap();
        tokio::fs::write(&path, "corrupt").await.unwrap();
        assert!(read_work_program(&state, &owner.context, &run, &receipt)
            .await
            .is_err());
        tokio::fs::write(&path, original).await.unwrap();
    }
    assert_eq!(
        read_work_program(&state, &owner.context, &run, &receipt)
            .await
            .unwrap(),
        stored
    );
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 1);
    assert_eq!(fixture.symbolic_renders.load(Ordering::SeqCst), 1);
    cleanup_artifact(&state.config.report_artifact_store, key)
        .await
        .unwrap();
    assert!(tokio::fs::read_dir(&directory)
        .await
        .unwrap()
        .next_entry()
        .await
        .unwrap()
        .is_none());
    server.abort();
    tokio::fs::remove_dir_all(directory).await.unwrap();
}

#[tokio::test]
async fn stale_manifest_scope_and_revisions_stop_before_observation() {
    let fixture = Arc::new(Fixture {
        expected_summary: Some(REORDERED),
        ..Default::default()
    });
    let (state, server, _) = test_state(&fixture).await;
    let mut session = actor(&state).await;
    let writer = ReportWriter::for_test(&state);
    let (manifest, valid) = reservation();
    for change in [
        |r: &mut RunBinding| r.company_id = 8,
        |r: &mut RunBinding| r.organization_id = 43,
        |r: &mut RunBinding| r.actor_identity = OTHER_ACTOR.into(),
        |r: &mut RunBinding| r.expires_at_unix = 1,
        |r: &mut RunBinding| r.manifest_sha256 = "0".repeat(64),
        |r: &mut RunBinding| r.privacy_revision += 1,
        |r: &mut RunBinding| r.placement_generation += 1,
        |r: &mut RunBinding| r.observation.clear(),
    ] {
        let mut run = valid.clone();
        change(&mut run);
        assert!(
            work_program::render(&state, &mut session, period(), &manifest, &run, &writer,)
                .await
                .is_err()
        );
    }
    assert_eq!(fixture.reads.load(Ordering::SeqCst), 0);
    fixture.revoke_on_render.store(true, Ordering::SeqCst);
    assert!(
        work_program::render(&state, &mut session, period(), &manifest, &valid, &writer,)
            .await
            .is_err()
    );
    assert_eq!(fixture.renders.load(Ordering::SeqCst), 1);
    assert!(fixture.saved.lock().unwrap().is_empty());
    server.abort();
}
