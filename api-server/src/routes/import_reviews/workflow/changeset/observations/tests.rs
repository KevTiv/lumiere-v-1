use super::*;
use storage::Saved;

fn sale() -> Claim {
    Claim {
        source: "a".repeat(64),
        batch: 1,
        item: 1,
        revision: 1,
        adapter: PERIOD.into(),
        native: None,
        native_digest: None,
        facts: Facts {
            shop: Some("North".into()),
            product: "Poultry".into(),
            start: "2024-04-28".into(),
            end_exclusive: "2024-04-30".into(),
            unit: Some("kg".into()),
            currency: Some("RWF".into()),
            quantity: Some("7.515".into()),
            unit_price: Some("3500".into()),
            amount: Some("26302.5".into()),
            ..Facts::default()
        },
    }
}

fn saved(claim: Claim) -> Saved {
    Saved {
        id: 1,
        group: "b".repeat(64),
        claim,
    }
}

fn customer() -> Value {
    json!({"batchId":"1","itemId":"1","revision":1,"source":{"sha256":"a".repeat(64),"row":10},
        "businessDate":{"precision":"interval","from":"2022-06-13","toExclusive":"2022-06-19"},
        "fields":[{"key":"observation_kind","sourceValue":"historical_customer_sales_summary"},
                  {"key":"sales_total","label":"Recorded sales total (RWF)"}],
        "proposed":{"observation_kind":"historical_customer_sales_summary",
            "customer_label":"Sample","period_start":"2022-06-13","period_end":"2022-06-18",
            "quantity":"7.515","unit_price":"3500","sales_total":"26302.50","source_unit":"kg",
            "product_scope":"Poultry","payment_comment":"reported payment"}})
}

#[test]
fn preserve_exact_math_and_never_derive_a_rounding_policy_from_the_workbook() {
    let mut row = customer();
    let mut groups = Vec::new();
    let claims = candidates(&[row.clone()], &mut groups).unwrap();
    assert_eq!(
        claims[0].1.facts.calculation(),
        Some(("26302.5".into(), None))
    );
    assert_eq!(claims[0].1.facts.end_exclusive, "2022-06-19");
    assert!(!groups[0].to_string().contains("payment"));
    row["proposed"]["sales_total"] = json!("26303");
    row["proposed"]["rounding_policy"] = json!("half_up");
    groups.clear();
    assert!(candidates(&[row], &mut groups).unwrap().is_empty());
    assert_eq!(groups[0]["blocker"], "rounding_policy_required");
    let changes = groups[0]["changes"].as_array().unwrap();
    for (field, after) in [
        ("computedAmount", json!("26302.5")),
        ("amount", json!("26303")),
        ("roundingPolicy", Value::Null),
    ] {
        assert!(changes
            .iter()
            .any(|d| d["field"] == field && d["after"] == after));
    }
}

#[test]
fn never_guess_scope_dates_units_or_currency() {
    for (field, value) in [
        ("product_scope", Value::Null),
        ("period_end", json!("2022-06-17")),
        ("source_unit", Value::Null),
        ("currency", json!("USD")),
        ("customer_label", json!("=SUM(A4)")),
    ] {
        let mut row = customer();
        row["proposed"][field] = value;
        assert!(
            candidates(&[row], &mut Vec::new()).unwrap().is_empty(),
            "{field}"
        );
    }
}

#[test]
fn a_locationless_count_stays_an_observation_with_independent_units() {
    let mut row = json!({"batchId":"1","itemId":"2","revision":1,"source":{"sha256":"a".repeat(64),"row":11},
        "fields":[{"key":"observation_kind","sourceValue":"historical_inventory_count"}],
        "businessDate":{"precision":"day","from":"2022-10-05","toExclusive":"2022-10-06"},
        "proposed":{"observation_kind":"historical_inventory_count","count_date":"2022-10-05",
         "product_label":"Poultry","pieces":"8","kilograms":"4.125"}});
    let claims = candidates(&[row.clone()], &mut Vec::new()).unwrap();
    let data = coverage::project(&[saved(claims[0].1.clone())], &[], None, None).unwrap();
    assert_eq!(data["counts"], 1);
    assert_eq!(data["totals"], json!([]));
    let detail = &data["details"][0];
    assert!(detail["location"].is_null());
    assert_eq!(detail["pieces"], "8");
    assert_eq!(detail["kilograms"], "4.125");
    row["proposed"]["pieces"] = json!("1.5");
    assert!(candidates(&[row], &mut Vec::new()).unwrap().is_empty());
}

#[test]
fn full_daily_coverage_needs_each_day_and_matching_product_quantity_and_amount() {
    let daily = |day: &str, q: &str, amount: &str| json!({"shop":"North","product":"Poultry","productId":"42","day":day,"quantity":q,"amount":amount,"unit":"kg","currency":"RWF"});
    let rows = [saved(sale())];
    let project = |daily: &[Value]| coverage::project(&rows, daily, None, None).unwrap();
    let first = daily("2024-04-28", "7", "24500");
    let last = daily("2024-04-29", "0.515", "1802.5");
    let complete = project(&[first.clone(), last.clone()]);
    assert_eq!(complete["details"][0]["coverage"], "superseded");
    assert_eq!(complete["totals"], json!([]));
    for (field, wrong) in [
        ("productId", "41"),
        ("day", "2024-04-28"),
        ("quantity", "0.51"),
        ("amount", "1803"),
    ] {
        let mut changed = last.clone();
        changed[field] = json!(wrong);
        let held = project(&[first.clone(), changed]);
        assert_eq!(held["overlaps"], 1);
        assert_eq!(held["totals"], json!([]));
    }
    let next = project(&[daily("2024-04-30", "7.515", "26302.5")]);
    assert_eq!(next["totals"][0]["amount"], "26302.5");
    let partial = coverage::project(&rows, &[], Some("2024-04-29"), Some("2024-04-30")).unwrap();
    assert_eq!(partial["partial"], 1);
    assert_eq!(partial["totals"], json!([]));
    assert_eq!(partial["details"], json!([]));
}

#[test]
fn duplicate_conflicts_include_changed_observations_and_overlapping_periods() {
    let history = [saved(sale())];
    let mut incoming = sale();
    incoming.item = 2;
    incoming.source = "b".repeat(64);
    let decide = |claim: Claim| compare::compare(&[claim], &history, &[]).unwrap().remove(0);
    assert!(matches!(decide(incoming.clone()), Decision::Prior(1)));
    incoming.facts.amount = Some("26303".into());
    assert!(matches!(decide(incoming.clone()), Decision::Conflict));
    incoming.facts.end_exclusive = "2024-05-04".into();
    assert!(matches!(decide(incoming.clone()), Decision::Conflict));
    incoming.facts.start = "2024-04-30".into();
    assert!(matches!(decide(incoming.clone()), Decision::Add));
    incoming.source = sale().source;
    assert!(matches!(decide(incoming), Decision::Conflict));
    let conflicts = compare::compare(&[sale(), sale()], &[], &[]).unwrap();
    assert!(conflicts.iter().all(|d| matches!(d, Decision::Conflict)));
}

#[test]
fn legacy_period_requires_confirmed_inclusive_dates_and_independent_sale_facts() {
    let facts = sale().facts;
    let mut row = json!({
        "state":"confirmed",
        "fields":[{"key":"period_start"},{"key":"period_end"}],
        "proposed":{"period_start":"2024-04-28","period_end":"2024-04-29"}
    });
    assert!(facts.holds(&row, PERIOD).is_empty());
    assert!(facts.holds(&row, CUSTOMER).contains(&"invalid_date"));
    assert!(facts.holds(&row, COUNT).contains(&"invalid_date"));
    row["fields"] =
        json!([{"key":"x","label":"Report period start"},{"key":"y","label":"Report period end"}]);
    row["proposed"] = json!({"x":"2024-04-28","y":"2024-04-29"});
    assert!(facts.holds(&row, PERIOD).is_empty());
    let mut incomplete = facts.clone();
    incomplete.product.clear();
    incomplete.unit = None;
    incomplete.currency = None;
    assert_eq!(
        incomplete.holds(&row, PERIOD),
        ["missing_product", "missing_unit", "missing_currency"]
    );
    for patch in [
        json!({"state":"needs_review"}),
        json!({"businessDate":{"precision":"invalid"}}),
        json!({"businessDate":{"precision":"day","from":"2024-04-28","toExclusive":"2024-04-29"}}),
        json!({"proposed":{"x":"2024-04-28","y":"2024-04-30"}}),
        json!({"proposed":{"x":"2024-04-28","y":null}}),
        json!({"fields":[{"key":"x","label":"Period start"},{"key":"y","label":"Period end"},
            {"key":"z","label":"Report period end"}]}),
    ] {
        let mut invalid = row.clone();
        invalid
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        assert_eq!(facts.holds(&invalid, PERIOD), ["invalid_date"]);
    }
}

#[test]
fn report_control_must_still_reconcile_after_a_proposal_change() {
    let mut line = customer();
    line["businessDate"] =
        json!({"precision":"interval","from":"2024-04-28","toExclusive":"2024-04-30"});
    line["fields"] = json!([{"key":"report_row","sourceValue":"8"}]);
    line["proposed"] = json!({});
    let mut control = line.clone();
    control["itemId"] = json!("2");
    control["proposed"] = json!({"reported_sales_subtotal":"26302.5","source_sales_line_sum":"26302.50","sales_subtotal_difference":"0"});
    let fields = serde_json::to_value(sale().facts).unwrap();
    let changes = fields
        .as_object()
        .unwrap()
        .iter()
        .map(|(field, value)| delta(field, value))
        .collect::<Vec<_>>();
    let group = json!({"adapter":"shop_sale","kind":"held","reason":"period_overlap","sources":[{"batchId":"1","itemId":"1","row":10}],"holds":[],"changes":changes});
    let items = [line, control];
    assert_eq!(
        candidates(&items, &mut vec![group.clone()]).unwrap().len(),
        1
    );
    let mut changed = group;
    for field in changed["changes"].as_array_mut().unwrap() {
        match field["field"].as_str() {
            Some("quantity") => field["after"] = json!("8"),
            Some("amount") => field["after"] = json!("28000"),
            _ => {}
        }
    }
    let mut groups = vec![changed];
    assert!(candidates(&items, &mut groups).unwrap().is_empty());
    assert_eq!(groups[0]["holds"], json!(["subtotal_mismatch"]));
}

#[test]
fn synthetic_six_summaries_and_four_counts_keep_separate_measures() {
    // Synthetic detail reproduces the acceptance totals without using
    // customer names, payment notes or live inventory records.
    let mut rows = Vec::new();
    for (i, (q, p, amount)) in [
        ("476", "4000", "1904000"),
        ("476", "4000", "1904000"),
        ("476", "4000", "1904000"),
        ("350", "3500", "1225000"),
        ("350", "3500", "1225000"),
        ("341.25", "3500", "1194375"),
    ]
    .into_iter()
    .enumerate()
    {
        let mut row = customer();
        row["itemId"] = json!((i + 1).to_string());
        row["source"]["row"] = json!(i + 10);
        row["proposed"]["customer_label"] = json!(format!("Sample {i}"));
        row["proposed"]["quantity"] = json!(q);
        row["proposed"]["unit_price"] = json!(p);
        row["proposed"]["sales_total"] = json!(amount);
        rows.push(row);
    }
    for i in 7..=10 {
        rows.push(json!({"batchId":"2","itemId":i.to_string(),"revision":1,"source":{"sha256":"b".repeat(64),"row":i},
            "fields":[{"key":"observation_kind","sourceValue":"historical_inventory_count"}],
            "businessDate":{"precision":"day","from":"2022-10-05","toExclusive":"2022-10-06"},
            "proposed":{"observation_kind":"historical_inventory_count","count_date":"2022-10-05",
             "product_label":format!("Product {i}"),"pieces":"8","kilograms":"4.125"}}))
    }
    let claims = candidates(&rows, &mut Vec::new())
        .unwrap()
        .into_iter()
        .map(|(_, claim)| claim)
        .collect::<Vec<_>>();
    assert_eq!(claims.len(), 10);
    assert!(compare::compare(&claims, &[], &[])
        .unwrap()
        .iter()
        .all(|d| matches!(d, Decision::Add)));
    let saved = claims.into_iter().map(saved).collect::<Vec<_>>();
    let data = coverage::project(&saved, &[], None, None).unwrap();
    assert_eq!(data["counts"], 4);
    assert_eq!(
        data["totals"],
        json!([{"adapter":"customer_summary","currency":"RWF","amount":"9356375","lines":6}])
    );
    let quantity: i128 = data["details"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|row| decimal(row["quantity"].as_str()?))
        .sum();
    assert_eq!(quantity, decimal("2469.25").unwrap());
    let mut located = saved[6].claim.clone();
    located.facts.location = Some("Branch".into());
    located.source = "f".repeat(64);
    assert!(matches!(
        compare::compare(&[located], &saved, &[]).unwrap()[0],
        Decision::Conflict
    ));
}
