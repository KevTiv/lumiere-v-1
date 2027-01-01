//! Record ids are guessable, so every reducer that loads one by id must prove
//! the record belongs to the caller's organization. The caller here holds full
//! permissions in both organizations: only record ownership can reject it.
use spacetimedb::{ReducerContext, Table};

use crate::accounting::bank_reconciliation::{
    account_bank_statement, account_bank_statement_line, account_reconciliation_widget,
    apply_reconciliation_rules, create_account_bank_statement,
    delete_account_reconciliation_widget, update_account_reconciliation_widget,
    AccountBankStatement, AccountBankStatementLine, AccountReconciliationWidget,
    CreateAccountBankStatementParams, UpdateAccountReconciliationWidgetParams,
};
use crate::accounting::chart_of_accounts::{
    account_account_type, account_journal, create_account_journal, update_account_account_type,
    AccountAccountType, CreateAccountJournalParams, UpdateAccountAccountTypeParams,
};
use crate::accounting::journal_entries::AddAccountMoveLineParams;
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
    create_stock_location, create_stock_route, create_stock_rule, create_warehouse_3d_zone,
    delete_stock_location, delete_stock_route, delete_stock_rule, delete_warehouse,
    delete_warehouse_3d_zone, stock_location, stock_route, stock_rule, update_stock_route,
    update_stock_rule, update_warehouse_3d_zone, warehouse, warehouse_3d_zone,
    CreateStockLocationParams, CreateStockRouteParams, CreateStockRuleParams,
    CreateWarehouse3DZoneParams, UpdateStockRouteParams, UpdateStockRuleParams,
    UpdateWarehouse3DZoneParams, ZoneDisplayType,
};
use crate::sales::return_orders::{
    create_credit_note_from_return_order, return_order, return_order_line,
    CreateCreditNoteFromReturnOrderParams, ReturnOrder, ReturnOrderLine,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::{AccountInternalGroup, BankStatementState, JournalType};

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

    // Shared (company-less) account types are where the company check alone was not enough.
    // Inserted directly because create_account_account_type now requires an explicit company_id.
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

    bank_line(ctx, &attacker, &victim)?;
    return_credit_note(ctx, &attacker, &victim)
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

    // Warehouse 3D zones
    let zone_params = || CreateWarehouse3DZoneParams {
        display_type: ZoneDisplayType::Rack,
        color: "#336699".into(),
        width: 2.0,
        height: 3.0,
        depth: 1.0,
        rows: 1,
        columns: 2,
        levels: 3,
    };
    rejected(
        "create_warehouse_3d_zone warehouse",
        create_warehouse_3d_zone(
            ctx,
            org_a,
            victim.warehouse_id,
            attacker.location_id,
            zone_params(),
        ),
    )?;
    rejected(
        "create_warehouse_3d_zone location",
        create_warehouse_3d_zone(
            ctx,
            org_a,
            attacker.warehouse_id,
            victim.location_id,
            zone_params(),
        ),
    )?;
    create_warehouse_3d_zone(
        ctx,
        org_b,
        victim.warehouse_id,
        victim.location_id,
        zone_params(),
    )?;
    let zone = ctx
        .db
        .warehouse_3d_zone()
        .iter()
        .find(|row| row.organization_id == org_b)
        .ok_or("victim 3D zone missing")?
        .id;
    let update_zone = || UpdateWarehouse3DZoneParams {
        display_type: None,
        color: Some("#ff0000".into()),
        width: None,
        height: None,
        depth: None,
        rows: None,
        columns: None,
        levels: None,
    };
    rejected(
        "update_warehouse_3d_zone",
        update_warehouse_3d_zone(ctx, org_a, zone, update_zone()),
    )?;
    rejected(
        "delete_warehouse_3d_zone",
        delete_warehouse_3d_zone(ctx, org_a, zone),
    )?;
    update_warehouse_3d_zone(ctx, org_b, zone, update_zone())?;
    delete_warehouse_3d_zone(ctx, org_b, zone)?;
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
    apply_reconciliation_rules(ctx, victim.organization_id, line.id, None)?;

    // Bank statement creation & reconciliation widgets must reject foreign orgs even with matching company_id
    create_account_journal(
        ctx,
        victim.organization_id,
        CreateAccountJournalParams {
            company_id: Some(victim.company_id),
            name: "Victim Bank".into(),
            code: "VBNK".into(),
            type_: JournalType::Bank,
            currency_id: Some(victim.currency_id),
            default_account_id: None,
            suspense_account_id: None,
            loss_account_id: None,
            profit_account_id: None,
            bank_account_id: None,
            payment_credit_account_id: None,
            payment_debit_account_id: None,
            invoice_reference_type: None,
            invoice_reference_model: None,
            sequence_id: None,
            refund_sequence_id: None,
            sequence_override_regex: None,
            secure_sequence_id: None,
            alias_name: None,
            alias_domain: None,
            sale_activity_type_id: None,
            sale_activity_user_id: None,
            sale_activity_note: None,
            sale_activity_date_deadline: None,
            restrict_mode_hash_table: false,
            active: true,
            at_least_one_inbound: false,
            at_least_one_outbound: false,
            dedicated_payment_method_ids: vec![],
            sale_activity_done: false,
            metadata: None,
        },
    )?;
    let victim_journal = ctx
        .db
        .account_journal()
        .iter()
        .find(|row| row.organization_id == victim.organization_id && row.code == "VBNK")
        .ok_or("victim bank journal missing")?
        .id;
    rejected(
        "create_account_bank_statement",
        create_account_bank_statement(
            ctx,
            attacker.organization_id,
            victim.company_id,
            victim_journal,
            CreateAccountBankStatementParams {
                name: Some("Spoofed".into()),
                reference: None,
                date: Some(ctx.timestamp),
                balance_start: 0.0,
                currency_id: attacker.currency_id,
                metadata: None,
            },
        ),
    )?;

    let widget = ctx
        .db
        .account_reconciliation_widget()
        .insert(AccountReconciliationWidget {
            id: 0,
            organization_id: victim.organization_id,
            partner_id: None,
            account_id: 0,
            move_line_ids: vec![],
            to_check: false,
            mode: "rp".into(),
            company_id: victim.company_id,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        });
    let update_widget = || UpdateAccountReconciliationWidgetParams {
        partner_id: None,
        account_id: None,
        move_line_ids: None,
        to_check: Some(true),
        mode: None,
        metadata: None,
    };
    rejected(
        "update_account_reconciliation_widget",
        update_account_reconciliation_widget(
            ctx,
            attacker.organization_id,
            victim.company_id,
            widget.id,
            update_widget(),
        ),
    )?;
    rejected(
        "delete_account_reconciliation_widget",
        delete_account_reconciliation_widget(
            ctx,
            attacker.organization_id,
            victim.company_id,
            widget.id,
        ),
    )?;
    update_account_reconciliation_widget(
        ctx,
        victim.organization_id,
        victim.company_id,
        widget.id,
        update_widget(),
    )?;
    delete_account_reconciliation_widget(ctx, victim.organization_id, victim.company_id, widget.id)
}

fn return_credit_note(
    ctx: &ReducerContext,
    attacker: &OrgFixture,
    victim: &OrgFixture,
) -> Result<(), String> {
    let victim_journal = ctx
        .db
        .account_journal()
        .iter()
        .find(|row| row.organization_id == victim.organization_id)
        .ok_or("victim journal missing")?
        .id;
    let order = ctx.db.return_order().insert(ReturnOrder {
        id: 0,
        organization_id: attacker.organization_id,
        company_id: attacker.company_id,
        name: "RET/ISO/001".into(),
        sale_order_id: None,
        partner_id: attacker.partner_id,
        state: "received".into(),
        return_reason: None,
        picking_id: None,
        credit_move_id: None,
        line_ids: vec![],
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
    });
    let line = ctx.db.return_order_line().insert(ReturnOrderLine {
        id: 0,
        organization_id: attacker.organization_id,
        company_id: attacker.company_id,
        return_order_id: order.id,
        sale_order_line_id: None,
        product_id: attacker.product_id,
        product_uom: 1,
        product_uom_qty: 1.0,
        price_unit: 10.0,
        to_refund: true,
        lot_id: None,
    });
    ctx.db.return_order().id().update(ReturnOrder {
        line_ids: vec![line.id],
        ..order
    });
    let move_line = || AddAccountMoveLineParams {
        account_id: 1,
        name: "Refund".into(),
        debit: 0.0,
        credit: 0.0,
        sequence: 1,
        quantity: 1.0,
        price_unit: 10.0,
        discount: 0.0,
        tax_ids: vec![],
        partner_id: Some(attacker.partner_id),
        product_id: Some(attacker.product_id),
        product_uom_id: None,
        product_category_id: None,
        analytic_account_id: None,
        analytic_tag_ids: vec![],
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab: false,
        blocked: false,
        group_tax_id: None,
        tax_line_id: None,
        tax_group_id: None,
        tax_repartition_line_id: None,
        tax_audit: None,
        reconcile_model_id: None,
        payment_id: None,
        statement_line_id: None,
        matching_number: None,
        matching_label: None,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        metadata: None,
    };
    rejected(
        "create_credit_note_from_return_order journal",
        create_credit_note_from_return_order(
            ctx,
            attacker.organization_id,
            attacker.company_id,
            order.id,
            CreateCreditNoteFromReturnOrderParams {
                journal_id: victim_journal,
                default_income_account_id: 1,
                receivable_line: move_line(),
                income_line: move_line(),
                metadata: None,
            },
        ),
    )
}
