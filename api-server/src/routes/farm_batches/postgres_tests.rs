use super::*;
use anyhow::{ensure, Result};
use deadpool_postgres::Pool;

#[tokio::test]
async fn postgres_farm_events_replay_and_preserve_corrections() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("skipping farm batch storage proof (set C4_TEST_PG=1 to run)");
        return Ok(());
    }

    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let database = format!(
        "farm_core_{}_{}",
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

async fn exercise(pool: &Pool) -> Result<()> {
    let mut db = pool.get().await?;
    db.batch_execute("CREATE SCHEMA lumiere_platform").await?;
    db.batch_execute(include_str!("../../cold_tier/farm_batches_expand.sql"))
        .await?;
    db.batch_execute(include_str!("../../cold_tier/batch_workflows_expand.sql"))
        .await?;
    db.batch_execute(include_str!("../../cold_tier/job_automation_expand.sql"))
        .await?;
    db.batch_execute(include_str!("../../cold_tier/farm_native_links_expand.sql"))
        .await?;

    let local_date = NaiveDate::from_ymd_opt(2026, 2, 4).unwrap();
    let scope = FarmScope {
        organization: 42,
        company: 1,
        actor: "operator".into(),
        local_date,
    };
    let other = FarmScope {
        organization: scope.organization,
        company: 2,
        actor: scope.actor.clone(),
        local_date,
    };
    let input = serde_json::from_value(json!({
        "reference":"Flock-01","species":"Chicken","startDate":"2026-01-01","location":"House 1"
    }))?;
    let tx = db.transaction().await?;
    let batch = storage::create_batch(&tx, &scope, "create", &input, false, None).await?;
    ensure!(batch.revision == 1);
    ensure!(
        ensure_import_batch(&tx, &scope, "import-existing", &input)
            .await?
            .id
            == batch.id
    );
    ensure!(matches!(
        storage::read_batch(&tx, &other, batch.id).await,
        Err(ApiError::NotFound(_))
    ));

    let intake = serde_json::from_value(json!({
        "kind":"intake","businessDate":"2026-01-01","count":100
    }))?;
    let source = EventSource {
        file: "pilot.xlsx".into(),
        sha256: "0".repeat(64),
        sheet: Some("Intake".into()),
        row: 4,
        review_batch_id: 5,
        review_item_id: 6,
        revision: 3,
    };
    let saved = persist_event(
        &tx,
        &scope,
        batch.id,
        "intake",
        Some(1),
        &intake,
        Some(&source),
    )
    .await?;
    let replay = persist_event(&tx, &scope, batch.id, "intake", Some(1), &intake, None).await?;
    ensure!(replay.id == saved.id && replay.source == Some(source));
    ensure!(matches!(
        persist_event(&tx, &scope, batch.id, "stale", Some(1), &intake, None).await,
        Err(ApiError::Conflict(_))
    ));

    let processing = serde_json::from_value(json!({
        "kind":"processing","businessDate":"2026-01-03","count":80
    }))?;
    persist_event(&tx, &scope, batch.id, "process", Some(2), &processing, None).await?;
    let corrected = serde_json::from_value(json!({
        "kind":"intake","businessDate":"2026-01-01","count":99
    }))?;
    let revision = storage::correct_event(
        &tx,
        &scope,
        batch.id,
        saved.id,
        "correction",
        3,
        &corrected,
        "Paper ledger",
    )
    .await?;
    ensure!(revision.id == saved.id && revision.revision == 2);
    let original = find_event_by_request(&tx, &scope, batch.id, "intake")
        .await?
        .ok_or_else(|| anyhow::anyhow!("original receipt missing"))?;
    ensure!(original.revision == 1 && original.event == intake);
    let history = storage::event_history(&tx, &scope, batch.id, saved.id).await?;
    ensure!(history.len() == 2 && history[0]["reason"] == "Paper ledger");

    let other_batch = storage::create_batch(&tx, &other, "create", &input, false, None).await?;
    for (company, batch_id, journal_line, kind) in [
        ("1", batch.id, "11", "vendor_bill"),
        ("1", batch.id, "12", "expense_report"),
        ("2", other_batch.id, "13", "vendor_bill"),
    ] {
        tx.execute(
            "INSERT INTO lumiere_platform.farm_cost_link
             (organization_id,company_id,journal_line_id,batch_id,source,linked_by)
             VALUES (42,$1::text::numeric,$2::text::numeric,$3,$4,'operator')",
            &[&company, &journal_line, &batch_id, &json!({"kind": kind})],
        )
        .await?;
    }
    let visible_costs =
        native_links::read_cost_rows(&tx, &scope, batch.id, None, false, 10).await?;
    ensure!(visible_costs.len() == 1 && visible_costs[0].get::<_, &str>("journal_line_id") == "11");
    let all_costs = native_links::read_cost_rows(&tx, &scope, batch.id, None, true, 10).await?;
    ensure!(all_costs.len() == 2 && all_costs[0].get::<_, &str>("journal_line_id") == "12");
    ensure!(
        native_links::read_cost_rows(&tx, &other, batch.id, None, true, 10)
            .await?
            .is_empty()
    );
    tx.commit().await?;

    let (batches, cursor) = storage::list_batches(&db, &scope, local_date, i64::MAX, None).await?;
    ensure!(
        batches.len() == 1
            && batches[0]["revision"] == 4
            && batches[0]["liveHeadcount"] == 19
            && cursor.is_none()
    );
    exercise_workflows(&mut db, &scope, &other).await
}

async fn exercise_workflows(
    db: &mut deadpool_postgres::Client,
    scope: &FarmScope,
    other: &FarmScope,
) -> Result<()> {
    let tx = db.transaction().await?;
    let definition = |key: &str, replaces: Option<String>, first: &str| {
        serde_json::from_value(json!({
            "companyId":"1", "requestKey":key,"name":"Bakery","kind":"production","replaces":replaces,
            "steps":[{"name":first,"unit":""},{"name":"Bake","unit":"kg"}]
        }))
    };
    let id = workflows::save_definition(&tx, scope, definition("recipe", None, "Mix")?)
        .await?
        .to_string();
    ensure!(workflows::active(&tx, other).await?.is_empty());
    let input = serde_json::from_value(json!({
        "reference":"Bread-01","productName":"Bread","startDate":"2026-01-01","location":"Kitchen"
    }))?;
    ensure!(
        storage::create_batch(&tx, other, "create", &input, false, Some(&id))
            .await
            .is_err()
    );
    let batch = storage::create_batch(&tx, scope, "bread", &input, false, Some(&id)).await?;
    ensure!(batch.is_production());
    ensure!(batch.view(0)["productName"] == "Bread" && batch.view(0).get("species").is_none());
    ensure!(find_batch_by_reference(&tx, scope, "Bread-01")
        .await?
        .is_none());
    ensure!(ensure_import_batch(&tx, scope, "imp", &input)
        .await
        .is_err());
    let intake =
        serde_json::from_value(json!({"businessDate":"2026-01-02","kind":"intake","count":1}))?;
    ensure!(
        persist_event(&tx, scope, batch.id, "feed", Some(1), &intake, None)
            .await
            .is_err()
    );
    let replacement = workflows::save_definition(
        &tx,
        scope,
        definition("replace", Some(id.clone()), "Knead")?,
    )
    .await?;
    ensure!(
        workflows::save_definition(
            &tx,
            scope,
            definition("replace", Some(id.clone()), "Knead")?
        )
        .await?
            == replacement
    );
    ensure!(workflows::active(&tx, scope).await?[0]["steps"][0]["name"] == "Knead");
    let another = BatchInput {
        reference: "B2".into(),
        ..input.clone()
    };
    ensure!(
        storage::create_batch(&tx, scope, "new", &another, false, Some(&id))
            .await
            .is_err()
    );
    let retry = storage::create_batch(&tx, scope, "bread", &input, false, Some(&id)).await?;
    ensure!(retry.id == batch.id && retry.view(0)["workflow"]["steps"][0]["name"] == "Mix");
    let step = |key: &str, n: i32, rev: i32, date: &str, quantity: Option<&str>| {
        serde_json::from_value(json!({
            "companyId":"1","requestKey":key,"stepNumber":n,"expectedRevision":rev,"businessDate":date,"quantity":quantity
        }))
    };
    let first = step("s1", 1, 1, "2026-01-02", None)?;
    let last = step("s2", 2, 2, "2026-01-03", Some("12.345"))?;
    ensure!(workflows::record_step(&tx, other, batch.id, &first)
        .await
        .is_err());
    ensure!(workflows::record_step(
        &tx,
        scope,
        batch.id,
        &step("skip", 2, 1, "2026-01-01", Some("1"))?
    )
    .await
    .is_err());
    workflows::record_step(&tx, scope, batch.id, &first).await?;
    workflows::record_step(&tx, scope, batch.id, &first).await?;
    for invalid in [
        step("s1", 2, 2, "2026-01-03", Some("1"))?,
        step("stale", 2, 1, "2026-01-03", Some("1"))?,
        step("early", 2, 2, "2026-01-01", Some("1"))?,
        step("future", 2, 2, "2026-02-05", Some("1"))?,
        step("missing", 2, 2, "2026-01-03", None)?,
    ] {
        ensure!(workflows::record_step(&tx, scope, batch.id, &invalid)
            .await
            .is_err());
    }
    workflows::record_step(&tx, scope, batch.id, &last).await?;
    ensure!(
        workflows::history(&tx, scope, batch.id, date::parse("2026-01-02").unwrap())
            .await?
            .len()
            == 1
    );
    ensure!(
        workflows::history(&tx, scope, batch.id, scope.local_date).await?[1]["quantity"]
            == "12.345"
    );
    let (batches, _) = storage::list_batches(&tx, scope, scope.local_date, i64::MAX, None).await?;
    ensure!(
        batches[0]["completedSteps"] == 2
            && batches[0]["liveHeadcount"].is_null()
            && batches[0]["revision"] == 3
    );
    // A poultry workflow can progress alongside traditional event entry.
    let flock_setup = serde_json::from_value(json!({
        "companyId":"1", "requestKey":"flock-setup", "name":"Chickens","kind":"poultry",
        "steps":[{"name":"Place chicks","unit":""},{"name":"Process","unit":"kg"}]
    }))?;
    let poultry_id = workflows::save_definition(&tx, scope, flock_setup)
        .await?
        .to_string();
    let flock_input = serde_json::from_value(json!({
        "reference":"Flock-B","species":"Chicken","startDate":"2026-01-01","location":"House 2"
    }))?;
    let flock = storage::create_batch(
        &tx,
        scope,
        "flock-b",
        &flock_input,
        false,
        Some(&poultry_id),
    )
    .await?;
    workflows::record_step(&tx, scope, flock.id, &first).await?;
    persist_event(&tx, scope, flock.id, "intake", Some(2), &intake, None).await?;
    let (batches, _) = storage::list_batches(&tx, scope, scope.local_date, i64::MAX, None).await?;
    ensure!(batches[0]["completedSteps"] == 1 && batches[0]["liveHeadcount"] == 1);
    ensure!(find_batch_by_reference(&tx, scope, "Flock-B")
        .await?
        .is_some());
    let service = serde_json::from_value(json!({
        "companyId":"1", "requestKey":"service-setup","name":"Maintenance","kind":"service",
        "steps":[{"name":"Inspect","unit":"","team":"Repairs","fields":[
          {"kind":"text","label":"Unit"},{"kind":"number","label":"Temperature"},{"kind":"check","label":"Isolated"}]},
          {"name":"Release","unit":"","review":true}]
    }))?;
    let id = workflows::save_definition(&tx, scope, service)
        .await?
        .to_string();
    let service_input = BatchInput {
        reference: "Job-3".into(),
        species: "Inspection".into(),
        ..input.clone()
    };
    let job = storage::create_batch(&tx, scope, "job-3", &service_input, false, Some(&id)).await?;
    let report = |key: &str, values: Value, minutes: u32| {
        serde_json::from_value(json!({
            "companyId":"1", "requestKey":key,"stepNumber":1,"expectedRevision":1,
            "businessDate":"2026-01-03","details":{"values":values,"minutes":minutes}
        }))
    };
    for invalid in [
        report("missing", json!([]), 60)?,
        report("bad", json!(["A", "NaN", "true"]), 60)?,
        report("check", json!(["A", "-5.0", "false"]), 60)?,
        report("minutes", json!(["A", "-5.0", "true"]), 0)?,
    ] {
        ensure!(workflows::record_step(&tx, scope, job.id, &invalid)
            .await
            .is_err());
    }
    let inspection = report("inspect", json!(["A", "-5.0", "true"]), 60)?;
    workflows::record_step(&tx, scope, job.id, &inspection).await?;
    workflows::record_step(&tx, scope, job.id, &inspection).await?;
    ensure!(workflows::record_step(
        &tx,
        scope,
        job.id,
        &report("inspect", json!(["A", "-5.0", "true"]), 75)?
    )
    .await
    .is_err());
    ensure!(matches!(
        workflows::record_step(
            &tx,
            scope,
            job.id,
            &step("release", 2, 2, "2026-01-04", None)?
        )
        .await,
        Err(ApiError::Forbidden(_))
    ));
    let history = workflows::history(&tx, scope, job.id, scope.local_date).await?;
    ensure!(history[0]["details"]["minutes"] == 60 && history[0]["details"]["values"][1] == "-5.0");
    let summary = storage::job_summary(&tx, scope, scope.local_date).await?;
    ensure!(summary == json!({"open":2,"complete":1,"review":1,"minutes":"60"}));
    ensure!(storage::job_summary(&tx, other, scope.local_date).await?["open"] == 0);
    for (status, count) in [("open", 2), ("complete", 1), ("review", 1)] {
        let (jobs, _) =
            storage::list_batches(&tx, scope, scope.local_date, i64::MAX, Some(status)).await?;
        ensure!(jobs.len() == count);
    }
    // A service without a measured output can finish without a quantity.
    let simple = serde_json::from_value(json!({
        "companyId":"1", "requestKey":"simple-setup","name":"Visit","kind":"service",
        "steps":[{"name":"Visit","unit":""},{"name":"Report","unit":""}]
    }))?;
    let id = workflows::save_definition(&tx, scope, simple)
        .await?
        .to_string();
    let service_input = BatchInput {
        reference: "Job-4".into(),
        ..service_input
    };
    let visit =
        storage::create_batch(&tx, scope, "job-4", &service_input, false, Some(&id)).await?;
    workflows::record_step(&tx, scope, visit.id, &first).await?;
    workflows::record_step(
        &tx,
        scope,
        visit.id,
        &step("report", 2, 2, "2026-01-04", None)?,
    )
    .await?;
    ensure!(storage::job_summary(&tx, scope, scope.local_date).await?["complete"] == 2);
    let source = serde_json::from_value(json!({"source":"task","id":"9007199254740993"}))?;
    tx.execute(
        "UPDATE lumiere_platform.batch_step_completion SET details=$1 WHERE batch_id=$2",
        &[&json!({"record":source}), &visit.id],
    )
    .await?;
    let linked = native_links::job_records::related_jobs(&tx, scope, &source, true).await?;
    ensure!(linked.len() == 1 && linked[0]["reference"] == "Job-4");
    ensure!(
        native_links::job_records::related_jobs(&tx, other, &source, true)
            .await?
            .is_empty()
    );
    let wrong = serde_json::from_value(json!({"source":"sale","id":"9007199254740993"}))?;
    ensure!(
        native_links::job_records::related_jobs(&tx, scope, &wrong, true)
            .await?
            .is_empty()
    );
    native_links::automation::tests::exercise_delivery(&tx, scope, other).await?;
    tx.commit().await?;
    Ok(())
}
