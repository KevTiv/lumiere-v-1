//! Bounded SQL reads over the private Assistant transcript tables.

pub(crate) mod session_order;

use anyhow::{ensure, Context, Result};
use lumiere_policy_core::withheld_answer::{
    is_withheld_answer_notice, WITHHELD_VERIFICATION_OUTCOMES,
};
use serde_json::Value;

use crate::{normalize_spacetime_identity_header, StdbClient, StdbClientError};

const SESSION_COLUMNS: &str =
    "id, organization_id, company_id, session_key, title, route, module, active_tab, archived, create_date, write_date";
const MESSAGE_COLUMNS: &str =
    "id, organization_id, company_id, session_key, role, content, sources_json, model, duration_ms, status, create_date, metadata, turn_id";
const CONTEXT_COLUMNS: &str = "id, role, content, status, metadata, model, sources_json, turn_id";
const MESSAGE_PREVIEW_COLUMNS: &str =
    "id, organization_id, company_id, session_key, role, status, create_date, turn_id";
const SESSION_PREVIEW_COLUMNS: &str =
    "id, organization_id, company_id, session_key, archived, create_date, write_date";
const MAX_CONTEXT_BYTES: usize = 512 * 1024;
const MAX_PAGE_ROWS: usize = 64;
const MODULE_SESSION_SCAN_ROWS: usize = 30;
const PAYLOAD_BATCH_ROWS: usize = 8;
const MAX_BATCH_BYTES: usize = 512 * 1024;
const MAX_LEGACY_ROW_BYTES: usize = 2 * 1024 * 1024;
// Reserve space for the response wrapper, cursor and commas between rows.
const MAX_PAGE_BYTES: usize = 512 * 1024 - 256;

pub struct ChatMessagePage {
    pub rows: Vec<Value>,
    pub next_cursor: Option<u64>,
}

pub fn valid_chat_key(key: &str) -> bool {
    !key.is_empty()
        && key.len() <= 150
        && key
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
}

pub fn chat_row_id(row: &Value) -> Result<u64> {
    row.get("id")
        .and_then(|id| id.as_u64().or_else(|| id.as_str()?.parse().ok()))
        .filter(|id| *id > 0)
        .context("chat history row has no numeric ID")
}

/// Gate rejections saved before #442 were stored as completed. Transcript rows
/// are append-only, so history is corrected on read: an assistant message whose
/// saved verification outcome is blocked/requires_review, or whose text is a
/// withheld notice, is reported as failed. Stored rows are never rewritten.
/// Returns true when the row was reclassified.
pub fn reclassify_withheld_message(row: &mut Value) -> bool {
    let Some(fields) = row.as_object_mut() else {
        return false;
    };
    if fields
        .get("role")
        .and_then(Value::as_str)
        .is_some_and(|role| role != "assistant")
    {
        return false;
    }
    let notice = fields
        .get("content")
        .and_then(Value::as_str)
        .is_some_and(is_withheld_answer_notice);
    let blocked = fields
        .get("metadata")
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .is_some_and(|metadata| {
            ["answerVerification", "verification"].iter().any(|key| {
                metadata[*key]["outcome"]
                    .as_str()
                    .is_some_and(|outcome| WITHHELD_VERIFICATION_OUTCOMES.contains(&outcome))
            })
        });
    if !(notice || blocked) {
        return false;
    }
    if fields.contains_key("status") || fields.contains_key("content") {
        fields.insert("status".into(), Value::String("failed".into()));
    }
    fields.insert("withheldReclassified".into(), Value::Bool(true));
    true
}

fn reclassify_withheld(rows: &mut [Value]) {
    for row in rows {
        reclassify_withheld_message(row);
    }
}

fn actor_scope(org: u64, company: u64, actor: &str, actor_column: &str) -> Result<String> {
    ensure!(
        org > 0 && company > 0,
        "chat history requires an organization and company"
    );
    let actor =
        normalize_spacetime_identity_header(actor).context("invalid chat history identity")?;
    Ok(format!(
        "organization_id = {org} AND company_id = {company} AND {actor_column} = 0x{actor}"
    ))
}

fn thread_scope(
    org: u64,
    company: u64,
    actor: &str,
    key: &str,
    actor_column: &str,
) -> Result<String> {
    ensure!(valid_chat_key(key), "invalid chat session key");
    let scope = actor_scope(org, company, actor, actor_column)?;
    Ok(format!("{scope} AND session_key = '{key}'"))
}

async fn select_ids(
    client: &StdbClient,
    table: &str,
    predicate: &str,
    low: u64,
    high: u64,
    limit: usize,
    newest_first: bool,
) -> Result<Vec<u64>> {
    ensure!(
        (1..=MAX_PAGE_ROWS).contains(&limit),
        "invalid chat history limit"
    );
    crate::id_window::select_ids(client, table, predicate, low, high, limit, newest_first).await
}

async fn read_ids(
    client: &StdbClient,
    table: &str,
    columns: &str,
    predicate: &str,
    ids: Vec<u64>,
    max_bytes: usize,
) -> Result<Vec<Value>> {
    let bounded = client.with_query_limits(PAYLOAD_BATCH_ROWS, MAX_BATCH_BYTES)?;
    let single = client.with_query_limits(1, MAX_LEGACY_ROW_BYTES)?;
    let mut result = Vec::with_capacity(ids.len());
    let mut total_bytes = 0_usize;
    'payload: for batch in ids.chunks(PAYLOAD_BATCH_ROWS) {
        let terms = batch
            .iter()
            .map(|id| format!("id = {id}"))
            .collect::<Vec<_>>();
        let sql = format!(
            "SELECT {columns} FROM {table} WHERE {predicate} AND ({}) LIMIT {}",
            terms.join(" OR "),
            batch.len(),
        );
        let mut rows = match bounded.query_sql(&sql).await {
            Ok(rows) => rows,
            Err(error) if exceeds_query_bytes(&error) => {
                let mut rows = Vec::new();
                let mut bytes = 0;
                for id in batch {
                    let sql = format!(
                        "SELECT {columns} FROM {table} WHERE {predicate} AND id = {id} LIMIT 1"
                    );
                    let returned = match single.query_sql(&sql).await {
                        Ok(rows) => rows,
                        Err(error) if exceeds_query_bytes(&error) => {
                            let columns = if table == "ai_chat_message" {
                                MESSAGE_PREVIEW_COLUMNS
                            } else {
                                SESSION_PREVIEW_COLUMNS
                            };
                            let sql = format!(
                                "SELECT {columns} FROM {table} WHERE {predicate} AND id = {id} LIMIT 1"
                            );
                            let mut rows = bounded.query_sql(&sql).await?;
                            for row in &mut rows {
                                bound_legacy_row(row);
                            }
                            rows
                        }
                        Err(error) => return Err(error),
                    };
                    for mut row in returned {
                        let mut size = serde_json::to_vec(&row)?.len();
                        if size > max_bytes {
                            bound_legacy_row(&mut row);
                            size = serde_json::to_vec(&row)?.len();
                        }
                        bytes += size;
                        rows.push(row);
                    }
                    if bytes > max_bytes {
                        break;
                    }
                }
                rows
            }
            Err(error) => return Err(error),
        };
        for id in batch {
            let Some(index) = rows
                .iter()
                .position(|row| chat_row_id(row).ok() == Some(*id))
            else {
                continue;
            };
            let row = rows.swap_remove(index);
            let mut row = row;
            // Oversized legacy records remain reachable by ID. Show a bounded
            // transcript preview and omit large card payloads for that row.
            if serde_json::to_vec(&row)?.len() > max_bytes {
                bound_legacy_row(&mut row);
            }
            total_bytes += serde_json::to_vec(&row)?.len();
            if total_bytes > max_bytes {
                break 'payload;
            }
            result.push(row);
        }
        ensure!(rows.is_empty(), "chat history row escaped its page");
    }
    Ok(result)
}

fn newest_page_cursor(rows: &[Value], selected: usize, more_ids: bool) -> Result<Option<u64>> {
    if more_ids || rows.len() < selected {
        return rows.last().map(chat_row_id).transpose();
    }
    Ok(None)
}

fn exceeds_query_bytes(error: &anyhow::Error) -> bool {
    matches!(error.downcast_ref(), Some(StdbClientError::QueryByteLimit))
}

fn bound_legacy_row(row: &mut Value) {
    if let Some(fields) = row.as_object_mut() {
        for field in ["sourcesJson", "metadata"] {
            if fields.contains_key(field) {
                fields.insert(field.into(), Value::Null);
            }
        }
        for (field, limit) in [
            ("content", 48 * 1024),
            ("title", 512),
            ("route", 2048),
            ("module", 150),
            ("activeTab", 150),
            ("model", 256),
        ] {
            if let Some(value) = fields.get_mut(field) {
                if let Some(text) = value.as_str() {
                    *value = Value::String(text[..text.floor_char_boundary(limit)].to_owned());
                }
            }
        }
        if fields.contains_key("role") && !fields.contains_key("content") {
            fields.insert("content".into(), Value::String(String::new()));
        }
        fields.insert("historyTruncated".into(), Value::Bool(true));
    }
}

impl StdbClient {
    /// Requires the database owner token. Callers authorize current company access
    /// before passing an authenticated actor identity to these private-table reads.
    pub async fn chat_session(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        key: &str,
    ) -> Result<Option<Value>> {
        let scope = thread_scope(org, company, actor, key, "create_uid")?;
        let client = self.with_query_limits(1, 32 * 1024)?;
        let ids = client
            .query_sql(&format!(
                "SELECT id FROM ai_chat_session WHERE {scope} LIMIT 2"
            ))
            .await?;
        let ids = ids.iter().map(chat_row_id).collect::<Result<Vec<_>>>()?;
        let rows = read_ids(
            self,
            "ai_chat_session",
            SESSION_COLUMNS,
            &scope,
            ids,
            MAX_PAGE_BYTES,
        )
        .await?;
        Ok(rows.into_iter().next())
    }

    pub async fn chat_sessions_page(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        archived: bool,
        module: Option<&str>,
        before: Option<u64>,
        limit: usize,
    ) -> Result<ChatMessagePage> {
        ensure!(
            (1..MAX_PAGE_ROWS).contains(&limit),
            "invalid chat history limit"
        );
        ensure!(module.is_none_or(valid_chat_key), "invalid chat module");
        let scope = format!(
            "{} AND archived = {archived}",
            actor_scope(org, company, actor, "create_uid")?
        );
        let high = before.map_or(u64::MAX, |id| id.saturating_sub(1));
        // A module is a SATS Option<String>. Native SQL cannot compare it to
        // a text literal. Read one bounded page and filter the decoded rows.
        // A filtered page can be empty while older IDs remain.
        let scan_limit = if module.is_some() {
            limit.max(MODULE_SESSION_SCAN_ROWS)
        } else {
            limit
        };
        let mut ids = select_ids(
            self,
            "ai_chat_session",
            &scope,
            1,
            high,
            scan_limit + 1,
            true,
        )
        .await?;
        let remaining = ids.len() > scan_limit;
        ids.truncate(scan_limit);
        let selected = ids.len();
        let mut rows = read_ids(
            self,
            "ai_chat_session",
            SESSION_COLUMNS,
            &scope,
            ids,
            MAX_PAGE_BYTES,
        )
        .await?;
        let mut next_cursor = newest_page_cursor(&rows, selected, remaining)?;
        if let Some(module) = module {
            rows.retain(|row| row.get("module").and_then(Value::as_str) == Some(module));
            if rows.len() > limit {
                rows.truncate(limit);
                next_cursor = rows.last().map(chat_row_id).transpose()?;
            }
        }
        Ok(ChatMessagePage { rows, next_cursor })
    }

    pub async fn chat_message(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        key: &str,
        id: u64,
    ) -> Result<Option<Value>> {
        let scope = thread_scope(org, company, actor, key, "created_by")?;
        let mut rows = read_ids(
            self,
            "ai_chat_message",
            MESSAGE_COLUMNS,
            &scope,
            vec![id],
            MAX_PAGE_BYTES,
        )
        .await?;
        reclassify_withheld(&mut rows);
        Ok(rows.into_iter().next())
    }

    pub async fn chat_message_page(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        key: &str,
        before: Option<u64>,
        limit: usize,
    ) -> Result<Vec<Value>> {
        let scope = thread_scope(org, company, actor, key, "created_by")?;
        let high = before.map_or(u64::MAX, |id| id.saturating_sub(1));
        let ids = select_ids(self, "ai_chat_message", &scope, 1, high, limit, true).await?;
        let mut rows = read_ids(
            self,
            "ai_chat_message",
            CONTEXT_COLUMNS,
            &scope,
            ids,
            MAX_CONTEXT_BYTES,
        )
        .await?;
        reclassify_withheld(&mut rows);
        rows.reverse();
        Ok(rows)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn chat_message_page_with_cursor(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        key: &str,
        before: Option<u64>,
        limit: usize,
        search: bool,
    ) -> Result<ChatMessagePage> {
        ensure!(limit < MAX_PAGE_ROWS, "invalid chat history limit");
        let scope = thread_scope(org, company, actor, key, "created_by")?;
        let high = before.map_or(u64::MAX, |id| id.saturating_sub(1));
        let mut ids = select_ids(self, "ai_chat_message", &scope, 1, high, limit + 1, true).await?;
        let remaining = ids.len() > limit;
        ids.truncate(limit);
        let selected = ids.len();
        let columns = if search {
            "id, content"
        } else {
            MESSAGE_COLUMNS
        };
        let mut rows = read_ids(
            self,
            "ai_chat_message",
            columns,
            &scope,
            ids,
            MAX_PAGE_BYTES,
        )
        .await?;
        let next_cursor = newest_page_cursor(&rows, selected, remaining)?;
        if search {
            // Withheld notices are not answers a user can find by searching.
            // The cursor was taken first so skipped rows still advance paging.
            rows.retain(|row| {
                !row.get("content")
                    .and_then(Value::as_str)
                    .is_some_and(is_withheld_answer_notice)
            });
        } else {
            reclassify_withheld(&mut rows);
        }
        rows.reverse();
        Ok(ChatMessagePage { rows, next_cursor })
    }

    pub async fn chat_message_range(
        &self,
        org: u64,
        company: u64,
        actor: &str,
        key: &str,
        after: u64,
        through: u64,
        limit: usize,
    ) -> Result<Vec<Value>> {
        if after >= through {
            return Ok(Vec::new());
        }
        let scope = thread_scope(org, company, actor, key, "created_by")?;
        let ids = select_ids(
            self,
            "ai_chat_message",
            &scope,
            after.saturating_add(1),
            through,
            limit,
            false,
        )
        .await?;
        let mut rows = read_ids(
            self,
            "ai_chat_message",
            CONTEXT_COLUMNS,
            &scope,
            ids,
            MAX_CONTEXT_BYTES,
        )
        .await?;
        reclassify_withheld(&mut rows);
        Ok(rows)
    }
}

#[cfg(test)]
mod tests {
    mod session_order;

    use super::*;
    use axum::{routing::post, Router};
    use serde_json::json;

    #[tokio::test]
    async fn unordered_sql_pagination_finds_latest_and_oldest_sparse_ids() {
        let ids = [1, 8, 37, 800, 8_000, 800_000, u32::MAX as u64 + 1];
        let app = Router::new().route(
            "/v1/database/test/sql",
            post(move |sql: String| async move {
                let low = number_after(&sql, "id >= ");
                let high = number_after(&sql, "id <= ");
                let limit = number_after(&sql, "LIMIT ") as usize;
                let rows = ids
                    .iter()
                    .filter(|&&id| (low..=high).contains(&id))
                    .take(limit)
                    .map(|id| vec![*id])
                    .collect::<Vec<_>>();
                axum::Json(json!([{
                    "schema": { "elements": [{ "name": { "some": "id" }, "algebraic_type": { "U64": [] } }] },
                    "rows": rows,
                }]))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = StdbClient::new(format!("http://{address}"), "test".into(), "owner".into());
        assert_eq!(
            select_ids(
                &client,
                "ai_chat_message",
                "company_id = 4",
                1,
                u64::MAX,
                3,
                true
            )
            .await
            .unwrap(),
            vec![ids[6], ids[5], ids[4]]
        );
        assert_eq!(
            select_ids(
                &client,
                "ai_chat_message",
                "company_id = 4",
                2,
                u64::MAX,
                3,
                false
            )
            .await
            .unwrap(),
            vec![8, 37, 800]
        );
        server.abort();
    }

    fn number_after(sql: &str, marker: &str) -> u64 {
        sql.split_once(marker)
            .unwrap()
            .1
            .split_whitespace()
            .next()
            .unwrap()
            .parse()
            .unwrap()
    }

    #[tokio::test]
    async fn module_filter_reads_native_options_and_keeps_skipped_page_cursor() {
        let app = Router::new().route(
            "/v1/database/test/sql",
            post(|sql: String| async move {
                assert!(!sql.contains("module ="), "{sql}");
                assert!(sql.contains("company_id = 4 AND create_uid = 0x"), "{sql}");
                assert!(sql.contains("AND archived = false"), "{sql}");
                let limit = number_after(&sql, "LIMIT ") as usize;
                let id_field = json!({ "name": { "some": "id" }, "algebraic_type": { "U64": [] } });
                let (columns, rows) = if sql.starts_with("SELECT id FROM") {
                    let low = number_after(&sql, "id >= ");
                    let high = number_after(&sql, "id <= ");
                    let rows = (1..=32)
                        .filter(|id| (low..=high).contains(id))
                        .take(limit)
                        .map(|id| json!([id]))
                        .collect::<Vec<_>>();
                    (vec![id_field], rows)
                } else {
                    let fields = vec![
                        id_field,
                        json!({
                            "name": { "some": "module" },
                            "algebraic_type": { "Sum": { "variants": [
                                { "name": { "some": "some" }, "algebraic_type": { "String": [] } },
                                { "name": { "some": "none" }, "algebraic_type": { "Product": { "elements": [] } } }
                            ] } }
                        }),
                    ];
                    let rows = (1..=32)
                        .filter(|id| {
                            sql.contains(&format!("id = {id})"))
                                || sql.contains(&format!("id = {id} OR"))
                                || sql.contains(&format!("id = {id} LIMIT"))
                        })
                        .take(limit)
                        .map(|id| {
                            let module = if id <= 2 { json!([0, "products"]) } else { json!([1, []]) };
                            json!([id, module])
                        })
                        .collect::<Vec<_>>();
                    (fields, rows)
                };
                axum::Json(json!([{ "schema": { "elements": columns }, "rows": rows }]))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = StdbClient::new(format!("http://{address}"), "test".into(), "owner".into());
        let actor = "ab".repeat(32);
        let first = client
            .chat_sessions_page(1, 4, &actor, false, Some("products"), None, 1)
            .await
            .unwrap();
        assert!(first.rows.is_empty());
        assert_eq!(first.next_cursor, Some(3));
        let second = client
            .chat_sessions_page(1, 4, &actor, false, Some("products"), first.next_cursor, 1)
            .await
            .unwrap();
        assert_eq!(second.rows[0]["id"], 2);
        assert_eq!(second.rows[0]["module"], "products");
        assert_eq!(second.next_cursor, Some(2));
        let third = client
            .chat_sessions_page(1, 4, &actor, false, Some("products"), second.next_cursor, 1)
            .await
            .unwrap();
        assert_eq!(third.rows[0]["id"], 1);
        assert_eq!(third.next_cursor, None);
        server.abort();
    }

    #[test]
    fn withheld_notice_or_blocked_verification_reads_as_failed() {
        let notice = "This answer could not be verified and was withheld: structured answer must identify at least one material claim";
        let mut old = json!({ "id": 1, "role": "assistant", "status": "completed", "content": notice, "metadata": null });
        assert!(reclassify_withheld_message(&mut old));
        assert_eq!(old["status"], "failed");
        assert_eq!(old["withheldReclassified"], true);
        assert_eq!(old["content"], notice);

        for outcome in ["blocked", "requires_review"] {
            let metadata = json!({ "answerVerification": { "outcome": outcome } }).to_string();
            let mut row = json!({ "id": 2, "role": "assistant", "status": "completed", "content": "text", "metadata": metadata });
            assert!(reclassify_withheld_message(&mut row), "{outcome}");
            assert_eq!(row["status"], "failed");
        }
    }

    #[test]
    fn released_and_user_messages_keep_their_status() {
        let notice = "This answer could not be verified and was withheld.";
        for outcome in ["admitted", "qualified"] {
            let metadata = json!({ "answerVerification": { "outcome": outcome } }).to_string();
            let mut row = json!({ "id": 3, "role": "assistant", "status": "completed", "content": "Totals are ready", "metadata": metadata });
            assert!(!reclassify_withheld_message(&mut row));
            assert_eq!(row["status"], "completed");
            assert!(row.get("withheldReclassified").is_none());
        }
        let mut user = json!({ "id": 4, "role": "user", "status": "completed", "content": notice });
        assert!(!reclassify_withheld_message(&mut user));
        assert_eq!(user["status"], "completed");
        let mut malformed = json!({ "id": 5, "role": "assistant", "status": "completed", "content": "ok", "metadata": "{not json" });
        assert!(!reclassify_withheld_message(&mut malformed));
    }

    #[tokio::test]
    async fn message_pages_and_search_apply_withheld_reclassification() {
        let notice = "This answer could not be verified and was withheld.";
        let app = Router::new().route(
            "/v1/database/test/sql",
            post(move |sql: String| async move {
                let limit = number_after(&sql, "LIMIT ") as usize;
                let text = |name: &str| json!({ "name": { "some": name }, "algebraic_type": { "String": [] } });
                let id_field = json!({ "name": { "some": "id" }, "algebraic_type": { "U64": [] } });
                let (columns, rows) = if sql.starts_with("SELECT id FROM") {
                    let low = number_after(&sql, "id >= ");
                    let high = number_after(&sql, "id <= ");
                    let rows = (1..=2u64)
                        .filter(|id| (low..=high).contains(id))
                        .take(limit)
                        .map(|id| json!([id]))
                        .collect::<Vec<_>>();
                    (vec![id_field], rows)
                } else if sql.starts_with("SELECT id, content FROM") {
                    (vec![id_field, text("content")], vec![json!([1, "Stock summary"]), json!([2, notice])])
                } else {
                    (
                        vec![id_field, text("role"), text("status"), text("content")],
                        vec![json!([1, "assistant", "completed", "Stock summary"]), json!([2, "assistant", "completed", notice])],
                    )
                };
                axum::Json(json!([{ "schema": { "elements": columns }, "rows": rows }]))
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = StdbClient::new(format!("http://{address}"), "test".into(), "owner".into());
        let actor = "ab".repeat(32);
        let page = client
            .chat_message_page_with_cursor(1, 4, &actor, "thread", None, 5, false)
            .await
            .unwrap();
        let statuses = page
            .rows
            .iter()
            .map(|row| {
                (
                    row["id"].as_u64().unwrap(),
                    row["status"].as_str().unwrap().to_string(),
                )
            })
            .collect::<Vec<_>>();
        assert_eq!(
            statuses,
            vec![(1, "completed".into()), (2, "failed".into())]
        );
        let found = client
            .chat_message_page_with_cursor(1, 4, &actor, "thread", None, 5, true)
            .await
            .unwrap();
        assert_eq!(found.rows.len(), 1);
        assert_eq!(found.rows[0]["id"], 1);
        let context = client
            .chat_message_page(1, 4, &actor, "thread", None, 5)
            .await
            .unwrap();
        assert_eq!(context[1]["status"], "failed");
        server.abort();
    }

    #[test]
    fn page_cursor_survives_payload_truncation() {
        let rows = [json!({ "id": 40 }), json!({ "id": 30 })];
        assert_eq!(newest_page_cursor(&rows, 3, false).unwrap(), Some(30));
        assert_eq!(newest_page_cursor(&rows, 2, true).unwrap(), Some(30));
        assert_eq!(newest_page_cursor(&rows, 2, false).unwrap(), None);
    }

    #[test]
    fn oversized_preview_keeps_id_and_utf8_boundary() {
        let mut row = json!({ "id": 7, "content": "é".repeat(80_000), "sourcesJson": "large" });
        bound_legacy_row(&mut row);
        assert_eq!(row["id"], 7);
        assert_eq!(row["content"].as_str().unwrap().len(), 48 * 1024);
        assert_eq!(row["sourcesJson"], Value::Null);
        assert_eq!(row["historyTruncated"], true);
    }
}
