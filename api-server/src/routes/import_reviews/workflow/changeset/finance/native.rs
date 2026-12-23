//! Compare the complete entry and all lines. A matching total or date is never an identity.
use super::super::journals::journal_day;
use super::{amount, stale, ApiError, Apply, Task};
use crate::{query_exec::row_u64, trusted_context::TrustedOperationContext};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) const ACTION: &str = "amend_reviewed_import_draft";
const MARKER: &str = "lumiere_reviewed_draft_amendment";

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
pub(super) struct Side {
    pub id: u64,
    pub account: u64,
    pub revision: i64,
}

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
pub(super) struct Entry {
    pub target: u64,
    pub revision: i64,
    pub currency: u64,
    pub journal: u64,
    pub day: i64,
    pub date: String,
    pub reference: Option<String>,
    pub posted: bool,
    pub before: i64,
    pub debit: Side,
    pub credit: Side,
    pub marker: Value,
    pub binding: Value,
}

fn field<'a>(row: &'a Value, camel: &str, snake: &str) -> &'a Value {
    row.get(camel).unwrap_or(&row[snake])
}

fn id(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row_u64(row, camel, snake).ok().flatten().filter(|v| *v > 0)
}

fn micros(date: &Value) -> Option<i64> {
    let value = date
        .get("microsSinceUnixEpoch")
        .or_else(|| date.get("__timestamp_micros_since_unix_epoch__"))
        .unwrap_or(date);
    value.as_i64().or_else(|| value.as_str()?.parse().ok())
}

fn revision(row: &Value) -> Option<i64> {
    micros(field(row, "writeDate", "write_date"))
}

fn metadata(row: &Value) -> Option<Value> {
    match &row["metadata"] {
        Value::Null => Some(json!({})),
        Value::String(raw) => serde_json::from_str::<Value>(raw)
            .ok()
            .filter(Value::is_object),
        v if v.is_object() => Some(v.clone()),
        _ => None,
    }
}

pub(super) fn verified(
    org: u64,
    company: u64,
    target: u64,
    header: &Value,
    lines: &[&Value],
) -> Option<Entry> {
    let day = micros(&header["date"])?;
    let date = journal_day(&header["date"])?;
    let currency = id(header, "currencyId", "currency_id")?;
    let journal = id(header, "journalId", "journal_id")?;
    let state = header["state"].as_str()?.to_ascii_lowercase();
    let posted = state == "posted";
    let before = amount(field(header, "amountTotal", "amount_total"))?;
    let in_scope = |row: &Value| {
        id(row, "organizationId", "organization_id") == Some(org)
            && id(row, "companyId", "company_id") == Some(company)
            && id(row, "currencyId", "currency_id") == Some(currency)
            && id(row, "companyCurrencyId", "company_currency_id") == Some(currency)
            && id(row, "journalId", "journal_id") == Some(journal)
            && micros(&row["date"]) == Some(day)
    };
    if id(header, "id", "id")? != target
        || !in_scope(header)
        || !field(header, "moveType", "move_type")
            .as_str()?
            .eq_ignore_ascii_case("entry")
        || (!posted
            && (state != "draft"
                || field(header, "autoPost", "auto_post") != false
                || field(header, "postedBefore", "posted_before") != false))
        || before == 0
        || lines.len() != 2
    {
        return None;
    }
    let meta = metadata(header)?;
    let binding = &meta["lumiere_import_proposal"];
    let mut debit = None;
    let mut credit = None;
    for row in lines {
        if !in_scope(row)
            || id(row, "moveId", "move_id")? != target
            || !field(row, "parentState", "parent_state")
                .as_str()?
                .eq_ignore_ascii_case(&state)
        {
            return None;
        }
        let side = Side {
            id: id(row, "id", "id")?,
            account: id(row, "accountId", "account_id")?,
            revision: revision(row)?,
        };
        let (slot, label) = match (amount(&row["debit"])?, amount(&row["credit"])?) {
            (v, 0) if v == before => (&mut debit, "debit"),
            (0, v) if v == before => (&mut credit, "credit"),
            _ => return None,
        };
        let mut expected = binding.clone();
        if !expected.is_null() {
            if !expected.is_object() {
                return None;
            }
            expected["side"] = json!(label);
        }
        if metadata(row)?["lumiere_import_proposal"] != expected || slot.replace(side).is_some() {
            return None;
        }
    }
    let (debit, credit) = (debit?, credit?);
    if debit.account == credit.account || debit.id == credit.id {
        return None;
    }
    Some(Entry {
        target,
        revision: revision(header)?,
        currency,
        journal,
        day,
        date,
        posted,
        before,
        debit,
        credit,
        reference: field(header, "ref", "ref_").as_str().map(str::to_owned),
        marker: meta[MARKER].clone(),
        binding: binding.clone(),
    })
}

pub(super) async fn read(
    ctx: &TrustedOperationContext,
    t: &Task<'_>,
    targets: &BTreeSet<u64>,
) -> Result<BTreeMap<u64, Entry>, ApiError> {
    let mut result = BTreeMap::new();
    if targets.is_empty() {
        return Ok(result);
    }
    let org = ctx.organization_id();
    let company = t.viewer.company;
    if org != t.viewer.organization || targets.len() > 64 || targets.contains(&0) {
        return Err(stale());
    }
    // Only positive, typed, scoped owner IDs reach these filters. Include all
    // sibling lines so an extra line invalidates even a balanced pair.
    let filter = |name: &str| {
        targets
            .iter()
            .map(|id| format!("{name} = {id}"))
            .collect::<Vec<_>>()
            .join(" OR ")
    };
    let headers=ctx.client().query_sql(&format!("SELECT id, organization_id, company_id, journal_id, currency_id, company_currency_id, date, state, move_type, ref_, amount_total, auto_post, posted_before, write_date, metadata FROM account_move WHERE organization_id = {org} AND company_id = {company} AND ({})",filter("id"))).await.map_err(ApiError::internal)?;
    let lines=ctx.client().query_sql(&format!("SELECT id, organization_id, company_id, move_id, account_id, journal_id, currency_id, company_currency_id, date, parent_state, debit, credit, write_date, metadata FROM account_move_line WHERE organization_id = {org} AND company_id = {company} AND ({})",filter("move_id"))).await.map_err(ApiError::internal)?;
    let currencies=ctx.client().query_sql(&format!("SELECT id, organization_id, code, decimal_places, active FROM currency WHERE organization_id = {org} AND code = 'RWF'")).await.map_err(ApiError::internal)?;
    let [currency] = currencies.as_slice() else {
        return Ok(result);
    };
    if id(currency, "organizationId", "organization_id") != Some(org)
        || currency["code"] != "RWF"
        || currency["active"] != true
        || field(currency, "decimalPlaces", "decimal_places") != 0
    {
        return Ok(result);
    }
    for header in &headers {
        let target = id(header, "id", "id")
            .filter(|id| targets.contains(id))
            .ok_or_else(stale)?;
        let children = lines
            .iter()
            .filter(|line| id(line, "moveId", "move_id") == Some(target))
            .collect::<Vec<_>>();
        if let Some(entry) = verified(org, company, target, header, &children) {
            if Some(entry.currency) == id(currency, "id", "id")
                && result.insert(target, entry).is_some()
            {
                return Err(stale());
            }
        }
    }
    Ok(result)
}

pub(super) fn marker(operation: &str, source: &str, approval: &str) -> Value {
    json!({"operation":operation,"source":source,"approval":approval})
}

impl Entry {
    pub(super) fn matches_amendment(&self, current: &Self, after: i64, marker: &Value) -> bool {
        if self.posted
            || !self.marker.is_null()
            || !self.binding.is_null()
            || !marker.is_object()
            || current.revision <= self.revision
            || current.debit.revision <= self.debit.revision
            || current.credit.revision <= self.credit.revision
        {
            return false;
        }
        let mut expected = self.clone();
        expected.marker = marker.clone();
        expected.before = after;
        expected.revision = current.revision;
        expected.debit.revision = current.revision;
        expected.credit.revision = current.revision;
        current == &expected
    }

    pub(super) async fn amend(
        &self,
        op: &Apply<'_>,
        after: i64,
        marker: &Value,
    ) -> Result<(), ApiError> {
        if self.posted
            || !self.marker.is_null()
            || !self.binding.is_null()
            || self.before.abs_diff(after) <= 1
            || !crate::commands::changeset_mutation_available(ACTION)
        {
            return Err(stale());
        }
        let payload = json!({"operation":marker["operation"],"approval":marker["approval"],"source":marker["source"],
            "target":self.target,"revision":self.revision,"currency":self.currency,"journal":self.journal,
            "day":self.day,"before":self.before,"after":after,"debit":self.debit,"credit":self.credit});
        crate::commands::dispatch_changeset_mutation(
            op.state,
            op.session,
            ACTION,
            json!([
                op.task.viewer.organization,
                op.task.viewer.company,
                payload.to_string()
            ]),
        )
        .await
    }
}
