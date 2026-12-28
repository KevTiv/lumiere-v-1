/// Payments — AccountPayment
///
/// Backs the `payment_ids` foreign key on BankReconciliationLine and POS transactions.
/// A payment is a cash/bank movement that settles one or more invoices or bills.
use crate::core::business_changes::write_business_audit;
use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::chart_of_accounts::account_account;
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::accounting::idempotency::{record_result, replayed_result};
use crate::accounting::journal_entries::{
    account_move, account_move_line, insert_draft_account_move_line,
    is_receivable_or_payable_line_type, reconcile_payment_with_invoice_impl,
    require_invoice_not_bank_payment, AccountMove, AccountMoveLine, AddAccountMoveLineParams,
};
use crate::accounting::money::pilot_money_minor_units;
use crate::accounting::relations::{
    require_active_account, require_active_currency_id, require_active_journal,
    require_contact_in_scope,
};
use crate::accounting::tax_management::account_tax;
use crate::core::organization::{company, require_company_in_organization};
use crate::helpers::{check_permission, next_doc_number, write_audit_log_v2, AuditLogParams};
use crate::sales::sales_core::{sale_order, SaleOrder};
use crate::types::{
    AccountMoveState, AccountTypeInternal, MoveType, PartnerType, PaymentState, PaymentType,
    TaxAmountType, TaxTypeUse,
};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::{
    request_guarded_action, GuardedActionGateOutcome, RequestGuardedActionParams,
};

// ── Table ─────────────────────────────────────────────────────────────────────

/// Account Payment — A single payment registered against invoices or bills.
/// On posting, a corresponding AccountMove (journal entry) is automatically created.
#[spacetimedb::table(
    accessor = account_payment,
    public,
    index(accessor = payment_by_org, btree(columns = [organization_id])),
    index(accessor = payment_by_partner, btree(columns = [partner_id])),
    index(accessor = payment_by_state, btree(columns = [state]))
)]
#[derive(Clone)]
pub struct AccountPayment {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub name: Option<String>,      // "PAY-0001" — set on post
    pub move_id: Option<u64>,      // Linked AccountMove (set on post)
    pub payment_type: PaymentType, // InBound (customer pays) | OutBound (we pay supplier)
    pub partner_type: PartnerType, // Customer | Supplier
    pub partner_id: u64,
    pub amount: f64,
    pub currency_id: u64,
    pub date: Timestamp,
    pub journal_id: u64,
    pub ref_: Option<String>,             // Internal reference
    pub memo: Option<String>,             // Communication shown on bank statement
    pub reconciled_invoice_ids: Vec<u64>, // Invoices settled by this payment
    pub reconciled_bill_ids: Vec<u64>,    // Bills settled by this payment
    pub state: PaymentState,              // NotPaid (Draft) | Paid (Posted) | Reversed (Cancelled)
    pub created_at: Timestamp,
    pub create_uid: Identity,
    // Append new columns to preserve the deployed table layout.
    /// Exact posted reversal created by `cancel_payment`; at most one per payment.
    #[default(None::<u64>)]
    pub reversal_move_id: Option<u64>,
}

// ── Params ────────────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreatePaymentParams {
    pub idempotency_key: String,
    pub company_id: u64,
    pub payment_type: PaymentType,
    pub partner_type: PartnerType,
    pub partner_id: u64,
    pub amount: f64,
    pub currency_id: u64,
    pub date: Option<Timestamp>,
    pub journal_id: u64,
    pub ref_: Option<String>,
    pub memo: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

pub(crate) fn payment_line_params(
    account_id: u64,
    name: String,
    debit: f64,
    credit: f64,
    sequence: u32,
    partner_id: u64,
    payment_id: u64,
) -> AddAccountMoveLineParams {
    AddAccountMoveLineParams {
        account_id,
        name,
        debit,
        credit,
        sequence,
        quantity: 1.0,
        price_unit: debit.max(credit),
        discount: 0.0,
        tax_ids: vec![],
        partner_id: Some(partner_id),
        product_id: None,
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
        payment_id: Some(payment_id),
        statement_line_id: None,
        matching_number: None,
        matching_label: None,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        metadata: None,
    }
}

pub(crate) fn resolve_payment_liquidity_account(
    ctx: &ReducerContext,
    payment: &AccountPayment,
) -> Result<u64, String> {
    let journal = require_active_journal(
        ctx,
        payment.organization_id,
        payment.company_id,
        payment.journal_id,
        "payment",
    )?;
    let account_id = journal
        .default_account_id
        .or(journal.bank_account_id)
        .ok_or_else(|| "Payment journal missing default/bank liquidity account".to_string())?;
    let account = require_active_account(
        ctx,
        payment.organization_id,
        payment.company_id,
        account_id,
        "payment liquidity",
    )?;
    if account.internal_type != Some(AccountTypeInternal::Liquidity) && !account.is_bank_account {
        return Err("payment liquidity account has the wrong role".to_string());
    }
    Ok(account.id)
}

pub(crate) fn resolve_payment_clearing_account(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    payment_type: PaymentType,
    preferred_account_id: Option<u64>,
) -> Result<(u64, &'static str), String> {
    let want = match payment_type {
        PaymentType::InBound => AccountTypeInternal::Receivable,
        PaymentType::OutBound => AccountTypeInternal::Payable,
    };
    let label = match want {
        AccountTypeInternal::Receivable => "receivable",
        AccountTypeInternal::Payable => "payable",
        _ => "clearing",
    };

    // A4: prefer the invoice's AR/AP account when provided and valid for company+type.
    if let Some(pref) = preferred_account_id {
        if let Some(acct) = ctx.db.account_account().id().find(&pref) {
            if acct.organization_id == organization_id
                && acct.company_id == company_id
                && !acct.deprecated
                && acct.internal_type.as_ref() == Some(&want)
            {
                return Ok((acct.id, label));
            }
        }
    }

    let account_id = ctx
        .db
        .account_account()
        .account_by_company()
        .filter(&company_id)
        .find(|a| {
            a.organization_id == organization_id
                && !a.deprecated
                && a.internal_type.as_ref() == Some(&want)
        })
        .map(|a| a.id)
        .ok_or_else(|| format!("No active {label} account found for company {company_id}"))?;
    Ok((account_id, label))
}

/// Prefer AR/AP account from an open invoice/bill for the payment partner (A4).
pub(crate) fn preferred_clearing_account_for_partner(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    partner_id: u64,
    payment_type: &PaymentType,
) -> Option<u64> {
    let want_move_types: &[MoveType] = match payment_type {
        PaymentType::InBound => &[MoveType::OutInvoice, MoveType::OutRefund],
        PaymentType::OutBound => &[MoveType::InInvoice, MoveType::InRefund],
    };
    for move_row in ctx.db.account_move().iter() {
        if move_row.organization_id != organization_id
            || move_row.company_id != company_id
            || move_row.partner_id != Some(partner_id)
            || move_row.state != AccountMoveState::Posted
            || move_row.amount_residual.abs() <= 0.01
        {
            continue;
        }
        if !want_move_types
            .iter()
            .any(|t| std::mem::discriminant(t) == std::mem::discriminant(&move_row.move_type))
        {
            continue;
        }
        if let Some(line) = ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(&move_row.id)
            .find(|l| {
                is_receivable_or_payable_line_type(l.account_internal_type.as_deref())
                    && l.amount_residual.abs() > 0.01
            })
        {
            return Some(line.account_id);
        }
    }
    None
}

/// Insert liquidity + AR/AP clearing lines on a draft payment move and mark it Posted.
/// Shared by `post_payment_impl` and operational `post_ledger_payment`.
pub(crate) fn insert_balanced_payment_lines_and_post(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    mut move_record: AccountMove,
) -> Result<(AccountMove, u64, u64), String> {
    let amount = payment.amount;
    let payment_type = payment.payment_type.clone();
    let partner_id = payment.partner_id;
    let payment_id = payment.id;
    let liquidity_account_id = resolve_payment_liquidity_account(ctx, payment)?;
    let preferred_clearing =
        crate::accounting::bank_reconciliation::bank_payment_clearing_account(ctx, payment)?
            .or_else(|| {
                preferred_clearing_account_for_partner(
                    ctx,
                    payment.organization_id,
                    payment.company_id,
                    partner_id,
                    &payment_type,
                )
            });
    let refund_account = super::reviewed_sales::refund_account(ctx, payment)?;
    let (clearing_account_id, clearing_label) = resolve_payment_clearing_account(
        ctx,
        payment.organization_id,
        payment.company_id,
        if refund_account.is_some() {
            PaymentType::InBound
        } else {
            payment_type.clone()
        },
        refund_account.or(preferred_clearing),
    )?;
    if refund_account.is_some_and(|id| id != clearing_account_id) {
        return Err("Refund receivable account changed".into());
    }

    let (bank_debit, bank_credit, clear_debit, clear_credit) = match payment_type {
        PaymentType::InBound => (amount, 0.0, 0.0, amount),
        PaymentType::OutBound => (0.0, amount, amount, 0.0),
    };

    insert_draft_account_move_line(
        ctx,
        &move_record,
        payment_line_params(
            liquidity_account_id,
            "Bank".to_string(),
            bank_debit,
            bank_credit,
            1,
            partner_id,
            payment_id,
        ),
    )?;
    let clearing_line = insert_draft_account_move_line(
        ctx,
        &move_record,
        payment_line_params(
            clearing_account_id,
            format!("Accounts {}", clearing_label),
            clear_debit,
            clear_credit,
            2,
            partner_id,
            payment_id,
        ),
    )?;
    // Explicit clearing label for reconcile (snake); residual must stay open until register.
    ctx.db.account_move_line().id().update(AccountMoveLine {
        account_internal_type: Some(clearing_label.to_string()),
        amount_residual: amount,
        amount_residual_currency: amount,
        ..clearing_line
    });

    for ml in ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_record.id)
    {
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Posted,
            ..ml
        });
    }
    move_record = ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    });

    Ok((move_record, liquidity_account_id, clearing_account_id))
}

fn assert_existing_payment_move_ready(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    move_id: u64,
) -> Result<AccountMove, String> {
    let move_record = ctx
        .db
        .account_move()
        .id()
        .find(&move_id)
        .ok_or("Linked payment move not found")?;
    if move_record.organization_id != payment.organization_id {
        return Err("Linked payment move belongs to a different organization".to_string());
    }
    if move_record.company_id != payment.company_id {
        return Err("Linked payment move belongs to a different company".to_string());
    }
    if move_record.state != AccountMoveState::Posted {
        return Err("Linked payment move must be posted before marking payment Paid".to_string());
    }
    let line_count = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .count();
    if line_count < 2 {
        return Err(format!(
            "Linked payment move must have balanced lines, got {line_count}"
        ));
    }
    let debit: f64 = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .map(|l| l.debit)
        .sum();
    let credit: f64 = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .map(|l| l.credit)
        .sum();
    if (debit - credit).abs() > 0.01 {
        return Err(format!(
            "Linked payment move unbalanced: debit={debit} credit={credit}"
        ));
    }
    Ok(move_record)
}

/// Wave C WHT MVP: if outbound supplier payment and company has active pack WHT taxes,
/// record withhold amount on the payment journal move metadata (no full WHT certificate engine).
fn wht_metadata_for_vendor_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    payment: &AccountPayment,
) -> Option<String> {
    if payment.payment_type != PaymentType::OutBound
        || payment.partner_type != PartnerType::Supplier
    {
        return None;
    }

    let wht_tax = ctx.db.account_tax().iter().find(|t| {
        t.organization_id == organization_id
            && t.company_id == payment.company_id
            && t.active
            && t.type_tax_use == TaxTypeUse::Withholding
    })?;

    let rate = match wht_tax.amount_type {
        TaxAmountType::Percent => wht_tax.amount / 100.0,
        _ => wht_tax.amount,
    };
    if rate <= 0.0 {
        return None;
    }

    let withhold_amount = payment.amount * rate;
    let net_payable = payment.amount - withhold_amount;
    Some(
        serde_json::json!({
            "wht": {
                "tax_id": wht_tax.id,
                "tax_name": wht_tax.name,
                "rate": rate,
                "gross_amount": payment.amount,
                "withhold_amount": withhold_amount,
                "net_payable": net_payable,
                "note": "MVP: metadata only — no separate WHT liability journal lines yet"
            }
        })
        .to_string(),
    )
}

// ── Reducers ──────────────────────────────────────────────────────────────────

/// Create a payment in Draft state.
/// Call `post_payment` to confirm it and generate the journal entry.
#[reducer]
pub fn create_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentParams,
) -> Result<(), String> {
    if params.idempotency_key.starts_with("reviewed-sales-order:")
        || params
            .idempotency_key
            .starts_with("reviewed-refund-sales-order:")
    {
        return Err("Use the reviewed Sales receipt operation".into());
    }
    create_order_payment(ctx, organization_id, params)
}

pub(super) fn create_order_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;
    let payload_fingerprint = format!("{params:?}");
    if replayed_result(
        ctx,
        organization_id,
        params.company_id,
        "create_payment",
        &params.idempotency_key,
        &payload_fingerprint,
    )?
    .is_some()
    {
        return Ok(());
    }
    if params.amount <= 0.0 {
        return Err("Payment amount must be positive".to_string());
    }
    let sales_target = super::sales_receipts::PaymentTarget::check(ctx, organization_id, &params)?;
    let date = params
        .date
        .ok_or_else(|| "payment date is required".to_string())?;
    if let Some(ref raw_ref) = params.ref_ {
        let canonical = super::payment_dedup::canonical_provider_reference(raw_ref);
        if !canonical.is_empty() {
            let decimals =
                require_active_currency_id(ctx, params.currency_id, "payment")?.decimal_places;
            let amount_minor = pilot_money_minor_units(params.amount, decimals)?;
            let direction = match params.payment_type {
                PaymentType::InBound => "inbound",
                PaymentType::OutBound => "outbound",
            };
            super::payment_dedup::ensure_no_cross_channel_duplicate(
                ctx,
                organization_id,
                &super::payment_dedup::DuplicateCandidate {
                    channel: super::payment_dedup::PaymentIntakeChannel::ManualPayment,
                    company_id: params.company_id,
                    currency_id: params.currency_id,
                    direction: direction.to_string(),
                    amount_minor,
                    occurred_at_micros: date.to_micros_since_unix_epoch(),
                    counterparty_key: Some(format!("partner:{}", params.partner_id)),
                    idempotency_key: Some(params.idempotency_key.clone()),
                    provider_references: vec![raw_ref.clone()],
                    originating_record: None,
                },
                None,
            )?;
        }
    }
    let journal = require_active_journal(
        ctx,
        organization_id,
        params.company_id,
        params.journal_id,
        "payment",
    )?;
    if !matches!(
        journal.type_,
        crate::types::JournalType::Bank
            | crate::types::JournalType::Cash
            | crate::types::JournalType::Check
    ) {
        return Err("payment journal must be bank, cash, or check".to_string());
    }
    require_active_currency_id(ctx, params.currency_id, "payment")?;
    if journal
        .currency_id
        .is_some_and(|currency_id| currency_id != params.currency_id)
    {
        return Err("payment currency is incompatible with the journal".to_string());
    }
    let partner = require_contact_in_scope(
        ctx,
        organization_id,
        params.company_id,
        params.partner_id,
        "payment partner",
    )?;
    match &params.partner_type {
        PartnerType::Customer if !partner.is_customer => {
            return Err("payment partner is not a customer".to_string());
        }
        PartnerType::Supplier if !partner.is_vendor => {
            return Err("payment partner is not a supplier".to_string());
        }
        _ => {}
    }
    let payment = ctx.db.account_payment().insert(AccountPayment {
        id: 0,
        organization_id,
        company_id: params.company_id,
        name: None,
        move_id: None,
        reversal_move_id: None,
        payment_type: params.payment_type,
        partner_type: params.partner_type,
        partner_id: params.partner_id,
        amount: params.amount,
        currency_id: params.currency_id,
        date,
        journal_id: params.journal_id,
        ref_: params.ref_,
        memo: params.memo,
        reconciled_invoice_ids: vec![],
        reconciled_bill_ids: vec![],
        state: PaymentState::NotPaid,
        created_at: ctx.timestamp,
        create_uid: ctx.sender(),
    });
    write_business_audit(
        ctx,
        organization_id,
        "create_payment",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "account_payment",
            record_id: payment.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    if let Some(target) = sales_target {
        target.save(ctx, organization_id, params.company_id, payment.id);
    }
    record_result(
        ctx,
        organization_id,
        params.company_id,
        "create_payment",
        params.idempotency_key,
        payload_fingerprint,
        "account_payment",
        payment.id,
    );
    Ok(())
}

/// Post (confirm) a payment.
/// Generates a document number and creates the corresponding AccountMove journal entry.
#[reducer]
pub fn post_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
) -> Result<(), String> {
    post_payment_impl(ctx, organization_id, payment_id, false)
}

pub fn post_payment_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "post")?;
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    if payment.state != PaymentState::NotPaid {
        return Err("Payment is not in draft state".to_string());
    }
    require_company_in_organization(ctx, organization_id, payment.company_id)?;
    let _ = super::sales_receipts::check_payment_target(ctx, &payment, None)?;
    require_active_journal(
        ctx,
        organization_id,
        payment.company_id,
        payment.journal_id,
        "payment",
    )?;
    require_active_currency_id(ctx, payment.currency_id, "payment")?;
    require_contact_in_scope(
        ctx,
        organization_id,
        payment.company_id,
        payment.partner_id,
        "payment partner",
    )?;
    crate::accounting::bank_reconciliation::bank_payment_clearing_account(ctx, &payment)?;

    if !skip_approval_check {
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: payment.company_id,
                    action: GuardedActionKey::PostPayment,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::PostPayment { payment_id },
                    idempotency_key: format!("post-payment:{payment_id}"),
                    correlation_id: format!("account-payment:{payment_id}:post"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
    }

    ensure_accounting_period_open_for_date(ctx, payment.company_id, payment.date)?;

    if payment.amount <= 0.0 {
        return Err("Payment amount must be positive".to_string());
    }

    // Subscription (and similar) paths may pre-build a balanced move and link it
    // before calling this gate — mark Paid without creating a second journal header.
    if let Some(existing_move_id) = payment.move_id {
        let move_record = assert_existing_payment_move_ready(ctx, &payment, existing_move_id)?;
        let name = payment
            .name
            .clone()
            .unwrap_or_else(|| next_doc_number(ctx, payment.organization_id, "PAY"));
        ctx.db.account_payment().id().update(AccountPayment {
            name: Some(name),
            state: PaymentState::Paid,
            ..payment
        });
        write_business_audit(
            ctx,
            organization_id,
            "post_payment",
            AuditLogParams {
                company_id: Some(move_record.company_id),
                table_name: "account_payment",
                record_id: payment_id,
                action: "POST",
                old_values: None,
                new_values: Some(
                    serde_json::json!({
                        "move_id": move_record.id,
                        "linked_existing_move": true,
                    })
                    .to_string(),
                ),
                changed_fields: vec!["state".to_string(), "name".to_string()],
                metadata: None,
            },
        )?;
        super::bank_settlement_lifecycle::payment_posted(ctx, payment_id)?;
        return Ok(());
    }

    let name = next_doc_number(ctx, organization_id, "PAY");
    let amount = payment.amount;
    let partner_id = payment.partner_id;
    let company_id = payment.company_id;
    let company_currency_id = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Payment company not found")?
        .currency_id;
    require_active_currency_id(ctx, company_currency_id, "company")?;
    let wht_metadata = wht_metadata_for_vendor_payment(ctx, organization_id, &payment);

    // Draft move first so line inserts stay consistent; mark Posted after balanced lines.
    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: name.clone(),
        ref_: payment.ref_.clone(),
        move_type: MoveType::Entry,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: payment.date,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: None,
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: payment.memo.clone(),
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(partner_id),
        commercial_partner_id: Some(partner_id),
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_user_id: None,
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: payment.journal_id,
        currency_id: payment.currency_id,
        company_currency_id,
        amount_untaxed: amount,
        amount_tax: 0.0,
        amount_total: amount,
        amount_residual: 0.0,
        amount_untaxed_signed: amount,
        amount_tax_signed: 0.0,
        amount_total_signed: amount,
        amount_total_in_currency_signed: amount,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::Paid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: wht_metadata,
    });

    let (move_record, liquidity_account_id, clearing_account_id) =
        insert_balanced_payment_lines_and_post(ctx, &payment, move_record)?;

    ctx.db.account_payment().id().update(AccountPayment {
        name: Some(name),
        move_id: Some(move_record.id),
        state: PaymentState::Paid,
        ..payment
    });

    write_business_audit(
        ctx,
        organization_id,
        "post_payment",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_payment",
            record_id: payment_id,
            action: "POST",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_id": move_record.id,
                    "liquidity_account_id": liquidity_account_id,
                    "clearing_account_id": clearing_account_id,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "state".to_string(),
                "name".to_string(),
                "move_id".to_string(),
            ],
            metadata: None,
        },
    )?;
    super::bank_settlement_lifecycle::payment_posted(ctx, payment_id)?;
    Ok(())
}

fn reverse_posted_payment_move(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    original_move_id: u64,
) -> Result<u64, String> {
    reverse_posted_payment_move_at(ctx, payment, original_move_id, ctx.timestamp)
}

pub(super) fn reverse_posted_payment_move_at(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    original_move_id: u64,
    date: Timestamp,
) -> Result<u64, String> {
    let original = ctx
        .db
        .account_move()
        .id()
        .find(&original_move_id)
        .ok_or("Payment journal move not found")?;
    if original.organization_id != payment.organization_id
        || original.company_id != payment.company_id
        || original.state != AccountMoveState::Posted
    {
        return Err("Payment journal move is not posted in payment scope".to_string());
    }
    let original_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&original_move_id)
        .collect();
    if original_lines.len() < 2 {
        return Err("Payment journal move must have at least two lines".to_string());
    }
    let debit: f64 = original_lines.iter().map(|line| line.debit).sum();
    let credit: f64 = original_lines.iter().map(|line| line.credit).sum();
    if (debit - credit).abs() > 0.01 {
        return Err("Payment journal move is not balanced".to_string());
    }

    ensure_accounting_period_open_for_date(ctx, payment.company_id, date)?;
    let reversal = ctx.db.account_move().insert(AccountMove {
        id: 0,
        name: next_doc_number(ctx, payment.organization_id, "PAYREV"),
        ref_: Some(format!("Reversal of payment move {original_move_id}")),
        state: AccountMoveState::Draft,
        date,
        invoice_origin: Some(format!("account-payment:{}", payment.id)),
        posted_before: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some(
            serde_json::json!({
                "reverses_payment_move_id": original_move_id,
                "account_payment_id": payment.id,
            })
            .to_string(),
        ),
        ..original
    });
    for (index, line) in original_lines.into_iter().enumerate() {
        let inserted = insert_draft_account_move_line(
            ctx,
            &reversal,
            payment_line_params(
                line.account_id,
                format!("Reversal: {}", line.name),
                line.credit,
                line.debit,
                (index + 1) as u32,
                payment.partner_id,
                payment.id,
            ),
        )?;
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Posted,
            amount_residual: 0.0,
            amount_residual_currency: 0.0,
            is_matching: true,
            ..inserted
        });
    }
    let reversal_id = reversal.id;
    let original_metadata = original.metadata.clone();
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..reversal
    });

    // If this payment posted linked separately-charged fee moves (PAY-01), reverse each once.
    if let Some(link) =
        super::payment_fees::parse_posting_link_from_metadata(original_metadata.as_deref())?
    {
        for sep_move_id in link.separate_fee_move_ids {
            let sep_key = format!("reverse-separate-fee-move:{sep_move_id}");
            if replayed_result(
                ctx,
                payment.organization_id,
                payment.company_id,
                super::payment_fees::FEE_REVERSAL_RECEIPT_KIND,
                &sep_key,
                &sep_key,
            )?
            .is_some()
            {
                continue;
            }
            let sep_orig = ctx
                .db
                .account_move()
                .id()
                .find(&sep_move_id)
                .ok_or("Linked separate fee move not found")?;
            if sep_orig.organization_id != payment.organization_id
                || sep_orig.company_id != payment.company_id
                || sep_orig.state != AccountMoveState::Posted
            {
                return Err("Linked separate fee move is not posted in payment scope".to_string());
            }
            let sep_lines: Vec<_> = ctx
                .db
                .account_move_line()
                .move_line_by_move()
                .filter(&sep_move_id)
                .collect();
            if sep_lines.len() < 2 {
                return Err("Linked separate fee move must have balanced lines".to_string());
            }
            let sep_rev = ctx.db.account_move().insert(AccountMove {
                id: 0,
                name: next_doc_number(ctx, payment.organization_id, "PAYFEER"),
                ref_: Some(format!("Reversal of separate fee move {sep_move_id}")),
                state: AccountMoveState::Draft,
                date,
                invoice_origin: Some(format!("account-payment:{}:fee-reversal", payment.id)),
                posted_before: false,
                create_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                metadata: Some(
                    serde_json::json!({
                        "reversesSeparateFeeMoveId": sep_move_id,
                        "accountPaymentId": payment.id,
                        "reversalCollectionMoveId": reversal_id,
                    })
                    .to_string(),
                ),
                ..sep_orig
            });
            for (index, line) in sep_lines.into_iter().enumerate() {
                let inserted = insert_draft_account_move_line(
                    ctx,
                    &sep_rev,
                    payment_line_params(
                        line.account_id,
                        format!("Reversal: {}", line.name),
                        line.credit,
                        line.debit,
                        (index + 1) as u32,
                        payment.partner_id,
                        payment.id,
                    ),
                )?;
                ctx.db.account_move_line().id().update(AccountMoveLine {
                    parent_state: AccountMoveState::Posted,
                    amount_residual: 0.0,
                    amount_residual_currency: 0.0,
                    is_matching: true,
                    ..inserted
                });
            }
            let sep_rev_id = sep_rev.id;
            ctx.db.account_move().id().update(AccountMove {
                state: AccountMoveState::Posted,
                posted_before: true,
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                ..sep_rev
            });
            record_result(
                ctx,
                payment.organization_id,
                payment.company_id,
                super::payment_fees::FEE_REVERSAL_RECEIPT_KIND,
                sep_key.clone(),
                sep_key,
                "account_move",
                sep_rev_id,
            );
        }
    }
    Ok(reversal_id)
}

fn unwind_payment_allocations(
    ctx: &ReducerContext,
    payment: &AccountPayment,
) -> Result<Vec<u64>, String> {
    if payment.state != PaymentState::Paid {
        return Err("Only posted payments can have allocations unwound".to_string());
    }
    let payment_move_id = payment
        .move_id
        .ok_or("Posted payment is missing linked journal move")?;
    let payment_move = ctx
        .db
        .account_move()
        .id()
        .find(&payment_move_id)
        .ok_or("Payment journal move not found")?;
    if payment_move.organization_id != payment.organization_id
        || payment_move.company_id != payment.company_id
        || payment_move.state != AccountMoveState::Posted
    {
        return Err("Payment journal move is not posted in payment scope".to_string());
    }

    let mut invoice_ids = payment.reconciled_invoice_ids.clone();
    invoice_ids.extend(payment.reconciled_bill_ids.iter().copied());
    invoice_ids.sort_unstable();
    if invoice_ids.is_empty() {
        return Err("Payment has no reconciled allocations to unwind".to_string());
    }
    if invoice_ids.windows(2).any(|pair| pair[0] == pair[1]) {
        return Err("Payment allocation identity is duplicated".to_string());
    }

    ensure_accounting_period_open_for_date(ctx, payment.company_id, ctx.timestamp)?;

    // Check both sides of every application before the first mutation.
    // Legacy lines without receipts must still prove sole ownership.
    let mut clearing = super::payment_shares::Clearing::default();
    let decimals = require_active_currency_id(ctx, payment.currency_id, "payment")?.decimal_places;
    let scale = 10_f64.powi(i32::from(decimals));
    let minor = |value: f64| pilot_money_minor_units(value.abs(), decimals);
    let sum_applied = |total: i64, line: &AccountMoveLine| -> Result<i64, String> {
        let applied = minor(line.balance)? - minor(line.amount_residual)?;
        if applied < 0 {
            return Err("Invalid reconciliation residual".into());
        }
        total
            .checked_add(applied)
            .ok_or("Allocation amount overflow".into())
    };
    let mut invoice_total = 0_i64;
    let mut plans = Vec::with_capacity(invoice_ids.len());
    for invoice_id in &invoice_ids {
        let invoice = ctx
            .db
            .account_move()
            .id()
            .find(invoice_id)
            .ok_or_else(|| format!("Reconciled invoice/bill {invoice_id} not found"))?;
        if invoice.organization_id != payment.organization_id
            || invoice.company_id != payment.company_id
        {
            return Err(format!(
                "Reconciled invoice/bill {invoice_id} does not match payment scope"
            ));
        }
        if invoice.state != AccountMoveState::Posted {
            return Err(format!(
                "Reconciled invoice/bill {invoice_id} is not posted"
            ));
        }
        let matching_number = format!("MATCH-{payment_move_id}-{invoice_id}");
        let lines: Vec<_> = ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(invoice_id)
            .filter(|line| {
                is_receivable_or_payable_line_type(line.account_internal_type.as_deref())
            })
            .collect();
        if lines.is_empty() {
            return Err(format!(
                "Reconciled invoice/bill {invoice_id} has no receivable/payable lines"
            ));
        }
        if let Some(plan) = clearing.plan(ctx, payment, &invoice, &lines, decimals)? {
            invoice_total = invoice_total
                .checked_add(plan.applied)
                .ok_or("Allocation amount overflow")?;
            plans.push((invoice, plan, matching_number));
            continue;
        }
        if lines.iter().any(|line| {
            line.matching_number
                .as_deref()
                .is_some_and(|owner| owner != matching_number)
        }) {
            return Err(format!(
                "Reconciled invoice/bill {invoice_id} has allocations owned by another payment"
            ));
        }
        let applied = lines
            .iter()
            .filter(|line| line.matching_number.as_deref() == Some(matching_number.as_str()))
            .try_fold(0_i64, sum_applied)?;
        if applied == 0 {
            return Err(format!(
                "Reconciled invoice/bill {invoice_id} has no effect owned by this payment"
            ));
        }
        invoice_total = invoice_total
            .checked_add(applied)
            .ok_or("Allocation amount overflow")?;
        let lines = lines
            .into_iter()
            .filter(|line| line.matching_number.as_deref() == Some(matching_number.as_str()))
            .map(|line| AccountMoveLine {
                amount_residual: line.balance,
                amount_residual_currency: line.balance,
                matching_number: None,
                is_matching: false,
                ..line
            })
            .collect();
        plans.push((
            invoice,
            super::payment_shares::Restoration {
                lines,
                applied,
                tracked: false,
            },
            matching_number,
        ));
    }

    let accepted_matching_numbers: Vec<_> = plans
        .iter()
        .map(|(_, _, matching_number)| matching_number.as_str())
        .collect();
    let payment_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .collect();
    if payment_lines.is_empty()
        || payment_lines.iter().any(|line| {
            line.matching_number
                .as_deref()
                .is_some_and(|owner| !accepted_matching_numbers.contains(&owner))
        })
    {
        return Err("Payment clearing lines do not match its recorded allocations".to_string());
    }
    // The latest matching number can hide an earlier partial payment on
    // the same line. Restoring its whole balance would undo both receipts.
    if invoice_total != payment_lines.iter().try_fold(0_i64, sum_applied)? {
        return Err("Reconciled invoices have allocations owned by another payment".into());
    }

    clearing.verify(&payment_lines, decimals)?;
    for (invoice, plan, matching_number) in plans {
        if plan.tracked {
            super::payment_shares::record(ctx, &invoice, payment, decimals, None)?;
        }
        for line in plan.lines {
            ctx.db.account_move_line().id().update(AccountMoveLine {
                matching_label: if line.matching_number.is_some() {
                    line.matching_label
                } else {
                    None
                },
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                ..line
            });
        }
        let restored_minor = ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(&invoice.id)
            .filter(|line| {
                is_receivable_or_payable_line_type(line.account_internal_type.as_deref())
            })
            .try_fold(0_i64, |total, line| {
                total
                    .checked_add(minor(line.amount_residual)?)
                    .ok_or_else(|| "Allocation amount overflow".to_string())
            })?;
        let restored_residual = restored_minor as f64 / scale;
        let restored_state = if restored_minor == minor(invoice.amount_total)? {
            PaymentState::NotPaid
        } else {
            PaymentState::Partial
        };
        if let Some(sale_order_id) = invoice
            .sale_order_id
            .filter(|_| invoice.move_type == MoveType::OutInvoice)
        {
            if let Some(order) = ctx.db.sale_order().id().find(&sale_order_id) {
                if order.organization_id != payment.organization_id
                    || order.company_id != payment.company_id
                {
                    return Err("Invoice sale order does not match payment scope".to_string());
                }
                ctx.db.sale_order().id().update(SaleOrder {
                    amount_paid: (minor(order.amount_paid)? - plan.applied).max(0) as f64 / scale,
                    amount_residual: (minor(order.amount_residual)? + plan.applied)
                        .min(minor(order.amount_total)?)
                        as f64
                        / scale,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..order
                });
            }
        }
        ctx.db.account_move().id().update(AccountMove {
            amount_residual: restored_residual,
            amount_residual_signed: restored_residual,
            payment_state: restored_state,
            invoice_has_outstanding: restored_minor > 0,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..invoice
        });
        write_audit_log_v2(
            ctx,
            payment.organization_id,
            AuditLogParams {
                company_id: Some(payment.company_id),
                table_name: "account_move",
                record_id: invoice.id,
                action: "UNRECONCILE",
                old_values: Some(
                    serde_json::json!({
                        "payment_move_id": payment_move_id,
                        "matching_number": matching_number,
                    })
                    .to_string(),
                ),
                new_values: Some(
                    serde_json::json!({ "amount_residual": restored_residual, "released_minor": plan.applied }).to_string(),
                ),
                changed_fields: vec!["payment_state".to_string(), "amount_residual".to_string()],
                metadata: None,
            },
        );
    }

    for line in payment_lines {
        ctx.db.account_move_line().id().update(AccountMoveLine {
            amount_residual: line.balance.abs(),
            amount_residual_currency: line.balance.abs(),
            matching_number: None,
            matching_label: None,
            is_matching: false,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }
    let restored_payment_residual: f64 = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .map(|line| line.amount_residual.abs())
        .sum();
    ctx.db.account_move().id().update(AccountMove {
        amount_residual: restored_payment_residual,
        amount_residual_signed: restored_payment_residual,
        payment_state: PaymentState::Paid,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..payment_move
    });
    let current_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment.id)
        .ok_or("Payment disappeared during allocation unwind")?;
    ctx.db.account_payment().id().update(AccountPayment {
        reconciled_invoice_ids: vec![],
        reconciled_bill_ids: vec![],
        ..current_payment
    });
    write_audit_log_v2(
        ctx,
        payment.organization_id,
        AuditLogParams {
            company_id: Some(payment.company_id),
            table_name: "account_payment",
            record_id: payment.id,
            action: "UNREGISTER_FROM_INVOICES",
            old_values: Some(
                serde_json::json!({
                    "reconciled_invoice_ids": payment.reconciled_invoice_ids,
                    "reconciled_bill_ids": payment.reconciled_bill_ids,
                })
                .to_string(),
            ),
            new_values: Some(serde_json::json!({ "invoice_ids": invoice_ids }).to_string()),
            changed_fields: vec![
                "reconciled_invoice_ids".to_string(),
                "reconciled_bill_ids".to_string(),
            ],
            metadata: None,
        },
    );
    Ok(invoice_ids)
}

/// Release one selected invoice/bill allocation from a posted payment without
/// cancelling the receipt, altering cash, or disturbing other allocations (FIN-02).
#[derive(Clone, Debug)]
pub struct SelectiveReleaseAllocationParams {
    pub idempotency_key: String,
    pub payment_id: u64,
    pub invoice_id: u64,
    pub reason: String,
    pub approval: super::allocation_unwind::AllocationCorrectionApproval,
    pub correction_date: Timestamp,
}

/// Atomically release one selected allocation and reassign funds to another open
/// invoice/bill of the same partner, currency, and company (FIN-02).
#[derive(Clone, Debug)]
pub struct SelectiveReassignAllocationParams {
    pub idempotency_key: String,
    pub payment_id: u64,
    pub source_invoice_id: u64,
    pub target_invoice_id: u64,
    pub target_is_bill: bool,
    /// Optional partial reassignment amount in major units; defaults to full released share.
    pub reassigned_amount: Option<f64>,
    pub reason: String,
    pub approval: super::allocation_unwind::AllocationCorrectionApproval,
    pub correction_date: Timestamp,
}

/// Selectively release one reconciled invoice/bill from a posted payment while
/// leaving other allocations paid, the receipt intact, and cash unchanged.
/// Returns the exact released amount in currency minor units.
pub fn release_selected_payment_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SelectiveReleaseAllocationParams,
) -> Result<i64, String> {
    check_permission(ctx, organization_id, "payment", "reconcile")?;
    check_permission(ctx, organization_id, "account_move", "write")?;

    let reason = super::allocation_unwind::validate_correction_reason(&params.reason)?;
    super::allocation_unwind::validate_correction_approval(&params.approval)?;

    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&params.payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        params.payment_id,
    )?;
    if payment.state != PaymentState::Paid {
        return Err("Only posted payments can have allocations selectively released".to_string());
    }
    let fingerprint = format!(
        "release:{}:{}:{}:{}:{}",
        params.payment_id,
        params.invoice_id,
        reason,
        params.approval.approval_reference.trim(),
        params.correction_date.to_micros_since_unix_epoch()
    );
    if replayed_result(
        ctx,
        organization_id,
        payment.company_id,
        super::allocation_unwind::CORRECTION_RECEIPT_KIND,
        &params.idempotency_key,
        &fingerprint,
    )?
    .is_some()
    {
        return Ok(0);
    }

    let payment_move_id = payment
        .move_id
        .ok_or("Posted payment is missing linked journal move")?;
    let payment_move = ctx
        .db
        .account_move()
        .id()
        .find(&payment_move_id)
        .ok_or("Payment journal move not found")?;
    if payment_move.organization_id != payment.organization_id
        || payment_move.company_id != payment.company_id
        || payment_move.state != AccountMoveState::Posted
    {
        return Err("Payment journal move is not posted in payment scope".to_string());
    }

    let in_invoices = payment.reconciled_invoice_ids.contains(&params.invoice_id);
    let in_bills = payment.reconciled_bill_ids.contains(&params.invoice_id);
    if !in_invoices && !in_bills {
        return Err("Selected invoice/bill is not reconciled on this payment".to_string());
    }
    if in_invoices && in_bills {
        return Err("Payment allocation identity is duplicated".to_string());
    }

    // Require an open accounting period for the correction date before any write.
    ensure_accounting_period_open_for_date(ctx, payment.company_id, params.correction_date)?;

    let decimals = require_active_currency_id(ctx, payment.currency_id, "payment")?.decimal_places;
    let scale = 10_f64.powi(i32::from(decimals));
    let minor = |value: f64| pilot_money_minor_units(value.abs(), decimals);

    let invoice = ctx
        .db
        .account_move()
        .id()
        .find(&params.invoice_id)
        .ok_or_else(|| format!("Reconciled invoice/bill {} not found", params.invoice_id))?;
    if invoice.organization_id != payment.organization_id
        || invoice.company_id != payment.company_id
        || invoice.state != AccountMoveState::Posted
    {
        return Err("Selected invoice/bill is not posted in payment scope".to_string());
    }

    let invoice_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&params.invoice_id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .collect();
    if invoice_lines.is_empty() {
        return Err("Selected invoice/bill has no receivable/payable lines".to_string());
    }

    let mut clearing = super::payment_shares::Clearing::default();
    let plan = clearing
        .plan(ctx, &payment, &invoice, &invoice_lines, decimals)?
        .ok_or_else(|| {
            "Selective release requires tracked per-invoice allocation shares".to_string()
        })?;

    let payment_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .collect();
    if payment_lines.is_empty() {
        return Err("Payment has no clearing lines to restore".to_string());
    }
    let clearing_deltas = clearing.verify_selective(&payment_lines, decimals)?;
    let total_clearing_delta: i64 = clearing_deltas.values().copied().sum();
    if total_clearing_delta != plan.applied {
        return Err(
            "Payment clearing restoration does not match released invoice share".to_string(),
        );
    }

    let first_line_id = plan.lines.first().map(|l| l.id).unwrap_or(0);
    let linked_correction = super::allocation_unwind::LinkedAllocationCorrection {
        action: super::allocation_unwind::AllocationCorrectionAction::Release,
        payment_id: payment.id,
        released_allocation_id: first_line_id,
        released_invoice_id: invoice.id,
        released_move_line_id: first_line_id,
        released_minor: plan.applied,
        reassigned_invoice_id: None,
        reassigned_move_line_id: None,
        reassigned_minor: 0,
        reason: reason.clone(),
        approval_reference: params.approval.approval_reference.trim().to_string(),
        approved_by: params.approval.approved_by.trim().to_string(),
        period_open_verified: true,
    };

    // Append linked correction receipt on the invoice application stream (never mutate history).
    super::payment_shares::record_with_correction(
        ctx,
        &invoice,
        &payment,
        decimals,
        None,
        Some(linked_correction.clone()),
    )?;

    // Restore ONLY the selected invoice's move lines & header (other invoices stay untouched!).
    for line in plan.lines {
        ctx.db.account_move_line().id().update(AccountMoveLine {
            matching_label: if line.matching_number.is_some() {
                line.matching_label
            } else {
                None
            },
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }
    let restored_minor = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice.id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .try_fold(0_i64, |total, line| {
            total
                .checked_add(minor(line.amount_residual)?)
                .ok_or_else(|| "Allocation amount overflow".to_string())
        })?;
    let restored_residual = restored_minor as f64 / scale;
    let restored_state = if restored_minor == minor(invoice.amount_total)? {
        PaymentState::NotPaid
    } else {
        PaymentState::Partial
    };
    if let Some(sale_order_id) = invoice
        .sale_order_id
        .filter(|_| invoice.move_type == MoveType::OutInvoice)
    {
        if let Some(order) = ctx.db.sale_order().id().find(&sale_order_id) {
            if order.organization_id != payment.organization_id
                || order.company_id != payment.company_id
            {
                return Err("Invoice sale order does not match payment scope".to_string());
            }
            ctx.db.sale_order().id().update(SaleOrder {
                amount_paid: (minor(order.amount_paid)? - plan.applied).max(0) as f64 / scale,
                amount_residual: (minor(order.amount_residual)? + plan.applied)
                    .min(minor(order.amount_total)?) as f64
                    / scale,
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..order
            });
        }
    }
    ctx.db.account_move().id().update(AccountMove {
        amount_residual: restored_residual,
        amount_residual_signed: restored_residual,
        payment_state: restored_state,
        invoice_has_outstanding: restored_minor > 0,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..invoice
    });

    // Restore ONLY the released clearing share on the payment (cash/liquidity line UNTOUCHED!).
    let remaining_invoices: Vec<u64> = payment
        .reconciled_invoice_ids
        .iter()
        .copied()
        .filter(|id| *id != params.invoice_id)
        .collect();
    let remaining_bills: Vec<u64> = payment
        .reconciled_bill_ids
        .iter()
        .copied()
        .filter(|id| *id != params.invoice_id)
        .collect();
    let surviving_matching = remaining_invoices
        .last()
        .or_else(|| remaining_bills.last())
        .map(|id| format!("MATCH-{payment_move_id}-{id}"));

    for line in payment_lines {
        let Some(&delta) = clearing_deltas.get(&line.id) else {
            continue;
        };
        let current_minor = minor(line.amount_residual)?;
        let next_minor = current_minor
            .checked_add(delta)
            .ok_or("Payment clearing residual overflow")?;
        let next_abs = next_minor as f64 / scale;
        let signed = if line.balance < 0.0 && line.amount_residual < 0.0 {
            -next_abs
        } else {
            next_abs
        };
        ctx.db.account_move_line().id().update(AccountMoveLine {
            amount_residual: signed,
            amount_residual_currency: signed,
            matching_number: surviving_matching.clone(),
            is_matching: next_minor == 0,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }
    let available_payment_minor = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .try_fold(0_i64, |total, line| {
            total
                .checked_add(minor(line.amount_residual)?)
                .ok_or_else(|| "Payment clearing residual overflow".to_string())
        })?;
    let available_payment_major = available_payment_minor as f64 / scale;
    ctx.db.account_move().id().update(AccountMove {
        amount_residual: available_payment_major,
        amount_residual_signed: available_payment_major,
        payment_state: PaymentState::Paid,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..payment_move
    });

    let current_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment.id)
        .ok_or("Payment disappeared during selective allocation release")?;
    ctx.db.account_payment().id().update(AccountPayment {
        reconciled_invoice_ids: remaining_invoices.clone(),
        reconciled_bill_ids: remaining_bills.clone(),
        ..current_payment
    });

    record_result(
        ctx,
        organization_id,
        payment.company_id,
        super::allocation_unwind::CORRECTION_RECEIPT_KIND,
        params.idempotency_key,
        fingerprint,
        "account_payment",
        payment.id,
    );

    // Selective release is an internal allocation unwind. Keep the specific
    // action and invoice details under the registered operation identity.
    write_business_audit(
        ctx,
        organization_id,
        "unregister_payment_allocations",
        AuditLogParams {
            company_id: Some(payment.company_id),
            table_name: "account_payment",
            record_id: payment.id,
            action: "SELECTIVE_RELEASE_ALLOCATION",
            old_values: Some(
                serde_json::json!({
                    "reconciled_invoice_ids": payment.reconciled_invoice_ids,
                    "reconciled_bill_ids": payment.reconciled_bill_ids,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "released_invoice_id": params.invoice_id,
                    "released_minor": plan.applied,
                    "available_minor": available_payment_minor,
                    "reconciled_invoice_ids": remaining_invoices,
                    "reconciled_bill_ids": remaining_bills,
                    "linked_correction": linked_correction,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "reconciled_invoice_ids".to_string(),
                "reconciled_bill_ids".to_string(),
            ],
            metadata: Some(
                serde_json::json!({
                    "reason": reason,
                    "approval_reference": params.approval.approval_reference,
                })
                .to_string(),
            ),
        },
    )?;

    Ok(plan.applied)
}

/// Atomically release one selected invoice/bill allocation and reassign funds
/// to another open invoice/bill without cancelling the receipt or changing cash.
pub fn reassign_selected_payment_allocation(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SelectiveReassignAllocationParams,
) -> Result<i64, String> {
    if params.source_invoice_id == params.target_invoice_id {
        return Err(
            "Reassignment target invoice must differ from the released invoice".to_string(),
        );
    }
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&params.payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    let decimals = require_active_currency_id(ctx, payment.currency_id, "payment")?.decimal_places;
    let released_minor = release_selected_payment_allocation(
        ctx,
        organization_id,
        SelectiveReleaseAllocationParams {
            idempotency_key: format!("{}:release", params.idempotency_key),
            payment_id: params.payment_id,
            invoice_id: params.source_invoice_id,
            reason: params.reason.clone(),
            approval: params.approval.clone(),
            correction_date: params.correction_date,
        },
    )?;
    if released_minor == 0 {
        return Ok(0);
    }
    let reassign_minor = match params.reassigned_amount {
        Some(major) => {
            let value = pilot_money_minor_units(major, decimals)?;
            if value <= 0 || value > released_minor {
                return Err(
                    "Reassigned amount must be positive and within the released balance"
                        .to_string(),
                );
            }
            value
        }
        None => released_minor,
    };
    register_payment_on_invoice_impl(
        ctx,
        organization_id,
        params.payment_id,
        vec![params.target_invoice_id],
        params.target_is_bill,
        true,
        Some(vec![reassign_minor]),
    )?;
    Ok(reassign_minor)
}

/// Explicitly unwind every invoice/bill allocation owned by a posted payment.
/// Restore only this payment's recorded shares. Reject the entire reversal if
/// an invoice line has changed outside the recorded allocations.
#[reducer]
pub fn unregister_payment_allocations(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "reconcile")?;
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        payment_id,
    )?;
    unwind_payment_allocations(ctx, &payment)?;
    Ok(())
}

/// Cancel a payment. Posted payments receive one exact, posted reversing move.
#[reducer]
pub fn cancel_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "cancel")?;
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        payment_id,
    )?;
    if payment.state == PaymentState::Reversed || payment.reversal_move_id.is_some() {
        return Err("Payment is already cancelled".to_string());
    }
    if !payment.reconciled_invoice_ids.is_empty() || !payment.reconciled_bill_ids.is_empty() {
        unwind_payment_allocations(ctx, &payment)?;
    }
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment disappeared after allocation unwind")?;
    let reversal_move_id = match payment.move_id {
        Some(move_id) if payment.state == PaymentState::Paid => {
            Some(reverse_posted_payment_move(ctx, &payment, move_id)?)
        }
        Some(_) => return Err("Only posted payment moves can be reversed".to_string()),
        None => None,
    };
    let old_state = format!("{:?}", payment.state);
    ctx.db.account_payment().id().update(AccountPayment {
        state: PaymentState::Reversed,
        reversal_move_id,
        ..payment
    });
    write_business_audit(
        ctx,
        organization_id,
        "cancel_payment",
        AuditLogParams {
            company_id: Some(payment.company_id),
            table_name: "account_payment",
            record_id: payment_id,
            action: "CANCEL",
            old_values: Some(serde_json::json!({ "state": old_state }).to_string()),
            new_values: Some(
                serde_json::json!({
                    "state": "Reversed",
                    "reversal_move_id": reversal_move_id,
                    "reverses_move_id": payment.move_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Reconcile a payment with one or more invoices.
/// Appends invoice IDs to reconciled_invoice_ids or reconciled_bill_ids.
#[reducer]
pub fn register_payment_on_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
    invoice_ids: Vec<u64>,
    is_bill: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "reconcile")?;
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        payment_id,
    )?;
    register_payment_on_invoice_impl(
        ctx,
        organization_id,
        payment_id,
        invoice_ids,
        is_bill,
        true,
        None,
    )
}

/// Only the bank workflow can allocate its posted payment, after rechecking the
/// immutable receipt and the entire original statement selection.
pub(super) fn register_bank_settlement_on_invoices(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
    invoice_ids: Vec<u64>,
    is_bill: bool,
) -> Result<(), String> {
    let explicit_amounts =
        crate::accounting::bank_reconciliation::validate_bank_settlement_registration(
            ctx,
            organization_id,
            payment_id,
            &invoice_ids,
            is_bill,
        )?;
    register_payment_on_invoice_impl(
        ctx,
        organization_id,
        payment_id,
        invoice_ids,
        is_bill,
        false,
        explicit_amounts,
    )
}

fn register_payment_on_invoice_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_id: u64,
    invoice_ids: Vec<u64>,
    is_bill: bool,
    ordinary_payment: bool,
    explicit_amounts: Option<Vec<i64>>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment", "reconcile")?;
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&payment_id)
        .ok_or("Payment not found")?;
    if payment.organization_id != organization_id {
        return Err("Payment belongs to a different organization".to_string());
    }
    if payment.state != PaymentState::Paid {
        return Err("Only posted payments can be reconciled".to_string());
    }

    let sales_plan =
        super::sales_receipts::check_payment_target(ctx, &payment, Some((&invoice_ids, is_bill)))?;
    let plan = match (explicit_amounts, sales_plan) {
        (Some(_), Some(_)) => {
            return Err("Conflicting explicit and sales receipt allocation plans".to_string());
        }
        (Some(amounts), None) => Some(amounts),
        (None, sales) => sales,
    };
    let payment_move_id = payment
        .move_id
        .ok_or("Posted payment is missing linked journal move")?;

    // Company/org/partner/currency guard before mutating residuals or reconciled_* lists.
    for inv_id in &invoice_ids {
        require_invoice_not_bank_payment(ctx, organization_id, *inv_id)?;
        let invoice = ctx
            .db
            .account_move()
            .id()
            .find(inv_id)
            .ok_or_else(|| format!("Invoice/bill move {inv_id} not found"))?;
        if invoice.organization_id != organization_id {
            return Err(format!(
                "Invoice/bill {inv_id} belongs to a different organization"
            ));
        }
        if invoice.company_id != payment.company_id {
            return Err(format!(
                "Invoice/bill {inv_id} belongs to a different company than the payment"
            ));
        }
        match invoice.commercial_partner_id.or(invoice.partner_id) {
            Some(inv_partner_id) if inv_partner_id == payment.partner_id => {}
            Some(_) => {
                return Err(format!(
                    "Invoice/bill {inv_id} belongs to a different partner than the payment"
                ));
            }
            None => {
                return Err(format!(
                    "Invoice/bill {inv_id} has no partner and cannot be reconciled with this payment"
                ));
            }
        }
        if invoice.currency_id != payment.currency_id {
            return Err(format!(
                "Invoice/bill {inv_id} currency does not match the payment currency"
            ));
        }
    }

    let mut reconciled_invoice_ids = payment.reconciled_invoice_ids.clone();
    let mut reconciled_bill_ids = payment.reconciled_bill_ids.clone();

    for inv_id in &invoice_ids {
        if is_bill {
            if !reconciled_bill_ids.contains(inv_id) {
                reconciled_bill_ids.push(*inv_id);
            }
        } else if !reconciled_invoice_ids.contains(inv_id) {
            reconciled_invoice_ids.push(*inv_id);
        }
    }

    let company_id = payment.company_id;
    let old_invoice_ids = payment.reconciled_invoice_ids.clone();
    let old_bill_ids = payment.reconciled_bill_ids.clone();

    ctx.db.account_payment().id().update(AccountPayment {
        reconciled_invoice_ids: reconciled_invoice_ids.clone(),
        reconciled_bill_ids: reconciled_bill_ids.clone(),
        ..payment.clone()
    });

    // Settle residual in the same txn — register without reconcile left AR open.
    for (index, inv_id) in invoice_ids.iter().enumerate() {
        reconcile_payment_with_invoice_impl(
            ctx,
            organization_id,
            payment_move_id,
            *inv_id,
            plan.as_ref().map(|amounts| amounts[index]),
            ordinary_payment.then_some(&payment),
        )?;
    }

    write_business_audit(
        ctx,
        organization_id,
        "register_payment_on_invoice",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_payment",
            record_id: payment_id,
            action: "REGISTER_ON_INVOICE",
            old_values: Some(
                serde_json::json!({
                    "reconciled_invoice_ids": old_invoice_ids,
                    "reconciled_bill_ids": old_bill_ids,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "reconciled_invoice_ids": reconciled_invoice_ids,
                    "reconciled_bill_ids": reconciled_bill_ids,
                    "invoice_ids": invoice_ids,
                    "is_bill": is_bill,
                    "settled": true,
                })
                .to_string(),
            ),
            changed_fields: if is_bill {
                vec!["reconciled_bill_ids".to_string()]
            } else {
                vec!["reconciled_invoice_ids".to_string()]
            },
            metadata: None,
        },
    )?;
    Ok(())
}
