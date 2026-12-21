//! Resolve only typed references. Numbers in quantities, dates, notes and
//! customer references cannot be reused as unrelated record identifiers.
use super::{ActionDraftRequest, ActorCredentials, AppState, EntityRef};
use crate::harness::{
    record_lookup::{lookup_named_record, RecordLookup},
    snapshot::fetch_authorized_live_snapshots,
};
use regex::Regex;
use serde_json::{json, Value};
use std::sync::LazyLock;

static SELECTION: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
    r#"(?ix)
    (?:^|[\s,;(])
    (?:(?<count>[0-9]+(?:\.[0-9]+)?)\s+(?:of\s+)?)?
    (?<role>customer|partner|contact|product|warehouse|pricelist|currency|sales\s+unit|unit|uom|quantity|qty)
    (?:[\s_]+(?:id|named)\b)?[\s:=\#]+
    (?:"(?<label>[^"\r\n]{1,120})"|(?<number>[0-9]+(?:\.[0-9]+)?)\b)
    |(?:^|[\s,;(])(?:client[_\s]+order[_\s]+ref|reference)\b[\s:=\#]+
    (?:"(?<quoted_ref>[^"\r\n]{1,120})"|(?<reference>[^\s,;()"]+))
    |"[^"\r\n]*"
    "#).expect("constant sales selection grammar")
});

#[derive(Debug)]
struct Selection {
    role: &'static str,
    id: Option<u64>,
    label: Option<String>,
    quantity: Option<f64>,
}

fn selections(query: &str) -> Result<Vec<Selection>, String> {
    let mut result: Vec<Selection> = Vec::new();
    for cap in SELECTION.captures_iter(query) {
        if let Some(value) = cap.name("quoted_ref").or_else(|| cap.name("reference")) {
            let reference = if cap.name("quoted_ref").is_some() {
                value.as_str().trim()
            } else {
                value.as_str().trim_end_matches('.')
            };
            if reference.is_empty()
                || reference.len() > 120
                || result.iter().any(|v| v.role == "client_order_ref")
            {
                return Err("Specify one customer order reference of at most 120 bytes.".into());
            }
            result.push(Selection {
                role: "client_order_ref",
                label: Some(reference.to_owned()),
                id: None,
                quantity: None,
            });
            continue;
        }
        let Some(role) = cap.name("role") else {
            continue;
        };
        let number = cap.name("number").map(|m| m.as_str());
        let role = match role.as_str().to_ascii_lowercase().as_str() {
            "customer" | "partner" | "contact" => "partner_id",
            "product" => "product_id",
            "warehouse" => "warehouse_id",
            "pricelist" => "pricelist_id",
            "currency" => "currency_id",
            "qty" | "quantity" => {
                let item = result
                    .iter_mut()
                    .rev()
                    .find(|r| r.role == "product_id")
                    .filter(|r| r.quantity.is_none())
                    .ok_or("Specify one quantity per product.")?;
                item.quantity = number.and_then(|n| n.parse().ok());
                continue;
            }
            _ => "uom_id",
        };
        let label = cap.name("label").map(|m| m.as_str().trim().to_owned());
        let id = number
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|id| *id != 0);
        if id.is_none()
            && !(matches!(role, "partner_id" | "product_id")
                && label.as_ref().is_some_and(|label| !label.is_empty()))
        {
            return Err(format!("Select a valid {role}."));
        }
        let quantity = cap.name("count").and_then(|v| v.as_str().parse().ok());
        result.push(Selection {
            role,
            id,
            label,
            quantity,
        });
    }
    for role in ["partner_id", "pricelist_id", "warehouse_id", "currency_id"] {
        if result.iter().filter(|v| v.role == role).count() != 1 {
            return Err(format!(
                "Specify one {role}. Customer and product names must be in double quotes."
            ));
        }
    }
    let items = result.iter().filter(|v| v.role == "product_id").count();
    if !(1..=12).contains(&items)
        || result.iter().filter(|v| v.role == "uom_id").count() != items
        || result.iter().any(|v| {
            v.role == "product_id" && !v.quantity.is_some_and(|q| q.is_finite() && q > 0.0)
        })
    {
        return Err("Specify a quantity, product and sales unit for each line, for example Add 2 of product ID 47 in sales unit ID 6.".into());
    }
    Ok(result)
}

fn terms(selections: &[Selection]) -> Result<Value, String> {
    let mut values = json!({});
    let mut lines = Vec::new();
    for field in selections {
        if field.role == "client_order_ref" {
            values[field.role] = json!(field.label);
            continue;
        }
        let id = field.id.ok_or("unresolved record")?;
        match field.role {
            "product_id" => lines.push(json!({"product_id":id, "quantity":field.quantity})),
            "uom_id" => {
                let line = lines
                    .last_mut()
                    .filter(|line| line.get("uom_id").is_none())
                    .ok_or("Place each sales unit after its product.")?;
                line["uom_id"] = json!(id);
            }
            other => values[other] = json!(id),
        }
    }
    values["order_lines"] = Value::Array(lines);
    Ok(values)
}

pub(super) async fn resolve(
    state: &AppState,
    req: &ActionDraftRequest,
    actor: &ActorCredentials,
) -> Result<Value, String> {
    let org = req.org_id.ok_or("missing organization")?;
    let mut selected = selections(&req.query)?;
    let mut refs = vec![];
    for field in &mut selected {
        let entity = match field.role {
            "partner_id" => "contact",
            "product_id" => "product",
            _ => continue,
        };
        if !req.allowed_entity_types.is_empty()
            && !req.allowed_entity_types.iter().any(|v| v == entity)
        {
            return Err(format!("Enable {entity} reads for this quotation."));
        }
        if let Some(label) = &field.label {
            field.id =
                match lookup_named_record(state, actor, org, req.company_id, entity, label).await {
                    Ok(RecordLookup::Match(row)) => Some(row.entity_id),
                    Ok(RecordLookup::Ambiguous(_)) => {
                        return Err(format!(
                            "More than one {entity} matches. Specify its record ID."
                        ))
                    }
                    _ => {
                        return Err(format!(
                            "Could not verify the {entity} name. Check access or supply its ID."
                        ))
                    }
                };
        }
        refs.push(EntityRef {
            entity_type: entity.to_owned(),
            entity_id: field.id.ok_or("missing record")?,
            priority: 1.0,
        });
    }
    let visible = fetch_authorized_live_snapshots(state, actor, org, req.company_id, &refs)
        .await
        .map_err(|_| "Could not verify the customer and products in this company.")?;
    if refs.iter().any(|r| {
        !visible
            .iter()
            .any(|s| s.entity_type == r.entity_type && s.entity_id == r.entity_id)
    }) {
        return Err("Select a readable customer and products in this company.".into());
    }
    // Send only resolved IDs to the model. Contact fields such as phone and
    // email and product list prices are unnecessary for a proposal.
    terms(&selected)
}

pub(super) fn verify(expected: &Value, actual: &Value) -> Result<(), String> {
    let lines = actual["order_lines"]
        .as_array()
        .ok_or("missing quotation lines")?;
    let requested = expected["order_lines"]
        .as_array()
        .ok_or("missing requested lines")?;
    if [
        "partner_id",
        "currency_id",
        "pricelist_id",
        "warehouse_id",
        "client_order_ref",
    ]
    .iter()
    .any(|k| expected[k] != actual[k])
        || ["partner_invoice_id", "partner_shipping_id"]
            .iter()
            .any(|k| actual.get(k).is_some_and(|v| v != &expected["partner_id"]))
        || lines.len() != requested.len()
        || lines.iter().zip(requested).any(|(a, b)| {
            a["product_id"] != b["product_id"]
                || a["uom_id"] != b["uom_id"]
                || a["quantity"].as_f64() != b["quantity"].as_f64()
        })
    {
        return Err("The generated quotation did not match the selected records and quantities. Check the request and try again.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const REQUEST: &str = "@create sales order for customer ID 24, pricelist ID 3, currency ID 1, warehouse ID 5. Add 2 of product ID 47 in sales unit ID 6. Reference 79";
    #[test]
    fn unrelated_numbers_and_overrides_cannot_authorize_terms() {
        let order = terms(&selections(REQUEST).unwrap()).unwrap();
        assert_eq!(order["order_lines"][0]["product_id"], 47);
        assert!(verify(&order, &order).is_ok());
        for key in [
            "partner_id",
            "warehouse_id",
            "currency_id",
            "pricelist_id",
            "partner_shipping_id",
        ] {
            let mut changed = order.clone();
            changed[key] = json!(79);
            assert!(verify(&order, &changed).is_err());
        }
        for key in ["product_id", "quantity", "uom_id"] {
            let mut changed = order.clone();
            changed["order_lines"][0][key] = json!(24);
            assert!(verify(&order, &changed).is_err());
        }
        for bad in ["customer ID 24", "2 of", "sales unit ID 6", "product ID 47"] {
            assert!(selections(&REQUEST.replace(bad, "")).is_err());
        }
        assert!(selections(&format!("{REQUEST} customer 79")).is_err());
    }
    #[test]
    fn references_are_data_and_cannot_be_substituted_or_invented() {
        let base = REQUEST.replace("Reference 79", "");
        let plain = terms(&selections(&base).unwrap()).unwrap();
        let explicit =
            terms(&selections(&format!("{base}client_order_ref QUOTE-204.")).unwrap()).unwrap();
        assert_eq!(explicit["client_order_ref"], "QUOTE-204");
        assert!(verify(&explicit, &plain).is_err());
        assert!(verify(&plain, &explicit).is_err());
        let quoted = terms(
            &selections(&format!(
                r#"{base}client_order_ref "customer 42 product 17""#
            ))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(quoted["client_order_ref"], "customer 42 product 17");
        assert!(verify(&quoted, &explicit).is_err());
        assert!(selections(&format!("{REQUEST} client_order_ref 92")).is_err());
    }

    #[test]
    fn labels_and_multiple_lines_are_bound_separately() {
        let request = REQUEST
            .replace("ID 24", r#"named "Shop 24""#)
            .replace("ID 47", r#""Tea 47""#);
        let mut selected =
            selections(&format!("{request}. Add 3.5 of product 17 in unit 8")).unwrap();
        assert_eq!(selected[0].label.as_deref(), Some("Shop 24"));
        assert_eq!(selected[4].label.as_deref(), Some("Tea 47"));
        assert!(terms(&selected).is_err());
        selected[0].id = Some(41);
        selected[4].id = Some(51);
        let order = terms(&selected).unwrap();
        assert_eq!(
            order["order_lines"][1],
            json!({"product_id":17,"quantity":3.5,"uom_id":8})
        );
    }
}
