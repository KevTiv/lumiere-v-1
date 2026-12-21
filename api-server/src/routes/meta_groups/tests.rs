use super::*;

fn proof() -> Change {
    // Independent HMAC vector produced by Node over JSON.stringify(strings).
    Change {
        action: Action::Enable,
        group_id: "group-id".into(),
        subject: Some("Store • Montréal".into()),
        grant_id: None,
        expires_at: Some(1800),
        proof: Some("8ea490481a6a68bca0a72c4f03c84c9bcf468469ff2fea9e3a387a6a8987e813".into()),
    }
}

#[test]
fn read_permission_cannot_grant_or_enable_replies() {
    let mut access = FieldAccessContext {
        role_permissions: vec![
            "integrations:read".into(),
            "operational_message:read".into(),
        ],
        ..Default::default()
    };
    assert!(permissions(&access, false));
    assert!(!permissions(&access, true));
    access.role_permissions.push("integrations:write".into());
    assert!(permissions(&access, true));
    access.role_permissions.remove(1);
    assert!(!permissions(&access, false));
    assert!(!permissions(&access, true));
}

#[test]
fn enabling_needs_fresh_sdk_proof_bound_to_the_exact_account_and_group() {
    let secret = "abcdefghijklmnopqrstuvwxyz012345";
    let number = Number::new(1, 2, 3, "456", "789");
    assert!(proof().verify(&number, 1500, secret).is_ok());
    for wrong in [
        Number::new(2, 2, 3, "456", "789"),
        Number::new(1, 4, 3, "456", "789"),
        Number::new(1, 2, 5, "456", "789"),
        Number::new(1, 2, 3, "1", "789"),
        Number::new(1, 2, 3, "456", "2"),
    ] {
        assert!(proof().verify(&wrong, 1500, secret).is_err());
    }
    assert!(proof().verify(&number, 1500, "").is_err());
    assert!(proof().verify(&number, 1499, secret).is_err());
    assert!(proof().verify(&number, 1800, secret).is_err());
    let mut changed = proof();
    changed.subject = Some("Different group".into());
    assert!(changed.verify(&number, 1500, secret).is_err());
    let mut changed = proof();
    changed.group_id = "another-id".into();
    assert!(changed.verify(&number, 1500, secret).is_err());
    changed.grant_id = Some(7);
    changed.action = Action::AllowReplies;
    assert!(changed.verify(&number, 1500, secret).is_err());
    changed.action = Action::Disable;
    assert!(changed.verify(&number, 1801, "").is_ok());
    changed.action = Action::StopReplies;
    assert!(changed.verify(&number, 1801, "").is_ok());
}

#[tokio::test]
async fn postgres_grants_isolate_scope_windows_retries_replies_and_revocation() {
    let Some(db) = crate::work_store::test_connection().await else {
        return;
    };
    // Other suites install the shared schema in parallel. Use the same
    // migration lock before touching both tables in this rollback fixture.
    db.batch_execute("BEGIN; SELECT pg_advisory_xact_lock(54738116290011)")
        .await
        .unwrap();
    let number = Number::new(318961431, 2, 3, "456", "789");
    let other = Number::new(318961431, 7, 3, "456", "789");
    let group = "group-id";
    let mut change = proof();
    let now = chrono::Utc::now().timestamp();
    let message = |timestamp| Incoming {
        timestamp,
        body: "till count",
        contact: 42,
        phone_identity: 43,
        wamid: "wamid.1",
    };
    assert!(!number.insert(&db, group, message(now)).await.unwrap());
    number.change(&db, "admin", &change).await.unwrap();
    assert!(number.change(&db, "admin", &change).await.is_err());
    let grants = number.grants(&db).await.unwrap();
    assert_eq!(grants.len(), 1);
    assert_eq!(grants[0]["allowReplies"], false);
    assert!(other.grants(&db).await.unwrap().is_empty());
    let grant = grants[0]["grantId"]
        .as_str()
        .unwrap()
        .parse::<i64>()
        .unwrap();
    change.grant_id = Some(grant);
    use super::members::authorize_group;
    let digest = "a".repeat(64);
    assert!(!authorize_group(&db, &number, grant, group, "admin", None)
        .await
        .unwrap());
    assert!(
        authorize_group(&db, &other, grant, group, "admin", Some(&digest))
            .await
            .is_err()
    );
    assert!(
        authorize_group(&db, &number, grant, group, "admin", Some(&digest))
            .await
            .unwrap()
    );
    assert!(
        !authorize_group(&db, &number, grant, group, "other", Some(&digest))
            .await
            .unwrap()
    );
    assert!(!number.insert(&db, group, message(now - 120)).await.unwrap());
    db.execute("UPDATE work.meta_group_access SET enabled_at=clock_timestamp()-interval '3 days' WHERE id=$1",&[&grant]).await.unwrap();
    assert!(number.insert(&db, group, message(now - 5)).await.unwrap());
    assert!(!number.insert(&db, group, message(now - 5)).await.unwrap());
    assert!(!number.insert(&db, "other", message(now - 5)).await.unwrap());
    let messages = number.history(&db, grant, None).await.unwrap();
    assert_eq!(messages["messages"].as_array().unwrap().len(), 1);
    assert_eq!(messages["messages"][0]["contactId"], "42");
    let message_id = messages["messages"][0]["id"]
        .as_str()
        .unwrap()
        .parse::<i64>()
        .unwrap();
    let active = [(3, "456".into(), "789".into())];
    let org = 318961431;
    assert_eq!(
        current_report(&db, org, 2, message_id, &active)
            .await
            .unwrap(),
        ("wamid.1".into(), "till count".into(), 42)
    );
    assert!(current_report(&db, org, 7, message_id, &active)
        .await
        .is_err());
    assert!(current_report(&db, org + 1, 2, message_id, &active)
        .await
        .is_err());
    assert!(current_report(&db, org, 2, message_id, &[]).await.is_err());
    let mismatched = [
        (3, "456".into(), "111".into()),
        (4, "456".into(), "789".into()),
        (3, "555".into(), "789".into()),
    ];
    assert!(current_report(&db, org, 2, message_id, &mismatched)
        .await
        .is_err());
    assert_eq!(
        other.history(&db, grant, None).await.unwrap()["messages"],
        json!([])
    );
    assert!(check_reply(&db, &number, group, "wamid.1", false)
        .await
        .is_err());
    change.action = Action::AllowReplies;
    number.change(&db, "admin", &change).await.unwrap();
    assert!(check_reply(&db, &number, group, "wamid.1", false)
        .await
        .is_ok());
    assert!(check_reply(&db, &other, group, "wamid.1", false)
        .await
        .is_err());
    assert!(check_reply(&db, &number, group, "wamid.unknown", false)
        .await
        .is_err());
    assert!(number
        .insert(
            &db,
            group,
            Incoming {
                wamid: "wamid.old",
                ..message(now - 90_000)
            }
        )
        .await
        .unwrap());
    assert!(check_reply(&db, &number, group, "wamid.old", false)
        .await
        .is_err());
    assert!(check_reply(&db, &number, group, "wamid.old", true)
        .await
        .is_ok());
    change.action = Action::Disable;
    number.change(&db, "admin", &change).await.unwrap();
    assert!(authorize_group(&db, &number, grant, group, "admin", None)
        .await
        .is_err());
    assert!(current_report(&db, org, 2, message_id, &active)
        .await
        .is_err());
    assert!(check_reply(&db, &number, group, "wamid.old", true)
        .await
        .is_err());
    assert!(check_reply(&db, &number, group, "wamid.1", false)
        .await
        .is_err());
    assert_eq!(
        number.history(&db, grant, None).await.unwrap()["messages"],
        json!([])
    );
    number.change(&db, "admin", &proof()).await.unwrap();
    assert!(current_report(&db, org, 2, message_id, &active)
        .await
        .is_err());
    assert!(number.change(&db, "stale client", &change).await.is_err());
    let next = number.grants(&db).await.unwrap()[0]["grantId"]
        .as_str()
        .unwrap()
        .parse::<i64>()
        .unwrap();
    assert_ne!(grant, next);
    assert!(!number.insert(&db, group, message(now - 5)).await.unwrap());
    assert_eq!(
        number.history(&db, next, None).await.unwrap()["messages"],
        json!([])
    );
    db.batch_execute("ROLLBACK").await.unwrap();
}
