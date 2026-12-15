use super::*;
use serde_json::Value;

fn proposal(module: &str) -> Value {
    json!({"module":module,"title":"Till 2","amount":"485000","currency":"RWF",
        "date":"2026-03-19","time":"17:35","quantity":"1","item":"Boxes","store":"Central",
        "contactId":"","notes":"","reference":"2"})
}
fn message(occurrence: i32) -> Value {
    json!({"timestamp":"19/03/26, 17:35","sender":"Manager","text":"Till 2 RWF 485,000","occurrence":occurrence,"proposal":proposal("pos")})
}
fn upload(rows: Vec<Value>) -> Upload {
    serde_json::from_value(
        json!({"source":"Store Managers","authorized":true,"order":"DMY","messages":rows}),
    )
    .unwrap()
}
fn scope(company: &str, reviewer: bool) -> Scope {
    Scope {
        organization_id: "8190291773".into(),
        company_id: company.into(),
        actor_id: if reviewer { "admin" } else { "staff" }.into(),
        can_import: true,
        can_approve: reviewer,
    }
}
fn review(id: &str, revision: i32, action: &str) -> store::Review {
    serde_json::from_value(
        json!({"id":id,"revision":revision,"action":action,"reason":"Checked till records"}),
    )
    .unwrap()
}

#[test]
fn validate_original_evidence_and_decision_format() {
    let valid = |row: Value| {
        serde_json::from_value::<model::Message>(row)
            .ok()
            .and_then(|v| v.prepare().ok())
            .is_some()
    };
    let mut m = message(1);
    assert!(valid(m.clone()));
    for (field, bad) in [
        ("occurrence", json!(0)),
        ("text", json!("")),
        ("sender", json!("\u{0}")),
    ] {
        let mut copy = m.clone();
        copy[field] = bad;
        assert!(!valid(copy));
    }
    m["attachment"] = json!({"name":"receipt.pdf","mime":"application/pdf","data":"JVBERi0="});
    assert!(valid(m.clone()));
    for (field, bad) in [
        ("name", "../path.pdf"),
        ("data", "cGxhaW4="),
        ("mime", "text/html"),
    ] {
        let mut copy = m.clone();
        copy["attachment"][field] = json!(bad);
        assert!(!valid(copy));
    }
    let valid = |p: Value| {
        serde_json::from_value::<model::Proposal>(p)
            .ok()
            .and_then(|v| v.checked(true).ok())
            .is_some()
    };
    for module in [
        "pos",
        "payment",
        "expense",
        "inventory",
        "purchasing",
        "attendance",
        "calendar",
        "task",
    ] {
        assert!(valid(proposal(module)));
    }
    for (module, field, value) in [
        ("pos", "amount", "-1"),
        ("pos", "currency", ""),
        ("payment", "amount", "0"),
        ("attendance", "date", "2026-02-29"),
        ("task", "time", "25:16"),
        ("inventory", "quantity", "1,5"),
        ("calendar", "date", ""),
        ("purchasing", "item", " "),
        ("expense", "amount", "1e4"),
        ("other", "title", "Unknown"),
    ] {
        let mut p = proposal(module);
        p[field] = json!(value);
        assert!(!valid(p));
    }
    let mut payload =
        json!({"organizationId":"1","companyId":"2","actorId":"user","action":"list","filters":{}});
    assert!(serde_json::from_value::<Request>(payload.clone()).is_ok());
    payload["canApprove"] = json!(true);
    assert!(serde_json::from_value::<Request>(payload).is_err());
}

#[tokio::test]
async fn incremental_export_company_isolation_review_attachment_and_erp_receipt() {
    let Some(mut db) = work_store::test_connection().await else {
        return;
    };
    // Use a single transaction with savepoints so concurrent test runs leave
    // neither source text nor audit records in the test database.
    let mut tx = db.transaction().await.unwrap();
    let db = &*tx;
    let staff = scope("1", false);
    let admin = scope("1", true);
    let other = scope("2", true);
    let mut input = upload(vec![message(1), message(2)]);
    input.authorized = false;
    assert!(store::ingest(db, &staff, input).await.is_err());
    let insert = store::ingest(db, &staff, upload(vec![message(1), message(2)]))
        .await
        .unwrap();
    assert_eq!(insert, json!({"inserted":2,"duplicates":0,"updated":0}));
    let mut add_receipt = message(1);
    add_receipt["attachment"] =
        json!({"name":"receipt.pdf","mime":"application/pdf","data":"JVBERi0="});
    let mut input = upload(vec![add_receipt, message(2), message(3)]);
    input.source = "  store  MANAGERS  ".into();
    let update = store::ingest(db, &staff, input).await.unwrap();
    assert_eq!(update, json!({"inserted":1,"updated":1,"duplicates":1}));
    let row = db
        .query_one(
            "SELECT id FROM work.whatsapp_history WHERE organization_id=$1 AND occurrence=1",
            &[&staff.organization_id],
        )
        .await
        .unwrap();
    let id: i64 = row.get(0);
    let item = id.to_string();
    assert!(store::review(db, &staff, vec![review(&item, 2, "approve")])
        .await
        .is_err());
    assert!(store::review(db, &other, vec![review(&item, 2, "approve")])
        .await
        .is_err());
    assert!(store::review(db, &admin, vec![review(&item, 1, "approve")])
        .await
        .is_err());
    assert!(store::review(
        db,
        &admin,
        vec![review(&item, 2, "approve"), review(&item, 2, "reject")]
    )
    .await
    .is_err());
    assert!(store::review(db, &admin, vec![review(&item, 2, "approve")])
        .await
        .is_err());
    simulate_clean_scan(db, id).await;
    let savepoint = tx.transaction().await.unwrap();
    assert!(store::review(
        &savepoint,
        &admin,
        vec![
            review(&item, 2, "approve"),
            review("9223372036854775807", 1, "approve")
        ]
    )
    .await
    .is_err());
    savepoint.rollback().await.unwrap();
    store::review(&tx, &admin, vec![review(&item, 2, "approve")])
        .await
        .unwrap();
    record_pos(&tx, 8190291773, 1, id, "operator", 77, 3)
        .await
        .unwrap();
    assert!(record_pos(&tx, 8190291773, 1, id, "operator", 78, 3)
        .await
        .is_err());
    assert!(store::review(&tx, &admin, vec![review(&item, 4, "reopen")])
        .await
        .is_err());
    assert_eq!(
        store::ingest(&tx, &staff, upload(vec![message(1)]))
            .await
            .unwrap()["duplicates"],
        1
    );
    tx.rollback().await.unwrap();
}

// Read endpoints use the transaction client to keep the fixture on the same
// connection as the staged test data without requiring a second database.
#[tokio::test]
async fn search_audit_and_approval_reservation_are_scoped() {
    let Some(mut db) = work_store::test_connection().await else {
        return;
    };
    let mut admin = scope("4", true);
    admin.organization_id = "8190291774".into();
    let mut applicant = scope("4", false);
    applicant.organization_id = admin.organization_id.clone();
    let mut other = scope("5", true);
    other.organization_id = admin.organization_id.clone();
    let mut row = message(1);
    row["proposal"] = proposal("task");
    row["attachment"] = json!({"name":"receipt.pdf","mime":"application/pdf","data":"JVBERi0="});
    let mut rows = vec![row];
    rows.extend((2..=53).map(message));
    let tx = db.transaction().await.unwrap();
    let db = tx.client();
    store::ingest(&tx, &applicant, upload(rows)).await.unwrap();
    let id = tx
        .query_one(
            "SELECT id FROM work.whatsapp_history WHERE organization_id=$1 AND occurrence=1",
            &[&admin.organization_id],
        )
        .await
        .unwrap()
        .get::<_, i64>(0);
    let item = id.to_string();
    store::review(&tx, &admin, vec![review(&item, 1, "reject")])
        .await
        .unwrap();
    store::review(&tx, &admin, vec![review(&item, 2, "reopen")])
        .await
        .unwrap();
    assert!(store::file(db, &admin, id).await.is_err());
    simulate_clean_scan(&tx, id).await;
    store::review(&tx, &admin, vec![review(&item, 3, "approve")])
        .await
        .unwrap();
    let list = store::list(&db, &admin, store::Filters::default())
        .await
        .unwrap();
    assert_eq!(list["items"].as_array().unwrap().len(), 50);
    let f = serde_json::from_value(json!({"before":list["before"]})).unwrap();
    assert_eq!(
        store::list(&db, &admin, f).await.unwrap()["items"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let f = serde_json::from_value(
        json!({"source":"store managers","module":"task","q":"TILL","status":"approved"}),
    )
    .unwrap();
    let list = store::list(&db, &admin, f).await.unwrap();
    assert_eq!(list["items"][0]["id"], item);
    assert_eq!(list["mappings"][0]["store"], "Central");
    assert!(!list.to_string().contains("JVBER"));
    assert_eq!(store::file(&db, &admin, id).await.unwrap().1, b"%PDF-");
    assert!(store::file(&db, &other, id).await.is_err());
    assert!(store::item(&db, &other, id).await.is_err());
    assert!(store::audit(&db, &other, id).await.is_err());
    assert!(drafts::reserve(&db, &admin, id, 4, Module::Pos, false)
        .await
        .is_err());
    drafts::reserve(&db, &admin, id, 4, Module::Task, false)
        .await
        .unwrap();
    assert!(drafts::reserve(&db, &applicant, id, 4, Module::Task, false)
        .await
        .is_err());
    assert!(drafts::reserve(&db, &applicant, id, 4, Module::Task, true)
        .await
        .is_err());
    assert!(store::review(&tx, &admin, vec![review(&item, 4, "reopen")])
        .await
        .is_err());
    drafts::reserve(&db, &admin, id, 4, Module::Task, true)
        .await
        .unwrap();
    assert!(drafts::finish(&tx, &applicant, id, 4, Module::Task, "98")
        .await
        .is_err());
    drafts::finish(&tx, &admin, id, 4, Module::Task, "98")
        .await
        .unwrap();
    assert_eq!(
        store::item(&db, &admin, id).await.unwrap()["appliedId"],
        "98"
    );
    let history = store::audit(&db, &admin, id).await.unwrap();
    assert_eq!(history.as_array().unwrap().len(), 5);
    assert_eq!(history[0]["action"], "apply");
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn bulk_limit_preserves_order_and_processes_a_full_review_page() {
    let Some(mut db) = work_store::test_connection().await else {
        return;
    };
    let tx = db.transaction().await.unwrap();
    let mut admin = scope("10", true);
    admin.organization_id = "8190291776".into();
    let rows = (1..=10000).map(message).collect();
    let counts = store::ingest(&tx, &admin, upload(rows)).await.unwrap();
    assert_eq!(counts["inserted"], 10000);
    let list = store::list(tx.client(), &admin, store::Filters::default())
        .await
        .unwrap();
    assert_eq!(list["items"][0]["occurrence"], 10000);
    let ids = tx
        .query(
            "SELECT id::text FROM work.whatsapp_history
      WHERE organization_id=$1 ORDER BY occurrence LIMIT 100",
            &[&admin.organization_id],
        )
        .await
        .unwrap();
    let selected: Vec<&str> = ids.iter().map(|r| r.get(0)).collect();
    let filters = serde_json::from_value(json!({"ids":selected})).unwrap();
    let page = store::list(tx.client(), &admin, filters).await.unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 100);
    assert_eq!(page["items"][0]["occurrence"], 100);
    assert!(page["before"].is_null());
    let decisions = ids
        .iter()
        .map(|row| review(row.get(0), 1, "approve"))
        .collect();
    store::review(&tx, &admin, decisions).await.unwrap();
    let n=tx.query_one("SELECT count(*) FROM work.whatsapp_history WHERE organization_id=$1 AND status='approved'",
         &[&admin.organization_id]).await.unwrap().get::<_,i64>(0);
    assert_eq!(n, 100);
    tx.rollback().await.unwrap();
}

async fn simulate_clean_scan(tx: &tokio_postgres::Transaction<'_>, id: i64) {
    tx.execute(
        "UPDATE work.whatsapp_history SET scan_status='clean',scan_digest=sha256(file_data),
        scanned_at=clock_timestamp(), inspection_after=clock_timestamp()+interval '6 days'
        WHERE id=$1",
        &[&id],
    )
    .await
    .unwrap();
}

#[tokio::test]
async fn quarantine_ocr_consent_and_results_are_scoped_and_digest_bound() {
    let Some(mut conn) = work_store::test_connection().await else {
        return;
    };
    let tx = conn.transaction().await.unwrap();
    let db = tx.client();
    let mut admin = scope("13", true);
    admin.organization_id = "8190291777".into();
    let mut staff = scope("13", false);
    staff.organization_id = admin.organization_id.clone();
    let mut other = scope("14", true);
    other.organization_id = admin.organization_id.clone();
    let mut row = message(1);
    row["attachment"] = json!({"name":"receipt.pdf","mime":"application/pdf","data":"JVBERi0="});
    store::ingest(&tx, &staff, upload(vec![row])).await.unwrap();
    let item = store::list(db, &admin, store::Filters::default())
        .await
        .unwrap()["items"][0]
        .clone();
    assert_eq!(item["attachment"]["scan"], "pending");
    let key = item["id"].as_str().unwrap();
    let id = row_id(key).unwrap();
    assert!(store::request_inspection(&tx, &admin, id, true)
        .await
        .is_err());
    tx.execute(
        "UPDATE work.whatsapp_history SET scan_status='unavailable' WHERE id=$1",
        &[&id],
    )
    .await
    .unwrap();
    assert!(store::request_inspection(&tx, &other, id, false)
        .await
        .is_err());
    store::request_inspection(&tx, &staff, id, false)
        .await
        .unwrap();
    simulate_clean_scan(&tx, id).await;
    assert!(store::request_inspection(&tx, &admin, id, false)
        .await
        .is_err());
    staff.actor_id = "peer".to_string();
    assert!(store::request_inspection(&tx, &staff, id, true)
        .await
        .is_err());
    store::request_inspection(&tx, &admin, id, true)
        .await
        .unwrap();
    assert!(store::request_inspection(&tx, &admin, id, true)
        .await
        .is_err());
    assert_eq!(
        store::item(db, &admin, id).await.unwrap()["attachment"]["ocr"],
        "pending"
    );
    tx.execute(
        "UPDATE work.whatsapp_history SET ocr_status='ready',ocr_text='PRIVATE 2026' WHERE id=$1",
        &[&id],
    )
    .await
    .unwrap();
    assert!(store::ocr(db, &staff, id).await.is_err());
    assert!(store::ocr(db, &other, id).await.is_err());
    assert_eq!(
        store::ocr(db, &admin, id).await.unwrap()["text"],
        "PRIVATE 2026"
    );
    assert!(!store::item(db, &admin, id)
        .await
        .unwrap()
        .to_string()
        .contains("PRIVATE"));
    for clause in [
        "scanned_at=now()-interval '8 days'",
        "scan_status='infected'",
        "scan_status='invalid'",
        "scan_status='unavailable'",
        "file_data='changed'",
    ] {
        simulate_clean_scan(&tx, id).await;
        tx.execute(
            &format!("UPDATE work.whatsapp_history SET {clause} WHERE id=$1"),
            &[&id],
        )
        .await
        .unwrap();
        assert!(store::file(db, &admin, id).await.is_err());
        assert!(store::ocr(db, &admin, id).await.is_err());
        assert!(!store::cleared(&store::item(db, &admin, id).await.unwrap()));
        assert!(store::review(&tx, &admin, vec![review(key, 1, "approve")])
            .await
            .is_err());
    }
    store::review(&tx, &admin, vec![review(key, 1, "reject")])
        .await
        .unwrap();
    tx.rollback().await.unwrap();
}
