use super::*;
use serde_json::json;

fn contact(id: u64, company: Option<u64>, deleted: bool) -> Value {
    json!({"id":id,"organization_id":7,"company_id":company,"display_name":format!("Supplier {id}"),"deleted_at":if deleted {json!("deleted")} else {Value::Null}})
}

#[tokio::test]
async fn nullable_company_contacts_keep_only_live_selected_and_shared_rows() {
    let server = crate::company_read_test_support::serve(|sql| {
        assert!(!sql.contains("company_id ="));
        assert!(!sql.contains("IS NULL"));
        assert!(sql.contains("organization_id = 7"));
        assert!(sql.ends_with(&format!("LIMIT {QUERY_LIMIT}")));
        vec![
            contact(21, Some(9), false),
            contact(22, None, false),
            contact(23, Some(10), false),
            contact(24, Some(9), true),
        ]
    })
    .await;
    let rows = purchase_contacts(&server.client, 7, 9).await.unwrap();
    assert_eq!(
        rows.iter().map(|row| row.id).collect::<Vec<_>>(),
        vec![21, 22]
    );
    assert_eq!(rows[0].display_name, "Supplier 21");
}

#[tokio::test]
async fn nullable_company_contacts_reject_missing_malformed_and_foreign_scope() {
    let valid = contact(21, Some(9), false);
    let mut cases = Vec::new();
    for key in ["company_id", "deleted_at", "organization_id"] {
        let mut row = valid.clone();
        row.as_object_mut().unwrap().remove(key);
        cases.push(row);
    }
    for (key, value) in [
        ("company_id", json!("malformed")),
        ("organization_id", json!(8)),
    ] {
        let mut row = valid.clone();
        row[key] = value;
        cases.push(row);
    }
    for row in cases {
        let server = crate::company_read_test_support::serve(move |_| vec![row.clone()]).await;
        assert!(purchase_contacts(&server.client, 7, 9).await.is_err());
    }
}

#[tokio::test]
async fn nullable_company_contacts_enforce_source_bound_before_filtering() {
    let server =
        crate::company_read_test_support::serve(|_| vec![contact(21, Some(10), false); 1001]).await;
    assert!(matches!(
        purchase_contacts(&server.client, 7, 9).await,
        Err(ApiError::Unprocessable(_))
    ));
}

fn company_row() -> Value {
    json!({"id": 9, "organization_id": 7, "name": "Kigali Trading", "currency_id": 1, "deleted_at": Value::Null})
}

fn preview_request() -> ValidatedPreviewRequest {
    ValidatedPreviewRequest {
        company_id: 9,
        date: chrono::NaiveDate::from_ymd_opt(2026, 4, 15).unwrap(),
        timezone: "UTC".into(),
        scenario: crate::reports::common::MarginSupplyScenario::default(),
    }
}

fn assert_valid_stdb_sql(sql: &str) {
    assert!(
        !sql.contains("state IN"),
        "invalid sum-type IN predicate: {sql}"
    );
    assert!(
        !sql.contains("state = 'Posted'"),
        "invalid sum-type predicate: {sql}"
    );
    assert!(
        !sql.contains("status = 'Posted'"),
        "invalid sum-type predicate: {sql}"
    );
    assert!(!sql.contains(" IN ("), "unsupported SQL IN clause: {sql}");
    if sql.contains("FROM stock_move") {
        assert!(
            !sql.contains("date >="),
            "invalid Option<Timestamp> predicate on stock_move: {sql}"
        );
        assert!(
            !sql.contains("date <"),
            "invalid Option<Timestamp> predicate on stock_move: {sql}"
        );
    }
}

#[tokio::test]
async fn sales_by_product_filters_native_sale_state_without_sql_enum_literals() {
    let server = crate::company_read_test_support::serve(|sql| {
        assert_valid_stdb_sql(sql);
        if sql.contains("FROM company") {
            vec![company_row()]
        } else if sql.contains("FROM currency") {
            vec![json!({"code": "EUR"})]
        } else if sql.contains("FROM sale_order ") {
            vec![
                json!({"id": 101, "state": "Sale"}),
                json!({"id": 102, "state": "Done"}),
                json!({"id": 103, "state": "Draft"}),
                json!({"id": 104, "state": "Cancelled"}),
            ]
        } else if sql.contains("FROM sale_order_line") {
            assert!(sql.contains("order_id = 101"));
            assert!(sql.contains("order_id = 102"));
            assert!(!sql.contains("order_id = 103"));
            vec![
                json!({"product_id": 50, "product_template_id": 50, "product_uom_qty": 3.0, "price_subtotal": 120.0, "price_total": 141.6, "margin": 40.0, "currency_id": 1, "display_type": Value::Null}),
            ]
        } else if sql.contains("FROM product_variant") {
            vec![json!({"product_tmpl_id": 50, "name": "Coffee", "display_name": "Arabica Coffee", "default_code": "COF-1"})]
        } else {
            panic!("unexpected sql: {sql}");
        }
    })
    .await;

    let preview = preview_sales_by_product(&server.client, 7, "actor-1", preview_request())
        .await
        .unwrap();
    let ReportPreview::SalesByProductV1(envelope) = preview else {
        panic!("expected SalesByProductV1");
    };
    assert_eq!(envelope.currency.currency_code.as_deref(), Some("EUR"));
    assert_eq!(envelope.report.gross_sales.minor_units, 14_160);
    assert_eq!(envelope.report.net_sales.minor_units, 12_000);
    assert_eq!(envelope.report.lines.len(), 1);
}

#[tokio::test]
async fn purchase_spend_filters_purchase_and_landed_cost_enums_in_rust() {
    let server = crate::company_read_test_support::serve(|sql| {
        assert_valid_stdb_sql(sql);
        if sql.contains("FROM company") {
            vec![company_row()]
        } else if sql.contains("FROM currency") {
            vec![json!({"code": "EUR"})]
        } else if sql.contains("FROM purchase_order ") {
            vec![
                json!({"id": 201, "state": "Purchase"}),
                json!({"id": 202, "state": "Draft"}),
                json!({"id": 203, "state": "Done"}),
            ]
        } else if sql.contains("FROM purchase_order_line") {
            assert!(sql.contains("order_id = 201"));
            assert!(sql.contains("order_id = 203"));
            assert!(!sql.contains("order_id = 202"));
            vec![
                json!({"product_id": 60, "product_template_id": 60, "partner_id": 21, "product_qty": 2.0, "price_total": 80.0, "currency_id": 1, "display_type": Value::Null}),
            ]
        } else if sql.contains("FROM product_variant") {
            vec![json!({"product_tmpl_id": 60, "name": "Packaging", "display_name": Value::Null, "default_code": Value::Null})]
        } else if sql.contains("FROM contact") {
            vec![contact(21, Some(9), false)]
        } else if sql.contains("FROM stock_landed_cost") {
            vec![
                json!({"amount_total": 15.0, "currency_id": 1, "state": "Posted"}),
                json!({"amount_total": 99.0, "currency_id": 1, "state": "Draft"}),
                json!({"amount_total": 40.0, "currency_id": 1, "state": "Cancelled"}),
            ]
        } else {
            panic!("unexpected sql: {sql}");
        }
    })
    .await;

    let preview = preview_purchase_spend(&server.client, 7, "actor-1", preview_request())
        .await
        .unwrap();
    let ReportPreview::PurchaseSpendV1(envelope) = preview else {
        panic!("expected PurchaseSpendV1");
    };
    assert_eq!(envelope.report.total_spend.minor_units, 8_000);
    assert_eq!(envelope.report.landed_costs.minor_units, 1_500);
    assert_eq!(
        envelope.report.total_including_landed_costs.minor_units,
        9_500
    );
}

#[tokio::test]
async fn payment_fee_summary_filters_posted_transactions_in_rust() {
    let server = crate::company_read_test_support::serve(|sql| {
        assert_valid_stdb_sql(sql);
        if sql.contains("FROM company") {
            vec![company_row()]
        } else if sql.contains("FROM currency") {
            vec![json!({"code": "EUR"})]
        } else if sql.contains("FROM payment_fee") {
            vec![
                json!({"payment_transaction_id": 301, "bearer": "Company", "amount": 2.5, "tax_amount": 0.5, "currency_id": 1}),
                json!({"payment_transaction_id": 302, "bearer": "Company", "amount": 9.0, "tax_amount": 1.0, "currency_id": 1}),
            ]
        } else if sql.contains("FROM payment_transaction") {
            vec![
                json!({"id": 301, "payment_account_id": 401, "currency_id": 1, "status": "Posted"}),
                json!({"id": 302, "payment_account_id": 401, "currency_id": 1, "status": "Draft"}),
                json!({"id": 303, "payment_account_id": 401, "currency_id": 1, "status": "Reversed"}),
            ]
        } else if sql.contains("FROM payment_account") {
            vec![json!({"id": 401, "name": "MTN MoMo", "provider_code": "mtn_momo"})]
        } else {
            panic!("unexpected sql: {sql}");
        }
    })
    .await;

    let preview = preview_payment_fee_summary(&server.client, 7, "actor-1", preview_request())
        .await
        .unwrap();
    let ReportPreview::PaymentFeeSummaryV1(envelope) = preview else {
        panic!("expected PaymentFeeSummaryV1");
    };
    assert_eq!(envelope.report.fees.minor_units, 250);
    assert_eq!(envelope.report.tax.minor_units, 50);
    assert_eq!(envelope.report.total.minor_units, 300);
}

#[tokio::test]
async fn monthly_owner_and_margin_supply_avoid_sql_sum_type_literals_and_match_totals() {
    let in_month_micros = chrono::DateTime::parse_from_rfc3339("2026-04-10T12:00:00Z")
        .unwrap()
        .timestamp_micros();
    let outside_month_micros = chrono::DateTime::parse_from_rfc3339("2026-03-31T23:59:59Z")
        .unwrap()
        .timestamp_micros();
    let server = crate::company_read_test_support::serve(move |sql| {
        assert_valid_stdb_sql(sql);
        if sql.contains("FROM company") {
            vec![company_row()]
        } else if sql.contains("FROM currency") {
            vec![json!({"code": "EUR"})]
        } else if sql.contains("FROM sale_order ") && sql.contains("amount_total") {
            vec![
                json!({"amount_total": 3600.0, "currency_id": 1, "state": "Sale"}),
                json!({"amount_total": 400.0, "currency_id": 1, "state": "Done"}),
                json!({"amount_total": 8750.0, "currency_id": 1, "state": "Draft"}),
            ]
        } else if sql.contains("FROM sale_order ") {
            vec![
                json!({"id": 501, "state": "Sale"}),
                json!({"id": 502, "state": "Draft"}),
            ]
        } else if sql.contains("FROM sale_order_line") {
            assert!(sql.contains("order_id = 501"));
            assert!(!sql.contains("order_id = 502"));
            vec![json!({"product_id": 70, "product_template_id": 70, "product_uom_qty": 4.0, "price_subtotal": 200.0, "purchase_price": 30.0, "currency_id": 1, "is_service": false, "display_type": Value::Null})]
        } else if sql.contains("FROM purchase_order ") {
            vec![
                json!({"amount_total": 1200.0, "currency_id": 1, "state": "Purchase"}),
                json!({"amount_total": 900.0, "currency_id": 1, "state": "Cancelled"}),
            ]
        } else if sql.contains("FROM payment_fee") {
            vec![json!({"payment_transaction_id": 301, "bearer": "Company", "amount": 5.0, "tax_amount": 0.5, "currency_id": 1})]
        } else if sql.contains("FROM stock_move") {
            vec![
                json!({"quantity_done": 10.0, "price_unit": 2.5, "state": "done", "date": {"microsSinceUnixEpoch": in_month_micros}}),
                json!({"quantity_done": 100.0, "price_unit": 2.5, "state": "draft", "date": {"microsSinceUnixEpoch": in_month_micros}}),
                json!({"quantity_done": 50.0, "price_unit": 2.5, "state": "done", "date": {"microsSinceUnixEpoch": outside_month_micros}}),
                json!({"quantity_done": 20.0, "price_unit": 2.5, "state": "done", "date": Value::Null}),
            ]
        } else if sql.contains("FROM product_variant") {
            vec![json!({"product_tmpl_id": 70, "name": "Flour", "display_name": "Wheat Flour", "default_code": "FLR-1"})]
        } else if sql.contains("FROM stock_quant") {
            vec![json!({"product_id": 70, "available_quantity": 25.0, "is_outdated": false})]
        } else if sql.contains("FROM replenishment_rule") {
            vec![]
        } else {
            panic!("unexpected sql: {sql}");
        }
    })
    .await;

    let monthly = preview_monthly_owner(&server.client, 7, "actor-1", preview_request())
        .await
        .unwrap();
    let ReportPreview::MonthlyOwnerReportV1(envelope) = monthly else {
        panic!("expected MonthlyOwnerReportV1");
    };
    assert_eq!(envelope.report.sales.minor_units, 400_000);
    assert_eq!(envelope.report.purchase_spend.minor_units, 120_000);
    assert_eq!(envelope.report.payment_fees.minor_units, 550);
    assert_eq!(envelope.report.stock_movement_value.minor_units, 2_500);
    assert_eq!(envelope.report.stock_movement_count, 1);

    let margin = super::super::margin_supply::preview_margin_supply_outlook(
        &server.client,
        7,
        "actor-1",
        preview_request(),
    )
    .await
    .unwrap();
    let ReportPreview::MarginSupplyOutlookV1(margin_env) = margin else {
        panic!("expected MarginSupplyOutlookV1");
    };
    assert_eq!(margin_env.report.baseline_revenue.minor_units, 20_000);
}

#[tokio::test]
async fn commercial_reports_fail_closed_on_unknown_enum_variant() {
    let server = crate::company_read_test_support::serve(|sql| {
        if sql.contains("FROM company") {
            vec![company_row()]
        } else if sql.contains("FROM currency") {
            vec![json!({"code": "EUR"})]
        } else if sql.contains("FROM sale_order ") {
            vec![json!({"id": 101, "state": "UnknownState"})]
        } else {
            vec![]
        }
    })
    .await;
    assert!(matches!(
        preview_sales_by_product(&server.client, 7, "actor-1", preview_request()).await,
        Err(ApiError::Internal(_))
    ));
}
