//! Reviewed comparison of expense workflow state and linked journal evidence.

use serde::{Deserialize, Serialize};

use crate::error::ApiError;

use super::daily_business_summary::MoneyAmount;

pub(super) const MAX_MINOR_UNITS: u64 = 9_007_199_254_740_991;
pub(super) const MAX_EVIDENCE: usize = 50;
pub(super) const MAX_CURRENCY_SCALE: u8 = 6;

pub(super) const WATERMARK: &str = "EXPENSE POSTING REVIEW";
pub(super) const CAVEATS: [&str; 4] = [
    "The month selects expense line dates. Workflow and journal statuses reflect the current source records.",
    "Amounts round each line to the company currency precision and summarize workflow states separately. Other currencies are counted and excluded from totals.",
    "Posting evidence requires a current posted journal entry linked through the expense sheet. The report does not measure reimbursement or closing ledger balances.",
    "Receipt checks apply to standard expense lines. The evidence table prioritizes exceptions and is capped at 50 rows.",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all(serialize = "snake_case", deserialize = "PascalCase"))]
pub(super) enum ExpenseState {
    Draft,
    Submitted,
    Approved,
    Posted,
    Done,
    Refused,
}

impl ExpenseState {
    pub(super) const ALL: [Self; 6] = [
        Self::Draft,
        Self::Submitted,
        Self::Approved,
        Self::Posted,
        Self::Done,
        Self::Refused,
    ];

    pub(super) const fn label(self) -> &'static str {
        match self {
            Self::Draft => "Draft",
            Self::Submitted => "Submitted",
            Self::Approved => "Approved",
            Self::Posted => "Posted",
            Self::Done => "Done",
            Self::Refused => "Refused",
        }
    }

    pub(super) const fn expects_posting(self) -> bool {
        matches!(self, Self::Posted | Self::Done)
    }
}

/// All identifiers remain in the native report owner. The equivalent reviewed
/// sandbox computation uses state, minor units and three evidence flags.
pub(super) struct ExpenseReviewLine {
    pub(super) expense_id: u64,
    pub(super) sheet_id: Option<u64>,
    pub(super) posted_move_id: Option<u64>,
    pub(super) state: ExpenseState,
    pub(super) amount_minor_units: i64,
    pub(super) missing_receipt: bool,
    pub(super) on_hold: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpensePostingReviewReportV1 {
    pub(super) expense_count: usize,
    pub(super) total: MoneyAmount,
    pub(super) states: Vec<ExpenseStateTotal>,
    pub(super) missing_receipt_count: usize,
    pub(super) hold_count: usize,
    pub(super) posted_evidence_count: usize,
    pub(super) missing_posting_count: usize,
    pub(super) excluded_other_currency_count: usize,
    pub(super) evidence: Vec<ExpenseEvidence>,
    pub(super) evidence_omitted_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExpenseStateTotal {
    pub(super) state: ExpenseState,
    pub(super) count: usize,
    pub(super) total: MoneyAmount,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExpenseEvidence {
    pub(super) expense_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) sheet_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) posted_move_id: Option<String>,
    pub(super) state: ExpenseState,
    pub(super) missing_receipt: bool,
    pub(super) on_hold: bool,
}

pub(super) fn to_minor_units(amount: f64, scale: u8) -> Result<i64, ApiError> {
    if scale > MAX_CURRENCY_SCALE {
        return Err(amount_out_of_range());
    }
    let rounded = (amount * f64::from(10_u32.pow(u32::from(scale)))).round();
    if !rounded.is_finite() || rounded.abs() > MAX_MINOR_UNITS as f64 {
        return Err(amount_out_of_range());
    }
    Ok(rounded as i64)
}

fn amount_out_of_range() -> ApiError {
    ApiError::Unprocessable("Expense amounts exceed the report's supported precision".into())
}

fn checked_total(total: i64, amount: i64) -> Result<i64, ApiError> {
    let total = total.checked_add(amount).ok_or_else(amount_out_of_range)?;
    if total.unsigned_abs() > MAX_MINOR_UNITS {
        return Err(amount_out_of_range());
    }
    Ok(total)
}

pub(super) fn build_report(
    mut lines: Vec<ExpenseReviewLine>,
    excluded_other_currency_count: usize,
    scale: u8,
) -> Result<ExpensePostingReviewReportV1, ApiError> {
    lines.sort_unstable_by_key(|line| line.expense_id);
    let mut totals = [0; ExpenseState::ALL.len()];
    let mut counts = [0; ExpenseState::ALL.len()];
    let mut total = 0;
    let mut missing_receipt_count = 0;
    let mut hold_count = 0;
    let mut posted_evidence_count = 0;
    let mut missing_posting_count = 0;
    for line in &lines {
        let state = line.state as usize;
        total = checked_total(total, line.amount_minor_units)?;
        totals[state] = checked_total(totals[state], line.amount_minor_units)?;
        counts[state] += 1;
        missing_receipt_count += usize::from(line.missing_receipt);
        hold_count += usize::from(line.on_hold);
        posted_evidence_count += usize::from(line.posted_move_id.is_some());
        missing_posting_count += usize::from(missing_posting(line));
    }
    let money = |minor_units| MoneyAmount { minor_units, scale };
    let states = ExpenseState::ALL
        .into_iter()
        .zip(counts)
        .zip(totals)
        .map(|((state, count), total)| ExpenseStateTotal {
            state,
            count,
            total: money(total),
        })
        .collect();
    let expense_count = lines.len();
    let evidence_omitted_count = expense_count.saturating_sub(MAX_EVIDENCE);
    lines.sort_unstable_by_key(|line| {
        (
            !(line.missing_receipt || line.on_hold || missing_posting(line)),
            line.expense_id,
        )
    });
    let evidence = lines
        .into_iter()
        .take(MAX_EVIDENCE)
        .map(|line| ExpenseEvidence {
            expense_id: line.expense_id.to_string(),
            sheet_id: line.sheet_id.map(|id| id.to_string()),
            posted_move_id: line.posted_move_id.map(|id| id.to_string()),
            state: line.state,
            missing_receipt: line.missing_receipt,
            on_hold: line.on_hold,
        })
        .collect();
    Ok(ExpensePostingReviewReportV1 {
        expense_count,
        total: money(total),
        states,
        missing_receipt_count,
        hold_count,
        posted_evidence_count,
        missing_posting_count,
        excluded_other_currency_count,
        evidence,
        evidence_omitted_count,
    })
}

fn missing_posting(line: &ExpenseReviewLine) -> bool {
    line.state.expects_posting() && line.posted_move_id.is_none()
}

/// Shared native and symbolic test inputs for the pinned QuickJS computation.
#[cfg(test)]
pub(super) fn sandbox_fixture() -> (Vec<ExpenseReviewLine>, serde_json::Value) {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../sandbox-controller/test/fixtures/expense-posting-review-v1.json"
    )))
    .unwrap();
    let lines = fixture["rows"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(index, row)| {
            let expense_id = (index as u64) + 1;
            ExpenseReviewLine {
                expense_id,
                sheet_id: Some(100 + expense_id),
                posted_move_id: row["postedEntry"]
                    .as_bool()
                    .unwrap()
                    .then_some(200 + expense_id),
                state: ExpenseState::ALL
                    .into_iter()
                    .find(|state| {
                        row["state"]
                            .as_str()
                            .is_some_and(|kind| state.label().eq_ignore_ascii_case(kind))
                    })
                    .unwrap(),
                amount_minor_units: row["amountMinorUnits"].as_i64().unwrap(),
                missing_receipt: row["missingReceipt"].as_bool().unwrap(),
                on_hold: row["onHold"].as_bool().unwrap(),
            }
        })
        .collect();
    (lines, fixture["report"].clone())
}

/// Project just the aggregate schema emitted by the reviewed QuickJS program.
#[cfg(test)]
pub(super) fn sandbox_report(report: &ExpensePostingReviewReportV1) -> serde_json::Value {
    let states = report
        .states
        .iter()
        .map(|state| {
            serde_json::json!({
                "state": state.state,
                "count": state.count,
                "amountMinorUnits": state.total.minor_units
            })
        })
        .collect::<Vec<_>>();
    serde_json::json!({
        "expenseCount": report.expense_count,
        "totalMinorUnits": report.total.minor_units,
        "states": states,
        "missingReceiptCount": report.missing_receipt_count,
        "holdCount": report.hold_count,
        "postedEvidenceCount": report.posted_evidence_count,
        "missingPostingCount": report.missing_posting_count
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expense_totals_and_linked_evidence_count_independent_business_facts() {
        let report = build_report(
            vec![
                ExpenseReviewLine {
                    expense_id: u64::MAX,
                    sheet_id: Some(5),
                    posted_move_id: Some(7),
                    state: ExpenseState::Posted,
                    amount_minor_units: 1_234,
                    missing_receipt: false,
                    on_hold: false,
                },
                ExpenseReviewLine {
                    expense_id: 4,
                    sheet_id: Some(6),
                    posted_move_id: None,
                    state: ExpenseState::Done,
                    amount_minor_units: -124,
                    missing_receipt: true,
                    on_hold: true,
                },
            ],
            1,
            2,
        )
        .unwrap();
        let value = serde_json::to_value(report).unwrap();
        assert_eq!(value["total"]["minorUnits"], 1110);
        assert_eq!(value["states"][3]["state"], "posted");
        assert_eq!(value["states"][3]["total"]["minorUnits"], 1234);
        assert_eq!(value["postedEvidenceCount"], 1);
        assert_eq!(value["missingPostingCount"], 1);
        assert_eq!(value["excludedOtherCurrencyCount"], 1);
        assert_eq!(value["missingReceiptCount"], 1);
        assert_eq!(value["holdCount"], 1);
        assert_eq!(value["evidence"][0]["expenseId"], "4");
        assert!(value["evidence"][0].get("postedMoveId").is_none());
        assert_eq!(value["evidence"][1]["expenseId"], u64::MAX.to_string());
        assert_eq!(value["evidence"][1]["postedMoveId"], "7");
    }

    #[test]
    fn precision_and_aggregate_overflow_are_withheld() {
        assert_eq!(to_minor_units(-0.125, 2).unwrap(), -13);
        assert_eq!(to_minor_units(289.6, 0).unwrap(), 290);
        assert_eq!(to_minor_units(12.345, 3).unwrap(), 12_345);
        assert!(to_minor_units(f64::NAN, 2).is_err());
        assert!(to_minor_units(1.0, 7).is_err());
        assert!(to_minor_units(100_000_000_000_000.0, 2).is_err());
        assert!(checked_total(MAX_MINOR_UNITS as i64, 1).is_err());
    }

    #[test]
    fn calculation_matches_the_reviewed_sandbox_fixture() {
        let (lines, expected) = sandbox_fixture();
        let report = build_report(lines, 0, 3).unwrap();
        assert_eq!(sandbox_report(&report), expected);
        assert_eq!(report.total.scale, 3);
    }
}
