use super::*;
use anyhow::{ensure, Result};

fn query() -> RowsQuery {
    serde_json::from_value(json!({"companyId":9001})).unwrap()
}

#[test]
fn ranges_have_no_recent_date_cap_and_unknown_dates_are_explicit() {
    let mut query = query();
    query.from = Some("1901-01-01".into());
    query.to_exclusive = Some("2099-01-01".into());
    assert_eq!(query.validate().unwrap(), 50);
    query.to_exclusive = Some("1901-01-01".into());
    assert!(query.validate().is_err());
    query.to_exclusive = Some("2022-02-29".into());
    assert!(query.validate().is_err());
    query.to_exclusive = None;
    query.date_mode = DateMode::Undated;
    assert!(query.validate().is_err());
    query.from = None;
    assert!(query.validate().is_ok());
    let original_filter = query.filter_key().unwrap();
    query.verified_only = true;
    assert_ne!(query.filter_key().unwrap(), original_filter);
    query.limit = Some(101);
    assert!(query.validate().is_err());
    assert!(
        serde_json::from_value::<RowsQuery>(json!({"companyId":9001,"organizationId":8002}))
            .is_err()
    );
    assert!(serde_json::from_value::<RowsQuery>(
        json!({"companyId":9001,"dateField":"created_at"})
    )
    .is_err());
}

#[test]
fn signed_cursor_rejects_tampering_cross_scope_filter_and_changed_inventory() {
    let scope = CursorScope {
        kind: "rows",
        organization: 8001,
        company: 9001,
        actor: "actor-one",
        placement: 3,
        filter: "all-dates",
        snapshot: "revision-one",
    };
    let cursor = scope.encode(42, b"private-test-signing-key").unwrap();
    assert_eq!(
        scope
            .after(Some(&cursor), b"private-test-signing-key")
            .unwrap(),
        42
    );
    assert!(scope.after(Some(&cursor), b"other-signing-key").is_err());
    for different in [
        CursorScope {
            company: 9002,
            ..scope
        },
        CursorScope {
            organization: 8002,
            ..scope
        },
        CursorScope {
            actor: "actor-two",
            ..scope
        },
        CursorScope {
            placement: 4,
            ..scope
        },
        CursorScope {
            filter: "1901-only",
            ..scope
        },
        CursorScope {
            kind: "coverage",
            ..scope
        },
    ] {
        assert!(matches!(
            different.after(Some(&cursor), b"private-test-signing-key"),
            Err(ApiError::BadRequest(_))
        ));
    }
    let changed = CursorScope {
        snapshot: "revision-two",
        ..scope
    };
    assert!(matches!(
        changed.after(Some(&cursor), b"private-test-signing-key"),
        Err(ApiError::Conflict(_))
    ));
    assert!(scope
        .after(Some(&format!("{cursor}a")), b"private-test-signing-key")
        .is_err());
}

#[test]
fn source_history_requires_unrestricted_administration_and_cannot_return_fake_empty_storage() {
    let mut access = stdb_auth::FieldAccessContext::default();
    access.role_permissions = vec!["import_job:read".into()];
    assert!(!full_administrator(&access));
    access.role_permissions = vec!["*:*".into()];
    assert!(full_administrator(&access));
    access.org_permissions.push(stdb_auth::ActionPermission {
        resource: "account_move".into(),
        action: "read".into(),
        allow: false,
    });
    assert!(!full_administrator(&access));
    assert!(matches!(
        storage_error("missing review table"),
        ApiError::Unavailable(_)
    ));
}

#[tokio::test]
async fn history_rechecks_authority_membership_fields_company_and_placement_after_read() {
    use axum::{
        http::{HeaderMap, StatusCode},
        response::IntoResponse,
        routing::post,
        Router,
    };
    use std::sync::atomic::{AtomicU8, Ordering};

    // 0=unchanged, 1=role revoked, 2=field restriction, 3=membership revoked,
    // 4=company removed, 5=profile inactive, 6=authority unavailable.
    let changed = Arc::new(AtomicU8::new(0));
    let observed = changed.clone();
    let router = Router::new().route("/v1/database/history-authority/sql", post(move |headers: HeaderMap, sql: String| {
        let changed = observed.clone();
        async move {
            let change = changed.load(Ordering::SeqCst);
            let token = headers.get("authorization").unwrap().to_str().unwrap();
            assert!(matches!(token,"Bearer history-actor-token"|"Bearer history-owner-token"));
            assert!(!sql.contains("import_review"), "the owner token reads authority only");
            if change == 6 { return (StatusCode::SERVICE_UNAVAILABLE,"authority unavailable").into_response(); }
            let rows = if sql.contains(" FROM user_profile ") {
                assert_eq!(token,"Bearer history-owner-token");
                vec![json!({"id":1,"identity":{"__identity__":format!("0x{}","ab".repeat(32))},"organization_id":8001,"is_active":change!=5,"is_superuser":false,"metadata":null})]
            } else if sql.contains(" FROM user_organization ") {
                if change == 3 {vec![]} else {vec![json!({"id":1,"organization_id":8001,"company_id":9001,"is_active":true,"role_id":1})]}
            } else if sql.contains(" FROM role ") {
                vec![json!({"id":1,"organization_id":8001,"name":"Administrator","permissions":if change==1 {vec!["import_job:read"]} else {vec!["*:*"]},"is_active":true})]
            } else if sql.contains(" FROM field_permission ") {
                if change==2 {vec![json!({"id":1,"organization_id":8001,"subject":null,"role_id":1,"resource":"expenses","action":"read","allowed_fields":["id"]})]} else {vec![]}
            } else if sql.contains(" FROM company ") {
                if change==4 {vec![]} else {vec![json!({"id":9001,"organization_id":8001,"is_parent":true,"is_active":true})]}
            } else if sql.contains(" FROM user_role_assignment ") || sql.contains(" FROM org_permission ") {vec![]}
            else {panic!("unexpected authority SQL: {sql}")};
            let projection=sql.strip_prefix("SELECT ").unwrap().split_once(" FROM ").unwrap().0;
            let columns:Vec<String>=if projection=="*" {rows.first().and_then(Value::as_object).map(|row|row.keys().cloned().collect()).unwrap_or_else(||vec!["id".into()])} else {projection.split(", ").map(str::to_owned).collect()};
            Json(json!([{"schema":{"elements":columns.iter().map(|column|json!({"name":{"some":column}})).collect::<Vec<_>>()},
                "rows":rows.iter().map(|row|columns.iter().map(|column|row.get(column).cloned().unwrap_or(Value::Null)).collect::<Vec<_>>()).collect::<Vec<_>>()}])).into_response()
        }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let mut config = crate::session::test_support::test_config(Some("history-owner-token"));
    config.stdb_host = format!("http://{address}");
    config.stdb_module = "history-authority".into();
    let mut state = AppState::new(config);
    let session = crate::session::ApiSession {
        stdb_token: "history-actor-token".into(),
        identity_hex: "ab".repeat(32),
        organization_id: Some(8001),
        field_access: Some(stdb_auth::FieldAccessContext {
            organization_id: 8001,
            identity_hex: "ab".repeat(32),
            role_id: 1,
            role_permissions: vec!["*:*".into()],
            ..Default::default()
        }),
    };
    let context = scope(&state, &session, 9001).await.unwrap();
    assert!(reauthorize(&state, &context, 9001).await.is_ok());
    for change in 1..=6 {
        changed.store(change, Ordering::SeqCst);
        assert!(
            reauthorize(&state, &context, 9001).await.is_err(),
            "revocation {change} leaked a source read"
        );
    }
    changed.store(0, Ordering::SeqCst);
    state.organization_placements =
        crate::organization_placement::ConfiguredPlacementResolver::new("new-cell", 2, "new-store")
            .unwrap();
    assert!(matches!(
        reauthorize(&state, &context, 9001).await,
        Err(ApiError::Conflict(_))
    ));
    server.abort();
}

#[tokio::test]
async fn postgres_history_coverage_and_pages_are_complete_scoped_and_snapshot_checked() -> Result<()>
{
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("skipping source history PostgreSQL proof (set C4_TEST_PG=1 to run)");
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let database = format!(
        "source_history_{}_{}",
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
    let result = exercise_history(&pool).await;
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

async fn add_item(
    client: &tokio_postgres::Client,
    batch: i64,
    key: &str,
    date: Option<Value>,
    legacy: Option<&str>,
    state: &str,
) -> Result<i64> {
    let mut source = json!({"key":key,"label":key,"issue":"Source evidence needs review",
        "source":{"file":"historic.csv","row":2,"sha256":"a".repeat(64)},
        "fields":[{"key":"amount","label":"Source amount","kind":"decimal","sourceValue":"12","required":false}],"proposed":{"amount":"12"}});
    if let Some(date) = date {
        source["businessDate"] = date;
    }
    if let Some(legacy) = legacy {
        source["fields"].as_array_mut().unwrap().push(json!({"key":"date","label":"Source date","kind":"date","sourceValue":legacy,"required":false}));
    }
    Ok(client.query_one("INSERT INTO lumiere_platform.import_review_item (organization_id,company_id,batch_id,source_key,source_json,proposed_json,state) VALUES (8001,9001,$1,$2,$3,'{}',$4) RETURNING id", &[&batch,&key,&source,&state]).await?.get(0))
}

async fn exercise_history(pool: &deadpool_postgres::Pool) -> Result<()> {
    let mut client = pool.get().await?;
    // Missing storage must fail closed; it is different from a verified empty company.
    let tx = client.transaction().await?;
    ensure!(matches!(
        snapshot(&tx, "8001", "9001").await,
        Err(ApiError::Unavailable(_))
    ));
    tx.rollback().await?;
    client
        .batch_execute("CREATE SCHEMA lumiere_platform")
        .await?;
    client
        .batch_execute(include_str!("../../cold_tier/import_review_expand.sql"))
        .await?;
    client
        .batch_execute(include_str!(
            "../../cold_tier/import_review_fields_expand.sql"
        ))
        .await?;
    let batch:i64 = client.query_one("INSERT INTO lumiere_platform.import_review_batch (organization_id,company_id,title,target_entity,source_file,source_sha256,created_by) VALUES (8001,9001,'Historic observations','source_observation','historic.csv',repeat('a',64),'actor-one') RETURNING id", &[]).await?.get(0);
    let oldest = add_item(
        &client,
        batch,
        "oldest",
        None,
        Some("1901-03-04"),
        "confirmed",
    )
    .await?;
    add_item(&client,batch,"month",Some(json!({"precision":"month","from":"2022-06-01","toExclusive":"2022-07-01","raw":"June 2022"})),None,"needs_review").await?;
    add_item(
        &client,
        batch,
        "year",
        Some(
            json!({"precision":"year","from":"2021-01-01","toExclusive":"2022-01-01","raw":"2021"}),
        ),
        None,
        "needs_review",
    )
    .await?;
    add_item(&client,batch,"interval",Some(json!({"precision":"interval","from":"2022-06-10","toExclusive":"2022-06-20","raw":"10–19 June"})),None,"needs_review").await?;
    add_item(&client, batch, "unknown", None, None, "needs_review").await?;
    let invalid = add_item(
        &client,
        batch,
        "invalid",
        None,
        Some("2022-02-31"),
        "excluded",
    )
    .await?;
    let cleared = add_item(
        &client,
        batch,
        "cleared",
        None,
        Some("2022-01-01"),
        "needs_review",
    )
    .await?;
    // The CSV review capture preserves the rejected cell but proposes null.
    // Clearing a valid original is different from retaining an invalid source.
    client.execute("UPDATE lumiere_platform.import_review_item SET proposed_json='{\"date\":null}' WHERE id=$1 OR id=$2", &[&invalid,&cleared]).await?;
    // Exceed the old detail endpoint's 1,000-row limit without synthesizing a total from a page.
    client.execute("INSERT INTO lumiere_platform.import_review_item (organization_id,company_id,batch_id,source_key,source_json,proposed_json) SELECT 8001,9001,$1,'extra-'||n,'{\"fields\":[],\"label\":\"Extra source\",\"source\":{\"file\":\"historic.csv\",\"row\":3}}','{}' FROM generate_series(1,1001) n", &[&batch]).await?;
    // Different company and organization must not contribute a row, count or date.
    client.batch_execute("INSERT INTO lumiere_platform.import_review_batch (organization_id,company_id,title,target_entity,source_file,source_sha256,created_by) VALUES (8001,9002,'Other company','source_observation','other.csv',repeat('b',64),'actor-two'),(8002,9001,'Other tenant','source_observation','other.csv',repeat('c',64),'actor-two')").await?;
    client.batch_execute("INSERT INTO lumiere_platform.import_review_item (organization_id,company_id,batch_id,source_key,source_json,proposed_json) SELECT organization_id,company_id,id,'other','{\"businessDate\":{\"precision\":\"day\",\"from\":\"1800-01-01\",\"toExclusive\":\"1800-01-02\"}}','{}' FROM lumiere_platform.import_review_batch WHERE company_id=9002 OR organization_id=8002").await?;
    client.batch_execute("INSERT INTO lumiere_platform.import_review_batch (organization_id,company_id,title,target_entity,source_file,source_sha256,created_by) SELECT 8001,9001,'Dataset '||n,'source_observation','extra.csv',lpad(n::text,64,'0'),'actor-one' FROM generate_series(1,105) n").await?;
    let tx = client
        .build_transaction()
        .isolation_level(IsolationLevel::RepeatableRead)
        .read_only(true)
        .start()
        .await?;
    let inventory = snapshot(&tx, "8001", "9001").await?;
    let coverage = coverage_data(&tx, "8001", "9001", 0, 100).await?;
    ensure!(coverage["totals"]["total"] == 1008);
    ensure!(coverage["totals"]["dated"] == 4);
    ensure!(coverage["totals"]["undated"] == 1003);
    ensure!(coverage["totals"]["invalid"] == 1);
    ensure!(coverage["totals"]["minDate"] == "1901-03-04");
    ensure!(coverage["totals"]["maxDate"] == "2022-06-30");
    ensure!(coverage["years"][0]["year"] == 1901);
    ensure!(coverage["bucketGranularity"] == "year" && coverage["months"] == json!([]));
    ensure!(coverage["aggregatesComplete"] == true);
    ensure!(coverage["complete"] == false && coverage["datasets"].as_array().unwrap().len() == 100);
    let after = coverage["after"].as_i64().unwrap();
    let next_datasets = coverage_data(&tx, "8001", "9001", after, 100).await?;
    ensure!(
        next_datasets["complete"] == true
            && next_datasets["datasets"].as_array().unwrap().len() == 6
    );
    ensure!(
        next_datasets["totals"] == coverage["totals"],
        "global coverage is never derived from a dataset page"
    );
    let empty = coverage_data(&tx, "8001", "9999", 0, 100).await?;
    ensure!(empty["totals"]["total"] == 0 && empty["totals"]["minDate"].is_null());
    let mut filters = query();
    filters.from = Some("1900-01-01".into());
    filters.to_exclusive = Some("1902-01-01".into());
    let (rows, next) = rows_data(&tx, "8001", "9001", &filters, 0, 50).await?;
    ensure!(rows.len() == 1 && next.is_none() && rows[0]["id"] == oldest.to_string());
    filters.from = Some("2022-06-15".into());
    filters.to_exclusive = Some("2022-06-16".into());
    let (rows, _) = rows_data(&tx, "8001", "9001", &filters, 0, 50).await?;
    ensure!(
        rows.len() == 2,
        "month and interval overlap the selected day without pretending to be exact-day events"
    );
    ensure!(rows[0]["businessDate"]["precision"] == "month");
    filters = query();
    filters.date_mode = DateMode::Invalid;
    let (rows, _) = rows_data(&tx, "8001", "9001", &filters, 0, 50).await?;
    ensure!(rows.len() == 1 && rows[0]["businessDate"]["raw"] == "2022-02-31");
    filters.date_mode = DateMode::Undated;
    let (unknown_rows, _) = rows_data(&tx, "8001", "9001", &filters, 0, 50).await?;
    let cleared_row = unknown_rows
        .iter()
        .find(|row| row["id"] == cleared.to_string())
        .unwrap();
    ensure!(
        cleared_row["businessDate"]["from"].is_null()
            && cleared_row["businessDate"]["raw"] == "2022-01-01"
    );
    filters = query();
    let (first, next) = rows_data(&tx, "8001", "9001", &filters, 0, 2).await?;
    ensure!(first.len() == 2 && next.is_some());
    let (second, _) = rows_data(&tx, "8001", "9001", &filters, next.unwrap(), 2).await?;
    ensure!(
        second.len() == 2
            && !first
                .iter()
                .any(|left| second.iter().any(|right| left["id"] == right["id"]))
    );
    let (other, _) = rows_data(&tx, "8001", "9002", &filters, 0, 50).await?;
    ensure!(other.len() == 1 && other[0]["businessDate"]["from"] == "1800-01-01");
    filters.batch_id = Some(batch);
    ensure!(matches!(
        rows_data(&tx, "8001", "9002", &filters, 0, 50).await,
        Err(ApiError::NotFound(_))
    ));
    let mut exact = query();
    exact.batch_id = Some(batch);
    exact.row_id = Some(oldest);
    let (matched, next) = rows_data(&tx, "8001", "9001", &exact, 0, 50).await?;
    ensure!(matched.len() == 1 && matched[0]["id"] == oldest.to_string() && next.is_none());
    exact.view = Some(HistoryView::Reports);
    exact.search = Some("historic.csv".into());
    let (matched, _) = rows_data(&tx, "8001", "9001", &exact, 0, 50).await?;
    ensure!(matched.len() == 1);
    exact.view = Some(HistoryView::Sales);
    let (matched, _) = rows_data(&tx, "8001", "9001", &exact, 0, 50).await?;
    ensure!(matched.is_empty());
    let concurrent = pool.get().await?;
    concurrent
        .execute(
            "UPDATE lumiere_platform.import_review_item SET revision=revision+1 WHERE id=$1",
            &[&oldest],
        )
        .await?;
    ensure!(
        snapshot(&tx, "8001", "9001").await? == inventory,
        "each response reads one repeatable storage snapshot"
    );
    tx.commit().await?;
    client.execute("UPDATE lumiere_platform.import_review_item SET proposed_json='{\"date\":\"2020-01-01\"}',revision=revision+1 WHERE id=$1", &[&invalid]).await?;
    let tx = client.transaction().await?;
    ensure!(
        snapshot(&tx, "8001", "9001").await? != inventory,
        "a correction invalidates the continuation snapshot"
    );
    let mut corrected = query();
    corrected.from = Some("2020-01-01".into());
    corrected.to_exclusive = Some("2020-01-02".into());
    let (corrected_rows, _) = rows_data(&tx, "8001", "9001", &corrected, 0, 50).await?;
    ensure!(
        corrected_rows.len() == 1
            && corrected_rows[0]["businessDate"]["from"] == "2020-01-01"
            && corrected_rows[0]["businessDate"]["raw"] == "2022-02-31"
    );
    tx.rollback().await?;
    exercise_confirmed_facts(&client, pool, batch, oldest, invalid).await?;
    exercise_module_history(&client, pool, batch).await?;
    exercise_import_progress(&client, pool, batch).await?;
    exercise_shop_records(&client, pool, batch).await?;
    Ok(())
}

/// Overview figures read every usable shop fact once, never excluded or held rows,
/// and refuse to answer rather than return a partial set.
async fn exercise_shop_records(
    client: &tokio_postgres::Client,
    pool: &deadpool_postgres::Pool,
    batch: i64,
) -> Result<()> {
    use super::super::shop_records::records_data;
    let momo = json!({"observation_kind":"settlement_note","source_text_1":"MOMO HQ | 500","shop":"ZINIA",
        "period_start":"2024-05-01","period_end":"2024-05-01","amount":"500","reported_method":"mobile_money"});
    let mut held = momo.clone();
    held["business_interpretation"] = json!("HELD: figure is in the wrong column");
    let mut blank = momo.clone();
    blank["amount"] = Value::Null;
    for (key, state, facts) in [
        ("shop-momo", "needs_review", momo.clone()),
        ("shop-excluded", "excluded", momo),
        ("shop-held", "needs_review", held),
        ("shop-blank", "needs_review", blank),
        (
            "shop-balance",
            "confirmed",
            json!({"balance_kind":"Customer","party_name":"HOTEL","as_of":"2023-01-14","amount":"900"}),
        ),
        (
            "shop-customer",
            "confirmed",
            json!({"customer_name":"HOTEL","period_start":"2022-06-13","period_end":"2022-06-18","amount":"70"}),
        ),
    ] {
        let id = add_item(client, batch, key, None, None, state).await?;
        client
            .execute(
                "UPDATE lumiere_platform.import_review_item SET proposed_json=$2 WHERE id=$1",
                &[&id, &facts],
            )
            .await?;
    }
    let mut reader = pool.get().await?;
    let tx = reader.transaction().await?;
    let value = records_data(&tx, "8001", "9001", 100).await?;
    ensure!(value["records"].as_array().unwrap().len() == 1);
    ensure!(value["records"][0]["label"] == "MOMO HQ | 500");
    ensure!(value["records"][0]["confirmed"] == false);
    ensure!(value["balances"].as_array().unwrap().len() == 1);
    ensure!(value["balances"][0]["party"] == "HOTEL");
    ensure!(value["customerSales"].as_array().unwrap().len() == 1);
    let other = records_data(&tx, "8001", "9002", 100).await?;
    ensure!(other["records"] == json!([]) && other["balances"] == json!([]));
    ensure!(matches!(
        records_data(&tx, "8001", "9001", 2).await,
        Err(ApiError::Unavailable(_))
    ));
    Ok(())
}

/// Every import path that saves a result for a row counts it once. Stopped rows and
/// rows sent without a saved result stay separate; released claims are not reported.
async fn exercise_import_progress(
    client: &tokio_postgres::Client,
    pool: &deadpool_postgres::Pool,
    batch: i64,
) -> Result<()> {
    for sql in [
        include_str!("../../cold_tier/import_tasks_expand.sql"),
        include_str!("../../cold_tier/import_workflow_expand.sql"),
        include_str!("../../cold_tier/import_durable_runs_expand.sql"),
        include_str!("../../cold_tier/import_native_requests_expand.sql"),
        include_str!("../../cold_tier/module_backfill_expand.sql"),
        include_str!("../../cold_tier/module_backfill_matches_expand.sql"),
        include_str!("../../cold_tier/import_changesets_expand.sql"),
        include_str!("../../cold_tier/import_changeset_operations_expand.sql"),
    ] {
        client.batch_execute(sql).await?;
    }
    let mut items = Vec::new();
    for key in ["done", "stopped", "queued", "drafted", "released"] {
        items.push(add_item(client, batch, key, None, None, "confirmed").await?);
    }
    let task = "d".repeat(32);
    client.execute("INSERT INTO lumiere_platform.import_task (organization_id,company_id,actor_identity,request_id,conversation_key,request_sha256,state,approved_mode,decision_request) VALUES (8001,9001,'actor-one',$1,'conversation',repeat('c',64),'needs_review','prepare_import','{}')", &[&task]).await?;
    let run = "e".repeat(64);
    client.execute("INSERT INTO lumiere_platform.import_run (id,organization_id,company_id,creator_identity,task_id,approved_by,platform_user_id,adapter,config,source_rows) VALUES ($1,8001,9001,'actor-one',$2,'actor-one','user','shop_sales','{}','[]')", &[&run, &task]).await?;
    for (ordinal, (ids, status, verified)) in [
        (vec![items[0], items[1]], "partial", vec![items[0]]),
        (vec![items[2]], "queued", vec![]),
    ]
    .into_iter()
    .enumerate()
    {
        let sources = json!(ids
            .iter()
            .map(
                |id: &i64| json!({"batchId":batch.to_string(),"itemId":id.to_string(),"revision":1})
            )
            .collect::<Vec<_>>());
        client.execute("INSERT INTO lumiere_platform.import_run_chunk (id,run_id,ordinal,source_rows,status,verified_item_ids) VALUES ($1,$2,$3,$4,$5,$6)", &[&format!("{ordinal:032}"), &run, &(ordinal as i32), &sources, &status, &verified]).await?;
        client.execute("INSERT INTO lumiere_platform.import_run_source_claim (organization_id,company_id,creator_identity,task_id,adapter,item_id,run_id) SELECT 8001,9001,'actor-one',$1,'shop_sales',item,$2 FROM unnest($3::bigint[]) item", &[&task, &run, &ids]).await?;
    }
    for (item, state, key) in [(items[3], "verified", "1"), (items[4], "blocked", "2")] {
        let proposal: i64 = client.query_one("INSERT INTO lumiere_platform.import_workflow_proposal (organization_id,company_id,actor_identity,task_request_id,request_key,request_sha256,proposal_sha256,definition_json,state,execution_json) VALUES (8001,9001,'actor-one',$1,repeat($2,32),repeat($2,64),repeat($2,64),'{}',$3,'{}') RETURNING id", &[&task, &key, &state]).await?.get(0);
        client.execute("INSERT INTO lumiere_platform.import_workflow_source_claim (organization_id,company_id,effect_kind,source_key,proposal_id,item_id,source_revision,posting_date,business_date_from,business_date_to,amount,currency_id,released_at) VALUES (8001,9001,'expense',repeat($1,64),$2,$3,1,'2022-01-01','2022-01-01','2022-01-02',1,1,CASE WHEN $4 THEN now() END)", &[&key, &proposal, &item, &(state == "blocked")]).await?;
    }
    exercise_other_import_paths(client, batch, &task, items[0]).await?;
    let mut other = pool.get().await?;
    let tx = other.transaction().await?;
    // Imported: the verified run and proposal rows, then record, match, observation,
    // expense link and amendment. Pending: the queued run row and the CSV request without a result.
    ensure!(
        import_progress(&tx, "8001", "9001").await?
            == json!({"imported":7,"blocked":1,"pending":2,
                "datasets":[{"id":batch.to_string(),"imported":7,"blocked":1,"pending":2}]})
    );
    ensure!(
        import_progress(&tx, "8001", "9002").await?
            == json!({"imported":0,"blocked":0,"pending":0,"datasets":[]})
    );
    tx.rollback().await?;
    Ok(())
}

async fn exercise_other_import_paths(
    client: &tokio_postgres::Client,
    batch: i64,
    task: &str,
    imported: i64,
) -> Result<()> {
    let mut items = Vec::new();
    for key in [
        "recorded", "matched", "observed", "sent", "linked", "amended",
    ] {
        items.push(add_item(client, batch, key, None, None, "confirmed").await?);
    }
    let record: i64 = client.query_one("INSERT INTO lumiere_platform.module_backfill_record (organization_id,company_id,module,batch_id,item_id,source_revision,source_sha256,source_row,source_file,period_start,period_end,facts,created_by) VALUES (8001,9001,'sales',$1,$2,1,repeat('a',64),2,'historic.csv','2022-01-01','2022-01-01','{}','actor-one') RETURNING id", &[&batch, &items[0]]).await?.get(0);
    client.execute("INSERT INTO lumiere_platform.module_backfill_review_match (organization_id,company_id,batch_id,item_id,source_revision,record_id) VALUES (8001,9001,$1,$2,1,$3)", &[&batch, &items[1], &record]).await?;
    client.execute("INSERT INTO lumiere_platform.import_changeset_revision (organization_id,company_id,actor_identity,request_id,revision,schema_version,policy_version,producer,proposal,baselines) VALUES (8001,9001,'actor-one',$1,repeat('a',64),1,1,'erp','{}','[]')", &[&task]).await?;
    client.execute("INSERT INTO lumiere_platform.import_changeset_approval (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision) VALUES (8001,9001,'actor-one',$1,repeat('a',64),repeat('b',64),'actor-one',1)", &[&task]).await?;
    for (operation, kind) in [
        ("1", "period_sale"),
        ("2", "expense_link"),
        ("3", "draft_amendment"),
    ] {
        client.execute("INSERT INTO lumiere_platform.import_changeset_receipt (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision,executor,request_key,operation_id,target_id,readback,verified_at,operation_type) VALUES (8001,9001,'actor-one',$1,repeat('a',64),repeat('b',64),'actor-one',1,'actor-one',$2,repeat($2,64),'1',repeat('c',64),now(),$3)", &[&task, &operation, &kind]).await?;
    }
    client.execute("INSERT INTO lumiere_platform.import_changeset_observation (organization_id,company_id,operation_id,group_id,source_key,batch_id,item_id,source_revision,adapter,start_day,end_exclusive,facts) VALUES (8001,9001,repeat('1',64),repeat('d',64),repeat('e',64),$1,$2,1,'period_sale','2022-01-01','2022-01-08','{}')", &[&batch, &items[2]]).await?;
    // Expense links keep the row under `origin`; amendments keep it on the source itself.
    for (operation, kind, source) in [
        (
            "2",
            "expense_link",
            json!({"origin":{"itemId":items[4].to_string()}}),
        ),
        (
            "3",
            "draft_amendment",
            json!({"itemId":items[5].to_string()}),
        ),
    ] {
        client.execute("INSERT INTO lumiere_platform.import_changeset_finance (organization_id,company_id,operation_id,group_id,kind,journal_entry_id,source_key,evidence,readback) VALUES (8001,9001,repeat($1,64),repeat('d',64),$2,$1::text::numeric,repeat($1,64),$3,'{}')", &[&operation, &kind, &json!({"sources":[source]})]).await?;
    }
    // The second row already has a verified run, so its request adds nothing.
    let rows = json!([{"itemId":items[3].to_string()},{"itemId":imported.to_string()}]);
    client.execute("INSERT INTO lumiere_platform.import_task_native_request (organization_id,company_id,actor_identity,task_request_id,native_request_id,entity,content_sha256,review_rows) VALUES (8001,9001,'actor-one',$1,repeat('9',32),'product',repeat('a',64),$2)", &[&task, &rows]).await?;
    Ok(())
}

/// Confirmation is filtered before pagination, including after long unreviewed runs.
async fn exercise_confirmed_facts(
    client: &tokio_postgres::Client,
    pool: &deadpool_postgres::Pool,
    batch: i64,
    oldest: i64,
    excluded: i64,
) -> Result<()> {
    let mut expected = vec![oldest.to_string()];
    for key in ["as_of", "count_date", "source_count_date", "balance_date"] {
        let source = json!({"key":key,"label":"Dated snapshot","source":{"file":"historic.csv","row":7},
            "fields":[{"key":key,"label":"Snapshot date","kind":"date","sourceValue":"2022-10-05","required":false}]});
        let id: i64 = client
            .query_one(
                "INSERT INTO lumiere_platform.import_review_item (organization_id,company_id,batch_id,source_key,source_json,proposed_json,state) VALUES (8001,9001,$1,$2,$3,'{}','confirmed') RETURNING id",
                &[&batch, &key, &source],
            )
            .await?
            .get(0);
        expected.push(id.to_string());
    }
    let partial = add_item(client, batch, "partial", None, None, "needs_review").await?;
    client.execute("UPDATE lumiere_platform.import_review_item SET confirmed_fields='[\"amount\"]' WHERE id=$1 OR id=$2", &[&partial,&excluded]).await?;
    expected.push(partial.to_string());
    let mut connection = pool.get().await?;
    let tx = connection.transaction().await?;
    let mut filters = query();
    filters.verified_only = true;
    let mut cursor = 0;
    let mut actual = Vec::new();
    loop {
        let (rows, next) = rows_data(&tx, "8001", "9001", &filters, cursor, 1).await?;
        ensure!(rows.len() == 1);
        let row = &rows[0];
        actual.push(row["id"].as_str().unwrap().to_owned());
        ensure!(row["state"] != "excluded");
        if row["id"] == partial.to_string() {
            ensure!(row["state"] == "needs_review" && row["confirmedFields"] == json!(["amount"]));
        } else if row["id"] != oldest.to_string() {
            ensure!(row["businessDate"]["from"] == "2022-10-05");
        }
        match next {
            Some(after) => cursor = after,
            None => break,
        }
    }
    ensure!(actual == expected);
    let (other, _) = rows_data(&tx, "8002", "9001", &filters, 0, 50).await?;
    ensure!(other.is_empty(), "confirmation cannot cross tenant scope");
    tx.rollback().await?;
    Ok(())
}

async fn exercise_module_history(
    client: &tokio_postgres::Client,
    pool: &deadpool_postgres::Pool,
    batch: i64,
) -> Result<()> {
    let sale = add_item(client, batch, "sale", None, Some("2024-04-09"), "confirmed").await?;
    let held = add_item(
        client,
        batch,
        "held-sale",
        None,
        Some("2024-04-09"),
        "needs_review",
    )
    .await?;
    let expense = add_item(
        client,
        batch,
        "expense",
        None,
        Some("2024-04-09"),
        "confirmed",
    )
    .await?;
    let sale_values = json!({"product":"Whole chicken","shop":"Kicukiro","quantity":"9.555","unit_price":"3800","amount":"36309"});
    let expense_values = json!({"observation_kind":"expense","shop":"Kicukiro","amount":"600"});
    for (id, values) in [
        (sale, &sale_values),
        (held, &sale_values),
        (expense, &expense_values),
    ] {
        client
            .execute(
                "UPDATE lumiere_platform.import_review_item SET proposed_json=$2 WHERE id=$1",
                &[&id, values],
            )
            .await?;
    }
    let mut connection = pool.get().await?;
    let tx = connection.transaction().await?;
    let mut filters = query();
    filters.view = Some(HistoryView::Sales);
    filters.search = Some("kicukiro".into());
    filters.from = Some("2024-04-09".into());
    filters.to_exclusive = Some("2024-04-10".into());
    let (sales, next) = rows_data(&tx, "8001", "9001", &filters, 0, 1).await?;
    ensure!(sales.len() == 1 && next.is_none());
    ensure!(sales[0]["id"] == sale.to_string() && sales[0]["values"]["amount"] == "36309");
    filters.view = Some(HistoryView::Expenses);
    let (expenses, _) = rows_data(&tx, "8001", "9001", &filters, 0, 50).await?;
    ensure!(expenses.len() == 1 && expenses[0]["id"] == expense.to_string());
    let (other, _) = rows_data(&tx, "8001", "9002", &filters, 0, 50).await?;
    ensure!(other.is_empty());
    tx.rollback().await?;
    Ok(())
}
