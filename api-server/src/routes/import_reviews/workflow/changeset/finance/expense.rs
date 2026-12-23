//! An expense can annotate an existing posting only. It cannot authorize a second posting.
use super::super::super::model::{hash, KIND};
use super::{amount, coordinate, digest, native::Entry, stale, ApiError, Evidence, Task};
use crate::wire_format::positive_decimal_id;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use tokio_postgres::Transaction;

fn unique<'a>(facts: &'a Value, fields: &[&str]) -> Option<&'a str> {
    let mut found = None;
    for key in fields {
        if let Some(value) = facts.get(*key) {
            let text = value.as_str()?.trim();
            if text.is_empty() || text.starts_with('=') || found.is_some_and(|s| s != text) {
                return None;
            }
            found = Some(text)
        }
    }
    found
}

pub(super) fn source(item: &Value) -> Option<Value> {
    let origin = coordinate(item)?;
    let checksum = origin["sha256"].as_str()?;
    let row = origin["row"].as_u64()?;
    let sheet = origin["sheet"].as_str()?;
    let base = format!("{KIND}\0{checksum}\0{row}");
    let qualified = hash(format!("{base}\0{sheet}").as_bytes());
    let bare = hash(base.as_bytes());
    let facts = &item["proposed"];
    let names = ["external_reference", "external_ref", "document_reference"];
    let reference = if names.iter().any(|key| facts.get(key).is_some()) {
        Some(
            unique(facts, &names)?
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .to_lowercase(),
        )
    } else {
        None
    };
    let day = unique(facts, &["posting_date", "transaction_date", "expense_date"]);
    let amount = unique(
        facts,
        &[
            "expense_amount",
            "amount",
            "amount_rwf",
            "expense_amount_rwf",
        ],
    )
    .and_then(|s| amount(&json!(s)))
    .filter(|n| *n > 0);
    if let Some(day) = day {
        if chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d")
            .ok()?
            .to_string()
            != day
        {
            return None;
        }
    }
    if item["state"] != "confirmed" || facts["observation_kind"] != "expense" {
        return None;
    }
    Some(
        json!({"key":qualified,"alternate":bare,"reference":reference,
        "day":day,"amount":amount,"origin":origin}),
    )
}

pub(super) async fn claims(
    tx: &Transaction<'_>,
    task: &Task<'_>,
    sources: &[Value],
) -> Result<BTreeMap<String, Vec<Value>>, ApiError> {
    let mut result = BTreeMap::<String, Vec<Value>>::new();
    if sources.is_empty() {
        return Ok(result);
    }
    let rows = tx
        .query(
            include_str!("claims.sql"),
            &[&task.org, &task.company, &json!(sources)],
        )
        .await
        .map_err(ApiError::internal)?;
    for row in rows {
        result
            .entry(row.get("key"))
            .or_default()
            .push(row.get("proof"))
    }
    Ok(result)
}

pub(super) fn candidate(
    source: &Value,
    claims: &[Value],
    links: &[Value],
) -> Result<Option<u64>, &'static str> {
    let origin = &source["origin"];
    let mut matched = None;
    for link in links {
        let row = origin["row"].as_u64().ok_or("unverified_expense")?;
        if link["sha256"] == origin["sha256"]
            && link["sheet"] == origin["sheet"]
            && link["first"].as_u64().is_some_and(|first| first <= row)
            && link["last"].as_u64().is_some_and(|last| last >= row)
        {
            if link["first"] != row || link["last"] != row || matched.is_some() {
                return Err("duplicate_expense");
            }
            matched = link["id"].as_str().and_then(positive_decimal_id);
        }
    }
    match claims {
        [] => Ok(matched),
        [claim]
            if claim["state"] == "verified"
                && (claim["sourceKey"] == source["key"]
                    || claim["sourceKey"] == source["alternate"]) =>
        {
            let target = claim["target"]
                .as_str()
                .and_then(positive_decimal_id)
                .ok_or("unverified_expense")?;
            if matched.is_some_and(|id| id != target) {
                return Err("duplicate_expense");
            }
            Ok(Some(target))
        }
        _ => Err("duplicate_expense"),
    }
}

fn proof_for_claim(item: &Value, source: &Value, claim: &Value, entry: &Entry) -> bool {
    let binding = &entry.binding;
    let original = &claim["entry"];
    let config = &claim["config"];
    let facts = &item["proposed"];
    let Some(field) = config["amountField"].as_str() else {
        return false;
    };
    let Some(date_field) = config["dateField"].as_str() else {
        return false;
    };
    let date = config["postingDate"]
        .as_str()
        .or_else(|| facts[date_field].as_str());
    claim["state"] == "verified"
        && claim["target"].as_str().and_then(positive_decimal_id) == Some(entry.target)
        && claim["revision"] == item["revision"]
        && claim["itemId"] == item["itemId"]
        && claim["reference"] == source["reference"]
        && claim["day"] == entry.date
        && date == Some(entry.date.as_str())
        && amount(&facts[field]) == Some(entry.before)
        && amount(&claim["amount"]) == Some(entry.before)
        && claim["currency"].as_str().and_then(positive_decimal_id) == Some(entry.currency)
        && original["sourceSha256"] == source["origin"]["sha256"]
        && original["sourceRow"] == source["origin"]["row"]
        && (original["sourceSheet"] == source["origin"]["sheet"]
            || (original["sourceSheet"].is_null() && item["source"]["multiWorksheet"] != true))
        && original["sourceRevision"] == item["revision"]
        && original["batchId"] == item["batchId"]
        && original["reference"]
            .as_str()
            .is_some_and(|r| !r.is_empty() && entry.reference.as_deref() == Some(r))
        && config["journalId"].as_str().and_then(positive_decimal_id) == Some(entry.journal)
        && config["currencyId"].as_str().and_then(positive_decimal_id) == Some(entry.currency)
        && config["debitAccountId"]
            .as_str()
            .and_then(positive_decimal_id)
            == Some(entry.debit.account)
        && config["creditAccountId"]
            .as_str()
            .and_then(positive_decimal_id)
            == Some(entry.credit.account)
        && binding["proposalId"] == claim["proposal"]
        && binding["proposalDigest"] == claim["digest"]
        && binding["itemId"] == item["itemId"]
        && binding["batchId"] == item["batchId"]
        && binding["companyId"] == item["companyId"]
        && binding["revision"] == item["revision"]
        && binding["sourceSheet"] == original["sourceSheet"]
        && binding["sourceRow"] == original["sourceRow"]
        && binding["sourceSha256"] == original["sourceSha256"]
        && binding["side"] == "header"
}

pub(super) fn proof(
    item: &Value,
    source: &Value,
    claims: &[Value],
    entry: &Entry,
) -> Result<Option<Evidence>, ApiError> {
    if !entry.posted || !entry.marker.is_null() {
        return Ok(None);
    }
    let facts = &item["proposed"];
    let valid = match claims {
        [claim] => proof_for_claim(item, source, claim, entry),
        [] => {
            entry.binding.is_null()
                && source["day"] == entry.date
                && source["amount"] == entry.before
                && unique(facts, &["currency_code", "currency"]) == Some("RWF")
                && facts["debit_account_id"]
                    .as_str()
                    .and_then(positive_decimal_id)
                    == Some(entry.debit.account)
                && facts["credit_account_id"]
                    .as_str()
                    .and_then(positive_decimal_id)
                    == Some(entry.credit.account)
                && facts["journal_id"].as_str().and_then(positive_decimal_id) == Some(entry.journal)
                && entry.reference.as_ref().is_some_and(|r| {
                    !r.trim().is_empty()
                        && source["reference"]
                            == r.split_whitespace()
                                .collect::<Vec<_>>()
                                .join(" ")
                                .to_lowercase()
                })
        }
        _ => false,
    };
    if !valid {
        return Ok(None);
    }
    Ok(Some(Evidence {
        entry: entry.clone(),
        after: entry.before,
        source: source["key"].as_str().ok_or_else(stale)?.to_owned(),
        alternate: source["alternate"].as_str().map(str::to_owned),
        reference: source["reference"].as_str().map(str::to_owned),
        sources: json!([source]),
        claim: digest(&claims)?,
    }))
}
