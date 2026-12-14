//! Personalized ordering over unordered SpacetimeDB HTTP SQL.
//!
//! Only the compact sort keys are scanned. Fetch full rows after ranking, with
//! the original actor predicate and payload budget. Never sort an arbitrary
//! LIMIT sample as if it were the complete history.

use std::{cmp::Reverse, collections::BTreeSet};

use super::{
    actor_scope, chat_row_id, read_ids, valid_chat_key, StdbClient, MAX_BATCH_BYTES,
    MAX_PAGE_BYTES, MAX_PAGE_ROWS, SESSION_COLUMNS,
};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use serde_json::Value;

const WINDOW: usize = 128;
const MAX_PROBES: usize = 256;
const KEY_COLUMNS: &str = "id, last_message_micros, write_date";

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum ChatSessionOrder {
    Recent,
    Title,
    Module,
    Created,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct ChatSessionCursor {
    pub id: u64,
    pub micros: i64,
}

pub struct ChatSessionFilter<'a> {
    pub archived: bool,
    pub module: Option<&'a str>,
    pub order: ChatSessionOrder,
    pub pins: Option<&'a str>,
}

pub struct OrderedChatPage {
    pub rows: Vec<Value>,
    pub next_cursor: Option<ChatSessionCursor>,
}

// A pin is a local bookmark, never authority to access a thread.
pub fn valid_chat_pins(keys: &str) -> bool {
    keys.split(',').count() <= 20 && keys.split(',').all(valid_chat_key)
}

#[derive(Eq, PartialEq, Ord, PartialOrd)]
struct Rank {
    prefix: String,
    activity: Reverse<i64>,
    id: Reverse<u64>,
}

impl Rank {
    fn new(row: &Value, order: ChatSessionOrder) -> Result<Self> {
        let prefix = match order {
            ChatSessionOrder::Title => row["title"].as_str(),
            ChatSessionOrder::Module => row["module"].as_str(),
            _ => None,
        };
        let timestamp = |value: &Value| {
            value["microsSinceUnixEpoch"]
                .as_i64()
                .or_else(|| value.as_i64())
        };
        let activity = if order == ChatSessionOrder::Created {
            timestamp(&row["createDate"]).context("chat session creation time is missing")?
        } else {
            row["lastMessageMicros"]
                .as_i64()
                .filter(|value| *value > 0)
                .or_else(|| timestamp(&row["writeDate"]))
                .context("chat session activity is missing")?
        };
        Ok(Self {
            prefix: prefix.unwrap_or_default().trim().to_lowercase(),
            activity: Reverse(activity),
            id: Reverse(chat_row_id(row)?),
        })
    }

    fn cursor(&self) -> ChatSessionCursor {
        ChatSessionCursor {
            id: self.id.0,
            micros: self.activity.0,
        }
    }
}

impl StdbClient {
    pub async fn ordered_chat_sessions(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        filter: ChatSessionFilter<'_>,
        cursor: Option<ChatSessionCursor>,
        limit: usize,
    ) -> Result<OrderedChatPage> {
        ensure!(
            (1..MAX_PAGE_ROWS).contains(&limit),
            "invalid chat history limit"
        );
        ensure!(
            filter.module.is_none_or(valid_chat_key),
            "invalid chat module"
        );
        let mut scope = format!(
            "{} AND archived = {}",
            actor_scope(org, company, actor, "create_uid")?,
            filter.archived
        );
        if let Some(keys) = filter.pins {
            ensure!(valid_chat_pins(keys), "invalid chat pins");
            let clauses = keys
                .split(',')
                .map(|key| format!("session_key = '{key}'"))
                .collect::<Vec<_>>();
            scope.push_str(&format!(" AND ({})", clauses.join(" OR ")));
        }
        let mut columns = match filter.order {
            ChatSessionOrder::Created => "id, create_date",
            _ => KEY_COLUMNS,
        }
        .to_owned();
        if filter.module.is_some() || filter.order == ChatSessionOrder::Module {
            columns.push_str(", module");
        }
        if filter.order == ChatSessionOrder::Title {
            columns.push_str(", title");
        }
        let client = self.with_query_limits(WINDOW + 1, MAX_BATCH_BYTES)?;
        // A cursor never puts a conversation title in a URL or access log.
        // Look up that part of the key under the same owner predicate.
        let after = if let Some(cursor) = cursor {
            let prefix = match filter.order {
                ChatSessionOrder::Module | ChatSessionOrder::Title => {
                    let rows = client.query_sql(&format!(
                        "SELECT {columns} FROM ai_chat_session WHERE {scope} AND id = {} LIMIT 1", cursor.id
                    )).await?;
                    Rank::new(
                        rows.first().context("chat history cursor expired")?,
                        filter.order,
                    )?
                    .prefix
                }
                _ => String::new(),
            };
            Some(Rank {
                prefix,
                activity: Reverse(cursor.micros),
                id: Reverse(cursor.id),
            })
        } else {
            None
        };
        let mut predicate = scope.clone();
        if let (ChatSessionOrder::Recent, Some(cursor)) = (filter.order, cursor) {
            predicate.push_str(&format!(" AND last_message_micros <= {}", cursor.micros))
        }
        // Split a full unordered sample at its median ID. This also handles IDs
        // spread across the full u64 range, with a hard budget on SQL probes.
        let mut windows = vec![(1, u64::MAX)];
        let mut ranked = BTreeSet::new();
        let mut probes = 0;
        while let Some((low, high)) = windows.pop() {
            probes += 1;
            ensure!(probes <= MAX_PROBES, "chat history sort budget exhausted");
            let rows = client.query_sql(&format!(
                "SELECT {columns} FROM ai_chat_session WHERE {predicate} AND id >= {low} AND id <= {high} LIMIT {}", WINDOW + 1
            )).await?;
            if rows.len() > WINDOW {
                let mut ids = rows.iter().map(chat_row_id).collect::<Result<Vec<_>>>()?;
                let (_, pivot, _) = ids.select_nth_unstable(WINDOW / 2);
                ensure!((low..high).contains(pivot), "invalid chat history interval");
                windows.push((low, *pivot));
                windows.push((*pivot + 1, high));
                continue;
            }
            for row in rows {
                if filter
                    .module
                    .is_some_and(|module| row["module"].as_str() != Some(module))
                {
                    continue;
                }
                let rank = Rank::new(&row, filter.order)?;
                ensure!(
                    (low..=high).contains(&rank.id.0),
                    "chat session escaped its page"
                );
                if after.as_ref().is_some_and(|anchor| rank <= *anchor) {
                    continue;
                }
                ranked.insert(rank);
                if ranked.len() > limit + 1 {
                    ranked.pop_last();
                }
            }
        }
        let ids = ranked.iter().take(limit).map(|key| key.id.0).collect();
        let rows = read_ids(
            self,
            "ai_chat_session",
            &format!("{SESSION_COLUMNS}, last_message_micros"),
            &scope,
            ids,
            MAX_PAGE_BYTES,
        )
        .await?;
        let next_cursor = if rows.len() < ranked.len() {
            rows.last()
                .map(chat_row_id)
                .transpose()?
                .and_then(|id| ranked.iter().find(|key| key.id.0 == id).map(Rank::cursor))
        } else {
            None
        };
        Ok(OrderedChatPage { rows, next_cursor })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn legacy_threads_fall_back_to_their_original_write_clock() {
        let row = json!({"id":4, "lastMessageMicros":0, "writeDate":{"microsSinceUnixEpoch":45}});
        let mut updated = row.clone();
        updated["lastMessageMicros"] = json!(17);
        let activity = |value| {
            Rank::new(value, ChatSessionOrder::Recent)
                .unwrap()
                .activity
                .0
        };
        assert_eq!(activity(&row), 45);
        assert_eq!(activity(&updated), 17);
    }
}
