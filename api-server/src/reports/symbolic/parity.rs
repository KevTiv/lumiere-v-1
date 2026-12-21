//! Shared synthetic vectors for the native owner and the pinned QuickJS program.
//! Only the normalized rows and aggregate report cross the computation boundary.

use serde::Deserialize;
use serde_json::Value;

use super::{fixtures, monthly_expense_review};
use crate::reports::expense_posting::{
    build_report, sandbox_report, ExpenseReviewLine, ExpenseState,
};

#[derive(Deserialize)]
struct Vectors {
    accepted: Vec<Accepted>,
    rejected: Vec<Rejected>,
}

#[derive(Deserialize)]
struct Accepted {
    name: String,
    rows: Vec<Row>,
    scale: u8,
    excluded: usize,
    omitted: usize,
    summary: String,
    report: Value,
}

#[derive(Deserialize)]
struct Rejected {
    name: String,
    rows: Vec<Row>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Row {
    repeat: Option<u16>,
    state: String,
    amount_minor_units: i64,
    missing_receipt: bool,
    on_hold: bool,
    posted_entry: bool,
}

fn vectors() -> Vectors {
    serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sandbox-controller/test/fixtures/expense-symbolic-parity-v1.json"
    )))
    .unwrap()
}

fn native_lines(rows: &[Row]) -> Vec<ExpenseReviewLine> {
    let mut lines = Vec::new();
    for row in rows {
        let state = ExpenseState::ALL
            .into_iter()
            .find(|state| state.label().eq_ignore_ascii_case(&row.state))
            .unwrap();
        for _ in 0..row.repeat.unwrap_or(1) {
            let expense_id = lines.len() as u64 + 1;
            lines.push(ExpenseReviewLine {
                expense_id,
                sheet_id: Some(100 + expense_id),
                posted_move_id: row.posted_entry.then_some(200 + expense_id),
                state,
                amount_minor_units: row.amount_minor_units,
                missing_receipt: row.missing_receipt,
                on_hold: row.on_hold,
            });
        }
    }
    lines
}

#[test]
fn native_reports_and_private_text_match_the_shared_quickjs_vectors() {
    let cases = vectors().accepted;
    assert!(!cases.is_empty());
    for case in cases {
        let source = fixtures::envelope(native_lines(&case.rows), case.excluded, case.scale);
        assert_eq!(sandbox_report(&source.report), case.report, "{}", case.name);
        let bound = monthly_expense_review(&source).expect("valid synthetic expense observation");
        assert_eq!(bound.summary(), case.summary, "{}", case.name);
        let report = &bound.source().report;
        assert_eq!(report.excluded_other_currency_count, case.excluded);
        assert_eq!(report.evidence_omitted_count, case.omitted);
        assert_eq!(report.total.scale, case.scale);
    }
}

#[test]
fn unsafe_running_or_state_totals_never_reach_binding() {
    let cases = vectors().rejected;
    assert!(!cases.is_empty());
    for case in cases {
        assert!(
            build_report(native_lines(&case.rows), 0, 2).is_err(),
            "{}",
            case.name
        );
    }
}
