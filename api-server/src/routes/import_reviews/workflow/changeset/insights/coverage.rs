use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};
use tokio_postgres::Row;

use crate::{
    routes::import_reviews::{history_period::calendar_date, model::decimal},
    wire_format::positive_decimal_id,
};

use super::{
    super::{coverage_digest, CoverageRow},
    Filter, Projection,
};

pub(super) const MAX_LINES: i64 = 16_000;
const SCALE: i128 = 1_000_000;

#[derive(Clone, PartialEq)]
pub(super) struct Line {
    pub operation: String,
    pub journal: String,
    pub readback: String,
    pub verified: String,
    pub evidence: CoverageRow,
}

impl Line {
    pub(super) fn read(row: &Row) -> Option<Self> {
        let journal = row.get::<_, Option<String>>("journal_id")?;
        if journal != row.get::<_, &str>("target_id") {
            return None;
        }
        Some(Self {
            operation: row.get("operation_id"),
            journal,
            readback: row.get("readback"),
            verified: row.get("verified"),
            evidence: CoverageRow {
                record: row.get::<_, Option<i64>>("record_id")?,
                batch: row.get::<_, Option<i64>>("batch_id")?,
                item: row.get::<_, Option<i64>>("item_id")?,
                revision: row.get::<_, Option<i32>>("source_revision")?,
                product: row.get::<_, Option<String>>("product_id")?,
                day: row.get::<_, Option<String>>("day")?,
                facts: row.get::<_, Option<Value>>("facts")?,
            },
        })
    }
}

struct Summary<'a> {
    amount: i128,
    lines: usize,
    journals: usize,
    from: &'a str,
    through: &'a str,
}

fn amount_text(amount: i128) -> String {
    format!("{}.{:06}", amount / SCALE, amount % SCALE)
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_owned()
}

fn project(lines: &[Line], projection: Projection, with_task: bool) -> Option<Value> {
    let mut totals: BTreeMap<&str, Summary> = BTreeMap::new();
    let mut details = Vec::new();
    let mut records = BTreeSet::new();
    let mut journals = BTreeSet::new();
    let mut as_of: Option<&str> = None;

    // One immutable receipt per operation. Check the entire ordered evidence set
    // before counting any detail, including when a date filter is present.
    for group in lines.chunk_by(|a, b| a.operation == b.operation) {
        let head = group.first()?;
        positive_decimal_id(&head.journal)?;
        if !journals.insert(&head.journal) {
            return None;
        }
        let evidence: Vec<_> = group.iter().map(|line| line.evidence.clone()).collect();
        if coverage_digest(&head.journal, &evidence).ok()? != head.readback {
            return None;
        }
        as_of = as_of.max(Some(head.verified.as_str()));
        let CoverageRow {
            day, facts: first, ..
        } = &head.evidence;
        calendar_date(day).ok()?;
        let currency = first["currency"].as_str()?;
        if currency.len() != 3 || !currency.bytes().all(|c| c.is_ascii_uppercase()) {
            return None;
        }
        let total = totals.entry(currency).or_insert(Summary {
            amount: 0,
            lines: 0,
            journals: 0,
            from: day,
            through: day,
        });
        total.journals += 1;
        total.from = total.from.min(day);
        total.through = total.through.max(day);

        for line in group {
            let CoverageRow {
                record,
                batch,
                item,
                product: product_id,
                day: date,
                facts,
                revision,
            } = &line.evidence;
            let shop = facts["shop"].as_str()?;
            let product = facts["canonicalProductName"].as_str()?;
            let sku = facts["sku"].as_str()?.trim();
            let unit = facts["unit"].as_str()?.trim();
            let quantity = facts["quantity"].as_str()?;
            let price = facts["unitPrice"].as_str()?;
            let amount = facts["amount"].as_str()?;
            let value = decimal(amount)?;
            positive_decimal_id(product_id)?;
            if line.journal != head.journal
                || line.readback != head.readback
                || line.verified != head.verified
                || *revision <= 0
                || date != day
                || [record, batch, item].iter().any(|id| **id <= 0)
                || !records.insert(record)
                || facts["kind"] != "shop_sale"
                || facts["productId"].as_str() != Some(product_id.as_str())
                || sku.is_empty()
                || sku.to_ascii_uppercase().starts_with("HIST")
                || unit.is_empty()
                || facts["currency"] != currency
                || facts["shop"] != first["shop"]
                || product.trim().is_empty()
                || shop.trim().is_empty()
                || value < 0
                || decimal(quantity)? <= 0
                || decimal(price)? < 0
            {
                return None;
            }
            total.amount = total.amount.checked_add(value)?;
            total.lines += 1;
            if projection != Projection::Summary {
                let mut detail = json!({
                    "recordId":record.to_string(), "journalId":line.journal, "productId":product_id,
                    "batchId":with_task.then(||batch.to_string()), "itemId":with_task.then(||item.to_string()),
                    "revision":with_task.then_some(revision),
                    "day":day, "shop":shop, "product":product, "sku":sku, "unit":unit,
                    "quantity":quantity, "unitPrice":price, "amount":amount, "currency":currency,
                });
                if projection == Projection::InternalComparison {
                    detail["sourceProduct"] = json!(facts["sourceProduct"]
                        .as_str()
                        .or(facts["product"].as_str()));
                }
                details.push(detail);
            }
        }
    }
    details.sort_by(|a, b| b["day"].as_str().cmp(&a["day"].as_str()));
    let totals: Vec<_> = totals
        .into_iter()
        .map(|(currency, t)| {
            json!({
                "currency":currency, "amount":amount_text(t.amount), "lines":t.lines,
                "journals":t.journals, "from":t.from, "through":t.through,
            })
        })
        .collect();
    Some(json!({
        "status": if lines.is_empty() { "empty" } else { "verified" },
        "asOf":as_of, "totals":totals, "details":details,
    }))
}

pub(super) fn report(
    filter: &Filter,
    projection: Projection,
    rows: impl Iterator<Item = Option<Line>>,
) -> Value {
    let result = rows
        .collect::<Option<Vec<_>>>()
        .filter(|lines| lines.len() <= MAX_LINES as usize)
        .and_then(|mut lines| {
            lines.dedup();
            project(&lines, projection, filter.task_id.is_some())
        })
        .map(|report| envelope(filter, report));
    result.unwrap_or_else(|| incomplete(filter))
}

pub(super) fn incomplete(filter: &Filter) -> Value {
    envelope(
        filter,
        json!({"status":"incomplete","asOf":null,"totals":[],"details":[]}),
    )
}

fn envelope(filter: &Filter, mut result: Value) -> Value {
    result["version"] = json!(1);
    result["companyId"] = json!(filter.company_id.to_string());
    result["taskId"] = json!(filter.task_id);
    result
}
