//! Effect routing is separate from task authorization. Clients supply only group IDs.
//! Never aggregate unlike measures or add historical observations to ledger totals.
use super::{finance, observations, sku, stale, ApiError, StorageScope, Task, Transaction};
use crate::{routes::import_reviews::model::decimal, trusted_context::TrustedOperationContext};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub(super) type Extras = BTreeMap<String, Extra>;

#[derive(Serialize)]
pub(super) struct Extra {
    pub adapter: &'static str,
    pub amount: Option<String>,
    pub currency: Option<String>,
    pub lines: usize,
    pub target: Option<String>,
    pub payload: Value,
}

pub(super) struct Apply<'a> {
    pub task: &'a Task<'a>,
    pub selection: &'a str,
    pub key: &'a str,
    pub note: &'a str,
    pub group: &'a str,
    pub state: &'a crate::state::AppState,
    pub session: &'a crate::session::ApiSession,
    pub ctx: &'a TrustedOperationContext,
    pub adapter: &'static str,
}

const ADAPTERS: [&str; 7] = [
    "journal",
    "period_sale",
    "customer_summary",
    "physical_count",
    "sku",
    "draft_amendment",
    "expense_link",
];

/// Configuration entries use exact organization/company/producer/operation tuples.
/// A claimed producer can only narrow an authenticated reviewer's authority.
#[derive(Serialize, Default)]
pub(super) struct Release(BTreeMap<String, BTreeSet<String>>);
impl Release {
    pub(super) fn configured(viewer: StorageScope<'_>) -> Self {
        Self::parse(
            viewer,
            &std::env::var("LUMIERE_CHANGESET_WRITES").unwrap_or_default(),
        )
    }
    pub(super) fn parse(viewer: StorageScope<'_>, settings: &str) -> Self {
        let prefix = format!("{}/{}/", viewer.organization, viewer.company);
        let mut rules = Self::default();
        for entry in settings.split(',') {
            let Some((producer, adapter)) = entry
                .trim()
                .strip_prefix(&prefix)
                .and_then(|s| s.split_once('/'))
            else {
                continue;
            };
            if matches!(producer, "erp" | "harness") && ADAPTERS.contains(&adapter) {
                rules
                    .0
                    .entry(producer.to_string())
                    .or_default()
                    .insert(adapter.to_owned());
            }
        }
        rules
    }
    pub(super) fn permits(&self, producer: &str, adapter: &str) -> bool {
        self.0
            .get(producer)
            .is_some_and(|allowed| allowed.contains(adapter))
    }
}

pub(super) async fn extend(
    tx: &Transaction<'_>,
    ctx: &TrustedOperationContext,
    task: &Task<'_>,
    items: &[Value],
    output: &mut Value,
) -> Result<Extras, ApiError> {
    let mut extras = Extras::new();
    let groups = output["groups"].as_array_mut().ok_or_else(stale)?;
    observations::extend(tx, ctx, task, items, groups, &mut extras).await?;
    finance::extend(tx, ctx, task, items, groups, &mut extras).await?;
    sku::extend(tx, ctx, task, items, groups, &mut extras).await?;
    let mut seen = BTreeSet::new();
    for g in groups.iter() {
        let id = g["id"].as_str().ok_or_else(stale)?;
        if !seen.insert(id) || !crate::wire_format::lower_hex(id, 64) {
            return Err(stale());
        }
        if let Some(extra) = extras.get(id) {
            if g["eligible"] != true
                || g["adapter"] != extra.adapter
                || !ADAPTERS.contains(&extra.adapter)
                || extra.adapter == "journal"
                || !g["holds"].as_array().is_some_and(Vec::is_empty)
                || !g["blocker"].is_null()
            {
                return Err(stale());
            }
        }
    }
    if extras.keys().any(|id| !seen.contains(id.as_str())) {
        return Err(stale());
    }
    Ok(extras)
}

/// Count prepared sources once even if they support several business operations.
/// A recognized control can participate in a question without creating a record.
pub(super) fn source_coverage(items: &[Value], groups: &[Value]) -> Result<Value, ApiError> {
    let mut seen = BTreeSet::new();
    for group in groups {
        for source in group["sources"].as_array().ok_or_else(stale)? {
            seen.insert((
                source["batchId"].as_str().ok_or_else(stale)?,
                source["itemId"].as_str().ok_or_else(stale)?,
            ));
        }
    }
    let mut other = BTreeMap::<&str, usize>::new();
    for item in items {
        let batch = item["batchId"].as_str().ok_or_else(stale)?;
        let id = item["itemId"].as_str().ok_or_else(stale)?;
        if !seen.remove(&(batch, id)) {
            *other.entry(batch).or_default() += 1;
        }
    }
    if !seen.is_empty() {
        return Err(stale());
    }
    Ok(
        json!({"total":items.len(),"unclassified":other.into_iter().map(|(batch,count)|json!({"batchId":batch,"count":count})).collect::<Vec<_>>()}),
    )
}

pub(super) fn impact<'a>(
    selected: impl Iterator<Item = &'a Extra>,
) -> Result<Vec<Value>, ApiError> {
    let mut totals = BTreeMap::<(&str, Option<&str>), (Option<i128>, usize, usize)>::new();
    for effect in selected {
        let currency = effect.currency.as_deref();
        let entry = totals.entry((effect.adapter, currency)).or_default();
        if let Some(value) = effect.amount.as_deref() {
            if !currency.is_some_and(|c| c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase()))
            {
                return Err(stale());
            }
            entry.0 = Some(
                entry
                    .0
                    .unwrap_or(0)
                    .checked_add(decimal(value).ok_or_else(stale)?)
                    .ok_or_else(stale)?,
            );
        } else if currency.is_some() {
            return Err(stale());
        }
        entry.1 += effect.lines;
        entry.2 += 1;
    }
    Ok(totals.into_iter().map(|((adapter,currency),(value,lines,groups))|{
        let amount=value.map(|v|{
            let sign=if v<0{"-"}else{""};
            let v=v.unsigned_abs();
            let text=format!("{sign}{}.{:06}",v/1_000_000,v%1_000_000);
            text.trim_end_matches('0').trim_end_matches('.').to_owned()
        });
        json!({"adapter":adapter,"currency":currency,"amount":amount,"lines":lines,"groups":groups})
    }).collect())
}

pub(super) async fn receipt(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    operation: &str,
    target: &str,
    readback: &str,
) -> Result<(), ApiError> {
    let t = op.task;
    let inserted=tx.execute("INSERT INTO lumiere_platform.import_changeset_receipt
        (organization_id,company_id,actor_identity,request_id,revision,selection,approver,grant_revision,
         executor,request_key,operation_id,target_id,readback,verified_at,operation_type)
        VALUES ($1::text::numeric,$2::text::numeric,$3,$4,$5,$5,$6,$7,$6,$8,$9,$10,$11,now(),$12)
        ON CONFLICT DO NOTHING",
        &[&t.org,&t.company,&t.creator,&t.request,&op.selection,&t.viewer.actor,&t.grant,&op.key,&operation,&target,&readback,&op.adapter])
        .await.map_err(ApiError::internal)?;
    if inserted != 1 {
        return Err(stale());
    }
    Ok(())
}

pub(super) fn restore(value: &Value) -> Result<Extra, ApiError> {
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Frozen {
        adapter: String,
        amount: Option<String>,
        currency: Option<String>,
        lines: usize,
        target: Option<String>,
        payload: Value,
    }
    let Frozen {
        adapter,
        amount,
        currency,
        lines,
        target,
        payload,
    } = serde_json::from_value(value.clone()).map_err(|_| stale())?;
    let adapter = match adapter.as_str() {
        "sku" => "sku",
        "draft_amendment" => "draft_amendment",
        _ => return Err(stale()),
    };
    Ok(Extra {
        adapter,
        amount,
        currency,
        lines,
        target,
        payload,
    })
}

// This is a readback path only. Never dispatch a new mutation for an old revision.
pub(super) async fn recover(
    tx: &Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Value, ApiError> {
    let ids = match extra.adapter {
        "sku" => sku::recover(tx, op, extra).await?,
        "draft_amendment" => finance::recover(tx, op, extra).await?,
        _ => return Err(stale()),
    };
    let (status, ids, reason) = match ids {
        Some(ids)
            if !ids.is_empty()
                && ids
                    .iter()
                    .all(|id| crate::wire_format::positive_decimal_id(id).is_some()) =>
        {
            ("verified", ids, None)
        }
        None => ("blocked", vec![], Some("receipt_missing")),
        _ => return Err(stale()),
    };
    Ok(
        json!({"groupId":op.group,"adapter":op.adapter,"targetId":extra.target,"status":status,"recordIds":ids,"reason":reason}),
    )
}

pub(super) async fn apply(
    tx: &mut Transaction<'_>,
    op: &Apply<'_>,
    extra: &Extra,
) -> Result<Value, ApiError> {
    let sp = tx.transaction().await.map_err(ApiError::internal)?;
    let result = match extra.adapter {
        "period_sale" | "customer_summary" | "physical_count" => {
            observations::apply(&sp, op, extra).await
        }
        "draft_amendment" | "expense_link" => finance::apply(&sp, op, extra).await,
        "sku" => sku::apply(&sp, op, extra).await,
        _ => return Err(stale()),
    };
    // A native command may already be durable. Roll the SQL transaction back
    // on any uncertain readback, retaining the original approval for recovery.
    if matches!(extra.adapter, "sku" | "draft_amendment") && result.is_err() {
        return Err(result.err().unwrap_or_else(stale));
    }
    let (status, ids, reason) = match result {
        Ok(ids)
            if !ids.is_empty()
                && ids
                    .iter()
                    .all(|id| crate::wire_format::positive_decimal_id(id).is_some()) =>
        {
            sp.commit().await.map_err(ApiError::internal)?;
            ("verified", ids, None)
        }
        Ok(_) | Err(ApiError::Conflict(_)) => {
            sp.rollback().await.map_err(ApiError::internal)?;
            ("blocked", vec![], Some("review_required"))
        }
        Err(e) => return Err(e),
    };
    Ok(
        json!({"groupId":op.group,"adapter":op.adapter,"targetId":extra.target,"status":status,"recordIds":ids,"reason":reason}),
    )
}

/// Only a summary is shared here. Source cells and operator identity stay on their original authorized routes.
pub(super) async fn history(
    tx: &Transaction<'_>,
    task: &Task<'_>,
    before: Option<i32>,
) -> Result<Vec<Value>, ApiError> {
    let rows=tx.query("SELECT version,snapshot->'review' AS review,
        to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS at
        FROM lumiere_platform.import_changeset_event
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND actor_identity=$3
        AND request_id=$4 AND ($5::int IS NULL OR version<$5) ORDER BY version DESC LIMIT 25",
        &[&task.org,&task.company,&task.creator,&task.request,&before]).await.map_err(ApiError::internal)?;
    Ok(rows.iter().map(|r|{
        let v:Value=r.get("review");
        let report=v["focus"].as_str().and_then(|id|v["recommendations"][id].as_str());
        json!({"preferredItem":report,"version":r.get::<_,i32>("version"),"at":r.get::<_,String>("at"),"status":v["status"],
            "note":v["note"],"focus":v["focus"],"selection":v["selection"],
            "staged":v["staged"].as_array().map_or(0,Vec::len),"excluded":v["excluded"].as_array().map_or(0,Vec::len),
            "verified":v["outcomes"].as_array().map_or(0,|rows|rows.iter().filter(|o|o["status"]=="verified").count())})
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rollout_requires_exact_company_producer_and_operation() {
        let viewer = StorageScope {
            organization: 12,
            company: 4097,
            actor: "alice",
        };
        let configured = Release::parse(
            viewer,
            "12/4097/erp/sku,12/4098/erp/journal,1/4097/harness/sku,12/4097/erp/*",
        );
        assert!(configured.permits("erp", "sku"));
        assert!(!configured.permits("harness", "sku"));
        assert!(!configured.permits("erp", "journal"));
        assert!(!Release::default().permits("erp", "sku"));
    }
    #[test]
    fn money_and_counts_do_not_blend() {
        let effect = |adapter, amount: Option<&str>| Extra {
            adapter,
            amount: amount.map(str::to_owned),
            currency: amount.map(|_| "RWF".into()),
            lines: 1,
            target: None,
            payload: Value::Null,
        };
        let count = effect("physical_count", None);
        let a = effect("draft_amendment", Some("-0.25"));
        let b = effect("period_sale", Some("100"));
        let rows = impact([&count, &a, &b].into_iter()).unwrap();
        assert_eq!(rows.len(), 3);
        assert_eq!(rows[0]["amount"], "-0.25");
        assert!(rows[2]["amount"].is_null());
    }
}
