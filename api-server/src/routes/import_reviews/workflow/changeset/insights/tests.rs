use serde_json::{json, Value};

use super::{
    super::{coverage_digest, CoverageRow},
    coverage::{report, Line, MAX_LINES},
    projection, ApiError, FieldAccessContext, Filter, Projection,
};

fn filter() -> Filter {
    Filter {
        company_id: 7,
        task_id: None,
        from: None,
        through: None,
    }
}

fn proof(journal: &str, currency: &str, amounts: &[&str]) -> Result<Vec<Line>, ApiError> {
    let evidence: Vec<_> = amounts
        .iter()
        .enumerate()
        .map(|(index, amount)| {
            CoverageRow {
                record:50 + index as i64,
                batch:21,
                item:100 + index as i64,
                revision:3,
                product:(400 + index).to_string(),
                day:"2026-04-24".to_string(),
                facts:json!({
                    "kind":"shop_sale","shop":"Outlet","product":"Product",
                    "productId":(400+index).to_string(),"canonicalProductName":"Catalog product","sku":"CAT-1",
                    "quantity":"1","unit":"kg","unitPrice":amount,"amount":amount,
                    "currency":currency,"sourceProduct":"private raw description"
                }),
            }
        })
        .collect();
    let readback = coverage_digest(journal, &evidence)?;
    Ok(evidence
        .into_iter()
        .map(|evidence| Line {
            operation: "a".repeat(64),
            journal: journal.into(),
            readback: readback.clone(),
            verified: "2026-04-25T10:00:00.000000Z".into(),
            evidence,
        })
        .collect())
}

#[test]
fn one_link_two_lines_single_total_and_bounded_evidence() -> Result<(), ApiError> {
    let mut rows = proof("123", "RWF", &["32000.001", "12890.999"])?;
    rows.insert(0, rows[0].clone());
    let summary = report(
        &filter(),
        Projection::Summary,
        rows.clone().into_iter().map(Some),
    );
    assert_eq!(summary["status"], "verified");
    assert_eq!(
        summary["totals"],
        json!([{
            "currency":"RWF","amount":"44891","lines":2,"journals":1,
            "from":"2026-04-24","through":"2026-04-24",
        }])
    );
    assert_eq!(summary["details"], json!([]));
    let evidence = report(
        &filter(),
        Projection::Evidence,
        rows.clone().into_iter().map(Some),
    );
    assert_eq!(summary["totals"], evidence["totals"]);
    assert_eq!(evidence["details"][0]["batchId"], Value::Null);
    let task = Filter {
        task_id: Some("c".repeat(32)),
        ..filter()
    };
    let exact = report(&task, Projection::Evidence, rows.into_iter().map(Some));
    assert_eq!(exact["details"][1]["batchId"], "21");
    assert_eq!(exact["details"][1]["revision"], 3);
    assert_eq!(exact["details"][1]["itemId"], "101");
    assert_eq!(exact["details"][1]["recordId"], "51");
    assert_eq!(exact["details"][1]["product"], "Catalog product");
    assert_eq!(exact["details"][1]["sku"], "CAT-1");
    assert_eq!(exact["details"][1]["journalId"], "123");
    assert!(!exact.to_string().contains("private"));
    Ok(())
}

#[test]
fn missing_changed_or_oversized_evidence_has_no_partial_total() -> Result<(), ApiError> {
    let mut rows = proof("123", "RWF", &["1", "2"])?;
    let mut modified = rows.clone();
    modified[0].evidence.facts["amount"] = json!("30");
    let mut wrong_source = rows.clone();
    wrong_source[0].evidence.revision += 1;
    let mut wrong_journal = rows.clone();
    wrong_journal[1].journal = "321".into();
    rows.pop();
    for invalid in [
        modified,
        wrong_source,
        wrong_journal,
        vec![rows[0].clone(); MAX_LINES as usize + 1],
        rows,
    ] {
        let response = report(
            &filter(),
            Projection::Evidence,
            invalid.into_iter().map(Some),
        );
        assert_eq!(response["status"], "incomplete");
        assert_eq!(response["totals"], json!([]));
        assert_eq!(response["details"], json!([]));
    }
    assert_eq!(
        report(&filter(), Projection::Evidence, std::iter::once(None))["status"],
        "incomplete"
    );
    Ok(())
}

#[test]
fn valid_zero_and_fractional_amounts_are_not_empty() -> Result<(), ApiError> {
    for amount in ["0", "0.008", "999999999999.000001"] {
        let rows = proof("123", "RWF", &[amount])?;
        let data = report(&filter(), Projection::Summary, rows.into_iter().map(Some));
        assert_eq!(data["totals"][0]["amount"], amount);
    }
    assert_eq!(
        report(&filter(), Projection::Evidence, std::iter::empty())["status"],
        "empty"
    );
    Ok(())
}

#[test]
fn scope_is_strict_and_date_bounds_are_inclusive() -> Result<(), serde_json::Error> {
    let mut scope: Filter = serde_json::from_value(json!({
        "company_id":7,"task_id":"a".repeat(32),"from":"2026-04-24","through":"2026-04-24",
    }))?;
    assert!(scope.validate().is_ok());
    scope.through = Some("2026-04-22".into());
    assert!(scope.validate().is_err());
    scope.from = Some("2026-02-29".into());
    assert!(scope.validate().is_err());
    assert!(serde_json::from_value::<Filter>(json!({"companyId":7,"actor":"other"})).is_err());
    Ok(())
}

#[test]
fn summary_rechecks_grants_and_cannot_filter_by_private_task() -> Result<(), serde_json::Error> {
    let mut access = FieldAccessContext {
        organization_id: 4097,
        identity_hex: "b".repeat(64),
        role_id: 3,
        role_permissions: vec![
            "module:sales:read",
            "module:accounting:read",
            "sale_order:read",
            "sale_order_line:read",
            "account_move:read",
        ]
        .into_iter()
        .map(str::to_owned)
        .collect(),
        ..FieldAccessContext::default()
    };
    assert_eq!(
        projection(&access, &access, false).ok(),
        Some(Projection::Summary)
    );
    assert!(projection(&access, &access, true).is_err());
    let admin = FieldAccessContext {
        role_permissions: vec!["*:*".into()],
        ..FieldAccessContext::default()
    };
    assert_eq!(
        projection(&admin, &admin, true).ok(),
        Some(Projection::Evidence)
    );
    access.field_permissions.push(serde_json::from_value(json!({
        "roleId":3,"resource":"sale_order_line","action":"read","allowedFields":["product_uom_qty"]
    }))?);
    assert!(projection(&admin, &access, false).is_err());
    assert!(projection(&access, &admin, false).is_err());
    access.role_permissions = vec!["*:*".into()];
    assert!(projection(&access, &access, false).is_err());
    Ok(())
}
