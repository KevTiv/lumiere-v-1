use super::*;
use anyhow::{ensure, Result};

#[tokio::test]
async fn postgres_review_writes_are_scoped_idempotent_and_revision_checked() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        eprintln!("skipping review storage proof (set C4_TEST_PG=1 to run)");
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let database = format!(
        "import_review_{}_{}",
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
    pool.get()
        .await?
        .batch_execute("CREATE SCHEMA lumiere_platform")
        .await?;
    pool.get()
        .await?
        .batch_execute(include_str!("../../cold_tier/import_review_expand.sql"))
        .await?;
    pool.get()
        .await?
        .batch_execute(include_str!(
            "../../cold_tier/import_review_fields_expand.sql"
        ))
        .await?;
    let scoped = StorageScope {
        organization: 8001,
        company: 9001,
        actor: "actor-one",
    };
    let dataset: Dataset = serde_json::from_value(
        json!({"format":"lumiere-import-review/v1","title":"Historic source","targetEntity":"source_observation","sourceFile":"shop.xlsx","items":[{"key":"row-8","label":"Sausage","source":{"file":"shop.xlsx","sheet":"Shop","row":8,"sha256":"a".repeat(64)},"issue":"Weight is uncertain","fields":[{"key":"quantity","label":"Actual weight","kind":"decimal","sourceValue":"8","required":true},{"key":"unit_price","label":"Price per kg","kind":"decimal","sourceValue":"600","required":true},{"key":"amount","label":"Total","kind":"decimal","sourceValue":"4800","required":true}],"proposed":{"quantity":null,"unit_price":"4800","amount":"4800"}}]}),
    )?;
    let created = create_draft(pool, scoped, &dataset).await?.0;
    let replay = create_draft(pool, scoped, &dataset).await?.0;
    ensure!(created["id"] == replay["id"] && replay["replayed"] == true);
    let batch = created["id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("missing batch id"))?
        .parse::<i64>()?;
    let id: i64 = pool
        .get()
        .await?
        .query_one(
            "SELECT id FROM lumiere_platform.import_review_item WHERE batch_id=$1",
            &[&batch],
        )
        .await?
        .get(0);
    let mut body: DecisionBody = serde_json::from_value(
        json!({"companyId":9001,"expectedRevision":1,"requestKey":"review-request-first-0001","state":"confirmed","reason":"Confirmed actual weight","values":{"quantity":null,"unit_price":"4800","amount":"4800"}}),
    )?;
    ensure!(matches!(
        save_decision(pool, scoped, batch, id, &body).await,
        Err(ApiError::BadRequest(_))
    ));
    body.values.insert("quantity".into(), Some("1".into()));
    let saved = save_decision(pool, scoped, batch, id, &body).await?.0;
    ensure!(saved["item"]["revision"] == 2);
    ensure!(saved["item"]["source"]["fields"][0]["sourceValue"] == "8");
    let replay = save_decision(pool, scoped, batch, id, &body).await?.0;
    ensure!(replay["replayed"] == true && replay["item"]["revision"] == 2);
    body.request_key = "review-stale-request-0002".into();
    ensure!(matches!(
        save_decision(pool, scoped, batch, id, &body).await,
        Err(ApiError::Conflict(_))
    ));
    body.expected_revision = 2;
    ensure!(matches!(
        save_decision(
            pool,
            StorageScope {
                organization: 8002,
                ..scoped
            },
            batch,
            id,
            &body
        )
        .await,
        Err(ApiError::NotFound(_))
    ));
    body.company_id = 9002;
    ensure!(matches!(
        save_decision(
            pool,
            StorageScope {
                company: 9002,
                ..scoped
            },
            batch,
            id,
            &body
        )
        .await,
        Err(ApiError::NotFound(_))
    ));
    body.company_id = 9001;
    let other: DecisionBody = serde_json::from_value(
        json!({"companyId":9001,"expectedRevision":2,"requestKey":"review-concurrent-request-0003","state":"confirmed","reason":"Second concurrent correction","values":{"quantity":"1","unit_price":"4800","amount":"4800"}}),
    )?;
    let (first, second) = tokio::join!(
        save_decision(pool, scoped, batch, id, &body),
        save_decision(pool, scoped, batch, id, &other)
    );
    ensure!(matches!(
        (&first, &second),
        (Ok(_), Err(ApiError::Conflict(_))) | (Err(ApiError::Conflict(_)), Ok(_))
    ));
    let count: i64 = pool
        .get()
        .await?
        .query_one(
            "SELECT count(*) FROM lumiere_platform.import_review_decision WHERE item_id=$1",
            &[&id],
        )
        .await?
        .get(0);
    ensure!(count == 2);
    let row = pool
        .get()
        .await?
        .query_one(
            "SELECT revision,source_json FROM lumiere_platform.import_review_item WHERE id=$1",
            &[&id],
        )
        .await?;
    ensure!(row.get::<_, i32>("revision") == 3);
    ensure!(row.get::<_, Value>("source_json")["fields"][0]["sourceValue"] == "8");
    drop(row);
    // Partial field confirmation is durable without inventing quantity.
    let partial: DecisionBody = serde_json::from_value(json!({
        "companyId":9001,"expectedRevision":3,"requestKey":"review-partial-price-0004",
        "state":"needs_review","reason":"Price confirmed; weight remains unknown",
        "values":{"quantity":null,"unit_price":"4800","amount":"4800"},"confirmedFields":["unit_price"]
    }))?;
    let partial_result = save_decision(pool, scoped, batch, id, &partial).await?.0;
    ensure!(partial_result["item"]["values"]["quantity"].is_null());
    ensure!(partial_result["item"]["confirmedFields"] == json!(["unit_price"]));
    ensure!(partial_result["item"]["state"] == "needs_review");

    // Add a second source item for a true multi-row transaction.
    let mut second_source = dataset.items[0].clone();
    second_source.key = "row-9".into();
    second_source.source.row = 9;
    let second_id: i64 = pool.get().await?.query_one(
        "INSERT INTO lumiere_platform.import_review_item (organization_id,company_id,batch_id,source_key,source_json,proposed_json) VALUES (8001,9001,$1,$2,$3,$4) RETURNING id",
        &[&batch,&second_source.key,&serde_json::to_value(&second_source)?,&serde_json::to_value(&second_source.proposed)?]
    ).await?.get(0);
    let mut bulk: BulkBody = serde_json::from_value(json!({
        "companyId":9001,"requestKey":"review-bulk-preview-0005","decisions":[
            {"itemId":id.to_string(),"expectedRevision":4,"state":"needs_review","reason":"Confirm one proposed price","values":partial.values,"confirmedFields":["unit_price"]},
            {"itemId":second_id.to_string(),"expectedRevision":9,"state":"needs_review","reason":"Confirm one proposed price","values":partial.values,"confirmedFields":["unit_price"]}
        ]
    }))?;
    ensure!(matches!(
        save_bulk(pool, scoped, batch, &bulk).await,
        Err(ApiError::Conflict(_))
    ));
    let revision: i32 = pool
        .get()
        .await?
        .query_one(
            "SELECT revision FROM lumiere_platform.import_review_item WHERE id=$1",
            &[&id],
        )
        .await?
        .get(0);
    ensure!(
        revision == 4,
        "stale second row must roll back the first correction"
    );
    bulk.decisions[1].expected_revision = 1;
    let applied = save_bulk(pool, scoped, batch, &bulk).await?.0;
    ensure!(applied["results"]
        .as_array()
        .is_some_and(|rows| rows.len() == 2));
    let replay = save_bulk(pool, scoped, batch, &bulk).await?.0;
    ensure!(replay["results"]
        .as_array()
        .is_some_and(|rows| rows.iter().all(|row| row["replayed"] == true)));
    bulk.decisions.pop();
    ensure!(matches!(
        save_bulk(pool, scoped, batch, &bulk).await,
        Err(ApiError::Conflict(_))
    ));
    let history = pool
        .get()
        .await?
        .query_one(
            &format!("{HISTORY_SELECT} WHERE decision.item_id=$1 AND decision.revision=5"),
            &[&id],
        )
        .await?;
    let entry = history_json(&history);
    ensure!(entry["previousValues"]["quantity"].is_null());
    ensure!(entry["previousConfirmedFields"] == json!(["unit_price"]));
    ensure!(entry["previousState"] == "needs_review");

    let client = pool.get().await?;
    let initial = client
        .query_one(
            &format!("{HISTORY_SELECT} WHERE decision.item_id=$1 AND decision.revision=2"),
            &[&id],
        )
        .await?;
    let initial = history_json(&initial);
    ensure!(initial["previousValues"] == serde_json::to_value(&dataset.items[0].proposed)?);
    ensure!(initial["previousConfirmedFields"] == json!([]));
    ensure!(initial["previousState"] == "needs_review");

    client
        .execute(
            "DELETE FROM lumiere_platform.import_review_decision WHERE item_id=$1 AND revision=4",
            &[&id],
        )
        .await?;
    let gap = client
        .query_one(
            &format!("{HISTORY_SELECT} WHERE decision.item_id=$1 AND decision.revision=5"),
            &[&id],
        )
        .await?;
    let gap = history_json(&gap);
    ensure!(gap["previousValues"].is_null());
    ensure!(gap["previousConfirmedFields"].is_null());
    ensure!(gap["previousState"].is_null());

    drop(client);
    verify_replayed_backfill_receipt(pool, scoped, dataset, batch, id).await?;
    module_backfill::exercise_shop_sales_volume(pool).await?;
    Ok(())
}

async fn verify_replayed_backfill_receipt(
    pool: &deadpool_postgres::Pool,
    scoped: StorageScope<'_>,
    mut dataset: Dataset,
    original_batch: i64,
    original_item: i64,
) -> Result<()> {
    // A changed review document can still reference the exact same original row.
    dataset.title.push_str(" replay");
    let replay = create_draft(pool, scoped, &dataset).await?.0;
    let replay_batch: i64 = replay["id"].as_str().unwrap().parse()?;
    let mut client = pool.get().await?;
    client
        .batch_execute(include_str!("../../cold_tier/import_tasks_expand.sql"))
        .await?;
    client
        .batch_execute(include_str!("../../cold_tier/module_backfill_expand.sql"))
        .await?;
    client
        .batch_execute(include_str!(
            "../../cold_tier/module_backfill_matches_expand.sql"
        ))
        .await?;
    let tx = client.transaction().await?;
    let replay_item: i64 = tx
        .query_one(
            "SELECT id FROM lumiere_platform.import_review_item WHERE batch_id=$1",
            &[&replay_batch],
        )
        .await?
        .get(0);
    let record_id: i64 = tx
        .query_one(
            r#"INSERT INTO lumiere_platform.module_backfill_record
             (organization_id, company_id, module, batch_id, item_id, source_revision,
              source_sha256, source_row, source_file, period_start, period_end, facts, created_by)
             VALUES (8001, 9001, 'sales', $1, $2, 2, repeat('a',64), 8, 'shop.xlsx',
                     '2022-06-13', '2022-06-13', '{"kind":"sales"}', 'actor-one')
             RETURNING id"#,
            &[&original_batch, &original_item],
        )
        .await?
        .get(0);
    tx.batch_execute(include_str!(
        "../../cold_tier/module_backfill_provenance_expand.sql"
    ))
    .await?;
    let legacy_sheet: String = tx
        .query_one(
            "SELECT source_worksheet FROM lumiere_platform.module_backfill_record WHERE id=$1",
            &[&record_id],
        )
        .await?
        .get(0);
    ensure!(legacy_sheet == "Shop");
    let task = "b".repeat(32);
    tx.execute(
        "INSERT INTO lumiere_platform.import_task
         (organization_id, company_id, actor_identity, request_id, conversation_key, request_sha256, decision_request)
         VALUES (8001, 9001, 'actor-one', $1, 'other-chat', repeat('c',64), '{}')",
        &[&task],
    )
    .await?;
    // Exercise expansion with an existing task. The original task reader below
    // must keep working, and an approval cannot be borrowed by another company.
    tx.batch_execute(include_str!("../../cold_tier/import_recipes_expand.sql"))
        .await?;
    tx.batch_execute(include_str!("../../cold_tier/import_changesets_expand.sql"))
        .await?;
    tx.batch_execute(include_str!(
        "../../cold_tier/import_source_profiles_expand.sql"
    ))
    .await?;
    tx.execute(
        "INSERT INTO lumiere_platform.import_changeset_revision
         (organization_id,company_id,actor_identity,request_id,revision,
          schema_version,policy_version,producer,proposal,baselines)
         VALUES (8001,9001,'actor-one',$1,repeat('d',64),1,1,'erp','{}','[]')",
        &[&task],
    )
    .await?;
    tx.batch_execute(
        "DO $$
         BEGIN
             BEGIN
                 INSERT INTO lumiere_platform.import_changeset_approval
                 (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision)
                 VALUES (8001,9002,'actor-one',repeat('b',32),repeat('d',64),repeat('e',64),'reviewer',1);
                 RAISE EXCEPTION 'cross-company approval was accepted';
             EXCEPTION WHEN foreign_key_violation THEN NULL;
             END;
             BEGIN
                 UPDATE lumiere_platform.import_changeset_revision SET proposal='{}'
                 WHERE organization_id=8001 AND company_id=9001 AND request_id=repeat('b',32);
                 RAISE EXCEPTION 'mutable changeset revision';
             EXCEPTION WHEN raise_exception THEN
                 IF SQLERRM <> 'changeset history is immutable' THEN RAISE; END IF;
             END;
         END $$",
    )
    .await?;
    for batch in [original_batch, replay_batch] {
        tx.execute(
            "INSERT INTO lumiere_platform.import_task_review VALUES (8001, 9001, 'actor-one', $1, $2)",
            &[&task, &batch],
        )
        .await?;
    }
    tx.execute(
        "INSERT INTO lumiere_platform.module_backfill_review_match
         (organization_id, company_id, batch_id, item_id, source_revision, record_id)
         VALUES (8001, 9001, $1, $2, 1, $3), (8001, 9001, $1, $2, 2, $3)",
        &[&replay_batch, &replay_item, &record_id],
    )
    .await?;
    let results = module_backfill::task_results(&tx, scoped, &task).await?;
    ensure!(results == vec![json!({"module":"sales","count":1})]);
    let other_actor = StorageScope {
        actor: "actor-two",
        ..scoped
    };
    ensure!(module_backfill::task_results(&tx, other_actor, &task)
        .await?
        .is_empty());
    let workflow = module_backfill::workflow_results(&tx, scoped, &task).await?;
    ensure!(workflow["counts"] == json!({"verified":1,"alreadyPresent":0}));
    ensure!(workflow["records"][0]["id"] == record_id.to_string());
    ensure!(
        module_backfill::workflow_results(&tx, other_actor, &task).await?["records"] == json!([])
    );
    module_backfill::exercise_persistence(&tx, original_batch, original_item).await?;
    ensure!(
        module_backfill::workflow_results(&tx, scoped, &task).await?["salesTotals"]
            == json!([{"currency":"RWF","amount":"4000","count":2}])
    );
    tx.execute(
        "DELETE FROM lumiere_platform.import_task_review WHERE batch_id = $1",
        &[&original_batch],
    )
    .await?;
    ensure!(module_backfill::task_results(&tx, scoped, &task).await? == results);
    ensure!(
        module_backfill::workflow_results(&tx, scoped, &task).await?["counts"]
            == json!({"verified":1,"alreadyPresent":1})
    );
    Ok(())
}
