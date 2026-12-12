use super::{prepared_outcome, CLAIM, FINISH, WAKE};
use crate::{
    cold_tier::pg_pool,
    config::DocumentBlobStoreConfig,
    error::ApiError,
    routes::import_reviews::connected_workbooks::preparation::prepare_snapshot,
    session::{test_support::test_config, ApiSession},
    state::AppState,
    web_session::OrgSession,
};
use anyhow::{ensure, Context, Result};
use axum::{routing::post, Json, Router};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{process::Command, sync::Arc};
use stdb_auth::FieldAccessContext;
use tower::ServiceExt;

const BOOK: &str = "dddddddddddddddddddddddddddddddd";
const ACTOR: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const FILE: &[u8] = include_bytes!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/tests/fixtures/sales-formula-sheets.xlsx"
));
const PHASE: &str = "LUMIERE_TEST_WORKBOOK_RESTART_PHASE";

#[test]
fn checkpoint_records_proposal_only_from_a_complete_prepare_response() {
    assert_eq!(
        prepared_outcome(&json!({"status":"prepared","proposal":{"proposalId":"id"}})),
        ("prepared", Some("id"))
    );
    assert_eq!(
        prepared_outcome(&json!({"status":"unchanged"})),
        ("unchanged", None)
    );
    assert_eq!(
        prepared_outcome(&json!({"status":"prepared"})),
        ("retry", None)
    );
}

#[test]
fn denied_access_suspends_work_and_transient_errors_retry() {
    assert_eq!(
        super::failure(&ApiError::Forbidden("revoked".into())),
        "accessDenied"
    );
    assert_eq!(
        super::failure(&ApiError::Conflict("revision changed".into())),
        "needsReview"
    );
    assert_eq!(
        super::failure(&ApiError::Unavailable("offline".into())),
        "retry"
    );
}

// A fresh test process for each attempt also rebuilds the global PG pool and blob client.
#[tokio::test]
async fn postgres_workbook_preparation_survives_restart() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("set C4_TEST_PG=1 to run the workbook restart proof");
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    if let Ok(phase) = std::env::var(PHASE) {
        return attempt(&config.database, &phase).await;
    }
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?.get().await?;
    let database = format!(
        "workbook_restart_{}_{}",
        std::process::id(),
        chrono::Utc::now().timestamp_micros()
    );
    let scratch = std::env::temp_dir().join(&database);
    std::fs::create_dir(&scratch)?;
    admin
        .batch_execute(&format!("CREATE DATABASE {database}"))
        .await?;
    let run = || -> Result<()> {
        let test = std::thread::current()
            .name()
            .context("missing test name")?
            .to_owned();
        for phase in ["interrupted", "resumed"] {
            let status = Command::new(std::env::current_exe()?)
                .args(["--exact", &test, "--nocapture"])
                .env(
                    "LUMIERE_WORKBOOK_DRIVE_WEBHOOK_BASE",
                    "https://workbook.example.com",
                )
                .env(PHASE, phase)
                .env("PG_DATABASE", &database)
                .status()?;
            ensure!(status.success(), "{phase} workbook worker failed");
        }
        Ok(())
    };
    let result = run();
    let dropped = admin
        .batch_execute(&format!("DROP DATABASE {database} WITH (FORCE)"))
        .await;
    std::fs::remove_dir_all(scratch)?;
    dropped?;
    result
}

async fn membership_read(query: String) -> Json<Value> {
    // The test transport exposes only the company membership SQL used by source review.
    let rows = if query
        .starts_with("SELECT id, organization_id, company_id, is_active FROM user_organization")
    {
        json!([{"schema":{"elements":[{"name":{"some":"company_id"}}]},"rows":[[11]]}])
    } else {
        assert!(
            query.starts_with("SELECT role_id FROM user_organization")
                || query.starts_with("SELECT role_id, expires_at FROM user_role_assignment")
                || query.starts_with("SELECT id, name, permissions, is_active FROM role"),
            "unexpected native query {query}"
        );
        json!([{"schema":{"elements":[]},"rows":[]}])
    };
    Json(rows)
}

async fn attempt(database: &str, phase: &str) -> Result<()> {
    crate::install_rustls_crypto_provider();
    let db = pg_pool::required_pool()?.get().await?;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let mut config = test_config(None);
    config.stdb_host = format!("http://{}", listener.local_addr()?);
    config.document_blob_store = DocumentBlobStoreConfig::Local {
        root: std::env::temp_dir().join(database),
    };
    let app = Router::new().route("/v1/database/test-module/sql", post(membership_read));
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let state = Arc::new(AppState::new(config));
    let session = OrgSession {
        organization_id: 410,
        session: ApiSession {
            stdb_token: "operator-session".into(),
            identity_hex: ACTOR.into(),
            organization_id: Some(410),
            field_access: Some(FieldAccessContext {
                organization_id: 410,
                role_id: 1,
                role_name: "Administrator".into(),
                is_superuser: false,
                role_permissions: vec!["*:*".into()],
                identity_hex: ACTOR.into(),
                field_permissions: vec![],
                role_ids: vec![1],
                org_permissions: vec![],
            }),
        },
    };
    if phase == "interrupted" {
        db.batch_execute("CREATE SCHEMA lumiere_platform").await?;
        db.batch_execute(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/cold_tier/sales_workbooks_expand.sql"
        )))
        .await?;
        db.batch_execute(include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/src/cold_tier/sales_workbook_automation_expand.sql"
        )))
        .await?;
        db.execute("INSERT INTO lumiere_platform.sales_workbook (organization_id,company_id,id,name,row_key_column,mapping_json,revision,current_source_json)
            VALUES (410,11,$1,'Register','name','{\"name\":\"custom:register\",\"partner_id\":\"partner_id\"}',1,jsonb_build_object('sheetName','Orders','sourceSha256',repeat('0',64)))", &[&BOOK]).await?;
        db.execute("INSERT INTO lumiere_platform.sales_workbook_remote (organization_id,company_id,workbook_id,document_id,connection_id,external_id,bound_by,original_sha256,last_etag)
            VALUES(410,11,$1,20,30,'drive-file',$2,repeat('0',64),'original')", &[&BOOK,&ACTOR]).await?;
        db.execute("INSERT INTO lumiere_platform.sales_workbook_automation (organization_id,company_id,workbook_id,document_id,connection_id,external_id,granted_by,platform_user_id,next_check_at)
            VALUES (410,11,$1,20,30,'drive-file',$2,'operator', now()+interval '15 minutes')", &[&BOOK,&ACTOR]).await?;
        let token = "7".repeat(64);
        let digest = Sha256::digest(token.as_bytes()).to_vec();
        db.execute("INSERT INTO lumiere_platform.sales_workbook_remote_watch (channel_id,organization_id,company_id,workbook_id,document_id,connection_id,external_id,token_sha256,resource_id,expires_at)
            VALUES(repeat('5',32),410,11,$1,20,30,'drive-file',$2,'drive-resource',now()+interval '1 hour')", &[&BOOK, &digest]).await?;
        ensure!(db.query_opt(CLAIM, &[&"before-notice"]).await?.is_none());
        let callback = super::super::watch::router().with_state(state.clone());
        for _ in 0..2 {
            let notice = axum::http::Request::post("/documents/workbook-remote/notifications")
                .header("x-goog-channel-id", "5".repeat(32))
                .header("x-goog-channel-token", &token)
                .header("x-goog-resource-id", "drive-resource")
                .header("x-goog-resource-state", "update")
                .header("x-goog-message-number", "2")
                .body(axum::body::Body::empty())?;
            ensure!(
                callback.clone().oneshot(notice).await?.status()
                    == axum::http::StatusCode::NO_CONTENT
            );
        }
    } else {
        // The previous process committed the proposal and exited before FINISH. Advance only the lease clock.
        ensure!(db.query_opt(CLAIM, &[&"too-early"]).await?.is_none());
        db.execute("UPDATE lumiere_platform.sales_workbook_automation SET lease_until=now()-interval '1 second' WHERE lease_id='interrupted'",&[]).await?;
    }
    db.query_one(CLAIM, &[&phase]).await?;
    let pull = |company, revision, lease| {
        prepare_snapshot(
            &state,
            &session,
            company,
            BOOK,
            revision,
            20,
            "register.xlsx",
            FILE,
            lease,
        )
    };
    let prepared = pull(11, 1, Some(phase)).await?;
    let (outcome, proposal) = prepared_outcome(&prepared);
    ensure!(
        outcome == "prepared" && proposal.is_some(),
        "unexpected prepare response: {prepared}"
    );
    ensure!(
        prepared["proposal"]["rows"][0]["rowKey"] == "April order"
            && prepared["proposal"]["workbookReviewSha256"].is_string()
    );
    let changes = prepared["proposal"]["rows"][0]["changes"]
        .as_array()
        .context("missing field changes")?;
    ensure!(changes
        .iter()
        .any(|change| change["field"] == "custom:register" && change["after"] == "April order"));
    ensure!(changes
        .iter()
        .any(|change| change["field"] == "partner_id" && change["after"] == "42"));
    if phase == "resumed" {
        ensure!(
            db.execute(FINISH, &[&"interrupted", &outcome, &proposal])
                .await?
                == 0
        );
        ensure!(db.execute(FINISH, &[&phase, &outcome, &proposal]).await? == 1);
        ensure!(db.execute(WAKE, &[&"410", &"12", &BOOK]).await? == 0);
        ensure!(db.query_opt(CLAIM, &[&"unnecessary"]).await?.is_none());
        ensure!(matches!(
            pull(12, 1, None).await,
            Err(ApiError::Forbidden(_))
        ));
        ensure!(matches!(
            pull(11, 0, None).await,
            Err(ApiError::Conflict(_))
        ));
        ensure!(matches!(
            pull(11, 1, Some("interrupted")).await,
            Err(ApiError::Forbidden(_))
        ));
        let row = db.query_one("SELECT (SELECT count(*) FROM lumiere_platform.sales_workbook_proposal) AS proposals,
            (SELECT count(*) FROM lumiere_platform.sales_workbook_activity WHERE kind='review_prepared') AS notices,
            (SELECT count(*) FROM lumiere_platform.sales_workbook_activity WHERE kind='remote_change_reported') AS signals,
            (SELECT count(*) FROM lumiere_platform.sales_workbook_remote_review) AS publications,
            (SELECT revision FROM lumiere_platform.sales_workbook) AS revision,
            (SELECT receipt_json IS NULL FROM lumiere_platform.sales_workbook_proposal) AS unapproved,
            (SELECT proposal_id FROM lumiere_platform.sales_workbook_automation) AS saved", &[]).await?;
        ensure!(
            row.get::<_, i64>("proposals") == 1
                && row.get::<_, i64>("notices") == 1
                && row.get::<_, i64>("signals") == 1
                && row.get::<_, i64>("publications") == 0
                && row.get::<_, i32>("revision") == 1
                && row.get::<_, bool>("unapproved")
                && row.get::<_, Option<&str>>("saved") == proposal
        );
        db.execute(WAKE, &[&"410", &"11", &BOOK]).await?;
        db.query_one(CLAIM, &[&"permission-check"]).await?;
        db.execute(
            "UPDATE lumiere_platform.sales_workbook_remote SET document_id=21",
            &[],
        )
        .await?;
        ensure!(matches!(
            super::require_lease(&db, "410", "11", BOOK, ACTOR, "permission-check").await,
            Err(ApiError::Forbidden(_))
        ));
        db.execute(
            FINISH,
            &[&"permission-check", &"accessDenied", &None::<&str>],
        )
        .await?;
        ensure!(db.execute(WAKE, &[&"410", &"11", &BOOK]).await? == 0);
        ensure!(db.query_opt(CLAIM, &[&"revoked"]).await?.is_none());
        // Simulate the next approved baseline and verify the same bytes require no new review.
        let accepted =
            json!({"sheetName":"Orders","sourceSha256":hex::encode(Sha256::digest(FILE))});
        db.execute(
            "UPDATE lumiere_platform.sales_workbook SET current_source_json=$1,revision=2",
            &[&accepted],
        )
        .await?;
        ensure!(pull(11, 2, None).await?["status"] == "unchanged");
        ensure!(
            db.query_one(
                "SELECT count(*) FROM lumiere_platform.sales_workbook_proposal",
                &[]
            )
            .await?
            .get::<_, i64>(0)
                == 1
        );
    }
    server.abort();
    Ok(())
}
