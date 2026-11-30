use serde_json::Value;

use super::canonical_name;
use crate::{
    error::ApiError,
    query_exec::{execute_resource_query_for_company, row_u64},
    state::AppState,
    trusted_context::TrustedOperationContext,
};

#[derive(Debug, PartialEq, Eq)]
pub(super) struct Product {
    pub id: String,
    pub name: String,
    pub sku: Option<String>,
    name_key: String,
    barcode: Option<String>,
    unit_id: u64,
}

#[derive(Default)]
pub(super) struct Catalog {
    products: Vec<Product>,
    units: Vec<(u64, String, String)>,
}

fn text<'a>(row: &'a Value, camel: &str, snake: &str) -> Option<&'a str> {
    row.get(camel)
        .or_else(|| row.get(snake))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
}

fn id(row: &Value, camel: &str, snake: &str) -> Option<u64> {
    row_u64(row, camel, snake)
        .ok()
        .flatten()
        .filter(|id| *id > 0)
}

fn in_organization(row: &Value, organization: u64) -> bool {
    id(row, "organizationId", "organization_id") == Some(organization)
}

fn operational_sku(value: &str) -> bool {
    !value
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("HIST-"))
}

impl Catalog {
    pub async fn read(
        state: &AppState,
        context: &TrustedOperationContext,
        company: u64,
    ) -> Result<Self, ApiError> {
        context.require_company_scope(&[company])?;
        let organization = context.organization_id();
        let read = |resource| {
            execute_resource_query_for_company(
                &state.stdb,
                resource,
                organization,
                context.actor_identity(),
                Some(context.field_access()),
                Some(company),
            )
        };
        let (products, units) = tokio::try_join!(read("products"), read("uoms"))?;
        Ok(Self::from_rows(organization, &products, &units))
    }

    pub(super) fn from_rows(organization: u64, products: &[Value], units: &[Value]) -> Self {
        let products = products
            .iter()
            .filter_map(|row| {
                if !in_organization(row, organization) || row["active"].as_bool() != Some(true) {
                    return None;
                }
                let sku =
                    text(row, "defaultCode", "default_code").or_else(|| text(row, "code", "code"));
                if sku.is_some_and(|sku| !operational_sku(sku)) {
                    return None;
                }
                let name = text(row, "name", "name")?;
                Some(Product {
                    id: id(row, "id", "id")?.to_string(),
                    name: name.to_owned(),
                    sku: sku.map(str::to_owned),
                    name_key: canonical_name(name),
                    barcode: text(row, "barcode", "barcode").map(str::to_owned),
                    unit_id: id(row, "uomId", "uom_id")?,
                })
            })
            .collect();
        let units = units
            .iter()
            .filter_map(|row| {
                if !in_organization(row, organization)
                    || row
                        .get("isActive")
                        .or_else(|| row.get("is_active"))
                        .and_then(Value::as_bool)
                        != Some(true)
                {
                    return None;
                }
                Some((
                    id(row, "id", "id")?,
                    canonical_name(text(row, "name", "name").unwrap_or_default()),
                    canonical_name(text(row, "symbol", "symbol").unwrap_or_default()),
                ))
            })
            .collect();
        Self { products, units }
    }

    /// Exact matches can enrich a reviewed observation. Similar spellings and
    /// conflicting catalog or unit evidence require a separate review decision.
    pub fn resolve(
        &self,
        label: &str,
        unit: Option<&str>,
    ) -> Result<Option<&Product>, &'static str> {
        let label = label.trim();
        let name = canonical_name(label);
        if name.is_empty() || !operational_sku(label) {
            return Ok(None);
        }
        let mut candidates = self.products.iter().filter(|product| {
            product
                .sku
                .as_deref()
                .is_some_and(|sku| sku.eq_ignore_ascii_case(label))
                || product.barcode.as_deref() == Some(label)
                || product.name_key == name
        });
        let Some(product) = candidates.next() else {
            return Ok(None);
        };
        if candidates.next().is_some() {
            return Err("Several active products share this name or identifier. Confirm a distinct SKU in the source review.");
        }
        if let Some(unit) = unit {
            let unit = canonical_name(unit);
            let mut units = self
                .units
                .iter()
                .filter(|(_, name, symbol)| !unit.is_empty() && (&unit == name || &unit == symbol));
            let Some((unit_id, _, _)) = units.next() else {
                // Preserve an observation with a source unit the catalog does
                // not recognize, without asserting a catalog product link.
                return Ok(None);
            };
            if units.next().is_some() || *unit_id != product.unit_id {
                return Err("The recorded sale unit conflicts with the product catalog. Verify both before saving.");
            }
        }
        Ok(Some(product))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn matches_authorized_active_products_by_sku_barcode_and_exact_name() {
        let products = [
            json!({"id":"9007199254740993","organizationId":42,"active":true,"name":"Steak fillet","defaultCode":"ST-1","barcode":"00123","uomId":7}),
            json!({"id":"2","organizationId":99,"active":true,"name":"Steak fillet","defaultCode":"ST-1","uomId":7}),
            json!({"id":"3","organizationId":42,"active":false,"name":"Steak fillet","uomId":7}),
            json!({"id":"4","organizationId":42,"active":true,"name":"Old steak","defaultCode":"hist-123","uomId":7}),
        ];
        let units = [
            json!({"id":7,"organizationId":42,"isActive":true,"name":"Kilogram","symbol":"kg"}),
            json!({"id":8,"organizationId":42,"isActive":true,"name":"Piece","symbol":"pc"}),
            json!({"id":99,"organizationId":99,"isActive":true,"name":"Kilogram","symbol":"kg"}),
        ];
        let catalog = Catalog::from_rows(42, &products, &units);
        for label in ["STEAK-FILLET", "st-1", "00123"] {
            let product = catalog.resolve(label, Some("KG")).unwrap().unwrap();
            assert_eq!(product.id, "9007199254740993");
            assert_eq!(product.sku.as_deref(), Some("ST-1"));
        }
        assert!(catalog.resolve("Steak fillet", Some("Piece")).is_err());
        assert!(catalog
            .resolve("Steak fillet", Some("unknown unit"))
            .unwrap()
            .is_none());
        for label in ["Steak fllet", "Old steak", "HIST-123", "123"] {
            assert!(catalog.resolve(label, None).unwrap().is_none());
        }
    }

    #[test]
    fn holds_conflicting_identifier_and_name_even_if_each_is_exact() {
        let products = [
            json!({"id":1,"organization_id":42,"active":true,"name":"Steak","default_code":"S","uom_id":7}),
            json!({"id":2,"organization_id":42,"active":true,"name":"S","default_code":"OTHER","uom_id":7}),
        ];
        let catalog = Catalog::from_rows(42, &products, &[]);
        assert!(catalog.resolve("s", None).is_err());
    }
}
