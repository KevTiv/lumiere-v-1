use super::{digest, stale, ApiError};
use crate::{
    routes::import_reviews::{
        history_period::{calendar_date, BusinessDate, DatePrecision},
        model::decimal,
    },
    wire_format::lower_hex,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub(super) const PERIOD: &str = "period_sale";
pub(super) const CUSTOMER: &str = "customer_summary";
pub(super) const COUNT: &str = "physical_count";
const SCALE: i128 = 1_000_000;

pub(super) fn key(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn label(value: &Value) -> Option<String> {
    let v = value.as_str()?.trim();
    (!v.is_empty()
        && v.len() <= 500
        && !v.eq_ignore_ascii_case("unknown")
        && !v.starts_with('=')
        && !v.chars().any(char::is_control))
    .then(|| v.to_string())
}

pub(super) fn amount_text(amount: i128) -> String {
    format!("{}.{:06}", amount / SCALE, amount % SCALE)
        .trim_end_matches('0')
        .trim_end_matches('.')
        .to_string()
}

fn number(value: &Value) -> Option<String> {
    decimal(value.as_str()?.trim())
        .filter(|n| *n >= 0)
        .map(amount_text)
}

fn next_day(input: &str) -> Option<String> {
    let date = calendar_date(input).ok()?.succ_opt()?.to_string();
    calendar_date(&date).ok()?;
    Some(date)
}

pub(super) fn delta(field: &str, value: &Value) -> Value {
    json!({"field":field,"before":null,"base":null,"after":value})
}

#[derive(Default, Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Facts {
    pub start: String,
    pub end_exclusive: String,
    pub product: String,
    pub shop: Option<String>,
    pub customer: Option<String>,
    pub location: Option<String>,
    pub unit: Option<String>,
    pub quantity: Option<String>,
    pub unit_price: Option<String>,
    pub currency: Option<String>,
    pub amount: Option<String>,
    pub pieces: Option<String>,
    pub kilograms: Option<String>,
}

impl Facts {
    // Decimal operands have at most 18 digits each. Multiplication keeps
    // twelve fractional places until comparison with the displayed amount.
    pub fn calculation(&self) -> Option<(String, Option<&'static str>)> {
        let product = decimal(self.quantity.as_deref()?)?
            .checked_mul(decimal(self.unit_price.as_deref()?)?)?;
        let reported = decimal(self.amount.as_deref()?)?.checked_mul(SCALE)?;
        let scale = SCALE * SCALE;
        let text = format!("{}.{:012}", product / scale, product % scale);
        // A sub-franc discrepancy is a request for the scoped source rule.
        // Other discrepancies require a correction, not a rounding decision.
        let hold = if product == reported {
            None
        } else if self.currency.as_deref() == Some("RWF")
            && reported % scale == 0
            && (reported - product).abs() < scale
        {
            Some("rounding_policy_required")
        } else {
            Some("amount_mismatch")
        };
        Some((
            text.trim_end_matches('0').trim_end_matches('.').to_owned(),
            hold,
        ))
    }

    pub fn from_sale(group: &Value) -> Option<Self> {
        let fields = group["changes"].as_array()?;
        let get = |name: &str| {
            fields
                .iter()
                .find(|f| f["field"] == name)
                .map(|f| &f["after"])
                .unwrap_or(&Value::Null)
        };
        Some(Self {
            shop: label(get("shop")),
            product: label(get("product")).unwrap_or_default(),
            start: label(get("start"))?,
            end_exclusive: label(get("endExclusive"))?,
            unit: label(get("unit")),
            quantity: number(get("quantity")),
            unit_price: number(get("unitPrice")),
            amount: number(get("amount")),
            currency: label(get("currency")),
            ..Self::default()
        })
    }

    pub fn multi_day(&self) -> bool {
        next_day(&self.start).is_some_and(|day| day < self.end_exclusive)
    }

    pub fn prepared(item: &Value, adapter: &str) -> Self {
        let data = &item["proposed"];
        let value = |name: &str| label(&data[name]);
        let text = |name: &str| value(name).unwrap_or_default();
        if adapter == COUNT {
            let start = text("count_date");
            return Self {
                end_exclusive: next_day(&start).unwrap_or_default(),
                start,
                product: text("product_label"),
                location: value("business_location"),
                kilograms: number(&data["kilograms"]),
                pieces: number(&data["pieces"]),
                ..Self::default()
            };
        }
        let rwf = item["fields"].as_array().is_some_and(|fields| {
            fields
                .iter()
                .any(|f| f["key"] == "sales_total" && f["label"] == "Recorded sales total (RWF)")
        });
        let mut currencies = [
            value("currency_code"),
            value("currency"),
            rwf.then(|| "RWF".into()),
        ]
        .into_iter()
        .flatten()
        .map(|code| code.to_uppercase());
        let currency = currencies.next().filter(|first| {
            currencies.all(|c| &c == first)
                && ["currency_code", "currency"]
                    .iter()
                    .all(|name| data[*name].is_null() || value(name).is_some())
        });
        Self {
            start: text("period_start"),
            end_exclusive: next_day(&text("period_end")).unwrap_or_default(),
            customer: value("customer_label"),
            product: text("product_scope"),
            unit: value("source_unit").map(|u| key(&u)),
            quantity: number(&data["quantity"]),
            unit_price: number(&data["unit_price"]),
            amount: number(&data["sales_total"]),
            currency,
            ..Self::default()
        }
    }

    pub fn changes(&self, adapter: &str) -> Result<Value, ApiError> {
        let fields: &[&str] = if adapter == COUNT {
            &[
                "product",
                "location",
                "start",
                "endExclusive",
                "pieces",
                "kilograms",
            ]
        } else {
            &[
                "customer",
                "product",
                "start",
                "endExclusive",
                "quantity",
                "unit",
                "unitPrice",
                "currency",
                "amount",
            ]
        };
        let values = serde_json::to_value(self).map_err(ApiError::internal)?;
        Ok(Value::Array(
            fields
                .iter()
                .map(|field| delta(field, &values[*field]))
                .collect(),
        ))
    }

    // Before businessDate, reports stored both inclusive endpoints in the
    // review. Require one declared field per boundary on this exact revision.
    fn confirmed_period(&self, item: &Value) -> bool {
        if item["state"] != "confirmed" {
            return false;
        }
        let boundary = |keys: &[&str], labels: &[&str]| {
            let mut matching = item["fields"].as_array()?.iter().filter(|field| {
                field["key"].as_str().is_some_and(|k| keys.contains(&k))
                    || field["label"].as_str().is_some_and(|label| {
                        labels
                            .iter()
                            .any(|name| label.trim().eq_ignore_ascii_case(name))
                    })
            });
            let key = matching.next()?["key"].as_str()?;
            if matching.next().is_some() {
                return None;
            }
            Some(item["proposed"][key].as_str()?.trim())
        };
        let start = boundary(
            &["period_start", "report_start"],
            &[
                "Report period start",
                "Period start",
                "Period start (YYYY-MM-DD)",
            ],
        );
        let end = boundary(
            &["period_end", "report_end"],
            &["Report period end", "Period end", "Period end (YYYY-MM-DD)"],
        );
        start == Some(self.start.as_str())
            && end.and_then(next_day).as_deref() == Some(self.end_exclusive.as_str())
    }

    pub fn holds(&self, item: &Value, adapter: &str) -> Vec<&'static str> {
        let mut holds = Vec::new();
        let dates_match = if adapter == PERIOD && item.get("businessDate").is_none() {
            self.confirmed_period(item)
        } else {
            serde_json::from_value::<BusinessDate>(item["businessDate"].clone()).is_ok_and(|d| {
                d.validate().is_ok()
                    && d.from.as_ref() == Some(&self.start)
                    && d.to_exclusive.as_ref() == Some(&self.end_exclusive)
                    && (adapter != COUNT || d.precision == DatePrecision::Day)
            })
        };
        if !dates_match || (adapter == PERIOD && !self.multi_day()) {
            holds.push("invalid_date");
        }
        if self.product.is_empty() {
            holds.push("missing_product")
        }
        if adapter == COUNT {
            if !self
                .pieces
                .as_deref()
                .and_then(decimal)
                .is_some_and(|n| n % SCALE == 0)
                || self.kilograms.is_none()
            {
                holds.push("invalid_quantity")
            }
            if self.location.is_none()
                && !item["proposed"]["business_location"].is_null()
                && item["proposed"]["business_location"] != ""
            {
                holds.push("invalid_location")
            }
        } else {
            if (adapter == CUSTOMER && self.customer.is_none())
                || (adapter == PERIOD && self.shop.is_none())
            {
                holds.push("missing_evidence")
            }
            if self.unit.is_none() {
                holds.push("missing_unit")
            }
            if !self.currency.as_deref().is_some_and(|c| {
                c != "XXX" && c.len() == 3 && c.bytes().all(|b| b.is_ascii_uppercase())
            }) {
                holds.push("missing_currency")
            }
            if !self
                .quantity
                .as_deref()
                .and_then(decimal)
                .is_some_and(|q| q > 0)
            {
                holds.push("invalid_quantity")
            }
            match self.calculation() {
                Some((_, None)) => {}
                Some((_, Some(reason))) => holds.push(reason),
                None => holds.push("missing_evidence"),
            }
        }
        holds
    }

    // Exclude measures from identity. A changed quantity, currency, price
    // or unit on the same business scope must not create another sale.
    pub fn scope(&self, adapter: &str) -> Result<String, ApiError> {
        let owner = self
            .shop
            .as_ref()
            .or(self.customer.as_ref())
            .or(self.location.as_ref());
        digest(&(adapter, owner.map(|s| key(s)), key(&self.product)))
    }
}

pub(super) fn coordinate(hash: &str, sheet: &str, row: i64) -> Result<String, ApiError> {
    if !lower_hex(hash, 64) || row <= 0 {
        return Err(stale());
    }
    digest(&(hash, sheet, row))
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Claim {
    pub source: String,
    pub batch: i64,
    pub item: i64,
    pub revision: i32,
    pub adapter: String,
    pub facts: Facts,
    pub native: Option<i64>,
    pub native_digest: Option<String>,
}

impl Claim {
    pub fn from_item(item: &Value, adapter: &str, facts: Facts) -> Result<Self, ApiError> {
        let s = &item["source"];
        let source = coordinate(
            s["sha256"].as_str().ok_or_else(stale)?,
            s["sheet"].as_str().unwrap_or(""),
            s["row"].as_i64().ok_or_else(stale)?,
        )?;
        let id = |name: &str| {
            item[name]
                .as_str()
                .and_then(|v| v.parse::<i64>().ok())
                .filter(|v| *v > 0)
                .ok_or_else(stale)
        };
        Ok(Self {
            source,
            batch: id("batchId")?,
            item: id("itemId")?,
            revision: item["revision"]
                .as_i64()
                .and_then(|r| i32::try_from(r).ok())
                .filter(|r| *r > 0)
                .ok_or_else(stale)?,
            adapter: adapter.to_string(),
            facts,
            native: None,
            native_digest: None,
        })
    }

    pub fn operation(&self) -> Result<String, ApiError> {
        digest(&(
            "historical-v1",
            self.facts.scope(&self.adapter)?,
            &self.facts.start,
            &self.facts.end_exclusive,
        ))
    }
}

impl Facts {
    pub fn native(f: &Value, start: &str, inclusive_end: &str) -> Option<Self> {
        Some(Self {
            product: label(&f["product"])?,
            shop: label(&f["shop"]),
            customer: label(&f["sourceCustomer"]).or_else(|| label(&f["customer"])),
            location: label(&f["location"]),
            start: start.to_string(),
            end_exclusive: next_day(inclusive_end)?,
            unit: label(&f["unit"]).map(|u| key(&u)),
            quantity: number(&f["quantity"]),
            unit_price: number(&f["unitPrice"]),
            amount: number(&f["amount"]),
            currency: label(&f["currency"]),
            pieces: number(&f["pieces"]),
            kilograms: number(&f["kilograms"]),
        })
    }
}
