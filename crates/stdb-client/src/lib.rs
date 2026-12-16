//! SpacetimeDB HTTP client aligned with `frontend/packages/stdb/src/http.ts`.
//!
//! - SQL: `POST /v1/database/{module}/sql` with `text/plain` body.
//! - Reducers: `POST /v1/database/{module}/call/{reducer}` with JSON array body.

use anyhow::{Context, Result};
use serde_json::Value;

mod chat_history;
mod contract;
mod id_window;
pub use chat_history::session_order::{
    valid_chat_pins, ChatSessionCursor, ChatSessionFilter, ChatSessionOrder, OrderedChatPage,
};
pub use chat_history::{chat_row_id, reclassify_withheld_message, valid_chat_key, ChatMessagePage};
pub use contract::{
    company_scope_paths, reducer_contract, reducer_contract_by_operation_id, reducer_names,
    CompanyScopePath, Exposure, IntoReducerCall, ReducerCall, ReducerContract,
    ReducerContractError, ReducerName, ReducerParam, ScalarKind,
};

// SpacetimeDB SQL does not accept a constant-only `SELECT 1`. Use a stable
// Lumiere table for the authenticated request whose response header proves the
// caller identity. The row itself is deliberately ignored.
const AUTHENTICATED_IDENTITY_PROBE_SQL: &str = "SELECT id FROM organization LIMIT 1";

#[derive(Debug, thiserror::Error)]
pub enum StdbClientError {
    #[error("SpacetimeDB HTTP {0}: {1}")]
    Http(String, String),
    #[error("failed to parse SQL response: {0}")]
    Parse(String),
    #[error("query response exceeds byte bound")]
    QueryByteLimit,
}

impl StdbClientError {
    /// Return the numeric upstream status when the HTTP status string is
    /// parseable (SpacetimeDB may use non-standard statuses such as 530).
    pub fn status_code(&self) -> Option<u16> {
        let Self::Http(status, _) = self else {
            return None;
        };
        status.split_whitespace().next()?.parse().ok()
    }

    /// Return the upstream response body for HTTP failures.
    pub fn response_body(&self) -> Option<&str> {
        match self {
            Self::Http(_, body) => Some(body),
            Self::Parse(_) | Self::QueryByteLimit => None,
        }
    }
}

#[derive(Clone)]
pub struct StdbClient {
    http: std::sync::Arc<reqwest::Client>,
    base_url: String,
    module: String,
    token: String,
    query_limits: Option<(usize, usize)>,
}

impl StdbClient {
    pub fn new(mut base_url: String, module: String, token: String) -> Self {
        base_url = base_url.trim_end_matches('/').to_string();
        Self {
            http: std::sync::Arc::new(reqwest::Client::new()),
            base_url,
            module,
            token,
            query_limits: None,
        }
    }

    /// Use caller-owned transport policy without changing ordinary clients.
    pub fn with_http_client(mut self, http: reqwest::Client) -> Self {
        self.http = std::sync::Arc::new(http);
        self
    }

    /// Same connection settings with a different bearer token (for a service call).
    pub fn with_token(&self, token: impl Into<String>) -> Self {
        Self {
            http: self.http.clone(),
            base_url: self.base_url.clone(),
            module: self.module.clone(),
            token: token.into(),
            query_limits: self.query_limits,
        }
    }

    /// Narrow server-owned read queries without changing ordinary clients.
    /// Limits apply before company/field post-filters, so an oversized source
    /// cannot silently become a small, apparently complete result.
    pub fn with_query_limits(&self, max_rows: usize, max_bytes: usize) -> Result<Self> {
        anyhow::ensure!(
            max_rows > 0 && max_rows < usize::MAX && max_bytes > 0,
            "invalid query limits"
        );
        let mut client = self.clone();
        client.query_limits = Some(self.query_limits.map_or((max_rows, max_bytes), |(r, b)| {
            (r.min(max_rows), b.min(max_bytes))
        }));
        Ok(client)
    }

    fn check_query_rows(&self, rows: Vec<Value>) -> Result<Vec<Value>> {
        anyhow::ensure!(
            self.query_limits
                .is_none_or(|(limit, _)| rows.len() <= limit),
            "query source exceeds row bound"
        );
        Ok(rows)
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    pub fn module(&self) -> &str {
        &self.module
    }

    pub fn token(&self) -> &str {
        &self.token
    }

    pub fn http(&self) -> &reqwest::Client {
        self.http.as_ref()
    }

    /// `POST /v1/identity` — anonymous identity + token (no bearer).
    pub async fn provision_identity(&self) -> Result<(String, String)> {
        let url = format!("{}/v1/identity", self.base_url);
        let resp = self
            .http
            .post(&url)
            .send()
            .await
            .context("provision_identity POST")?;
        if !resp.status().is_success() {
            let status = resp.status().to_string();
            let body = resp.text().await.unwrap_or_default();
            return Err(StdbClientError::Http(status, body).into());
        }
        let v: Value = resp.json().await.context("provision_identity json")?;
        let identity = extract_identity_string(&v, "identity").context("identity field")?;
        let token = v
            .get("token")
            .and_then(|x| x.as_str())
            .map(|s| s.to_string())
            .context("token field")?;
        Ok((identity, token))
    }

    /// Run SQL and return rows as JSON objects with camelCase keys (SATS Option unwrapped).
    pub async fn query_sql(&self, sql: &str) -> Result<Vec<Value>> {
        let body = self.query_sql_body(sql).await?;
        self.check_query_rows(parse_sats_sql_response(&body).context("parse SATS-SQL JSON")?)
    }

    /// Run SQL and retain canonical SATS wrappers with snake_case field names.
    /// Reconstruction fixtures use this when values must survive a durable
    /// store round trip and later deserialize through `SerdeWrapper<T>`.
    pub async fn query_sql_sats(&self, sql: &str) -> Result<Vec<Value>> {
        let body = self.query_sql_body(sql).await?;
        self.check_query_rows(
            parse_sats_sql_response_canonical(&body).context("parse canonical SATS-SQL JSON")?,
        )
    }

    /// Run an authenticated SQL request and return the identity verified by
    /// SpacetimeDB in its response header.
    ///
    /// The JWT payload is intentionally not inspected here: the response
    /// header is the database's authenticated identity binding.
    pub async fn authenticated_identity(&self) -> Result<String> {
        let response = self.post_sql(AUTHENTICATED_IDENTITY_PROBE_SQL).await?;
        let header = response
            .headers()
            .get("spacetime-identity")
            .and_then(|value| value.to_str().ok())
            .map(str::to_owned);
        response
            .text()
            .await
            .context("read authenticated identity SQL body")?;
        header
            .as_deref()
            .and_then(normalize_spacetime_identity_header)
            .context("missing or invalid spacetime-identity response header")
    }

    async fn query_sql_body(&self, sql: &str) -> Result<String> {
        if let Some((max_rows, max_bytes)) = self.query_limits {
            let sql = bounded_read_sql(sql, max_rows)?;
            let mut response = self.post_sql(&sql).await?;
            if response
                .content_length()
                .is_some_and(|n| n > max_bytes as u64)
            {
                return Err(StdbClientError::QueryByteLimit.into());
            }
            let mut bytes = Vec::new();
            while let Some(chunk) = response.chunk().await? {
                if bytes.len() + chunk.len() > max_bytes {
                    return Err(StdbClientError::QueryByteLimit.into());
                }
                bytes.extend_from_slice(&chunk);
            }
            return String::from_utf8(bytes).context("SQL body is not UTF-8");
        }
        self.post_sql(sql)
            .await?
            .text()
            .await
            .context("read SQL body")
    }

    async fn post_sql(&self, sql: &str) -> Result<reqwest::Response> {
        let url = format!("{}/v1/database/{}/sql", self.base_url, self.module);
        let request = self
            .http
            .post(&url)
            .bearer_auth(&self.token)
            .header("Content-Type", "text/plain")
            .body(sql.to_string());
        let request = if self.query_limits.is_some() {
            request.timeout(std::time::Duration::from_secs(30))
        } else {
            request
        };
        let resp = request
            .send()
            .await
            .with_context(|| format!("SQL request failed: {sql}"))?;

        if !resp.status().is_success() {
            let status = resp.status().to_string();
            if self.query_limits.is_some() {
                return Err(
                    StdbClientError::Http(status, "bounded query source rejected".into()).into(),
                );
            }
            let body = resp.text().await.unwrap_or_default();
            return Err(StdbClientError::Http(status, body).into());
        }

        Ok(resp)
    }

    pub async fn query_table(&self, table: &str) -> Result<Vec<Value>> {
        self.query_sql(&format!("SELECT * FROM {table}")).await
    }

    /// Call a reducer whose name and arguments were validated against the module manifest.
    pub async fn call_reducer(&self, call: impl IntoReducerCall) -> Result<()> {
        let call = call.into_reducer_call()?;
        let (contract, args) = call.into_parts();
        self.call_reducer_unchecked(
            contract.name,
            Value::Array(encode_reducer_wire_args(contract, args)),
        )
        .await
    }

    async fn call_reducer_unchecked(&self, reducer: &str, args: Value) -> Result<()> {
        let url = format!(
            "{}/v1/database/{}/call/{}",
            self.base_url, self.module, reducer
        );
        let resp = self
            .http
            .post(&url)
            .bearer_auth(&self.token)
            .header("Content-Type", "application/json")
            .json(&args)
            .send()
            .await
            .with_context(|| format!("reducer call failed: {reducer}"))?;

        if !resp.status().is_success() {
            let status = resp.status().to_string();
            let body = resp.text().await.unwrap_or_default();
            return Err(StdbClientError::Http(status, body).into());
        }
        Ok(())
    }
}

fn bounded_read_sql(sql: &str, max_rows: usize) -> Result<String> {
    let sql = sql.trim();
    anyhow::ensure!(
        sql.to_ascii_uppercase().starts_with("SELECT ") && !sql.contains(';'),
        "bounded clients accept a single server-owned SELECT"
    );
    let uppercase = sql.to_ascii_uppercase();
    let (base, limit) = if let Some(index) = uppercase.rfind(" LIMIT ") {
        let requested = sql[index + 7..]
            .trim()
            .parse::<usize>()
            .context("bounded SELECT requires a literal trailing LIMIT")?;
        (&sql[..index], requested.min(max_rows + 1))
    } else {
        (sql, max_rows + 1)
    };
    Ok(format!("{base} LIMIT {limit}"))
}

#[cfg(test)]
mod bounded_query_tests {
    use super::*;
    #[test]
    fn bounded_reads_narrow_limits_and_reject_mutation_or_multiple_statements() {
        assert_eq!(
            bounded_read_sql("SELECT id FROM x", 10).unwrap(),
            "SELECT id FROM x LIMIT 11"
        );
        assert_eq!(
            bounded_read_sql("SELECT id FROM x LIMIT 100", 10).unwrap(),
            "SELECT id FROM x LIMIT 11"
        );
        assert_eq!(
            bounded_read_sql("SELECT id FROM x LIMIT 2", 10).unwrap(),
            "SELECT id FROM x LIMIT 2"
        );
        for sql in [
            "DELETE FROM x",
            "SELECT id FROM x; SELECT id FROM y",
            "SELECT id FROM x LIMIT :bound",
        ] {
            assert!(bounded_read_sql(sql, 10).is_err());
        }
    }
    #[test]
    fn bounded_clients_preserve_narrowing_across_credential_changes() {
        let c = StdbClient::new("http://localhost".into(), "test".into(), "token".into())
            .with_query_limits(10, 100)
            .unwrap()
            .with_token("actor")
            .with_query_limits(20, 200)
            .unwrap();
        assert_eq!(c.query_limits, Some((10, 100)));
        assert!(c.check_query_rows(vec![Value::Null; 11]).is_err());
        assert!(c.check_query_rows(vec![]).is_ok());
    }
}

/// Normalize the authenticated SpacetimeDB identity response header.
pub fn normalize_spacetime_identity_header(raw: &str) -> Option<String> {
    let value = raw.trim();
    let value = value
        .strip_prefix("0x")
        .or_else(|| value.strip_prefix("0X"))
        .unwrap_or(value);
    if value.len() == 64 && value.chars().all(|character| character.is_ascii_hexdigit()) {
        Some(value.to_ascii_lowercase())
    } else {
        None
    }
}

/// The public reducer contract accepts ergonomic JSON scalars/null for
/// top-level `Option<T>` parameters. SpacetimeDB's reducer HTTP endpoint uses
/// SATS sum encoding on the wire, so encode those values only after contract
/// validation. Composite arguments already contain their generated SATS
/// representation and must remain untouched.
fn encode_reducer_wire_args(contract: &ReducerContract, args: Vec<Value>) -> Vec<Value> {
    args.into_iter()
        .zip(contract.params)
        .map(|(value, parameter)| {
            if matches!(
                parameter.kind,
                ScalarKind::OptionalBool
                    | ScalarKind::OptionalFloat
                    | ScalarKind::OptionalSignedInteger
                    | ScalarKind::OptionalUnsignedInteger
                    | ScalarKind::OptionalString
            ) {
                if value.is_null() {
                    serde_json::json!({ "none": [] })
                } else {
                    serde_json::json!({ "some": value })
                }
            } else {
                value
            }
        })
        .collect()
}

fn extract_identity_string(v: &Value, key: &str) -> Option<String> {
    let x = v.get(key)?;
    if let Some(s) = x.as_str() {
        return Some(
            s.trim()
                .trim_start_matches("0x")
                .trim_start_matches("0X")
                .to_string(),
        );
    }
    None
}

// ── SATS-JSON (mirrors `http.ts`) ───────────────────────────────────────────

fn snake_to_camel(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut upper = false;
    for c in s.chars() {
        if c == '_' {
            upper = true;
        } else if upper {
            out.push(c.to_ascii_uppercase());
            upper = false;
        } else {
            out.push(c);
        }
    }
    out
}

/// Convert a SQL column name to the JSON key emitted by the SATS row parser.
///
/// This is the canonical transport mapping used by `parse_row`; callers that
/// need to project generated SQL metadata must use this helper rather than
/// reimplementing snake/camel conversion.
pub fn sql_column_json_key(column: &str) -> String {
    snake_to_camel(column)
}

fn element_name(el: &Value) -> String {
    let name = &el["name"];
    if let Some(s) = name.get("some").and_then(|v| v.as_str()) {
        return s.to_string();
    }
    String::new()
}

fn sats_unit_enum_tag(key: &str) -> String {
    let mut chars = key.chars();
    match chars.next() {
        None => String::new(),
        Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
    }
}

fn variant_name_from_element(v: &Value) -> Option<String> {
    v.get("name")?
        .get("some")
        .and_then(|x| x.as_str())
        .map(|s| s.to_string())
}

fn is_option_sum(sum: &Value) -> bool {
    let Some(variants) = sum.get("variants").and_then(|v| v.as_array()) else {
        return false;
    };
    let mut has_some = false;
    let mut has_none = false;
    for v in variants {
        match variant_name_from_element(v).as_deref() {
            Some("some") => has_some = true,
            Some("none") => has_none = true,
            _ => {}
        }
    }
    has_some && has_none
}

fn is_timestamp_product(atype: &Value) -> bool {
    let Some(elements) = atype
        .get("Product")
        .and_then(|p| p.get("elements"))
        .and_then(|e| e.as_array())
    else {
        return false;
    };
    elements.len() == 1 && element_name(&elements[0]) == "__timestamp_micros_since_unix_epoch__"
}

fn is_identity_product(atype: &Value) -> bool {
    let Some(elements) = atype
        .get("Product")
        .and_then(|p| p.get("elements"))
        .and_then(|e| e.as_array())
    else {
        return false;
    };
    elements.len() == 1
        && element_name(&elements[0]) == "__identity__"
        && elements[0]
            .get("algebraic_type")
            .and_then(|t| t.get("U256"))
            .is_some()
}

fn is_empty_payload(v: &Value) -> bool {
    match v {
        Value::Array(a) => a.is_empty(),
        Value::Object(o) => o.is_empty(),
        Value::Null => true,
        _ => false,
    }
}

fn is_unit_product(atype: &Value) -> bool {
    atype
        .get("Product")
        .and_then(|p| p.get("elements"))
        .and_then(|e| e.as_array())
        .is_some_and(|els| els.is_empty())
}

fn unwrap_sats_object(v: &Value) -> Option<Value> {
    let map = v.as_object()?;
    if let Some(inner) = map.get("some") {
        return Some(unwrap_sats_typed(inner, None));
    }
    if map.get("none").is_some() {
        return Some(Value::Null);
    }
    // SATS unit-variant JSON: `{ "outInvoice": [] }` or `{ "outInvoice": {} }` → `"OutInvoice"`
    if map.len() == 1 {
        if let Some((key, val)) = map.iter().next() {
            if val.as_array().is_some_and(|a| a.is_empty())
                || val.as_object().is_some_and(|o| o.is_empty())
            {
                return Some(Value::String(sats_unit_enum_tag(key)));
            }
        }
    }
    None
}

fn unwrap_sats_typed(v: &Value, algebraic_type: Option<&Value>) -> Value {
    if let Some(unwrapped) = unwrap_sats_object(v) {
        return unwrapped;
    }

    if let Some(atype) = algebraic_type {
        if let Some(sum) = atype.get("Sum") {
            if let Value::Array(arr) = v {
                if arr.len() >= 2 {
                    let tag = arr[0].as_u64();
                    let payload = &arr[1];
                    if is_option_sum(sum) {
                        return match tag {
                            Some(0) => {
                                let inner = &sum["variants"][0]["algebraic_type"];
                                unwrap_sats_typed(payload, Some(inner))
                            }
                            Some(1) => Value::Null,
                            _ => v.clone(),
                        };
                    }
                    if let Some(variants) = sum.get("variants").and_then(|x| x.as_array()) {
                        if let Some(idx) = tag {
                            if let Some(variant) = variants.get(idx as usize) {
                                let name = variant_name_from_element(variant).unwrap_or_default();
                                let inner_type = variant.get("algebraic_type");
                                if inner_type.is_some_and(is_unit_product)
                                    && is_empty_payload(payload)
                                {
                                    return Value::String(sats_unit_enum_tag(&name));
                                }
                                if let Some(inner) = inner_type {
                                    return unwrap_sats_typed(payload, Some(inner));
                                }
                            }
                        }
                    }
                }
            }
        }

        if is_timestamp_product(atype) {
            if let Value::Array(arr) = v {
                if let Some(micros) = arr.first().and_then(|x| x.as_i64()) {
                    return serde_json::json!({ "microsSinceUnixEpoch": micros });
                }
            }
        }

        if is_identity_product(atype) {
            if let Value::Array(arr) = v {
                if let Some(identity) = arr.first().and_then(Value::as_str) {
                    return Value::String(identity.to_owned());
                }
            }
        }
    }

    v.clone()
}

fn parse_row(elements: &[Value], row: &[Value]) -> Value {
    let mut obj = serde_json::Map::new();
    for (i, el) in elements.iter().enumerate() {
        let snake = element_name(el);
        if snake.is_empty() {
            continue;
        }
        let key = snake_to_camel(&snake);
        let algebraic_type = el.get("algebraic_type");
        let cell = row
            .get(i)
            .map(|v| unwrap_sats_typed(v, algebraic_type))
            .unwrap_or(Value::Null);
        obj.insert(key, cell);
    }
    Value::Object(obj)
}

/// Top-level JSON: array of `{ schema: { elements }, rows: [][] }`; use first set.
pub fn parse_sats_sql_response(body: &str) -> Result<Vec<Value>> {
    let root: Value =
        serde_json::from_str(body).map_err(|e| StdbClientError::Parse(e.to_string()))?;
    let arr = root
        .as_array()
        .ok_or_else(|| StdbClientError::Parse("expected top-level array".into()))?;
    let first = arr
        .first()
        .ok_or_else(|| StdbClientError::Parse("empty result array".into()))?;
    let elements = first["schema"]["elements"]
        .as_array()
        .ok_or_else(|| StdbClientError::Parse("missing schema.elements".into()))?;
    let element_vals: Vec<Value> = elements.clone();
    let rows = first["rows"]
        .as_array()
        .ok_or_else(|| StdbClientError::Parse("missing rows".into()))?;
    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        let cols = r
            .as_array()
            .ok_or_else(|| StdbClientError::Parse("row not array".into()))?;
        let col_vals: Vec<Value> = cols.clone();
        out.push(parse_row(&element_vals, &col_vals));
    }
    Ok(out)
}

/// Decode SQL rows without erasing SATS sum/product wrappers.
pub fn parse_sats_sql_response_canonical(body: &str) -> Result<Vec<Value>> {
    let root: Value =
        serde_json::from_str(body).map_err(|error| StdbClientError::Parse(error.to_string()))?;
    let result = root
        .as_array()
        .and_then(|results| results.first())
        .ok_or_else(|| StdbClientError::Parse("expected non-empty result array".into()))?;
    let elements = result["schema"]["elements"]
        .as_array()
        .ok_or_else(|| StdbClientError::Parse("missing schema.elements".into()))?;
    let rows = result["rows"]
        .as_array()
        .ok_or_else(|| StdbClientError::Parse("missing rows".into()))?;
    rows.iter()
        .map(|row| {
            let cells = row
                .as_array()
                .ok_or_else(|| StdbClientError::Parse("row not array".into()))?;
            let mut object = serde_json::Map::new();
            for (index, element) in elements.iter().enumerate() {
                let name = element_name(element);
                if name.is_empty() {
                    continue;
                }
                let cell = cells
                    .get(index)
                    .ok_or_else(|| StdbClientError::Parse(format!("row lacks cell {index}")))?;
                let algebraic_type = element.get("algebraic_type").ok_or_else(|| {
                    StdbClientError::Parse(format!("column '{name}' lacks algebraic type"))
                })?;
                object.insert(name, encode_canonical_sats(cell, algebraic_type)?);
            }
            Ok(Value::Object(object))
        })
        .collect::<std::result::Result<Vec<_>, StdbClientError>>()
        .map_err(Into::into)
}

fn encode_canonical_sats(
    value: &Value,
    algebraic_type: &Value,
) -> std::result::Result<Value, StdbClientError> {
    if let Some(sum) = algebraic_type.get("Sum") {
        let cells = value
            .as_array()
            .filter(|cells| cells.len() == 2)
            .ok_or_else(|| StdbClientError::Parse("sum value must be [tag, payload]".into()))?;
        let tag = cells[0]
            .as_u64()
            .ok_or_else(|| StdbClientError::Parse("sum tag must be unsigned".into()))?
            as usize;
        let variant = sum["variants"]
            .as_array()
            .and_then(|variants| variants.get(tag))
            .ok_or_else(|| StdbClientError::Parse(format!("sum tag {tag} is out of bounds")))?;
        let name = variant_name_from_element(variant)
            .ok_or_else(|| StdbClientError::Parse("sum variant lacks name".into()))?;
        let variant_type = variant.get("algebraic_type").ok_or_else(|| {
            StdbClientError::Parse(format!("sum variant '{name}' lacks algebraic type"))
        })?;
        let canonical_name = if is_option_sum(sum) {
            name
        } else {
            sats_unit_enum_tag(&name)
        };
        return Ok(
            serde_json::json!({canonical_name: encode_canonical_sats(&cells[1], variant_type)?}),
        );
    }
    if let Some(product) = algebraic_type.get("Product") {
        let elements = product["elements"]
            .as_array()
            .ok_or_else(|| StdbClientError::Parse("product lacks elements".into()))?;
        let cells = value
            .as_array()
            .ok_or_else(|| StdbClientError::Parse("product value must be an array".into()))?;
        if elements.is_empty() {
            return Ok(Value::Array(Vec::new()));
        }
        if cells.len() != elements.len() {
            return Err(StdbClientError::Parse("product cell count mismatch".into()));
        }
        let named = elements
            .iter()
            .all(|element| !element_name(element).is_empty());
        if named {
            let mut object = serde_json::Map::new();
            for (element, cell) in elements.iter().zip(cells) {
                let name = element_name(element);
                let element_type = element.get("algebraic_type").ok_or_else(|| {
                    StdbClientError::Parse(format!("product field '{name}' lacks type"))
                })?;
                object.insert(name, encode_canonical_sats(cell, element_type)?);
            }
            return Ok(Value::Object(object));
        }
        return elements
            .iter()
            .zip(cells)
            .map(|(element, cell)| {
                element
                    .get("algebraic_type")
                    .ok_or_else(|| StdbClientError::Parse("tuple element lacks type".into()))
                    .and_then(|kind| encode_canonical_sats(cell, kind))
            })
            .collect::<std::result::Result<Vec<_>, _>>()
            .map(Value::Array);
    }
    if let Some(element_type) = algebraic_type.get("Array") {
        return value
            .as_array()
            .ok_or_else(|| StdbClientError::Parse("array value must be an array".into()))?
            .iter()
            .map(|item| encode_canonical_sats(item, element_type))
            .collect::<std::result::Result<Vec<_>, _>>()
            .map(Value::Array);
    }
    if algebraic_type.get("Ref").is_some() {
        return Err(StdbClientError::Parse(
            "SQL result contains unresolved algebraic type reference".into(),
        ));
    }
    Ok(value.clone())
}

#[cfg(test)]
mod tests {
    use super::{
        encode_reducer_wire_args, normalize_spacetime_identity_header, parse_sats_sql_response,
        parse_sats_sql_response_canonical, reducer_contract, sql_column_json_key,
        AUTHENTICATED_IDENTITY_PROBE_SQL,
    };
    use serde_json::json;

    #[test]
    fn encodes_top_level_optional_scalars_as_sats_sums_for_reducer_http() {
        let contract = reducer_contract("create_workflow").expect("create_workflow contract");
        let args = encode_reducer_wire_args(
            contract,
            vec![json!(7), json!(42), json!({ "metadata": { "none": [] } })],
        );
        assert_eq!(args[0], json!(7));
        assert_eq!(args[1], json!({ "some": 42 }));
        assert_eq!(args[2], json!({ "metadata": { "none": [] } }));

        let args = encode_reducer_wire_args(
            contract,
            vec![json!(7), json!(null), json!({ "metadata": { "none": [] } })],
        );
        assert_eq!(args[1], json!({ "none": [] }));
    }

    #[test]
    fn normalizes_verified_identity_header() {
        let identity = "AB".repeat(32);
        assert_eq!(
            normalize_spacetime_identity_header(&format!("  0x{identity}  ")),
            Some(identity.to_ascii_lowercase())
        );
    }

    #[test]
    fn rejects_missing_or_invalid_identity_header_values() {
        assert_eq!(normalize_spacetime_identity_header(""), None);
        assert_eq!(normalize_spacetime_identity_header("not-a-jwt"), None);
        assert_eq!(normalize_spacetime_identity_header(&"ab".repeat(31)), None);
        assert_eq!(normalize_spacetime_identity_header(&"zz".repeat(32)), None);
    }

    #[test]
    fn authenticated_identity_uses_valid_spacetimedb_table_sql() {
        assert_eq!(
            AUTHENTICATED_IDENTITY_PROBE_SQL,
            "SELECT id FROM organization LIMIT 1"
        );
    }

    #[test]
    fn unwraps_option_some_string_and_enum_unit_variants() {
        let body = r#"[
          {
            "schema": {
              "elements": [
                {
                  "name": { "some": "move_type" },
                  "algebraic_type": {
                    "Sum": {
                      "variants": [
                        { "name": { "some": "entry" }, "algebraic_type": { "Product": { "elements": [] } } },
                        { "name": { "some": "outInvoice" }, "algebraic_type": { "Product": { "elements": [] } } }
                      ]
                    }
                  }
                },
                {
                  "name": { "some": "invoice_partner_display_name" },
                  "algebraic_type": {
                    "Sum": {
                      "variants": [
                        { "name": { "some": "some" }, "algebraic_type": { "String": [] } },
                        { "name": { "some": "none" }, "algebraic_type": { "Product": { "elements": [] } } }
                      ]
                    }
                  }
                },
                {
                  "name": { "some": "state" },
                  "algebraic_type": {
                    "Sum": {
                      "variants": [
                        { "name": { "some": "draft" }, "algebraic_type": { "Product": { "elements": [] } } },
                        { "name": { "some": "posted" }, "algebraic_type": { "Product": { "elements": [] } } }
                      ]
                    }
                  }
                }
              ]
            },
            "rows": [[ [1, []], [0, "Acme Corporation"], [1, []] ]]
          }
        ]"#;
        let rows = parse_sats_sql_response(body).expect("parse");
        assert_eq!(rows.len(), 1);
        let row = &rows[0];
        assert_eq!(
            row.get(&sql_column_json_key("move_type")),
            Some(&json!("OutInvoice"))
        );
        assert_eq!(
            row.get(&sql_column_json_key("invoice_partner_display_name")),
            Some(&json!("Acme Corporation"))
        );
        assert_eq!(row["state"], json!("Posted"));
    }

    #[test]
    fn canonical_rows_preserve_option_enum_and_product_wrappers() {
        let body = r#"[{
          "schema":{"elements":[
            {"name":{"some":"state"},"algebraic_type":{"Sum":{"variants":[
              {"name":{"some":"draft"},"algebraic_type":{"Product":{"elements":[]}}},
              {"name":{"some":"posted"},"algebraic_type":{"Product":{"elements":[]}}}
            ]}}},
            {"name":{"some":"invoice_date"},"algebraic_type":{"Sum":{"variants":[
              {"name":{"some":"some"},"algebraic_type":{"Product":{"elements":[
                {"name":{"some":"__timestamp_micros_since_unix_epoch__"},"algebraic_type":{"I64":[]}}
              ]}}},
              {"name":{"some":"none"},"algebraic_type":{"Product":{"elements":[]}}}
            ]}}}
          ]},
          "rows":[[[1,[]],[0,[42]]]]
        }]"#;
        let rows = parse_sats_sql_response_canonical(body).unwrap();
        assert_eq!(rows[0]["state"], json!({"Posted": []}));
        assert_eq!(
            rows[0]["invoice_date"],
            json!({"some": {"__timestamp_micros_since_unix_epoch__": 42}})
        );
    }

    #[test]
    fn canonical_rows_distinguish_enum_none_from_option_none() {
        let body = r#"[{
          "schema":{"elements":[
            {"name":{"some":"gateway"},"algebraic_type":{"Sum":{"variants":[
              {"name":{"some":"none"},"algebraic_type":{"Product":{"elements":[]}}},
              {"name":{"some":"xor"},"algebraic_type":{"Product":{"elements":[]}}}
            ]}}}
          ]},
          "rows":[[[0,[]]]]
        }]"#;
        let rows = parse_sats_sql_response_canonical(body).unwrap();
        assert_eq!(rows[0]["gateway"], json!({"None": []}));
    }

    #[test]
    fn unwraps_timestamp_product_and_option_none() {
        let body = r#"[
          {
            "schema": {
              "elements": [
                {
                  "name": { "some": "date" },
                  "algebraic_type": {
                    "Product": {
                      "elements": [
                        {
                          "name": { "some": "__timestamp_micros_since_unix_epoch__" },
                          "algebraic_type": { "I64": [] }
                        }
                      ]
                    }
                  }
                },
                {
                  "name": { "some": "invoice_date" },
                  "algebraic_type": {
                    "Sum": {
                      "variants": [
                        {
                          "name": { "some": "some" },
                          "algebraic_type": {
                            "Product": {
                              "elements": [
                                {
                                  "name": { "some": "__timestamp_micros_since_unix_epoch__" },
                                  "algebraic_type": { "I64": [] }
                                }
                              ]
                            }
                          }
                        },
                        { "name": { "some": "none" }, "algebraic_type": { "Product": { "elements": [] } } }
                      ]
                    }
                  }
                },
                {
                  "name": { "some": "metadata" },
                  "algebraic_type": {
                    "Sum": {
                      "variants": [
                        { "name": { "some": "some" }, "algebraic_type": { "String": [] } },
                        { "name": { "some": "none" }, "algebraic_type": { "Product": { "elements": [] } } }
                      ]
                    }
                  }
                }
              ]
            },
            "rows": [[ [1781987714525004], [0, [1781987714525004]], [1, []] ]]
          }
        ]"#;
        let rows = parse_sats_sql_response(body).expect("parse");
        let row = &rows[0];
        assert_eq!(
            row["date"],
            json!({ "microsSinceUnixEpoch": 1781987714525004_i64 })
        );
        assert_eq!(
            row["invoiceDate"],
            json!({ "microsSinceUnixEpoch": 1781987714525004_i64 })
        );
        assert!(row["metadata"].is_null());
    }

    #[test]
    fn unwraps_identity_product_to_hex_string() {
        let identity = format!("0x{}", "ab".repeat(32));
        let body = format!(
            r#"[
              {{
                "schema": {{
                  "elements": [
                    {{
                      "name": {{ "some": "actor_identity" }},
                      "algebraic_type": {{
                        "Product": {{
                          "elements": [
                            {{
                              "name": {{ "some": "__identity__" }},
                              "algebraic_type": {{ "U256": [] }}
                            }}
                          ]
                        }}
                      }}
                    }}
                  ]
                }},
                "rows": [[ ["{identity}"] ]]
              }}
            ]"#
        );
        let rows = parse_sats_sql_response(&body).expect("parse");
        assert_eq!(rows[0]["actorIdentity"], json!(identity));
    }
}
