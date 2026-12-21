use std::cmp::Reverse;

use crate::{valid_chat_pins, ChatSessionFilter, ChatSessionOrder, StdbClient};
use axum::{routing::post, Json, Router};
use serde_json::{json, Value};

#[test]
fn pins_are_bounded_keys_and_not_sql_predicates() {
    assert!(valid_chat_pins("a-b,c_d"));
    for keys in ["", "a,b,", "a' OR true", "a b", &["a"; 21].join(",")] {
        assert!(!valid_chat_pins(keys), "{keys}");
    }
}

fn number(sql: &str, marker: &str) -> Option<u64> {
    sql.split_once(marker)?
        .1
        .split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

async fn history_fixture(sql: String) -> Json<Value> {
    assert!(!sql.contains("ORDER BY"), "{sql}");
    assert!(
        sql.contains("organization_id = 1 AND company_id = 4 AND create_uid = 0x"),
        "{sql}"
    );
    assert!(sql.contains(" AND archived = false"), "{sql}");
    assert!(!sql.contains("module ="), "{sql}");
    let limit = number(&sql, "LIMIT ").unwrap() as usize;
    let low = number(&sql, "id >= ");
    let high = number(&sql, "id <= ");
    let before = number(&sql, "last_message_micros <= ").unwrap_or(u64::MAX);
    let columns = [
        ("id", "U64"),
        ("last_message_micros", "I64"),
        ("title", "String"),
        ("module", "String"),
        ("create_date", "I64"),
    ]
    .into_iter()
    .map(|(name, ty)| json!({"name":{"some":name},"algebraic_type":{(ty):[]}}))
    .collect::<Vec<_>>();
    let mut rows = Vec::new();
    // An old thread just received a reply. All other timestamps and titles
    // tie across multiple page boundaries.
    for id in 1..=310 {
        let time = if id == 1 { 1000 } else { id / 70 + 1 };
        if time > before {
            continue;
        }
        if let (Some(low), Some(high)) = (low, high) {
            if !(low..=high).contains(&id) {
                continue;
            }
        } else if !sql.contains(&format!("id = {id})"))
            && !sql.contains(&format!("id = {id} OR"))
            && !sql.contains(&format!("id = {id} LIMIT"))
        {
            continue;
        }
        rows.push(json!([
            id,
            time,
            if id % 2 == 0 { "Alpha" } else { "Stock" },
            if id < 5 { "inventory" } else { "sales" },
            if id == 2 { 500 } else { id }
        ]));
        if rows.len() == limit {
            break;
        }
    }
    Json(json!([{"schema":{"elements":columns},"rows":rows}]))
}

#[tokio::test]
async fn sort_precedes_pagination_even_for_old_replies_and_duplicate_titles() {
    let app = Router::new().route("/v1/database/test/sql", post(history_fixture));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = StdbClient::new(format!("http://{address}"), "test".into(), "owner".into());
    let actor = "ab".repeat(32);
    for order in [
        ChatSessionOrder::Recent,
        ChatSessionOrder::Created,
        ChatSessionOrder::Title,
        ChatSessionOrder::Module,
    ] {
        let mut ids = Vec::new();
        let mut cursor = None;
        loop {
            let page = client
                .ordered_chat_sessions(
                    1,
                    4,
                    &actor,
                    ChatSessionFilter {
                        archived: false,
                        order,
                        module: None,
                        pins: None,
                    },
                    cursor,
                    30,
                )
                .await
                .unwrap();
            assert!(!page.rows.is_empty());
            ids.extend(page.rows.iter().map(|row| row["id"].as_u64().unwrap()));
            assert!(ids.len() <= 310);
            cursor = page.next_cursor;
            if cursor.is_none() {
                break;
            }
        }
        let mut expected = (1..=310u64).rev().collect::<Vec<_>>();
        if order == ChatSessionOrder::Created {
            expected.sort_by_key(|&id| Reverse(if id == 2 { 500 } else { id }));
        } else {
            expected.rotate_right(1);
        }
        if order == ChatSessionOrder::Title {
            expected.sort_by_key(|id| id % 2);
        }
        if order == ChatSessionOrder::Module {
            expected.sort_by_key(|&id| id >= 5);
        }
        assert_eq!(ids, expected);
    }
    let page = client
        .ordered_chat_sessions(
            1,
            4,
            &actor,
            ChatSessionFilter {
                archived: false,
                order: ChatSessionOrder::Recent,
                module: Some("inventory"),
                pins: None,
            },
            None,
            30,
        )
        .await
        .unwrap();
    assert_eq!(page.rows.len(), 4);
    assert_eq!(page.rows[0]["id"], 1);
    assert!(page.next_cursor.is_none());
    server.abort();
}
