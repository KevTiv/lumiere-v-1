use super::*;

fn count() -> Target {
    Target {
        kind: Kind::Warehouse,
        id: 45,
        company: 7,
    }
}

#[test]
fn links_open_only_the_canonical_authenticated_company_review() {
    let origin = "https://erp.example";
    let target = count();
    let task = Target {
        kind: Kind::Task,
        ..target
    };
    assert!(target.body(origin).unwrap().ends_with(
        "https://erp.example/warehouse?tab=cycle-counts&reviewIntent=45&reviewCompany=7"
    ));
    assert!(task
        .body(origin)
        .unwrap()
        .ends_with("https://erp.example/approvals?taskId=45&taskCompany=7"));
    assert_ne!(target.key(), task.key());
    for origin in [
        "http://erp.example",
        "https://other@erp.example",
        "https://erp.example/path",
        "https://erp.example?company=2",
    ] {
        assert!(target.body(origin).is_err());
    }
    let key = target.key();
    assert_eq!(
        Target::from_key(&key, 7).unwrap().body(origin).unwrap(),
        target.body(origin).unwrap()
    );
    assert!(Target::from_key(&format!("{key}&reviewCompany=8"), 7).is_err());
    assert!(Target::from_key("lumiere:staff-review:v1:warehouse:0", 7).is_err());
}

#[test]
fn warehouse_review_requires_same_requester_and_pending_manager_assignment() {
    let actor = "aa".repeat(32);
    let manager = "bb".repeat(32);
    let row = json!({"organizationId":3, "id":45, "companyId":7, "createUid":actor,
        "opType":"cycle_count_line", "status":"awaiting_approval",
        "metadata":json!({"review":"manager", "reviewer":manager}).to_string()});
    let target = count();
    assert_eq!(target.reviewer(&row, 3, &actor).unwrap(), manager);
    assert!(target.reviewer(&row, 3, &manager).is_err());
    for (field, invalid) in [
        ("companyId", json!(8)),
        ("organizationId", json!(6)),
        ("id", json!(99)),
        ("status", json!("applied")),
        ("opType", json!("barcode_scan")),
        ("metadata", Value::Null),
        (
            "metadata",
            json!(json!({"review":"other","reviewer":manager}).to_string()),
        ),
        (
            "metadata",
            json!(json!({"review":"manager","reviewer":actor}).to_string()),
        ),
    ] {
        let mut changed = row.clone();
        changed[field] = invalid;
        assert!(target.reviewer(&changed, 3, &actor).is_err(), "{field}");
    }
}

#[test]
fn workflow_needs_one_actual_claimant_and_never_uses_an_unassigned_candidate() {
    let actor = "aa".repeat(32);
    let manager = "bb".repeat(32);
    let mut row = json!({"organizationId":3, "id":45, "companyId":7, "requestedBy":actor,
        "claimedBy":manager, "status":{"Claimed":[]}});
    let target = Target {
        kind: Kind::Task,
        ..count()
    };
    assert_eq!(target.reviewer(&row, 3, &actor).unwrap(), manager);
    row["claimedBy"] = json!(actor);
    assert!(target.reviewer(&row, 3, &actor).is_err());
    row["claimedBy"] = Value::Null;
    assert!(target.reviewer(&row, 3, &actor).is_err());
    row["claimedBy"] = json!(manager);
    row["status"] = json!("Approved");
    assert!(target.reviewer(&row, 3, &actor).is_err());
}

#[test]
fn staff_recipient_is_unique_verified_and_bound_to_the_actual_phone() {
    let user = "bb".repeat(32);
    let entry = json!({"organizationId":3,"companyId":7,"userIdentity":user,"conversationId":4,
        "phoneIdentityId":5,"e164Sha256":hex::encode(Sha256::digest(b"+250788123456"))});
    let encoded = json!([entry]).to_string();
    let binding = Binding::select(&encoded, 3, 7, &user).unwrap();
    assert!(Binding::select(&encoded, 3, 8, &user).is_err());
    assert!(Binding::select(&encoded, 9, 7, &user).is_err());
    assert!(Binding::select(&json!([entry, entry]).to_string(), 3, 7, &user).is_err());
    let conversation =
        json!({"id":4,"contactId":6,"phoneIdentityId":5,"channel":"WhatsApp","status":"open"});
    let phone = json!({"id":5,"contactId":6,"kind":"WhatsApp","archivedAt":null,
        "verificationState":"Verified","normalizedE164":"+250788123456"});
    binding.verify(&conversation, &phone).unwrap();
    for (field, invalid) in [
        ("contactId", json!(23)),
        ("verificationState", json!("Unverified")),
        ("archivedAt", json!(123)),
        ("normalizedE164", json!("+250788123457")),
    ] {
        let mut changed = phone.clone();
        changed[field] = invalid;
        assert!(binding.verify(&conversation, &changed).is_err(), "{field}");
    }
}

#[test]
fn requests_have_no_recipient_or_decision_authority() {
    let input = json!({"organizationId":"3","companyId":"7","expectedActor":"ab".repeat(32)});
    assert!(serde_json::from_value::<Request>(input.clone()).is_ok());
    for field in [
        "reviewer",
        "phone",
        "recipient",
        "conversationId",
        "body",
        "decision",
        "link",
    ] {
        let mut changed = input.clone();
        changed[field] = json!("caller choice");
        assert!(
            serde_json::from_value::<Request>(changed).is_err(),
            "{field}"
        );
    }
}
