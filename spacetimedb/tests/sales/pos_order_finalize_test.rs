//! `finalize_pos_order_archive` coverage (cold-tier Phase 2 write path).
//!
//! Exercises the general version-checked protocol (archive_version +
//! cold_eligible_at); see the module doc on `finalize_pos_order_archive` in
//! `spacetimedb/src/sales/pos_transactions.rs` for the protocol details.
use spacetimedb::{ReducerContext, Table};

use crate::accounting::fiscal_periods::{account_period, close_account_period};
use crate::core::persistence::{
    organization_commit, organization_row_change, record_organization_commit,
    OrganizationCommitInput, RowChange, CHANGE_SCHEMA_VERSION, CONTRACT_VERSION,
};
use crate::iot::actions::iot_action;
use crate::iot::registry::{iot_device, IoTDevice};
use crate::sales::pos_config::{
    create_payment_method, create_pos_config, pos_config, pos_payment_method,
    CreatePaymentMethodParams, CreatePosConfigParams, ModuleConfigInput,
};
use crate::sales::pos_transactions::{
    close_pos_session, compute_pos_session_totals, create_pos_order, finalize_pos_order_archive,
    finalize_pos_order_archive_checked, open_pos_session, pos_loyalty_card, pos_order, pos_payment,
    pos_session, CreatePosOrderLineParams, CreatePosOrderParams, CreatePosPaymentParams,
    PosLoyaltyCard, PosOrder, PosPayment, POS_ORDER_HOT_RETENTION,
};
use crate::test_harness::OrgFixture;
use crate::types::{CardState, PaymentMethodType, PaymentStatus, PosOrderState, SessionState};

fn insert_test_order(ctx: &ReducerContext, fixture: &OrgFixture, uid: &str) -> PosOrder {
    ctx.db.pos_order().insert(PosOrder {
        id: 0,
        organization_id: fixture.organization_id,
        uid: uid.to_string(),
        ticket_number: None,
        session_id: 0,
        config_id: 0,
        state: PosOrderState::Paid,
        user_id: ctx.sender(),
        amount_paid: 10.0,
        amount_return: 0.0,
        amount_tax: 0.0,
        amount_total: 10.0,
        amount_discount: 0.0,
        amount_delivery: 0.0,
        amount_subtotal: 10.0,
        company_id: fixture.company_id,
        pricelist_id: 0,
        partner_id: None,
        sequence_number: 1,
        loyalty_points: 0.0,
        to_invoice: false,
        is_tipped: false,
        tip_amount: 0.0,
        access_token: None,
        lines: vec![],
        statement_ids: vec![],
        pos_reference: None,
        sale_journal: 0,
        account_move: None,
        picking_id: None,
        picking_type_id: None,
        location_id: 0,
        note: None,
        nb_print: 0,
        pos_name: None,
        pos_version: None,
        pos_session_version: None,
        crm_team_id: None,
        procurement_group_id: None,
        margin: 0.0,
        margin_percent: 0.0,
        is_partially_paid: false,
        shipping_date: None,
        last_order_preparation_change: None,
        date_order: ctx.timestamp,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: None,
        cold_eligible_at: Some(ctx.timestamp - POS_ORDER_HOT_RETENTION),
        archive_version: 1,
    })
}

fn record_test_order_commit(ctx: &ReducerContext, order: &PosOrder) -> Result<u64, String> {
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id: order.organization_id,
            operation_id: "erp.test_finalize_pos_order".to_string(),
            correlation_id: format!("test-pos-order:{}", order.id),
            changes: vec![RowChange::upsert_stdb_row(
                "pos_order",
                serde_json::json!({"id": order.id}),
                order,
            )?],
        },
    )
}

fn assert_finalization_rejected(
    ctx: &ReducerContext,
    order: &PosOrder,
    expected_archive_version: u64,
    expected_cold_eligible_at_micros: i64,
    row_commit_sequence: u64,
    durable_watermark: u64,
    durable_change_schema_version: u32,
    durable_contract_version: &str,
) -> Result<(), String> {
    let result = finalize_pos_order_archive_checked(
        ctx,
        order.id,
        expected_archive_version,
        expected_cold_eligible_at_micros,
        row_commit_sequence,
        durable_watermark,
        durable_change_schema_version,
        durable_contract_version,
    );
    if result.is_ok() {
        return Err(format!(
            "finalization unexpectedly accepted unsafe pos_order {}",
            order.id
        ));
    }
    if ctx.db.pos_order().id().find(order.id).is_none() {
        return Err(format!(
            "unsafe pos_order {} was deleted after rejected finalization",
            order.id
        ));
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_deletes_on_version_match(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let order = insert_test_order(ctx, &fixture, "finalize-match");
    let expected_micros = order
        .cold_eligible_at
        .ok_or("cold_eligible_at should be set")?
        .to_micros_since_unix_epoch();
    let sequence = record_test_order_commit(ctx, &order)?;
    let commits_before = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| commit.organization_id == order.organization_id)
        .count();

    finalize_pos_order_archive_checked(
        ctx,
        order.id,
        order.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    if ctx.db.pos_order().id().find(order.id).is_some() {
        return Err("row should have been deleted on version match".to_string());
    }
    let commits_after = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| commit.organization_id == order.organization_id)
        .count();
    if commits_after != commits_before {
        return Err(
            "cooling must not project deletes for PostgreSQL-backed aggregate members".to_string(),
        );
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_refuses_on_version_mismatch(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let order = insert_test_order(ctx, &fixture, "finalize-version-mismatch");
    let expected_micros = order
        .cold_eligible_at
        .ok_or("cold_eligible_at should be set")?
        .to_micros_since_unix_epoch();

    let sequence = record_test_order_commit(ctx, &order)?;
    assert_finalization_rejected(
        ctx,
        &order,
        order.archive_version + 1,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let mut nonterminal = insert_test_order(ctx, &fixture, "finalize-nonterminal");
    nonterminal.state = PosOrderState::Draft;
    ctx.db.pos_order().id().update(nonterminal.clone());
    let sequence = record_test_order_commit(ctx, &nonterminal)?;
    assert_finalization_rejected(
        ctx,
        &nonterminal,
        nonterminal.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let mut obligated = insert_test_order(ctx, &fixture, "finalize-open-obligation");
    obligated.is_partially_paid = true;
    ctx.db.pos_order().id().update(obligated.clone());
    let sequence = record_test_order_commit(ctx, &obligated)?;
    assert_finalization_rejected(
        ctx,
        &obligated,
        obligated.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let mut active_workflow = insert_test_order(ctx, &fixture, "finalize-active-workflow");
    active_workflow.to_invoice = true;
    ctx.db.pos_order().id().update(active_workflow.clone());
    let sequence = record_test_order_commit(ctx, &active_workflow)?;
    assert_finalization_rejected(
        ctx,
        &active_workflow,
        active_workflow.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let mut incomplete = insert_test_order(ctx, &fixture, "finalize-missing-child");
    incomplete.lines = vec![u64::MAX];
    ctx.db.pos_order().id().update(incomplete.clone());
    let sequence = record_test_order_commit(ctx, &incomplete)?;
    assert_finalization_rejected(
        ctx,
        &incomplete,
        incomplete.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let watermark_gap = insert_test_order(ctx, &fixture, "finalize-watermark-gap");
    let sequence = record_test_order_commit(ctx, &watermark_gap)?;
    assert_finalization_rejected(
        ctx,
        &watermark_gap,
        watermark_gap.archive_version,
        expected_micros,
        sequence,
        sequence.saturating_sub(1),
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    let incompatible = insert_test_order(ctx, &fixture, "finalize-schema-mismatch");
    let sequence = record_test_order_commit(ctx, &incompatible)?;
    assert_finalization_rejected(
        ctx,
        &incompatible,
        incompatible.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION + 1,
        CONTRACT_VERSION,
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_refuses_on_cold_eligible_at_mismatch(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let order = insert_test_order(ctx, &fixture, "finalize-eligible-at-mismatch");

    // Wrong expected cold_eligible_at — simulates a rehydrate-then-re-archive
    // race where the worker's stale read no longer matches the row.
    let result = finalize_pos_order_archive_checked(
        ctx,
        order.id,
        order.archive_version,
        1,
        0,
        0,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    );
    if result.is_ok() {
        return Err("finalize should reject a stale cold_eligible_at".to_string());
    }
    if ctx.db.pos_order().id().find(order.id).is_none() {
        return Err("row should NOT have been deleted on cold_eligible_at mismatch".to_string());
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_refuses_before_terminal_window(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let mut order = insert_test_order(ctx, &fixture, "finalize-before-terminal-window");
    order = ctx.db.pos_order().id().update(PosOrder {
        cold_eligible_at: Some(ctx.timestamp + POS_ORDER_HOT_RETENTION),
        ..order
    });
    let expected_micros = order
        .cold_eligible_at
        .ok_or("cold_eligible_at should be set")?
        .to_micros_since_unix_epoch();
    let sequence = record_test_order_commit(ctx, &order)?;

    assert_finalization_rejected(
        ctx,
        &order,
        order.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_is_idempotent_when_already_gone(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let order = insert_test_order(ctx, &fixture, "finalize-idempotent");
    let expected_micros = order
        .cold_eligible_at
        .ok_or("cold_eligible_at should be set")?
        .to_micros_since_unix_epoch();
    let sequence = record_test_order_commit(ctx, &order)?;

    finalize_pos_order_archive_checked(
        ctx,
        order.id,
        order.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;
    // Second call for the same (now-deleted) id must succeed, not error.
    finalize_pos_order_archive_checked(
        ctx,
        order.id,
        order.archive_version,
        expected_micros,
        sequence,
        sequence,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION,
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn test_pos_order_finalize_rejects_unregistered_caller(
    ctx: &ReducerContext,
) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let order = insert_test_order(ctx, &fixture, "finalize-unregistered-caller");
    let expected_micros = order
        .cold_eligible_at
        .ok_or("cold_eligible_at should be set")?
        .to_micros_since_unix_epoch();

    // The test-runner identity is never registered as the
    // projection_worker service identity, so the public reducer must
    // refuse the call even though version/eligibility match.
    let result = finalize_pos_order_archive(
        ctx,
        order.id,
        order.archive_version,
        expected_micros,
        1,
        1,
        CHANGE_SCHEMA_VERSION,
        CONTRACT_VERSION.to_string(),
    );
    if result.is_ok() {
        return Err(
            "finalize_pos_order_archive should reject a caller that isn't the registered projection worker identity"
                .to_string(),
        );
    }
    if ctx.db.pos_order().id().find(order.id).is_none() {
        return Err(
            "row should still be present — the identity gate must run before any deletion"
                .to_string(),
        );
    }
    Ok(())
}

fn create_tender_method(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    method: PaymentMethodType,
) -> Result<u64, String> {
    let name = format!("C2 {method:?}");
    create_payment_method(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreatePaymentMethodParams {
            name: name.clone(),
            is_cash_count: method == PaymentMethodType::Cash,
            is_card_payment: method == PaymentMethodType::Card,
            use_payment_terminal: (method == PaymentMethodType::Card).then(|| "simulated".into()),
            payment_method_type: method,
            receivable_account_id: None,
            outstanding_account_id: None,
            journal_id: None,
            cash_journal_id: None,
            split_transactions: true,
            open_cashbox: false,
            image: None,
            sequence: 1,
        },
    )?;
    ctx.db
        .pos_payment_method()
        .payment_method_by_company()
        .filter(&fixture.company_id)
        .find(|method| method.name == name)
        .map(|method| method.id)
        .ok_or_else(|| "Missing POS tender method".into())
}

const CHECKOUT: &str = "pos:744fff44-1ba1-4412-b1e5-f7a6cff7654b";

fn confirmed_tender(index: u8, payment_method_id: u64, amount: f64) -> CreatePosPaymentParams {
    CreatePosPaymentParams {
        payment_method_id,
        amount,
        transaction_id: Some(format!("{CHECKOUT}:{index}")),
        card_type: None,
        cardholder_name: None,
        card_number: None,
        is_change: false,
        is_tip: false,
    }
}

pub fn test_create_pos_order_records_ordered_commit(ctx: &ReducerContext) -> Result<(), String> {
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let cash_id = create_tender_method(ctx, &fixture, PaymentMethodType::Cash)?;
    let wallet_id = create_tender_method(ctx, &fixture, PaymentMethodType::DigitalWallet)?;
    let excluded_id = create_tender_method(ctx, &fixture, PaymentMethodType::Bank)?;
    let terminal_id = create_tender_method(ctx, &fixture, PaymentMethodType::Card)?;
    let config_name = format!("C2 POS {}", fixture.organization_id);
    create_pos_config(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreatePosConfigParams {
            name: config_name.clone(),
            picking_type_id: 0,
            journal_id: 0,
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
            payment_method_ids: vec![cash_id, wallet_id, terminal_id],
            trusted_config_ids: vec![],
            receipt_header: None,
            receipt_footer: None,
            proxy_ip: None,
            available_pricelist_ids: vec![],
            module_config: ModuleConfigInput {
                module_account: false,
                module_invoice: false,
                module_pos_hr: false,
                module_pos_restaurant: false,
                module_pos_discount: false,
                module_pos_loyalty: true,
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
        .ok_or("C2 POS config was not persisted")?;
    open_pos_session(ctx, fixture.organization_id, config.id, 20.0)?;
    let session = ctx
        .db
        .pos_session()
        .iter()
        .find(|session| {
            session.organization_id == fixture.organization_id && session.config_id == config.id
        })
        .ok_or("C2 POS session was not persisted")?;
    let loyalty_card = ctx.db.pos_loyalty_card().insert(PosLoyaltyCard {
        id: 0,
        organization_id: fixture.organization_id,
        partner_id: Some(fixture.partner_id),
        code: format!("C2-POS-LOYALTY-{}", fixture.organization_id),
        points: 10.0,
        points_display: "10 points".to_string(),
        currency_id: fixture.currency_id,
        balance: 0.1,
        expiration_date: None,
        state: CardState::Active,
        is_active: true,
        order_ids: vec![],
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: None,
    });
    let _device = ctx.db.iot_device().insert(IoTDevice {
        id: 0,
        hub_id: 0,
        organization_id: fixture.organization_id,
        company_id: fixture.company_id,
        name: "C2 POS display".to_string(),
        device_type: "CustomerDisplay".to_string(),
        identifier: format!("c2-pos-display-{}", fixture.organization_id),
        status: "Online".to_string(),
        capabilities: vec![],
        last_seen: None,
        workcenter_id: None,
        stock_location_id: None,
        pos_config_id: Some(config.id),
        quality_check_id: None,
        create_uid: ctx.sender(),
        create_date: ctx.timestamp,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        metadata: None,
    });
    let params = CreatePosOrderParams {
        session_id: session.id,
        partner_id: Some(fixture.partner_id),
        lines: vec![CreatePosOrderLineParams {
            product_id: fixture.product_id,
            qty: 1.0,
            uom_id: 1,
            price_unit: 10.0,
            discount: 0.0,
            tax_ids: vec![],
            tax_amount: 0.0,
            price_extra: 0.0,
            name: Some("C2 POS line".to_string()),
            full_product_name: Some("C2 POS line".to_string()),
            customer_note: None,
            attribute_value_ids: vec![],
            is_reward_line: true,
            reward_id: None,
            coupon_id: None,
            refunded_orderline_id: None,
            loyalty_points: Some(5.0),
        }],
        payments: vec![
            confirmed_tender(0, cash_id, 6.0),
            confirmed_tender(1, wallet_id, 7.0),
        ],
        to_invoice: false,
    };

    for payments in [
        vec![],
        vec![confirmed_tender(0, excluded_id, 10.0)],
        vec![confirmed_tender(0, terminal_id, 10.0)],
        vec![confirmed_tender(0, cash_id, 9.99)],
        vec![confirmed_tender(0, wallet_id, 10.01)],
        vec![confirmed_tender(0, cash_id, 10.001)],
        vec![CreatePosPaymentParams {
            is_change: true,
            ..confirmed_tender(0, cash_id, 10.0)
        }],
    ] {
        if create_pos_order(
            ctx,
            fixture.organization_id,
            CreatePosOrderParams {
                payments,
                ..params.clone()
            },
        )
        .is_ok()
        {
            return Err("Invalid POS payment unexpectedly accepted".into());
        }
    }

    create_pos_order(ctx, fixture.organization_id, params.clone())?;
    // A reply lost after commit must not create another sale, payment,
    // loyalty award, device action or projection commit.
    create_pos_order(ctx, fixture.organization_id, params.clone())?;
    let mut changed_line = params.clone();
    changed_line.lines[0].name = Some("Different product".into());
    let mut changed_payment = params.clone();
    changed_payment.payments[0].amount = 7.0;
    for changed in [changed_line, changed_payment] {
        if create_pos_order(ctx, fixture.organization_id, changed).is_ok() {
            return Err("POS checkout key accepted a different sale".into());
        }
    }
    let order = ctx
        .db
        .pos_order()
        .iter()
        .find(|order| {
            order.organization_id == fixture.organization_id && order.session_id == session.id
        })
        .ok_or("C2 POS order was not persisted")?;
    if order.amount_total != 10.0
        || order.amount_paid != 13.0
        || order.amount_return != 3.0
        || order.pos_reference.as_deref() != Some(CHECKOUT)
        || order.statement_ids.len() != 2
        || ctx
            .db
            .pos_order()
            .pos_order_by_session()
            .filter(&session.id)
            .count()
            != 1
        || ctx
            .db
            .pos_payment()
            .payment_by_session()
            .filter(&session.id)
            .count()
            != 2
    {
        return Err("Expected one split-tender receipt, two payments and exact change".into());
    }
    let period_id = ctx
        .db
        .account_period()
        .period_by_fiscal_year()
        .filter(&fixture.fiscal_year_id)
        .next()
        .ok_or("Missing fixture period")?
        .id;
    let close_period =
        || close_account_period(ctx, fixture.organization_id, fixture.company_id, period_id);
    if !matches!(close_period(), Err(error) if error.contains("open POS sessions")) {
        return Err(
            "Accounting period must stay open while sales are in an open POS session".into(),
        );
    }
    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == fixture.organization_id
                && commit.operation_id == "erp.create_pos_order"
                && commit.correlation_id == format!("pos-session:{}:order:{}", session.id, order.id)
        })
        .collect();
    if commits.len() != 1 || commits[0].row_change_count != 8 {
        return Err(format!(
            "POS order commit count mismatch: {} / {:?}",
            commits.len(),
            commits.first().map(|commit| commit.row_change_count)
        ));
    }
    let commit = &commits[0];
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == fixture.organization_id
                && change.commit_sequence == commit.sequence
        })
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let tables: Vec<_> = changes
        .iter()
        .map(|change| change.table_name.as_str())
        .collect();
    if tables
        != [
            "pos_session",
            "pos_order",
            "pos_order_line",
            "pos_payment",
            "pos_payment",
            "pos_loyalty_card",
            "iot_action",
            "accounting_operation_receipt",
        ]
    {
        return Err(format!("POS order commit row order mismatch: {tables:?}"));
    }
    let updated_card = ctx
        .db
        .pos_loyalty_card()
        .id()
        .find(&loyalty_card.id)
        .ok_or("C2 loyalty card was not persisted")?;
    if updated_card.points != 15.0 || changes[5].row_json.is_none() {
        return Err("POS order commit omitted the updated loyalty card full row".to_string());
    }
    let actions: Vec<_> = ctx
        .db
        .iot_action()
        .iter()
        .filter(|action| {
            action.organization_id == fixture.organization_id
                && action.device_id == _device.id
                && action.triggered_by == "create_pos_order"
        })
        .collect();
    if actions.len() != 1 || changes[6].row_json.is_none() {
        return Err("POS order commit omitted the created IoT action full row".to_string());
    }

    let wallet = ctx
        .db
        .pos_payment()
        .id()
        .find(&order.statement_ids[1])
        .ok_or("Missing wallet payment")?;
    if wallet.payment_status != PaymentStatus::Done
        || wallet.transaction_id != params.payments[1].transaction_id
    {
        return Err("Wallet confirmation or reference missing".into());
    }
    ctx.db.pos_payment().id().update(PosPayment {
        payment_status: PaymentStatus::Pending,
        ..wallet.clone()
    });
    if close_pos_session(ctx, fixture.organization_id, session.id, 23.0).is_ok() {
        return Err("Unconfirmed POS payment allowed session close".into());
    }
    ctx.db.pos_payment().id().update(wallet);
    compute_pos_session_totals(ctx, fixture.organization_id, session.id)?;
    close_pos_session(ctx, fixture.organization_id, session.id, 23.0)?;
    create_pos_order(ctx, fixture.organization_id, params.clone())?;
    let closed = ctx
        .db
        .pos_session()
        .id()
        .find(&session.id)
        .ok_or("Missing closed session")?;
    if closed.state != SessionState::Closed
        || closed.order_count != 1
        || closed.cash_register_total_entry_encoding != 3.0
        || closed.cash_register_balance_start + closed.cash_register_total_entry_encoding != 23.0
        || compute_pos_session_totals(ctx, fixture.organization_id, session.id).is_ok()
    {
        return Err("POS drawer should contain opening balance plus net cash exactly once".into());
    }
    // A new shift cannot claim the previous checkout key. Legacy callers
    // without keys can still record valid sales, without replay guarantees.
    open_pos_session(ctx, fixture.organization_id, config.id, 23.0)?;
    let next = ctx
        .db
        .pos_session()
        .session_by_config()
        .filter(&config.id)
        .find(|row| row.state == SessionState::Opened)
        .ok_or("Missing new shift")?;
    let mut next_order = CreatePosOrderParams {
        session_id: next.id,
        ..params
    };
    if create_pos_order(ctx, fixture.organization_id, next_order.clone()).is_ok() {
        return Err("New shift unexpectedly accepted a prior checkout key".into());
    }
    next_order.payments = vec![CreatePosPaymentParams {
        transaction_id: None,
        ..confirmed_tender(0, wallet_id, 10.0)
    }];
    create_pos_order(ctx, fixture.organization_id, next_order)?;
    close_pos_session(ctx, fixture.organization_id, next.id, 23.0)?;
    let next = ctx
        .db
        .pos_session()
        .id()
        .find(&next.id)
        .ok_or("Missing closed shift")?;
    if next.order_count != 1 || next.cash_register_total_entry_encoding != 0.0 {
        return Err("Wallet-only sale affected drawer cash".into());
    }
    close_period()?;
    Ok(())
}
