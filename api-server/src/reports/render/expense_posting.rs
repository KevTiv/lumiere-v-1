use crate::reports::{common::ReportEnvelope, expense_posting::ExpensePostingReviewReportV1};

use super::html::{escape, format_money, render_private_shell, row, section, summary_line, table};

pub(super) fn render_expense_posting_review(
    envelope: &ReportEnvelope<ExpensePostingReviewReportV1>,
) -> String {
    let report = &envelope.report;
    let totals = section(
        "Recorded expenses",
        summary_line(&[
            ("Expense rows", report.expense_count.to_string()),
            ("Total", format_money(&report.total)),
            ("Currency ID", envelope.currency.currency_id.to_string()),
            (
                "Other-currency rows excluded",
                report.excluded_other_currency_count.to_string(),
            ),
        ]),
    );
    let status_rows = report
        .states
        .iter()
        .map(|state| {
            row(
                state.state.label(),
                &format!("{} · {}", state.count, format_money(&state.total)),
            )
        })
        .collect::<Vec<_>>();
    let status = section("Workflow status", table(&status_rows));
    let exceptions = section(
        "Posting evidence and exceptions",
        summary_line(&[
            (
                "Posted entry confirmed",
                report.posted_evidence_count.to_string(),
            ),
            (
                "Expected posting unverified",
                report.missing_posting_count.to_string(),
            ),
            ("Missing receipt", report.missing_receipt_count.to_string()),
            ("On hold", report.hold_count.to_string()),
        ]),
    );
    let evidence_rows = report
        .evidence
        .iter()
        .map(|evidence| {
            let sheet = evidence.sheet_id.as_deref().unwrap_or("unavailable");
            let posting = evidence.posted_move_id.as_deref().unwrap_or("unverified");
            let mut detail = format!(
                "{} · Sheet {sheet} · Posted entry {posting}",
                evidence.state.label()
            );
            if evidence.missing_receipt {
                detail.push_str(" · Missing receipt");
            }
            if evidence.on_hold {
                detail.push_str(" · On hold");
            }
            row(&format!("Expense {}", evidence.expense_id), &detail)
        })
        .collect::<Vec<_>>();
    let mut evidence_body = table(&evidence_rows);
    if report.evidence_omitted_count > 0 {
        evidence_body.push_str(&format!(
            "<p>Additional evidence rows: {}</p>",
            report.evidence_omitted_count
        ));
    }
    let evidence = section("Source records", evidence_body);
    let caveats = envelope
        .caveats
        .iter()
        .map(|caveat| format!("<li>{}</li>", escape(caveat)))
        .collect::<Vec<_>>()
        .join("");
    let basis = section(
        "Basis",
        format!(
            "<p>Read on {}</p><ul>{caveats}</ul>",
            escape(&envelope.generated_at)
        ),
    );
    render_private_shell(
        "Expense Posting Review",
        &envelope.scope,
        &envelope.watermark,
        &format!("{totals}{status}{exceptions}{evidence}{basis}"),
    )
}
