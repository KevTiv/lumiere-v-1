//! SKU previews use the same catalog resolution and pinned vocabulary as Shop Sales.
use super::{catalog_sku::Assignment, *};
use crate::routes::import_reviews::model::ReviewItem;
use serde_json::json;

impl Catalog {
    pub(in crate::routes::import_reviews) async fn valid_categories(
        ctx: &TrustedOperationContext,
        company: u64,
    ) -> Result<BTreeSet<u64>, ApiError> {
        ctx.require_company_scope(&[company])?;
        if ["id", "organization_id", "company_id", "deleted_at"]
            .iter()
            .any(|field| {
                !has_resource_field_read_permission(
                    Some(ctx.field_access()),
                    "product-categories",
                    field,
                )
            })
        {
            return Ok(BTreeSet::new());
        }
        let org = ctx.organization_id();
        let sql=format!("SELECT id, organization_id, company_id, deleted_at FROM product_category WHERE organization_id = {org}");
        let client = ctx
            .client()
            .with_query_limits(50_000, 16 * 1024 * 1024)
            .map_err(ApiError::internal)?;
        let rows = client
            .query_sql(&sql)
            .await
            .map_err(ApiError::unavailable)?;
        Ok(rows
            .iter()
            .filter_map(|row| {
                let deleted = row.get("deletedAt").or_else(|| row.get("deleted_at"))?;
                let scope = row.get("companyId").or_else(|| row.get("company_id"))?;
                if !deleted.is_null()
                    || row_u64(row, "organizationId", "organization_id") != Ok(Some(org))
                    || (!scope.is_null()
                        && row_u64(row, "companyId", "company_id") != Ok(Some(company)))
                {
                    return None;
                }
                row_u64(row, "id", "id").ok().flatten().filter(|id| *id > 0)
            })
            .collect())
    }

    /// Ok(None) means a valid business SKU is already recorded. Failed checks
    /// stay separate from the ability to preserve the historical observation.
    pub(in crate::routes::import_reviews) fn proposal(
        &self,
        scope: (u64, u64),
        categories: &BTreeSet<u64>,
        original: &ReviewItem,
        vocabulary: Option<&product_vocabulary::Review>,
        product: &str,
        unit: &str,
    ) -> Result<Option<Assignment>, &'static str> {
        let row = ReviewedFacts {
            original,
            values: &original.proposed,
            confirmed: &[],
            fully_confirmed: true,
        };
        if row
            .value(&["product_label"], &[])
            .is_some_and(|s| normalized_name(s) != normalized_name(product))
            || row
                .value(&["source_unit", "unit", "uom"], &[])
                .is_some_and(|s| unit_key(s) != unit_key(unit))
        {
            return Err("missing_evidence");
        }
        let Some(mapping) = self
            .resolve(&row, product, None, None)
            .map_err(|_| "missing_evidence")?
        else {
            return Err("missing_product");
        };
        if let Some(evidence) = &original.product_vocabulary {
            if !vocabulary.is_some_and(|v| v.matches(evidence, self, &json!(mapping))) {
                return Err("missing_evidence");
            }
        }
        if mapping.sku.is_some() {
            return Ok(None);
        }
        let id = parse_id(&mapping.product_id).ok_or("missing_product")?;
        let variant = mapping.variant_id.as_deref().and_then(parse_id);
        let parent = &self.entries[&Key {
            product: id,
            variant: None,
        }];
        let target = &self.entries[&Key {
            product: id,
            variant,
        }];
        let category = parent
            .category
            .filter(|id| categories.contains(id))
            .ok_or("missing_evidence")?;
        let uom = parent.uom.ok_or("missing_evidence")?;
        let native_unit = self
            .units
            .get(&uom)
            .filter(|s| unit_key(s) == unit_key(unit))
            .ok_or("missing_evidence")?;
        let identity = catalog_sku::Identity {
            organization: scope.0,
            company: scope.1,
            product: id,
            name: &parent.name,
            barcode: parent.barcode.as_deref(),
            category,
            uom,
            unit: native_unit,
            variant: variant.map(|v| (v, target.name.as_str(), target.barcode.as_deref())),
        };
        identity
            .propose(|sku| self.occupied.contains(sku))
            .map(Some)
            .ok_or("missing_evidence")
    }

    pub(in crate::routes::import_reviews) fn assigned(&self, review: &Assignment) -> bool {
        let Some(product) = parse_id(&review.product_id) else {
            return false;
        };
        let variant = match &review.variant_id {
            Some(id) => match parse_id(id) {
                Some(id) => Some(id),
                None => return false,
            },
            None => None,
        };
        self.entries
            .get(&Key { product, variant })
            .is_some_and(|e| e.active && e.sku.as_deref() == Some(review.sku.as_str()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn row(values: &[(&str, &str)]) -> ReviewItem {
        serde_json::from_value(json!({
            "key":"sale","label":"Original","issue":"Review",
            "source":{"file":"source.xlsx","row":42,"sha256":"a".repeat(64)},
            "proposed":values.iter().copied().collect::<BTreeMap<_,_>>(),
            "fields":values.iter().map(|(key,value)|json!({
                "key":key,"label":key,"kind":"text","required":true,"sourceValue":value
            })).collect::<Vec<_>>(),
        }))
        .unwrap()
    }
    fn catalog() -> Catalog {
        let mut data = Catalog::from_rows(
            497,
            &[
                json!({"organizationId":497,"id":1,"active":true,"name":"Chicken","categId":2,"uomId":4}),
                json!({"organizationId":497,"id":2,"active":true,"name":"Whole","code":"0001-A","barcode":"001"}),
                json!({"organizationId":497,"id":3,"active":true,"name":"Old chicken","code":"Hist-4097"}),
                json!({"organizationId":497,"id":4,"active":false,"name":"Former","defaultCode":"chicken-wings-kg"}),
                json!({"organizationId":497,"id":5,"active":true,"name":"Fixture demo","defaultCode":"Demo"}),
                json!({"organizationId":497,"id":6,"active":true,"name":"Unclear","defaultCode":"A","code":"B"}),
            ],
            &[
                json!({"organizationId":497,"productTmplId":1,"id":7,"name":"Wings","isActive":true}),
                json!({"organizationId":497,"productTmplId":1,"id":8,"name":"Breast","isActive":false}),
                json!({"organizationId":497,"productTmplId":3,"id":9,"name":"Unarchived","isActive":true}),
            ],
        );
        data.units.insert(4, "kg".into());
        data
    }
    #[test]
    fn alias_survives_first_assignment_only_for_the_identical_product() {
        let data = catalog();
        let mut alias = data.vocabulary_entry("Inkoko", "2").unwrap();
        alias.sku = None;
        assert!(data.retains_alias(&alias));
        alias.sku = Some("REPLACED".into());
        assert!(!data.retains_alias(&alias));
        alias.sku = None;
        alias.barcode = None;
        assert!(!data.retains_alias(&alias));
    }

    #[test]
    fn conflicting_cut_and_retyped_identifiers_cannot_authorize_sku() {
        let data = catalog();
        let mut original = row(&[("product_id", "001"), ("variant_id", "7")]);
        let lookup = |item: &ReviewItem| {
            data.proposal(
                (497, 4097),
                &BTreeSet::from([2]),
                item,
                None,
                "Chicken breast",
                "kg",
            )
        };
        assert!(lookup(&original).is_err());
        original
            .proposed
            .insert("product_id".into(), Some("1".into()));
        assert!(data
            .proposal(
                (497, 4097),
                &BTreeSet::from([2]),
                &original,
                None,
                "Wings",
                "kg"
            )
            .is_err());
    }

    #[test]
    fn only_active_consistent_records_supply_evidence() {
        let data = catalog();
        let lookup = |label: &str, fields: &[(&str, &str)]| {
            data.proposal(
                (497, 4097),
                &BTreeSet::from([2]),
                &row(fields),
                None,
                label,
                "Kg",
            )
        };
        assert_eq!(
            lookup(
                "Whole",
                &[("sku", "0001-a"), ("barcode", "001"), ("product_id", "002")]
            ),
            Ok(None)
        );
        assert!(lookup("Whole", &[("sku", "0001-A"), ("code", "0002")]).is_err());
        assert!(lookup("Whole", &[("sku", "0001-A"), ("barcode", "1")]).is_err());
        for label in [
            "Old chicken",
            "Former",
            "Fixture demo",
            "Unclear",
            "Breast",
            "Unarchived",
        ] {
            assert!(lookup(label, &[]).is_err());
        }
    }
    #[test]
    fn reserves_inactive_codes_and_requires_unit_and_category() {
        let data = catalog();
        let lookup = |unit: &str, category| {
            data.proposal(
                (497, 4097),
                &BTreeSet::from([category]),
                &row(&[]),
                None,
                "Wings",
                unit,
            )
        };
        let proposal = lookup("kg", 2).unwrap().unwrap();
        assert_eq!(proposal.sku, "CHICKEN-WINGS-KG-V7");
        assert_eq!(proposal.variant_id.as_deref(), Some("7"));
        assert!(!data.assigned(&proposal));
        assert_eq!(lookup("pieces", 2), Err("missing_evidence"));
        assert_eq!(lookup("kg", 3), Err("missing_evidence"));
    }
}
