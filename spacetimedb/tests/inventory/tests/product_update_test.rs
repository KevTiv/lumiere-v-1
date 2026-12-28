/// Inventory product update/delete domain tests — in-module test helpers.
use spacetimedb::ReducerContext;

use crate::core::audit::audit_log;
use crate::core::business_changes::organization_business_change;
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::data_ops::inventory_imports::import_product_csv;
use crate::inventory::product::{
    create_product_variant, delete_product, product, product_variant, update_product,
    update_product_variant, CreateProductVariantParams, ProductVariant, UpdateProductParams,
    UpdateProductVariantParams,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};

pub fn test_product_update_and_delete(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;
    let product_id = fixture.product_id;

    update_product(
        ctx,
        org_id,
        product_id,
        UpdateProductParams {
            name: Some("Harness Updated Product".to_string()),
            categ_id: None,
            standard_price: None,
            list_price: None,
            description: None,
            sale_ok: None,
            purchase_ok: None,
            available_in_pos: Some(true),
            active: None,
            is_published: None,
        },
    )?;

    let updated = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product missing after update")?;

    if updated.name != "Harness Updated Product" {
        return Err(format!(
            "Name not updated: expected Harness Updated Product, got {}",
            updated.name
        ));
    }
    if updated.display_name != Some("Harness Updated Product".to_string()) {
        return Err("display_name should mirror name after update".to_string());
    }
    if !updated.available_in_pos {
        return Err("available_in_pos should be true after update".to_string());
    }

    let has_update_audit = ctx
        .db
        .audit_log()
        .audit_by_org()
        .filter(&org_id)
        .any(|entry| {
            entry.table_name == "product"
                && entry.record_id == product_id
                && entry.action == "UPDATE"
        });
    if !has_update_audit {
        return Err("Expected UPDATE audit row for product".to_string());
    }

    verify_product_sku_correction_and_import(ctx, org_id, product_id)?;

    delete_product(ctx, org_id, product_id)?;

    let deleted = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("Product row missing after delete")?;

    if deleted.active {
        return Err("active should be false after soft delete".to_string());
    }

    let has_delete_audit = ctx
        .db
        .audit_log()
        .audit_by_org()
        .filter(&org_id)
        .any(|entry| {
            entry.table_name == "product"
                && entry.record_id == product_id
                && entry.action == "DELETE"
        });
    if !has_delete_audit {
        return Err("Expected DELETE audit row for product".to_string());
    }

    Ok(())
}

fn verify_product_sku_correction_and_import(
    ctx: &ReducerContext,
    org_id: u64,
    product_id: u64,
) -> Result<(), String> {
    let template = ctx
        .db
        .product()
        .id()
        .find(&product_id)
        .ok_or("product missing before SKU validation")?;
    let template_sku = template
        .default_code
        .as_deref()
        .ok_or("template SKU missing")?;
    let create_variant = |sku: &str| {
        create_product_variant(
            ctx,
            org_id,
            product_id,
            CreateProductVariantParams {
                name: "Reviewed variant".into(),
                attribute_value_ids: vec![],
                standard_price: 4.0,
                lst_price: 5.0,
                default_code: Some(sku.into()),
                barcode: None,
            },
        )
    };
    if create_variant(&template_sku.to_ascii_lowercase()).is_ok()
        || create_variant(" hist-source ").is_ok()
    {
        return Err("variant create accepted a duplicate or reserved SKU".into());
    }
    create_variant("OLD-BOX")?;
    let variant = ctx
        .db
        .product_variant()
        .variant_by_tmpl()
        .filter(&product_id)
        .find(|variant| variant.default_code.as_deref() == Some("OLD-BOX"))
        .ok_or("created variant not found")?;
    let variant_id = variant.id;
    ctx.db.product_variant().id().update(ProductVariant {
        default_code: Some("HIST-OLD-BOX".into()),
        display_name: Some("Retained display name".into()),
        price: 6.0,
        ..variant
    });

    let update_sku = |sku: &str| {
        update_product_variant(
            ctx,
            org_id,
            variant_id,
            UpdateProductVariantParams {
                name: None,
                standard_price: None,
                lst_price: None,
                default_code: Some(sku.into()),
                barcode: None,
                is_active: None,
            },
        )
    };
    update_sku("HIST-OLD-BOX")?;
    if update_sku(template_sku).is_ok() || update_sku("HIST-OTHER").is_ok() {
        return Err("variant update accepted a duplicate or reserved SKU".into());
    }
    update_sku(" BOX-NEW ")?;
    update_sku("BOX-NEW")?;

    let variant = ctx
        .db
        .product_variant()
        .id()
        .find(&variant_id)
        .ok_or("corrected variant not found")?;
    if variant.default_code.as_deref() != Some("BOX-NEW")
        || variant.display_name.as_deref() != Some("Retained display name")
        || variant.price != 6.0
    {
        return Err("SKU update did not preserve the exact variant fields".into());
    }
    let events: Vec<_> = ctx
        .db
        .organization_business_change()
        .organization_business_change_by_organization()
        .filter(&org_id)
        .filter(|row| row.resource == "product_variant" && row.record_id == variant_id)
        .filter(|row| row.operation == "update_product_variant")
        .collect();
    let [event] = events.as_slice() else {
        return Err("SKU correction must produce one exact history event on replay".into());
    };
    let delta: serde_json::Value =
        serde_json::from_str(&event.changes_json).map_err(|error| error.to_string())?;
    if delta
        != serde_json::json!([{
            "field": "default_code",
            "before": "HIST-OLD-BOX",
            "after": "BOX-NEW",
        }])
    {
        return Err("product variant history did not record the exact SKU correction".into());
    }
    let commit = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&org_id)
        .find(|row| row.correlation_id == format!("organization-business-change:{}", event.id))
        .ok_or("SKU correction durable commit missing")?;
    if commit.actor_identity != ctx.sender()
        || commit.row_change_count != 3
        || !ctx
            .db
            .organization_row_change()
            .organization_row_change_by_organization()
            .filter(&org_id)
            .any(|row| {
                row.commit_sequence == commit.sequence && row.table_name == "product_variant"
            })
    {
        return Err("SKU correction must commit its record and history together".into());
    }

    let csv = format!(
        "name,internal_reference,category_id,uom_id,uom_po_id\n\
         SKU rejected history,hist-csv,{0},{1},{2}\n\
         SKU rejected variant,box-new,{0},{1},{2}\n\
         SKU accepted,CANONICAL-BOX,{0},{1},{2}\n\
         SKU rejected batch,canonical-box,{0},{1},{2}",
        template.categ_id, template.uom_id, template.uom_po_id,
    );
    import_product_csv(ctx, org_id, template.currency_id, csv)?;
    let imported: Vec<_> = ctx
        .db
        .product()
        .product_by_org()
        .filter(&org_id)
        .filter(|product| product.name.starts_with("SKU "))
        .collect();
    if !matches!(imported.as_slice(), [product] if product.default_code.as_deref() == Some("CANONICAL-BOX"))
    {
        return Err("product CSV must reject reserved and repeated SKUs per row".into());
    }
    Ok(())
}
