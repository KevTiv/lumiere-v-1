use super::*;
use anyhow::{ensure, Result};

fn assigned() -> Result<Assignment> {
    Ok(Assignment {
        organization: 497,
        company: 4097,
        profile: "a".repeat(32),
        revision: 1,
        publisher: "b".repeat(64),
        recipient: "c".repeat(64),
        request: "d".repeat(32),
        grant: serde_json::from_value(json!({
            "section":{"file":"source.xlsx","sha256":"e".repeat(64),"sheet":"Catalog","key":"products",
                "target":"product","fields":["name","barcode"]},
            "expiresAt":"2099-12-01T00:00:00Z","allowGeneratedSku":false
        }))?,
    })
}

fn submit(token: &str) -> Value {
    json!({"companyId":4097,"revision":1,"requestId":"f".repeat(32),"reviewToken":token,
        "rows":[1],"fields":["name"],"reason":"identity"})
}

#[test]
fn rejects_unmasked_payloads_and_unauthorized_principals() -> Result<()> {
    let mut assignment = assigned()?;
    let token = "0".repeat(64);
    for field in [
        "values",
        "source",
        "recipient",
        "reviewer",
        "operation",
        "sku",
    ] {
        let mut bad = submit(&token);
        bad[field] = json!("private");
        ensure!(serde_json::from_value::<Submit>(bad).is_err());
    }
    let request = Action::Submit(serde_json::from_value(submit(&token))?);
    ensure!(matches!(
        principals(&assignment, &assignment.recipient, &request),
        Ok(false)
    ));
    ensure!(principals(&assignment, &assignment.publisher, &request).is_err());
    ensure!(principals(&assignment, "other", &Action::Inbox).is_err());
    let mut answer =
        json!({"companyId":4097,"revision":1,"reviewToken":token,"decision":"dispatch"});
    ensure!(serde_json::from_value::<Answer>(answer.clone()).is_err());
    answer["decision"] = json!("acknowledge");
    let review = Action::Review("f".repeat(32), serde_json::from_value(answer)?);
    ensure!(matches!(
        principals(&assignment, &assignment.publisher, &review),
        Ok(true)
    ));
    ensure!(principals(&assignment, &assignment.recipient, &review).is_err());
    assignment.recipient.clone_from(&assignment.publisher);
    ensure!(principals(&assignment, &assignment.recipient, &review).is_err());
    Ok(())
}

#[test]
fn selection_uses_only_visible_values_and_detects_reordered_sources() -> Result<()> {
    let assigned = assigned()?;
    let visible = BTreeSet::from(["name".to_string()]);
    let rows = vec![Masked::from([
        ("name".into(), Some("Wings".into())),
        ("barcode".into(), Some("001".into())),
    ])];
    let mut selection = Selection {
        rows: BTreeSet::from([1]),
        fields: visible.clone(),
        reason: Reason::Verify,
    };
    ensure!(
        selection.project(&rows).unwrap() == vec![json!({"row":1,"proposal":{"name":"Wings"}})]
    );
    for n in [0, 2] {
        selection.rows = BTreeSet::from([n]);
        ensure!(selection.project(&rows).is_err());
    }
    selection.rows = BTreeSet::from([1]);
    selection.fields.insert("cost_price".into());
    ensure!(selection.project(&rows).is_err());
    let snapshot = |versions: &[(i64, i64, i32)]| {
        Projection::build(&assigned, &visible, rows.clone(), versions)
            .unwrap()
            .token
    };
    ensure!(snapshot(&[(1, 2, 1)]) != snapshot(&[(1, 3, 1)]));
    ensure!(snapshot(&[(1, 2, 1)]) != snapshot(&[(1, 2, 2)]));
    Ok(())
}

#[tokio::test]
async fn postgres_requests_are_scoped_idempotent_and_append_only() -> Result<()> {
    if std::env::var("C4_TEST_PG").as_deref() != Ok("1") {
        return Ok(());
    }
    let mut config = pg_pool::PgConfig::from_env()?;
    config.database = "postgres".into();
    let admin = pg_pool::build_pool(&config)?;
    let db = format!(
        "review_requests_{}_{}",
        std::process::id(),
        Utc::now().timestamp_micros()
    );
    admin
        .get()
        .await?
        .batch_execute(&format!("CREATE DATABASE {db}"))
        .await?;
    config.database.clone_from(&db);
    let pool = pg_pool::build_pool(&config)?;
    let result = exercise(&pool).await;
    drop(pool);
    admin
        .get()
        .await?
        .batch_execute(&format!("DROP DATABASE {db} WITH (FORCE)"))
        .await?;
    result
}

async fn exercise(pool: &deadpool_postgres::Pool) -> Result<()> {
    let mut client = pool.get().await?;
    let tx = client.transaction().await?;
    tx.batch_execute("CREATE SCHEMA lumiere_platform;
        CREATE TABLE lumiere_platform.import_recipe_version(
            organization_id numeric,company_id numeric,actor_identity text,recipe_key text,version integer,
            PRIMARY KEY(organization_id,company_id,actor_identity,recipe_key,version));
        CREATE TABLE lumiere_platform.import_task_review(
            organization_id numeric,company_id numeric,actor_identity text,request_id text,batch_id bigint,from_inspection boolean);
        CREATE TABLE lumiere_platform.import_review_batch(
            organization_id numeric,company_id numeric,id bigint,target_entity text,source_file text);
        CREATE TABLE lumiere_platform.import_review_item(
            organization_id numeric,company_id numeric,batch_id bigint,id bigint,source_key text,state text,revision integer,source_json jsonb);").await?;
    tx.batch_execute(include_str!(
        "../../../../../cold_tier/import_source_profiles_expand.sql"
    ))
    .await?;
    ensure!(!installed(&tx).await.unwrap());
    tx.batch_execute(include_str!(
        "../../../../../cold_tier/import_source_review_requests_expand.sql"
    ))
    .await?;
    ensure!(installed(&tx).await.unwrap());
    let assigned = assigned()?;
    tx.batch_execute("INSERT INTO lumiere_platform.import_recipe_version VALUES (497,4097,repeat('b',64),'products',1);
        INSERT INTO lumiere_platform.import_task_review VALUES (497,4097,repeat('b',64),repeat('d',32),5,false);
        INSERT INTO lumiere_platform.import_review_batch VALUES (497,4097,5,'product','source.xlsx');").await?;
    tx.execute("INSERT INTO lumiere_platform.import_source_profile_revision
        (organization_id,company_id,profile_id,revision,publisher_identity,recipe_key,recipe_version,recipient_identity,grant_json)
        VALUES(497,4097,repeat('a',32),1,repeat('b',64),'products',1,repeat('c',64),$1)",
        &[&json!(assigned.grant)]).await?;
    let item = json!({"key":"products-row-5","label":"private","issue":"private",
        "source":{"row":5,"file":"source.xlsx","sheet":"Catalog","sha256":"e".repeat(64)},
        "fields":[],"proposed":{"name":"Wings","barcode":"001","cost_price":"private"}});
    tx.execute("INSERT INTO lumiere_platform.import_review_item VALUES(497,4097,5,21,'products-row-5','confirmed',1,$1)",&[&item]).await?;
    let fields = BTreeSet::from(["name".into(), "barcode".into()]);
    let source = project(&tx, &assigned, &fields).await.unwrap();
    let token = &source.token;
    let request = || Action::Submit(serde_json::from_value(submit(token)).unwrap());
    for _ in 0..2 {
        ensure!(
            perform(&tx, &assigned, &source, false, request())
                .await
                .unwrap()["status"]
                == "requested"
        );
    }
    let mut conflict = submit(token);
    conflict["fields"] = json!(["barcode"]);
    ensure!(perform(
        &tx,
        &assigned,
        &source,
        false,
        Action::Submit(serde_json::from_value(conflict)?)
    )
    .await
    .is_err());
    let inbox = perform(&tx, &assigned, &source, true, Action::Inbox)
        .await
        .unwrap();
    ensure!(inbox["requests"].as_array().unwrap().len() == 1);
    ensure!(inbox["requests"][0]["rows"][0]["proposal"] == json!({"name":"Wings"}));
    ensure!(!inbox.to_string().contains("private"));
    let decide = |decision| {
        Action::Review(
            "f".repeat(32),
            Answer {
                company_id: 4097,
                revision: 1,
                review_token: token.clone(),
                decision,
            },
        )
    };
    for _ in 0..2 {
        ensure!(
            perform(&tx, &assigned, &source, true, decide(Decision::Acknowledge))
                .await
                .unwrap()["status"]
                == "acknowledge"
        );
    }
    ensure!(perform(
        &tx,
        &assigned,
        &source,
        true,
        decide(Decision::ReturnForRevision)
    )
    .await
    .is_err());
    tx.execute(
        "UPDATE lumiere_platform.import_review_item SET revision=2",
        &[],
    )
    .await?;
    let changed = project(&tx, &assigned, &fields).await.unwrap();
    ensure!(perform(&tx, &assigned, &changed, false, request())
        .await
        .is_err());
    ensure!(
        perform(&tx, &assigned, &changed, true, Action::Inbox)
            .await
            .unwrap()["requests"]
            == json!([])
    );
    let err = tx
        .execute(
            "DELETE FROM lumiere_platform.import_source_review_request",
            &[],
        )
        .await
        .unwrap_err();
    ensure!(err.code() == Some(&tokio_postgres::error::SqlState::RAISE_EXCEPTION));
    tx.rollback().await?;
    Ok(())
}
