use super::model::{coordinate, key, Claim, Facts, COUNT, CUSTOMER, PERIOD};
use super::storage::Saved;
use super::{digest, stale, ApiError, Task, Transaction};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

pub(super) enum Decision {
    Add,
    Link(i64, String),
    Prior(i64),
    Conflict,
}

// Legacy records already saved by Sales or Warehouse must stay there. A
// verified link can cover them in the historical projection without replay.
pub(super) async fn native(tx: &Transaction<'_>, task: &Task<'_>) -> Result<Vec<Claim>, ApiError> {
    let rows = super::super::collect(
        tx,
        "select to_jsonb(r) - 'created_at' from lumiere_platform.module_backfill_record r
        where r.organization_id=$1::text::numeric and r.company_id=$2::text::numeric
          and (r.module='warehouse' or r.facts->>'kind'='sales' or
               (r.facts->>'kind'='shop_sale' and r.period_start<>r.period_end))
        limit 10001",
        &[&task.org, &task.company],
        10000,
        &mut (16 * 1024 * 1024),
    )
    .await?;
    rows.iter().map(native_row).collect()
}

fn native_row(row: &Value) -> Result<Claim, ApiError> {
    let f = &row["facts"];
    let adapter = match f["kind"].as_str() {
        Some("sales") => CUSTOMER,
        Some("warehouse") => COUNT,
        Some("shop_sale") => PERIOD,
        _ => return Err(stale()),
    };
    let get = |name: &str| row[name].as_str().ok_or_else(stale);
    let id = |name: &str| row[name].as_i64().ok_or_else(stale);
    Ok(Claim {
        batch: id("batch_id")?,
        item: id("item_id")?,
        revision: i32::try_from(id("source_revision")?).map_err(|_| stale())?,
        source: coordinate(
            get("source_sha256")?,
            get("source_worksheet")?,
            id("source_row")?,
        )?,
        adapter: adapter.to_string(),
        facts: Facts::native(f, get("period_start")?, get("period_end")?).ok_or_else(stale)?,
        native: Some(id("id")?),
        native_digest: Some(digest(row)?),
    })
}

#[derive(Clone, Copy)]
enum Origin {
    Incoming(usize),
    Prior(i64),
    Native,
}

// Group connected intervals within a business scope in O(n log n). Adjacent
// half-open periods are independent. Never select one of several matches.
pub(super) fn compare(
    new: &[Claim],
    history: &[Saved],
    legacy: &[Claim],
) -> Result<Vec<Decision>, ApiError> {
    let linked: BTreeSet<_> = history.iter().filter_map(|s| s.claim.native).collect();
    let mut sources = BTreeMap::new();
    let mut windows = Vec::new();
    let mut conflicts = BTreeSet::new();
    let mut locations = BTreeMap::new();
    let mut decisions: Vec<_> = new.iter().map(|_| Decision::Add).collect();
    let all = history
        .iter()
        .map(|s| (Origin::Prior(s.id), &s.claim))
        .chain(
            legacy
                .iter()
                .filter(|row| !row.native.is_some_and(|id| linked.contains(&id)))
                .map(|row| (Origin::Native, row)),
        )
        .chain(
            new.iter()
                .enumerate()
                .map(|(i, row)| (Origin::Incoming(i), row)),
        );
    for (origin, row) in all {
        let f = &row.facts;
        let scope = f.scope(&row.adapter)?;
        let operation = row.operation()?;
        if row.adapter == COUNT {
            let seen = locations
                .entry((key(&f.product), &f.start))
                .or_insert([false; 2]);
            seen[usize::from(f.location.is_some())] = true;
        }
        if let Some((old, old_id)) = sources.insert(&row.source, (origin, operation.clone())) {
            if let Origin::Incoming(i) = origin {
                if old_id != operation {
                    conflicts.insert(i);
                }
                if let Origin::Incoming(j) = old {
                    conflicts.extend([i, j]);
                }
            }
        }
        windows.push((
            scope,
            f.start.as_str(),
            f.end_exclusive.as_str(),
            origin,
            row,
        ));
    }
    windows.sort_by(|a, b| (&a.0, a.1).cmp(&(&b.0, b.1)));
    let mut rest = windows.as_slice();
    while let Some(first) = rest.first() {
        let mut stop = first.2;
        let mut n = 1;
        while n < rest.len() && rest[n].0 == first.0 && rest[n].1 < stop {
            stop = stop.max(rest[n].2);
            n += 1;
        }
        let block = &rest[..n];
        if n > 1 {
            for (pos, entry) in block.iter().enumerate() {
                let Origin::Incoming(i) = entry.3 else {
                    continue;
                };
                decisions[i] = if n == 2 && entry.4.facts == block[1 - pos].4.facts {
                    let prior = block[1 - pos].4;
                    match block[1 - pos].3 {
                        Origin::Prior(id) => Decision::Prior(id),
                        Origin::Native => Decision::Link(
                            prior.native.ok_or_else(stale)?,
                            prior.native_digest.clone().ok_or_else(stale)?,
                        ),
                        _ => Decision::Conflict,
                    }
                } else {
                    Decision::Conflict
                };
            }
        }
        rest = &rest[n..];
    }
    for i in conflicts {
        decisions[i] = Decision::Conflict
    }
    // A count without a location could already include a known location
    // for the same product and day. Do not silently add either twice.
    for (i, row) in new.iter().enumerate() {
        if row.adapter == COUNT
            && locations.get(&(key(&row.facts.product), &row.facts.start)) == Some(&[true, true])
        {
            decisions[i] = Decision::Conflict;
        }
    }
    Ok(decisions)
}
