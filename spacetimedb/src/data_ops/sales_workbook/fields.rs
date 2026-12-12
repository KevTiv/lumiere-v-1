use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;
use spacetimedb::{ReducerContext, Table};

use super::super::{
    helpers::{col, parse_import_id, parse_import_timestamp},
    sales_imports::imported_sale_order,
};
use crate::accounting::payment_terms::account_payment_term;
use crate::core::organization::company;
use crate::core::persistence::RowChange;
use crate::core::reference::require_active_currency_for_organization;
use crate::crm::contacts::contact;
use crate::forms::{record_custom_field_value, RecordCustomFieldValue};
use crate::inventory::warehouse::warehouse;
use crate::sales::pricelists::product_pricelist;
use crate::sales::sales_core::SaleOrder;

pub(super) fn allowed(key: &str) -> bool {
    key.starts_with("custom:")
        || matches!(
            key,
            "name"
                | "partner_id"
                | "currency_id"
                | "pricelist_id"
                | "warehouse_id"
                | "payment_term_id"
                | "client_order_ref"
                | "origin"
                | "note"
                | "date_order"
                | "validity_date"
        )
}

pub(super) fn update_allowed(key: &str) -> bool {
    key.starts_with("custom:")
        || matches!(
            key,
            "name" | "client_order_ref" | "note" | "date_order" | "validity_date"
        )
}

pub(super) fn candidate_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    headers: &[String],
    input: &[String],
) -> Result<SaleOrder, String> {
    let id =
        |key| parse_import_id(col(headers, input, key)).map_err(|error| format!("{key} {error}"));
    let partner_id = id("partner_id")?.ok_or("partner_id is required")?;
    let date_order = parse_import_timestamp(col(headers, input, "date_order"))?;
    if headers.iter().any(|key| key == "date_order") && date_order.is_none() {
        return Err("date_order requires a date when mapped".into());
    }

    let mut order = imported_sale_order(
        ctx,
        organization_id,
        company_id,
        headers,
        input,
        date_order.unwrap_or(ctx.timestamp),
        parse_import_timestamp(col(headers, input, "validity_date"))?,
        partner_id,
    );
    order.currency_id = match id("currency_id")? {
        Some(currency_id) => currency_id,
        None => {
            ctx.db
                .company()
                .id()
                .find(&company_id)
                .ok_or("workbook company is unavailable")?
                .currency_id
        }
    };
    order.pricelist_id = id("pricelist_id")?.unwrap_or_default();
    order.warehouse_id = id("warehouse_id")?.unwrap_or_default();
    order.payment_term_id = id("payment_term_id")?;
    Ok(order)
}

pub(super) fn validate_new_order(ctx: &ReducerContext, order: &SaleOrder) -> Result<(), String> {
    let organization_id = order.organization_id;
    let company_id = order.company_id;
    if !ctx
        .db
        .contact()
        .id()
        .find(&order.partner_id)
        .is_some_and(|row| {
            row.organization_id == organization_id
                && row.company_id.is_none_or(|id| id == company_id)
                && row.is_customer
                && row.deleted_at.is_none()
        })
    {
        return Err("partner_id must identify an available customer in this company".into());
    }
    require_active_currency_for_organization(ctx, organization_id, order.currency_id)?;
    if order.pricelist_id != 0
        && !ctx
            .db
            .product_pricelist()
            .id()
            .find(&order.pricelist_id)
            .is_some_and(|row| {
                row.organization_id == organization_id
                    && row.company_id.is_none_or(|id| id == company_id)
                    && row.is_active
                    && (row.currency_id == 0 || row.currency_id == order.currency_id)
            })
    {
        return Err(
            "pricelist_id must identify an active price list for this company and currency".into(),
        );
    }
    if order.warehouse_id != 0
        && !ctx
            .db
            .warehouse()
            .id()
            .find(&order.warehouse_id)
            .is_some_and(|row| {
                row.organization_id == organization_id && row.company_id == company_id && row.active
            })
    {
        return Err("warehouse_id must identify an active warehouse in this company".into());
    }
    if order.payment_term_id.is_some_and(|id| {
        !ctx.db
            .account_payment_term()
            .id()
            .find(&id)
            .is_some_and(|row| row.organization_id == organization_id && row.is_active)
    }) {
        return Err("payment_term_id must identify an active organization payment term".into());
    }
    Ok(())
}

pub(super) fn canonical_field(order: &SaleOrder, field: &str) -> Value {
    match field {
        "name" => Value::from(order.reference.clone()),
        "origin" => Value::from(order.origin.clone()),
        "client_order_ref" => Value::from(order.client_order_ref.clone()),
        "note" => Value::from(order.note.clone()),
        "date_order" => Value::from(order.date_order.to_micros_since_unix_epoch().to_string()),
        "validity_date" => Value::from(
            order
                .validity_date
                .map(|date| date.to_micros_since_unix_epoch().to_string()),
        ),
        "partner_id" => Value::from(order.partner_id.to_string()),
        "currency_id" => Value::from(order.currency_id.to_string()),
        "pricelist_id" => Value::from(order.pricelist_id.to_string()),
        "warehouse_id" => Value::from(order.warehouse_id.to_string()),
        "payment_term_id" => Value::from(order.payment_term_id.map(|id| id.to_string())),
        _ => Value::Null,
    }
}

pub(super) fn current_custom_fields(
    ctx: &ReducerContext,
    order: &SaleOrder,
    keys: &BTreeSet<String>,
) -> Result<BTreeMap<String, RecordCustomFieldValue>, String> {
    let mut values = BTreeMap::new();
    for row in ctx
        .db
        .record_custom_field_value()
        .record_custom_field_by_org_company_record()
        .filter((&order.organization_id, &order.company_id, &order.id))
        .filter(|row| row.model == "sale_order" && keys.contains(&row.field_key))
    {
        if values.insert(row.field_key.clone(), row).is_some() {
            return Err("Sales order has ambiguous stored custom fields".into());
        }
    }
    Ok(values)
}

pub(super) fn update_standard_fields(order: &mut SaleOrder, input: &SaleOrder, fields: &[String]) {
    for field in fields {
        match field.as_str() {
            "name" => order.reference.clone_from(&input.reference),
            "client_order_ref" => order.client_order_ref.clone_from(&input.client_order_ref),
            "note" => order.note.clone_from(&input.note),
            "date_order" => order.date_order = input.date_order,
            "validity_date" => order.validity_date = input.validity_date,
            _ => {}
        }
    }
}

pub(super) fn write_custom_fields(
    ctx: &ReducerContext,
    order: &SaleOrder,
    desired: &BTreeMap<String, Value>,
    mut current: BTreeMap<String, RecordCustomFieldValue>,
    fields: &[String],
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let table = ctx.db.record_custom_field_value();
    for key in fields.iter().filter(|key| key.starts_with("custom:")) {
        let value = &desired[key];
        let previous = current.remove(key);
        if value.is_null() {
            if let Some(row) = previous {
                table.id().delete(&row.id);
                changes.push(RowChange::delete(
                    "record_custom_field_value",
                    serde_json::json!({"id": row.id}),
                ));
            }
            continue;
        }
        let next = if let Some(row) = previous {
            table.id().update(RecordCustomFieldValue {
                value_json: value.to_string(),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                ..row
            })
        } else {
            table.insert(RecordCustomFieldValue {
                id: 0,
                organization_id: order.organization_id,
                company_id: order.company_id,
                model: "sale_order".into(),
                record_id: order.id,
                field_key: key.clone(),
                value_json: value.to_string(),
                create_uid: Some(ctx.sender()),
                write_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_date: Some(ctx.timestamp),
            })
        };
        changes.push(RowChange::upsert_stdb_row(
            "record_custom_field_value",
            serde_json::json!({"id": next.id}),
            &next,
        )?);
    }
    Ok(())
}
