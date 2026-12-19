use super::{binding::bind, compiler::compile, fixtures};
use crate::reports::common::ReportKey;

#[test]
fn one_design_binds_both_branches_privately() {
    let design = compile(fixtures::PROPOSAL).unwrap();
    let acknowledgement = design.intake_acknowledgement();
    assert_eq!(
        acknowledgement,
        "Request received. Open Reports in Lumière."
    );
    let before = fixtures::missing();
    let mut after = fixtures::complete();
    after.scope.company_id = 43;
    after.generated_by = "b".repeat(64);

    let exceptions = bind(&design, &before).unwrap();
    let verified = bind(&design, &after).unwrap();
    assert_eq!(
        exceptions.summary(),
        "2 expenses lack posting evidence. 7 expense lines total 192.13. 2 lines lack receipts."
    );
    assert_eq!(
        verified.summary(),
        "No posting evidence is missing. 7 expense lines total 192.13. 2 lines lack receipts."
    );
    assert!(std::ptr::eq(exceptions.source(), &before));
    assert!(std::ptr::eq(verified.source(), &after));
    assert_eq!(design.intake_acknowledgement(), acknowledgement);
}

#[test]
fn block_order_changes_presentation_without_rebinding_slots() {
    let mut input: serde_json::Value = serde_json::from_slice(fixtures::PROPOSAL).unwrap();
    input["blocks"].as_array_mut().unwrap().rotate_right(1);
    let design = compile(&serde_json::to_vec(&input).unwrap()).unwrap();
    let source = fixtures::excluded();
    let result = bind(&design, &source).unwrap();
    assert_eq!(
        result.summary(),
        "2 lines lack receipts. 2 expenses lack posting evidence. 7 expense lines total 192.13."
    );
    assert_eq!(result.source().report.excluded_other_currency_count, 2);
    assert_eq!(result.source().currency.minor_unit_scale, 2);
    assert_eq!(result.source().scope.timezone, "Europe/Paris");
}

#[test]
fn evidence_cap_does_not_cap_the_summary() {
    let design = compile(fixtures::PROPOSAL).unwrap();
    let source = fixtures::capped();
    let result = bind(&design, &source).unwrap();
    assert_eq!(
        result.summary(),
        "51 expenses lack posting evidence. 51 expense lines total 51.00. 51 lines lack receipts."
    );
    assert_eq!(result.source().report.evidence_omitted_count, 1);
}

#[test]
fn empty_and_unavailable_are_distinct_from_verified_zero() {
    let design = compile(fixtures::PROPOSAL).unwrap();
    let mut empty = fixtures::empty();
    assert_eq!(
        bind(&design, &empty).unwrap().summary(),
        "No included expense lines for this period."
    );
    empty.source_watermark.source_rows.clear();
    assert!(bind(&design, &empty).is_err());
    let mut wrong = fixtures::complete();
    wrong.report_key = ReportKey::DailyBusinessSummaryV1;
    assert!(bind(&design, &wrong).is_err());
}

#[test]
fn signed_minor_units_survive_binding_at_supported_precisions() {
    let design = compile(fixtures::PROPOSAL).unwrap();
    for (minor_units, scale, expected) in [
        (-5, 0, "-5"),
        (-5, 2, "-0.05"),
        (0, 3, "0.000"),
        (9_007_199_254_740_991, 6, "9007199254.740991"),
    ] {
        let source = fixtures::single(minor_units, scale);
        let result = bind(&design, &source).unwrap();
        assert_eq!(
            result.summary(),
            format!("1 expense lacks posting evidence. 1 expense line totals {expected}. 1 line lacks a receipt.")
        );
    }
}

#[test]
fn currency_and_precision_must_be_authoritative() {
    let design = compile(fixtures::PROPOSAL).unwrap();
    let mut source = fixtures::missing();
    source.currency.minor_unit_scale = 3;
    assert!(bind(&design, &source).is_err());
    source.currency.minor_unit_scale = 2;
    source.currency.currency_id = 0;
    assert!(bind(&design, &source).is_err());
    let unsupported_scale = fixtures::single(1, 7);
    assert!(bind(&design, &unsupported_scale).is_err());
}
