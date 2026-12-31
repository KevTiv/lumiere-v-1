use gpui::{App, ClickEvent, Div, Window, div, prelude::*, rgb};
use lumiere_desktop_client::ledger::{JournalEntry, LedgerLine, LedgerPage};

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewBuilder, ViewRow};

const UNAVAILABLE: &str = "—";

pub(super) fn ledger_table(
    page: LedgerPage<'_>,
    selected: Option<u64>,
    on_row: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    let columns = vec![
        Column::new("Date", ColumnKind::Date, 108.),
        Column::new("Reference", ColumnKind::Text, 108.),
        Column::new("Account", ColumnKind::Text, 164.),
        Column::new("Description", ColumnKind::Text, 164.),
        Column::new("Debit", ColumnKind::Money, 90.),
        Column::new("Credit", ColumnKind::Money, 90.),
        Column::new("Balance", ColumnKind::Money, 90.),
        Column::new("Status", ColumnKind::Status, 88.),
    ];
    let rows = page
        .lines
        .into_iter()
        .map(|line| {
            ViewRow::new(
                line.id,
                [
                    display(line.date.as_deref()),
                    display(present(line.reference.as_deref()).or(line.move_name.as_deref())),
                    account(line),
                    display(line.description.as_deref()),
                    display(line.debit.as_deref()),
                    display(line.credit.as_deref()),
                    display(line.balance.as_deref()),
                    display(line.parent_state.as_deref()),
                ],
            )
        })
        .collect();

    ViewBuilder::new("ledger-lines", columns)
        .rows(rows)
        .selected(selected)
        .empty("No journal items match these filters")
        .build(on_row)
}

pub(super) fn journal_detail(entry: &JournalEntry) -> Div {
    let details = DetailBuilder::new()
        .columns(2)
        .field("Entry", display(entry.name.as_deref()))
        .field("Journal entry ID", entry.id.to_string())
        .field("Date", display(entry.date.as_deref()))
        .field("Reference", display(entry.reference.as_deref()))
        .field("Status", display(entry.state.as_deref()))
        .field("Type", display(entry.move_type.as_deref()))
        .field("Journal ID", id(entry.journal_id))
        .field("Company ID", entry.company_id.to_string())
        .field(
            "Company currency",
            currency(
                entry.company_currency_code.as_deref(),
                entry.company_currency_id,
            ),
        )
        .field(
            "Transaction currency",
            currency(entry.currency_code.as_deref(), entry.currency_id),
        )
        .field("Total", display(entry.amount_total.as_deref()))
        .build();

    let lines = match &entry.lines {
        Some(lines) => related_lines(lines),
        None => ViewBuilder::message(
            "Journal items unavailable",
            "The server did not include journal items for this entry.",
        ),
    };
    div()
        .w_full()
        .flex()
        .flex_col()
        .gap_4()
        .child(details)
        .child(
            div()
                .text_sm()
                .font_weight(gpui::FontWeight::SEMIBOLD)
                .text_color(rgb(0x1d2938))
                .child("Journal items"),
        )
        .child(lines)
}

pub(super) fn line_detail(line: &LedgerLine) -> Div {
    DetailBuilder::new()
        .columns(2)
        .field("Journal item ID", line.id.to_string())
        .field("Journal entry ID", id(line.move_id))
        .field("Entry", display(line.move_name.as_deref()))
        .field("Date", display(line.date.as_deref()))
        .field("Reference", display(line.reference.as_deref()))
        .field("Account", account(line))
        .field("Description", display(line.description.as_deref()))
        .field("Debit", display(line.debit.as_deref()))
        .field("Credit", display(line.credit.as_deref()))
        .field("Balance", display(line.balance.as_deref()))
        .field("Status", display(line.parent_state.as_deref()))
        .field("Journal ID", id(line.journal_id))
        .field("Company ID", id(line.company_id))
        .field(
            "Company currency",
            currency(
                line.company_currency_code.as_deref(),
                line.company_currency_id,
            ),
        )
        .field(
            "Transaction currency",
            currency(line.currency_code.as_deref(), line.currency_id),
        )
        .build()
}

fn related_lines(lines: &[LedgerLine]) -> Div {
    let columns = vec![
        Column::new("Account", ColumnKind::Text, 128.),
        Column::new("Description", ColumnKind::Text, 164.),
        Column::new("Debit", ColumnKind::Money, 90.),
        Column::new("Credit", ColumnKind::Money, 90.),
        Column::new("Balance", ColumnKind::Money, 90.),
        Column::new("Company currency", ColumnKind::Text, 120.),
    ];
    let rows = lines
        .iter()
        .map(|line| {
            ViewRow::new(
                line.id,
                [
                    account(line),
                    display(line.description.as_deref()),
                    display(line.debit.as_deref()),
                    display(line.credit.as_deref()),
                    display(line.balance.as_deref()),
                    currency(
                        line.company_currency_code.as_deref(),
                        line.company_currency_id,
                    ),
                ],
            )
        })
        .collect();
    ViewBuilder::new("related-ledger-lines", columns)
        .rows(rows)
        .empty("This entry has no journal items")
        .build_read_only()
}

fn account(line: &LedgerLine) -> String {
    match (
        present(line.account_code.as_deref()),
        present(line.account_name.as_deref()),
    ) {
        (Some(code), Some(name)) => format!("{code} · {name}"),
        (Some(value), None) | (None, Some(value)) => value.to_owned(),
        (None, None) => id(line.account_id),
    }
}

fn display(value: Option<&str>) -> String {
    present(value).unwrap_or(UNAVAILABLE).to_owned()
}

fn present(value: Option<&str>) -> Option<&str> {
    value.filter(|value| !value.trim().is_empty())
}
fn id(value: Option<u64>) -> String {
    value.map_or_else(|| UNAVAILABLE.to_owned(), |id| id.to_string())
}

fn currency(code: Option<&str>, currency_id: Option<u64>) -> String {
    present(code).map_or_else(|| id(currency_id), str::to_owned)
}
