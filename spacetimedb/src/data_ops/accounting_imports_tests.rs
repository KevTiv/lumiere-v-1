use crate::types::{AccountInternalGroup, AccountTypeInternal, MoveType};

use super::*;

#[test]
fn foreign_transaction_currency_does_not_replace_company_currency() {
    assert_eq!(move_currency_ids(Some(978), 646), (978, 646));
    assert_eq!(line_currency_ids(Some(840), 978, 646), (840, 646));
}

#[test]
fn missing_transaction_currency_inherits_safe_parent_defaults() {
    assert_eq!(move_currency_ids(None, 646), (646, 646));
    assert_eq!(line_currency_ids(None, 978, 646), (978, 646));
}

#[test]
fn account_type_specializations_override_the_broad_internal_group() {
    assert_eq!(
        internal_type_from_account_type("receivable", &AccountInternalGroup::Asset),
        AccountTypeInternal::Receivable
    );
    assert_eq!(
        internal_type_from_account_type("payable", &AccountInternalGroup::Liability),
        AccountTypeInternal::Payable
    );
    assert_eq!(
        internal_type_from_account_type("liquidity", &AccountInternalGroup::Asset),
        AccountTypeInternal::Liquidity
    );
}

#[test]
fn broad_or_custom_account_types_inherit_the_authoritative_group() {
    assert_eq!(
        internal_type_from_account_type("other", &AccountInternalGroup::Income),
        AccountTypeInternal::Income
    );
    assert_eq!(
        internal_type_from_account_type("localized_custom", &AccountInternalGroup::Expense),
        AccountTypeInternal::Expense
    );
}

#[test]
fn opening_balance_accepts_balance_only_input() {
    assert_eq!(
        normalized_opening_balance(0.0, 0.0, "", "", "125").unwrap(),
        125.0
    );
    assert_eq!(
        normalized_opening_balance(0.0, 0.0, "  ", "", "-25").unwrap(),
        -25.0
    );
}

#[test]
fn opening_balance_derives_from_debit_or_credit_only_input() {
    assert_eq!(
        normalized_opening_balance(125.0, 0.0, "125", "", "").unwrap(),
        125.0
    );
    assert_eq!(
        normalized_opening_balance(0.0, 25.0, "", "25", "").unwrap(),
        -25.0
    );
}

#[test]
fn opening_balance_accepts_consistent_mixed_input() {
    assert_eq!(
        normalized_opening_balance(125.0, 0.0, "125", "", "125").unwrap(),
        125.0
    );
    assert_eq!(
        normalized_opening_balance(0.0, 25.0, "", "25", "-25").unwrap(),
        -25.0
    );
}

#[test]
fn opening_balance_rejects_inconsistent_or_invalid_mixed_input() {
    assert!(normalized_opening_balance(125.0, 0.0, "125", "", "100").is_err());
    assert!(normalized_opening_balance(125.0, 25.0, "125", "25", "100").is_err());
    assert!(normalized_opening_balance(-1.0, 0.0, "-1", "", "-1").is_err());
}

#[test]
fn move_type_import_rejects_unknown_values_instead_of_silently_using_entry() {
    assert_eq!(imported_move_type("").unwrap(), MoveType::Entry);
    assert_eq!(
        imported_move_type("out_invoice").unwrap(),
        MoveType::OutInvoice
    );
    assert!(imported_move_type("customer bill").is_err());
}

#[test]
fn imported_journal_lines_require_exactly_one_positive_side() {
    assert!(validate_imported_debit_credit(100.0, 0.0).is_ok());
    assert!(validate_imported_debit_credit(0.0, 100.0).is_ok());
    assert!(validate_imported_debit_credit(100.0, 100.0).is_err());
    assert!(validate_imported_debit_credit(0.0, 0.0).is_err());
    assert!(validate_imported_debit_credit(-1.0, 0.0).is_err());
}

#[test]
fn historical_residual_detection_keeps_small_receivables_and_payables() {
    assert!(is_historical_residual_line(0.01));
    assert!(is_historical_residual_line(-0.01));
    assert!(is_historical_residual_line(f64::MIN_POSITIVE));
    assert!(is_historical_residual_line(-f64::MIN_POSITIVE));
    assert!(!is_historical_residual_line(0.0));
    assert!(!is_historical_residual_line(-0.0));
    assert!(!is_historical_residual_line(f64::NAN));
}

#[test]
fn historical_document_modes_book_the_expected_ledger_total() {
    let marker = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::CutoverOpenResidual,
        source_total: 150.0,
        source_paid_to_date: 60.0,
        expected_open_residual: 90.0,
    };
    let invoice_date = spacetimedb::Timestamp::from_micros_since_unix_epoch(100);
    let due_date = spacetimedb::Timestamp::from_micros_since_unix_epoch(200);
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        90.0,
        0.0,
        90.0,
        Some(90.0),
        Some(&marker),
    )
    .is_ok());
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        2,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        90.0,
        0.0,
        90.0,
        Some(90.0),
        Some(&marker),
    )
    .is_err());
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        90.0,
        0.0,
        150.0,
        Some(90.0),
        Some(&marker),
    )
    .is_err());

    let rounded_cutover_marker = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::CutoverOpenResidual,
        source_total: 100.0,
        source_paid_to_date: 33.334,
        expected_open_residual: 66.667,
    };
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        66.667,
        0.0,
        66.667,
        Some(66.667),
        Some(&rounded_cutover_marker),
    )
    .is_ok());
    let rounded_original_marker = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::OriginalTotal,
        ..rounded_cutover_marker
    };
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        100.0,
        0.0,
        100.0,
        Some(100.0),
        Some(&rounded_original_marker),
    )
    .is_err());

    let exact_total_marker = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::CutoverOpenResidual,
        source_total: 100.0,
        source_paid_to_date: 0.0,
        expected_open_residual: 100.0,
    };
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        100.004,
        0.0,
        100.004,
        Some(100.004),
        Some(&exact_total_marker),
    )
    .is_err());

    let original_total_marker = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::OriginalTotal,
        source_total: 150.0,
        source_paid_to_date: 60.0,
        expected_open_residual: 90.0,
    };
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        150.0,
        0.0,
        150.0,
        Some(150.0),
        Some(&original_total_marker),
    )
    .is_ok());
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        90.0,
        0.0,
        90.0,
        Some(90.0),
        Some(&original_total_marker),
    )
    .is_err());

    let mismatched_audit_totals = HistoricalDocumentMarker {
        mode: HistoricalDocumentMode::OriginalTotal,
        source_total: 150.0,
        source_paid_to_date: 50.0,
        expected_open_residual: 90.0,
    };
    assert!(validate_historical_document_parent(
        &MoveType::OutInvoice,
        Some(7),
        1,
        1,
        due_date,
        Some(invoice_date),
        Some(due_date),
        150.0,
        0.0,
        150.0,
        Some(150.0),
        Some(&mismatched_audit_totals),
    )
    .is_err());
}

#[test]
fn historical_document_marker_accepts_only_explicit_supported_modes() {
    let metadata = r#"{"extra":{"lumiere_historical_document":{"version":1,"mode":"cutover_open_residual","source_total":150,"source_paid_to_date":60,"expected_open_residual":90}}}"#;
    assert_eq!(
        historical_document_marker(Some(metadata)).unwrap(),
        Some(HistoricalDocumentMarker {
            mode: HistoricalDocumentMode::CutoverOpenResidual,
            source_total: 150.0,
            source_paid_to_date: 60.0,
            expected_open_residual: 90.0,
        })
    );
    let original_total = metadata.replace("cutover_open_residual", "original_total");
    assert_eq!(
        historical_document_marker(Some(&original_total)).unwrap(),
        Some(HistoricalDocumentMarker {
            mode: HistoricalDocumentMode::OriginalTotal,
            source_total: 150.0,
            source_paid_to_date: 60.0,
            expected_open_residual: 90.0,
        })
    );
    let unknown_mode = metadata.replace("cutover_open_residual", "unknown");
    assert!(historical_document_marker(Some(&unknown_mode)).is_err());
}

#[test]
fn every_historical_line_must_match_parent_scope() {
    let date = spacetimedb::Timestamp::from_micros_since_unix_epoch(100);
    assert!(validate_historical_line_dimensions(1, 1, date, Some(7), 1, 1, date, Some(7),).is_ok());
    assert!(
        validate_historical_line_dimensions(1, 1, date, Some(7), 2, 1, date, Some(7),).is_err()
    );
    assert!(validate_historical_line_dimensions(
        1,
        1,
        date,
        Some(7),
        1,
        1,
        spacetimedb::Timestamp::from_micros_since_unix_epoch(101),
        Some(7),
    )
    .is_err());
    assert!(
        validate_historical_line_dimensions(1, 1, date, Some(7), 1, 1, date, Some(8),).is_err()
    );
}

#[test]
fn every_historical_line_account_must_be_ledger_compatible() {
    assert!(validate_historical_account_dimensions(11, false, None, &[], 1, 7).is_ok());
    assert!(validate_historical_account_dimensions(11, true, None, &[], 1, 7).is_err());
    assert!(validate_historical_account_dimensions(11, false, Some(2), &[], 1, 7).is_err());
    assert!(validate_historical_account_dimensions(11, false, None, &[8], 1, 7).is_err());
}

#[test]
fn bundle_fingerprint_is_read_only_from_the_private_extra_marker() {
    assert_eq!(
        account_move_bundle_fingerprint(Some(
            r#"{"source":"legacy","extra":{"lumiere_account_move_bundle":{"version":1,"token":"v1-request","fingerprint":"v1-abc","original_extra_present":false,"original_extra":null}}}"#,
        )),
        Some("v1-abc".to_string())
    );
    assert_eq!(
        account_move_bundle_fingerprint(Some(
            r#"{"lumiere_account_move_bundle":{"fingerprint":"wrong-level"}}"#,
        )),
        None
    );
    assert_eq!(account_move_bundle_fingerprint(Some("legacy note")), None);
}

#[test]
fn bundle_token_is_consumed_without_losing_user_metadata() {
    let metadata = r#"{"source":"legacy","extra":{"region":"rw","lumiere_account_move_bundle":{"version":1,"token":"v1-request","fingerprint":"v1-row","original_extra_present":true,"original_extra":{"region":"rw"}}}}"#;
    assert_eq!(
        account_move_bundle_token(Some(metadata)),
        Some("v1-request".to_string())
    );
    let consumed = consume_account_move_bundle_marker(Some(metadata))
        .unwrap()
        .unwrap();
    let value: serde_json::Value = serde_json::from_str(&consumed).unwrap();
    assert_eq!(value["source"], "legacy");
    assert_eq!(value["extra"]["region"], "rw");
    assert!(value["extra"]
        .get(ACCOUNT_MOVE_BUNDLE_METADATA_KEY)
        .is_none());
}

#[test]
fn consuming_bundle_marker_restores_exact_extra_schema() {
    for original in [
        serde_json::json!("legacy"),
        serde_json::json!(["a", {"b": 2}]),
        serde_json::Value::Null,
    ] {
        let metadata = serde_json::json!({
            "source": "legacy",
            "extra": {
                (ACCOUNT_MOVE_BUNDLE_METADATA_KEY): {
                    "version": 1,
                    "token": "request",
                    "fingerprint": "row",
                    "original_extra_present": true,
                    "original_extra": original.clone(),
                }
            }
        })
        .to_string();
        let consumed = consume_account_move_bundle_marker(Some(&metadata))
            .unwrap()
            .unwrap();
        let value: serde_json::Value = serde_json::from_str(&consumed).unwrap();
        assert_eq!(value["extra"], original);
    }
}

#[test]
fn changed_bundle_token_cannot_reuse_an_interrupted_parent() {
    let interrupted = r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"token":"bundle-a-plus-b","fingerprint":"row-a","original_extra_present":false,"original_extra":null}}}"#;
    assert!(account_move_parent_marker_matches(
        Some(interrupted),
        "bundle-a-plus-b",
        "row-a"
    ));
    assert!(!account_move_parent_marker_matches(
        Some(interrupted),
        "bundle-a-only",
        "row-a"
    ));
}

#[test]
fn parent_bundle_marker_rejects_missing_or_mixed_tokens() {
    let missing =
        r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"fingerprint":"row-a"}}}"#;
    assert!(account_move_parent_bundle_marker(Some(missing)).is_none());

    let first = r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"token":"bundle-a","fingerprint":"row-a","original_extra_present":false,"original_extra":null}}}"#;
    let second = r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"token":"bundle-b","fingerprint":"row-b","original_extra_present":false,"original_extra":null}}}"#;
    let first = account_move_parent_bundle_marker(Some(first)).unwrap();
    let second = account_move_parent_bundle_marker(Some(second)).unwrap();
    assert_ne!(first.token, second.token);
}

#[test]
fn bundle_marker_rejects_missing_restore_envelope() {
    let missing = r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"token":"request","fingerprint":"row"}}}"#;
    assert!(parse_account_move_bundle_marker(Some(missing)).is_err());
    assert!(consume_account_move_bundle_marker(Some(missing)).is_err());
}

#[test]
fn bundle_marker_rejects_reserved_key_in_restored_extra() {
    let nested = r#"{"extra":{"lumiere_account_move_bundle":{"version":1,"token":"request","fingerprint":"row","original_extra_present":true,"original_extra":{"lumiere_account_move_bundle":{"user":"value"}}}}}"#;
    assert!(parse_account_move_bundle_marker(Some(nested)).is_err());
    assert!(consume_account_move_bundle_marker(Some(nested)).is_err());
}

#[test]
fn bundle_marker_rejects_tampered_extra_siblings() {
    let absent_with_sibling = r#"{"extra":{"region":"rw","lumiere_account_move_bundle":{"version":1,"token":"request","fingerprint":"row","original_extra_present":false,"original_extra":null}}}"#;
    assert!(parse_account_move_bundle_marker(Some(absent_with_sibling)).is_err());

    let scalar_with_sibling = r#"{"extra":{"region":"rw","lumiere_account_move_bundle":{"version":1,"token":"request","fingerprint":"row","original_extra_present":true,"original_extra":"legacy"}}}"#;
    assert!(parse_account_move_bundle_marker(Some(scalar_with_sibling)).is_err());
}

#[test]
fn bundle_marker_rejects_tampered_object_snapshot() {
    let changed = r#"{"extra":{"region":"ke","lumiere_account_move_bundle":{"version":1,"token":"request","fingerprint":"row","original_extra_present":true,"original_extra":{"region":"rw"}}}}"#;
    assert!(parse_account_move_bundle_marker(Some(changed)).is_err());
    assert!(consume_account_move_bundle_marker(Some(changed)).is_err());
}

#[test]
fn move_line_import_plan_groups_rows_and_tracks_invalid_moves() {
    let mut plan = MoveLineImportPlan::default();
    plan.stage(10, 2, 100.0, 0.0, ());
    plan.stage(20, 3, 50.0, 0.0, ());
    plan.stage(10, 4, 0.0, 100.0, ());
    plan.invalidate_move(20);

    assert_eq!(plan.groups.get(&10).map(Vec::len), Some(2));
    assert_eq!(plan.groups.get(&20).map(Vec::len), Some(1));
    assert!(!plan.invalid_move_ids.contains(&10));
    assert!(plan.invalid_move_ids.contains(&20));
}

#[test]
fn move_balance_prevalidation_includes_existing_draft_amounts() {
    let imported = vec![StagedMoveLine {
        row_number: 2,
        debit: 0.0,
        credit: 75.0,
        value: (),
    }];

    let (debit, credit) = resulting_move_totals(75.0, 0.0, &imported);
    assert!(move_totals_are_balanced(debit, credit));
}

#[test]
fn move_balance_prevalidation_rejects_unbalanced_groups() {
    let imported = vec![
        StagedMoveLine {
            row_number: 2,
            debit: 100.0,
            credit: 0.0,
            value: (),
        },
        StagedMoveLine {
            row_number: 3,
            debit: 0.0,
            credit: 90.0,
            value: (),
        },
    ];

    let (debit, credit) = resulting_move_totals(0.0, 0.0, &imported);
    assert!(!move_totals_are_balanced(debit, credit));
}

#[test]
fn move_balance_prevalidation_uses_posting_tolerance() {
    assert!(move_totals_are_balanced(100.0, 99.995));
    assert!(!move_totals_are_balanced(100.0, 99.98));
}
