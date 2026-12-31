//! Record ids are guessable, so every reducer that loads one by id must prove
//! the record belongs to the caller's organization. The caller here holds full
//! permissions in both organizations: only record ownership can reject it.
use spacetimedb::{ReducerContext, Table};

use crate::accounting::bank_reconciliation::{
    account_bank_statement, account_bank_statement_line, apply_reconciliation_rules,
    AccountBankStatement, AccountBankStatementLine,
};
use crate::accounting::chart_of_accounts::{
    account_account_type, update_account_account_type, AccountAccountType,
    UpdateAccountAccountTypeParams,
};
use crate::core::organization::{company, update_company_hierarchy, UpdateCompanyHierarchyParams};
use crate::core::privacy::{
    create_data_classification, create_data_classification_rule, data_classification,
    CreateDataClassificationParams, CreateDataClassificationRuleParams,
};
use crate::inventory::product::{
    create_product_supplier_info, product, CreateProductSupplierInfoParams,
};
use crate::inventory::tracking::{
    create_traceability_report, run_traceability_report, stock_traceability_report,
    CreateStockTraceabilityReportParams,
};
use crate::inventory::warehouse::{
    create_stock_location, create_stock_route, create_stock_rule, delete_stock_location,
    delete_stock_route, delete_stock_rule, delete_warehouse, stock_location, stock_route,
    stock_rule, update_stock_route, update_stock_rule, warehouse, CreateStockLocationParams,
    CreateStockRouteParams, CreateStockRuleParams, UpdateStockRouteParams, UpdateStockRuleParams,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::{AccountInternalGroup, BankStatementState};

/// Require an ownership rejection specifically, so an unrelated failure cannot pass.
fn rejected(label: &str, result: Result<(), String>) -> Result<(), String> {
    match result {
        Err(error) if error.contains("belong") => Ok(()),
        Err(error) => Err(format!("{label}: rejected for the wrong reason: {error}")),
        Ok(()) => Err(format!("{label}: accepted another organization's record")),
    }
}

fn rule_params(location: u64, route: Option<u64>) -> CreateStockRuleParams {
    CreateStockRuleParams {
        name: "Isolation rule".into(),
        action: "pull".into(),
        location_dest_id: location,
        picking_type_id: 0,
        procure_method: "make_to_stock".into(),
        auto: "manual".into(),
        group_propagation_option: "none".into(),
        active: true,
        propagate_cancel: false,
        notify_stock: false,
        sequence: 1,
        route_sequence: 1,
        delay: 0,
        route_id: route,
        location_src_id: None,
        location_id: None,
        group_id: None,
        warehouse_id: None,
        propagate_warehouse_id: None,
        company_id: None,
        metadata: None,
    }
}

fn rename_route() -> UpdateStockRouteParams {
    UpdateStockRouteParams {
        name: Some("Renamed route".into()),
        sequence: None,
        active: None,
        product_selectable: None,
        warehouse_selectable: None,
        sale_selectable: None,
        purchase_selectable: None,
        metadata: None,
    }
}

fn rename_rule() -> UpdateStockRuleParams {
    UpdateStockRuleParams {
        name: Some("Renamed rule".into()),
        action: None,
        active: None,
        sequence: None,
        delay: None,
        propagate_cancel: None,
        notify_stock: None,
        metadata: None,
    }
}

pub fn test_foreign_record_ids_are_rejected(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let attacker = OrgFixture::seed_minimal(ctx)?;
    let victim = OrgFixture::seed_minimal(ctx)?;
    let (org_a, org_b) = (attacker.organization_id, victim.organization_id);

    warehouse_records(ctx, &attacker, &victim)?;

    // Traceability reports
    create_traceability_report(
        ctx,
        org_b,
        CreateStockTraceabilityReportParams {
            name: "Victim report".into(),
            date_from: ctx.timestamp,
            date_to: ctx.timestamp,
            product_ids: vec![],
            lot_ids: vec![],
            serial_ids: vec![],
            location_ids: vec![],
            warehouse_ids: vec![],
            partner_ids: vec![],
            picking_type_ids: vec![],
            state: "draft".into(),
            metadata: None,
        },
    )?;
    let report = ctx
        .db
        .stock_traceability_report()
        .iter()
        .find(|row| row.organization_id == org_b)
        .ok_or("victim report missing")?
        .id;
    rejected(
        "run_traceability_report",
        run_traceability_report(ctx, org_a, report),
    )?;
    run_traceability_report(ctx, org_b, report)?;

    // Supplier info must not write through to another tenant's product
    let supplier = |partner: u64, product: u64, currency: u64| CreateProductSupplierInfoParams {
        partner_id: partner,
        product_tmpl_id: Some(product),
        product_id: None,
        min_qty: 1.0,
        price: 1.0,
        currency_id: currency,
        delay: 0,
        sequence: 1,
        product_name: None,
        product_code: None,
        date_start: None,
        date_end: None,
    };
    let sellers = || {
        ctx.db
            .product()
            .id()
            .find(&victim.product_id)
            .map(|row| row.seller_ids)
    };
    let before = sellers();
    rejected(
        "create_product_supplier_info product",
        create_product_supplier_info(
            ctx,
            org_a,
            supplier(attacker.partner_id, victim.product_id, attacker.currency_id),
        ),
    )?;
    rejected(
        "create_product_supplier_info partner",
        create_product_supplier_info(
            ctx,
            org_a,
            supplier(victim.partner_id, attacker.product_id, attacker.currency_id),
        ),
    )?;
    if sellers() != before {
        return Err("another organization changed the victim's suppliers".into());
    }
    create_product_supplier_info(
        ctx,
        org_a,
        supplier(
            attacker.partner_id,
            attacker.product_id,
            attacker.currency_id,
        ),
    )?;

    // Seeded and older account types can lack a company, where the company check
    // alone lets another organization through. Creation now requires one, so insert it.
    let account_type = ctx
        .db
        .account_account_type()
        .insert(AccountAccountType {
            id: 0,
            organization_id: org_b,
            name: "Victim type".into(),
            type_: "asset".into(),
            internal_group: AccountInternalGroup::Asset,
            include_initial_balance: false,
            is_deprecated: false,
            company_id: None,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        })
        .id;
    let rename_type = |company: u64| UpdateAccountAccountTypeParams {
        company_id: Some(company),
        name: Some("Renamed type".into()),
        type_: None,
        internal_group: None,
        include_initial_balance: None,
        is_deprecated: None,
        metadata: None,
    };
    rejected(
        "update_account_account_type",
        update_account_account_type(ctx, org_a, account_type, rename_type(attacker.company_id)),
    )?;
    update_account_account_type(ctx, org_b, account_type, rename_type(victim.company_id))?;

    // Data classifications
    create_data_classification(
        ctx,
        org_b,
        CreateDataClassificationParams {
            name: "Victim class".into(),
            level: 4,
            description: None,
            retention_days: None,
            encryption_required: true,
            metadata: None,
        },
    )?;
    let classification = ctx
        .db
        .data_classification()
        .iter()
        .find(|row| row.organization_id == org_b)
        .ok_or("victim classification missing")?
        .id;
    let classify = || CreateDataClassificationRuleParams {
        table_name: "contact".into(),
        column_name: None,
        classification_id: classification,
        applies_to: "all".into(),
        metadata: None,
    };
    rejected(
        "create_data_classification_rule",
        create_data_classification_rule(ctx, org_a, classify()),
    )?;
    create_data_classification_rule(ctx, org_b, classify())?;

    // Company hierarchy
    let parent = |id: u64| UpdateCompanyHierarchyParams {
        is_parent: false,
        parent_id: Some(id),
    };
    if update_company_hierarchy(ctx, attacker.company_id, parent(victim.company_id)).is_ok() {
        return Err("company accepted a parent from another organization".into());
    }
    if ctx
        .db
        .company()
        .id()
        .find(&attacker.company_id)
        .is_some_and(|row| row.parent_id.is_some())
    {
        return Err("rejected parent company was still saved".into());
    }

    bank_line(ctx, &attacker, &victim)
}

fn warehouse_records(
    ctx: &ReducerContext,
    attacker: &OrgFixture,
    victim: &OrgFixture,
) -> Result<(), String> {
    let (org_a, org_b) = (attacker.organization_id, victim.organization_id);
    create_stock_route(
        ctx,
        org_b,
        CreateStockRouteParams {
            name: "Victim route".into(),
            sequence: 1,
            active: true,
            product_selectable: false,
            product_categ_selectable: false,
            warehouse_selectable: false,
            shipping_selectable: false,
            sale_selectable: false,
            manufacture_selectable: false,
            purchase_selectable: false,
            mto_selectable: false,
            rule_ids: vec![],
            company_id: None,
            metadata: None,
        },
    )?;
    let route = ctx
        .db
        .stock_route()
        .iter()
        .find(|row| row.organization_id == org_b && row.name == "Victim route")
        .ok_or("victim route missing")?
        .id;

    rejected(
        "create_stock_rule route",
        create_stock_rule(ctx, org_a, rule_params(attacker.location_id, Some(route))),
    )?;
    rejected(
        "create_stock_rule location",
        create_stock_rule(ctx, org_a, rule_params(victim.location_id, None)),
    )?;
    let mut foreign_warehouse = rule_params(attacker.location_id, None);
    foreign_warehouse.warehouse_id = Some(victim.warehouse_id);
    rejected(
        "create_stock_rule warehouse",
        create_stock_rule(ctx, org_a, foreign_warehouse),
    )?;

    create_stock_rule(ctx, org_b, rule_params(victim.location_id, Some(route)))?;
    let rules = || {
        ctx.db
            .stock_route()
            .id()
            .find(&route)
            .map(|row| row.rule_ids)
            .unwrap_or_default()
    };
    let [rule] = rules()[..] else {
        return Err(format!("victim route has unexpected rules: {:?}", rules()));
    };

    rejected(
        "update_stock_rule",
        update_stock_rule(ctx, org_a, rule, rename_rule()),
    )?;
    rejected("delete_stock_rule", delete_stock_rule(ctx, org_a, rule))?;
    rejected(
        "update_stock_route",
        update_stock_route(ctx, org_a, route, rename_route()),
    )?;
    if rules() != [rule]
        || !ctx
            .db
            .stock_rule()
            .id()
            .find(&rule)
            .is_some_and(|row| row.is_active && row.name == "Isolation rule")
    {
        return Err("another organization changed the victim's rule".into());
    }
    update_stock_rule(ctx, org_b, rule, rename_rule())?;
    update_stock_route(ctx, org_b, route, rename_route())?;
    delete_stock_rule(ctx, org_b, rule)?;
    // Only an empty route is deletable, so this proves ownership and not the rule guard.
    rejected("delete_stock_route", delete_stock_route(ctx, org_a, route))?;
    delete_stock_route(ctx, org_b, route)?;

    create_stock_location(
        ctx,
        org_b,
        CreateStockLocationParams {
            name: "Victim leaf".into(),
            usage: "internal".into(),
            location_category: "internal".into(),
            parent_path: "/".into(),
            child_left: 0,
            child_right: 0,
            scrap_location: false,
            return_location: false,
            active: true,
            posx: 0.0,
            posy: 0.0,
            posz: 0.0,
            cyclic_inventory_frequency: 0,
            location_id: None,
            complete_name: None,
            valuation_in_account_id: None,
            valuation_out_account_id: None,
            comment: None,
            barcode: None,
            last_inventory_date: None,
            next_inventory_date: None,
            metadata: None,
        },
    )?;
    let leaf = ctx
        .db
        .stock_location()
        .iter()
        .find(|row| row.organization_id == org_b && row.name == "Victim leaf")
        .ok_or("victim location missing")?
        .id;
    rejected(
        "delete_stock_location",
        delete_stock_location(ctx, org_a, leaf),
    )?;
    delete_stock_location(ctx, org_b, leaf)?;

    rejected(
        "delete_warehouse",
        delete_warehouse(ctx, org_a, victim.company_id, victim.warehouse_id),
    )?;
    if !ctx
        .db
        .warehouse()
        .id()
        .find(&victim.warehouse_id)
        .is_some_and(|row| row.is_active)
    {
        return Err("another organization archived the victim's warehouse".into());
    }
    Ok(())
}

fn bank_line(
    ctx: &ReducerContext,
    attacker: &OrgFixture,
    victim: &OrgFixture,
) -> Result<(), String> {
    // Inserted directly: ownership is decided before any journal is consulted.
    let statement = ctx
        .db
        .account_bank_statement()
        .insert(AccountBankStatement {
            id: 0,
            organization_id: victim.organization_id,
            name: Some("Victim statement".into()),
            reference: None,
            date: Some(ctx.timestamp),
            balance_start: 0.0,
            balance_end_real: 0.0,
            balance_end: 0.0,
            company_id: victim.company_id,
            journal_id: 0,
            currency_id: victim.currency_id,
            state: BankStatementState::Open,
            line_ids: vec![],
            move_line_ids: vec![],
            total_entry_encoding: 0.0,
            total_amount: 0.0,
            total_amount_currency: 0.0,
            date_done: None,
            is_valid_balance_start: true,
            is_valid_balance_end: true,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        });
    let line = ctx
        .db
        .account_bank_statement_line()
        .insert(AccountBankStatementLine {
            id: 0,
            organization_id: victim.organization_id,
            date: ctx.timestamp,
            amount: 10.0,
            amount_currency: 10.0,
            currency_id: Some(victim.currency_id),
            journal_currency_id: victim.currency_id,
            foreign_currency_id: None,
            partner_id: None,
            bank_account_id: None,
            account_number: None,
            statement_id: statement.id,
            journal_id: 0,
            move_id: None,
            is_reconciled: false,
            transaction_type: None,
            move_ids: vec![],
            payment_ids: vec![],
            amount_residual: 10.0,
            auto_reconcile_ids: vec![],
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        });
    rejected(
        "apply_reconciliation_rules",
        apply_reconciliation_rules(ctx, attacker.organization_id, line.id, None),
    )?;
    apply_reconciliation_rules(ctx, victim.organization_id, line.id, None)
}
