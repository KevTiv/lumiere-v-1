//! The changeset adapter only accepts server-selected rows and native preview digests.
use super::super::model::{FieldKind, ReviewField, ReviewItem};
use super::super::StorageScope;
use super::{write, BackfillLookups, Catalog, Module, PreparedTask, Selection, WriteBody};
use crate::{error::ApiError, trusted_context::TrustedOperationContext};
use serde_json::Value;
use std::collections::BTreeMap;

// Values come exclusively from the comparison worker. Preserve every original
// field, including source identifiers checked by the catalog and duplicate owner.
pub(super) type Evidence = BTreeMap<i64, Value>;
pub(super) fn project_legacy(
    item: &mut ReviewItem,
    values: &mut BTreeMap<String, Option<String>>,
    changes: &Value,
) {
    for (field, key, kind) in [
        ("start", "sale_date", FieldKind::Date),
        ("shop", "shop", FieldKind::Text),
        ("product", "product_label", FieldKind::Text),
        ("unit", "source_unit", FieldKind::Text),
        ("quantity", "sold_quantity", FieldKind::Decimal),
        ("unitPrice", "sale_unit_price", FieldKind::Decimal),
        ("amount", "sale_amount", FieldKind::Decimal),
        ("currency", "currency_code", FieldKind::Text),
    ] {
        if values.contains_key(key) || item.fields.iter().any(|f| f.key == key) {
            continue;
        }
        let Some(value) = changes
            .as_array()
            .and_then(|rows| rows.iter().find(|r| r["field"] == field))
            .and_then(|r| r["after"].as_str())
        else {
            continue;
        };
        values.insert(key.into(), Some(value.into()));
        item.fields.push(ReviewField {
            key: key.into(),
            label: field.into(),
            kind,
            source_value: None,
            source_column: None,
            required: true,
            options: vec![],
            export: false,
        });
    }
}

use tokio_postgres::Transaction;

pub(in crate::routes::import_reviews) struct ShopSales<'a> {
    task: &'a str,
    creator: &'a str,
    viewer: StorageScope<'a>,
    lookups: BackfillLookups,
    evidence: Evidence,
}

impl<'a> ShopSales<'a> {
    pub(in crate::routes::import_reviews) async fn load(
        ctx: &TrustedOperationContext,
        viewer: StorageScope<'a>,
        creator: &'a str,
        task: &'a str,
    ) -> Result<Self, ApiError> {
        let catalog = Catalog::load(ctx, viewer.company).await?;
        Ok(Self::with_catalog(viewer, creator, task, catalog))
    }

    pub(in crate::routes::import_reviews) fn with_catalog(
        viewer: StorageScope<'a>,
        creator: &'a str,
        task: &'a str,
        catalog: Catalog,
    ) -> Self {
        Self {
            evidence: BTreeMap::new(),
            task,
            creator,
            viewer,
            lookups: BackfillLookups {
                catalog,
                ..Default::default()
            },
        }
    }

    pub(in crate::routes::import_reviews) fn include(&mut self, item: i64, changes: &Value) {
        self.evidence.insert(item, changes.clone());
    }

    pub(in crate::routes::import_reviews) async fn rows(
        &self,
        tx: &Transaction<'_>,
        batch: i64,
        rows: &[(i64, i32, Option<String>)],
        preview: bool,
    ) -> Result<Value, ApiError> {
        let rows = rows
            .iter()
            .map(|(item, revision, digest)| Selection {
                item_id: item.to_string(),
                revision: *revision,
                expected_digest: digest.clone(),
                product_id: None,
                variant_id: None,
                customer_id: None,
                duplicate_approval: None,
            })
            .collect();
        let body = WriteBody {
            company_id: self.viewer.company,
            module: Module::ShopSales,
            rows,
            preview,
        };
        let task = PreparedTask {
            actor: self.creator,
            request: self.task,
        };
        write::apply_rows(
            tx,
            self.viewer,
            batch,
            body,
            Some(task),
            &self.lookups,
            Some(&self.evidence),
        )
        .await
    }
}
