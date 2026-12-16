use super::*;
use crate::commands::{session_reducer_contract, validate_reducer_scope};
use std::collections::BTreeSet;

fn intent(config: Value) -> Intent {
    Intent {
        config: serde_json::from_value(config).unwrap(),
        target: 9007199254740993,
        key: "operation".into(),
        baseline: json!([8]),
        date: "2026-03-15".parse().unwrap(),
    }
}

fn assert_shape(value: &Value, ty: &str) {
    let expected = stdb_auth::sql_column_list_for_generated_type(ty).unwrap();
    assert_eq!(
        value
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<BTreeSet<_>>(),
        expected.into_iter().collect()
    );
}

#[test]
fn registered_commands_receive_only_server_owned_fields() {
    let scope = FarmScope {
        organization: 6,
        company: 7,
        actor: "manager".into(),
        local_date: "2026-03-16".parse().unwrap(),
    };
    let invoice = intent(
        json!({"kind":"invoice","journalId":"1","incomeAccountId":"2","receivableAccountId":"3"}),
    );
    let payroll = intent(
        json!({"kind":"payroll","journalId":"5","expenseAccountId":"8","payableAccountId":"9","withholdingAccountId":"10"}),
    );
    for action in [&invoice, &payroll, &intent(json!({"kind":"consume"}))] {
        let (reducer, args) = action.command(&scope);
        let contract = session_reducer_contract(reducer).unwrap();
        assert_eq!(contract.params.len(), args.as_array().unwrap().len());
        validate_reducer_scope(contract, args.as_array().unwrap(), scope.organization).unwrap();
        assert!(validate_reducer_scope(contract, args.as_array().unwrap(), 99).is_err());
    }
    let (_, args) = invoice.command(&scope);
    assert_shape(&args[2], "CreateInvoiceFromSaleOrderParams");
    assert_shape(&args[2]["receivable_line"], "AddAccountMoveLineParams");
    let mut receipt = json!({"metadata":args[2]["metadata"]["some"],"journalId":1,"saleOrderId":invoice.target,"state":"Draft","moveType":"OutInvoice"});
    assert!(invoice.matches_invoice(&receipt, 1).unwrap());
    receipt["metadata"] = json!("{}");
    assert!(!invoice.matches_invoice(&receipt, 1).unwrap());
    let (_, args) = payroll.command(&scope);
    assert_shape(&args[3], "PostPayslipParams");
    assert_eq!(args[3]["tax_withholding_account_id"]["some"], 10);
    assert_eq!(
        args[3]["accounting_date"]["__timestamp_micros_since_unix_epoch__"],
        1773532800000000i64
    );
    for r in [MO, STOCK, SALE, SLIP, INVOICE, ENTRY, ACCOUNT, JOURNAL] {
        assert!(stdb_auth::registry_get(r.key).is_some(), "{}", r.key);
    }
}

#[test]
fn preflight_requires_native_authority_and_unclaimed_records() {
    let payroll = intent(
        json!({"kind":"payroll","journalId":"5","expenseAccountId":"8","payableAccountId":"9"}),
    );
    let slip = json!({"state":"Verify","accountMoveId":null,"exportIntentId":null});
    assert!(payroll.config.baseline(&slip).is_ok());
    for (field, val) in [
        ("state", json!("Draft")),
        ("state", json!("Done")),
        ("accountMoveId", json!(5)),
        ("exportIntentId", json!(9)),
    ] {
        let mut invalid = slip.clone();
        invalid[field] = val;
        assert!(payroll.config.baseline(&invalid).is_err());
    }
    let consume = Automation::Consume {};
    assert_eq!(
        consume
            .baseline(&json!({"state":"Progress","move_raw_ids":[],"bom_id":2}))
            .unwrap(),
        2
    );
    assert!(consume
        .baseline(&json!({"state":"Progress","move_raw_ids":[1],"bom_id":2}))
        .is_err());
    let sale = intent(
        json!({"kind":"invoice","journalId":"1","incomeAccountId":"2","receivableAccountId":"3"}),
    );
    assert!(sale
        .config
        .baseline(&json!({"state":"Draft","invoiceIds":[]}))
        .is_err());
    assert_eq!(
        sale.config
            .baseline(&json!({"state":"Sale","invoiceIds":["8"],"invoiceStatus":"ToInvoice"}))
            .unwrap(),
        sale.baseline
    );
    for bad in [
        json!({"kind":"payroll"}),
        json!({"kind":"consume","target":8}),
        json!({"kind":"invoice","journalId":"0","incomeAccountId":"2","receivableAccountId":"3"}),
    ] {
        assert!(serde_json::from_value::<Automation>(bad).is_err());
    }
}

use axum::{http::StatusCode, routing::post, Router};
use std::sync::Mutex;
type Calls = Arc<Mutex<Vec<(String, Value)>>>;

// Fake the native HTTP boundary, including membership reads, while using the
// actual scoped SQL reader, session command contract and PostgreSQL transaction.
async fn source(State(calls): State<Calls>, sql: String) -> Json<Value> {
    let calls = calls.lock().unwrap();
    let command = |name: &str| calls.iter().find(|(k, _)| k == name).map(|(_, args)| args);
    let consumed = command("consume_mo_materials").is_some();
    let invoice = command("create_invoice_from_sale_order");
    let posted = command("post_payslip").is_some();
    let mut row = if sql.contains(" FROM user_organization ") {
        json!({"id":1,"is_active":true,"role_id":1})
    } else if sql.contains(" FROM user_role_assignment ") || sql.contains(" FROM role ") {
        Value::Null
    } else if sql.contains(" FROM sale_order ") {
        json!({"id":77,"state":"Sale","invoice_status":"ToInvoice","invoice_ids":if invoice.is_some(){vec![8,50]}else{vec![8]}})
    } else if sql.contains(" FROM account_account ") {
        let account = sql
            .split(" AND id = ")
            .nth(1)
            .unwrap()
            .split_whitespace()
            .next()
            .unwrap()
            .parse::<u64>()
            .unwrap();
        let kind = match account {
            3 => "Income",
            4 => "Receivable",
            5 => "Expense",
            6 => "Payable",
            7 => "Liability",
            _ => panic!("unexpected account"),
        };
        json!({"id":account,"internal_type":kind,"internal_group":kind,"deprecated":false})
    } else if sql.contains(" FROM account_journal ") {
        if sql.contains(" AND id = 2 ") {
            json!({"id":2,"active":true,"type":"Sale"})
        } else {
            json!({"id":9,"active":true,"type":"General"})
        }
    } else if sql.contains(" FROM account_move ") {
        if sql.contains(" AND id = 50 ") {
            json!({"id":50,"state":"Draft","move_type":"OutInvoice","journal_id":2,"sale_order_id":77,"metadata":invoice.unwrap()[2]["metadata"]["some"]})
        } else {
            json!({"id":51,"state":"Posted","move_type":"Entry","journal_id":9,"invoice_origin":"PAYSLIP-88"})
        }
    } else if sql.contains(" FROM mrp_production ") {
        json!({"id":66,"state":"Progress","bom_id":2,"move_raw_ids":if consumed{vec![42]}else{vec![]}})
    } else if sql.contains(" FROM stock_move ") {
        json!({"id":42,"state":"done","is_done":true,"scrapped":false,"quantity_done":4.0,"production_id":66,"raw_material_production_id":66})
    } else if sql.contains(" FROM hr_payslip ") {
        json!({"id":88,"state":if posted{"Done"}else{"Verify"},"account_move_id":posted.then_some(51),"export_intent_id":null})
    } else {
        panic!("unexpected ERP query {sql}")
    };
    if row.is_null() {
        return Json(json!([{"schema":{"elements":[]},"rows":[]}]));
    }
    row["organization_id"] = json!(42);
    row["company_id"] = json!(1);
    let row = row.as_object().unwrap();
    let columns = row
        .keys()
        .map(|name| json!({"name":{"some":name},"algebraic_type":{"String":[]}}))
        .collect::<Vec<_>>();
    Json(json!([{"schema":{"elements":columns},"rows":[row.values().collect::<Vec<_>>()]}]))
}

async fn lose_response(
    State(calls): State<Calls>,
    Path(command): Path<String>,
    Json(args): Json<Value>,
) -> StatusCode {
    calls.lock().unwrap().push((command, args));
    StatusCode::BAD_GATEWAY
}

pub(in crate::routes::farm_batches) async fn exercise_delivery(
    tx: &Transaction<'_>,
    scope: &FarmScope,
    other: &FarmScope,
) -> anyhow::Result<()> {
    use crate::routes::farm_batches::{storage, workflows};
    use anyhow::ensure;
    crate::install_rustls_crypto_provider();
    let calls = Calls::default();
    let upstream = Router::new()
        .route("/v1/database/test-module/sql", post(source))
        .route("/v1/database/test-module/call/:name", post(lose_response))
        .with_state(calls.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let mut config = crate::session::test_support::test_config(None);
    config.stdb_host = format!("http://{}", listener.local_addr()?);
    let server = tokio::spawn(async move { axum::serve(listener, upstream).await.unwrap() });
    let state = AppState::new(config);
    let identity = "aa".repeat(32);
    let session = ApiSession {
        stdb_token: "operator".into(),
        organization_id: Some(scope.organization),
        identity_hex: identity.clone(),
        field_access: Some(stdb_auth::FieldAccessContext {
            organization_id: scope.organization,
            identity_hex: identity,
            role_id: 1,
            role_name: "operator".into(),
            is_superuser: false,
            role_permissions: vec!["*:*".into()],
            role_ids: vec![],
            org_permissions: vec![],
            field_permissions: vec![],
        }),
    };
    let context = context(&state, &session, scope.company)?;
    let reader = NativeReader {
        context: &context,
        scope,
    };
    let setup = serde_json::from_value(
        json!({"companyId":"1","requestKey":"sell-setup","name":"Sale","kind":"service",
        "steps":[{"name":"Invoice","unit":"","automation":{"kind":"invoice","journalId":"2","incomeAccountId":"3","receivableAccountId":"4"}},
                 {"name":"Materials","unit":"","automation":{"kind":"consume"}},
                 {"name":"Wages","unit":"","automation":{"kind":"payroll","journalId":"9","expenseAccountId":"5","payableAccountId":"6","withholdingAccountId":"7"}}]}),
    )?;
    let template = workflows::save_definition(tx, scope, setup)
        .await?
        .to_string();
    let input = serde_json::from_value(
        json!({"reference":"Sale-01","productName":"Repair","startDate":"2026-01-01","location":"Shop"}),
    )?;
    let batch =
        storage::create_batch(tx, scope, "sale-job", &input, false, Some(&template)).await?;
    ensure!(batch.view(0)["workflow"]["steps"][0]["automation"] == json!({"kind":"invoice"}));
    let completion = |n: i32| {
        let (source, id) = match n {
            1 => ("sale", "77"),
            2 => ("manufacturing", "66"),
            _ => ("payslip", "88"),
        };
        serde_json::from_value(
            json!({"companyId":"1","requestKey":format!("invoice-{n}"),"stepNumber":n,
        "expectedRevision":n,"businessDate":"2026-01-03","details":{"record":{"source":source,"id":id}}}),
        )
    };
    ensure!(workflows::record_step(tx, scope, batch.id, &completion(1)?)
        .await
        .is_err());
    for (n, result) in [(1, "50"), (2, "66"), (3, "51")] {
        let body = completion(n)?;
        ensure!(workflows::record_verified_step(tx, scope, batch.id, &body, Some(&reader)).await?);
        ensure!(load_intent(tx, other, batch.id, n).await?.is_none());
        let saved = load_intent(tx, scope, batch.id, n).await?.unwrap();
        ensure!(saved
            .config
            .enqueue(tx, scope, batch.id, n, saved.target, &saved.baseline)
            .await
            .is_err());
        if n < 3 {
            ensure!(matches!(
                workflows::record_verified_step(
                    tx,
                    scope,
                    batch.id,
                    &completion(n + 1)?,
                    Some(&reader)
                )
                .await,
                Err(ApiError::Conflict(_))
            ));
        }
        let history = workflows::history(tx, scope, batch.id, scope.local_date).await?;
        ensure!(history.last().unwrap()["automation"]["status"] == "pending");
        let (rows, _) = storage::list_batches(tx, scope, scope.local_date, i64::MAX, None).await?;
        ensure!(
            rows.iter().find(|r| r["reference"] == "Sale-01").unwrap()["completedSteps"] == n - 1
        );
        ensure!(
            rows.iter().find(|r| r["reference"] == "Sale-01").unwrap()["pendingAction"]
                == "pending"
        );
        // Roll back the local receipt after the ERP has committed. The
        // next attempt must rediscover the posting without calling again.
        tx.batch_execute("SAVEPOINT lost_ack").await?;
        deliver(tx, &state, &session, &reader, batch.id, n).await?;
        tx.batch_execute("ROLLBACK TO lost_ack").await?;
        ensure!(workflows::record_verified_step(tx, scope, batch.id, &body, Some(&reader)).await?);
        deliver(tx, &state, &session, &reader, batch.id, n).await?;
        let history = workflows::history(tx, scope, batch.id, scope.local_date).await?;
        let receipt = &history.last().unwrap()["automation"];
        ensure!(
            receipt["status"] == "verified" && receipt["resultId"] == result,
            "step {n} receipt {receipt}, calls {:?}",
            calls.lock().unwrap()
        );
        ensure!(load_intent(tx, scope, batch.id, n).await?.is_none());
        ensure!(calls.lock().unwrap().len() == n as usize);
    }
    for (source, id) in [("invoice", "50"), ("manufacturing", "66")] {
        let record = serde_json::from_value(json!({"source":source,"id":id}))?;
        let related = crate::routes::farm_batches::native_links::job_records::related_jobs;
        ensure!(related(tx, scope, &record, false).await?[0]["reference"] == "Sale-01");
        ensure!(related(tx, other, &record, false).await?.is_empty());
    }
    server.abort();
    Ok(())
}
