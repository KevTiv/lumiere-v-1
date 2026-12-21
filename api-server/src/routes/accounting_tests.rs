use super::*;

#[test]
fn sales_refund_query_keys_both_return_and_payment_ordinals() {
    let query = |path: &str| Query::<SalesOrderQuery>::try_from_uri(&path.parse().unwrap());
    for path in ["/", "/?refundSequence=1"] {
        let first = query(path).unwrap().0.result("refunds").unwrap();
        assert_eq!(first.key(8, 2).unwrap(), "sales-order:8:2");
    }
    let next = query("/?refundSequence=3")
        .unwrap()
        .0
        .result("refunds")
        .unwrap();
    assert_eq!(next.key(8, 2).unwrap(), "sales-order:8:2:3");
    assert_eq!(next.key(8, 1).unwrap(), "sales-order:8:1:3");
    for invalid in [0, 65] {
        assert!(next.key(8, invalid).is_err());
        assert!(SalesResult::Refund(invalid).key(8, 1).is_err());
    }
    for kind in ["returns", "collections", "exchanges"] {
        let result = query("/").unwrap().0.result(kind).unwrap();
        assert_eq!(result.key(8, 2).unwrap(), "sales-order:8:2");
        assert!(result.key(8, 65).is_err());
        assert!(query("/?refundSequence=2").unwrap().0.result(kind).is_err());
    }
    for path in [
        "/?sequence=2",
        "/?refundSequence=-1",
        "/?refundSequence=1&refundSequence=2",
    ] {
        assert!(query(path).is_err());
    }
}

#[test]
fn sales_combined_receipts_keep_full_balances_and_exact_partial_shares() {
    let mut orders = json!([
        {"orderId":"8","sequence":1,"balances":[["9",50]]},
        {"orderId":"11","sequence":2,"balances":[["12",10],["14",20]],"amount":5}
    ]);
    let row = |orders: &Value| {
        json!({"payloadFingerprint": json!({
        "kind":"combined", "orders":orders, "amount":55,"reference":"private"
    }).to_string()})
    };
    let read = |orders: &Value, parent, sequence| {
        sales_allocation(&row(orders), SalesResult::Collection, parent, sequence)
    };
    let mut payment = json!({"reconciledInvoiceIds":["9","12"]});
    read(&orders, 11, 2).unwrap().attach_to(&mut payment);
    assert_eq!(
        payment,
        json!({
            "orders":[
                {"orderId":"8","sequence":1,"balances":[["9",50.0]]},
                {"orderId":"11","sequence":2,"balances":[["12",10.0],["14",20.0]],"amount":5.0}
            ],
            "reconciledInvoiceIds":["9","12"]
        })
    );
    assert!(read(&orders, 8, 1).is_ok());
    assert!(read(&orders, 8, 2).is_err());
    assert!(read(&orders, 12, 2).is_err());
    for invalid in [json!(null), json!(-1), json!(0)] {
        orders[1]["amount"] = invalid;
        assert!(read(&orders, 8, 1).is_err());
    }
    orders[1].as_object_mut().unwrap().remove("amount");
    assert!(read(&orders, 8, 1).is_ok());
    orders[1]["balances"][0][0] = json!("9");
    assert!(read(&orders, 8, 1).is_err());
}

#[test]
fn sales_refunds_project_only_the_reviewed_credit_and_balance() {
    let read = |request: &Value, sequence, n| {
        sales_allocation(
            &json!({"payload_fingerprint":request.to_string()}),
            SalesResult::Refund(n),
            8,
            sequence,
        )
    };
    let mut request =
        json!({"kind":"refund", "sequence":2, "creditId":"9", "amount":5, "journalId":"private"});
    let mut legacy = json!({});
    read(&request, 2, 1).unwrap().attach_to(&mut legacy);
    assert_eq!(
        legacy,
        json!({"creditId":"9","refundSequence":1,"balance":5.0})
    );
    request["balance"] = json!(20);
    request["refundSequence"] = json!(3);
    let mut partial = json!({"amount":5});
    read(&request, 2, 3).unwrap().attach_to(&mut partial);
    assert_eq!(
        partial,
        json!({"creditId":"9","refundSequence":3,"balance":20.0,"amount":5})
    );
    assert!(read(&request, 1, 3).is_err());
    assert!(read(&request, 2, 1).is_err());
    for invalid in [json!(null), json!(4)] {
        request["balance"] = invalid;
        assert!(read(&request, 2, 3).is_err());
    }
    for kind in ["bank", "collection"] {
        let row =
            json!({"payloadFingerprint":json!({"kind":kind,"sequence":2,"amount":50}).to_string()});
        assert!(sales_allocation(&row, SalesResult::Refund(1), 8, 2).is_err());
        let mut plain = json!({});
        sales_allocation(&row, SalesResult::Collection, 8, 2)
            .unwrap()
            .attach_to(&mut plain);
        assert_eq!(plain, json!({}));
    }
}

#[test]
fn sales_allocations_require_access_to_linked_amounts_and_ids() {
    let mut access = FieldAccessContext {
        role_id: 7,
        role_permissions: vec!["sale_order:read".into(), "account_payment:read".into()],
        ..Default::default()
    };
    assert!(require_allocation_access(&access).is_err());
    access.role_permissions.push("account_move:read".into());
    assert!(require_allocation_access(&access).is_ok());
    for resource in ["account_move", "account_payment"] {
        access.field_permissions = vec![stdb_auth::FieldPermissionLike {
            id: None,
            organization_id: None,
            role_id: Some(7),
            resource: resource.into(),
            action: "read".into(),
            allowed_fields: vec!["id".into(), "name".into()],
            subject_user_hex: None,
            subject_role_id: None,
        }];
        assert!(require_allocation_access(&access).is_err());
    }
}

#[tokio::test]
async fn sales_allocations_verify_the_invoice_or_credit_belongs_to_the_order() {
    let fixture = crate::company_read_test_support::serve(|_| {
        vec![json!({
            "id":9, "organization_id":42, "company_id":7, "sale_order_id":8
        })]
    })
    .await;
    let session = crate::session::ApiSession {
        stdb_token: fixture.client.token().into(),
        identity_hex: "abcd".into(),
        organization_id: Some(42),
        field_access: Some(FieldAccessContext {
            identity_hex: "abcd".into(),
            organization_id: 42,
            role_permissions: vec!["account_move:read".into()],
            ..Default::default()
        }),
    };
    let context = TrustedOperationContext::from_session(
        &session,
        fixture.client.clone(),
        crate::trusted_context::RESOURCE_QUERY_OPERATION_ID,
    )
    .unwrap();
    verify_sales_document(&context, 7, 8, "9").await.unwrap();
    for (company, order, document) in [(7, 1, "9"), (1, 8, "9"), (7, 8, "1"), (7, 8, "09")] {
        assert!(verify_sales_document(&context, company, order, document)
            .await
            .is_err());
    }
    let queries = fixture.requests.lock().unwrap();
    assert_eq!(queries.len(), 4);
    assert!(queries[0].contains("sale_order_id"));
    assert!(queries[0].contains("organization_id = 42 AND company_id = 7 AND id = 9"));
}

#[test]
fn sales_receipts_are_scoped_to_distinct_stable_children() {
    assert_eq!(SalesResult::Payment.key(8, 1).unwrap(), "sales-invoice:8");
    assert_eq!(SalesResult::Payment.key(8, 2).unwrap(), "sales-invoice:8:2");
    assert_eq!(SalesResult::Invoice.key(8, 2).unwrap(), "sales-order:8:2");
    assert!(SalesResult::Invoice.key(8, 0).is_err());
    assert!(SalesResult::Payment.key(8, 65).is_err());
    assert!(SalesResult::Payment.key(0, 1).is_err());
}

#[test]
fn sales_payment_receipt_only_accepts_one_payment_id() {
    let payment = json!({"resultTable":"account_payment","resultId":"42"});
    assert_eq!(
        operation_result_id(std::slice::from_ref(&payment), "account_payment").unwrap(),
        Some(42)
    );
    assert!(receipt_result_id(std::slice::from_ref(&payment)).is_err());
    assert!(operation_result_id(&[payment.clone(), payment], "account_payment").is_err());
}

#[test]
fn manual_invoice_result_key_is_exact_lowercase_hex() {
    assert!(validate_manual_invoice_idempotency_key("0123456789abcdef0123456789abcdef").is_ok());
    for invalid in [
        "0123456789abcdef",
        "0123456789ABCDEF0123456789ABCDEF",
        "g123456789abcdef0123456789abcdef",
        "0123456789abcdef0123456789abcdef0",
    ] {
        assert!(validate_manual_invoice_idempotency_key(invalid).is_err());
    }
}

#[test]
fn manual_invoice_receipt_result_requires_zero_or_one_account_move() {
    assert_eq!(receipt_result_id(&[]).unwrap(), None);
    assert_eq!(
        receipt_result_id(&[json!({ "result_table": "account_move", "result_id": "42" })]).unwrap(),
        Some(42),
    );
    assert!(receipt_result_id(&[
        json!({ "result_table": "account_move", "result_id": 42 }),
        json!({ "result_table": "account_move", "result_id": 42 }),
    ])
    .is_err());
    assert!(receipt_result_id(&[json!({ "result_table": "contact", "result_id": 42 })]).is_err());
}

fn valid_historical_payment_body() -> HistoricalPaymentAllocationsBody {
    serde_json::from_value(json!({
        "params": {
            "idempotency_key": "rw-alpha-history-22-44",
            "company_id": 11,
            "payment_transaction_id": 22,
            "currency_id": 33,
            "allocations": [{
                "document_move_id": 44,
                "allocated_amount": 200000.0,
                "expected_residual_after": 300000.0,
                "completes_document_history": true
            }],
            "metadata": { "some": "{\"source\":\"rwanda-alpha\"}" }
        }
    }))
    .expect("valid historical payment body")
}

#[test]
fn historical_payment_body_accepts_generated_and_api_field_shapes() {
    let generated = valid_historical_payment_body();
    assert!(validate_historical_payment_allocations(&generated.params).is_ok());
    assert_eq!(
        historical_payment_reducer_params(&generated.params)["metadata"],
        json!({ "some": "{\"source\":\"rwanda-alpha\"}" })
    );

    let camel: HistoricalPaymentAllocationsBody = serde_json::from_value(json!({
        "params": {
            "idempotencyKey": "history-1",
            "companyId": 11,
            "paymentTransactionId": 22,
            "currencyId": 33,
            "allocations": [{
                "documentMoveId": 44,
                "allocatedAmount": 20.0,
                "expectedResidualAfter": 30.0,
                "completesDocumentHistory": false
            }],
            "metadata": null
        }
    }))
    .expect("camel-case API body");
    assert_eq!(camel.params.company_id, 11);
    assert_eq!(
        historical_payment_reducer_params(&camel.params)["metadata"],
        json!({ "none": [] })
    );
}

#[test]
fn historical_payment_body_rejects_authority_and_contract_spoofing() {
    for extra in [
        json!({ "organizationId": 99 }),
        json!({ "reducer": "apply_global_migrations" }),
        json!({ "actorIdentity": "forged" }),
    ] {
        let mut request = json!({
            "params": {
                "idempotencyKey": "history-1",
                "companyId": 11,
                "paymentTransactionId": 22,
                "currencyId": 33,
                "allocations": [{
                    "documentMoveId": 44,
                    "allocatedAmount": 20.0,
                    "expectedResidualAfter": 30.0,
                    "completesDocumentHistory": true
                }]
            }
        });
        request
            .as_object_mut()
            .expect("request object")
            .extend(extra.as_object().expect("extra object").clone());
        assert!(serde_json::from_value::<HistoricalPaymentAllocationsBody>(request).is_err());
    }
}

#[test]
fn historical_payment_validation_rejects_unsafe_batches() {
    let mut body = valid_historical_payment_body();
    body.params.idempotency_key = " padded ".into();
    assert!(matches!(
        validate_historical_payment_allocations(&body.params),
        Err(ApiError::BadRequest(_))
    ));

    let mut body = valid_historical_payment_body();
    body.params
        .allocations
        .push(HistoricalPaymentAllocationInput {
            document_move_id: 44,
            allocated_amount: 1.0,
            expected_residual_after: 299999.0,
            completes_document_history: true,
        });
    assert!(matches!(
        validate_historical_payment_allocations(&body.params),
        Err(ApiError::BadRequest(_))
    ));

    let mut body = valid_historical_payment_body();
    body.params.allocations[0].allocated_amount = 0.0;
    assert!(matches!(
        validate_historical_payment_allocations(&body.params),
        Err(ApiError::BadRequest(_))
    ));

    let mut body = valid_historical_payment_body();
    body.params.company_id = 0;
    assert!(matches!(
        validate_historical_payment_allocations(&body.params),
        Err(ApiError::BadRequest(_))
    ));
}

#[test]
fn historical_payment_capability_is_pinned_to_the_admitted_signature() {
    assert!(historical_payment_allocations_contract().is_ok());
    assert_eq!(HISTORICAL_PAYMENT_CONTRACT_VERSION, "0.3.108");
    assert_eq!(
        historical_payment_allocations_capability(),
        json!({
            "data": {
                "reducerName": "apply_historical_payment_allocations",
                "operationId": "erp.apply_historical_payment_allocations",
                "contractVersion": "0.3.108",
                "signatureReady": true,
            }
        })
    );
}
