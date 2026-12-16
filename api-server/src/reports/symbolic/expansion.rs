//! Synthetic, actor-only examples. These layouts have no proposal grammar,
//! route, serialization, or grant to publish their results.

use std::collections::BTreeSet;

use lumiere_finance_review_core::{reviews, ReportKey};
use serde::Deserialize;
use serde_json::{json, Value};

use super::Object;
use crate::reports::{
    daily_business_summary::MoneyAmount, render::format_money, timezone::day_window,
};

enum Percentage {
    Defined { numerator: i128, denominator: i128 },
    UndefinedZeroBaseline,
}

struct PrivateVariance {
    label: &'static str,
    currency_id: u64,
    scale: u8,
    difference: i128,
    percentage: Percentage,
}

impl PrivateVariance {
    /// Render alongside the actor's currency and two dated source reports.
    fn summary(&self) -> String {
        let difference = match i64::try_from(self.difference) {
            Ok(minor_units) => format_money(&MoneyAmount {
                minor_units,
                scale: self.scale,
            }),
            Err(_) => format!("{} minor units", self.difference),
        };
        let percentage = match self.percentage {
            Percentage::UndefinedZeroBaseline => {
                "Percentage change is undefined because the baseline is zero.".into()
            }
            Percentage::Defined {
                numerator,
                denominator,
            } => {
                let ratio = if numerator % denominator == 0 {
                    (numerator / denominator).to_string()
                } else {
                    format!("({numerator}/{denominator})")
                };
                format!("This is {ratio}% of the absolute baseline.")
            }
        };
        format!("{} changed by {difference}. {percentage}", self.label)
    }
}

/// Finance owns the arithmetic, permitted comparisons and source checks.
/// The layout can only choose a label from the corresponding closed report key.
fn variance(actual: &Value, baseline: &Value) -> Option<PrivateVariance> {
    let key: ReportKey = serde_json::from_value(actual["reportKey"].clone()).ok()?;
    let (metric, label) = match key {
        ReportKey::Cash => ("closing", "Closing cash"),
        ReportKey::Receivables => ("totalOpen", "Open customer balances"),
        ReportKey::Payables => ("totalOpen", "Open supplier payables"),
    };
    let currency_id = actual["currency"]["currencyId"].as_u64()?;
    let scale = u8::try_from(actual["currency"]["minorUnitScale"].as_u64()?).ok()?;
    if actual["schemaVersion"] != 1
        || currency_id == 0
        || scale > 6
        || actual["scope"]["organizationId"].as_u64()? == 0
        || actual["scope"]["companyId"].as_u64()? == 0
        || actual["scope"]["localDate"] == baseline["scope"]["localDate"]
    {
        return None;
    }
    for source in [actual, baseline] {
        let scope = &source["scope"];
        let window = day_window(
            scope["localDate"].as_str()?.parse().ok()?,
            scope["timezone"].as_str()?,
        )
        .ok()?;
        if scope["localDate"] != window.local_date.to_string()
            || scope["windowStartUtc"] != window.start_sql
            || scope["windowEndUtc"] != window.end_sql
        {
            return None;
        }
    }
    let projection = reviews::variance(actual, baseline).ok()?;
    let fact = projection["facts"]
        .as_array()?
        .iter()
        .find(|f| f["metric"] == metric)?;
    let percent = &fact["percentage"];
    let percentage = match fact["percentageStatus"].as_str()? {
        "undefined_zero_baseline" if percent.is_null() => Percentage::UndefinedZeroBaseline,
        "defined" if percent["convention"] == "difference / absolute baseline * 100" => {
            let denominator = percent["denominator"].as_str()?.parse().ok()?;
            if denominator <= 0 {
                return None;
            }
            Percentage::Defined {
                numerator: percent["numerator"].as_str()?.parse().ok()?,
                denominator,
            }
        }
        _ => return None,
    };
    Some(PrivateVariance {
        label,
        currency_id,
        scale,
        percentage,
        difference: fact["differenceMinorUnits"].as_str()?.parse().ok()?,
    })
}

#[derive(Deserialize)]
#[serde(tag = "outcome", rename_all = "snake_case", deny_unknown_fields)]
enum NativeComparison {
    Winner { product: Object<Winner> },
    Tie {},
    Unavailable {},
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Winner {
    id: String,
    name: String,
}

enum PrivateComparison {
    Highest { item: usize },
    Tie,
    Unavailable,
}

impl PrivateComparison {
    fn summary(&self) -> String {
        match self {
            Self::Highest { item } => {
                format!("Item {item} has the highest break-even discount rate.")
            }
            Self::Tie => "Several items tie for the highest break-even discount rate.".into(),
            Self::Unavailable => "A discount comparison is unavailable.".into(),
        }
    }
}

/// Use only the protected route's result and the actor's original selection.
/// The layout has no access to prices and retains only a one-based position.
fn discount(result: Value, selected: &[(u64, &str)]) -> Option<PrivateComparison> {
    let mut ids = BTreeSet::new();
    if !(2..=8).contains(&selected.len())
        || selected
            .iter()
            .any(|&(id, name)| id == 0 || !ids.insert(id) || name.trim().is_empty())
    {
        return None;
    }
    let Object(response) = serde_json::from_value(result).ok()?;
    Some(match response {
        NativeComparison::Winner {
            product: Object(product),
        } => {
            let index = selected
                .iter()
                .position(|&(id, name)| id.to_string() == product.id && name == product.name)?;
            PrivateComparison::Highest { item: index + 1 }
        }
        NativeComparison::Tie {} => PrivateComparison::Tie,
        NativeComparison::Unavailable {} => PrivateComparison::Unavailable,
    })
}

fn report(date: &str, amount: i64) -> Value {
    let window = day_window(date.parse().unwrap(), "UTC").unwrap();
    let money = |value: i64| json!({"minorUnits":value, "scale":2});
    json!({
        "reportKey":"customer_balances_v1", "schemaVersion":1,
        "scope":{"organizationId":7,"companyId":42,"timezone":"UTC","localDate":date,
                 "windowStartUtc":window.start_sql,"windowEndUtc":window.end_sql},
        "currency":{"currencyId":3,"minorUnitScale":2},
        "report":{"current":money(amount),"overdue":money(0),"totalOpen":money(amount)}
    })
}

#[test]
fn variance_preserves_absolute_baseline_zero_and_wide_differences() {
    let actual = report("2026-03-02", -250);
    let change = variance(&actual, &report("2026-03-01", -500)).unwrap();
    assert_eq!(change.currency_id, 3);
    assert_eq!(
        change.summary(),
        "Open customer balances changed by 2.50. This is 50% of the absolute baseline."
    );
    let zero = variance(&actual, &report("2026-03-01", 0)).unwrap();
    assert!(matches!(zero.percentage, Percentage::UndefinedZeroBaseline));
    assert_eq!(zero.summary(), "Open customer balances changed by -2.50. Percentage change is undefined because the baseline is zero.");
    let wide = variance(
        &report("2026-03-02", i64::MAX),
        &report("2026-03-01", i64::MIN),
    )
    .unwrap();
    assert_eq!(wide.difference, i128::from(u64::MAX));
    assert!(wide.summary().contains("18446744073709551615 minor units"));
}

#[test]
fn each_reviewed_source_uses_its_own_metric_and_exact_ratio() {
    let mut actual = report("2026-03-02", 4);
    let mut baseline = report("2026-03-01", 3);
    for source in [&mut actual, &mut baseline] {
        source["reportKey"] = json!("supplier_payables_v1");
    }
    let payables = variance(&actual, &baseline).unwrap();
    assert_eq!(
        payables.summary(),
        "Open supplier payables changed by 0.01. This is (100/3)% of the absolute baseline."
    );

    for source in [&mut actual, &mut baseline] {
        source["reportKey"] = json!("cash_mobile_money_v1");
        let closing = source["report"]["totalOpen"].clone();
        let zero = json!({"minorUnits":0,"scale":2});
        source["report"] = json!({
            "opening":zero,"receipts":closing,"disbursements":zero,"fees":zero,"closing":closing
        });
    }
    let cash = variance(&actual, &baseline).unwrap();
    assert_eq!(
        cash.summary(),
        "Closing cash changed by 0.01. This is (100/3)% of the absolute baseline."
    );
}

#[test]
fn variance_rejects_mismatched_scope_currency_or_observation() {
    let actual = report("2026-03-02", 123);
    assert!(variance(&actual, &actual).is_none());
    for (path, value) in [
        ("/scope/companyId", json!(1)),
        ("/scope/windowEndUtc", json!("2026-03-02T03:00:00Z")),
        ("/currency/currencyId", json!(2)),
        ("/report/current/scale", json!(3)),
        ("/report/totalOpen/minorUnits", Value::Null),
    ] {
        let mut baseline = report("2026-03-01", 456);
        *baseline.pointer_mut(path).unwrap() = value;
        assert!(variance(&actual, &baseline).is_none(), "{path}");
    }
}

#[test]
fn private_positions_match_the_native_comparison_contract_without_prices_or_names() {
    // The protected route and pinned QuickJS tests independently check this fixture.
    let cases: Vec<Value> = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sandbox-controller/test/fixtures/product-discount-comparison.json"
    )))
    .unwrap();
    for case in cases {
        let selected = case["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| {
                (
                    row["id"].as_str().unwrap().parse().unwrap(),
                    row["name"].as_str().unwrap(),
                )
            })
            .collect::<Vec<_>>();
        let comparison = discount(case["expected"].clone(), &selected).unwrap();
        let expected = match case["expected"]["outcome"].as_str().unwrap() {
            "winner" => "Item 3 has the highest break-even discount rate.",
            "tie" => "Several items tie for the highest break-even discount rate.",
            "unavailable" => "A discount comparison is unavailable.",
            _ => panic!("unexpected comparison outcome"),
        };
        assert_eq!(comparison.summary(), expected);
    }
}

#[test]
fn changed_selection_or_expanded_response_cannot_supply_a_winner() {
    let selected = [(1, "A"), (2, "B")];
    for response in [
        json!({"outcome":"winner","product":{"id":"3","name":"C"}}),
        json!({"outcome":"winner","product":{"id":"1","name":"Stale"}}),
        json!({"outcome":"winner","product":["2","B"]}),
        json!({"outcome":"winner","product":{"id":"2","name":"B","listPrice":20}}),
        json!({"outcome":"tie","cost":9}),
    ] {
        assert!(discount(response, &selected).is_none());
    }
    assert!(discount(json!({"outcome":"tie"}), &[(1, "A"), (1, "A")]).is_none());
}
