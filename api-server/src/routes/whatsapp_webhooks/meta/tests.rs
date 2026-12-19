use super::*;
use axum::{extract::Path, http::StatusCode, routing::post};
use std::sync::Mutex;

fn config() -> Value {
    json!({
        "organizationId":"1", "companyId":"2", "accountId":"3",
        "businessAccountId":"456", "phoneNumberId":"789",
    })
}

fn configured() -> Vec<Binding> {
    parse_bindings(&json!([config()]).to_string()).unwrap()
}

fn direct() -> Value {
    json!({"id":"wamid.in","from":"14155550101","timestamp":"1000","type":"text","text":{"body":"count"}})
}

#[test]
fn rejects_ambiguous_numbers_or_accounts_and_noncanonical_ids() {
    for (field, value) in [
        ("phoneNumberId", "10"),
        ("accountId", "9"),
        ("organizationId", "99"),
    ] {
        let mut duplicate = config();
        duplicate[field] = json!(value);
        assert!(parse_bindings(&json!([config(), duplicate]).to_string()).is_err());
    }
    for bad in ["0", "03", "1.0", " 3", "18446744073709551616"] {
        let mut invalid = config();
        invalid["accountId"] = json!(bad);
        assert!(parse_bindings(&json!([invalid]).to_string()).is_err());
    }
}

#[test]
fn disabled_or_unscoped_account_does_not_match() {
    let accounts = configured();
    let row = json!({"id":3,"companyId":2,"organizationId":1,"businessAccountId":"456",
        "phoneNumberId":"789","isActive":true,"webhookEnabled":true,"messagingEnabled":true,
        "status":"Active","verificationStatus":"Approved","deletedAt":null});
    assert!(accounts[0].matches_account(&row));
    for (field, bad) in [
        ("organizationId", json!(2)),
        ("companyId", Value::Null),
        ("companyId", json!(5)),
        ("phoneNumberId", json!("12")),
        ("businessAccountId", json!("99")),
        ("messagingEnabled", json!(false)),
        ("webhookEnabled", json!(false)),
        ("isActive", json!(false)),
        ("status", json!("Suspended")),
        ("status", json!("Inactive")),
        ("verificationStatus", json!("Revoked")),
        ("verificationStatus", json!("Expired")),
        ("deletedAt", json!(1)),
    ] {
        let mut invalid = row.clone();
        invalid[field] = bad;
        assert!(!accounts[0].matches_account(&invalid));
    }
}

#[test]
fn challenge_returns_only_the_challenge_for_a_valid_subscription() {
    let uri =
        "/v1/webhooks/whatsapp/reports?hub.mode=subscribe&hub.verify_token=token&hub.challenge=09876"
            .parse()
            .unwrap();
    let query = || Query::<Verification>::try_from_uri(&uri).unwrap().0;
    assert_eq!(verify_challenge(query(), "token").unwrap(), "09876");
    assert!(verify_challenge(query(), "other").is_err());
    assert!(verify_challenge(query(), "").is_err());
    let mut invalid = query();
    invalid.mode = "other".into();
    assert!(verify_challenge(invalid, "token").is_err());
}

#[test]
fn direct_matching_requires_one_active_verified_company_identity() {
    let row = json!({"id":9,"contactId":12,"companyId":2,"kind":"WhatsApp","verificationState":"Verified","archivedAt":null});
    assert_eq!(
        unique_contact(std::slice::from_ref(&row), 2)
            .unwrap()
            .phone_id,
        9
    );
    assert!(unique_contact(std::slice::from_ref(&row), 3).is_none());
    assert!(unique_contact(&[row.clone(), row.clone()], 2).is_none());
    for (key, value) in [
        ("verificationState", json!("Unverified")),
        ("kind", json!("MobileMoney")),
        ("archivedAt", json!(10)),
    ] {
        let mut invalid = row.clone();
        invalid[key] = value;
        assert!(unique_contact(&[invalid], 2).is_none());
    }
}

#[test]
fn direct_updates_exclude_group_content_unsupported_messages_and_unsafe_phones() {
    for (field, value) in [
        ("group_id", "123"),
        ("recipient_type", "group"),
        ("type", "image"),
        ("from", "' or 1 = 1"),
        ("from", "user.123"),
        ("from", "1234567890123456"),
        ("timestamp", "1061"),
    ] {
        let mut row = direct();
        row[field] = json!(value);
        assert!(Item::parse(&row, false, 1000).is_none());
    }
    assert!(Item::parse(&direct(), false, MAX_RETRY_AGE + 1001).is_none());
    let status = json!({"id":"message","timestamp":"1000","recipient_id":"14155550101","status":"sent","recipient_type":"group"});
    assert!(Item::parse(&status, true, 1000).is_none());
}

#[test]
fn nested_group_markers_prevent_direct_routing_but_message_text_is_inert() {
    let mut row = direct();
    row["text"]["body"] = json!("group_id 12");
    assert!(Item::parse(&row, false, 1000).is_some());
    row["context"] = json!({"group_id":"12"});
    assert!(Item::parse(&row, false, 1000).is_none());
    assert!(group_scoped(
        &json!({"metadata":{"recipient_type":"group"}})
    ));
    assert!(group_scoped(&json!({"contacts":[{"group_id":"12"}]})));
    assert!(group_scoped(
        &json!({"recipient_participant_user_id":"123"})
    ));
}

#[test]
fn per_event_replay_keys_ignore_batch_metadata_and_detect_altered_text() {
    let bindings = configured();
    let key = |row: &Value| Item::parse(row, false, 1600).unwrap().key(&bindings[0]);
    let row = direct();
    let mut changed = row.clone();
    changed["metadata"] = json!({"company_id":9});
    assert_eq!(key(&changed), key(&row));
    changed["text"]["body"] = json!("forged");
    assert_eq!(key(&changed).0, key(&row).0);
    assert_ne!(key(&changed).1, key(&row).1);
    let status = |status: &str| {
        let value =
            json!({"id":"wamid.1","recipient_id":"14155550101","timestamp":"1100","status":status});
        Item::parse(&value, true, 1200).unwrap().key(&bindings[0])
    };
    assert_eq!(status("delivered"), status("read"));
    assert_ne!(status("delivered"), status("sent"));
}

#[tokio::test]
async fn mixed_batch_uses_server_resolved_ids_and_only_dispatches_attributed_direct_events() {
    // Exercise both SATS wire formats through StdbClient::query_sql. Account
    // and identity columns use typed sum tags, CRM links use named wrappers.
    fn column(name: &str) -> Value {
        let mut column = json!({"name":{"some":name}});
        let tags: &[&str] = match name {
            "kind" => &["primary", "whatsApp", "mobileMoney"],
            "verification_state" => &["unverified", "pending", "verified", "failed", "optedOut"],
            "company_id" | "deleted_at" | "archived_at" => &["some", "none"],
            _ => return column,
        };
        let variants = tags.iter().map(|&tag| {
            let ty = match (name, tag) {
                ("company_id", "some") => json!({"U64":[]}),
                (_, "some") => json!({"Product":{"elements":[{"name":{"some":"__timestamp_micros_since_unix_epoch__"},"algebraic_type":{"I64":[]}}]}}),
                _ => json!({"Product":{"elements":[]}}),
            };
            json!({"name":{"some":tag},"algebraic_type":ty})
        }).collect::<Vec<_>>();
        column["algebraic_type"] = json!({"Sum":{"variants":variants}});
        column
    }

    async fn sql(headers: HeaderMap, sql: String) -> Json<Value> {
        assert_eq!(headers["authorization"], "Bearer authority-token");
        assert!(sql.contains("organization_id = 1"));
        let row = if sql.contains(" FROM whatsapp_business_account ") {
            assert!(sql.contains("AND id = 3"));
            json!([3,1,[0,2],"456","789",true,true,true,{"active":[]},{"approved":[]},[1,[]],["messages","message_status"]])
        } else if sql.contains(" FROM contact_phone_identity ") {
            assert!(sql.contains("normalized_e164 = '+14155550101'"));
            json!([5, 4, [0, 2], [1, []], [1, []], [2, []]])
        } else if sql.contains(" FROM crm_conversation ") {
            assert!(sql.contains("company_id = 2 AND contact_id = 4"));
            json!([6,{"some":3},{"some":5}])
        } else {
            assert!(sql.contains(" FROM crm_conversation_message "));
            assert!(
                sql.contains("company_id = 2 AND conversation_id = 6 AND direction = 'outbound'")
            );
            json!([7,{"some":"wamid.out"},{"some":8}])
        };
        let fields = sql
            .strip_prefix("SELECT ")
            .unwrap()
            .split_once(" FROM ")
            .unwrap()
            .0;
        let elements: Vec<_> = fields.split(", ").map(column).collect();
        Json(json!([{"schema":{"elements":elements},"rows":[row]}]))
    }
    let calls = Arc::new(Mutex::new(Vec::new()));
    let seen = calls.clone();
    let app = Router::new()
        .route("/v1/database/test-module/sql", post(sql))
        .route("/v1/database/test-module/call/:name",post(move |Path(name): Path<String>, headers:HeaderMap, Json(args):Json<Value>| async move {
            assert_eq!(headers["authorization"],"Bearer authority-token");
            seen.lock().unwrap().push((name,args));
            StatusCode::OK
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut config = crate::session::test_support::test_config(Some("authority-token"));
    config.stdb_host = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let state = AppState::new(config);
    let mut group = direct();
    group["group_id"] = json!("group");
    let mut incoming = direct();
    incoming["contactId"] = json!(999);
    let change = json!({"field":"messages","value":{
        "metadata":{"phone_number_id":"789"},"messaging_product":"whatsapp","messages":[group,incoming],
        "statuses":[
            {"id":"wamid.out","timestamp":"1001","recipient_id":"14155550101","status":"read","operationalMessageId":998},
            {"id":"wamid.unknown","timestamp":"1002","recipient_id":"14155550101","status":"sent"}
        ]
    }});
    let body = json!({"object":"whatsapp_business_account","entry":[
        {"id":"457","changes":[change.clone()]},{"id":"456","changes":[change]}
    ]});
    let envelope = parse_batch(body.to_string().as_bytes()).unwrap();
    let result = process_batch(&state, envelope, &configured(), 1600)
        .await
        .unwrap();
    server.abort();
    assert_eq!(result.0, json!({"processed":2,"skipped":3}));
    let calls = calls.lock().unwrap();
    assert_eq!(calls.len(), 2);
    assert_eq!(calls[0].0, "receive_crm_provider_message");
    assert_eq!(calls[0].1[0], 1);
    let incoming = &calls[0].1[1];
    assert_eq!(incoming["provider_account_id"], 3);
    assert_eq!(incoming["contact_id"], 4);
    assert_eq!(incoming["phone_identity_id"], 5);
    assert_eq!(incoming["body"], "count");
    assert_eq!(calls[1].0, "record_crm_provider_delivery");
    let delivery = &calls[1].1[1];
    assert_eq!(delivery["conversation_id"], 6);
    assert_eq!(delivery["conversation_message_id"], 7);
    assert_eq!(delivery["operational_message_id"], 8);
    assert_eq!(delivery["status"], "delivered");
}

#[tokio::test]
async fn groups_require_one_registered_provider_matching_the_authenticated_server() {
    async fn sql(headers: HeaderMap, sql: String) -> (HeaderMap, Json<Value>) {
        assert_eq!(headers["authorization"], "Bearer authority-token");
        let mut reply = HeaderMap::new();
        reply.insert("spacetime-identity", "ab".repeat(32).parse().unwrap());
        if sql == "SELECT id FROM organization LIMIT 1" {
            return (reply, Json(json!([])));
        }
        assert!(sql.contains("FROM crm_provider_principal WHERE organization_id = 1"));
        assert!(sql.contains("AND is_active = true"));
        let identity = json!([{"__identity__":format!("0x{}","ab".repeat(32))}]);
        let rows = if sql.contains("provider_account_id = 3") {
            json!([identity])
        } else if sql.contains("provider_account_id = 4") {
            json!([identity, identity])
        } else {
            json!([["cd".repeat(32)]])
        };
        (
            reply,
            Json(
                json!([{"schema":{"elements":[{"name":{"some":"executor_identity"}}]},"rows":rows}]),
            ),
        )
    }
    let app = Router::new().route("/v1/database/test-module/sql", post(sql));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = StdbClient::new(
        format!("http://{}", listener.local_addr().unwrap()),
        "test-module".into(),
        "authority-token".into(),
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let mut binding = configured().remove(0);
    assert!(verify_principal(&client, &binding).await.unwrap());
    binding.account_id = 4;
    assert!(!verify_principal(&client, &binding).await.unwrap());
    binding.account_id = 5;
    assert!(!verify_principal(&client, &binding).await.unwrap());
    server.abort();
    assert!(subscribed(
        &json!({"subscribedWebhookEvents":["messages"]}),
        "messages"
    ));
    assert!(!subscribed(
        &json!({"subscribedWebhookEvents":["message_status"]}),
        "messages"
    ));
}
