//! Sale-order PDF route.

use std::sync::Arc;

use axum::{
    extract::{Path, State},
    http::HeaderMap,
    response::Response,
};
use chrono::{DateTime, NaiveDate, Utc};
use serde_json::Value;
use tower_cookies::Cookies;

use crate::document_render::invoice::row_u64;
use crate::document_render::pdf::render_lines_pdf;
use crate::document_render::quotation::cell;
use crate::error::ApiError;
use crate::query_exec::{execute_authorized_resource_record, execute_resource_query, row_id};
use crate::state::AppState;
use crate::trusted_context::TrustedOperationContext;
use crate::web_session::{require_org, resolve_session};

use super::attachment_response;

fn text_opt(row: &Value, keys: &[&str]) -> Option<String> {
    cell(row, keys)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

fn number_or_zero(row: &Value, keys: &[&str]) -> f64 {
    cell(row, keys)
        .and_then(|v| v.as_f64().or_else(|| v.as_str()?.parse().ok()))
        .filter(|v| v.is_finite())
        .unwrap_or(0.0)
}

fn format_date_opt(row: &Value, keys: &[&str]) -> Option<String> {
    let value = cell(row, keys)?;
    if let Some(s) = value.as_str() {
        let s = s.trim();
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y-%m-%d") {
            return Some(d.to_string());
        }
        if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
            return Some(dt.date_naive().to_string());
        }
    }
    let micros = value
        .as_i64()
        .or_else(|| value.as_str().and_then(|s| s.parse().ok()))
        .or_else(|| {
            [
                "microsSinceUnixEpoch",
                "micros_since_unix_epoch",
                "__timestamp_micros_since_unix_epoch__",
            ]
            .iter()
            .find_map(|key| value.get(*key))
            .and_then(|v| v.as_i64().or_else(|| v.as_str()?.parse().ok()))
        })?;
    DateTime::<Utc>::from_timestamp_micros(micros).map(|dt| dt.date_naive().to_string())
}

fn format_sale_state(raw: Option<&Value>) -> &'static str {
    let tag = raw.and_then(|v| {
        v.as_str()
            .or_else(|| v.get("tag").and_then(Value::as_str))
            .or_else(|| {
                v.as_object()
                    .filter(|m| m.len() == 1)
                    .and_then(|m| m.keys().next())
                    .map(String::as_str)
            })
    });
    match tag.map(str::to_ascii_lowercase).as_deref() {
        Some("draft") => "Draft",
        Some("sent") => "Quotation Sent",
        Some("toapprove" | "to_approve") => "To Approve",
        Some("sale") => "Sales Order",
        Some("done") => "Locked",
        Some("cancelled" | "cancel") => "Cancelled",
        _ => "Unknown",
    }
}

fn single_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn build_sale_order_lines(
    name: &str,
    customer_label: &str,
    order: &Value,
    mut order_lines: Vec<Value>,
) -> Vec<String> {
    let state_label = format_sale_state(cell(order, &["state"]));
    let order_date =
        format_date_opt(order, &["dateOrder", "date_order"]).unwrap_or_else(|| "N/A".to_string());
    let validity_date = format_date_opt(order, &["validityDate", "validity_date"]);
    let untaxed = number_or_zero(order, &["amountUntaxed", "amount_untaxed"]);
    let tax = number_or_zero(order, &["amountTax", "amount_tax"]);
    let total = number_or_zero(order, &["amountTotal", "amount_total"]);

    let mut lines = vec![
        format!("Sale Order: {name}"),
        format!("Customer: {}", single_line(customer_label)),
        format!("State: {state_label}"),
        format!("Order Date: {order_date}"),
    ];
    if let Some(valid_until) = validity_date {
        lines.push(format!("Valid Until: {valid_until}"));
    }

    lines.push(String::new());
    lines.push("Order Lines".to_string());
    lines.push(
        "------------------------------------------------------------------------".to_string(),
    );

    order_lines.sort_by_key(|line| {
        (
            row_u64(line, &["sequence"]).unwrap_or(0),
            row_u64(line, &["id"]).unwrap_or(0),
        )
    });

    if order_lines.is_empty() {
        lines.push("No line items.".to_string());
    } else {
        for line in &order_lines {
            let desc = text_opt(line, &["name"])
                .map(|s| single_line(&s))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "Item".to_string());
            let display_type = text_opt(line, &["displayType", "display_type"]).unwrap_or_default();
            if !display_type.is_empty() {
                lines.push(format!("  {desc}"));
                continue;
            }
            let qty = number_or_zero(line, &["productUomQty", "product_uom_qty"]);
            let unit_price = number_or_zero(line, &["priceUnit", "price_unit"]);
            let subtotal = number_or_zero(line, &["priceSubtotal", "price_subtotal"]);
            lines.push(format!(
                "{desc}  |  Qty: {qty}  |  Unit: {unit_price:.2}  |  Subtotal: {subtotal:.2}"
            ));
        }
    }

    lines.push(
        "------------------------------------------------------------------------".to_string(),
    );
    lines.push(format!("Untaxed Amount: {untaxed:.2}"));
    lines.push(format!("Tax: {tax:.2}"));
    lines.push(format!("Total: {total:.2}"));
    lines
}

pub(super) async fn sale_order_pdf(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    cookies: Cookies,
    Path(order_id): Path<u64>,
) -> Result<Response, ApiError> {
    let session = resolve_session(&state, &headers, &cookies)
        .await?
        .ok_or(ApiError::Unauthorized)?;
    let org_id = require_org(&session)?;

    let trusted = TrustedOperationContext::for_resource_read(&state, &session)?;
    let client = trusted.client();
    let orders = execute_resource_query(
        &client,
        "sale-orders",
        org_id,
        &session.identity_hex,
        session.field_access.as_ref(),
    )
    .await?;
    let order = orders
        .into_iter()
        .find(|row| row_id(row) == Some(order_id))
        .ok_or_else(|| ApiError::NotFound(format!("sale order {order_id} not found")))?;

    let company_id = row_u64(&order, &["companyId", "company_id"]);
    let partner_id = row_u64(&order, &["partnerId", "partner_id"]);

    let customer_name = if let (Some(company_id), Some(partner_id)) = (company_id, partner_id) {
        if stdb_auth::has_resource_read_permission(session.field_access.as_ref(), "contacts") {
            match execute_authorized_resource_record(
                &state.stdb,
                "contacts",
                org_id,
                company_id,
                partner_id,
                session.field_access.as_ref(),
            )
            .await
            {
                Ok(Some(contact)) => text_opt(&contact, &["name"]),
                Ok(None) => None,
                Err(error) => {
                    tracing::warn!(%error, org_id, order_id, partner_id, "failed to load sale order contact");
                    None
                }
            }
        } else {
            None
        }
    } else {
        None
    };
    let customer_label = customer_name.unwrap_or_else(|| match partner_id {
        Some(id) => format!("Customer #{id}"),
        None => "Unknown".to_string(),
    });

    let order_lines = if let Some(company_id) = company_id {
        if stdb_auth::has_resource_read_permission(
            session.field_access.as_ref(),
            "sale-order-lines",
        ) {
            let line_sql = stdb_auth::select_org_and_company_scoped_sql(
                "sale-order-lines",
                "sale_order_line",
                org_id,
                company_id,
                session.field_access.as_ref(),
                &format!(" AND order_id = {order_id}"),
                " LIMIT 1001",
            )
            .map_err(ApiError::Internal)?;
            client
                .query_sql(&line_sql)
                .await
                .map_err(ApiError::internal)?
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };

    let name = text_opt(
        &order,
        &["reference", "origin", "clientOrderRef", "client_order_ref"],
    )
    .unwrap_or_else(|| format!("Sale Order {order_id}"));

    let lines = build_sale_order_lines(&name, &customer_label, &order, order_lines);
    let pdf_bytes = render_lines_pdf(&name, &lines)?;
    attachment_response(
        format!("sale-order-{order_id}.pdf"),
        "application/pdf",
        pdf_bytes,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn format_sale_state_handles_strings_and_sats_enums() {
        assert_eq!(format_sale_state(Some(&json!("Draft"))), "Draft");
        assert_eq!(format_sale_state(Some(&json!({"Sale": []}))), "Sales Order");
        assert_eq!(
            format_sale_state(Some(&json!({"tag": "ToApprove"}))),
            "To Approve"
        );
        assert_eq!(format_sale_state(Some(&json!("Cancelled"))), "Cancelled");
        assert_eq!(format_sale_state(None), "Unknown");
    }

    #[test]
    fn build_sale_order_lines_includes_customer_dates_lines_and_totals() {
        let order = json!({
            "state": { "Sale": [] },
            "dateOrder": { "microsSinceUnixEpoch": 1_767_225_600_000_000i64 },
            "validityDate": "2026-01-31",
            "amountUntaxed": 100.0,
            "amountTax": 18.0,
            "amountTotal": 118.0,
        });
        let items = vec![
            json!({ "id": 2, "sequence": 20, "name": "Support", "productUomQty": 1.0, "priceUnit": 20.0, "priceSubtotal": 20.0 }),
            json!({ "id": 1, "sequence": 10, "name": "Widget", "productUomQty": 2.0, "priceUnit": 40.0, "priceSubtotal": 80.0 }),
        ];
        let rendered = build_sale_order_lines("SO-001", "Acme Corp", &order, items);
        assert!(rendered.iter().any(|l| l == "Customer: Acme Corp"));
        assert!(rendered.iter().any(|l| l == "State: Sales Order"));
        assert!(rendered.iter().any(|l| l == "Order Date: 2026-01-01"));
        assert!(rendered.iter().any(|l| l == "Valid Until: 2026-01-31"));
        let widget_pos = rendered
            .iter()
            .position(|l| l.starts_with("Widget"))
            .unwrap();
        let support_pos = rendered
            .iter()
            .position(|l| l.starts_with("Support"))
            .unwrap();
        assert!(widget_pos < support_pos);
        assert!(rendered.iter().any(|l| l == "Untaxed Amount: 100.00"));
        assert!(rendered.iter().any(|l| l == "Tax: 18.00"));
        assert!(rendered.iter().any(|l| l == "Total: 118.00"));
    }
}
