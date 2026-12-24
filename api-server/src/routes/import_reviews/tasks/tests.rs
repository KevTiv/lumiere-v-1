use super::*;
use anyhow::{ensure, Result};

fn submission() -> Submission {
    Submission {
        company_id: 9001,
        request_id: "a".repeat(32),
        conversation_key: "conversation-one".into(),
        files: vec![SourceFile {
            file_name: "products.csv".into(),
            content_base64: STANDARD.encode(b"name,sale_price,cost_price\nEggs,600,400\n"),
        }],
        initial_mode: None,
        preparation: None,
    }
}

#[test]
fn exact_bytes_company_filename_and_conversation_bind_submission_identity() -> Result<()> {
    let mut body = submission();
    let (sources, initial) = decode_submission(&body)?;
    ensure!(sources[0].bytes == b"name,sale_price,cost_price\nEggs,600,400\n");
    ensure!(decode_submission(&body)?.1 == initial);
    body.initial_mode = Some(InitialMode::InspectOnly);
    let inspection = decode_submission(&body)?.1;
    ensure!(inspection != initial);
    body.initial_mode = Some(InitialMode::PrepareImport);
    let preparation = decode_submission(&body)?.1;
    ensure!(preparation != inspection);
    body.initial_mode = Some(InitialMode::AssessImport);
    let assessment = decode_submission(&body)?.1;
    ensure!(assessment != initial && assessment != inspection && assessment != preparation);
    body.preparation = Some(json!({"managedSelection":true}));
    ensure!(decode_submission(&body).is_err());
    body.preparation = None;
    body.initial_mode = None;
    body.company_id = 9002;
    ensure!(decode_submission(&body)?.1 != initial);
    body.company_id = 9001;
    body.files[0].file_name = "renamed.csv".into();
    ensure!(decode_submission(&body)?.1 != initial);
    body.files[0].file_name = "products.csv".into();
    body.conversation_key = "conversation-two".into();
    ensure!(decode_submission(&body)?.1 != initial);
    body.files[0].content_base64 = STANDARD.encode(b"changed bytes");
    ensure!(decode_submission(&body)?.1 != initial);
    Ok(())
}

#[test]
fn upload_validation_rejects_paths_invalid_encoding_and_limits() {
    for filename in ["../products.csv", "a\\b.csv", "file.txt", "a\n.csv"] {
        let mut body = submission();
        body.files[0].file_name = filename.into();
        assert!(decode_submission(&body).is_err());
    }
    let mut body = submission();
    body.files[0].content_base64 = "invalid!".into();
    assert!(decode_submission(&body).is_err());
    body.files[0].content_base64 = STANDARD.encode(vec![b'a'; MAX_FILE_BYTES + 1]);
    assert!(decode_submission(&body).is_err());
    body.files.clear();
    assert!(decode_submission(&body).is_err());
}

#[test]
fn saved_task_pagination_binds_actor_company_organization_and_conversation() -> Result<()> {
    let secret = b"bounded-import-test-cursor-secret";
    let scoped = StorageScope {
        organization: 42,
        company: 5,
        actor: "actor-one",
    };
    let claims = TaskCursor {
        aud: TASK_CURSOR_AUDIENCE.into(),
        exp: (chrono::Utc::now().timestamp() + 3600) as u64,
        organization: "42".into(),
        company: "5".into(),
        actor: "actor-one".into(),
        conversation: None,
        created_at: "2026-11-07 12:00:00+00".into(),
        request_id: "a".repeat(32),
    };
    let mut query = TaskQuery {
        company_id: 5,
        conversation_key: None,
        decision_id: None,
        cursor: Some(encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(secret),
        )?),
    };
    ensure!(task_cursor(secret, scoped, &query)?.is_some());
    for changed in [
        StorageScope {
            organization: 43,
            ..scoped
        },
        StorageScope {
            company: 6,
            ..scoped
        },
        StorageScope {
            actor: "actor-two",
            ..scoped
        },
    ] {
        ensure!(task_cursor(secret, changed, &query).is_err());
    }
    query.conversation_key = Some("different-conversation".into());
    ensure!(task_cursor(secret, scoped, &query).is_err());
    query.conversation_key = None;
    ensure!(task_cursor(b"different-signing-key", scoped, &query).is_err());
    query.cursor = Some("invalid-token".into());
    ensure!(task_cursor(secret, scoped, &query).is_err());
    query.cursor = None;
    ensure!(task_cursor(secret, scoped, &query)?.is_none());
    Ok(())
}

fn prepared(source: &Original) -> Result<Preparation> {
    Ok(serde_json::from_value(json!({"datasets":[{
        "format":"lumiere-import-review/v1","title":"Uploaded products","targetEntity":"product","sourceFile":source.file_name,
        "items":[{"key":"row-2","label":"Eggs","source":{"file":source.file_name,"row":2,"sha256":source.sha256},"issue":"Confirm product values","fields":[{"key":"name","label":"Name","kind":"text","sourceValue":"Eggs","required":true}],"proposed":{"name":"Eggs"}}]
    }],"warnings":[]}))?)
}

#[test]
fn prepared_reviews_must_reference_saved_original_hashes() -> Result<()> {
    let (sources, _) = decode_submission(&submission())?;
    let mut output = prepared(&sources[0])?;
    validate_preparation(&output, &sources, ProcessingMode::PrepareImport)?;
    ensure!(validate_preparation(&output, &sources, ProcessingMode::InspectOnly).is_err());
    output.datasets[0].items[0].source.sha256 = "b".repeat(64);
    ensure!(validate_preparation(&output, &sources, ProcessingMode::PrepareImport).is_err());
    Ok(())
}

#[test]
fn held_sources_preserve_the_manifest_without_inventing_review_rows() -> Result<()> {
    let (sources, _) = decode_submission(&submission())?;
    let mut held: Preparation = serde_json::from_value(json!({
        "datasets":[],"warnings":["The saved section headers changed."],
        "coverage":{"version":1,"complete":false,"files":[{"fileName":sources[0].file_name,"sourceSha256":sources[0].sha256,"byteCount":sources[0].bytes.len(),"status":"held","recordCount":null,"records":[],"error":"The saved section headers changed."}]},
        "preparationReceipt":{"version":1,"engineVersion":"lumiere-import-preparation/2","semantics":"deterministic_review_proposals","sourceFingerprint":"a".repeat(64),"optionsSha256":"b".repeat(64),"outputSha256":"c".repeat(64),"recipe":null}
    }))?;
    validate_preparation(&held, &sources, ProcessingMode::PrepareImport)?;
    if let Some(coverage) = held.coverage.as_mut() {
        coverage["files"][0]["sourceSha256"] = json!("d".repeat(64));
    }
    ensure!(validate_preparation(&held, &sources, ProcessingMode::PrepareImport).is_err());
    held.coverage = None;
    held.preparation_receipt = None;
    ensure!(validate_preparation(&held, &sources, ProcessingMode::PrepareImport).is_err());
    Ok(())
}

#[tokio::test]
async fn actual_preparation_worker_emits_valid_review_of_original_bytes() -> Result<()> {
    let body = submission();
    let (originals, _) = decode_submission(&body)?;
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../scripts/import-task-prepare.py"
    );
    let prepared =
        run_preparation_script(&body, script, ProcessingMode::PrepareImport, None).await?;
    validate_preparation(&prepared, &originals, ProcessingMode::PrepareImport)?;
    ensure!(prepared
        .datasets
        .iter()
        .any(|d| d.target_entity == "product"));
    ensure!(prepared
        .datasets
        .iter()
        .flat_map(|d| &d.items)
        .all(|item| item.source.sha256 == originals[0].sha256));
    let inspection =
        run_preparation_script(&body, script, ProcessingMode::InspectOnly, None).await?;
    validate_preparation(&inspection, &originals, ProcessingMode::InspectOnly)?;
    ensure!(inspection
        .datasets
        .iter()
        .all(|d| d.target_entity == "source_observation"));
    Ok(())
}

#[tokio::test]
async fn absent_worker_is_retryable_instead_of_a_terminal_source_failure() {
    let result = run_preparation_script(
        &submission(),
        "/missing-import-worker.py",
        ProcessingMode::PrepareImport,
        None,
    )
    .await;
    assert!(matches!(result, Err(ApiError::Unavailable(_))));
}

fn decision(id: char, revision: i32, option: &str, text: Option<&str>) -> DecisionBody {
    DecisionBody {
        company_id: 9001,
        decision_id: id.to_string().repeat(32),
        expected_revision: revision,
        option_id: option.into(),
        other_text: text.map(str::to_owned),
    }
}

#[test]
fn other_is_a_bounded_note_not_an_executable_processing_mode() {
    for text in [None, Some(" "), Some("\0invalid")] {
        assert!(validate_decision(&decision('b', 1, "other", text), 9001).is_err());
    }
    assert!(validate_decision(&decision('b', 1, "other", Some(&"界".repeat(2000))), 9001).is_ok());
    assert!(validate_decision(&decision('b', 1, "other", Some(&"界".repeat(2001))), 9001).is_err());
    assert!(validate_decision(
        &decision('b', 1, "prepare_import", Some("also execute this")),
        9001
    )
    .is_err());
    assert!(validate_decision(&decision('b', 1, "arbitrary_command", None), 9001).is_err());
}

#[tokio::test]
async fn postgres_tasks_keep_originals_replay_atomic_reviews_and_scope() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("skipping import task storage proof (set C4_TEST_PG=1)");
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let database = format!(
        "import_tasks_{}_{}",
        std::process::id(),
        chrono::Utc::now().timestamp_micros()
    );
    admin
        .get()
        .await?
        .batch_execute(&format!("CREATE DATABASE {database}"))
        .await?;
    config.database.clone_from(&database);
    let pool = pg_pool::build_pool(&config)?;
    let result = exercise(&pool).await;
    drop(pool);
    let cleanup = admin
        .get()
        .await?
        .batch_execute(&format!("DROP DATABASE {database} WITH (FORCE)"))
        .await;
    result?;
    cleanup?;
    Ok(())
}

async fn exercise(pool: &deadpool_postgres::Pool) -> Result<()> {
    {
        let client = pool.get().await?;
        client
            .batch_execute("CREATE SCHEMA lumiere_platform")
            .await?;
        client
            .batch_execute(include_str!("../../../cold_tier/import_review_expand.sql"))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_review_fields_expand.sql"
            ))
            .await?;
        client
            .batch_execute(include_str!("../../../cold_tier/import_tasks_expand.sql"))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_workflow_expand.sql"
            ))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_task_inspection_expand.sql"
            ))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_task_handoff_expand.sql"
            ))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_assessment_expand.sql"
            ))
            .await?;
        client
            .batch_execute(include_str!(
                "../../../cold_tier/import_product_vocabulary_expand.sql"
            ))
            .await?;
    }
    let scoped = StorageScope {
        organization: 8001,
        company: 9001,
        actor: "actor-one",
    };
    let body = submission();
    let (sources, hash) = decode_submission(&body)?;
    accept(pool, scoped, &body, &sources, &hash, None, true).await?;
    accept(pool, scoped, &body, &sources, &hash, None, true).await?;
    let task = read_task(pool, scoped, &body.request_id).await?;
    let initial_question = task["decision"].clone();
    ensure!(
        task["status"] == "awaiting_decision" && task["files"][0]["sha256"] == sources[0].sha256
    );
    ensure!(task["reviews"].as_array().is_some_and(Vec::is_empty));
    ensure!(
        task["decision"]["revision"] == 1
            && task["decision"]["status"] == "pending"
            && task["decisionReceipt"].is_null()
    );
    // Both recovery entry points leave originals untouched until an explicit
    // decision is recorded; even a direct finalize cannot bypass the gate.
    ensure!(prepare_saved(pool, scoped, &body, &sources).await?.0["status"] == "awaiting_decision");
    ensure!(resume_task(pool, scoped, &body.request_id).await?.0["status"] == "awaiting_decision");
    ensure!(matches!(
        finish(
            pool,
            scoped,
            &body.request_id,
            &prepared(&sources[0])?,
            ProcessingMode::PrepareImport,
            1,
        )
        .await,
        Err(ApiError::Conflict(_))
    ));
    for wrong_scope in [
        StorageScope {
            organization: 8002,
            ..scoped
        },
        StorageScope {
            company: 9002,
            ..scoped
        },
        StorageScope {
            actor: "actor-two",
            ..scoped
        },
    ] {
        ensure!(matches!(
            read_task(pool, wrong_scope, &body.request_id).await,
            Err(ApiError::NotFound(_))
        ));
    }
    let mut changed = submission();
    changed.files[0].content_base64 = STANDARD.encode(b"different bytes");
    let (different_sources, different_hash) = decode_submission(&changed)?;
    ensure!(matches!(
        accept(
            pool,
            scoped,
            &changed,
            &different_sources,
            &different_hash,
            None,
            true
        )
        .await,
        Err(ApiError::Conflict(_))
    ));
    let other_company = StorageScope {
        company: 9002,
        ..scoped
    };
    ensure!(matches!(
        accept(pool, other_company, &body, &sources, &hash, None, true).await,
        Err(ApiError::Conflict(_))
    ));

    let custom = decision(
        'b',
        1,
        "other",
        Some("Please check historical dates first."),
    );
    for wrong in [
        StorageScope {
            organization: 8002,
            ..scoped
        },
        StorageScope {
            company: 9002,
            ..scoped
        },
        StorageScope {
            actor: "actor-two",
            ..scoped
        },
    ] {
        ensure!(save_decision(pool, wrong, &body.request_id, &custom)
            .await
            .is_err());
    }
    let note = save_decision(pool, scoped, &body.request_id, &custom).await?;
    ensure!(note["revision"] == 2 && note["otherText"] == "Please check historical dates first.");
    ensure!(save_decision(pool, scoped, &body.request_id, &custom).await? == note);
    let pending = resume_task(pool, scoped, &body.request_id).await?.0;
    ensure!(
        pending["status"] == "awaiting_decision"
            && pending["decision"]["status"] == "pending"
            && pending["reviews"].as_array().is_some_and(Vec::is_empty)
    );
    let changed_note = decision('b', 1, "other", Some("Different instructions"));
    ensure!(matches!(
        save_decision(pool, scoped, &body.request_id, &changed_note).await,
        Err(ApiError::Conflict(_))
    ));
    let changed_revision = decision(
        'b',
        2,
        "other",
        Some("Please check historical dates first."),
    );
    ensure!(matches!(
        save_decision(pool, scoped, &body.request_id, &changed_revision).await,
        Err(ApiError::Conflict(_))
    ));
    let stale = decision('c', 1, "prepare_import", None);
    ensure!(matches!(
        save_decision(pool, scoped, &body.request_id, &stale).await,
        Err(ApiError::Conflict(_))
    ));
    let first = decision('c', 2, "prepare_import", None);
    let second = decision('d', 2, "prepare_import", None);
    let (first_result, second_result) = tokio::join!(
        save_decision(pool, scoped, &body.request_id, &first),
        save_decision(pool, scoped, &body.request_id, &second)
    );
    ensure!(matches!(
        (&first_result, &second_result),
        (Ok(_), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(_))
    ));
    let approved = read_task(pool, scoped, &body.request_id).await?;
    ensure!(
        approved["status"] == "saved"
            && approved["decision"]["status"] == "approved"
            && approved["decisionHistory"]
                .as_array()
                .is_some_and(|v| v.len() == 2)
    );
    // Replaying an earlier Other answer after approval uses its original
    // question snapshot and returns the exact receipt without reverting state.
    ensure!(save_decision(pool, scoped, &body.request_id, &custom).await? == note);
    ensure!(read_decision(pool, scoped, &body.request_id, &custom.decision_id).await? == note);
    ensure!(matches!(
        read_decision(
            pool,
            StorageScope {
                actor: "actor-two",
                ..scoped
            },
            &body.request_id,
            &custom.decision_id
        )
        .await,
        Err(ApiError::NotFound(_))
    ));
    ensure!(matches!(
        finish(
            pool,
            scoped,
            &body.request_id,
            &prepared(&sources[0])?,
            ProcessingMode::InspectOnly,
            3,
        )
        .await,
        Err(ApiError::Conflict(_))
    ));

    // Simultaneous retries can prepare twice, but commit one set of review rows.
    let output = prepared(&sources[0])?;
    validate_preparation(&output, &sources, ProcessingMode::PrepareImport)?;
    let (a, b) = tokio::join!(
        finish(
            pool,
            scoped,
            &body.request_id,
            &output,
            ProcessingMode::PrepareImport,
            3,
        ),
        finish(
            pool,
            scoped,
            &body.request_id,
            &output,
            ProcessingMode::PrepareImport,
            3,
        )
    );
    a?;
    b?;
    let task = read_task(pool, scoped, &body.request_id).await?;
    ensure!(
        task["status"] == "needs_review"
            && task["reviews"].as_array().is_some_and(|v| v.len() == 1)
    );
    ensure!(task["reviews"][0]["pending"] == 1);
    let client = pool.get().await?;
    let row = client
        .query_one(
            "SELECT original_bytes FROM lumiere_platform.import_task_source",
            &[],
        )
        .await?;
    ensure!(row.get::<_, Vec<u8>>(0) == sources[0].bytes);
    ensure!(client
        .execute(
            "UPDATE lumiere_platform.import_task_source SET original_bytes='changed'::bytea",
            &[]
        )
        .await
        .is_err());
    ensure!(client
        .execute(
            "UPDATE lumiere_platform.import_task_decision SET other_text='changed'",
            &[]
        )
        .await
        .is_err());
    let audit=client.query_one("SELECT question_json,request_sha256 FROM lumiere_platform.import_task_decision WHERE decision_id=$1",&[&custom.decision_id]).await?;
    ensure!(audit.get::<_, Value>("question_json") == initial_question);
    ensure!(audit.get::<_, String>("request_sha256") == hash);
    ensure!(client
        .execute(
            "UPDATE lumiere_platform.import_task SET approved_mode='inspect_only'",
            &[]
        )
        .await
        .is_err());
    ensure!(client
        .execute(
            "UPDATE lumiere_platform.import_task SET company_id=9002",
            &[]
        )
        .await
        .is_err());
    let count: i64 = client
        .query_one(
            "SELECT count(*) FROM lumiere_platform.import_review_item",
            &[],
        )
        .await?
        .get(0);
    ensure!(count == 1);
    drop(client);
    let mut inspection_body = submission();
    inspection_body.request_id = "e".repeat(32);
    inspection_body.initial_mode = Some(InitialMode::InspectOnly);
    let (inspection_sources, inspection_hash) = decode_submission(&inspection_body)?;
    let (a, b) = tokio::join!(
        accept(
            pool,
            scoped,
            &inspection_body,
            &inspection_sources,
            &inspection_hash,
            None,
            true
        ),
        accept(
            pool,
            scoped,
            &inspection_body,
            &inspection_sources,
            &inspection_hash,
            None,
            true
        ),
    );
    a?;
    b?;
    let repeated = read_task(pool, scoped, &inspection_body.request_id).await?;
    ensure!(
        repeated["status"] == "saved" && repeated["reviews"].as_array().is_some_and(Vec::is_empty)
    );
    ensure!(
        repeated["decision"]["revision"] == 2
            && repeated["decisionReceipt"]["optionId"] == "inspect_only"
    );
    ensure!(repeated["decisionHistory"]
        .as_array()
        .is_some_and(|history| history.len() == 1));
    ensure!(repeated["files"][0]["previousMatch"]["kind"] == "identical");
    ensure!(repeated["files"][0]["previousMatch"]["requestId"] == body.request_id);

    changed.request_id = "f".repeat(32);
    accept(
        pool,
        scoped,
        &changed,
        &different_sources,
        &different_hash,
        None,
        true,
    )
    .await?;
    let revision = read_task(pool, scoped, &changed.request_id).await?;
    ensure!(revision["files"][0]["previousMatch"]["kind"] == "same_name");
    ensure!(revision["files"][0]["previousMatch"]["sha256"] == sources[0].sha256);

    let unrelated_scope = StorageScope {
        actor: "actor-two",
        ..scoped
    };
    accept(
        pool,
        unrelated_scope,
        &changed,
        &different_sources,
        &different_hash,
        None,
        true,
    )
    .await?;
    let unrelated = read_task(pool, unrelated_scope, &changed.request_id).await?;
    ensure!(unrelated["files"][0]["previousMatch"].is_null());
    // The same decision identity cannot authorize another task, even when its
    // uploaded bytes are identical.
    ensure!(matches!(
        save_decision(pool, scoped, &inspection_body.request_id, &custom).await,
        Err(ApiError::Conflict(_))
    ));
    let promote = decision('f', 2, "prepare_import", None);
    ensure!(matches!(
        save_decision(pool, scoped, &inspection_body.request_id, &promote).await,
        Err(ApiError::Conflict(_))
    ));
    let mut inspection = prepared(&sources[0])?;
    inspection.datasets[0].target_entity = "source_observation".into();
    validate_preparation(&inspection, &sources, ProcessingMode::InspectOnly)?;
    finish(
        pool,
        scoped,
        &inspection_body.request_id,
        &inspection,
        ProcessingMode::InspectOnly,
        2,
    )
    .await?;
    let inspected = resume_task(pool, scoped, &inspection_body.request_id)
        .await?
        .0;
    ensure!(
        inspected["status"] == "inspection_ready"
            && inspected["reviews"][0]["targetEntity"] == "source_observation"
    );
    ensure!(pool.get().await?.execute(
        "UPDATE lumiere_platform.import_task SET approved_mode='prepare_import' WHERE request_id=$1",
        &[&inspection_body.request_id],
    ).await.is_err());
    let receipt = save_decision(pool, scoped, &inspection_body.request_id, &promote).await?;
    ensure!(receipt["revision"] == 3);
    ensure!(save_decision(pool, scoped, &inspection_body.request_id, &promote).await? == receipt);
    let promoted = read_task(pool, scoped, &inspection_body.request_id).await?;
    ensure!(
        promoted["status"] == "saved" && promoted["reviews"].as_array().is_some_and(Vec::is_empty)
    );
    ensure!(promoted["files"][0]["sha256"] == inspected["files"][0]["sha256"]);
    ensure!(promoted["inspection"]["coverage"] == inspected["coverage"]);
    ensure!(promoted["inspection"]["reviews"] == inspected["reviews"]);
    finish(
        pool,
        scoped,
        &inspection_body.request_id,
        &inspection,
        ProcessingMode::InspectOnly,
        2,
    )
    .await?;
    finish(
        pool,
        scoped,
        &inspection_body.request_id,
        &output,
        ProcessingMode::PrepareImport,
        3,
    )
    .await?;
    let prepared_task = read_task(pool, scoped, &inspection_body.request_id).await?;
    ensure!(
        prepared_task["status"] == "needs_review"
            && prepared_task["reviews"][0]["targetEntity"] == "product"
    );
    ensure!(prepared_task["inspection"] == promoted["inspection"]);
    // New tasks have new review decisions even when their bytes and preparation
    // match a previous task. Exact retries of that task keep its existing rows.
    let original_batch = task["reviews"][0]["id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("review id missing"))?
        .parse::<i64>()?;
    pool.get().await?.execute("UPDATE lumiere_platform.import_review_item SET state='confirmed',confirmed_fields='[\"name\"]'::jsonb WHERE batch_id=$1",&[&original_batch]).await?;
    let mut fresh = submission();
    fresh.request_id = "9".repeat(32);
    accept(pool, scoped, &fresh, &sources, &hash, None, true).await?;
    save_decision(
        pool,
        scoped,
        &fresh.request_id,
        &decision('9', 1, "prepare_import", None),
    )
    .await?;
    finish(
        pool,
        scoped,
        &fresh.request_id,
        &output,
        ProcessingMode::PrepareImport,
        2,
    )
    .await?;
    let fresh_task = read_task(pool, scoped, &fresh.request_id).await?;
    ensure!(fresh_task["reviews"][0]["id"] != task["reviews"][0]["id"]);
    ensure!(fresh_task["reviews"][0]["pending"] == 1 && fresh_task["reviews"][0]["confirmed"] == 0);
    ensure!(read_task(pool, scoped, &body.request_id).await?["reviews"][0]["confirmed"] == 1);
    exercise_handoff(pool, scoped).await?;
    exercise_managed_document_lookup(pool, scoped).await?;
    exercise_unattended_assessment(pool, scoped).await?;
    exercise_product_vocabulary(pool, scoped).await?;
    reviewed_source::tests::exercise_binding(pool, scoped).await?;
    Ok(())
}

async fn exercise_unattended_assessment(
    pool: &deadpool_postgres::Pool,
    scoped: StorageScope<'_>,
) -> Result<()> {
    let generation = PlacementGeneration::INITIAL;
    let placements = crate::organization_placement::ConfiguredPlacementResolver::new(
        "assessment-test",
        generation.get(),
        "assessment-test-pg",
    )?;
    // Neither legacy work awaiting a reply nor explicitly inspected work is
    // eligible for the unattended assessment worker.
    ensure!(!assessment::advance(pool, &placements).await?);
    let mut body = submission();
    body.request_id = "7".repeat(32);
    body.initial_mode = Some(InitialMode::AssessImport);
    let (sources, hash) = decode_submission(&body)?;
    for _ in 0..2 {
        accept(pool, scoped, &body, &sources, &hash, Some(generation), true).await?;
    }
    let saved = read_task(pool, scoped, &body.request_id).await?;
    ensure!(saved["status"] == "saved" && saved["backgroundPreparation"] == true);
    ensure!(saved["initialMode"] == "assess_import");
    ensure!(saved["decisionHistory"]
        .as_array()
        .is_some_and(|history| history.len() == 1));
    ensure!(saved["decisionReceipt"]["optionId"] == "prepare_import");

    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    tx.query_one(
        "SELECT request_id FROM lumiere_platform.import_task
         WHERE organization_id=$1::text::numeric AND actor_identity=$2 AND request_id=$3 FOR UPDATE",
        &[&scoped.organization.to_string(), &scoped.actor, &body.request_id],
    ).await?;
    ensure!(!assessment::advance(pool, &placements).await?);
    assessment::resume(pool, &placements, scoped, &body.request_id, generation).await?;
    ensure!(read_task(pool, scoped, &body.request_id).await?["status"] == "saved");
    tx.rollback().await?;
    drop(client);

    ensure!(assessment::advance(pool, &placements).await?);
    ensure!(!assessment::advance(pool, &placements).await?);
    let ready = read_task(pool, scoped, &body.request_id).await?;
    ensure!(ready["status"] == "needs_review" && ready["backgroundPreparation"] == false);
    ensure!(ready["preparationReceipt"].is_object());
    ensure!(ready["reviews"][0]["targetEntity"] == "product");
    ensure!(ready["reviews"][0]["pending"] == 1 && ready["reviews"][0]["confirmed"] == 0);
    assessment::resume(pool, &placements, scoped, &body.request_id, generation).await?;
    ensure!(read_task(pool, scoped, &body.request_id).await?["reviews"] == ready["reviews"]);

    body.request_id = "8".repeat(32);
    let (sources, hash) = decode_submission(&body)?;
    accept(
        pool,
        scoped,
        &body,
        &sources,
        &hash,
        Some(PlacementGeneration::new(2)?),
        true,
    )
    .await?;
    ensure!(assessment::advance(pool, &placements).await?);
    let fenced = read_task(pool, scoped, &body.request_id).await?;
    ensure!(fenced["status"] == "saved" && fenced["backgroundPreparation"] == false);
    ensure!(fenced["reviews"].as_array().is_some_and(Vec::is_empty));
    assessment::resume(pool, &placements, scoped, &body.request_id, generation).await?;
    ensure!(read_task(pool, scoped, &body.request_id).await?["status"] == "needs_review");
    Ok(())
}

async fn exercise_handoff(pool: &deadpool_postgres::Pool, clerk: StorageScope<'_>) -> Result<()> {
    let mut body = submission();
    body.request_id = "4".repeat(32);
    let (originals, hash) = decode_submission(&body)?;
    accept(pool, clerk, &body, &originals, &hash, None, false).await?;
    let owner = StorageScope {
        actor: "owner",
        ..clerk
    };
    let request = body.request_id.as_str();
    let grant = |recipient: Option<&str>, expected_revision| handoff::HandoffBody {
        company_id: clerk.company,
        recipient: recipient.map(str::to_owned),
        expected_revision,
    };
    let clerk_answer = decision('4', 1, "other", Some("Please verify the source"));
    let clerk_receipt = save_decision(pool, clerk, request, &clerk_answer).await?;
    let answer = decision('5', 2, "prepare_import", None);
    assert!(save_decision_as(pool, clerk, request, &answer, owner.actor)
        .await
        .is_err());
    assert_eq!(
        handoff::creator_for(pool, owner, request, true).await?,
        owner.actor
    );
    let first = handoff::save(pool, clerk, request, grant(Some(owner.actor), 0)).await?;
    assert!(matches!(
        accept(pool, owner, &body, &originals, &hash, None, true).await,
        Err(ApiError::Conflict(_))
    ));
    assert_eq!(
        handoff::save(pool, clerk, request, grant(Some(owner.actor), 0)).await?,
        first
    );
    assert_eq!(
        handoff::creator_for(pool, owner, request, true).await?,
        clerk.actor
    );
    assert_eq!(
        handoff::creator_for(pool, owner, request, false).await?,
        owner.actor
    );
    for other in [
        StorageScope {
            actor: "other",
            ..owner
        },
        StorageScope {
            company: clerk.company + 1,
            ..owner
        },
        StorageScope {
            organization: clerk.organization + 1,
            ..owner
        },
    ] {
        assert_eq!(
            handoff::creator_for(pool, other, request, true).await?,
            other.actor
        );
    }
    let receipt = save_decision_as(pool, clerk, request, &answer, owner.actor).await?;
    assert_eq!(receipt["actor"], owner.actor);
    assert_eq!(clerk_receipt["actor"], clerk.actor);
    let reloaded = read_task(pool, clerk, request).await?;
    assert_eq!(reloaded["decisionHistory"], json!([receipt, clerk_receipt]));
    handoff::save(pool, clerk, request, grant(None, 1)).await?;
    assert!(
        handoff::save(pool, clerk, request, grant(Some(owner.actor), 0))
            .await
            .is_err()
    );
    assert_eq!(
        handoff::creator_for(pool, owner, request, true).await?,
        owner.actor
    );
    assert!(save_decision_as(pool, clerk, request, &answer, owner.actor)
        .await
        .is_err());
    Ok(())
}

async fn exercise_managed_document_lookup(
    pool: &deadpool_postgres::Pool,
    scope: StorageScope<'_>,
) -> Result<()> {
    let (id, conversation) = managed_source::document_task_identity(scope.company, 60, 7);
    let mut range_task = submission();
    range_task.request_id = "d".repeat(32);
    let (originals, _) = decode_submission(&range_task)?;
    let checksum = originals[0].sha256.clone();
    let mut source = crate::spreadsheet::Source {
        document_id: "60".into(),
        version_id: "7".into(),
        checksum: checksum.clone(),
    };

    // Ordinary uploads of identical bytes carry no managed provenance.
    assert_eq!(
        managed_source::find_saved_document_task(pool, scope, &source, &conversation).await?,
        None
    );
    range_task.preparation = Some(json!({"version": 1, "files": [{
        "fileName": "products.csv",
        "sourceSha256": checksum,
        "managedSelection": {
            "documentId": "60", "versionId": "7", "current": false,
            "sheetName": "CSV", "firstRow": 1, "lastRow": 2,
            "firstColumn": 1, "lastColumn": 3
        }
    }]}));
    let (originals, hash) = decode_submission(&range_task)?;
    accept(pool, scope, &range_task, &originals, &hash, None, true).await?;
    assert_eq!(
        managed_source::find_saved_document_task(pool, scope, &source, &conversation).await?,
        Some(range_task.request_id)
    );
    for other in [
        StorageScope {
            actor: "other",
            ..scope
        },
        StorageScope {
            company: scope.company + 1,
            ..scope
        },
        StorageScope {
            organization: scope.organization + 1,
            ..scope
        },
    ] {
        assert_eq!(
            managed_source::find_saved_document_task(pool, other, &source, &conversation).await?,
            None
        );
    }
    for (document, version, hash) in [
        ("61", "7", checksum.clone()),
        ("60", "8", checksum.clone()),
        ("60", "7", "e".repeat(64)),
    ] {
        let (_, conversation) = managed_source::document_task_identity(
            scope.company,
            document.parse()?,
            version.parse()?,
        );
        source.document_id = document.into();
        source.version_id = version.into();
        source.checksum = hash;
        assert_eq!(
            managed_source::find_saved_document_task(pool, scope, &source, &conversation).await?,
            None
        );
    }

    let mut document_task = submission();
    document_task.request_id = id.clone();
    document_task.conversation_key = conversation.clone();
    let (originals, hash) = decode_submission(&document_task)?;
    accept(pool, scope, &document_task, &originals, &hash, None, true).await?;
    accept(pool, scope, &document_task, &originals, &hash, None, true).await?;
    source.checksum = checksum;
    assert_eq!(
        managed_source::find_saved_document_task(pool, scope, &source, &conversation).await?,
        Some(id.clone())
    );
    let saved = read_task(pool, scope, &id).await?;
    assert_eq!(
        saved["managedDocument"],
        json!({"documentId": "60", "versionId": "7"})
    );
    assert_eq!(saved["status"], "awaiting_decision");
    assert_eq!(saved["reviews"], json!([]));
    Ok(())
}

#[test]
fn document_import_identity_is_stable_and_scoped_to_company_and_exact_version() {
    let (request, conversation) = managed_source::document_task_identity(9001, 60, 7);
    assert!(valid_request_id(&request));
    assert_eq!(
        managed_source::document_task_identity(9001, 60, 7).0,
        request
    );
    for (company, document, version) in [(9002, 60, 7), (9001, 61, 7), (9001, 60, 8)] {
        assert_ne!(
            managed_source::document_task_identity(company, document, version).0,
            request
        );
    }
    assert_eq!(
        managed_source::document_reference(&conversation),
        Some(json!({"documentId": "60", "versionId": "7"}))
    );
    assert!(managed_source::document_reference("managed-document-v1:060:7").is_none());
    assert_eq!(
        managed_source::document_reference("reviewed-source-v1:9:60:7"),
        managed_source::document_reference(&conversation)
    );
    assert!(managed_source::document_reference("reviewed-source-v1:9:multiple").is_none());
}

#[test]
fn document_import_rejects_new_current_version_even_with_unchanged_bytes() {
    let checksum = "a".repeat(64);
    let mut source = crate::spreadsheet::Source {
        document_id: "60".into(),
        version_id: "7".into(),
        checksum: checksum.clone(),
    };
    assert!(managed_source::verify_document_version(&source, "60", "7", &checksum).is_ok());
    source.version_id = "8".into();
    assert!(matches!(
        managed_source::verify_document_version(&source, "60", "7", &checksum),
        Err(ApiError::Conflict(_))
    ));
    // Selecting the exact historical version remains distinct from accepting current.
    source.version_id = "7".into();
    assert!(managed_source::verify_document_version(&source, "60", "7", &checksum).is_ok());
}

async fn exercise_product_vocabulary(
    pool: &deadpool_postgres::Pool,
    scope: StorageScope<'_>,
) -> Result<()> {
    use super::super::product_vocabulary::{for_task, tests::publish_fixture};
    let mut body = submission();
    body.initial_mode = Some(InitialMode::PrepareImport);
    body.files[0] = SourceFile {
        file_name:"sales.csv".into(),
        content_base64:STANDARD.encode(b"shop,sale_date,product_label,sold_quantity,sale_unit_price,sale_amount,currency_code,sale_line_issuer,sale_line_reference,source_unit,internal_reference,barcode\nKIMIRONKO,2024-04-12,Poulet entier,2,10,20,RWF,register-1,0001,piece,CHICKEN,\n"),
    };
    let (sources, hash) = decode_submission(&body)?;
    let mut client = pool.get().await?;
    publish_fixture(pool, scope, false).await?;
    // Pre-vocabulary import retries and non-administrative tasks do not
    // silently acquire access to later published terms.
    ensure!(for_task(&**client, scope, &"a".repeat(32)).await?.is_none());
    body.request_id = "1".repeat(32);
    accept(pool, scope, &body, &sources, &hash, None, false).await?;
    ensure!(for_task(&**client, scope, &body.request_id)
        .await?
        .is_none());
    body.request_id = "2".repeat(32);
    accept(pool, scope, &body, &sources, &hash, None, true).await?;
    publish_fixture(pool, scope, true).await?;
    accept(pool, scope, &body, &sources, &hash, None, true).await?;
    let pinned = for_task(&**client, scope, &body.request_id).await?.unwrap();
    ensure!(pinned["revision"] == 1 && pinned["entries"][0]["sku"] == "CHICKEN");
    ensure!(for_task(
        &**client,
        StorageScope {
            actor: "other-actor",
            ..scope
        },
        &body.request_id
    )
    .await?
    .is_none());
    let task = resume_task(pool, scope, &body.request_id).await?.0;
    ensure!(task["status"] == "needs_review", "{task}");
    let batch = task["reviews"][0]["id"].as_str().unwrap().parse::<i64>()?;
    let item: Value = client
        .query_one(
            "SELECT source_json FROM lumiere_platform.import_review_item WHERE batch_id=$1",
            &[&batch],
        )
        .await?
        .get(0);
    ensure!(item["proposed"]["product_label"] == "Whole chicken");
    ensure!(
        item["productVocabulary"]
            == json!({"revision":1,"productId":"41","terms":["Poulet entier"]})
    );
    let tx = client.transaction().await?;
    super::super::module_backfill::exercise_revoked_product_term(
        &tx,
        scope,
        batch,
        super::super::product_vocabulary::tests::catalog(),
    )
    .await?;
    tx.commit().await?;
    ensure!(client.execute(
        "UPDATE lumiere_platform.import_task SET product_vocabulary_revision=NULL WHERE request_id=$1",
        &[&body.request_id],
    ).await.is_err());
    body.request_id = "3".repeat(32);
    accept(pool, scope, &body, &sources, &hash, None, true).await?;
    let active = for_task(&**client, scope, &body.request_id).await?.unwrap();
    ensure!(active["revision"] == 2 && active["entries"] == json!([]));
    Ok(())
}
