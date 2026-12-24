//! Reconstruct the exact subset that can be handled by the historical sales owner.
use super::{digest, journals::journal_day, stale, ApiError, ShopSales, Task, Transaction};
use crate::{
    query_exec::row_u64, routes::import_reviews::model::decimal,
    trusted_context::TrustedOperationContext,
};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Serialize)]
pub(super) struct Detail {
    pub batch: i64,
    pub item: i64,
    pub revision: i32,
    pub preview: Value,
}

#[derive(Serialize)]
pub(super) struct Bundle {
    pub journal: String,
    pub ledger: String,
    pub currency: String,
    pub amount: String,
    pub dependencies: Vec<String>,
    pub details: Vec<Detail>,
}
pub(super) type Plan = BTreeMap<String, Bundle>;

fn id(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row_u64(row, camel, snake).ok().flatten().filter(|n| *n > 0)
}
fn money(value: &Value) -> Option<i128> {
    match value {
        Value::String(s) => decimal(s),
        Value::Number(n) => decimal(&n.to_string()),
        _ => None,
    }
}

pub(super) fn ledger(
    task: &Task<'_>,
    link: &Value,
    moves: &[Value],
    lines: &[Value],
) -> Option<String> {
    let target = link["id"].as_str()?.parse().ok()?;
    let currency = link["currencyId"].as_str()?.parse().ok()?;
    let mut matched = moves.iter().filter(|m| id(m, "id", "id") == Some(target));
    let header = matched.next()?;
    let journal = id(header, "journalId", "journal_id")?;
    let valid = |row: &Value| {
        id(row, "organizationId", "organization_id") == Some(task.viewer.organization)
            && id(row, "companyId", "company_id") == Some(task.viewer.company)
            && id(row, "journalId", "journal_id") == Some(journal)
            && id(row, "currencyId", "currency_id") == Some(currency)
            && id(row, "companyCurrencyId", "company_currency_id") == Some(currency)
            && journal_day(&row["date"]).as_deref() == link["date"].as_str()
    };
    let total = money(&link["amount"])?;
    if matched.next().is_some()
        || !valid(header)
        || total <= 0
        || link["state"] != "posted"
        || !header["state"].as_str()?.eq_ignore_ascii_case("posted")
        || !header
            .get("moveType")
            .unwrap_or(&header["move_type"])
            .as_str()?
            .eq_ignore_ascii_case("entry")
        || money(header.get("amountTotal").unwrap_or(&header["amount_total"]))? != total
    {
        return None;
    }
    let mut children = BTreeMap::new();
    let mut accounts = BTreeSet::new();
    let (mut debits, mut credits) = (0i128, 0i128);
    for line in lines
        .iter()
        .filter(|l| id(l, "moveId", "move_id") == Some(target))
    {
        if !valid(line)
            || !line
                .get("parentState")
                .unwrap_or(&line["parent_state"])
                .as_str()?
                .eq_ignore_ascii_case("posted")
            || children.insert(id(line, "id", "id")?, line).is_some()
        {
            return None;
        }
        accounts.insert(id(line, "accountId", "account_id")?);
        let (debit, credit) = (money(&line["debit"])?, money(&line["credit"])?);
        if debit < 0 || credit < 0 || (debit > 0) == (credit > 0) {
            return None;
        }
        debits = debits.checked_add(debit)?;
        credits = credits.checked_add(credit)?;
    }
    if debits != total || credits != total || accounts.len() < 2 {
        return None;
    }
    digest(&(header, children)).ok()
}

fn source(row: &Value) -> Option<(i64, i64)> {
    Some((
        row["batchId"].as_str()?.parse().ok()?,
        row["itemId"].as_str()?.parse().ok()?,
    ))
}
fn text<'a>(row: &'a Value, key: &str) -> Result<&'a str, ApiError> {
    row[key].as_str().ok_or_else(stale)
}

fn known(row: &Value) -> bool {
    let facts = &row["facts"];
    row["status"] == "ready"
        && facts["kind"] == "shop_sale"
        && facts["productId"]
            .as_str()
            .and_then(|id| id.parse::<u64>().ok())
            .is_some_and(|id| id > 0)
        && facts["sku"].as_str().is_some_and(|sku| {
            !sku.trim().is_empty() && !sku.trim().to_ascii_uppercase().starts_with("HIST")
        })
        && facts["unit"]
            .as_str()
            .is_some_and(|unit| !unit.trim().is_empty())
}

pub(super) async fn candidate(
    tx: &Transaction<'_>,
    owner: &ShopSales<'_>,
    mut bundle: Bundle,
    link: &Value,
    sources: &BTreeMap<(i64, i64), (i32, String)>,
) -> Result<Option<Bundle>, ApiError> {
    let mut batches = BTreeMap::<i64, Vec<_>>::new();
    for (&(batch, item), (revision, group)) in sources {
        bundle.dependencies.push(group.clone());
        batches
            .entry(batch)
            .or_default()
            .push((item, *revision, None));
    }
    let mut total = 0i128;
    let mut prior = BTreeSet::new();
    for (batch, rows) in batches {
        let result = owner.rows(tx, batch, &rows, true).await?;
        let results = result["results"].as_array().ok_or_else(stale)?;
        if results.len() != rows.len() {
            return Ok(None);
        }
        for ((item, revision, _), preview) in rows.into_iter().zip(results) {
            if !known(preview)
                || preview["itemId"].as_str().and_then(|id| id.parse().ok()) != Some(item)
                || preview["periodStart"] != link["date"]
                || preview["periodEnd"] != link["date"]
                || preview["facts"]["currency"] != link["currency"]
                || preview["recordId"]
                    .as_str()
                    .is_some_and(|id| !prior.insert(id.to_owned()))
            {
                return Ok(None);
            }
            total += money(&preview["facts"]["amount"]).ok_or_else(stale)?;
            bundle.details.push(Detail {
                batch,
                item,
                revision,
                preview: preview.clone(),
            });
        }
    }
    Ok((!bundle.details.is_empty() && Some(total) == money(&link["amount"])).then_some(bundle))
}

// A different journal may already cover the source or the native record
// matched by a fresh export. Check both unique claims before offering staging.
pub(super) async fn prior_claims(
    tx: &Transaction<'_>,
    task: &Task<'_>,
    plan: &Plan,
) -> Result<BTreeSet<String>, ApiError> {
    if plan.is_empty() {
        return Ok(BTreeSet::new());
    }
    let mut groups = Vec::new();
    let mut items = Vec::new();
    let mut records = Vec::new();
    for (group, bundle) in plan {
        for detail in &bundle.details {
            groups.push(group.as_str());
            items.push(detail.item);
            let record = &detail.preview["recordId"];
            records.push(if record.is_null() {
                None
            } else {
                Some(
                    record
                        .as_str()
                        .ok_or_else(stale)?
                        .parse::<i64>()
                        .map_err(|_| stale())?,
                )
            });
        }
    }
    let rows = tx.query(
        "SELECT DISTINCT proposed.group_id
         FROM unnest($3::text[], $4::bigint[], $5::bigint[]) AS proposed(group_id, item_id, record_id)
         WHERE EXISTS (
             SELECT 1 FROM lumiere_platform.import_changeset_detail d
             WHERE d.organization_id=$1::text::numeric AND d.company_id=$2::text::numeric
               AND (d.item_id=proposed.item_id OR d.record_id=proposed.record_id)
         )",
        &[&task.org, &task.company, &groups, &items, &records],
    ).await.map_err(ApiError::internal)?;
    Ok(rows.into_iter().map(|row| row.get(0)).collect())
}

pub(super) async fn build<'a>(
    tx: &Transaction<'_>,
    ctx: &TrustedOperationContext,
    task: &Task<'a>,
    items: &[Value],
    links: &[Value],
    output: &mut Value,
) -> Result<(Plan, Option<ShopSales<'a>>), ApiError> {
    let groups = output["groups"].as_array_mut().ok_or_else(stale)?;
    let mut sales = BTreeMap::new();
    let mut targets = BTreeSet::new();
    for group in groups.iter_mut() {
        group["eligible"] = json!(false);
        group["dependencies"] = json!([]);
        group["blocker"] = json!("unsupported_effect");
        if group["adapter"] == "journal"
            && group["reason"] == "journal_match"
            && group["kind"] == "link"
        {
            targets.insert(
                text(group, "targetId")?
                    .parse::<u64>()
                    .map_err(|_| stale())?,
            );
            group["blocker"] = json!("unverified_journal");
        } else if group["adapter"] == "shop_sale" {
            for r in group["sources"].as_array().ok_or_else(stale)? {
                sales.insert(
                    source(r).ok_or_else(stale)?,
                    (
                        text(group, "id")?.to_owned(),
                        group["reason"] != "local_edit"
                            && matches!(group["kind"].as_str(), Some("add" | "link" | "unchanged"))
                            && group["sources"].as_array().is_some_and(|s| s.len() == 1),
                    ),
                );
            }
        }
    }
    let mut plan = Plan::new();
    if targets.is_empty() {
        return Ok((plan, None));
    }
    let ids = targets.into_iter().collect::<Vec<_>>();
    let (moves, lines) = super::super::native::read_records(ctx, task.viewer.company, &ids).await?;
    let mut owner = ShopSales::load(ctx, task.viewer, task.creator, task.request).await?;
    for group in groups.iter().filter(|g| {
        g["adapter"] == "shop_sale"
            && matches!(g["kind"].as_str(), Some("add" | "link" | "unchanged"))
            && g["reason"] != "local_edit"
    }) {
        if let Some((_, item)) = source(&group["sources"][0]) {
            owner.include(item, &group["changes"]);
        }
    }
    let revisions = items
        .iter()
        .filter_map(|i| Some((source(i)?, i32::try_from(i["revision"].as_i64()?).ok()?)))
        .collect::<BTreeMap<_, _>>();
    let covered=tx.query("SELECT DISTINCT journal_id::text FROM lumiere_platform.import_changeset_detail
        WHERE organization_id=$1::text::numeric AND company_id=$2::text::numeric AND journal_id=ANY($3::text[]::numeric[])",
        &[&task.org,&task.company,&ids.iter().map(u64::to_string).collect::<Vec<_>>()]).await.map_err(ApiError::internal)?
        .into_iter().map(|r|r.get::<_,String>(0)).collect::<BTreeSet<_>>();
    for group in groups
        .iter_mut()
        .filter(|g| g["blocker"] == "unverified_journal")
    {
        let journal = text(group, "targetId")?.to_owned();
        if covered.contains(&journal) {
            group["blocker"] = json!("already_verified");
            continue;
        }
        let link = links
            .iter()
            .find(|l| l["id"] == journal)
            .ok_or_else(stale)?;
        let Some(ledger) = ledger(task, link, &moves, &lines) else {
            continue;
        };
        let mut sources = BTreeMap::new();
        let mut valid = true;
        for r in group["sources"].as_array().ok_or_else(stale)? {
            let key = source(r).ok_or_else(stale)?;
            if let Some((id, supported)) = sales.get(&key) {
                valid &= *supported;
                sources.insert(key, (*revisions.get(&key).ok_or_else(stale)?, id.clone()));
            }
        }
        if sources.len() > 200 {
            group["blocker"] = json!("preview_limit");
            continue;
        }
        if !valid || sources.is_empty() {
            group["blocker"] = json!("ambiguous_sale");
            continue;
        }
        let bundle = Bundle {
            journal,
            ledger,
            currency: text(link, "currency")?.to_owned(),
            amount: text(link, "amount")?.to_owned(),
            dependencies: vec![],
            details: vec![],
        };
        let Some(bundle) = candidate(tx, &owner, bundle, link, &sources).await? else {
            group["blocker"] = json!("missing_product");
            continue;
        };
        plan.insert(text(group, "id")?.to_owned(), bundle);
    }
    let claimed = prior_claims(tx, task, &plan).await?;
    for group in groups.iter_mut() {
        let id = text(group, "id")?;
        if claimed.contains(id) {
            plan.remove(id);
            group["blocker"] = json!("ambiguous_sale");
            continue;
        }
        let Some(bundle) = plan.get(id) else {
            continue;
        };
        group["products"]=json!(bundle.dependencies.iter().zip(&bundle.details).map(|(group,detail)| {
            let facts=&detail.preview["facts"];
            json!({"groupId":group,"productId":facts["productId"],"name":facts["canonicalProductName"],"sku":facts["sku"]})
        }).collect::<Vec<_>>());
        group["dependencies"] = json!(bundle.dependencies);
        group["eligible"] = json!(true);
        group["blocker"] = Value::Null;
    }
    Ok((plan, Some(owner)))
}
