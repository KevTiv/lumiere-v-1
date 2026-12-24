use super::*;

fn entry_rows(state: &str) -> (Value, Value, Value) {
    let h = json!({"id":85,"organization_id":7,"company_id":4097,"date":1715472000000000i64,"state":state,
        "move_type":"Entry","journal_id":11,"amount_total":5580,"currency_id":2,"company_currency_id":2,
        "ref_":"electric-12","auto_post":false,"posted_before":false,"write_date":51});
    let line = |id: u64, debit: i64, credit: i64| {
        json!({"id":id,"organization_id":7,"company_id":4097,
        "move_id":85,"date":1715472000000000i64,"journal_id":11,"currency_id":2,"company_currency_id":2,"parent_state":state,
        "account_id":id+12,"debit":debit,"credit":credit,"write_date":52})
    };
    (h, line(1, 5580, 0), line(2, 0, 5580))
}

fn entry(state: &str) -> native::Entry {
    let (h, d, c) = entry_rows(state);
    native::verified(7, 4097, 85, &h, &[&c, &d]).unwrap()
}

#[test]
fn rejects_partial_extra_unbalanced_foreign_and_fractional_entries() {
    let (h, d, mut c) = entry_rows("Draft");
    assert!(native::verified(7, 4097, 85, &h, &[&d]).is_none());
    assert!(native::verified(7, 4097, 85, &h, &[&d, &c, &d]).is_none());
    assert!(native::verified(7, 4098, 85, &h, &[&d, &c]).is_none());
    for wrong in [
        json!("5580.000001"),
        json!(5581),
        json!(-5580),
        json!("5,580"),
    ] {
        c["credit"] = wrong;
        assert!(native::verified(7, 4097, 85, &h, &[&d, &c]).is_none());
    }
    c["credit"] = json!(5580);
    c["account_id"] = d["account_id"].clone();
    assert!(native::verified(7, 4097, 85, &h, &[&d, &c]).is_none());
}

fn item(id: &str, row: u32, proposed: Value) -> Value {
    json!({"batchId":"30","companyId":"4097","itemId":id,"state":"confirmed","revision":4,
        "source":{"sha256":"a".repeat(64),"sheet":"Kicukiro","row":row},"proposed":proposed})
}

#[test]
fn may_12_requires_a_confirmed_control_and_never_edits_posted_entries_or_rounding() {
    let sale = item("1", 5599, json!({"sale_amount":"5580"}));
    let other = item("2", 5604, json!({"sale_amount":"155553"}));
    let last = item("3", 5609, json!({"sale_amount":"1324"}));
    let control = item("4", 5623, json!({"reported_sales_subtotal":"162457"}));
    let items = BTreeMap::from([
        (("30", "1"), &sale),
        (("30", "2"), &other),
        (("30", "3"), &last),
        (("30", "4"), &control),
    ]);
    let mut group = json!({"id":"b".repeat(64),"holds":[],"kind":"conflict","targetId":"85","changes":[
        {"field":"amount","before":"5580.0","after":"162457"},{"field":"start","after":"2024-05-12"},
        {"field":"currency","after":"RWF"}],"sources":[{"batchId":"30","itemId":"1","row":5599},
        {"batchId":"30","itemId":"2","row":5604},{"batchId":"30","itemId":"3","row":5609},
        {"batchId":"30","itemId":"4","row":5623}]});
    let current = entry("Draft");
    let proof = draft(&group, &items, &current).unwrap();
    let mut extras = Extras::new();
    enable(&mut group.clone(), &mut extras, proof, DRAFT).unwrap();
    assert_eq!(
        extras.values().next().unwrap().amount.as_deref(),
        Some("156877")
    );
    assert!(draft(&group, &items, &entry("Posted")).is_none());
    group["changes"][0]["after"] = json!("5581");
    assert!(draft(&group, &items, &current).is_none());
    group["changes"][0]["after"] = json!("162457");
    group["sources"].as_array_mut().unwrap().pop();
    assert!(draft(&group, &items, &current).is_none());
}

#[test]
fn recovery_needs_exact_marker_and_atomic_revisions() {
    let baseline = entry("Draft");
    let marker = native::marker("op", "source", "approved");
    let mut current = baseline.clone();
    current.before = 162457;
    current.revision = 90;
    current.debit.revision = 90;
    current.credit.revision = 90;
    assert!(!baseline.matches_amendment(&current, 162457, &marker));
    current.marker = marker.clone();
    assert!(baseline.matches_amendment(&current, 162457, &marker));
    current.credit.revision = 91;
    assert!(!baseline.matches_amendment(&current, 162457, &marker));
    current.credit.revision = 90;
    current.debit.account += 1;
    assert!(!baseline.matches_amendment(&current, 162457, &marker));
}

#[test]
fn electricity_requires_a_unique_binding_reference_accounts_day_and_exact_posted_amount() {
    let mut row = item(
        "11",
        4271,
        json!({"observation_kind":"expense","category":"UMURIRO","amount":"5580",
        "currency":"RWF","transaction_date":"2024-05-12","debit_account_id":"13","credit_account_id":"14",
        "journal_id":"11","external_reference":"ELECTRIC-12"}),
    );
    let source = expense::source(&row).unwrap();
    let link =
        json!({"id":"85","sha256":"a".repeat(64),"sheet":"Kicukiro","first":4271,"last":4271});
    assert_eq!(expense::candidate(&source, &[], &[]).unwrap(), None);
    assert_eq!(
        expense::candidate(&source, &[], std::slice::from_ref(&link)).unwrap(),
        Some(85)
    );
    assert!(expense::candidate(&source, &[], &[link.clone(), link]).is_err());
    assert!(expense::candidate(&source, &[json!({"state":"approved"})], &[]).is_err());
    let posted = entry("Posted");
    assert!(expense::proof(&row, &source, &[], &posted)
        .unwrap()
        .is_some());
    assert!(expense::proof(&row, &source, &[], &entry("Draft"))
        .unwrap()
        .is_none());
    for (field, wrong) in [
        ("debit_account_id", "15"),
        ("amount", "5581"),
        ("external_reference", "unrelated"),
        ("transaction_date", "2024-05-11"),
        ("currency", "USD"),
    ] {
        let original = row["proposed"][field].take();
        row["proposed"][field] = json!(wrong);
        let source = expense::source(&row).unwrap();
        assert!(expense::proof(&row, &source, &[], &posted)
            .unwrap()
            .is_none());
        row["proposed"][field] = original;
    }
}

#[test]
fn legacy_csv_coordinates_require_physical_rows_and_never_guess_workbook_sheets() {
    let mut row = item("1", 2, json!({}));
    row["source"]["sheet"] = Value::Null;
    row["source"]["file"] = json!("register.xlsx");
    assert!(coordinate(&row).is_none());
    row["source"]["file"] = json!("register.CSV");
    assert!(coordinate(&row).is_some_and(|value| value["sheet"] == "CSV"));
    row["source"]["rowBasis"] = json!("import_row");
    assert!(coordinate(&row).is_none());
}
