//! Canonical E2E prerequisite and repair seed helpers.

use crate::core::organization::company;
use crate::core::reference::{currency, currency_rate, CurrencyRate};
use crate::crm::opportunities::{opp_stage, OpportunityStage};
use crate::hr::employees::{hr_employee, HrEmployee};
use crate::inventory::product::{product, Product};
use crate::inventory::stock::{stock_picking, StockPicking};
use crate::inventory::warehouse::{stock_location, StockLocation};
use crate::sales::pricelists::{product_pricelist, ProductPricelist};
use crate::types::{DiscountPolicy, EmploymentType};
use spacetimedb::{ReducerContext, Table};

/// Keep finance and HR prerequisites available for one company in the
/// organization. Guards make this safe for fresh and preserved fixtures.
pub(super) fn ensure_finance_e2e_company_prerequisites(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or_else(|| format!("E2E fixture company {company_id} is missing"))?;
    if company.organization_id != organization_id {
        return Err(format!(
            "E2E fixture company {company_id} belongs to another organization"
        ));
    }

    let currency_id = company.currency_id;
    if !ctx.db.currency_rate().iter().any(|rate| {
        rate.organization_id == organization_id
            && rate.company_id == Some(company_id)
            && rate.from_currency_id == currency_id
            && rate.to_currency_id == currency_id
    }) {
        ctx.db.currency_rate().insert(CurrencyRate {
            id: 0,
            organization_id,
            from_currency_id: currency_id,
            to_currency_id: currency_id,
            rate: 1.0,
            inverse_rate: 1.0,
            date: ctx.timestamp,
            company_id: Some(company_id),
            created_at: ctx.timestamp,
            metadata: Some("{\"seed\":true,\"canonical\":\"finance-e2e\"}".to_string()),
        });
    }

    if !ctx.db.product_pricelist().iter().any(|pricelist| {
        pricelist.organization_id == organization_id
            && pricelist.is_active
            && (pricelist.company_id.is_none() || pricelist.company_id == Some(company_id))
    }) {
        ctx.db.product_pricelist().insert(ProductPricelist {
            id: 0,
            organization_id,
            company_id: Some(company_id),
            name: format!("E2E Pricelist {company_id}"),
            currency_id,
            discount_policy: DiscountPolicy::WithDiscount,
            is_active: true,
            created_at: ctx.timestamp,
        });
    }

    if !ctx.db.hr_employee().iter().any(|employee| {
        employee.organization_id == organization_id
            && employee.company_id == company_id
            && employee.is_active
            && employee.deleted_at.is_none()
    }) {
        ctx.db.hr_employee().insert(HrEmployee {
            id: 0,
            organization_id,
            company_id,
            user_id: None,
            resource_id: None,
            name: format!("E2E Employee {company_id}"),
            employee_number: Some(format!("E2E-{company_id}")),
            job_title: Some("Finance and Operations".to_string()),
            job_id: None,
            department_id: None,
            parent_id: None,
            coach_id: None,
            work_email: Some(format!("e2e.employee.{company_id}@lumiere.demo")),
            work_phone: None,
            mobile_phone: None,
            work_location: None,
            work_contact_partner_id: None,
            date_hired: Some(ctx.timestamp),
            date_terminated: None,
            employment_type: EmploymentType::FullTime,
            gender: None,
            birthday: None,
            marital: None,
            emergency_contact: None,
            emergency_phone: None,
            barcode: None,
            pin: None,
            image_url: None,
            color: None,
            is_active: true,
            created_at: ctx.timestamp,
            deleted_at: None,
            metadata: Some("{\"seed\":true,\"canonical\":\"finance-e2e\"}".to_string()),
        });
    }

    Ok(())
}

/// Repairs only the stable browser-fixture rows when a local database was
/// seeded by an older revision. The main seed is intentionally idempotent, so
/// this keeps rerunning the E2E setup safe without duplicating the full demo.
pub(super) fn ensure_canonical_e2e_seed_rows(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Result<(), String> {
    let seeder = ctx.sender();
    let company_ids = ctx
        .db
        .company()
        .iter()
        .filter(|company| company.organization_id == organization_id)
        .map(|company| company.id)
        .collect::<Vec<_>>();
    let company_id = company_ids
        .first()
        .copied()
        .ok_or_else(|| format!("seed organization {organization_id} has no company"))?;

    if !ctx
        .db
        .opp_stage()
        .iter()
        .any(|stage| stage.organization_id == organization_id && stage.is_won)
    {
        ctx.db.opp_stage().insert(OpportunityStage {
            id: 0,
            organization_id,
            name: "Won".to_string(),
            sequence: 10,
            probability: 100.0,
            requirements: None,
            fold: true,
            is_won: true,
            team_id: None,
            is_active: true,
            metadata: Some("{\"seed\":true,\"canonical\":\"crm-e2e\"}".to_string()),
        });
    }

    let usd_currency_id = ctx
        .db
        .currency()
        .iter()
        .find(|currency| currency.organization_id == organization_id && currency.code == "USD")
        .map(|currency| currency.id)
        .ok_or_else(|| "canonical seed requires USD currency".to_string())?;

    for company_id in &company_ids {
        ensure_finance_e2e_company_prerequisites(ctx, organization_id, *company_id)?;
    }

    let template_product = ctx
        .db
        .product()
        .iter()
        .find(|product| product.organization_id == organization_id)
        .ok_or_else(|| format!("seed organization {organization_id} has no product template"))?;

    let canonical_product_id = if let Some(product) = ctx.db.product().iter().find(|product| {
        product.organization_id == organization_id && product.name == "Seeded Product"
    }) {
        product.id
    } else {
        ctx.db
            .product()
            .insert(Product {
                id: 0,
                organization_id,
                name: "Seeded Product".to_string(),
                display_name: Some("Seeded Product".to_string()),
                code: Some("SEEDED-001".to_string()),
                default_code: Some("SEEDED-001".to_string()),
                barcode: Some("8901000000003".to_string()),
                categ_id: template_product.categ_id,
                type_: "storable".to_string(),
                uom_id: template_product.uom_id,
                uom_po_id: template_product.uom_po_id,
                description: Some("Canonical proposal lifecycle coverage product".to_string()),
                description_purchase: None,
                description_sale: Some(
                    "Seeded product for proposal conversion coverage".to_string(),
                ),
                cost_method: "standard".to_string(),
                valuation: "manual_periodic".to_string(),
                standard_price: 500.0,
                volume: 0.001,
                weight: 0.5,
                sale_ok: true,
                purchase_ok: true,
                can_be_expensed: false,
                available_in_pos: false,
                invoicing_policy: "order".to_string(),
                expense_policy: "no".to_string(),
                service_type: None,
                service_tracking: None,
                image_1920_url: None,
                image_128_url: None,
                color: None,
                priority: "normal".to_string(),
                is_published: false,
                active: true,
                responsible_id: Some(seeder),
                seller_ids: vec![],
                variant_count: 1,
                variant_attribute_ids: vec![],
                attribute_line_ids: vec![],
                value_extra_price_ids: vec![],
                product_variant_count: 1,
                product_variant_ids: vec![],
                currency_id: usd_currency_id,
                public_price: 750.0,
                list_price: 750.0,
                lst_price: 750.0,
                price: 750.0,
                pricelist_id: None,
                taxes_id: vec![],
                supplier_taxes_id: vec![],
                route_from_categ_ids: vec![],
                route_ids: vec![],
                tracking: "none".to_string(),
                description_picking: None,
                description_pickingout: None,
                description_pickingin: None,
                qty_available: 10.0,
                virtual_available: 10.0,
                incoming_qty: 0.0,
                outgoing_qty: 0.0,
                location_id: None,
                warehouse_id: None,
                has_configurable_attributes: false,
                property_account_income_id: None,
                property_account_expense_id: None,
                create_uid: seeder,
                create_date: ctx.timestamp,
                write_uid: seeder,
                write_date: ctx.timestamp,
                metadata: Some("{\"seed\":true,\"canonical\":\"proposal-e2e\"}".to_string()),
            })
            .id
    };

    let mut locations = ctx
        .db
        .stock_location()
        .iter()
        .filter(|location| location.organization_id == organization_id)
        .collect::<Vec<_>>();
    if locations.is_empty() {
        locations.push(ctx.db.stock_location().insert(StockLocation {
            id: 0,
            organization_id,
            name: "Stock".to_string(),
            complete_name: Some("WH/Stock".to_string()),
            location_id: None,
            parent_path: "".to_string(),
            child_ids: vec![],
            child_left: 0,
            child_right: 0,
            usage: "internal".to_string(),
            company_id: Some(company_id),
            scrap_location: false,
            return_location: false,
            valuation_in_account_id: None,
            valuation_out_account_id: None,
            active: true,
            comment: Some("Canonical manufacturing destination".to_string()),
            posx: 0.0,
            posy: 0.0,
            posz: 0.0,
            barcode: Some("LOC-STOCK-SEED".to_string()),
            cyclic_inventory_frequency: 0,
            last_inventory_date: None,
            next_inventory_date: None,
            location_category: "internal".to_string(),
            is_active: true,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            metadata: Some("{\"seed\":true,\"canonical\":\"manufacturing-e2e\"}".to_string()),
        }));
    }
    let source_location_id = locations
        .iter()
        .find(|location| location.usage == "supplier")
        .map(|location| location.id)
        .unwrap_or(locations[0].id);
    let destination_location_id = locations
        .iter()
        .find(|location| location.usage == "internal")
        .map(|location| location.id)
        .unwrap_or(locations[0].id);

    if !ctx.db.stock_picking().iter().any(|picking| {
        picking.organization_id == organization_id
            && picking.picking_type_id != 0
            && picking.location_id != 0
            && picking.location_dest_id != 0
    }) {
        ctx.db.stock_picking().insert(StockPicking {
            id: 0,
            organization_id,
            name: "WH/IN/SEED-0001".to_string(),
            origin: Some("E2E-CANONICAL".to_string()),
            note: Some("Canonical manufacturing fixture picking".to_string()),
            state: "done".to_string(),
            priority: "1".to_string(),
            scheduled_date: Some(ctx.timestamp),
            date: Some(ctx.timestamp),
            date_done: Some(ctx.timestamp),
            move_type: "direct".to_string(),
            company_id,
            user_id: Some(seeder),
            partner_id: None,
            contact_id: None,
            picking_type_id: 1,
            location_id: source_location_id,
            location_dest_id: destination_location_id,
            sale_id: None,
            purchase_id: None,
            backorder_id: None,
            group_id: None,
            backorder_ids: vec![],
            is_locked: true,
            is_printed: false,
            is_return: false,
            has_scrap_move: false,
            has_tracking: false,
            immediate_transfer: true,
            show_operations: true,
            show_lots_text: false,
            show_reserved: false,
            show_check_availability: false,
            show_validate: false,
            show_mark_as_todo: false,
            show_set_qty_button: false,
            show_clear_qty_button: false,
            show_lots_m2o: false,
            product_id: Some(canonical_product_id),
            lot_id: None,
            package_id: None,
            result_package_id: None,
            owner_id: None,
            display_lot_id: None,
            location_id_name: Some("Partners/Vendors".to_string()),
            location_dest_id_name: Some("WH/Stock".to_string()),
            picking_code: Some("incoming".to_string()),
            product_tracking: Some("none".to_string()),
            product_barcode: None,
            move_line_exist: false,
            has_packages: false,
            has_move_lines: false,
            has_package: false,
            has_lot: false,
            has_owner: false,
            has_entire_package_src: false,
            has_entire_package_dest: false,
            package_level_ids: vec![],
            batch_id: None,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
            metadata: Some("{\"seed\":true,\"canonical\":\"manufacturing-e2e\"}".to_string()),
        });
    }
    Ok(())
}
