//! Merge approved historical observations separately from transactional sales,
//! inventory and accounting. All evidence is selected by the saved task.
mod compare;
mod coverage;
mod model;
mod storage;
#[cfg(test)]
mod tests;

use super::{digest, stale, ApiError, Apply, Extra, Extras, StorageScope, Task, Transaction};
use crate::{routes::import_reviews::model::decimal, trusted_context::TrustedOperationContext};
use compare::Decision;
use model::{delta, Claim, Facts, COUNT, CUSTOMER, PERIOD};
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub(super) async fn summary(
    tx: &Transaction<'_>,
    viewer: StorageScope<'_>,
    from: Option<&str>,
    through: Option<&str>,
) -> Result<Value, ApiError> {
    coverage::summary(tx, viewer, from, through).await
}

pub(super) async fn apply(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Vec<String>, ApiError> {
    storage::store(tx, op, extra).await
}

fn evidence<'a>(item: &'a Value, name: &str) -> Option<&'a str> {
    item["fields"]
        .as_array()?
        .iter()
        .find(|f| f["key"] == name)?["sourceValue"]
        .as_str()
}

fn report(item: &Value) -> Option<(&str, &str, &str)> {
    Some((
        item["source"]["sha256"].as_str()?,
        item["source"]["sheet"].as_str().unwrap_or(""),
        evidence(item, "report_row")?,
    ))
}

fn source(item: &Value) -> Option<(i64, i64)> {
    Some((
        item["batchId"].as_str()?.parse().ok()?,
        item["itemId"].as_str()?.parse().ok()?,
    ))
}

fn calculation(group: &mut Value, facts: &Facts) {
    if let Some((computed, Some(reason))) = facts.calculation() {
        if let Some(changes) = group["changes"].as_array_mut() {
            changes.push(delta("computedAmount", &Value::String(computed)));
            if reason == "rounding_policy_required" {
                changes.push(delta("roundingPolicy", &Value::Null));
            }
        }
    }
}

fn candidates(items: &[Value], groups: &mut Vec<Value>) -> Result<Vec<(usize, Claim)>, ApiError> {
    let mut supplemental = BTreeMap::new();
    let mut controls = BTreeMap::new();
    let mut positions = BTreeMap::new();
    for item in items {
        positions.insert(source(item).ok_or_else(stale)?, item);
        let proposed = &item["proposed"];
        if proposed.get("reported_sales_subtotal").is_some() {
            if let Some(key) = report(item) {
                let amount = |name: &str| proposed[name].as_str().and_then(decimal);
                let verified = amount("reported_sales_subtotal").filter(|v| {
                    Some(*v) == amount("source_sales_line_sum")
                        && amount("sales_subtotal_difference") == Some(0)
                });
                if controls.insert(key, verified).is_some() {
                    controls.insert(key, None);
                }
            }
        }
        let adapter = match proposed["observation_kind"].as_str() {
            Some("historical_customer_sales_summary") => CUSTOMER,
            Some("historical_inventory_count") => COUNT,
            _ => continue,
        };
        let facts = Facts::prepared(item, adapter);
        let id = digest(&(adapter, &item["batchId"], &item["itemId"]))?;
        let label = if adapter == COUNT {
            &facts.product
        } else {
            facts.customer.as_deref().unwrap_or("—")
        };
        groups.push(json!({"id":id,"record":format!("{} · {}",label,facts.start),"adapter":adapter,
            "changes":facts.changes(adapter)?,"sources":[{"batchId":item["batchId"],"itemId":item["itemId"],
             "row":item["source"]["row"]}],"targetId":null,"dependencies":[],"holds":[]}));
        supplemental.insert(groups.len() - 1, (adapter, facts, item));
    }
    // The control is source evidence. Recompute the proposed total as well
    // so an edit or excluded line cannot reuse a previously balanced control.
    for group in groups.iter().filter(|g| g["adapter"] == "shop_sale") {
        let Some(item) = source(&group["sources"][0]).and_then(|id| positions.get(&id)) else {
            continue;
        };
        let Some(total) = report(item).and_then(|k| controls.get_mut(&k)) else {
            continue;
        };
        let amount = Facts::from_sale(group).and_then(|f| decimal(f.amount.as_deref()?));
        *total = total
            .zip(amount)
            .and_then(|(rest, line)| rest.checked_sub(line));
    }
    let mut result = Vec::new();
    for (index, group) in groups.iter_mut().enumerate() {
        let (adapter, facts, item) = if let Some(row) = supplemental.remove(&index) {
            row
        } else {
            if group["adapter"] != "shop_sale"
                || group["kind"] != "held"
                || !group["sources"].as_array().is_some_and(|s| s.len() == 1)
            {
                continue;
            }
            let Some(facts) = Facts::from_sale(group) else {
                continue;
            };
            if !facts.multi_day() {
                calculation(group, &facts);
                if group["holds"]
                    .as_array()
                    .is_some_and(|h| h.iter().any(|v| v == "rounding_policy_required"))
                {
                    group["blocker"] = json!("rounding_policy_required");
                }
                continue;
            }
            if group["reason"] != "period_overlap" && group["reason"] != "needs_evidence" {
                continue;
            }
            let item = positions
                .get(&source(&group["sources"][0]).ok_or_else(stale)?)
                .ok_or_else(stale)?;
            group["adapter"] = json!(PERIOD);
            (PERIOD, facts, *item)
        };
        calculation(group, &facts);
        let mut holds = facts.holds(item, adapter);
        if adapter == PERIOD {
            if let Some(key) = report(item) {
                match controls.get(&key) {
                    Some(Some(0)) => {}
                    Some(_) => holds.push("subtotal_mismatch"),
                    None => holds.push("missing_subtotal"),
                }
            }
            if group["reason"] != "period_overlap" {
                holds.push("missing_evidence")
            }
        } else if evidence(item, "observation_kind")
            != item["proposed"]["observation_kind"].as_str()
            || item["fields"].as_array().is_some_and(|fields| {
                fields.iter().any(|f| {
                    f["sourceValue"]
                        .as_str()
                        .is_some_and(|s| s.trim_start().starts_with('='))
                })
            })
        {
            holds.push("missing_evidence")
        }
        let reasons = group["holds"].as_array_mut().ok_or_else(stale)?;
        for reason in holds {
            if !reasons.iter().any(|r| r == reason) {
                reasons.push(json!(reason));
            }
        }
        let held = !reasons.is_empty();
        let rounding = reasons.iter().any(|v| v == "rounding_policy_required");
        group["kind"] = json!("held");
        group["reason"] = json!("needs_evidence");
        group["eligible"] = json!(false);
        group["blocker"] = json!(if rounding {
            "rounding_policy_required"
        } else {
            "missing_evidence"
        });
        if !held {
            result.push((index, Claim::from_item(item, adapter, facts)?))
        }
    }
    Ok(result)
}

pub(super) async fn extend(
    tx: &Transaction<'_>,
    _ctx: &TrustedOperationContext,
    task: &Task<'_>,
    items: &[Value],
    groups: &mut Vec<Value>,
    extras: &mut Extras,
) -> Result<(), ApiError> {
    if !storage::installed(tx).await? {
        return Ok(());
    }
    let (indices, claims): (Vec<_>, Vec<_>) = candidates(items, groups)?.into_iter().unzip();
    if claims.is_empty() {
        return Ok(());
    }
    let saved = storage::history(tx, task.viewer).await?;
    let Some(history) = saved else {
        for i in indices {
            groups[i]["blocker"] = json!("preview_limit")
        }
        return Ok(());
    };
    let legacy = compare::native(tx, task).await?;
    let decisions = compare::compare(&claims, &history, &legacy)?;
    let capacity = history.len()
        + decisions
            .iter()
            .filter(|d| matches!(d, Decision::Add | Decision::Link(..)))
            .count()
        <= storage::MAX_OBSERVATIONS;
    for ((i, mut claim), decision) in indices.into_iter().zip(claims).zip(decisions) {
        let group = &mut groups[i];
        match decision {
            Decision::Conflict => {
                group["kind"] = json!("conflict");
                group["reason"] = json!("possible_duplicate");
                group["blocker"] = json!("period_overlap");
                continue;
            }
            Decision::Prior(id) => {
                group["kind"] = json!("unchanged");
                group["reason"] = json!("prior_match");
                group["targetId"] = json!(id.to_string());
                group["blocker"] = json!("already_verified");
                continue;
            }
            _ if !capacity => {
                group["blocker"] = json!("preview_limit");
                continue;
            }
            Decision::Link(id, readback) => {
                group["kind"] = json!("link");
                group["reason"] = json!("prior_match");
                group["targetId"] = json!(id.to_string());
                claim.native = Some(id);
                claim.native_digest = Some(readback);
            }
            Decision::Add => {
                group["kind"] = json!("add");
                group["reason"] = json!("new_fact");
            }
        }
        group["eligible"] = json!(true);
        group["blocker"] = Value::Null;
        let adapter = match claim.adapter.as_str() {
            COUNT => COUNT,
            CUSTOMER => CUSTOMER,
            PERIOD => PERIOD,
            _ => return Err(stale()),
        };
        let id = group["id"].as_str().ok_or_else(stale)?.to_string();
        extras.insert(
            id,
            Extra {
                adapter,
                lines: 1,
                amount: claim.facts.amount.clone(),
                currency: claim.facts.currency.clone(),
                target: claim.native.map(|n| n.to_string()),
                payload: serde_json::to_value(claim).map_err(ApiError::internal)?,
            },
        );
    }
    Ok(())
}
