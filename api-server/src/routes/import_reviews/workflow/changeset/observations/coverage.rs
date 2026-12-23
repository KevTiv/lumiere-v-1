use super::model::{amount_text, key, Facts, COUNT, PERIOD};
use super::storage::{history, installed, Saved};
use super::{ApiError, StorageScope, Transaction};
use crate::routes::import_reviews::{history_period::calendar_date, model::decimal};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

type Scope = (String, String, String, String);
type Daily<'a> = BTreeMap<Scope, Vec<&'a Value>>;

fn daily_by_measure(rows: &[Value]) -> Option<Daily<'_>> {
    let mut index = Daily::new();
    for row in rows {
        let shop = key(row["shop"].as_str()?);
        let unit = key(row["unit"].as_str()?);
        let currency = row["currency"].as_str()?;
        let labels = [row["product"].as_str(), row["sourceProduct"].as_str()]
            .into_iter()
            .flatten()
            .map(key)
            .collect::<BTreeSet<_>>();
        for label in labels {
            let scope = (shop.clone(), label, unit.clone(), currency.to_string());
            index.entry(scope).or_default().push(row);
        }
    }
    Some(index)
}

fn coverage(f: &Facts, index: &Daily<'_>) -> Option<&'static str> {
    let scope = (
        key(f.shop.as_deref()?),
        key(&f.product),
        key(f.unit.as_deref()?),
        f.currency.clone()?,
    );
    let mut dates = BTreeSet::new();
    let mut products = BTreeSet::new();
    let (mut amount, mut quantity) = (0i128, 0i128);
    for row in index.get(&scope).into_iter().flatten() {
        let day = row["day"].as_str()?;
        if day < f.start.as_str() || day >= f.end_exclusive.as_str() {
            continue;
        }
        dates.insert(day);
        products.insert(row["productId"].as_str()?);
        amount = amount.checked_add(decimal(row["amount"].as_str()?)?)?;
        quantity = quantity.checked_add(decimal(row["quantity"].as_str()?)?)?;
    }
    if dates.is_empty() {
        return Some("separate");
    }
    let days = calendar_date(&f.end_exclusive).ok()? - calendar_date(&f.start).ok()?;
    // Even exact totals do not prove full coverage if days or product
    // identities are missing. Never infer zero on an unobserved day.
    let complete = days.num_days() == dates.len() as i64
        && products.len() == 1
        && amount == decimal(f.amount.as_deref()?)?
        && quantity == decimal(f.quantity.as_deref()?)?;
    Some(if complete { "superseded" } else { "overlap" })
}

pub(super) fn project(
    rows: &[Saved],
    daily: &[Value],
    from: Option<&str>,
    through: Option<&str>,
) -> Option<Value> {
    let index = daily_by_measure(daily)?;
    let mut totals: BTreeMap<(&str, &str), (i128, usize)> = BTreeMap::new();
    let (mut counts, mut partial, mut overlaps) = (0usize, 0usize, 0usize);
    let mut details = Vec::new();
    for saved in rows {
        let claim = &saved.claim;
        let f = &claim.facts;
        let start = f.start.as_str();
        let end = f.end_exclusive.as_str();
        if from.is_some_and(|d| end <= d) || through.is_some_and(|d| start > d) {
            continue;
        }
        let last = calendar_date(end).ok()?.pred_opt()?.to_string();
        if from.is_some_and(|d| start < d) || through.is_some_and(|d| last.as_str() > d) {
            partial += 1;
            continue;
        }
        let status = if claim.adapter == PERIOD {
            coverage(f, &index)?
        } else {
            "separate"
        };
        match status {
            "overlap" => overlaps += 1,
            "superseded" => {}
            _ if claim.adapter == COUNT => counts += 1,
            _ => {
                let currency = f.currency.as_deref()?;
                let sum = totals.entry((&claim.adapter, currency)).or_default();
                sum.0 = sum.0.checked_add(decimal(f.amount.as_deref()?)?)?;
                sum.1 += 1;
            }
        }
        let mut detail = serde_json::to_value(f).ok()?;
        detail.as_object_mut()?.extend(json!({
            "id":saved.id.to_string(),"adapter":claim.adapter,"coverage":status,
            "batchId":claim.batch.to_string(),"itemId":claim.item.to_string(),"revision":claim.revision,
            "recordId":claim.native.map(|n|n.to_string())
        }).as_object()?.clone());
        details.push(detail);
    }
    let totals=totals.into_iter().map(|((adapter,currency),(amount,lines))|
        json!({"adapter":adapter,"currency":currency,"amount":amount_text(amount),"lines":lines})).collect::<Vec<_>>();
    Some(json!({
        "status":if details.is_empty() && partial==0{"empty"}else{"verified"},
        "totals":totals,"counts":counts,"overlaps":overlaps,"partial":partial,"details":details,
    }))
}

fn incomplete() -> Value {
    json!({"status":"incomplete","totals":[],"counts":0,"overlaps":0,"partial":0,"details":[]})
}

pub(super) async fn summary(
    tx: &Transaction<'_>,
    viewer: StorageScope<'_>,
    from: Option<&str>,
    through: Option<&str>,
) -> Result<Value, ApiError> {
    for bound in [from, through].into_iter().flatten() {
        calendar_date(bound).map_err(ApiError::BadRequest)?;
    }
    if matches!((from,through),(Some(start),Some(end)) if start>end) {
        return Err(ApiError::BadRequest("Invalid coverage dates".into()));
    }
    if !installed(tx).await? {
        return Ok(incomplete());
    }
    let Some(rows) = history(tx, viewer).await? else {
        return Ok(incomplete());
    };
    let mut daily = Vec::new();
    if rows.iter().any(|r| r.claim.adapter == PERIOD) {
        let none = None::<&str>;
        let verified = tx
            .query(
                include_str!("../insights/verified.sql"),
                &[
                    &viewer.organization.to_string(),
                    &viewer.company.to_string(),
                    &none,
                    &none,
                    &none,
                    &none,
                    &(super::super::insights::COVERAGE_LIMIT + 1),
                ],
            )
            .await
            .map_err(ApiError::internal)?;
        let mut evidence = super::super::insights::verified_details(viewer.company, &verified);
        if evidence["status"] == "incomplete" {
            return Ok(incomplete());
        }
        let Some(details) = evidence["details"].as_array_mut() else {
            return Ok(incomplete());
        };
        daily.append(details);
    }
    Ok(project(&rows, &daily, from, through).unwrap_or_else(incomplete))
}
