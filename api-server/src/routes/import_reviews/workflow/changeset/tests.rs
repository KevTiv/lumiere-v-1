use super::*;
use anyhow::{ensure, Context, Result};
use std::collections::BTreeMap;

fn task() -> Task<'static> {
    Task {
        viewer: StorageScope {
            organization: 7,
            company: 4097,
            actor: "owner",
        },
        org: "7".into(),
        company: "4097".into(),
        creator: "owner",
        request: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        grant: 1,
    }
}

fn proof() -> (Value, Value, Vec<Value>) {
    let link = json!({"id":"57","currencyId":"1","currency":"RWF","date":"2024-04-24","state":"posted","amount":"44891"});
    let header = json!({"id":57,"organizationId":7,"companyId":4097,"journalId":3,"currencyId":1,
        "companyCurrencyId":1,"date":1713916800000000_i64,"moveType":"entry","state":"posted","amountTotal":44891});
    let lines=[(41,1,44891,0),(42,2,0,44891)].into_iter().map(|(id,account,debit,credit)|json!({
        "id":id,"organizationId":7,"companyId":4097,"journalId":3,"currencyId":1,"companyCurrencyId":1,
        "date":header["date"],"moveId":57,"accountId":account,"parentState":"posted","debit":debit,"credit":credit
    })).collect();
    (link, header, lines)
}

#[test]
fn posted_evidence_binds_all_native_lines() {
    let (link, header, mut lines) = proof();
    let moves = [header];
    let check = |rows: &[Value]| plan::ledger(&task(), &link, &moves, rows);
    let digest = check(&lines);
    assert!(digest.is_some());
    lines.reverse();
    assert_eq!(check(&lines), digest);
    for (field, wrong) in [
        ("credit", json!(5580)),
        ("companyId", json!(4098)),
        ("parentState", json!("draft")),
        ("currencyId", json!(2)),
        ("accountId", json!(1)),
        ("date", json!(0)),
    ] {
        let mut changed = lines.clone();
        changed[0][field] = wrong;
        assert!(check(&changed).is_none());
    }
    lines.push(lines[0].clone());
    assert!(check(&lines).is_none());
    let mut draft = link;
    draft["state"] = json!("draft");
    assert!(plan::ledger(&task(), &draft, &moves, &lines[..2]).is_none());
}

fn command(action: &str, version: i32) -> Value {
    json!({"companyId":4097,"action":action,"version":version,"revision":"b".repeat(64),
        "producer":"erp","requestKey":format!("{version:032x}")})
}

#[test]
fn commands_never_accept_unreviewed_amounts_or_a_missing_finance_note() -> Result<()> {
    let mut request = command("approve", 1);
    request["selection"] = json!("a".repeat(64));
    request["note"] = json!("  ");
    assert!(serde_json::from_value::<Command>(request.clone())?
        .validate()
        .is_err());
    request["note"] = json!("Verified posting");
    assert!(serde_json::from_value::<Command>(request.clone())?
        .validate()
        .is_ok());
    request["amount"] = json!("5580");
    assert!(serde_json::from_value::<Command>(request).is_err());
    Ok(())
}

#[tokio::test]
async fn postgres_approved_history_survives_replay() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        return Ok(());
    }
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src/cold_tier");
    if !path.join("import_changeset_execution_expand.sql").exists() {
        eprintln!("execution requires the companion migration 76");
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let database = format!(
        "changeset_{}_{}",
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
    let result = exercise(&pool, &path).await;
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

fn source(row: i64, product: &str, quantity: &str, amount: &str) -> Value {
    let facts = json!({"shop":"Kicukiro","sale_date":"2024-04-24","product_label":product,"sold_quantity":quantity,
        "source_unit":"kg","sale_unit_price":"3500","sale_amount":amount,"currency_code":"RWF"});
    let fields=facts.as_object().unwrap().iter().map(|(key,value)|json!({"key":key,"label":key,"kind":"text","sourceValue":value,"required":true})).collect::<Vec<_>>();
    json!({"key":row.to_string(),"label":"sale","issue":"check","source":{"file":"report.xlsx","row":row,"sheet":"Daily","sha256":"a".repeat(64)},
        "fields":fields,"proposed":facts})
}

async fn exercise(pool: &deadpool_postgres::Pool, path: &std::path::Path) -> Result<()> {
    let mut client = pool.get().await?;
    client
        .batch_execute("CREATE SCHEMA lumiere_platform")
        .await?;
    for name in [
        "import_review",
        "import_review_fields",
        "import_tasks",
        "module_backfill",
        "module_backfill_matches",
        "module_backfill_provenance",
        "import_task_handoff",
        "import_durable_runs",
        "import_changesets",
        "import_changeset_execution",
    ] {
        client
            .batch_execute(&std::fs::read_to_string(
                path.join(format!("{name}_expand.sql")),
            )?)
            .await?;
    }
    if path.join("import_changeset_operations_expand.sql").exists() {
        for name in ["import_workflow", "import_changeset_operations"] {
            client
                .batch_execute(&std::fs::read_to_string(
                    path.join(format!("{name}_expand.sql")),
                )?)
                .await?;
        }
    }
    client.batch_execute("ALTER TABLE lumiere_platform.import_task_review ADD COLUMN from_inspection boolean NOT NULL DEFAULT false;
        INSERT INTO lumiere_platform.import_task(organization_id,company_id,actor_identity,request_id,conversation_key,request_sha256,state,decision_request,approved_mode)
        VALUES(7,4097,'owner',repeat('a',32),'t',repeat('b',64),'needs_review','{}','prepare_import');
        INSERT INTO lumiere_platform.import_review_batch(organization_id,company_id,title,target_entity,source_file,source_sha256,created_by)
        VALUES(7,4097,'daily','source_observation','report.xlsx',repeat('a',64),'owner');
        INSERT INTO lumiere_platform.import_task_review(organization_id,company_id,actor_identity,request_id,batch_id)
        VALUES(7,4097,'owner',repeat('a',32),1);").await?;
    let task = task();
    let catalog = module_backfill::Catalog::from_rows(
        7,
        &[
            json!({"id":41,"organizationId":7,"name":"WHOLE CHICKENS","defaultCode":"POULTRY-WHOLE","active":true}),
            json!({"id":42,"organizationId":7,"name":"WINGS","defaultCode":"POULTRY-WINGS","active":true}),
        ],
        &[],
    );
    let mut owner = ShopSales::with_catalog(task.viewer, task.creator, task.request, catalog);
    for (index, row) in [
        source(4902, "WHOLE CHICKENS", "11.856", "41496"),
        source(4923, "WINGS", "0.97", "3395"),
    ]
    .into_iter()
    .enumerate()
    {
        client.execute("INSERT INTO lumiere_platform.import_review_item(organization_id,company_id,batch_id,source_key,source_json,proposed_json)
            VALUES(7,4097,1,$1,$2,$3)",&[&index.to_string(),&row,&row["proposed"]]).await?;
        owner.include(index as i64 + 1, &json!([]));
    }
    let mut tx = client.transaction().await?;
    task.lock(&tx, true).await.map_err(failure)?;
    let (link, header, lines) = proof();
    let group = "c".repeat(64);
    let dep = "d".repeat(64);
    let other = "e".repeat(64);
    let bundle = plan::Bundle {
        journal: "57".into(),
        ledger: plan::ledger(&task, &link, &[header], &lines).context("posted")?,
        currency: "RWF".into(),
        amount: "44891".into(),
        dependencies: vec![],
        details: vec![],
    };
    let sources = BTreeMap::from([((1, 1), (1, dep.clone())), ((1, 2), (1, other.clone()))]);
    let bundle = plan::candidate(&tx, &owner, bundle, &link, &sources)
        .await
        .map_err(failure)?
        .context("verified products")?;
    let mut plan = plan::Plan::from([(group.clone(), bundle)]);
    ensure!(plan::prior_claims(&tx, &task, &plan)
        .await
        .map_err(failure)?
        .is_empty());
    let revision = "b".repeat(64);
    let output = json!({"revision":revision,"groups":[{"id":group},{"id":dep},{"id":other}]});
    // Exercise native staging and stale recovery pointers against the same
    // schema. A savepoint isolates this rehearsal from the journal merge.
    {
        let mut check = tx.transaction().await?;
        let native = Extras::from([(
            other.clone(),
            Extra {
                adapter: "sku",
                amount: None,
                currency: None,
                lines: 1,
                target: Some("55".into()),
                payload: json!({"sku":"WINGS-KG","product":"55"}),
            },
        )]);
        let rollout = effects::Release::parse(task.viewer, "7/4097/erp/sku");
        let ctx = || review::Context {
            extras: &native,
            release: &rollout,
            live: None,
            task: &task,
            output: &output,
            plan: &plan,
            owner: None,
            platform_user: "owner",
        };
        let mut current = Snapshot::load(&check, &task, &revision)
            .await
            .map_err(failure)?;
        let mut select = command("stage", 0);
        select["note"] = json!("Confirm identity");
        select["excluded"] = json!([]);
        select["staged"] = json!([group, other]);
        ensure!(current
            .change(&mut check, ctx(), serde_json::from_value(select.clone())?)
            .await
            .is_err());
        select["staged"] = json!([other]);
        current
            .change(&mut check, ctx(), serde_json::from_value(select)?)
            .await
            .map_err(failure)?;
        let mut authorize = command("approve", 1);
        authorize["selection"] = json!(current.selection().map_err(failure)?);
        authorize["note"] = json!("Checked unit");
        authorize["producer"] = json!("harness");
        ensure!(current
            .change(
                &mut check,
                ctx(),
                serde_json::from_value(authorize.clone())?
            )
            .await
            .is_err());
        authorize["producer"] = json!("erp");
        current
            .change(&mut check, ctx(), serde_json::from_value(authorize)?)
            .await
            .map_err(failure)?;
        let drift = Snapshot::load(&check, &task, &"7".repeat(64))
            .await
            .map_err(failure)?;
        ensure!(
            drift.public("owner")["canRecover"] == true
                && drift.public("owner")["canApply"] == false
        );
        ensure!(drift.public("other")["canRecover"] == false);
        let mut granted = self::task();
        granted.grant += 1;
        ensure!(
            Snapshot::load(&check, &granted, &revision)
                .await
                .map_err(failure)?
                .public("owner")["canRecover"]
                == false
        );
        let history = effects::history(&check, &task, None)
            .await
            .map_err(failure)?;
        ensure!(
            history.len() == 2
                && history[0]["status"] == "approved"
                && !json!(history).to_string().contains("WINGS")
        );
        check.rollback().await?;
    }
    let extras = Extras::new();
    let release = effects::Release::parse(task.viewer, "7/4097/erp/journal");
    let context = || review::Context {
        extras: &extras,
        release: &release,
        live: None,
        task: &task,
        output: &output,
        plan: &plan,
        owner: Some(&owner),
        platform_user: "test",
    };
    let mut state = Snapshot::load(&tx, &task, &revision)
        .await
        .map_err(failure)?;
    let mut stage = command("stage", 0);
    stage["staged"] = json!([group]);
    stage["focus"] = json!(group);
    stage["excluded"] = json!([dep]);
    stage["note"] = json!("stage daily coverage");
    ensure!(state
        .change(&mut tx, context(), serde_json::from_value(stage.clone())?)
        .await
        .is_err());
    stage["excluded"] = json!([]);
    state
        .change(&mut tx, context(), serde_json::from_value(stage)?)
        .await
        .map_err(failure)?;
    ensure!(
        state.public("owner")["impact"]
            == json!([{"amount":"44891","currency":"RWF","lines":2,"journals":1}])
    );
    let mut approve = command("approve", 1);
    approve["selection"] = json!(state.selection().map_err(failure)?);
    approve["note"] = json!("Posted accounts and source checked");
    state
        .change(&mut tx, context(), serde_json::from_value(approve)?)
        .await
        .map_err(failure)?;
    ensure!(state.public("another")["canApply"] == false);
    ensure!(
        Snapshot::load(&tx, &task, "changed")
            .await
            .map_err(failure)?
            .public("owner")["status"]
            == "stale"
    );
    let mut merge = command("merge", 2);
    merge["selection"] = json!(state.selection().map_err(failure)?);
    // A changed recipient revision invalidates the approval, even for the creator.
    let mut reassigned = super::tests::task();
    reassigned.grant = 2;
    ensure!(
        Snapshot::load(&tx, &reassigned, &revision)
            .await
            .map_err(failure)?
            .public("owner")["status"]
            == "stale"
    );

    let mut transferred = Snapshot::load(&tx, &reassigned, &revision)
        .await
        .map_err(failure)?;
    transferred.retain_focus(output["groups"].as_array().context("groups")?);
    let view = transferred.public("new-admin");
    ensure!(view["note"] == "Posted accounts and source checked" && view["focus"] == group);
    ensure!(
        view["selection"].is_null() && view["canApply"] == false && view["staged"] == json!([])
    );
    transferred.retain_focus(&[]);
    ensure!(transferred.public("new-admin")["focus"].is_null());

    // Cancellation wins under the same lock as submit. Roll this scenario back
    // so the test can exercise a second failure at the final detail write.
    let mut cancelled = tx.transaction().await?;
    let mut cancelled_state = Snapshot::load(&cancelled, &task, &revision)
        .await
        .map_err(failure)?;
    let mut cancel = command("cancel", 2);
    cancel["requestKey"] = json!("f".repeat(32));
    cancelled_state
        .change(&mut cancelled, context(), serde_json::from_value(cancel)?)
        .await
        .map_err(failure)?;
    ensure!(cancelled_state
        .change(
            &mut cancelled,
            context(),
            serde_json::from_value(merge.clone())?
        )
        .await
        .is_err());
    cancelled.rollback().await?;

    // Fail on the second link, after facts, claims and a receipt have been
    // written. The journal savepoint must remove every one of those effects.
    let mut partial = tx.transaction().await?;
    partial
        .batch_execute(
            "CREATE FUNCTION lumiere_platform.reject_test_detail() RETURNS trigger LANGUAGE plpgsql
        AS $$ BEGIN RETURN NULL; END $$;
        CREATE TRIGGER reject_test_detail BEFORE INSERT ON lumiere_platform.import_changeset_detail
        FOR EACH ROW WHEN (NEW.item_id=2) EXECUTE FUNCTION lumiere_platform.reject_test_detail()",
        )
        .await?;
    let mut partial_state = Snapshot::load(&partial, &task, &revision)
        .await
        .map_err(failure)?;
    partial_state
        .change(
            &mut partial,
            context(),
            serde_json::from_value(merge.clone())?,
        )
        .await
        .map_err(failure)?;
    let outcome = partial_state.public("owner");
    ensure!(outcome["status"] == "partial" && outcome["outcomes"][0]["status"] == "blocked");
    for table in [
        "import_changeset_receipt",
        "import_changeset_detail",
        "module_backfill_record",
        "import_run",
        "import_run_source_claim",
    ] {
        let row = partial
            .query_one(
                &format!("SELECT count(*) FROM lumiere_platform.{table}"),
                &[],
            )
            .await?;
        ensure!(
            row.get::<_, i64>(0) == 0,
            "failed group leaked rows into {table}"
        );
    }
    partial.rollback().await?;
    tx.commit().await?;
    // Two connections submit the same approved command. Both see one receipt.
    let submit = || async {
        let mut client = pool.get().await?;
        let mut tx = client.transaction().await?;
        task.lock(&tx, true).await.map_err(failure)?;
        let mut current = Snapshot::load(&tx, &task, &revision)
            .await
            .map_err(failure)?;
        current
            .change(&mut tx, context(), serde_json::from_value(merge.clone())?)
            .await
            .map_err(failure)?;
        tx.commit().await?;
        ensure!(current.public("owner")["status"] == "verified");
        Ok::<_, anyhow::Error>(())
    };
    tokio::try_join!(submit(), submit())?;
    // A retry after losing the original response returns the committed snapshot.
    submit().await?;
    let mut tx = client.transaction().await?;
    let mut replay = Snapshot::load(&tx, &task, &revision)
        .await
        .map_err(failure)?;
    let mut changed = merge.clone();
    changed["producer"] = json!("harness");
    ensure!(replay
        .change(&mut tx, context(), serde_json::from_value(changed)?)
        .await
        .is_err());
    tx.rollback().await?;
    for (table, count) in [
        ("import_changeset_event", 3),
        ("module_backfill_record", 2),
        ("import_changeset_detail", 2),
        ("import_run_source_claim", 2),
        ("import_run_chunk", 1),
        ("import_changeset_receipt", 1),
    ] {
        let row = client
            .query_one(
                &format!("SELECT count(*) FROM lumiere_platform.{table}"),
                &[],
            )
            .await?;
        ensure!(
            row.get::<_, i64>(0) == count,
            "unexpected count for {table}"
        );
    }
    let audit = client.transaction().await?;
    let pack = export::evidence(&audit, &task).await.map_err(failure)?;
    ensure!(
        pack["scope"]["companyId"] == "4097"
            && pack["receipts"].as_array().is_some_and(|r| r.len() == 1)
    );
    ensure!(!pack.to_string().contains("owner") && !pack.to_string().contains("WHOLE CHICKENS"));
    // A different journal cannot claim an existing source item or a matched
    // native sale from a new source, even when the new ledger is balanced.
    plan.get_mut(&group).context("bundle")?.journal = "58".into();
    ensure!(plan::prior_claims(&audit, &task, &plan)
        .await
        .map_err(failure)?
        .contains(&group));
    for detail in &mut plan.get_mut(&group).context("bundle")?.details {
        detail.item += 100;
    }
    ensure!(plan::prior_claims(&audit, &task, &plan)
        .await
        .map_err(failure)?
        .is_empty());
    plan.get_mut(&group).context("bundle")?.details[0].preview["recordId"] =
        pack["receipts"][0]["recordIds"][0].clone();
    ensure!(plan::prior_claims(&audit, &task, &plan)
        .await
        .map_err(failure)?
        .contains(&group));
    audit.commit().await?;
    let rows = client
        .query(
            include_str!("insights/verified.sql"),
            &[
                &"7",
                &"4097",
                &task.creator,
                &task.request,
                &None::<String>,
                &None::<String>,
                &2001_i64,
            ],
        )
        .await?;
    ensure!(rows.len() == 2);
    let actual = rows
        .iter()
        .map(|row| CoverageRow {
            record: row.get("record_id"),
            batch: row.get("batch_id"),
            item: row.get("item_id"),
            revision: row.get("source_revision"),
            product: row.get("product_id"),
            day: row.get("day"),
            facts: row.get("facts"),
        })
        .collect::<Vec<CoverageRow>>();
    ensure!(
        coverage_digest("57", &actual).map_err(failure)? == rows[0].get::<_, String>("readback")
    );
    Ok(())
}

fn failure(error: ApiError) -> anyhow::Error {
    anyhow::anyhow!("{error:?}")
}
