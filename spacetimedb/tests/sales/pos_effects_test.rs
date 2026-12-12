//! Integrated register regression. Run through the native checkout reducer so
//! replay, payment evidence, physical balances and posted journals stay linked.

use crate::accounting::chart_of_accounts::{
    account_account, account_journal, create_account_account, create_account_journal,
    CreateAccountAccountParams, CreateAccountJournalParams,
};
use crate::accounting::journal_entries::{account_move, account_move_line};
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::inventory::product::{product, Product};
use crate::inventory::stock::{
    reserve_stock_quant, stock_move, stock_picking, stock_quant, StockQuantReserveParams,
};
use crate::inventory::warehouse::{stock_location, StockLocation};
use crate::sales::pos_config::{
    create_payment_method, create_pos_config, pos_config, pos_payment_method,
    CreatePaymentMethodParams, CreatePosConfigParams, ModuleConfigInput,
};
use crate::sales::pos_transactions::{
    close_pos_session, create_pos_order, open_pos_session, pos_order,
    pos_returns::assert_refund_validation, pos_session, CreatePosOrderLineParams,
    CreatePosOrderParams, CreatePosPaymentParams, PosOrder,
};
use crate::test_harness::{chart_keys, ensure_test_superuser, OrgFixture};
use crate::types::{
    AccountInternalGroup as Group, AccountMoveState, AccountTypeInternal as Kind, JournalType,
    PaymentMethodType,
};
use spacetimedb::{ReducerContext, Table};
use std::collections::BTreeMap;

fn account(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    code: &str,
    kind: Kind,
    group: Group,
) -> Result<u64, String> {
    let template = ctx
        .db
        .account_account()
        .id()
        .find(&fixture.chart_account_ids[chart_keys::AR])
        .ok_or("POS chart template missing")?;
    create_account_account(
        ctx,
        fixture.organization_id,
        CreateAccountAccountParams {
            company_id: Some(fixture.company_id),
            code: code.into(),
            name: code.into(),
            user_type_id: template.user_type_id,
            currency_id: Some(fixture.currency_id),
            internal_type: Some(kind),
            internal_group: Some(group),
            group_id: None,
            reconcile: false,
            tax_ids: vec![],
            note: None,
            opening_debit: 0.0,
            opening_credit: 0.0,
            allowed_journal_ids: vec![],
            non_trade: false,
            is_off_balance: false,
            metadata: None,
        },
    )?;
    ctx.db
        .account_account()
        .iter()
        .find(|row| {
            row.organization_id == fixture.organization_id
                && row.company_id == fixture.company_id
                && row.code == code
        })
        .map(|row| row.id)
        .ok_or_else(|| "POS fixture account missing".into())
}

fn journal(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    code: &str,
    kind: JournalType,
    default: u64,
) -> Result<u64, String> {
    create_account_journal(
        ctx,
        fixture.organization_id,
        CreateAccountJournalParams {
            company_id: Some(fixture.company_id),
            name: code.into(),
            code: code.into(),
            type_: kind,
            currency_id: Some(fixture.currency_id),
            default_account_id: Some(default),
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
    let journal = ctx
        .db
        .account_journal()
        .iter()
        .find(|journal| {
            journal.organization_id == fixture.organization_id
                && journal.company_id == fixture.company_id
                && journal.code == code
        })
        .ok_or("POS fixture journal missing")?;
    Ok(journal.id)
}

struct Accounts {
    cash: u64,
    revenue: u64,
    inventory: u64,
    cogs: u64,
}

fn verify_entry(
    ctx: &ReducerContext,
    order: &PosOrder,
    accounts: &Accounts,
    signed_qty: f64,
) -> Result<(), String> {
    let id = order.account_move.ok_or("Register receipt has no entry")?;
    let entry = ctx
        .db
        .account_move()
        .id()
        .find(&id)
        .ok_or("Register entry missing")?;
    if entry.organization_id != order.organization_id
        || entry.company_id != order.company_id
        || entry.journal_id != order.sale_journal
        || entry.state != AccountMoveState::Posted
    {
        return Err("Register entry is unposted or outside the register scope".into());
    }
    let mut expected = BTreeMap::from([
        (accounts.cash, 20.0 * signed_qty),
        (accounts.revenue, -20.0 * signed_qty),
        (accounts.cogs, 10.0 * signed_qty),
        (accounts.inventory, -10.0 * signed_qty),
    ]);
    for line in ctx.db.account_move_line().move_line_by_move().filter(&id) {
        if line.organization_id != order.organization_id
            || line.company_id != order.company_id
            || expected.remove(&line.account_id) != Some(line.debit - line.credit)
        {
            return Err("Unexpected POS account or incorrect signed amount".into());
        }
    }
    if !expected.is_empty() {
        return Err("Missing POS entry lines".into());
    }
    Ok(())
}

fn verify_stock(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    order: &PosOrder,
    qty: f64,
    original_move_id: Option<u64>,
) -> Result<u64, String> {
    let picking_id = order.picking_id.ok_or("POS picking missing")?;
    let picking = ctx
        .db
        .stock_picking()
        .id()
        .find(&picking_id)
        .ok_or("Missing linked POS picking")?;
    let incoming = original_move_id.is_some();
    let metadata: serde_json::Value =
        serde_json::from_str(picking.metadata.as_deref().unwrap_or_default())
            .map_err(|_| "POS picking is missing order metadata")?;
    if metadata["pos_order_id"] != order.id.to_string()
        || metadata["original_picking_id"].is_string() != incoming
    {
        return Err("POS picking did not preserve the receipt identifier".into());
    }
    let (src, dest) = if incoming {
        (fixture.customer_location_id, fixture.location_id)
    } else {
        (fixture.location_id, fixture.customer_location_id)
    };
    if picking.organization_id != fixture.organization_id
        || picking.company_id != fixture.company_id
        || picking.state != "done"
        || picking.is_return != incoming
        || picking.location_id != src
        || picking.location_dest_id != dest
        || picking.origin != Some(format!("POS/{}", order.id))
    {
        return Err("Incorrect stock transfer for POS receipt".into());
    }
    let movements: Vec<_> = ctx
        .db
        .stock_move()
        .move_by_picking()
        .filter(&picking_id)
        .collect();
    let [movement] = movements.as_slice() else {
        return Err("Expected one POS movement".into());
    };
    if movement.product_id != fixture.product_id
        || movement.quantity_done != qty
        || movement.price_unit != 10.0
        || movement.origin_returned_move_id != original_move_id
        || !movement.is_done
        || movement.is_assigned
    {
        return Err("POS movement did not preserve original units, cost or identity".into());
    }
    let commit = ctx
        .db
        .organization_commit()
        .organization_commit_by_organization()
        .filter(&fixture.organization_id)
        .find(|row| {
            row.correlation_id == format!("pos-session:{}:order:{}", order.session_id, order.id)
        })
        .ok_or("POS receipt commit missing")?;
    let mut counts = BTreeMap::new();
    for change in ctx
        .db
        .organization_row_change()
        .organization_row_change_by_commit()
        .filter((&fixture.organization_id, &commit.sequence))
    {
        *counts.entry(change.table_name).or_insert(0_u32) += 1;
    }
    for (name, count) in [
        ("stock_picking", 1),
        ("stock_move", 1),
        ("stock_quant", 2),
        ("account_move", 1),
        ("account_move_line", 4),
    ] {
        if counts.get(name) != Some(&count) {
            return Err(format!(
                "Missing or duplicate {name} rows in the checkout commit"
            ));
        }
    }
    Ok(movement.id)
}

pub fn test_paid_pos_effects(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let company = fixture.company_id;
    let accounts = Accounts {
        cash: account(ctx, &fixture, "POSCASH", Kind::Liquidity, Group::Asset)?,
        inventory: account(ctx, &fixture, "POSINV", Kind::Asset, Group::Asset)?,
        revenue: fixture.chart_account_ids[chart_keys::REVENUE],
        cogs: account(ctx, &fixture, "POSCOST", Kind::Expense, Group::Expense)?,
    };
    let sale_journal = journal(ctx, &fixture, "PSAL", JournalType::Sale, accounts.revenue)?;
    let cash_journal = journal(ctx, &fixture, "PCSH", JournalType::Cash, accounts.cash)?;
    let item = ctx
        .db
        .product()
        .id()
        .find(&fixture.product_id)
        .ok_or("POS product missing")?;
    let uom_id = item.uom_id;
    ctx.db.product().id().update(Product {
        available_in_pos: true,
        property_account_income_id: Some(accounts.revenue),
        property_account_expense_id: Some(accounts.cogs),
        ..item
    });
    let stock = ctx
        .db
        .stock_location()
        .id()
        .find(&fixture.location_id)
        .ok_or("POS store missing")?;
    ctx.db.stock_location().id().update(StockLocation {
        valuation_out_account_id: Some(accounts.inventory),
        ..stock
    });
    let source = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&fixture.product_id)
        .find(|q| q.location_id == fixture.location_id && q.company_id == company)
        .ok_or("POS opening stock missing")?;
    reserve_stock_quant(
        ctx,
        org,
        source.id,
        StockQuantReserveParams {
            company_id: Some(company),
            reserve_qty: 3.0,
        },
    )?;
    create_payment_method(
        ctx,
        org,
        company,
        CreatePaymentMethodParams {
            name: "Register cash".into(),
            is_cash_count: true,
            is_card_payment: false,
            use_payment_terminal: None,
            payment_method_type: PaymentMethodType::Cash,
            receivable_account_id: None,
            outstanding_account_id: None,
            journal_id: None,
            cash_journal_id: Some(cash_journal),
            split_transactions: true,
            open_cashbox: false,
            image: None,
            sequence: 1,
        },
    )?;
    let cash_id = ctx
        .db
        .pos_payment_method()
        .payment_method_by_company()
        .filter(&company)
        .find(|r| r.name == "Register cash")
        .ok_or("Register cash method missing")?
        .id;
    let config_name = "Integrated POS".to_string();
    create_pos_config(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreatePosConfigParams {
            name: config_name.clone(),
            picking_type_id: 1,
            journal_id: sale_journal,
            currency_id: fixture.currency_id,
            pricelist_id: 0,
            warehouse_id: fixture.warehouse_id,
            stock_location_id: fixture.location_id,
            invoice_journal_id: None,
            tip_product_id: None,
            iface_start_categ_id: None,
            iface_available_categ_ids: vec![],
            fpos_id: None,
            team_id: None,
            crm_team_id: None,
            route_id: None,
            partner_id: None,
            analytic_account_id: None,
            payment_method_ids: vec![cash_id],
            trusted_config_ids: vec![],
            receipt_header: None,
            receipt_footer: None,
            proxy_ip: None,
            available_pricelist_ids: vec![],
            module_config: ModuleConfigInput {
                module_account: true,
                module_invoice: false,
                module_pos_hr: false,
                module_pos_restaurant: false,
                module_pos_discount: false,
                module_pos_loyalty: false,
                module_pos_mercury: false,
                module_pos_reprint: false,
                module_pos_restaurant_appointment: false,
                module_pos_restaurant_preparation_display: false,
                module_pos_stripe: false,
                module_pos_six: false,
                module_pos_adyen: false,
                module_pos_paytm: false,
                module_pos_vantiv: false,
                module_pos_ingenico: false,
                is_posbox: false,
                iface_tax_included: false,
                tax_regime_selection: false,
                tax_regime: false,
                cash_control: false,
                auto_validate_terminal_payment: false,
            },
        },
    )?;
    let config = ctx
        .db
        .pos_config()
        .iter()
        .find(|config| {
            config.organization_id == fixture.organization_id && config.name == config_name
        })
        .ok_or("Integrated POS config was not persisted")?;
    open_pos_session(ctx, fixture.organization_id, config.id, 20.0)?;
    let session = ctx
        .db
        .pos_session()
        .iter()
        .find(|session| {
            session.organization_id == fixture.organization_id && session.config_id == config.id
        })
        .ok_or("Integrated POS session was not persisted")?;

    let checkout = |seq: u8, qty: f64, original_line: Option<u64>| CreatePosOrderParams {
        session_id: session.id,
        partner_id: Some(fixture.partner_id),
        to_invoice: false,
        lines: vec![CreatePosOrderLineParams {
            product_id: fixture.product_id,
            qty,
            uom_id,
            price_unit: 20.0,
            discount: 0.0,
            tax_ids: vec![],
            tax_amount: 0.0,
            price_extra: 0.0,
            name: None,
            full_product_name: None,
            customer_note: None,
            attribute_value_ids: vec![],
            is_reward_line: false,
            reward_id: None,
            coupon_id: None,
            refunded_orderline_id: original_line,
            loyalty_points: None,
        }],
        payments: vec![CreatePosPaymentParams {
            payment_method_id: cash_id,
            amount: 20.0 * qty,
            transaction_id: Some(format!(
                "pos:post:744fff44-1ba1-4412-b1e5-f7a6cff7654{seq}:0"
            )),
            card_type: None,
            cardholder_name: None,
            card_number: None,
            is_change: false,
            is_tip: false,
        }],
    };
    let verify_balances = |sold: f64, order_count: usize| -> Result<(), String> {
        let local = ctx
            .db
            .stock_quant()
            .id()
            .find(&source.id)
            .ok_or("Store stock missing")?;
        let customer = ctx
            .db
            .stock_quant()
            .quant_by_product()
            .filter(&fixture.product_id)
            .find(|q| q.company_id == company && q.location_id == fixture.customer_location_id)
            .ok_or("Customer delivery missing")?;
        let current = ctx
            .db
            .pos_session()
            .id()
            .find(&session.id)
            .ok_or("POS session missing")?;
        if local.quantity != 100.0 - sold
            || local.reserved_quantity != 3.0
            || local.available_quantity != 97.0 - sold
            || local.value != (100.0 - sold) * 10.0
            || customer.quantity != sold
            || current.cash_register_total_entry_encoding != sold * 20.0
            || current.order_ids.len() != order_count
            || ctx
                .db
                .pos_order()
                .pos_order_by_session()
                .filter(&session.id)
                .count()
                != order_count
            || ctx.db.stock_picking().picking_by_org().filter(&org).count() != order_count
            || ctx
                .db
                .account_move()
                .move_by_journal()
                .filter(&sale_journal)
                .count()
                != order_count
        {
            return Err(
                "POS stock, cash, order or accounting effects duplicated or missing".into(),
            );
        }
        Ok(())
    };
    let sale = checkout(1, 2.0, None);
    let mut stale_client = sale.clone();
    stale_client.payments[0].transaction_id =
        Some("pos:744fff44-1ba1-4412-b1e5-f7a6cff76541:0".into());
    if create_pos_order(ctx, org, stale_client).is_ok() {
        return Err("Unconfirmed posting from a legacy client was accepted".into());
    }
    create_pos_order(ctx, org, sale.clone())?;
    create_pos_order(ctx, org, sale)?;
    verify_balances(2.0, 1)?;
    let original = ctx
        .db
        .pos_order()
        .pos_order_by_session()
        .filter(&session.id)
        .next()
        .ok_or("Sale missing")?;
    verify_entry(ctx, &original, &accounts, 2.0)?;
    let move_id = verify_stock(ctx, &fixture, &original, 2.0, None)?;
    let original_line = *original.lines.first().ok_or("Sale line missing")?;
    let refund = checkout(2, -1.0, Some(original_line));
    assert_refund_validation(ctx, &config, &refund)?;
    create_pos_order(ctx, org, refund.clone())?;
    create_pos_order(ctx, org, refund)?;
    verify_balances(1.0, 2)?;
    let returned = ctx
        .db
        .pos_order()
        .pos_order_by_session()
        .filter(&session.id)
        .find(|row| row.id != original.id)
        .ok_or("Refund missing")?;
    verify_entry(ctx, &returned, &accounts, -1.0)?;
    verify_stock(ctx, &fixture, &returned, 1.0, Some(move_id))?;
    if create_pos_order(ctx, org, checkout(3, -2.0, Some(original_line))).is_ok() {
        return Err("Excess return unexpectedly accepted".into());
    }
    verify_balances(1.0, 2)?;

    // A linked document can change after checkout. The server must read
    // both records again, even if the drawer totals still reconcile.
    let mut journal = ctx
        .db
        .account_move()
        .id()
        .find(&original.account_move.ok_or("Missing entry")?)
        .ok_or("Missing sale journal")?;
    journal.state = AccountMoveState::Draft;
    journal = ctx.db.account_move().id().update(journal);
    if close_pos_session(ctx, org, session.id, 40.0).is_ok() {
        return Err("Register closed with a draft sales journal".into());
    }
    journal.state = AccountMoveState::Posted;
    ctx.db.account_move().id().update(journal);
    let mut transfer = ctx
        .db
        .stock_picking()
        .id()
        .find(&returned.picking_id.ok_or("Missing restock")?)
        .ok_or("Missing return transfer")?;
    transfer.state = "assigned".into();
    transfer = ctx.db.stock_picking().id().update(transfer);
    if close_pos_session(ctx, org, session.id, 40.0).is_ok() {
        return Err("Register closed before the refund was restocked".into());
    }
    transfer.state = "done".into();
    ctx.db.stock_picking().id().update(transfer);
    close_pos_session(ctx, org, session.id, 40.0)?;
    let closed = ctx
        .db
        .pos_session()
        .id()
        .find(&session.id)
        .ok_or("Missing closed session")?;
    let details: serde_json::Value =
        serde_json::from_str(closed.metadata.as_deref().unwrap_or_default())
            .map_err(|_| "Missing drawer settlement")?;
    if details["expectedBalance"].as_f64() != Some(40.0)
        || details["variance"].as_f64() != Some(0.0)
        || details["methods"][0]["net"].as_f64() != Some(20.0)
    {
        return Err("Drawer receipt did not net the refund".into());
    }
    let vat_account = account(ctx, &fixture, "POSVAT", Kind::Liability, Group::Liability)?;
    crate::accounting_tests::vat_test::assert_pos_vat(
        ctx,
        &fixture,
        config.id,
        vat_account,
        checkout(4, 2.0, None),
        checkout(5, -1.0, None),
    )?;
    super::pos_session_close_test::assert_drawer_controls(ctx, &fixture, config.id)?;
    Ok(())
}
