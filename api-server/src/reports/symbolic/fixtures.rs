//! Synthetic expense observations. Only the unbound proposal is planner input.

use crate::reports::{
    common::{
        ReportCurrency, ReportEnvelope, ReportKey, ReportScope, SourceRowCount, SourceWatermark,
    },
    expense_posting::{
        build_report, sandbox_fixture, ExpensePostingReviewReportV1, ExpenseReviewLine,
        ExpenseState, CAVEATS, WATERMARK,
    },
    timezone::month_window,
};

pub(super) const PROPOSAL: &[u8] = include_bytes!("fixtures/monthly-expense-review-v1.json");
const SCALE: u8 = 2;
const AS_OF: &str = "2026-04-03T08:30:00.000Z";
type Envelope = ReportEnvelope<ExpensePostingReviewReportV1>;

pub(super) fn envelope(lines: Vec<ExpenseReviewLine>, excluded: usize, scale: u8) -> Envelope {
    let window = month_window("2026-03-15".parse().unwrap(), "Europe/Paris").unwrap();
    // Fixture lines have distinct sheets and, where available, distinct journal entries.
    let source_rows = vec![
        SourceRowCount {
            source: "hr_expense",
            rows: lines.len() + excluded,
        },
        SourceRowCount {
            source: "expense_sheet",
            rows: lines.iter().filter(|line| line.sheet_id.is_some()).count(),
        },
        SourceRowCount {
            source: "account_move",
            rows: lines
                .iter()
                .filter(|line| line.posted_move_id.is_some())
                .count(),
        },
    ];
    ReportEnvelope {
        report_key: ReportKey::ExpensePostingReviewV1,
        schema_version: 1,
        scope: ReportScope {
            organization_id: 7,
            company_id: 42,
            local_date: window.local_date.to_string(),
            date_from: window.local_date.to_string(),
            date_to_exclusive: window.local_end_date.to_string(),
            timezone: window.timezone,
            window_start_utc: window.start_sql.clone(),
            window_end_utc: window.end_sql.clone(),
            cutoff_label: window.cutoff_label.clone(),
        },
        generated_at: AS_OF.into(),
        generated_by: "a".repeat(64),
        currency: ReportCurrency {
            currency_id: 978,
            minor_unit_scale: scale,
            currency_code: Some("EUR".into()),
        },
        source_watermark: SourceWatermark {
            accounting_cutoff: window.end_sql.clone(),
            window_start_utc: window.start_sql,
            window_end_utc: window.end_sql,
            cutoff_label: window.cutoff_label,
            queried_at: AS_OF.into(),
            source_rows,
        },
        caveats: CAVEATS.map(String::from).into(),
        watermark: WATERMARK.into(),
        report: build_report(lines, excluded, scale).unwrap(),
    }
}

pub(in crate::reports) fn missing() -> Envelope {
    envelope(sandbox_fixture().0, 0, SCALE)
}

pub(super) fn complete() -> Envelope {
    let mut lines = sandbox_fixture().0;
    for line in &mut lines {
        if line.state.expects_posting() {
            line.posted_move_id = Some(200 + line.expense_id);
        }
    }
    envelope(lines, 0, SCALE)
}

pub(super) fn empty() -> Envelope {
    envelope(Vec::new(), 0, SCALE)
}

pub(super) fn excluded() -> Envelope {
    envelope(sandbox_fixture().0, 2, SCALE)
}

fn posted_without_evidence(expense_id: u64, amount_minor_units: i64) -> ExpenseReviewLine {
    ExpenseReviewLine {
        expense_id,
        sheet_id: Some(100 + expense_id),
        posted_move_id: None,
        state: ExpenseState::Posted,
        amount_minor_units,
        missing_receipt: true,
        on_hold: false,
    }
}

pub(super) fn single(amount_minor_units: i64, scale: u8) -> Envelope {
    envelope(
        vec![posted_without_evidence(1, amount_minor_units)],
        0,
        scale,
    )
}

pub(super) fn capped() -> Envelope {
    let lines = (1..=51)
        .map(|id| posted_without_evidence(id, 100))
        .collect();
    envelope(lines, 0, SCALE)
}

#[test]
fn adding_posted_evidence_preserves_totals_receipt_exceptions_and_holds() {
    let before = missing().report;
    let after = complete().report;
    assert_eq!(before.total.minor_units, 19_213);
    assert_eq!(before.total.scale, 2);
    assert_eq!(before.missing_posting_count, 2);
    assert_eq!(after.missing_posting_count, 0);
    assert_eq!(after.posted_evidence_count, 3);
    assert_eq!(after.total, before.total);
    assert_eq!(after.expense_count, before.expense_count);
    assert_eq!(after.missing_receipt_count, before.missing_receipt_count);
    assert_eq!(after.hold_count, before.hold_count);
}

#[test]
fn excluded_currency_and_capped_evidence_do_not_redefine_report_totals() {
    let mixed = excluded();
    assert_eq!(mixed.source_watermark.source_rows[0].rows, 9);
    assert_eq!(mixed.report.excluded_other_currency_count, 2);
    assert_eq!(mixed.report.expense_count, 7);
    assert_eq!(mixed.report.total.minor_units, 19_213);
    let report = capped().report;
    assert_eq!(report.evidence.len(), 50);
    assert_eq!(report.evidence_omitted_count, 1);
    assert_eq!(report.expense_count, 51);
    assert_eq!(report.missing_posting_count, 51);
    assert_eq!(report.missing_receipt_count, 51);
    assert_eq!(report.total.minor_units, 5_100);
    let none = empty().report;
    assert_eq!(none.expense_count, 0);
    assert_eq!(none.total.minor_units, 0);
    assert!(none.evidence.is_empty());
}
