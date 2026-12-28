//! Deterministic Finance acceptance verification suite for
//! `expense_posting_review_v1` and `monthly_expense_review_v1`.
//!
//! Covers every semantic rule documented in
//! `docs/plans/symbolic-expense-finance-acceptance.md` so Finance reviewers can
//! reconcile hand-calculable synthetic months, singular/plural wording,
//! evidence prioritization and capping, DST month cutoffs, and precision
//! fail-closed guards prior to pilot sign-off.

use chrono::{DateTime, NaiveDate, Utc};
use serde_json::{json, Value};

use crate::{
    error::ApiError,
    reports::{
        common::{
            ReportCurrency, ReportEnvelope, ReportKey, ReportScope, SourceRowCount, SourceWatermark,
        },
        daily_business_summary::MoneyAmount,
        expense_posting::{
            build_report, to_minor_units, ExpensePostingReviewReportV1, ExpenseReviewLine,
            ExpenseState, CAVEATS, MAX_CURRENCY_SCALE, MAX_EVIDENCE, MAX_MINOR_UNITS, WATERMARK,
        },
        timezone::month_window,
    },
};

use super::{
    binding::{bind, BindError},
    compiler::{compile, Block, CompiledDesign},
    fixtures,
};

const EUR_CURRENCY_ID: u64 = 978;
const AS_OF_RFC3339: &str = "2026-04-03T08:30:00.000Z";

const ALL_PERMUTATIONS: [[Block; 3]; 6] = [
    [Block::Posting, Block::CountAndTotal, Block::Receipts],
    [Block::Posting, Block::Receipts, Block::CountAndTotal],
    [Block::CountAndTotal, Block::Posting, Block::Receipts],
    [Block::CountAndTotal, Block::Receipts, Block::Posting],
    [Block::Receipts, Block::Posting, Block::CountAndTotal],
    [Block::Receipts, Block::CountAndTotal, Block::Posting],
];

fn line(
    expense_id: u64,
    sheet_id: Option<u64>,
    posted_move_id: Option<u64>,
    state: ExpenseState,
    amount_minor_units: i64,
    missing_receipt: bool,
    on_hold: bool,
) -> ExpenseReviewLine {
    ExpenseReviewLine {
        expense_id,
        sheet_id,
        posted_move_id,
        state,
        amount_minor_units,
        missing_receipt,
        on_hold,
    }
}

fn block_json(block: Block) -> Value {
    match block {
        Block::Posting => json!({
            "kind": "when",
            "test": { "op": "positive", "slot": "y3" },
            "then": { "phrase": "missing_posting_count", "args": ["y3"] },
            "otherwise": { "phrase": "no_missing_posting", "args": [] }
        }),
        Block::CountAndTotal => json!({
            "kind": "fact",
            "phrase": "expense_count_and_total",
            "args": ["y1", "y2"]
        }),
        Block::Receipts => json!({
            "kind": "fact",
            "phrase": "missing_receipt_count",
            "args": ["y4"]
        }),
    }
}

fn compile_permutation(order: [Block; 3]) -> CompiledDesign {
    let proposal = json!({
        "schemaVersion": 1,
        "design": "monthly_expense_review_v1",
        "blocks": order.map(block_json),
    });
    let bytes = serde_json::to_vec(&proposal).expect("serialize symbolic proposal");
    let design = compile(&bytes).expect("compile valid block permutation");
    assert_eq!(design.blocks(), &order);
    design
}

fn parse_utc(timestamp: &str) -> DateTime<Utc> {
    DateTime::parse_from_rfc3339(timestamp)
        .expect("valid RFC 3339 timestamp")
        .with_timezone(&Utc)
}

fn in_half_open_window(instant: DateTime<Utc>, start: DateTime<Utc>, end: DateTime<Utc>) -> bool {
    let micros = instant.timestamp_micros();
    start.timestamp_micros() <= micros && micros < end.timestamp_micros()
}

fn envelope_for_window(
    lines: Vec<ExpenseReviewLine>,
    excluded_other_currency: usize,
    scale: u8,
    date: NaiveDate,
    timezone: &str,
) -> ReportEnvelope<ExpensePostingReviewReportV1> {
    let window = month_window(date, timezone).expect("valid report month window");
    let source_rows = vec![
        SourceRowCount {
            source: "hr_expense",
            rows: lines.len() + excluded_other_currency,
        },
        SourceRowCount {
            source: "expense_sheet",
            rows: lines.iter().filter(|row| row.sheet_id.is_some()).count(),
        },
        SourceRowCount {
            source: "account_move",
            rows: lines
                .iter()
                .filter(|row| row.posted_move_id.is_some())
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
        generated_at: AS_OF_RFC3339.into(),
        generated_by: "a".repeat(64),
        currency: ReportCurrency {
            currency_id: EUR_CURRENCY_ID,
            minor_unit_scale: scale,
            currency_code: Some("EUR".into()),
        },
        source_watermark: SourceWatermark {
            accounting_cutoff: window.end_sql.clone(),
            window_start_utc: window.start_sql,
            window_end_utc: window.end_sql,
            cutoff_label: window.cutoff_label,
            queried_at: AS_OF_RFC3339.into(),
            source_rows,
        },
        caveats: CAVEATS.map(String::from).into(),
        watermark: WATERMARK.into(),
        report: build_report(lines, excluded_other_currency, scale).expect("valid report"),
    }
}

#[test]
fn canonical_multi_scenario_synthetic_month_reconciles_all_finance_rules() {
    // Verify per-line round-half-away-from-zero versus sum-then-round before seeding lines.
    let rounded_ten_005 = to_minor_units(10.005, 2).expect("round 10.005");
    assert_eq!(rounded_ten_005, 1_001);
    assert_eq!(
        rounded_ten_005 + rounded_ten_005,
        2_002,
        "per-line rounding of two 10.005 lines must sum to 20.02"
    );
    assert_eq!(
        to_minor_units(10.005 + 10.005, 2).expect("sum then round"),
        2_001,
        "sum-then-round would have produced 20.01"
    );
    assert_eq!(to_minor_units(10.125, 2).expect("dyadic +half"), 1_013);
    assert_eq!(to_minor_units(-0.125, 2).expect("dyadic -half"), -13);

    let minor = |amount: f64| to_minor_units(amount, 2).expect("valid EUR line amount");

    // 10 included company-currency lines covering all 6 workflow states,
    // per-line rounding, negative credit adjustment, posted vs missing posting,
    // non-posting states without moves, on-hold inclusion, and missing receipts.
    let lines = vec![
        // Draft: two 10.005 lines => 10.01 + 10.01 = 20.02 (line 101 missing receipt)
        line(
            101,
            None,
            None,
            ExpenseState::Draft,
            minor(10.005),
            true,
            false,
        ),
        line(
            102,
            None,
            None,
            ExpenseState::Draft,
            minor(10.005),
            false,
            false,
        ),
        // Submitted: 45.00, on hold, no posted move (does not increment missingPostingCount)
        line(
            103,
            Some(501),
            None,
            ExpenseState::Submitted,
            minor(45.00),
            false,
            true,
        ),
        // Approved: 80.00, missing receipt, no posted move (does not increment missingPostingCount)
        line(
            104,
            Some(502),
            None,
            ExpenseState::Approved,
            minor(80.00),
            true,
            false,
        ),
        // Posted: 250.00 with linked posted account_move (postedEvidenceCount += 1)
        line(
            105,
            Some(503),
            Some(901),
            ExpenseState::Posted,
            minor(250.00),
            false,
            false,
        ),
        // Posted: 60.00 without linked posted account_move (missingPostingCount += 1)
        line(
            106,
            Some(504),
            None,
            ExpenseState::Posted,
            minor(60.00),
            false,
            false,
        ),
        // Done: 120.50 with linked posted account_move (postedEvidenceCount += 1)
        line(
            107,
            Some(505),
            Some(902),
            ExpenseState::Done,
            minor(120.50),
            false,
            false,
        ),
        // Done: 35.00 without linked posted account_move (missingPostingCount += 1) + on hold
        line(
            108,
            Some(506),
            None,
            ExpenseState::Done,
            minor(35.00),
            false,
            true,
        ),
        // Done: -12.35 credit adjustment with linked posted account_move (postedEvidenceCount += 1)
        line(
            109,
            Some(507),
            Some(903),
            ExpenseState::Done,
            minor(-12.35),
            false,
            false,
        ),
        // Refused: 15.00 without posted move (does not increment missingPostingCount)
        line(
            110,
            Some(508),
            None,
            ExpenseState::Refused,
            minor(15.00),
            false,
            false,
        ),
    ];

    // Plus 2 excluded foreign-currency lines (never enter expenseCount, total, or state subtotals).
    let source = fixtures::envelope(lines, 2, 2);
    let report = &source.report;

    assert_eq!(report.expense_count, 10);
    assert_eq!(
        report.total,
        MoneyAmount {
            minor_units: 61_317,
            scale: 2,
        }
    );

    let state_totals: Vec<(ExpenseState, usize, i64)> = report
        .states
        .iter()
        .map(|bucket| (bucket.state, bucket.count, bucket.total.minor_units))
        .collect();
    assert_eq!(
        state_totals,
        vec![
            (ExpenseState::Draft, 2, 2_002),
            (ExpenseState::Submitted, 1, 4_500),
            (ExpenseState::Approved, 1, 8_000),
            (ExpenseState::Posted, 2, 31_000),
            (ExpenseState::Done, 3, 14_315),
            (ExpenseState::Refused, 1, 1_500),
        ]
    );
    assert_eq!(report.posted_evidence_count, 3);
    assert_eq!(report.missing_posting_count, 2);
    assert_eq!(report.hold_count, 2);
    assert_eq!(report.missing_receipt_count, 2);
    assert_eq!(report.excluded_other_currency_count, 2);
    assert_eq!(report.evidence_omitted_count, 0);

    // Source coverage includes the 2 excluded foreign-currency rows in hr_expense.
    assert_eq!(source.source_watermark.source_rows[0].rows, 12);
    assert_eq!(source.source_watermark.source_rows[1].rows, 8);
    assert_eq!(source.source_watermark.source_rows[2].rows, 3);

    // Exceptions sort ahead of clean rows, each group ascending by expenseId.
    let evidence_ids: Vec<&str> = report
        .evidence
        .iter()
        .map(|row| row.expense_id.as_str())
        .collect();
    assert_eq!(
        evidence_ids,
        vec!["101", "103", "104", "106", "108", "102", "105", "107", "109", "110"]
    );

    let design = compile(fixtures::PROPOSAL).expect("compile default proposal");
    let bound = bind(&design, &source).expect("bind canonical Finance month");
    assert_eq!(
        bound.summary(),
        "2 expenses lack posting evidence. 10 expense lines total 613.17. 2 lines lack receipts."
    );
    assert_eq!(bound.source().watermark, WATERMARK);
    assert_eq!(bound.source().caveats, CAVEATS);

    let preview = serde_json::to_value(bound.preview_context()).expect("serialize preview context");
    assert_eq!(preview["watermark"], WATERMARK);
    assert_eq!(preview["caveats"], json!(CAVEATS));
    assert_eq!(preview["report"]["holdCount"], 2);
    assert_eq!(preview["report"]["postedEvidenceCount"], 3);
    assert_eq!(preview["report"]["excludedOtherCurrencyCount"], 2);
    assert_eq!(preview["report"]["evidenceOmittedCount"], 0);
    assert!(preview["report"].get("evidence").is_none());
}

#[test]
fn zero_included_lines_with_foreign_currency_exclusions_preserves_notice_and_caveats() {
    let source = fixtures::envelope(Vec::new(), 3, 2);
    let report = &source.report;

    assert_eq!(report.expense_count, 0);
    assert_eq!(
        report.total,
        MoneyAmount {
            minor_units: 0,
            scale: 2,
        }
    );
    assert!(report
        .states
        .iter()
        .all(|bucket| bucket.count == 0 && bucket.total.minor_units == 0));
    assert_eq!(report.excluded_other_currency_count, 3);
    assert_eq!(report.missing_posting_count, 0);
    assert_eq!(report.posted_evidence_count, 0);
    assert_eq!(report.missing_receipt_count, 0);
    assert_eq!(report.hold_count, 0);
    assert_eq!(report.evidence_omitted_count, 0);
    assert!(report.evidence.is_empty());
    assert_eq!(source.source_watermark.source_rows[0].rows, 3);
    assert_eq!(source.source_watermark.source_rows[1].rows, 0);
    assert_eq!(source.source_watermark.source_rows[2].rows, 0);

    for order in ALL_PERMUTATIONS {
        let design = compile_permutation(order);
        let bound = bind(&design, &source).expect("bind zero-included period");
        assert_eq!(
            bound.summary(),
            "No included expense lines for this period."
        );
        assert_eq!(bound.source().watermark, WATERMARK);
        assert_eq!(bound.source().caveats, CAVEATS);
        let preview =
            serde_json::to_value(bound.preview_context()).expect("serialize preview context");
        assert_eq!(preview["report"]["excludedOtherCurrencyCount"], 3);
        assert_eq!(preview["caveats"], json!(CAVEATS));
    }
}

#[test]
fn singular_plural_wording_matrix_and_all_six_block_permutations() {
    let default_design = compile(fixtures::PROPOSAL).expect("compile default proposal");

    // 0 missing postings (posted with move), 1 expense line, 0 missing receipts.
    let one_clean_posted = fixtures::envelope(
        vec![line(
            1,
            Some(101),
            Some(201),
            ExpenseState::Posted,
            4_250,
            false,
            false,
        )],
        0,
        2,
    );
    assert_eq!(
        bind(&default_design, &one_clean_posted)
            .expect("bind 0/1/0 posted")
            .summary(),
        "No posting evidence is missing. 1 expense line totals 42.50. 0 lines lack receipts."
    );

    // 0 missing postings (draft without move does not expect posting), 1 line, 0 missing receipts.
    let one_draft = fixtures::envelope(
        vec![line(
            2,
            None,
            None,
            ExpenseState::Draft,
            1_800,
            false,
            false,
        )],
        0,
        2,
    );
    assert_eq!(
        bind(&default_design, &one_draft)
            .expect("bind 0/1/0 draft")
            .summary(),
        "No posting evidence is missing. 1 expense line totals 18.00. 0 lines lack receipts."
    );

    // 1 missing posting, 1 expense line with negative credit total, 1 missing receipt.
    let one_credit_exception = fixtures::envelope(
        vec![line(
            3,
            Some(103),
            None,
            ExpenseState::Posted,
            -5,
            true,
            false,
        )],
        0,
        2,
    );
    assert_eq!(
        bind(&default_design, &one_credit_exception)
            .expect("bind 1/1/1 credit")
            .summary(),
        "1 expense lacks posting evidence. 1 expense line totals -0.05. 1 line lacks a receipt."
    );

    // 0 missing postings (Draft + Approved), 2 expense lines, 1 missing receipt.
    let two_non_posting = fixtures::envelope(
        vec![
            line(4, None, None, ExpenseState::Draft, 4_900, true, false),
            line(
                5,
                Some(105),
                None,
                ExpenseState::Approved,
                5_000,
                false,
                false,
            ),
        ],
        0,
        2,
    );
    assert_eq!(
        bind(&default_design, &two_non_posting)
            .expect("bind 0/2/1")
            .summary(),
        "No posting evidence is missing. 2 expense lines total 99.00. 1 line lacks a receipt."
    );

    // 2 missing postings, 3 expense lines, 2 missing receipts.
    let plural_all = fixtures::envelope(
        vec![
            line(6, Some(106), None, ExpenseState::Posted, 5_000, true, false),
            line(7, Some(107), None, ExpenseState::Done, 4_345, true, false),
            line(
                8,
                Some(108),
                Some(208),
                ExpenseState::Posted,
                3_000,
                false,
                false,
            ),
        ],
        0,
        2,
    );
    assert_eq!(
        bind(&default_design, &plural_all)
            .expect("bind 2/3/2")
            .summary(),
        "2 expenses lack posting evidence. 3 expense lines total 123.45. 2 lines lack receipts."
    );

    // All 3! = 6 valid block permutations bind identically without altering values or caveats.
    let perm_source = fixtures::envelope(
        vec![
            line(
                11,
                Some(111),
                None,
                ExpenseState::Posted,
                5_000,
                true,
                false,
            ),
            line(
                12,
                Some(112),
                Some(212),
                ExpenseState::Posted,
                4_345,
                true,
                false,
            ),
            line(
                13,
                Some(113),
                Some(213),
                ExpenseState::Done,
                3_000,
                false,
                true,
            ),
        ],
        1,
        2,
    );
    let expected_summaries = [
        (
            [Block::Posting, Block::CountAndTotal, Block::Receipts],
            "1 expense lacks posting evidence. 3 expense lines total 123.45. 2 lines lack receipts.",
        ),
        (
            [Block::Posting, Block::Receipts, Block::CountAndTotal],
            "1 expense lacks posting evidence. 2 lines lack receipts. 3 expense lines total 123.45.",
        ),
        (
            [Block::CountAndTotal, Block::Posting, Block::Receipts],
            "3 expense lines total 123.45. 1 expense lacks posting evidence. 2 lines lack receipts.",
        ),
        (
            [Block::CountAndTotal, Block::Receipts, Block::Posting],
            "3 expense lines total 123.45. 2 lines lack receipts. 1 expense lacks posting evidence.",
        ),
        (
            [Block::Receipts, Block::Posting, Block::CountAndTotal],
            "2 lines lack receipts. 1 expense lacks posting evidence. 3 expense lines total 123.45.",
        ),
        (
            [Block::Receipts, Block::CountAndTotal, Block::Posting],
            "2 lines lack receipts. 3 expense lines total 123.45. 1 expense lacks posting evidence.",
        ),
    ];

    for (order, expected_summary) in expected_summaries {
        let design = compile_permutation(order);
        let bound = bind(&design, &perm_source).expect("bind valid block permutation");
        assert_eq!(bound.summary(), expected_summary);
        let report = &bound.source().report;
        assert_eq!(report.expense_count, 3);
        assert_eq!(
            report.total,
            MoneyAmount {
                minor_units: 12_345,
                scale: 2,
            }
        );
        assert_eq!(report.missing_posting_count, 1);
        assert_eq!(report.missing_receipt_count, 2);
        assert_eq!(report.hold_count, 1);
        assert_eq!(report.posted_evidence_count, 2);
        assert_eq!(report.excluded_other_currency_count, 1);
        assert_eq!(bound.source().watermark, WATERMARK);
        assert_eq!(bound.source().caveats, CAVEATS);
    }
}

#[test]
fn evidence_cap_prioritizes_all_exceptions_ahead_of_clean_rows_without_altering_totals() {
    let mut lines = Vec::with_capacity(55);
    // 50 clean posted lines at low expense IDs (1..=50), 10.00 each => 500.00.
    for id in 1..=50_u64 {
        lines.push(line(
            id,
            Some(1_000 + id),
            Some(2_000 + id),
            ExpenseState::Posted,
            1_000,
            false,
            false,
        ));
    }
    // 5 exception lines at high expense IDs (51..=55), 20.00 each => 100.00.
    lines.push(line(
        51,
        Some(1_051),
        Some(2_051),
        ExpenseState::Posted,
        2_000,
        true,
        false,
    ));
    lines.push(line(
        52,
        Some(1_052),
        None,
        ExpenseState::Submitted,
        2_000,
        false,
        true,
    ));
    lines.push(line(
        53,
        Some(1_053),
        None,
        ExpenseState::Posted,
        2_000,
        false,
        false,
    ));
    lines.push(line(
        54,
        Some(1_054),
        None,
        ExpenseState::Done,
        2_000,
        false,
        false,
    ));
    lines.push(line(
        55,
        Some(1_055),
        None,
        ExpenseState::Posted,
        2_000,
        true,
        true,
    ));

    let source = fixtures::envelope(lines, 0, 2);
    let report = &source.report;

    assert_eq!(report.expense_count, 55);
    assert_eq!(
        report.total,
        MoneyAmount {
            minor_units: 60_000,
            scale: 2,
        }
    );
    assert_eq!(report.posted_evidence_count, 51);
    assert_eq!(report.missing_posting_count, 3);
    assert_eq!(report.missing_receipt_count, 2);
    assert_eq!(report.hold_count, 2);
    assert_eq!(report.evidence.len(), MAX_EVIDENCE);
    assert_eq!(report.evidence_omitted_count, 5);

    // All 5 high-ID exception lines MUST occupy slots 0..5, ordered by expenseId.
    let first_five: Vec<&str> = report
        .evidence
        .iter()
        .take(5)
        .map(|row| row.expense_id.as_str())
        .collect();
    assert_eq!(first_five, vec!["51", "52", "53", "54", "55"]);

    // Remaining 45 slots hold clean lines 1..=45; clean lines 46..=50 are omitted.
    let remaining: Vec<String> = report
        .evidence
        .iter()
        .skip(5)
        .map(|row| row.expense_id.clone())
        .collect();
    let expected_remaining: Vec<String> = (1..=45_u64).map(|id| id.to_string()).collect();
    assert_eq!(remaining, expected_remaining);
    for omitted_id in ["46", "47", "48", "49", "50"] {
        assert!(!report
            .evidence
            .iter()
            .any(|row| row.expense_id == omitted_id));
    }

    let design = compile(fixtures::PROPOSAL).expect("compile default proposal");
    let bound = bind(&design, &source).expect("bind 55-line capped month");
    assert_eq!(
        bound.summary(),
        "3 expenses lack posting evidence. 55 expense lines total 600.00. 2 lines lack receipts."
    );
}

#[test]
fn dst_spring_forward_month_window_enforces_exact_utc_cutoff_boundaries() {
    let march_2026 = NaiveDate::from_ymd_opt(2026, 3, 15).expect("valid calendar date");
    let window = month_window(march_2026, "Europe/Paris").expect("Paris March 2026 window");

    // Europe/Paris springs forward on 2026-03-29 (CET +01:00 -> CEST +02:00):
    // [2026-03-01 00:00:00+01:00, 2026-04-01 00:00:00+02:00) == 743 hours.
    assert_eq!(window.local_date.to_string(), "2026-03-01");
    assert_eq!(window.local_end_date.to_string(), "2026-04-01");
    assert_eq!(window.start_sql, "2026-02-28T23:00:00Z");
    assert_eq!(window.end_sql, "2026-03-31T22:00:00Z");
    assert_eq!(
        window.cutoff_label,
        "2026-03 Europe/Paris local month [2026-02-28T23:00:00Z, 2026-03-31T22:00:00Z) UTC"
    );
    assert_eq!(
        window.window_end_utc.timestamp() - window.window_start_utc.timestamp(),
        743 * 3_600
    );

    // Exact half-open [start, end) membership checks across both boundaries.
    assert!(!in_half_open_window(
        parse_utc("2026-02-28T22:59:59Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));
    assert!(in_half_open_window(
        parse_utc("2026-02-28T23:00:00Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));
    assert!(in_half_open_window(
        parse_utc("2026-02-28T23:30:00Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));
    assert!(in_half_open_window(
        parse_utc("2026-03-31T21:59:59Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));
    assert!(!in_half_open_window(
        parse_utc("2026-03-31T22:00:00Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));
    assert!(!in_half_open_window(
        parse_utc("2026-03-31T22:30:00Z"),
        window.window_start_utc,
        window.window_end_utc,
    ));

    // Candidate expense lines straddling both DST-shifted month boundaries.
    let candidates = [
        (
            "2026-02-28T23:30:00Z", // March 1 00:30 Paris (CET) => INCLUDED
            line(
                1,
                Some(101),
                Some(201),
                ExpenseState::Posted,
                10_000,
                false,
                false,
            ),
        ),
        (
            "2026-03-31T22:30:00Z", // April 1 00:30 Paris (CEST) => EXCLUDED
            line(
                2,
                Some(102),
                None,
                ExpenseState::Posted,
                25_000,
                true,
                false,
            ),
        ),
    ];
    let included: Vec<ExpenseReviewLine> = candidates
        .into_iter()
        .filter(|(ts, _)| {
            in_half_open_window(
                parse_utc(ts),
                window.window_start_utc,
                window.window_end_utc,
            )
        })
        .map(|(_, row)| row)
        .collect();
    assert_eq!(included.len(), 1);
    assert_eq!(included[0].expense_id, 1);

    let source = envelope_for_window(included, 0, 2, march_2026, "Europe/Paris");
    assert_eq!(source.scope.window_start_utc, "2026-02-28T23:00:00Z");
    assert_eq!(source.scope.window_end_utc, "2026-03-31T22:00:00Z");

    let design = compile(fixtures::PROPOSAL).expect("compile default proposal");
    let bound = bind(&design, &source).expect("bind DST-aligned March 2026 report");
    assert_eq!(
        bound.summary(),
        "No posting evidence is missing. 1 expense line totals 100.00. 0 lines lack receipts."
    );

    // A naive non-DST end boundary (23:00Z instead of 22:00Z) fails closed at binding.
    let mut non_dst = source;
    non_dst.scope.window_end_utc = "2026-03-31T23:00:00Z".into();
    non_dst.source_watermark.window_end_utc = "2026-03-31T23:00:00Z".into();
    non_dst.source_watermark.accounting_cutoff = "2026-03-31T23:00:00Z".into();
    assert_eq!(
        bind(&design, &non_dst).err(),
        Some(BindError::IncompleteSource)
    );
}

#[test]
fn precision_overflow_and_invalid_scale_fail_closed() {
    let max_safe = MAX_MINOR_UNITS as i64;

    // Exact MAX_MINOR_UNITS succeeds; exceeding it or using non-finite/overscaled values fails closed.
    assert_eq!(
        to_minor_units(9_007_199_254_740_991.0, 0).expect("exact MAX_MINOR_UNITS"),
        max_safe
    );
    assert!(matches!(
        to_minor_units(90_071_992_547_409.92, 2),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        to_minor_units(-90_071_992_547_409.92, 2),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        to_minor_units(f64::NAN, 2),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        to_minor_units(f64::INFINITY, 2),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        to_minor_units(f64::NEG_INFINITY, 2),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        to_minor_units(1.0, MAX_CURRENCY_SCALE + 1),
        Err(ApiError::Unprocessable(_))
    ));

    // Running total overflow across individually valid lines (positive and negative).
    assert!(matches!(
        build_report(
            vec![
                line(
                    1,
                    Some(101),
                    Some(201),
                    ExpenseState::Posted,
                    max_safe,
                    false,
                    false
                ),
                line(2, None, None, ExpenseState::Draft, 1, false, false),
            ],
            0,
            2,
        ),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        build_report(
            vec![
                line(
                    1,
                    Some(101),
                    Some(201),
                    ExpenseState::Posted,
                    -max_safe,
                    false,
                    false
                ),
                line(2, None, None, ExpenseState::Draft, -1, false, false),
            ],
            0,
            2,
        ),
        Err(ApiError::Unprocessable(_))
    ));

    // Per-state subtotal overflow fails closed even when the grand total stays within MAX_MINOR_UNITS.
    assert!(matches!(
        build_report(
            vec![
                line(1, None, None, ExpenseState::Draft, max_safe, false, false),
                line(
                    2,
                    Some(102),
                    Some(202),
                    ExpenseState::Posted,
                    -10,
                    false,
                    false
                ),
                line(3, None, None, ExpenseState::Draft, 1, false, false),
            ],
            0,
            2,
        ),
        Err(ApiError::Unprocessable(_))
    ));

    // Defense-in-depth: binder rejects any envelope whose total exceeds MAX_MINOR_UNITS.
    let design = compile(fixtures::PROPOSAL).expect("compile default proposal");
    let mut overflow_envelope = fixtures::single(max_safe, 2);
    assert!(bind(&design, &overflow_envelope).is_ok());
    overflow_envelope.report.total.minor_units = max_safe + 1;
    overflow_envelope
        .report
        .states
        .iter_mut()
        .find(|bucket| bucket.state == ExpenseState::Posted)
        .expect("posted state bucket")
        .total
        .minor_units = max_safe + 1;
    assert_eq!(
        bind(&design, &overflow_envelope).err(),
        Some(BindError::InvalidCurrency)
    );
}
