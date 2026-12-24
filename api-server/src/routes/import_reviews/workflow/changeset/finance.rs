//! Reconciliation is a link or a reviewed draft amendment. This adapter has
//! no create, post, delete, payment or inventory command.
mod expense;
mod native;
#[cfg(test)]
mod tests;

use super::{digest, receipt, stale, ApiError, Apply, Extra, Extras, Task};
use crate::{
    routes::import_reviews::model::decimal,
    trusted_context::TrustedOperationContext,
    wire_format::{lower_hex, positive_decimal_id},
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use tokio_postgres::Transaction;

const DRAFT: &str = "draft_amendment";
const EXPENSE: &str = "expense_link";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Evidence {
    entry: native::Entry,
    after: i64,
    source: String,
    alternate: Option<String>,
    reference: Option<String>,
    sources: Value,
    claim: String,
}

fn amount(v: &Value) -> Option<i64> {
    let value = match v {
        Value::String(s) => decimal(s)?,
        Value::Number(n) => decimal(&n.to_string())?,
        _ => return None,
    };
    (value % 1_000_000 == 0 && (0..=1_000_000_000_000_000i128).contains(&value))
        .then_some((value / 1_000_000) as i64)
}

fn coordinate(item: &Value) -> Option<Value> {
    let source = &item["source"];
    let sheet = match source["sheet"].as_str() {
        Some(name) if !name.trim().is_empty() => name,
        None if source["sheet"].is_null()
            && source["multiWorksheet"] != true
            && source["file"]
                .as_str()?
                .to_ascii_lowercase()
                .ends_with(".csv") =>
        {
            "CSV"
        }
        _ => return None,
    };
    if !lower_hex(source["sha256"].as_str()?, 64)
        || source["rowBasis"]
            .as_str()
            .is_some_and(|basis| basis != "source_line")
        || source["row"].as_u64()? == 0
        || item["revision"].as_i64()? <= 0
    {
        return None;
    }
    Some(
        json!({"sha256":source["sha256"],"sheet":sheet,"row":source["row"],
        "itemId":item["itemId"],"batchId":item["batchId"],"revision":item["revision"]}),
    )
}

fn change<'a>(g: &'a Value, name: &str, side: &str) -> Option<&'a Value> {
    Some(
        &g["changes"]
            .as_array()?
            .iter()
            .find(|c| c["field"] == name)?[side],
    )
}

fn append(
    g: &mut Value,
    name: &str,
    before: Option<String>,
    after: Option<String>,
) -> Result<(), ApiError> {
    g["changes"]
        .as_array_mut()
        .ok_or_else(stale)?
        .push(json!({"field":name,"before":before,"after":after,"base":null}));
    Ok(())
}

fn sides(g: &mut Value, entry: &native::Entry, after: i64) -> Result<(), ApiError> {
    for (name, value) in [
        ("debitAccountId", entry.debit.account.to_string()),
        ("creditAccountId", entry.credit.account.to_string()),
        (
            "state",
            if entry.posted { "posted" } else { "draft" }.into(),
        ),
    ] {
        append(g, name, Some(value.clone()), Some(value))?;
    }
    for name in ["debit", "credit"] {
        append(
            g,
            name,
            Some(entry.before.to_string()),
            Some(after.to_string()),
        )?
    }
    Ok(())
}

// The worker has already verified full reviewed range coverage, the day,
// currency, sales arithmetic and overlap holds. Independently require exactly
// one confirmed report control before allowing a change to the books.
fn draft(
    g: &Value,
    items: &BTreeMap<(&str, &str), &Value>,
    entry: &native::Entry,
) -> Option<Evidence> {
    let after = amount(change(g, "amount", "after")?)?;
    if entry.posted
        || !entry.marker.is_null()
        || !entry.binding.is_null()
        || after == 0
        || entry.before.abs_diff(after) <= 1
        || !g["holds"].as_array()?.is_empty()
        || g["kind"] != "conflict"
        || g["targetId"].as_str().and_then(positive_decimal_id) != Some(entry.target)
        || change(g, "start", "after")? != &entry.date
        || change(g, "currency", "after")? != "RWF"
        || amount(change(g, "amount", "before")?)? != entry.before
    {
        return None;
    }
    let mut sources = Vec::new();
    let mut controls = 0;
    let mut coordinates = BTreeSet::new();
    for reference in g["sources"].as_array()? {
        let item = items.get(&(
            reference["batchId"].as_str()?,
            reference["itemId"].as_str()?,
        ))?;
        let source = coordinate(item)?;
        if item["state"] != "confirmed"
            || source["row"] != reference["row"]
            || !coordinates.insert((
                source["sha256"].as_str()?.to_owned(),
                source["sheet"].as_str()?.to_owned(),
                source["row"].as_u64()?,
            ))
        {
            return None;
        }
        if let Some(value) = item["proposed"].get("reported_sales_subtotal") {
            if amount(value)? != after {
                return None;
            }
            controls += 1;
        }
        sources.push(source);
    }
    if controls != 1 || sources.len() < 2 {
        return None;
    }
    Some(Evidence {
        entry: entry.clone(),
        after,
        source: digest(&coordinates).ok()?,
        alternate: None,
        reference: None,
        sources: json!(sources),
        claim: digest(&("reviewed-sales-control", g.get("sources")?)).ok()?,
    })
}

fn enable(
    g: &mut Value,
    extras: &mut Extras,
    evidence: Evidence,
    adapter: &'static str,
) -> Result<(), ApiError> {
    g["kind"] = json!(if adapter == DRAFT { "update" } else { "link" });
    g["eligible"] = json!(true);
    g["blocker"] = Value::Null;
    let id = g["id"].as_str().ok_or_else(stale)?.to_owned();
    let extra = Extra {
        adapter,
        amount: Some((evidence.after - evidence.entry.before).to_string()),
        currency: Some("RWF".into()),
        lines: 2,
        target: Some(evidence.entry.target.to_string()),
        payload: json!(evidence),
    };
    if extras.insert(id, extra).is_some() {
        return Err(stale());
    }
    Ok(())
}

async fn covered(
    tx: &Transaction<'_>,
    task: &Task<'_>,
    targets: &BTreeSet<u64>,
) -> Result<BTreeSet<String>, ApiError> {
    let ids: Vec<_> = targets.iter().map(u64::to_string).collect();
    let rows=tx.query("SELECT journal_entry_id::text FROM lumiere_platform.import_changeset_finance
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND journal_entry_id=ANY($3::text[]::numeric[])
        UNION SELECT journal_id::text FROM lumiere_platform.import_changeset_detail
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND journal_id=ANY($3::text[]::numeric[])",
        &[&task.org,&task.company,&ids]).await.map_err(ApiError::internal)?;
    Ok(rows.iter().map(|r| r.get(0)).collect())
}

pub(super) async fn extend(
    tx: &Transaction<'_>,
    ctx: &TrustedOperationContext,
    task: &Task<'_>,
    items: &[Value],
    groups: &mut Vec<Value>,
    extras: &mut Extras,
) -> Result<(), ApiError> {
    let expenses: Vec<_> = items
        .iter()
        .filter(|item| item["proposed"]["observation_kind"] == "expense")
        .collect();
    let mismatch = |g: &Value| g["adapter"] == "journal" && g["reason"] == "journal_mismatch";
    if expenses.is_empty() && !groups.iter().any(mismatch) {
        return Ok(());
    }
    if !tx
        .query_one(
            "SELECT to_regclass('lumiere_platform.import_changeset_finance') IS NOT NULL",
            &[],
        )
        .await
        .map_err(ApiError::internal)?
        .get::<_, bool>(0)
    {
        return Ok(());
    }
    let index = items
        .iter()
        .filter_map(|i| Some(((i["batchId"].as_str()?, i["itemId"].as_str()?), i)))
        .collect();
    let links: Vec<Value> = tx
        .query(include_str!("links.sql"), &task.params())
        .await
        .map_err(ApiError::internal)?
        .iter()
        .map(|r| r.get(0))
        .collect();
    if links.len() > 256 {
        return Err(stale());
    }
    let sources: Vec<_> = expenses.iter().map(|i| expense::source(i)).collect();
    let valid: Vec<_> = sources.iter().flatten().cloned().collect();
    if valid.len() > 200 {
        return Err(ApiError::Unprocessable(
            "Compare up to 200 confirmed expenses at once".into(),
        ));
    }
    let claims = expense::claims(tx, task, &valid).await?;
    let mut targets = BTreeMap::<u64, usize>::new();
    let mut candidates = Vec::new();
    for source in &sources {
        let prior = source
            .as_ref()
            .and_then(|s| claims.get(s["key"].as_str()?))
            .map(Vec::as_slice)
            .unwrap_or_default();
        let candidate = source
            .as_ref()
            .ok_or("unverified_expense")
            .and_then(|s| expense::candidate(s, prior, &links))
            .and_then(|id| id.ok_or("unverified_expense"));
        if let Ok(id) = candidate {
            *targets.entry(id).or_default() += 1
        }
        candidates.push((candidate, prior));
    }
    let id = |g: &Value| g["targetId"].as_str().and_then(positive_decimal_id);
    for g in groups.iter().filter(|g| g["adapter"] == "journal") {
        if let Some(target) = id(g) {
            *targets.entry(target).or_default() += 1
        }
    }
    let ids = targets.keys().copied().collect();
    let entries = native::read(ctx, task, &ids).await?;
    let saved = covered(tx, task, &ids).await?;
    for g in groups.iter_mut().filter(|g| mismatch(g)) {
        g["blocker"] = json!("finance_review");
        let Some(target) = id(g) else { continue };
        if saved.contains(&target.to_string()) {
            g["blocker"] = json!("already_verified");
            continue;
        }
        let Some(entry) = entries.get(&target) else {
            continue;
        };
        let Some(after) = change(g, "amount", "after").and_then(amount) else {
            continue;
        };
        if amount(change(g, "amount", "before").ok_or_else(stale)?) != Some(entry.before) {
            continue;
        }
        g["adapter"] = json!(DRAFT);
        sides(g, entry, after)?;
        if entry.posted {
            // The original posting is immutable. A finance reviewer must
            // separately authorize a reversal and replacement in Accounting.
            g["blocker"] = json!("posted_correction");
            continue;
        }
        append(
            g,
            "draftDelta",
            Some("0".into()),
            Some((after - entry.before).to_string()),
        )?;
        if targets[&target] == 1 && crate::commands::changeset_mutation_available(native::ACTION) {
            if let Some(evidence) = draft(g, &index, entry) {
                enable(g, extras, evidence, DRAFT)?
            }
        }
    }

    for ((item, source), (candidate, prior)) in expenses.into_iter().zip(sources).zip(candidates) {
        let key = digest(&(EXPENSE, &item["batchId"], &item["itemId"]))?;
        let mut group = json!({"id":key,"adapter":EXPENSE,"kind":"held","record":"Expense",
            "reason":"unverified_expense","eligible":false,"dependencies":[],"holds":[],
            "blocker":candidate.err().unwrap_or("unverified_expense"),"changes":[],"targetId":null,
            "sources":[{"batchId":item["batchId"],"itemId":item["itemId"],"row":item["source"]["row"]}]});
        if let Some(source) = source {
            let entry = candidate.ok().and_then(|id| entries.get(&id));
            append(
                &mut group,
                "amount",
                entry.map(|e| e.before.to_string()),
                source["amount"].as_i64().map(|n| n.to_string()),
            )?;
            append(
                &mut group,
                "start",
                entry.map(|e| e.date.clone()),
                source["day"].as_str().map(str::to_owned),
            )?;
            if let Some(entry) = entry {
                let target = entry.target.to_string();
                group["targetId"] = json!(target);
                if targets[&entry.target] != 1 {
                    group["blocker"] = json!("duplicate_expense")
                } else if saved.contains(&target) {
                    group["blocker"] = json!("already_verified")
                } else if let Some(evidence) = expense::proof(item, &source, prior, entry)? {
                    group["reason"] = json!("prior_match");
                    group["record"] = json!(format!("Expense · {}", entry.date));
                    group["changes"][0]["after"] = json!(entry.before.to_string());
                    group["changes"][1]["after"] = json!(entry.date);
                    append(
                        &mut group,
                        "currency",
                        Some("RWF".into()),
                        Some("RWF".into()),
                    )?;
                    sides(&mut group, entry, entry.before)?;
                    enable(&mut group, extras, evidence, EXPENSE)?;
                }
            }
        }
        groups.push(group)
    }
    Ok(())
}

fn evidence(op: &Apply<'_>, extra: &Extra) -> Result<(Evidence, String, Value), ApiError> {
    let proof: Evidence = serde_json::from_value(extra.payload.clone()).map_err(|_| stale())?;
    if extra.adapter != op.adapter
        || extra.target != Some(proof.entry.target.to_string())
        || extra.amount != Some((proof.after - proof.entry.before).to_string())
        || extra.currency.as_deref() != Some("RWF")
        || extra.lines != 2
        || (proof.entry.posted, proof.entry.before == proof.after)
            != match op.adapter {
                DRAFT => (false, false),
                EXPENSE => (true, true),
                _ => return Err(stale()),
            }
    {
        return Err(stale());
    }
    let t = op.task;
    // The operation identifies the economic effect across requests. The
    // separate approval binding prevents attributing a previous write to
    // another operator, changed assignment or re-prepared selection.
    let operation = digest(&(
        "finance-claim-v1",
        &t.org,
        &t.company,
        op.adapter,
        proof.entry.target,
        &proof.source,
    ))?;
    let approval = digest(&(
        "finance-approval-v1",
        t.creator,
        t.request,
        t.viewer.actor,
        t.grant,
        op.selection,
        op.group,
    ))?;
    let marker = native::marker(&operation, &proof.source, &approval);
    Ok((proof, operation, marker))
}

async fn read_entry(op: &Apply<'_>, target: u64) -> Result<native::Entry, ApiError> {
    native::read(op.ctx, op.task, &BTreeSet::from([target]))
        .await?
        .remove(&target)
        .ok_or_else(stale)
}

async fn persist(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    proof: &Evidence,
    operation: &str,
    current: &native::Entry,
) -> Result<Vec<String>, ApiError> {
    let t = op.task;
    let target = current.target.to_string();
    let readback = digest(&current)?;
    receipt(tx, op, operation, &target, &readback).await?;
    let saved = tx
        .execute(
            "INSERT INTO lumiere_platform.import_changeset_finance
        (organization_id,company_id,operation_id,group_id,kind,journal_entry_id,source_key,
            alternate_key,external_reference,evidence,readback)
        VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$6::text::numeric,$7,$8,$9,$10,$11)
        ON CONFLICT DO NOTHING",
            &[
                &t.org,
                &t.company,
                &operation,
                &op.group,
                &op.adapter,
                &target,
                &proof.source,
                &proof.alternate,
                &proof.reference,
                &json!(proof),
                &json!(current),
            ],
        )
        .await
        .map_err(ApiError::internal)?;
    if saved != 1 {
        return Err(stale());
    }
    Ok(vec![target])
}

async fn check_claim(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    proof: &Evidence,
) -> Result<(), ApiError> {
    super::super::overlap::lock_company(tx, op.task.viewer).await?;
    let t = op.task;
    let conflict=tx.query_one("SELECT EXISTS(SELECT FROM lumiere_platform.import_changeset_finance
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric
        AND (source_key=$3 OR external_reference=$4 OR journal_entry_id=$5::text::numeric))
        OR EXISTS(SELECT FROM lumiere_platform.import_changeset_detail
            WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND journal_id=$5::text::numeric)",
        &[&t.org,&t.company,&proof.source,&proof.reference,&proof.entry.target.to_string()]).await.map_err(ApiError::internal)?;
    if conflict.get::<_, bool>(0) {
        return Err(stale());
    }
    Ok(())
}

pub(super) async fn apply(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Vec<String>, ApiError> {
    let (proof, operation, marker) = evidence(op, extra)?;
    check_claim(tx, op, &proof).await?;
    let target = proof.entry.target;
    let before = read_entry(op, target).await?;
    if before != proof.entry {
        return Err(stale());
    }
    if op.adapter == EXPENSE {
        let sources = proof.sources.as_array().ok_or_else(stale)?;
        let claims = expense::claims(tx, op.task, sources).await?;
        let prior = claims
            .get(&proof.source)
            .map(Vec::as_slice)
            .unwrap_or_default();
        if proof.claim != digest(&prior)? {
            return Err(stale());
        }
        return persist(tx, op, &proof, &operation, &before).await;
    }
    before.amend(op, proof.after, &marker).await?;
    let after = read_entry(op, target).await?;
    if !before.matches_amendment(&after, proof.after, &marker) {
        return Err(stale());
    }
    persist(tx, op, &proof, &operation, &after).await
}

pub(super) async fn recover(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Option<Vec<String>>, ApiError> {
    if op.adapter != DRAFT {
        return Err(stale());
    }
    let (proof, operation, marker) = evidence(op, extra)?;
    check_claim(tx, op, &proof).await?;
    let current = read_entry(op, proof.entry.target).await?;
    if !proof
        .entry
        .matches_amendment(&current, proof.after, &marker)
    {
        return Ok(None);
    }
    persist(tx, op, &proof, &operation, &current)
        .await
        .map(Some)
}
