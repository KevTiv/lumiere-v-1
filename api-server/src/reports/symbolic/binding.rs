//! Bind an approved layout to one private, already authorized report observation.
//! The caller remains responsible for authorization at preview and release.

use std::collections::{BTreeMap, BTreeSet};

use crate::reports::{
    common::{ReportCurrency, ReportEnvelope, ReportKey, ReportScope, SourceWatermark},
    expense_posting::{
        ExpenseEvidence, ExpensePostingReviewReportV1, ExpenseState, CAVEATS, MAX_CURRENCY_SCALE,
        MAX_EVIDENCE, MAX_MINOR_UNITS, WATERMARK,
    },
    render::format_money,
    timezone::month_window,
};

use super::compiler::{Block, CompiledDesign};

const MAX_SUMMARY_BYTES: usize = 64 * 1024;
type ExpenseReport = ReportEnvelope<ExpensePostingReviewReportV1>;

/// Safe internal failure categories. Errors never contain values or selected clauses.
#[derive(Debug, PartialEq, Eq)]
pub(in crate::reports) enum BindError {
    UnsupportedReport,
    InvalidCurrency,
    IncompleteSource,
    OutputTooLarge,
}

/// The summary and the mandatory report context share the same lifetime and
/// disclosure boundary. Deliberately neither serializable nor debug-printable.
pub(crate) struct PrivateBinding<'a> {
    source: &'a ExpenseReport,
    summary: String,
}

impl PrivateBinding<'_> {
    /// Plain text for the private recipient, displayed with the report currency.
    pub(crate) fn summary(&self) -> &str {
        &self.summary
    }

    /// Always present the original scope, coverage, caveats and evidence alongside the summary.
    pub(crate) fn source(&self) -> &ExpenseReport {
        self.source
    }

    /// Only the context displayed beside the signed-in summary. Keep row IDs,
    /// the itemized evidence and the state ledger on the protected PDF path.
    pub(crate) fn preview_context(&self) -> impl serde::Serialize + '_ {
        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Indicators {
            hold_count: usize,
            posted_evidence_count: usize,
            excluded_other_currency_count: usize,
            evidence_omitted_count: usize,
        }

        #[derive(serde::Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Context<'a> {
            report_key: ReportKey,
            schema_version: u16,
            scope: &'a ReportScope,
            generated_at: &'a str,
            generated_by: &'a str,
            currency: &'a ReportCurrency,
            source_watermark: &'a SourceWatermark,
            caveats: &'a [String],
            watermark: &'a str,
            report: Indicators,
        }

        let s = self.source;
        Context {
            report_key: s.report_key,
            schema_version: s.schema_version,
            scope: &s.scope,
            generated_at: &s.generated_at,
            generated_by: &s.generated_by,
            currency: &s.currency,
            source_watermark: &s.source_watermark,
            caveats: &s.caveats,
            watermark: &s.watermark,
            report: Indicators {
                hold_count: s.report.hold_count,
                posted_evidence_count: s.report.posted_evidence_count,
                excluded_other_currency_count: s.report.excluded_other_currency_count,
                evidence_omitted_count: s.report.evidence_omitted_count,
            },
        }
    }
}

/// Validate before selecting either branch. Zero missing postings is a fact
/// only for a complete observation with included expenses.
pub(in crate::reports) fn bind<'a>(
    design: &CompiledDesign,
    source: &'a ExpenseReport,
) -> Result<PrivateBinding<'a>, BindError> {
    validate_source(source)?;
    let report = &source.report;
    let mut summary = String::new();
    if report.expense_count == 0 {
        summary.push_str("No included expense lines for this period.");
    } else {
        for block in design.blocks() {
            if !summary.is_empty() {
                summary.push(' ');
            }
            summary.push_str(&phrase(*block, report));
            if summary.len() > MAX_SUMMARY_BYTES {
                return Err(BindError::OutputTooLarge);
            }
        }
    }
    Ok(PrivateBinding { source, summary })
}

fn phrase(block: Block, report: &ExpensePostingReviewReportV1) -> String {
    match block {
        Block::Posting => match report.missing_posting_count {
            0 => "No posting evidence is missing.".into(),
            1 => "1 expense lacks posting evidence.".into(),
            count => format!("{count} expenses lack posting evidence."),
        },
        Block::CountAndTotal => {
            let total = format_money(&report.total);
            match report.expense_count {
                1 => format!("1 expense line totals {total}."),
                count => format!("{count} expense lines total {total}."),
            }
        }
        Block::Receipts => match report.missing_receipt_count {
            1 => "1 line lacks a receipt.".into(),
            count => format!("{count} lines lack receipts."),
        },
    }
}

fn validate_source(source: &ExpenseReport) -> Result<(), BindError> {
    if source.report_key != ReportKey::ExpensePostingReviewV1 || source.schema_version != 1 {
        return Err(BindError::UnsupportedReport);
    }
    let report = &source.report;
    if source.currency.currency_id == 0
        || source.currency.minor_unit_scale > MAX_CURRENCY_SCALE
        || source.currency.minor_unit_scale != report.total.scale
        || report.total.minor_units.unsigned_abs() > MAX_MINOR_UNITS
    {
        return Err(BindError::InvalidCurrency);
    }

    let scope = &source.scope;
    let watermark = &source.source_watermark;
    let date = scope
        .local_date
        .parse()
        .map_err(|_| BindError::IncompleteSource)?;
    let window = month_window(date, &scope.timezone).map_err(|_| BindError::IncompleteSource)?;
    if scope.organization_id == 0
        || scope.company_id == 0
        || source.generated_by.trim().is_empty()
        || chrono::DateTime::parse_from_rfc3339(&source.generated_at).is_err()
        || source.generated_at != watermark.queried_at
        || scope.local_date != scope.date_from
        || scope.date_from != window.local_date.to_string()
        || scope.date_to_exclusive != window.local_end_date.to_string()
        || scope.window_start_utc != window.start_sql
        || scope.window_end_utc != window.end_sql
        || watermark.window_start_utc != window.start_sql
        || watermark.window_end_utc != window.end_sql
        || watermark.accounting_cutoff != window.end_sql
        || scope.cutoff_label != window.cutoff_label
        || watermark.cutoff_label != window.cutoff_label
        || source.watermark != WATERMARK
        || source.caveats != CAVEATS
    {
        return Err(BindError::IncompleteSource);
    }

    let rows = |key| {
        watermark
            .source_rows
            .iter()
            .find(|r| r.source == key)
            .map(|r| r.rows)
            .ok_or(BindError::IncompleteSource)
    };
    let expenses = rows("hr_expense")?;
    let sheets = rows("expense_sheet")?;
    let moves = rows("account_move")?;
    if watermark.source_rows.len() != 3
        || report
            .expense_count
            .checked_add(report.excluded_other_currency_count)
            != Some(expenses)
        || sheets > report.expense_count
        || moves > sheets
        || (moves == 0 && report.posted_evidence_count != 0)
    {
        return Err(BindError::IncompleteSource);
    }
    validate_counts(report)?;
    validate_evidence(report, sheets, moves)
}

fn validate_counts(report: &ExpensePostingReviewReportV1) -> Result<(), BindError> {
    let mut count = 0_usize;
    let mut total = 0_i128;
    let mut expected = 0_usize;
    if report.states.len() != ExpenseState::ALL.len() {
        return Err(BindError::IncompleteSource);
    }
    for (bucket, state) in report.states.iter().zip(ExpenseState::ALL) {
        if bucket.state != state
            || bucket.total.scale != report.total.scale
            || bucket.total.minor_units.unsigned_abs() > MAX_MINOR_UNITS
            || (bucket.count == 0 && bucket.total.minor_units != 0)
        {
            return Err(BindError::IncompleteSource);
        }
        count = count
            .checked_add(bucket.count)
            .ok_or(BindError::IncompleteSource)?;
        total += i128::from(bucket.total.minor_units);
        if state.expects_posting() {
            expected += bucket.count;
        }
    }
    if count != report.expense_count
        || total != i128::from(report.total.minor_units)
        || report.missing_posting_count > expected
        || report.posted_evidence_count < expected - report.missing_posting_count
        || report.posted_evidence_count > count - report.missing_posting_count
        || report.evidence.len() != count.min(MAX_EVIDENCE)
        || report.evidence_omitted_count != count.saturating_sub(MAX_EVIDENCE)
    {
        return Err(BindError::IncompleteSource);
    }

    Ok(())
}

fn validate_evidence(
    report: &ExpensePostingReviewReportV1,
    sheets: usize,
    moves: usize,
) -> Result<(), BindError> {
    let mut expense_ids = BTreeSet::new();
    let mut sheet_moves = BTreeMap::new();
    let mut move_ids = BTreeSet::new();
    let valid_id = |id: &str| {
        id.parse::<u64>()
            .is_ok_and(|value| value != 0 && value.to_string() == id)
    };
    for row in &report.evidence {
        if !valid_id(&row.expense_id) || !expense_ids.insert(&row.expense_id) {
            return Err(BindError::IncompleteSource);
        }
        if let Some(id) = &row.sheet_id {
            let linked = row.posted_move_id.as_deref();
            if !valid_id(id)
                || sheet_moves
                    .insert(id, linked)
                    .is_some_and(|prior| prior != linked)
            {
                return Err(BindError::IncompleteSource);
            }
        }
        if let Some(id) = &row.posted_move_id {
            if row.sheet_id.is_none() || !valid_id(id) {
                return Err(BindError::IncompleteSource);
            }
            move_ids.insert(id);
        }
    }
    // A sheet may cover multiple expenses and queried moves can be unposted.
    if sheet_moves.len() > sheets
        || sheets - sheet_moves.len() > report.evidence_omitted_count
        || move_ids.len() > moves
    {
        return Err(BindError::IncompleteSource);
    }

    // The evidence sample can contradict an aggregate, but never replaces it.
    // An omitted row might contribute to several independent exception counts.
    let consistent = |aggregate: usize, matches: &dyn Fn(&ExpenseEvidence) -> bool| {
        let visible = report.evidence.iter().filter(|row| matches(row)).count();
        (visible..=visible + report.evidence_omitted_count).contains(&aggregate)
    };
    if report
        .states
        .iter()
        .any(|bucket| !consistent(bucket.count, &|row| row.state == bucket.state))
        || !consistent(report.missing_posting_count, &|row| {
            row.state.expects_posting() && row.posted_move_id.is_none()
        })
        || !consistent(report.missing_receipt_count, &|row| row.missing_receipt)
        || !consistent(report.hold_count, &|row| row.on_hold)
        || !consistent(report.posted_evidence_count, &|row| {
            row.posted_move_id.is_some()
        })
    {
        return Err(BindError::IncompleteSource);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::reports::symbolic::fixtures;

    #[test]
    fn inconsistent_source_never_selects_the_no_missing_posting_clause() {
        let mutations: &[fn(&mut ExpenseReport)] = &[
            |r| r.source_watermark.source_rows[0].rows += 1,
            |r| r.source_watermark.source_rows.clear(),
            |r| r.source_watermark.window_end_utc.clear(),
            |r| r.scope.timezone = "UTC".into(),
            |r| r.scope.local_date = "2026-03-20".into(),
            |r| r.watermark.clear(),
            |r| r.caveats[2] = "Posting confirms reimbursement.".into(),
            |r| r.caveats.truncate(3),
            |r| r.report.states[0].total.minor_units += 1,
            |r| r.report.states[0].count = usize::MAX,
            |r| r.report.evidence.clear(),
            |r| r.report.evidence[0].expense_id = r.report.evidence[1].expense_id.clone(),
            |r| r.report.evidence[0].state = ExpenseState::Refused,
            |r| r.report.evidence[0].sheet_id = None,
            |r| {
                r.report
                    .evidence
                    .iter_mut()
                    .find(|e| e.posted_move_id.is_some())
                    .unwrap()
                    .posted_move_id = Some("0".into())
            },
            |r| r.report.posted_evidence_count = 0,
            |r| r.report.missing_receipt_count = 0,
        ];
        for mutate in mutations {
            let mut source = fixtures::complete();
            mutate(&mut source);
            assert_eq!(validate_source(&source), Err(BindError::IncompleteSource));
        }
    }

    #[test]
    fn shared_sheet_must_have_one_consistent_posted_entry() {
        let mut source = fixtures::complete();
        let mut posted = source
            .report
            .evidence
            .iter_mut()
            .filter(|row| row.posted_move_id.is_some());
        let first = posted.next().unwrap();
        let second = posted.next().unwrap();
        second.sheet_id.clone_from(&first.sheet_id);
        second.posted_move_id.clone_from(&first.posted_move_id);
        source.source_watermark.source_rows[1].rows -= 1;
        source.source_watermark.source_rows[2].rows -= 1;
        assert_eq!(validate_source(&source), Ok(()));

        // A queried move can be unposted. It cannot change which posted entry
        // other expenses on the same sheet point to.
        source.source_watermark.source_rows[2].rows += 1;
        assert_eq!(validate_source(&source), Ok(()));
        source
            .report
            .evidence
            .iter_mut()
            .find(|row| row.posted_move_id.is_some())
            .unwrap()
            .posted_move_id = Some("9876".into());
        assert_eq!(validate_source(&source), Err(BindError::IncompleteSource));
    }

    #[test]
    fn capped_sample_cannot_contradict_aggregate_exceptions() {
        let mut source = fixtures::capped();
        source.report.missing_receipt_count = 0;
        assert_eq!(validate_source(&source), Err(BindError::IncompleteSource));
    }
}
