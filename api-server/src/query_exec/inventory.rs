//! Scoped inventory query handlers.

use super::company_scope::resolve_inventory_company_id;
use super::row_values::{row_company_matches, row_u64};
use crate::error::ApiError;
use serde_json::Value;
use std::collections::HashSet;
use stdb_auth::registry_get;
use stdb_auth::resolve_http_sql_columns;
use stdb_auth::select_company_scoped_sql;
use stdb_auth::FieldAccessContext;
use stdb_client::StdbClient;

pub(super) fn filter_inventory_company_rows(
    resource: &str,
    company_id: u64,
    rows: &mut Vec<Value>,
) {
    // product-categories with no company_id are org-shared and visible to all
    // company members within the organization.
    let allow_shared = matches!(resource, "product-categories");
    rows.retain(|row| row_company_matches(row, company_id, allow_shared));
}

pub(super) async fn filter_warehouse_owned_company_rows(
    client: &StdbClient,
    organization_id: u64,
    company_id: u64,
    rows: &mut Vec<Value>,
) -> Result<(), ApiError> {
    let warehouses = client
        .query_sql(&format!(
            "SELECT id FROM warehouse WHERE organization_id = {organization_id} AND company_id = {company_id}"
        ))
        .await
        .map_err(ApiError::internal)?;
    let warehouse_ids = warehouses
        .iter()
        .filter_map(|warehouse| row_u64(warehouse, "id", "id").ok().flatten())
        .collect();
    retain_warehouse_owned_rows(rows, &warehouse_ids);
    Ok(())
}

pub(super) fn retain_warehouse_owned_rows(rows: &mut Vec<Value>, warehouse_ids: &HashSet<u64>) {
    rows.retain(|row| {
        row_u64(row, "warehouseId", "warehouse_id")
            .ok()
            .flatten()
            .is_some_and(|warehouse| warehouse_ids.contains(&warehouse))
    });
}

pub(super) async fn filter_product_company_rows(
    client: &StdbClient,
    organization_id: u64,
    company_id: u64,
    rows: &mut Vec<Value>,
) -> Result<(), ApiError> {
    if rows.is_empty() {
        return Ok(());
    }
    let categories = client
        .query_sql(&format!(
            "SELECT id, company_id FROM product_category WHERE organization_id = {organization_id}"
        ))
        .await
        .map_err(ApiError::internal)?;
    let allowed_category_ids = categories
        .iter()
        .filter(|category| row_company_matches(category, company_id, true))
        .filter_map(|category| row_u64(category, "id", "id").ok().flatten())
        .collect();
    retain_company_product_rows(rows, &allowed_category_ids);
    Ok(())
}

pub(super) fn retain_company_product_rows(
    rows: &mut Vec<Value>,
    allowed_category_ids: &HashSet<u64>,
) {
    rows.retain(|row| match row_u64(row, "categId", "categ_id") {
        Ok(Some(0)) | Ok(None) => true,
        Ok(Some(categ_id)) => allowed_category_ids.contains(&categ_id),
        Err(_) => false,
    });
}

fn filter_pos_config_rows(company_id: u64, rows: &mut Vec<Value>) {
    rows.retain(|row| row_company_matches(row, company_id, false));
}

fn pos_config_ids_for_company(config_rows: &[Value], company_id: u64) -> HashSet<u64> {
    config_rows
        .iter()
        .filter(|row| row_company_matches(row, company_id, false))
        .filter_map(|row| row_u64(row, "id", "id").ok().flatten())
        .filter(|id| *id > 0)
        .collect()
}

fn filter_pos_session_rows(config_ids: &HashSet<u64>, rows: &mut Vec<Value>) {
    rows.retain(|row| {
        row_u64(row, "configId", "config_id")
            .ok()
            .flatten()
            .is_some_and(|id| config_ids.contains(&id))
    });
}

pub(super) async fn read_pos_configs(
    client: &StdbClient,
    company_id: u64,
    fa: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    let col = resolve_http_sql_columns("pos-configs", fa).map_err(ApiError::Internal)?;
    let sql = format!("SELECT {} FROM pos_config", col.join(", "));
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    filter_pos_config_rows(company_id, &mut rows);
    rows.sort_by(|a, b| {
        let an = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let bn = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
        an.cmp(bn)
    });
    Ok(rows)
}

pub(super) async fn read_pos_sessions(
    client: &StdbClient,
    company_id: u64,
    fa: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    // Two-level scoping: company -> pos_config -> pos_session. SpacetimeDB SQL does
    // not support `IN (...)`, so resolve both levels in Rust.
    let config_rows = client
        .query_sql("SELECT id, company_id FROM pos_config")
        .await
        .map_err(ApiError::internal)?;
    let config_set = pos_config_ids_for_company(&config_rows, company_id);
    if config_set.is_empty() {
        return Ok(vec![]);
    }

    let col = resolve_http_sql_columns("pos-sessions", fa).map_err(ApiError::Internal)?;
    let sql = format!("SELECT {} FROM pos_session", col.join(", "));
    let mut rows = client.query_sql(&sql).await.map_err(ApiError::internal)?;
    filter_pos_session_rows(&config_set, &mut rows);
    rows.sort_by(|a, b| {
        let asa = a
            .get("startAt")
            .and_then(|v| v.as_f64())
            .or_else(|| {
                a.get("startAt")
                    .and_then(|x| x.as_str())
                    .and_then(|s| s.parse().ok())
            })
            .unwrap_or(0.0);
        let bsa = b
            .get("startAt")
            .and_then(|v| v.as_f64())
            .or_else(|| {
                b.get("startAt")
                    .and_then(|x| x.as_str())
                    .and_then(|s| s.parse().ok())
            })
            .unwrap_or(0.0);
        bsa.partial_cmp(&asa).unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(rows)
}

pub(super) async fn read_delivery_carriers(
    client: &StdbClient,
    resource: &str,
    organization_id: u64,
    identity_hex: &str,
    requested_company_id: Option<u64>,
    fa: Option<&FieldAccessContext>,
) -> Result<Vec<Value>, ApiError> {
    let cid =
        resolve_inventory_company_id(client, organization_id, identity_hex, requested_company_id)
            .await?;
    let reg = registry_get(resource)
        .ok_or_else(|| ApiError::NotFound(format!("unknown resource: {resource}")))?;
    let sql = select_company_scoped_sql(resource, &reg.table, cid, fa, "", "")
        .map_err(ApiError::Internal)?;
    return client.query_sql(&sql).await.map_err(ApiError::internal);
}

pub(super) async fn read_picking_batches(
    client: &StdbClient,
    resource: &str,
    fa: Option<&FieldAccessContext>,
    inventory_company_id: Option<u64>,
) -> Result<Vec<Value>, ApiError> {
    // inventory_company_id is already resolved for this resource above
    let cid = inventory_company_id.expect("picking-batches is an inventory resource");
    let reg = registry_get(resource)
        .ok_or_else(|| ApiError::NotFound(format!("unknown resource: {resource}")))?;
    let sql = select_company_scoped_sql(resource, &reg.table, cid, fa, "", "")
        .map_err(ApiError::Internal)?;
    return client.query_sql(&sql).await.map_err(ApiError::internal);
}

pub(super) fn sort_inventory_rows(resource: &str, rows: &mut [Value]) {
    match resource {
        "quality-alerts" => {
            rows.sort_by(|a, b| {
                let ai = a.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                let bi = b.get("id").and_then(|v| v.as_u64()).unwrap_or(0);
                bi.cmp(&ai)
            });
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn warehouse_owned_rows_follow_their_warehouse_company() {
        let mut rows = vec![
            json!({"id": 1, "warehouse_id": 6}),
            json!({"id": 2, "warehouseId": "7"}),
            json!({"id": 3, "warehouse_id": 8}),
            json!({"id": 4, "warehouse_id": null}),
        ];
        retain_warehouse_owned_rows(&mut rows, &HashSet::from([6, 7]));
        assert_eq!(
            rows,
            vec![
                json!({"id": 1, "warehouse_id": 6}),
                json!({"id": 2, "warehouseId": "7"}),
            ]
        );
    }

    #[test]
    fn warehouse_geo_requires_an_authorized_warehouse() {
        let mut rows =
            vec![json!({"id": 1, "warehouse_id": 6, "latitude": 0.0, "longitude": 30.0})];
        retain_warehouse_owned_rows(&mut rows, &HashSet::new());
        assert!(rows.is_empty());
    }

    #[test]
    fn company_product_rows_retain_selected_shared_and_uncategorized_only() {
        let categories = [
            json!({"id": 10, "companyId": 4098}),
            json!({"id": 11, "company_id": {"none": []}}),
            json!({"id": 12, "companyId": 4097}),
        ];
        let allowed: HashSet<u64> = categories
            .iter()
            .filter(|cat| row_company_matches(cat, 4098, true))
            .filter_map(|cat| row_u64(cat, "id", "id").ok().flatten())
            .collect();
        let mut rows = vec![
            json!({"id": 1, "name": "[Farm UI] Broiler Feed", "categId": 10}),
            json!({"id": 2, "name": "Shared Product", "categ_id": "11"}),
            json!({"id": 3, "name": "Other Co Product", "categId": 12}),
            json!({"id": 4, "name": "Zero Category", "categId": 0}),
            json!({"id": 5, "name": "Masked Category"}),
            json!({"id": 6, "name": "Malformed Category", "categId": "bad"}),
        ];
        retain_company_product_rows(&mut rows, &allowed);
        let ids: Vec<u64> = rows
            .iter()
            .filter_map(|row| row.get("id").and_then(Value::as_u64))
            .collect();
        assert_eq!(ids, vec![1, 2, 4, 5]);
    }

    #[test]
    fn pos_configs_and_sessions_filter_to_selected_company() {
        let mut configs = vec![
            json!({"id": 1, "companyId": 10}),
            json!({"id": 2, "company_id": "10"}),
            json!({"id": 3, "companyId": 20}),
            json!({"id": 4}),
        ];
        let config_ids = pos_config_ids_for_company(&configs, 10);
        assert_eq!(config_ids, HashSet::from([1, 2]));

        filter_pos_config_rows(10, &mut configs);
        assert_eq!(
            configs
                .iter()
                .map(|r| r["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            vec![1, 2]
        );

        let mut sessions = vec![
            json!({"id": 100, "configId": 1}),
            json!({"id": 101, "config_id": "2"}),
            json!({"id": 102, "configId": 3}),
            json!({"id": 103}),
        ];
        filter_pos_session_rows(&config_ids, &mut sessions);
        assert_eq!(
            sessions
                .iter()
                .map(|r| r["id"].as_u64().unwrap())
                .collect::<Vec<_>>(),
            vec![100, 101]
        );
    }
}
