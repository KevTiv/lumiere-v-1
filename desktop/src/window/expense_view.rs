use chrono::DateTime;
use gpui::{App, ClickEvent, Div, Window};
use lumiere_desktop_client::expenses::ExpenseRow;

use crate::ui::view::{Column, ColumnKind, DetailBuilder, ViewBuilder, ViewRow};

const MISSING: &str = "—";

pub(crate) fn expense_table(
    rows: &[ExpenseRow],
    selected: Option<u64>,
    on_row: impl Fn(u64, &ClickEvent, &mut Window, &mut App) + 'static,
) -> Div {
    ViewBuilder::new(
        "expenses-table",
        vec![
            Column::new("Description", ColumnKind::Text, 216.),
            Column::new("Date", ColumnKind::Date, 108.),
            Column::new("Amount", ColumnKind::Money, 140.),
            Column::new("Currency", ColumnKind::Text, 104.),
            Column::new("Qty", ColumnKind::Money, 92.),
            Column::new("Status", ColumnKind::Status, 108.),
        ],
    )
    .rows(
        rows.iter()
            .map(|expense| {
                ViewRow::new(
                    expense.id,
                    [
                        expense.name.as_deref().unwrap_or(MISSING).into(),
                        expense_date(expense.date_micros),
                        expense.total_amount.as_deref().unwrap_or(MISSING).into(),
                        expense_currency(expense),
                        expense.quantity.as_deref().unwrap_or(MISSING).into(),
                        expense_status(expense.state.as_deref()).into(),
                    ],
                )
            })
            .collect(),
    )
    .selected(selected)
    .empty("No expenses found.")
    .build(on_row)
}

pub(crate) fn expense_detail(row: &ExpenseRow) -> Div {
    DetailBuilder::new()
        .field("Expense ID", row.id.to_string())
        .field(
            "Description",
            row.name.as_deref().unwrap_or(MISSING).to_owned(),
        )
        .field("Date", expense_date(row.date_micros))
        .field(
            "Unit amount",
            row.unit_amount.as_deref().unwrap_or(MISSING).to_owned(),
        )
        .field(
            "Quantity",
            row.quantity.as_deref().unwrap_or(MISSING).to_owned(),
        )
        .field(
            "Total amount",
            row.total_amount.as_deref().unwrap_or(MISSING).to_owned(),
        )
        .field("Currency", expense_currency(row))
        .field("Status", expense_status(row.state.as_deref()).to_owned())
        .build()
}

fn expense_date(timestamp: Option<i64>) -> String {
    timestamp
        .and_then(DateTime::from_timestamp_micros)
        .map_or_else(|| MISSING.into(), |date| date.date_naive().to_string())
}

fn expense_currency(expense: &ExpenseRow) -> String {
    expense.currency_code.clone().unwrap_or_else(|| {
        expense
            .currency_id
            .map_or_else(|| MISSING.into(), |id| format!("#{id}"))
    })
}

fn expense_status(state: Option<&str>) -> &str {
    let Some(state) = state.filter(|state| !state.is_empty()) else {
        return MISSING;
    };
    [
        "Draft",
        "Submitted",
        "Approved",
        "Posted",
        "Done",
        "Refused",
    ]
    .into_iter()
    .find(|label| label.eq_ignore_ascii_case(state))
    .unwrap_or(state)
}
