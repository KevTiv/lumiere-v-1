use chrono::NaiveDate;
use serde_json::Value;

use super::super::{
    history_period::{calendar_date, DatePrecision},
    model::decimal,
};
use super::{Facts, Module, ReviewedFacts};
use crate::{
    error::ApiError,
    query_exec::{execute_resource_query_for_company, row_u64},
    routes::queries::require_owner_read_permission,
    state::AppState,
    trusted_context::TrustedOperationContext,
};

fn canonical_name(text: &str) -> String {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub(super) fn customer<'a>(
    contacts: &'a [Value],
    label: &str,
    selected: Option<&str>,
) -> Option<(String, &'a str)> {
    let label = canonical_name(label);
    let mut exact = Vec::new();
    let mut prefix = Vec::new();
    if label.is_empty() {
        return None;
    }
    for contact in contacts {
        let Some(id) = row_u64(contact, "id", "id")
            .ok()
            .flatten()
            .filter(|id| *id > 0)
        else {
            continue;
        };
        let id = id.to_string();
        let Some(name) = contact["name"].as_str() else {
            continue;
        };
        if let Some(selected) = selected {
            if selected == id {
                return Some((id, name));
            }
            continue;
        }
        let normalized = canonical_name(name);
        if normalized == label {
            exact.push((id, name));
        } else if normalized
            .strip_prefix(&label)
            .is_some_and(|suffix| suffix.starts_with(' '))
        {
            prefix.push((id, name));
        }
    }
    match (exact.as_slice(), prefix.as_slice()) {
        ([found], _) | ([], [found]) => Some(found.clone()),
        _ => None,
    }
}

fn matches_sale_amount(quantity: &str, price: &str, amount: &str) -> bool {
    let recorded = decimal(amount).and_then(|amount| amount.checked_mul(1_000_000));
    decimal(quantity)
        .zip(decimal(price))
        .and_then(|(quantity, price)| quantity.checked_mul(price))
        .is_some_and(|product| Some(product) == recorded)
}

fn prepare_shop_sale(
    row: ReviewedFacts<'_>,
) -> Result<(NaiveDate, NaiveDate, Facts<'_>), &'static str> {
    let date = row
        .date(&["sale_date"], &[])
        .ok_or("Confirm the exact sale date")?;
    if let Some(source_date) = &row.original.business_date {
        if source_date.precision != DatePrecision::Day
            || source_date
                .from
                .as_deref()
                .and_then(|day| calendar_date(day).ok())
                != Some(date)
        {
            return Err("The sale date must match the original single-day report");
        }
    }
    let shop = row.value(&["shop"], &[]).ok_or("Confirm the source shop")?;
    let product = row
        .value(&["product_label"], &[])
        .ok_or("Confirm the sold product")?;
    let source_product = row
        .original
        .fields
        .iter()
        .find(|field| field.key == "product_label")
        .and_then(|field| field.source_value.as_deref())
        .filter(|label| !label.trim().is_empty() && label.trim() != product);
    let positive = |key| {
        row.number(&[key], &[])
            .filter(|value| decimal(value).is_some_and(|n| n > 0))
    };
    let quantity = positive("sold_quantity").ok_or("Confirm a positive sold quantity")?;
    let unit_price = positive("sale_unit_price").ok_or("Confirm a positive sale price")?;
    let amount = positive("sale_amount").ok_or("Confirm the recorded sale total")?;
    if !matches_sale_amount(quantity, unit_price, amount) {
        return Err("Reconcile quantity, unit price, and recorded total");
    }
    let currency = row
        .value(&["currency_code"], &[])
        .filter(|code| code.len() == 3 && code.bytes().all(|b| b.is_ascii_alphabetic()))
        .ok_or("Confirm the sales currency")?
        .to_uppercase();
    let (sale_line_issuer, sale_line_reference) = row.explicit_line_identity()?;
    Ok((
        date,
        date,
        Facts::ShopSale {
            shop,
            product,
            source_product,
            catalog: None,
            quantity,
            unit: row.value(&["source_unit"], &[]),
            unit_price,
            amount,
            currency,
            sale_line_issuer,
            sale_line_reference,
        },
    ))
}

pub(super) fn prepare<'a>(
    module: Module,
    row: ReviewedFacts<'a>,
    contacts: &'a [Value],
    selected_customer: Option<&str>,
) -> Result<(NaiveDate, NaiveDate, Facts<'a>), &'static str> {
    match module {
        Module::ShopSales => prepare_shop_sale(row),
        Module::Sales => {
            let source_customer = row
                .value(
                    &["customer", "customer_label", "source_customer_label"],
                    &["Source customer label"],
                )
                .ok_or("Confirm the customer recorded in the source")?;
            let (customer_id, name) = customer(contacts, source_customer, selected_customer)
                .ok_or("Choose the matching CRM customer")?;
            let product = row
                .value(
                    &["product", "product_label", "product_scope", "summary_scope"],
                    &["Product or summary scope"],
                )
                .ok_or("Confirm the product or summary scope")?;
            let start = row
                .date(&["period_start", "date"], &["Period start (YYYY-MM-DD)"])
                .ok_or("Confirm the start of the sales period")?;
            let end = row
                .date(&["period_end", "date"], &["Period end (YYYY-MM-DD)"])
                .filter(|end| *end >= start)
                .ok_or("Confirm the end of the sales period")?;
            let quantity = row
                .number(
                    &[
                        "quantity",
                        "source_quantity",
                        "recorded_quantity",
                        "sold_quantity",
                    ],
                    &["Recorded quantity (unit to confirm)"],
                )
                .ok_or("Confirm the recorded sales quantity")?;
            let unit_price = row
                .number(
                    &["unit_price", "source_unit_price", "price_unit"],
                    &["Recorded price per source unit (RWF)"],
                )
                .ok_or("Confirm the recorded unit price")?;
            let amount = row
                .number(
                    &["sales_total", "amount", "sale_amount", "total"],
                    &["Recorded sales total (RWF)"],
                )
                .ok_or("Confirm the recorded sales total")?;
            if !matches_sale_amount(quantity, unit_price, amount) {
                return Err("Reconcile quantity, unit price, and recorded total");
            }
            let currency = row
                .value(&["currency_code", "currency"], &[])
                .or_else(|| {
                    row.original
                        .fields
                        .iter()
                        .any(|field| field.label == "Recorded sales total (RWF)")
                        .then_some("RWF")
                })
                .filter(|code| code.len() == 3 && code.bytes().all(|b| b.is_ascii_alphabetic()))
                .ok_or("Confirm the sales currency")?
                .to_uppercase();
            Ok((
                start,
                end,
                Facts::Sales {
                    customer_id,
                    customer: name,
                    source_customer,
                    product,
                    quantity,
                    unit: row.value(&["source_unit", "unit", "uom"], &["Source quantity unit"]),
                    unit_price,
                    amount,
                    currency,
                    reported_payment: row.value(
                        &["payment_comment", "source_payment_comment", "comment"],
                        &["Source payment comment"],
                    ),
                },
            ))
        }
        Module::Warehouse => {
            let date = row
                .date(
                    &["count_date", "as_of", "date", "source_count_date"],
                    &[
                        "Count date (YYYY-MM-DD)",
                        "Snapshot date (YYYY-MM-DD)",
                        "Count date",
                        "Snapshot date",
                        "Source count date",
                    ],
                )
                .or_else(|| {
                    row.original
                        .business_date
                        .as_ref()
                        .filter(|date| date.precision == DatePrecision::Day)
                        .and_then(|date| calendar_date(date.from.as_deref()?).ok())
                })
                .ok_or("Confirm the inventory count date")?;
            let product = row
                .value(
                    &["product", "product_label", "source_product_label"],
                    &["Source product label"],
                )
                .ok_or("Confirm the counted product label")?;
            let pieces = row
                .number(
                    &["pieces", "piece_count", "counted_pieces"],
                    &["Recorded piece count"],
                )
                .filter(|value| decimal(value).is_some_and(|n| n % 1_000_000 == 0))
                .ok_or("Confirm the recorded piece count")?;
            let kilograms = row
                .number(
                    &["kilograms", "weight_kg", "counted_weight"],
                    &["Recorded weight (kg)"],
                )
                .ok_or("Confirm the recorded weight")?;
            Ok((
                date,
                date,
                Facts::Warehouse {
                    product,
                    pieces,
                    kilograms,
                    location: row.value(
                        &["location", "business_location", "stock_location"],
                        &["Business location"],
                    ),
                },
            ))
        }
    }
}

pub(super) async fn load_customers(
    state: &AppState,
    context: &TrustedOperationContext,
    company: u64,
) -> Result<Vec<Value>, ApiError> {
    context.require_company_scope(&[company])?;
    require_owner_read_permission("contacts", context)?;
    // Contacts are private in SpaceTimeDB. Use the same company-scoped,
    // permission-checked resource read as the CRM screen.
    let rows = execute_resource_query_for_company(
        &state.stdb,
        "contacts",
        context.organization_id(),
        context.actor_identity(),
        Some(context.field_access()),
        Some(company),
    )
    .await?;
    Ok(backfill_customers(rows))
}

pub(super) fn backfill_customers(rows: Vec<Value>) -> Vec<Value> {
    rows.into_iter()
        .filter(|row| {
            row.get("isCustomer")
                .or_else(|| row.get("is_customer"))
                .and_then(Value::as_bool)
                == Some(true)
                && row_u64(row, "mergeTargetId", "merge_target_id").is_ok_and(|id| id.is_none())
        })
        .collect()
}
