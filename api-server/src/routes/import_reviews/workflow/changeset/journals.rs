//! Resolve only the journal entries named by reviewed spreadsheet links.
//! A missing projection must not turn a linked source into an apparently new sale.

use std::collections::{BTreeMap, BTreeSet};

use chrono::DateTime;
use futures_util::{stream, StreamExt, TryStreamExt};
use serde_json::{json, Map, Value};

use crate::routes::import_reviews::{history_period::calendar_date, model::decimal};
use crate::{
    error::ApiError,
    query_exec::{
        enrich_authoritative_currency, execute_authorized_resource_record,
        resolve_membership_company_id, row_u64,
    },
    trusted_context::TrustedOperationContext,
    wire_format::{lower_hex, positive_decimal_id},
};

const MAX_MOVES: usize = 64;
const PARALLEL_READS: usize = 4;

fn unavailable() -> ApiError {
    ApiError::Conflict("Linked accounting evidence is unavailable or inconsistent".into())
}

fn link_id(link: &Value) -> Result<u64, ApiError> {
    link["id"]
        .as_str()
        .and_then(positive_decimal_id)
        .ok_or_else(unavailable)
}

fn move_ids(links: &[Value], company: u64) -> Result<BTreeSet<u64>, ApiError> {
    let mut ids = BTreeSet::new();
    for link in links {
        let first = link["first"].as_u64().ok_or_else(unavailable)?;
        let last = link["last"].as_u64().ok_or_else(unavailable)?;
        if link["companyId"].as_str().and_then(positive_decimal_id) != Some(company)
            || !link["sha256"].as_str().is_some_and(|s| lower_hex(s, 64))
            || !link["sheet"].as_str().is_some_and(|s| !s.trim().is_empty())
            || first == 0
            || last < first
        {
            return Err(unavailable());
        }
        ids.insert(link_id(link)?);
        if ids.len() > MAX_MOVES {
            return Err(ApiError::Unprocessable(
                "Compare at most 64 linked journal entries at a time".into(),
            ));
        }
    }
    Ok(ids)
}

pub(super) fn journal_day(timestamp: &Value) -> Option<String> {
    let value = timestamp
        .get("microsSinceUnixEpoch")
        .or_else(|| timestamp.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(timestamp);
    let micros = value.as_i64().or_else(|| value.as_str()?.parse().ok())?;
    // The native journal owner stores UTC midnight. Do not truncate a local timestamp.
    if micros % 86_400_000_000 != 0 {
        return None;
    }
    let day = DateTime::from_timestamp_micros(micros)?
        .date_naive()
        .to_string();
    calendar_date(&day).ok()?;
    Some(day)
}

struct Journal {
    day: String,
    amount: String,
    state: String,
    currency_id: u64,
}

fn journal(row: &Value, org: u64, company: u64, id: u64) -> Result<Journal, ApiError> {
    let number = |camel, snake| {
        row_u64(row, camel, snake)
            .ok()
            .flatten()
            .filter(|value| *value > 0)
            .ok_or_else(unavailable)
    };
    let currency_id = number("currencyId", "currency_id")?;
    let state = row["state"]
        .as_str()
        .ok_or_else(unavailable)?
        .to_ascii_lowercase();
    let move_type = row.get("moveType").unwrap_or(&row["move_type"]);
    if number("id", "id")? != id
        || number("organizationId", "organization_id")? != org
        || number("companyId", "company_id")? != company
        || number("companyCurrencyId", "company_currency_id")? != currency_id
        || !move_type
            .as_str()
            .is_some_and(|s| s.eq_ignore_ascii_case("entry"))
        || !matches!(state.as_str(), "posted" | "draft")
    {
        return Err(unavailable());
    }
    let amount = match row.get("amountTotal").unwrap_or(&row["amount_total"]) {
        Value::Number(value) => value.to_string(),
        Value::String(value) => value.clone(),
        _ => return Err(unavailable()),
    };
    if !decimal(&amount).is_some_and(|value| value > 0) {
        return Err(unavailable());
    }
    Ok(Journal {
        day: journal_day(&row["date"]).ok_or_else(unavailable)?,
        amount,
        state,
        currency_id,
    })
}

fn bind(
    mut links: Vec<Value>,
    entries: &BTreeMap<u64, Journal>,
    currencies: &[Value],
) -> Result<Vec<Value>, ApiError> {
    let mut codes = BTreeMap::new();
    for row in currencies {
        let id = row["currency_id"].as_u64().ok_or_else(unavailable)?;
        let code = row["currency_code"]
            .as_str()
            .filter(|s| s.len() == 3 && s.bytes().all(|b| b.is_ascii_uppercase()))
            .ok_or_else(unavailable)?;
        if codes.insert(id, code).is_some() {
            return Err(unavailable());
        }
    }
    for link in &mut links {
        let entry = entries.get(&link_id(link)?).ok_or_else(unavailable)?;
        let currency = codes.get(&entry.currency_id).ok_or_else(unavailable)?;
        link["currencyId"] = json!(entry.currency_id.to_string());
        link["currency"] = json!(currency);
        link["amount"] = json!(entry.amount);
        link["date"] = json!(entry.day);
        link["state"] = json!(entry.state);
    }
    Ok(links)
}

pub(super) async fn load(
    context: &TrustedOperationContext,
    company: u64,
    links: Vec<Value>,
) -> Result<Vec<Value>, ApiError> {
    if links.is_empty() {
        return Ok(links);
    }
    let ids = move_ids(&links, company)?;
    let org = context.organization_id();
    resolve_membership_company_id(
        context.client(),
        org,
        context.actor_identity(),
        Some(company),
        "Record source company scope denied",
    )
    .await?;
    let entries: BTreeMap<_, _> = stream::iter(ids)
        .map(|id| async move {
            let row = execute_authorized_resource_record(
                context.client(),
                "account-moves",
                org,
                company,
                id,
                Some(context.field_access()),
            )
            .await?
            .ok_or_else(unavailable)?;
            Ok::<_, ApiError>((id, journal(&row, org, company, id)?))
        })
        .buffer_unordered(PARALLEL_READS)
        .try_collect()
        .await?;

    // Use the same organization-scoped, field-authorized batch lookup as the
    // authoritative record reader. Never accept a code from a source link.
    let currency_ids: BTreeSet<_> = entries.values().map(|entry| entry.currency_id).collect();
    let mut relations = Map::new();
    let rows = currency_ids
        .into_iter()
        .map(|id| json!({"currency_id": id}))
        .collect();
    relations.insert("moves".into(), Value::Array(rows));
    enrich_authoritative_currency(
        context.client(),
        org,
        &mut Value::Null,
        &mut relations,
        context.field_access(),
    )
    .await;
    let currencies = relations["moves"].as_array().ok_or_else(unavailable)?;
    bind(links, &entries, currencies)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn link(id: u64) -> Value {
        json!({
            "companyId": "7", "id": id.to_string(), "sha256": "a".repeat(64),
            "sheet": "Sales", "first": 5, "last": 12
        })
    }

    fn entry() -> Value {
        json!({
            "organizationId": 2, "companyId": 7, "id": 9,
            "moveType": "Entry", "state": "Posted", "amountTotal": 125.25,
            "date": {"microsSinceUnixEpoch": "86400000000"},
            "currencyId": 3, "companyCurrencyId": 3
        })
    }

    #[test]
    fn bounded_by_distinct_moves_and_company() {
        let mut links: Vec<_> = (1..=64).map(link).collect();
        links.push(link(1));
        assert_eq!(move_ids(&links, 7).map(|ids| ids.len()).ok(), Some(64));
        assert!(move_ids(&links, 8).is_err());
        links.push(link(65));
        assert!(move_ids(&links, 7).is_err());
        let mut invalid = link(9);
        invalid["last"] = json!(4);
        assert!(move_ids(&[invalid], 7).is_err());
    }

    #[test]
    fn rejects_removed_fields_cross_scope_non_entries_and_inexact_amounts() {
        for (field, invalid) in [
            ("id", json!(10)),
            ("organizationId", json!(3)),
            ("companyId", json!(4)),
            ("moveType", json!("OutInvoice")),
            ("state", json!("cancel")),
            ("amountTotal", Value::Null),
            ("amountTotal", json!("12.3456789")),
            ("amountTotal", json!(-10)),
            ("companyCurrencyId", json!(8)),
            ("date", json!(86_400_000_001_i64)),
        ] {
            let mut row = entry();
            row[field] = invalid;
            assert!(journal(&row, 2, 7, 9).is_err(), "{field}");
        }
    }

    #[test]
    fn one_authorized_move_can_explain_several_links() -> Result<(), ApiError> {
        let entries = BTreeMap::from([(9, journal(&entry(), 2, 7, 9)?)]);
        let mut second = link(9);
        second["first"] = json!(10);
        let links = vec![link(9), second];
        assert!(bind(links.clone(), &entries, &[]).is_err());
        assert!(bind(links.clone(), &entries, &[json!({"currency_id": 3})]).is_err());
        let rows = [json!({"currency_id": 3, "currency_code": "RWF"})];
        let bound = bind(links, &entries, &rows)?;
        assert_eq!(bound[1]["first"], 10);
        for row in bound {
            assert_eq!(row["date"], "1970-01-02");
            assert_eq!(row["amount"], "125.25");
            assert_eq!(row["state"], "posted");
            assert_eq!(row["currency"], "RWF");
            assert_eq!(row["currencyId"], "3");
        }
        Ok(())
    }

    #[test]
    fn native_snake_case_draft_keeps_text_amount() -> Result<(), ApiError> {
        let row = json!({
            "organization_id": "2", "company_id": "7", "id": "9",
            "move_type": "entry", "state": "Draft", "amount_total": "90.50",
            "date": {"__timestamp_micros_since_unix_epoch__": 0},
            "currency_id": "3", "company_currency_id": "3"
        });
        let value = journal(&row, 2, 7, 9)?;
        assert_eq!(value.day, "1970-01-01");
        assert_eq!(value.state, "draft");
        assert_eq!(value.amount, "90.50");
        Ok(())
    }
}
