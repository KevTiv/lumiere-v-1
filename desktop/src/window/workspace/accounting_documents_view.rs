use std::time::UNIX_EPOCH;

use chrono::{DateTime, NaiveDate};
use gpui::{App, ClickEvent, Div, FontWeight, Window, div, prelude::*};
use lumiere_desktop_client::accounting_documents::{
    AccountingDocument, AccountingDocumentDetail, AccountingDocumentKind, AccountingDocumentLine,
};

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewBuilder, ViewRow};

use AccountingDocumentKind::{CustomerInvoice, VendorBill};
use ColumnKind::{Date, Money, Status, Text};

const MISSING: &str = "—";

pub(super) fn accounting_documents_table<'a>(
    kind: AccountingDocumentKind,
    rows: impl IntoIterator<Item = &'a AccountingDocument>,
    selected: Option<u64>,
    on_row: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    let labels = captions(kind);
    let columns = vec![
        Column::new(labels.number, Text, 144.),
        Column::new(labels.party, Text, 172.),
        Column::new(labels.issued, Date, 110.),
        Column::new("Due date", Date, 108.),
        Column::new("Amount", Money, 110.),
        Column::new("Balance due", Money, 110.),
        Column::new("Currency", Text, 84.),
        Column::new("Status", Status, 110.),
    ];
    let today = utc_today();
    let rows = rows
        .into_iter()
        .map(|record| ViewRow::new(record.id, document_cells(record, today)))
        .collect();
    ViewBuilder::new(labels.table_id, columns)
        .rows(rows)
        .selected(selected)
        .empty(labels.empty)
        .build(on_row)
}

pub(super) fn matches_document_query(
    kind: AccountingDocumentKind,
    record: &AccountingDocument,
    query: &str,
) -> bool {
    if record.kind != kind {
        return false;
    }
    let query = query.trim().to_lowercase();
    query.is_empty()
        || query.parse::<u64>() == Ok(record.id)
        || document_cells(record, utc_today())
            .iter()
            .any(|cell| cell != MISSING && cell.to_lowercase().contains(&query))
}

pub(super) fn accounting_document_detail(
    kind: AccountingDocumentKind,
    detail: &AccountingDocumentDetail,
) -> Div {
    let labels = captions(kind);
    let row = &detail.document;
    let [
        number,
        party,
        issued,
        due,
        total,
        residual,
        currency,
        status,
    ] = document_cells(row, utc_today());
    let fields = DetailBuilder::new()
        .columns(2)
        .field(labels.number, number)
        .field("Record ID", row.id.to_string())
        .field(labels.party, party)
        .field(labels.issued, issued)
        .field("Due date", due)
        .field("Accounting date", text(row.date.as_deref()))
        .field("Status", status)
        .field("Posting state", text(row.state.as_deref()))
        .field("Untaxed amount", text(row.amount_untaxed.as_deref()))
        .field("Tax", text(row.amount_tax.as_deref()))
        .field("Total", total)
        .field("Balance due", residual)
        .field("Currency", currency)
        .field("Company ID", row.company_id.to_string())
        .build();

    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(fields)
        .child(
            div()
                .text_sm()
                .font_weight(FontWeight::SEMIBOLD)
                .child(labels.lines),
        )
        .child(match detail.lines.as_deref() {
            Some(lines) => document_line_table(lines, labels.empty_lines),
            None => ViewBuilder::message(labels.unavailable_lines, ""),
        })
}

fn document_line_table(lines: &[AccountingDocumentLine], empty: &'static str) -> Div {
    let columns = vec![
        Column::new("Description", Text, 194.),
        Column::new("Quantity", Money, 86.),
        Column::new("Unit price", Money, 105.),
        Column::new("Discount (%)", Money, 106.),
        Column::new("Amount", Money, 110.),
    ];
    let rows = lines
        .iter()
        .map(|line| {
            ViewRow::new(
                line.id,
                [
                    text(line.description.as_deref()),
                    text(line.quantity.as_deref()),
                    text(line.unit_price.as_deref()),
                    text(line.discount.as_deref()),
                    text(line.amount.as_deref()),
                ],
            )
        })
        .collect();
    ViewBuilder::new("accounting-document-lines", columns)
        .rows(rows)
        .empty(empty)
        .build_read_only()
}

struct Captions {
    table_id: &'static str,
    number: &'static str,
    party: &'static str,
    issued: &'static str,
    empty: &'static str,
    lines: &'static str,
    empty_lines: &'static str,
    unavailable_lines: &'static str,
}

fn captions(kind: AccountingDocumentKind) -> Captions {
    match kind {
        CustomerInvoice => Captions {
            table_id: "customer-invoice-worklist",
            number: "Invoice #",
            party: "Customer",
            issued: "Issue date",
            empty: "No customer invoices found",
            lines: "Invoice lines",
            empty_lines: "No invoice lines",
            unavailable_lines: "Invoice lines unavailable",
        },
        VendorBill => Captions {
            table_id: "vendor-bill-worklist",
            number: "Bill #",
            party: "Vendor",
            issued: "Bill date",
            empty: "No vendor bills found",
            lines: "Bill lines",
            empty_lines: "No bill lines",
            unavailable_lines: "Bill lines unavailable",
        },
    }
}

fn document_cells(row: &AccountingDocument, today: Option<NaiveDate>) -> [String; 8] {
    [
        document_number(row),
        label_or_id(row.partner_name.as_deref(), row.partner_id),
        text(row.invoice_date.as_deref()),
        text(row.due_date.as_deref()),
        text(row.amount_total.as_deref()),
        text(row.amount_residual.as_deref()),
        label_or_id(row.currency_code.as_deref(), row.currency_id),
        worklist_status(
            row.kind,
            row.state.as_deref(),
            row.payment_state.as_deref(),
            row.amount_residual.as_deref(),
            row.due_date.as_deref(),
            today,
        )
        .into(),
    ]
}

fn document_number(row: &AccountingDocument) -> String {
    label_or_id(row.name.as_deref(), Some(row.id))
}

fn label_or_id(label: Option<&str>, id: Option<u64>) -> String {
    present(label).map_or_else(
        || id.map_or_else(|| MISSING.into(), |id| format!("#{id}")),
        str::to_owned,
    )
}

fn text(value: Option<&str>) -> String {
    present(value).unwrap_or(MISSING).into()
}

fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|text| !text.trim().is_empty())
}

fn utc_today() -> Option<NaiveDate> {
    let seconds = i64::try_from(UNIX_EPOCH.elapsed().ok()?.as_secs()).ok()?;
    DateTime::from_timestamp(seconds, 0).map(|timestamp| timestamp.date_naive())
}

fn worklist_status(
    kind: AccountingDocumentKind,
    state: Option<&str>,
    payment: Option<&str>,
    residual: Option<&str>,
    due: Option<&str>,
    today: Option<NaiveDate>,
) -> &'static str {
    let state = |code: &str| state.is_some_and(|tag| tag.eq_ignore_ascii_case(code));
    if state("cancelled") || state("cancel") {
        return "Cancelled";
    }
    if state("draft") {
        return "Draft";
    }

    let payment = |code: &str| payment.is_some_and(|tag| tag.eq_ignore_ascii_case(code));
    let known_payment = ["paid", "notpaid", "inpayment", "partial", "reversed"]
        .into_iter()
        .any(payment);
    let Some(residual) = present(residual)
        .map(str::trim)
        .filter(|_| state("posted") && known_payment)
    else {
        return "Unavailable";
    };

    if payment("paid") {
        return "Paid";
    }
    let due = due.and_then(|date| NaiveDate::parse_from_str(date, "%Y-%m-%d").ok());
    // The client has already validated the exact decimal. Its sign and
    // significand determine positivity without rounding or converting it.
    let significant_digits = residual.split(['e', 'E']).next().unwrap_or_default();
    let positive = !residual.starts_with('-')
        && significant_digits
            .bytes()
            .any(|digit| matches!(digit, b'1'..=b'9'));
    if positive && due.zip(today).is_some_and(|(due, today)| due < today) {
        return "Overdue";
    }
    if payment("inpayment") || payment("partial") {
        return "Partial";
    }
    match kind {
        CustomerInvoice => "Sent",
        VendorBill => "Pending",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn commercial_status_requires_authorized_posting_and_payment_fields() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 6);
        assert_eq!(
            worklist_status(
                CustomerInvoice,
                Some("Posted"),
                Some("Paid"),
                None,
                None,
                today
            ),
            "Unavailable"
        );
        assert_eq!(
            worklist_status(
                CustomerInvoice,
                Some("Posted"),
                None,
                Some("99.00"),
                None,
                today
            ),
            "Unavailable"
        );
        assert_eq!(
            worklist_status(CustomerInvoice, Some("Draft"), None, None, None, today),
            "Draft"
        );
        assert_eq!(
            worklist_status(
                CustomerInvoice,
                Some("Cancelled"),
                Some("Paid"),
                None,
                None,
                today
            ),
            "Cancelled"
        );
    }

    #[test]
    fn overdue_status_preserves_decimal_sign_and_keeps_documents_due_today_in_their_worklist() {
        let today = NaiveDate::from_ymd_opt(2026, 12, 6);
        let status = |kind, residual, due| {
            worklist_status(
                kind,
                Some("Posted"),
                Some("NotPaid"),
                Some(residual),
                Some(due),
                today,
            )
        };
        assert_eq!(status(CustomerInvoice, "0.0e3", "2026-12-05"), "Sent");
        assert_eq!(status(CustomerInvoice, "-2.10", "2026-12-05"), "Sent");
        assert_eq!(status(CustomerInvoice, "  -2.10 ", "2026-12-05"), "Sent");
        assert_eq!(status(VendorBill, "222.10", "2026-12-06"), "Pending");
        assert_eq!(
            status(VendorBill, "9007199254740993.001", "2026-12-05"),
            "Overdue"
        );
        assert_eq!(status(VendorBill, "1e-200", "2026-12-05"), "Overdue");
    }
}
