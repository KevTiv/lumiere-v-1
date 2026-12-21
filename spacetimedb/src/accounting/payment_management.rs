/// Operational payment management — mobile money, bank, and cash accounts.
///
/// This module adds provider-aware payment accounts and operational transactions.
/// It extends but does not replace `accounting::payments::AccountPayment`, which
/// remains the ledger authority. A posted `PaymentTransaction` links to one
/// `AccountPayment` and its `AccountMove`.
use crate::core::business_changes::write_business_audit;

use spacetimedb::{reducer, Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::chart_of_accounts::account_account;
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::accounting::idempotency::{record_result, replayed_result};
use crate::accounting::journal_entries::{
    account_move, account_move_line, insert_draft_account_move_line,
    is_receivable_or_payable_line_type, AccountMove, AccountMoveLine,
};
use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};
use crate::accounting::payment_dedup::{
    canonical_provider_reference, ensure_no_cross_channel_duplicate,
    extract_metadata_provider_references, DuplicateCandidate, PaymentIntakeChannel,
};
use crate::accounting::payment_fees::{
    evaluate_payment_fee_plan, merge_json_metadata, minor_to_major,
    parse_fee_settlement_account_id, parse_posting_link_from_metadata, resolve_fee_bearer_policy,
    validate_fee_account_group, FeeBearerPolicy, LedgerLineRole, PaymentFeeInput,
    PaymentFeePostingLink, PaymentSettlementInput, FEE_REVERSAL_RECEIPT_KIND,
    PAYMENT_FEE_POSTING_META_KEY, SEPARATE_FEE_LINK_META_KEY,
};
use crate::accounting::payments::{
    account_payment, payment_line_params, preferred_clearing_account_for_partner,
    resolve_payment_clearing_account, resolve_payment_liquidity_account, AccountPayment,
};
use crate::accounting::relations::{
    require_active_account, require_active_currency_id, require_active_journal,
};
use crate::core::organization::require_company_in_organization;
use crate::core::reference::require_currency_by_id;
use crate::crm::contacts::contact;
use crate::documents::payment_evidence;
use crate::helpers::{check_permission, next_doc_number, write_audit_log_v2, AuditLogParams};
use crate::types::{
    AccountInternalGroup, AccountMoveState, AccountTypeInternal, MoveType, PartnerType,
    PaymentDirection, PaymentFeeBearer, PaymentProviderCode, PaymentState,
    PaymentTransactionStatus, PaymentType,
};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::{
    request_guarded_action, GuardedActionGateOutcome, RequestGuardedActionParams,
};
use crate::workflow::approvals::workflow_human_task;

// ── Tables ────────────────────────────────────────────────────────────────────

/// Payment account — a company-owned cash drawer, bank account, or mobile wallet.
/// Maps to an existing `AccountJournal` so balances follow the ledger.
#[spacetimedb::table(
    accessor = payment_account,
    public,
    index(accessor = payment_account_by_org, btree(columns = [organization_id])),
    index(accessor = payment_account_by_company, btree(columns = [company_id])),
    index(accessor = payment_account_by_provider, btree(columns = [company_id, provider_code])),
    index(accessor = payment_account_by_journal, btree(columns = [account_journal_id]))
)]
pub struct PaymentAccount {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub provider_code: PaymentProviderCode,
    /// Human-readable name (e.g. "MTN Main Wallet").
    pub name: String,
    /// Optional provider-specific label when `provider_code` is `Other`.
    pub provider_label: Option<String>,
    /// Normalized account / phone reference used for matching.
    pub reference_normalized: Option<String>,
    /// Masked reference safe for display and masked outputs.
    pub reference_masked: Option<String>,
    pub currency_id: u64,
    /// Linked accounting journal; every balance change is ledger-backed.
    pub account_journal_id: u64,
    /// Optional dedicated fee expense account.
    pub fee_account_id: Option<u64>,
    /// Optional clearing/suspense account for unsettled funds.
    pub clearing_account_id: Option<u64>,
    pub active: bool,
    pub is_primary: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub created_by: Identity,
    pub updated_by: Identity,
    pub archived_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

/// Operational payment transaction — a provider event that settles against
/// invoices/bills via `PaymentReconciliation`. Links to `AccountPayment` on post.
#[spacetimedb::table(
    accessor = payment_transaction,
    public,
    index(accessor = payment_transaction_by_org, btree(columns = [organization_id])),
    index(accessor = payment_transaction_by_company, btree(columns = [company_id])),
    index(accessor = payment_transaction_by_account, btree(columns = [payment_account_id])),
    index(accessor = payment_transaction_by_status, btree(columns = [status]))
)]
pub struct PaymentTransaction {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub payment_account_id: u64,
    pub direction: PaymentDirection,
    pub partner_type: PartnerType,
    pub partner_id: u64,
    /// External provider reference (e.g. transaction ID).
    pub external_reference: Option<String>,
    /// Normalized fingerprint for duplicate detection (empty when absent).
    pub reference_fingerprint: String,
    pub gross_external_amount: f64,
    pub settlement_amount: f64,
    pub net_account_amount: f64,
    pub currency_id: u64,
    pub occurred_at: Timestamp,
    pub status: PaymentTransactionStatus,
    /// Linked ledger payment after posting.
    pub account_payment_id: Option<u64>,
    /// Source entity that spawned this transaction (invoice, bill, statement line, import).
    pub source_entity: Option<String>,
    pub source_entity_id: Option<u64>,
    pub evidence_document_ids: Vec<u64>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub created_by: Identity,
    pub updated_by: Identity,
    pub voided_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

/// Fee component attached to a payment transaction.
#[spacetimedb::table(
    accessor = payment_fee,
    public,
    index(accessor = payment_fee_by_transaction, btree(columns = [payment_transaction_id])),
    index(accessor = payment_fee_by_org, btree(columns = [organization_id]))
)]
pub struct PaymentFee {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub payment_transaction_id: u64,
    pub bearer: PaymentFeeBearer,
    pub amount: f64,
    pub currency_id: u64,
    pub fee_account_id: Option<u64>,
    pub tax_account_id: Option<u64>,
    pub tax_amount: f64,
    pub provider_reference: Option<String>,
    pub created_at: Timestamp,
    pub created_by: Identity,
    pub metadata: Option<String>,
}

/// Allocation from a posted payment transaction to a receivable/payable move line.
#[spacetimedb::table(
    accessor = payment_reconciliation,
    public,
    index(accessor = reconciliation_by_transaction, btree(columns = [payment_transaction_id])),
    index(accessor = reconciliation_by_move_line, btree(columns = [allocated_move_line_id])),
    index(accessor = reconciliation_by_org, btree(columns = [organization_id]))
)]
#[derive(Clone)]
pub struct PaymentReconciliation {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub payment_transaction_id: u64,
    pub account_payment_id: u64,
    pub allocated_move_line_id: u64,
    pub allocated_amount: f64,
    pub currency_id: u64,
    pub residual_before: f64,
    pub residual_after: f64,
    pub write_off_amount: f64,
    pub write_off_account_id: Option<u64>,
    pub write_off_move_id: Option<u64>,
    pub is_reversal: bool,
    pub reversed_reconciliation_id: Option<u64>,
    pub created_at: Timestamp,
    pub created_by: Identity,
    pub metadata: Option<String>,
}

/// Correction relationship for a posted payment transaction.
#[spacetimedb::table(
    accessor = payment_reversal,
    public,
    index(accessor = reversal_by_original, btree(columns = [original_transaction_id])),
    index(accessor = reversal_by_org, btree(columns = [organization_id]))
)]
pub struct PaymentReversal {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub original_transaction_id: u64,
    pub original_account_payment_id: u64,
    pub correcting_transaction_id: u64,
    pub correcting_account_payment_id: u64,
    pub reason: Option<String>,
    pub created_at: Timestamp,
    pub created_by: Identity,
    pub metadata: Option<String>,
}

// ── Params ────────────────────────────────────────────────────────────────────

#[derive(SpacetimeType)]
pub struct CreatePaymentAccountParams {
    pub company_id: u64,
    pub provider_code: PaymentProviderCode,
    pub name: String,
    pub provider_label: Option<String>,
    pub reference_raw: Option<String>,
    pub currency_id: u64,
    pub account_journal_id: u64,
    pub fee_account_id: Option<u64>,
    pub clearing_account_id: Option<u64>,
    pub is_primary: bool,
    pub metadata: Option<String>,
}

/// `None` outer = no change; `Some(None)` clears a nullable field.
#[derive(SpacetimeType)]
pub struct UpdatePaymentAccountParams {
    pub name: Option<String>,
    pub provider_label: Option<Option<String>>,
    pub reference_raw: Option<Option<String>>,
    pub fee_account_id: Option<Option<u64>>,
    pub clearing_account_id: Option<Option<u64>>,
    pub active: Option<bool>,
    pub is_primary: Option<bool>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType, Clone)]
pub struct CreatePaymentTransactionParams {
    pub company_id: u64,
    pub payment_account_id: u64,
    pub direction: PaymentDirection,
    pub partner_type: PartnerType,
    pub partner_id: u64,
    pub external_reference: Option<String>,
    pub gross_external_amount: f64,
    pub settlement_amount: f64,
    pub net_account_amount: f64,
    pub currency_id: u64,
    pub occurred_at: Option<Timestamp>,
    pub source_entity: Option<String>,
    pub source_entity_id: Option<u64>,
    pub evidence_document_ids: Vec<u64>,
    pub metadata: Option<String>,
}

/// `None` outer = no change; `Some(None)` clears nullable fields.
#[derive(SpacetimeType)]
pub struct UpdatePaymentTransactionParams {
    pub external_reference: Option<Option<String>>,
    pub gross_external_amount: Option<f64>,
    pub settlement_amount: Option<f64>,
    pub net_account_amount: Option<f64>,
    pub occurred_at: Option<Timestamp>,
    pub evidence_document_ids: Option<Vec<u64>>,
    pub metadata: Option<Option<String>>,
}

#[derive(SpacetimeType)]
pub struct CreatePaymentFeeParams {
    pub company_id: u64,
    pub payment_transaction_id: u64,
    pub bearer: PaymentFeeBearer,
    pub amount: f64,
    pub fee_account_id: Option<u64>,
    pub tax_account_id: Option<u64>,
    pub tax_amount: f64,
    pub provider_reference: Option<String>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AllocatePaymentParams {
    pub idempotency_key: String,
    pub company_id: u64,
    pub payment_transaction_id: u64,
    pub allocated_move_line_id: u64,
    pub allocated_amount: f64,
    pub currency_id: u64,
    pub write_off_amount: f64,
    pub write_off_account_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ReversePaymentTransactionParams {
    pub company_id: u64,
    pub reason: Option<String>,
    pub metadata: Option<String>,
}

// ── Helpers ───────────────────────────────────────────────────────────────────

fn normalize_reference(raw: &Option<String>) -> (Option<String>, Option<String>) {
    match raw {
        Some(r) => {
            let normalized = r.trim().to_lowercase().replace([' ', '-', '_'], "");
            let masked = if normalized.len() > 4 {
                format!(
                    "{}****{}",
                    &normalized[..2],
                    &normalized[normalized.len() - 2..]
                )
            } else {
                "****".to_string()
            };
            (Some(normalized), Some(masked))
        }
        None => (None, None),
    }
}

fn fingerprint_reference(raw: &Option<String>) -> String {
    raw.as_ref()
        .map(|r| canonical_provider_reference(r))
        .unwrap_or_default()
}

fn validate_payment_evidence_documents(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    document_ids: &[u64],
) -> Result<(), String> {
    payment_evidence::pins(ctx, organization_id, company_id, ctx.sender(), document_ids)?;
    Ok(())
}

fn build_fee_inputs_and_validate_accounts(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    account: &PaymentAccount,
    fees: &[PaymentFee],
) -> Result<Vec<PaymentFeeInput>, String> {
    let mut inputs = Vec::with_capacity(fees.len());
    for fee in fees {
        validate_pilot_money_amount("payment fee amount", fee.amount)?;
        validate_pilot_money_amount("payment fee tax amount", fee.tax_amount)?;
        if fee.amount < 0.0 {
            return Err("payment fee amount cannot be negative".to_string());
        }
        if fee.tax_amount < 0.0 {
            return Err("payment fee tax amount cannot be negative".to_string());
        }
        let policy = resolve_fee_bearer_policy(&fee.bearer, fee.metadata.as_deref())?;
        let fee_account_id = match policy {
            FeeBearerPolicy::CustomerBorne => fee
                .fee_account_id
                .or(account.clearing_account_id)
                .or(account.fee_account_id),
            FeeBearerPolicy::MerchantBorne | FeeBearerPolicy::SeparatelyCharged => {
                fee.fee_account_id.or(account.fee_account_id)
            }
        };
        if fee.amount > 0.0 {
            let acct_id = fee_account_id.ok_or_else(|| {
                format!(
                    "fee account is required for nonzero {} fee",
                    policy.as_str()
                )
            })?;
            let acct =
                require_active_account(ctx, organization_id, company_id, acct_id, "payment fee")?;
            validate_fee_account_group(policy, acct.internal_group.as_ref())?;
        }
        if fee.tax_amount > 0.0 {
            let tax_acct_id = fee.tax_account_id.ok_or_else(|| {
                "tax_account_id is required when fee tax amount is nonzero".to_string()
            })?;
            require_active_account(
                ctx,
                organization_id,
                company_id,
                tax_acct_id,
                "payment fee tax",
            )?;
        }
        let settlement_offset_account_id =
            parse_fee_settlement_account_id(fee.metadata.as_deref())?;
        if let Some(offset_id) = settlement_offset_account_id {
            require_active_account(
                ctx,
                organization_id,
                company_id,
                offset_id,
                "separate payment fee settlement",
            )?;
        }
        inputs.push(PaymentFeeInput {
            fee_id: fee.id,
            policy,
            amount: fee.amount,
            tax_amount: fee.tax_amount,
            fee_account_id,
            tax_account_id: fee.tax_account_id,
            settlement_offset_account_id,
            provider_reference: fee.provider_reference.clone(),
        });
    }
    Ok(inputs)
}

fn evaluate_transaction_fee_plan_in_db(
    ctx: &ReducerContext,
    organization_id: u64,
    account: &PaymentAccount,
    transaction: &PaymentTransaction,
    fees: &[PaymentFee],
) -> Result<
    (
        crate::accounting::payment_fees::EvaluatedPaymentFeePlan,
        &'static str,
    ),
    String,
> {
    let currency = require_currency_by_id(ctx, transaction.currency_id)?;
    let payment_type = match transaction.direction {
        PaymentDirection::Inbound => PaymentType::InBound,
        PaymentDirection::Outbound => PaymentType::OutBound,
    };
    let probe_payment = AccountPayment {
        id: 0,
        organization_id,
        company_id: transaction.company_id,
        name: None,
        move_id: None,
        reversal_move_id: None,
        payment_type: payment_type.clone(),
        partner_type: transaction.partner_type.clone(),
        partner_id: transaction.partner_id,
        amount: transaction.settlement_amount,
        currency_id: transaction.currency_id,
        date: transaction.occurred_at,
        journal_id: account.account_journal_id,
        ref_: transaction.external_reference.clone(),
        memo: transaction.external_reference.clone(),
        reconciled_invoice_ids: vec![],
        reconciled_bill_ids: vec![],
        state: PaymentState::NotPaid,
        created_at: ctx.timestamp,
        create_uid: ctx.sender(),
    };
    let liquidity_account_id = resolve_payment_liquidity_account(ctx, &probe_payment)?;
    let preferred_clearing = preferred_clearing_account_for_partner(
        ctx,
        organization_id,
        transaction.company_id,
        transaction.partner_id,
        &payment_type,
    );
    let (clearing_account_id, clearing_label) = resolve_payment_clearing_account(
        ctx,
        organization_id,
        transaction.company_id,
        payment_type,
        preferred_clearing,
    )?;
    let fee_inputs = build_fee_inputs_and_validate_accounts(
        ctx,
        organization_id,
        transaction.company_id,
        account,
        fees,
    )?;
    let plan = evaluate_payment_fee_plan(&PaymentSettlementInput {
        direction: transaction.direction.clone(),
        gross_external_amount: transaction.gross_external_amount,
        settlement_amount: transaction.settlement_amount,
        net_account_amount: transaction.net_account_amount,
        liquidity_account_id: Some(liquidity_account_id),
        receivable_or_payable_account_id: Some(clearing_account_id),
        default_fee_clearing_account_id: account.clearing_account_id,
        decimals: currency.decimal_places,
        fees: fee_inputs,
    })?;
    Ok((plan, clearing_label))
}

fn validate_committed_payment_ledger_effect(
    ctx: &ReducerContext,
    transaction: &PaymentTransaction,
) -> Result<(), String> {
    let account_payment_id = transaction
        .account_payment_id
        .ok_or("payment transaction has no linked ledger payment")?;
    let payment = ctx
        .db
        .account_payment()
        .id()
        .find(&account_payment_id)
        .ok_or("payment transaction ledger payment is missing")?;
    let move_id = payment
        .move_id
        .ok_or("payment transaction ledger payment has no move")?;
    let move_record = ctx
        .db
        .account_move()
        .id()
        .find(&move_id)
        .ok_or("payment transaction ledger move is missing")?;
    let expected_payment_type = match transaction.direction {
        PaymentDirection::Inbound => PaymentType::InBound,
        PaymentDirection::Outbound => PaymentType::OutBound,
    };

    if payment.organization_id != transaction.organization_id
        || payment.company_id != transaction.company_id
        || payment.partner_id != transaction.partner_id
        || payment.partner_type != transaction.partner_type
        || payment.payment_type != expected_payment_type
        || payment.currency_id != transaction.currency_id
        || (payment.amount - transaction.settlement_amount).abs() > RECONCILIATION_EPSILON
        || payment.state != PaymentState::Paid
        || move_record.organization_id != transaction.organization_id
        || move_record.company_id != transaction.company_id
        || move_record.state != AccountMoveState::Posted
    {
        return Err("payment transaction ledger effect is inconsistent".to_string());
    }

    Ok(())
}

/// Build and insert the ledger `AccountPayment`, balanced collection `AccountMove`
/// (with merchant-borne / customer-borne fee lines), and any explicitly linked
/// separate fee settlement `AccountMove` (`SeparatelyCharged`).
fn post_ledger_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    account: &PaymentAccount,
    transaction: &PaymentTransaction,
    fees: &[PaymentFee],
) -> Result<(u64, PaymentFeePostingLink), String> {
    let (plan, clearing_label) =
        evaluate_transaction_fee_plan_in_db(ctx, organization_id, account, transaction, fees)?;
    let payment_type = match transaction.direction {
        PaymentDirection::Inbound => PaymentType::InBound,
        PaymentDirection::Outbound => PaymentType::OutBound,
    };

    let payment = ctx.db.account_payment().insert(AccountPayment {
        id: 0,
        organization_id,
        company_id,
        name: None,
        move_id: None,
        reversal_move_id: None,
        payment_type,
        partner_type: transaction.partner_type.clone(),
        partner_id: transaction.partner_id,
        amount: transaction.settlement_amount,
        currency_id: transaction.currency_id,
        date: transaction.occurred_at,
        journal_id: account.account_journal_id,
        ref_: transaction.external_reference.clone(),
        memo: transaction.external_reference.clone(),
        reconciled_invoice_ids: vec![],
        reconciled_bill_ids: vec![],
        state: PaymentState::NotPaid,
        created_at: ctx.timestamp,
        create_uid: ctx.sender(),
    });

    let name = next_doc_number(ctx, organization_id, "PAY");
    let collection_total = minor_to_major(plan.collection_total_minor, plan.decimals);

    // Draft first — never flip Posted with empty lines.
    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: name.clone(),
        ref_: transaction.external_reference.clone(),
        move_type: MoveType::Entry,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: transaction.occurred_at,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some(format!("payment-transaction:{}", transaction.id)),
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: transaction.external_reference.clone(),
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(transaction.partner_id),
        commercial_partner_id: Some(transaction.partner_id),
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_user_id: None,
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: account.account_journal_id,
        currency_id: transaction.currency_id,
        company_currency_id: transaction.currency_id,
        amount_untaxed: collection_total,
        amount_tax: 0.0,
        amount_total: collection_total,
        amount_residual: 0.0,
        amount_untaxed_signed: collection_total,
        amount_tax_signed: 0.0,
        amount_total_signed: collection_total,
        amount_total_in_currency_signed: collection_total,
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
        metadata: None,
    });

    for (idx, planned) in plan.collection_lines.iter().enumerate() {
        let debit = minor_to_major(planned.debit_minor, plan.decimals);
        let credit = minor_to_major(planned.credit_minor, plan.decimals);
        let inserted = insert_draft_account_move_line(
            ctx,
            &move_record,
            payment_line_params(
                planned.account_id,
                planned.label.clone(),
                debit,
                credit,
                (idx + 1) as u32,
                transaction.partner_id,
                payment.id,
            ),
        )?;
        if planned.role == LedgerLineRole::ReceivablePayableClearing {
            ctx.db.account_move_line().id().update(AccountMoveLine {
                account_internal_type: Some(clearing_label.to_string()),
                amount_residual: transaction.settlement_amount,
                amount_residual_currency: transaction.settlement_amount,
                parent_state: AccountMoveState::Posted,
                ..inserted
            });
        } else {
            ctx.db.account_move_line().id().update(AccountMoveLine {
                parent_state: AccountMoveState::Posted,
                ..inserted
            });
        }
    }

    // Post explicitly linked separate fee settlement move when `SeparatelyCharged` fees exist.
    let mut separate_fee_move_ids = Vec::new();
    if let Some(ref sep) = plan.separate_fee_entry {
        let fee_move_name = next_doc_number(ctx, organization_id, "PAYFEE");
        let sep_total = minor_to_major(sep.total_minor, plan.decimals);
        let sep_meta = serde_json::json!({
            SEPARATE_FEE_LINK_META_KEY: {
                "parentPaymentTransactionId": transaction.id,
                "parentAccountPaymentId": payment.id,
                "parentCollectionMoveId": move_record.id,
                "feeBearerPolicy": "separately_charged",
                "feeIds": sep.fee_ids,
                "feeTotalMinor": sep.total_minor,
                "decimalPlaces": plan.decimals,
            }
        })
        .to_string();
        let fee_move = ctx.db.account_move().insert(AccountMove {
            id: 0,
            name: fee_move_name,
            ref_: Some(format!(
                "Separate payment fee for transaction {}",
                transaction.id
            )),
            state: AccountMoveState::Draft,
            invoice_origin: Some(format!(
                "payment-transaction:{}:separate-fee",
                transaction.id
            )),
            amount_untaxed: sep_total,
            amount_tax: 0.0,
            amount_total: sep_total,
            amount_residual: 0.0,
            amount_untaxed_signed: sep_total,
            amount_tax_signed: 0.0,
            amount_total_signed: sep_total,
            amount_total_in_currency_signed: sep_total,
            amount_residual_signed: 0.0,
            posted_before: false,
            metadata: Some(sep_meta),
            ..move_record.clone()
        });
        for (idx, planned) in sep.lines.iter().enumerate() {
            let debit = minor_to_major(planned.debit_minor, plan.decimals);
            let credit = minor_to_major(planned.credit_minor, plan.decimals);
            let inserted = insert_draft_account_move_line(
                ctx,
                &fee_move,
                payment_line_params(
                    planned.account_id,
                    planned.label.clone(),
                    debit,
                    credit,
                    (idx + 1) as u32,
                    transaction.partner_id,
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
        let fee_move_id = fee_move.id;
        ctx.db.account_move().id().update(AccountMove {
            state: AccountMoveState::Posted,
            posted_before: true,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..fee_move
        });
        separate_fee_move_ids.push(fee_move_id);
    }

    let posting_link = PaymentFeePostingLink {
        gross_minor: plan.gross_minor,
        settlement_minor: plan.settlement_minor,
        net_minor: plan.net_minor,
        merchant_fee_minor: plan.merchant_fee_minor,
        customer_fee_minor: plan.customer_fee_minor,
        separate_fee_minor: plan.separate_fee_minor,
        decimal_places: plan.decimals,
        collection_move_id: move_record.id,
        separate_fee_move_ids: separate_fee_move_ids.clone(),
        reversal_collection_move_id: None,
        reversal_separate_fee_move_ids: Vec::new(),
    };
    let move_metadata = merge_json_metadata(
        move_record.metadata.as_deref(),
        PAYMENT_FEE_POSTING_META_KEY,
        serde_json::to_value(&posting_link)
            .map_err(|_| "failed to serialize payment fee posting link".to_string())?,
    )?;

    let move_record = ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        metadata: Some(move_metadata),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    });

    ctx.db.account_payment().id().update(AccountPayment {
        name: Some(name),
        move_id: Some(move_record.id),
        state: PaymentState::Paid,
        ..payment
    });

    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_payment",
            record_id: payment.id,
            action: "POST",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_id": move_record.id,
                    "source": "payment_transaction",
                    "transaction_id": transaction.id,
                    "gross_minor": posting_link.gross_minor,
                    "settlement_minor": posting_link.settlement_minor,
                    "net_minor": posting_link.net_minor,
                    "merchant_fee_minor": posting_link.merchant_fee_minor,
                    "customer_fee_minor": posting_link.customer_fee_minor,
                    "separate_fee_minor": posting_link.separate_fee_minor,
                    "separate_fee_move_ids": separate_fee_move_ids,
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
    );

    Ok((payment.id, posting_link))
}

/// Mirror-reverse a posted operational payment move AND every linked separate fee
/// settlement move atomically and exactly once.
fn post_reversal_ledger_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    account: &PaymentAccount,
    original: &PaymentTransaction,
    correcting: &PaymentTransaction,
    original_account_payment_id: u64,
) -> Result<(u64, u64, Vec<u64>), String> {
    let original_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&original_account_payment_id)
        .ok_or("Original ledger payment not found")?;
    if original_payment.reversal_move_id.is_some() {
        return Err("Original ledger payment has already been reversed".to_string());
    }
    let original_move_id = original_payment
        .move_id
        .ok_or("Original ledger payment has no linked journal move")?;
    let original_move = ctx
        .db
        .account_move()
        .id()
        .find(&original_move_id)
        .ok_or("Original payment journal move not found")?;
    if original_move.organization_id != organization_id
        || original_move.company_id != company_id
        || original_move.state != AccountMoveState::Posted
    {
        return Err("Original payment journal move is not posted in scope".to_string());
    }
    let original_lines: Vec<AccountMoveLine> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&original_move_id)
        .collect();
    if original_lines.len() < 2 {
        return Err("Original payment journal move must have balanced lines".to_string());
    }

    let payment_type = match correcting.direction {
        PaymentDirection::Inbound => PaymentType::InBound,
        PaymentDirection::Outbound => PaymentType::OutBound,
    };
    let correcting_payment = ctx.db.account_payment().insert(AccountPayment {
        id: 0,
        organization_id,
        company_id,
        name: None,
        move_id: None,
        reversal_move_id: None,
        payment_type,
        partner_type: correcting.partner_type.clone(),
        partner_id: correcting.partner_id,
        amount: correcting.settlement_amount,
        currency_id: correcting.currency_id,
        date: correcting.occurred_at,
        journal_id: account.account_journal_id,
        ref_: correcting.external_reference.clone(),
        memo: correcting.external_reference.clone(),
        reconciled_invoice_ids: vec![],
        reconciled_bill_ids: vec![],
        state: PaymentState::NotPaid,
        created_at: ctx.timestamp,
        create_uid: ctx.sender(),
    });

    let rev_name = next_doc_number(ctx, organization_id, "PAYREV");
    let rev_move = ctx.db.account_move().insert(AccountMove {
        id: 0,
        name: rev_name.clone(),
        ref_: Some(format!("Reversal of payment move {original_move_id}")),
        state: AccountMoveState::Draft,
        date: correcting.occurred_at,
        invoice_origin: Some(format!("reversal-payment-transaction:{}", original.id)),
        posted_before: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some(
            serde_json::json!({
                "reversesPaymentMoveId": original_move_id,
                "originalTransactionId": original.id,
                "correctingTransactionId": correcting.id,
            })
            .to_string(),
        ),
        ..original_move.clone()
    });

    for (idx, line) in original_lines.into_iter().enumerate() {
        let inserted = insert_draft_account_move_line(
            ctx,
            &rev_move,
            payment_line_params(
                line.account_id,
                format!("Reversal: {}", line.name),
                line.credit,
                line.debit,
                (idx + 1) as u32,
                correcting.partner_id,
                correcting_payment.id,
            ),
        )?;
        ctx.db.account_move_line().id().update(AccountMoveLine {
            account_internal_type: line.account_internal_type,
            parent_state: AccountMoveState::Posted,
            amount_residual: 0.0,
            amount_residual_currency: 0.0,
            is_matching: true,
            ..inserted
        });
    }

    let rev_move_id = rev_move.id;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..rev_move
    });

    // Reverse every linked separate fee move exactly once.
    let existing_link = parse_posting_link_from_metadata(original_move.metadata.as_deref())?.or(
        parse_posting_link_from_metadata(original.metadata.as_deref())?,
    );
    let mut reversal_separate_fee_move_ids = Vec::new();
    if let Some(ref link) = existing_link {
        for &sep_move_id in &link.separate_fee_move_ids {
            let sep_key = format!("reverse-separate-fee-move:{sep_move_id}");
            if replayed_result(
                ctx,
                organization_id,
                company_id,
                FEE_REVERSAL_RECEIPT_KIND,
                &sep_key,
                &sep_key,
            )?
            .is_some()
            {
                return Err(format!(
                    "separate fee move {sep_move_id} has already been reversed"
                ));
            }
            let sep_orig = ctx
                .db
                .account_move()
                .id()
                .find(&sep_move_id)
                .ok_or("Linked separate fee move not found during reversal")?;
            if sep_orig.organization_id != organization_id
                || sep_orig.company_id != company_id
                || sep_orig.state != AccountMoveState::Posted
            {
                return Err("Linked separate fee move is not posted in reversal scope".to_string());
            }
            let sep_lines: Vec<AccountMoveLine> = ctx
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
                name: next_doc_number(ctx, organization_id, "PAYFEER"),
                ref_: Some(format!("Reversal of separate fee move {sep_move_id}")),
                state: AccountMoveState::Draft,
                date: correcting.occurred_at,
                invoice_origin: Some(format!(
                    "reversal-payment-transaction:{}:separate-fee",
                    original.id
                )),
                posted_before: false,
                create_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                metadata: Some(
                    serde_json::json!({
                        "reversesSeparateFeeMoveId": sep_move_id,
                        "originalTransactionId": original.id,
                        "correctingTransactionId": correcting.id,
                        "reversalCollectionMoveId": rev_move_id,
                    })
                    .to_string(),
                ),
                ..sep_orig
            });
            for (idx, line) in sep_lines.into_iter().enumerate() {
                let inserted = insert_draft_account_move_line(
                    ctx,
                    &sep_rev,
                    payment_line_params(
                        line.account_id,
                        format!("Reversal: {}", line.name),
                        line.credit,
                        line.debit,
                        (idx + 1) as u32,
                        correcting.partner_id,
                        correcting_payment.id,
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
                organization_id,
                company_id,
                FEE_REVERSAL_RECEIPT_KIND,
                sep_key.clone(),
                sep_key,
                "account_move",
                sep_rev_id,
            );
            reversal_separate_fee_move_ids.push(sep_rev_id);
        }
    }

    ctx.db.account_payment().id().update(AccountPayment {
        name: Some(rev_name),
        move_id: Some(rev_move_id),
        state: PaymentState::Paid,
        ..correcting_payment
    });
    ctx.db.account_payment().id().update(AccountPayment {
        reversal_move_id: Some(rev_move_id),
        ..original_payment
    });

    Ok((
        correcting_payment.id,
        rev_move_id,
        reversal_separate_fee_move_ids,
    ))
}

// ── Payment account reducers ──────────────────────────────────────────────────

/// Create a payment account (wallet, bank, or cash drawer).
#[reducer]
pub fn create_payment_account(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentAccountParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_account", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let journal = require_active_journal(
        ctx,
        organization_id,
        params.company_id,
        params.account_journal_id,
        "payment account",
    )?;
    require_active_currency_id(ctx, params.currency_id, "payment account")?;
    if journal
        .currency_id
        .is_some_and(|id| id != params.currency_id)
    {
        return Err("payment account currency does not match its journal".to_string());
    }
    if let Some(account_id) = params.fee_account_id {
        let account = require_active_account(
            ctx,
            organization_id,
            params.company_id,
            account_id,
            "payment fee",
        )?;
        if account.internal_group != Some(AccountInternalGroup::Expense) {
            return Err("payment fee account must be an expense account".to_string());
        }
    }
    if let Some(account_id) = params.clearing_account_id {
        let account = require_active_account(
            ctx,
            organization_id,
            params.company_id,
            account_id,
            "payment clearing",
        )?;
        if account.internal_group != Some(AccountInternalGroup::Asset)
            && account.internal_group != Some(AccountInternalGroup::Liability)
        {
            return Err(
                "payment clearing account must be an asset or liability account".to_string(),
            );
        }
    }

    if matches!(params.provider_code, PaymentProviderCode::Other)
        && params
            .provider_label
            .as_deref()
            .is_none_or(|label| label.trim().is_empty())
    {
        return Err("provider_label is required when provider_code is Other".to_string());
    }

    let (reference_normalized, reference_masked) = normalize_reference(&params.reference_raw);

    let account = ctx.db.payment_account().insert(PaymentAccount {
        id: 0,
        organization_id,
        company_id: params.company_id,
        provider_code: params.provider_code,
        name: params.name,
        provider_label: params.provider_label,
        reference_normalized,
        reference_masked,
        currency_id: params.currency_id,
        account_journal_id: params.account_journal_id,
        fee_account_id: params.fee_account_id,
        clearing_account_id: params.clearing_account_id,
        active: true,
        is_primary: params.is_primary,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: ctx.sender(),
        updated_by: ctx.sender(),
        archived_at: None,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_payment_account",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_account",
            record_id: account.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Update a payment account.
#[reducer]
pub fn update_payment_account(
    ctx: &ReducerContext,
    organization_id: u64,
    account_id: u64,
    params: UpdatePaymentAccountParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_account", "write")?;
    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&account_id)
        .ok_or("Payment account not found")?;
    if account.organization_id != organization_id {
        return Err("Payment account belongs to a different organization".to_string());
    }
    if account.archived_at.is_some() {
        return Err("Cannot update archived payment account".to_string());
    }

    if let Some(Some(account_id)) = params.fee_account_id {
        let fee_account = require_active_account(
            ctx,
            organization_id,
            account.company_id,
            account_id,
            "payment fee",
        )?;
        if fee_account.internal_group != Some(AccountInternalGroup::Expense) {
            return Err("payment fee account must be an expense account".to_string());
        }
    }
    if let Some(Some(account_id)) = params.clearing_account_id {
        let clearing_account = require_active_account(
            ctx,
            organization_id,
            account.company_id,
            account_id,
            "payment clearing",
        )?;
        if clearing_account.internal_group != Some(AccountInternalGroup::Asset)
            && clearing_account.internal_group != Some(AccountInternalGroup::Liability)
        {
            return Err(
                "payment clearing account must be an asset or liability account".to_string(),
            );
        }
    }

    let (reference_normalized, reference_masked) =
        if let Some(ref reference_raw) = params.reference_raw {
            normalize_reference(reference_raw)
        } else {
            (
                account.reference_normalized.clone(),
                account.reference_masked.clone(),
            )
        };

    ctx.db.payment_account().id().update(PaymentAccount {
        name: params.name.unwrap_or(account.name),
        provider_label: params.provider_label.unwrap_or(account.provider_label),
        reference_normalized,
        reference_masked,
        fee_account_id: params.fee_account_id.unwrap_or(account.fee_account_id),
        clearing_account_id: params
            .clearing_account_id
            .unwrap_or(account.clearing_account_id),
        active: params.active.unwrap_or(account.active),
        is_primary: params.is_primary.unwrap_or(account.is_primary),
        updated_at: ctx.timestamp,
        updated_by: ctx.sender(),
        metadata: params.metadata.unwrap_or(account.metadata),
        ..account
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_payment_account",
        AuditLogParams {
            company_id: Some(account.company_id),
            table_name: "payment_account",
            record_id: account_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Archive a payment account. Archived accounts cannot receive new transactions.
#[reducer]
pub fn archive_payment_account(
    ctx: &ReducerContext,
    organization_id: u64,
    account_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_account", "archive")?;
    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&account_id)
        .ok_or("Payment account not found")?;
    if account.organization_id != organization_id {
        return Err("Payment account belongs to a different organization".to_string());
    }
    if account.archived_at.is_some() {
        return Err("Payment account is already archived".to_string());
    }

    ctx.db.payment_account().id().update(PaymentAccount {
        active: false,
        archived_at: Some(ctx.timestamp),
        updated_at: ctx.timestamp,
        updated_by: ctx.sender(),
        ..account
    });

    write_business_audit(
        ctx,
        organization_id,
        "archive_payment_account",
        AuditLogParams {
            company_id: Some(account.company_id),
            table_name: "payment_account",
            record_id: account_id,
            action: "ARCHIVE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["active".to_string(), "archived_at".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

// ── Payment transaction reducers ──────────────────────────────────────────────

/// Create a payment transaction in draft state.
#[reducer]
pub fn create_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentTransactionParams,
) -> Result<(), String> {
    create_payment_transaction_impl(ctx, organization_id, params).map(|_| ())
}

pub(crate) fn create_payment_transaction_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentTransactionParams,
) -> Result<u64, String> {
    check_permission(ctx, organization_id, "payment_transaction", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&params.payment_account_id)
        .ok_or("Payment account not found")?;
    if account.organization_id != organization_id || account.company_id != params.company_id {
        return Err("Payment account belongs to a different organization or company".to_string());
    }
    if account.archived_at.is_some() {
        return Err("Cannot create transactions on an archived payment account".to_string());
    }
    require_active_currency_id(ctx, params.currency_id, "payment transaction")?;
    if account.currency_id != params.currency_id {
        return Err("Payment transaction currency does not match its payment account".to_string());
    }
    let partner = ctx
        .db
        .contact()
        .id()
        .find(&params.partner_id)
        .ok_or("Payment transaction partner not found")?;
    if partner.organization_id != organization_id
        || partner.company_id.is_some_and(|id| id != params.company_id)
    {
        return Err(
            "Payment transaction partner belongs to a different organization or company"
                .to_string(),
        );
    }
    match params.partner_type {
        PartnerType::Customer if !partner.is_customer => {
            return Err("Payment transaction partner is not a customer".to_string());
        }
        PartnerType::Supplier if !partner.is_vendor => {
            return Err("Payment transaction partner is not a supplier".to_string());
        }
        _ => {}
    }
    if params.source_entity.is_some() != params.source_entity_id.is_some() {
        return Err("source_entity and source_entity_id must be supplied together".to_string());
    }
    validate_payment_evidence_documents(
        ctx,
        organization_id,
        params.company_id,
        &params.evidence_document_ids,
    )?;

    validate_pilot_money_amount("gross_external_amount", params.gross_external_amount)?;
    validate_pilot_money_amount("settlement_amount", params.settlement_amount)?;
    validate_pilot_money_amount("net_account_amount", params.net_account_amount)?;
    if params.gross_external_amount <= 0.0 {
        return Err("gross_external_amount must be positive".to_string());
    }
    if params.settlement_amount <= 0.0 {
        return Err("settlement_amount must be positive".to_string());
    }
    if params.net_account_amount < 0.0 {
        return Err("net_account_amount must be non-negative".to_string());
    }
    let occurred_at = params
        .occurred_at
        .ok_or_else(|| "occurred_at is required".to_string())?;

    let reference_fingerprint = fingerprint_reference(&params.external_reference);

    // Unified cross-channel duplicate guard (MoMo intents, manual payments, bank statements).
    let currency = require_currency_by_id(ctx, params.currency_id)?;
    let settlement_minor =
        pilot_money_minor_units(params.settlement_amount, currency.decimal_places)?;
    let mut provider_refs = Vec::new();
    if let Some(ref ext) = params.external_reference {
        if !ext.trim().is_empty() {
            provider_refs.push(ext.clone());
        }
    }
    provider_refs.extend(extract_metadata_provider_references(
        params.metadata.as_deref(),
    ));
    let originating_record = if params.source_entity.as_deref() == Some("payment_collection_intent")
    {
        params
            .source_entity_id
            .map(|id| (PaymentIntakeChannel::MobileMoneyIntent, id))
    } else {
        None
    };
    let check_composite = params.source_entity.as_deref() != Some("historical_accounting_import")
        && occurred_at.to_micros_since_unix_epoch() > 0;
    let direction_str = match params.direction {
        PaymentDirection::Inbound => "inbound",
        PaymentDirection::Outbound => "outbound",
    };
    ensure_no_cross_channel_duplicate(
        ctx,
        organization_id,
        &DuplicateCandidate {
            channel: PaymentIntakeChannel::ManualPayment,
            company_id: params.company_id,
            currency_id: params.currency_id,
            direction: direction_str.to_string(),
            amount_minor: settlement_minor,
            occurred_at_micros: occurred_at.to_micros_since_unix_epoch(),
            counterparty_key: check_composite.then(|| format!("partner:{}", params.partner_id)),
            idempotency_key: None,
            provider_references: provider_refs,
            originating_record,
        },
        None,
    )?;

    let transaction = ctx.db.payment_transaction().insert(PaymentTransaction {
        id: 0,
        organization_id,
        company_id: params.company_id,
        payment_account_id: params.payment_account_id,
        direction: params.direction,
        partner_type: params.partner_type,
        partner_id: params.partner_id,
        external_reference: params.external_reference,
        reference_fingerprint,
        gross_external_amount: params.gross_external_amount,
        settlement_amount: params.settlement_amount,
        net_account_amount: params.net_account_amount,
        currency_id: params.currency_id,
        occurred_at,
        status: PaymentTransactionStatus::Draft,
        account_payment_id: None,
        source_entity: params.source_entity,
        source_entity_id: params.source_entity_id,
        evidence_document_ids: params.evidence_document_ids,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: ctx.sender(),
        updated_by: ctx.sender(),
        voided_at: None,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_payment_transaction",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_transaction",
            record_id: transaction.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(transaction.id)
}

/// Update a draft payment transaction.
#[reducer]
pub fn update_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
    params: UpdatePaymentTransactionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_transaction", "write")?;
    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&transaction_id)
        .ok_or("Payment transaction not found")?;
    if transaction.organization_id != organization_id {
        return Err("Payment transaction belongs to a different organization".to_string());
    }
    if transaction.status != PaymentTransactionStatus::Draft {
        return Err("Only draft transactions can be updated".to_string());
    }
    if let Some(ref document_ids) = params.evidence_document_ids {
        if transaction.created_by != ctx.sender()
            && (!document_ids.is_empty() || !transaction.evidence_document_ids.is_empty())
        {
            return Err("Only the payment author can change its supporting files".into());
        }
        validate_payment_evidence_documents(
            ctx,
            organization_id,
            transaction.company_id,
            document_ids,
        )?;
    }

    let external_reference = params
        .external_reference
        .unwrap_or_else(|| transaction.external_reference.clone());
    let reference_fingerprint = fingerprint_reference(&external_reference);

    // Re-check unified cross-channel duplicate guard if reference changed.
    if reference_fingerprint != transaction.reference_fingerprint
        && !reference_fingerprint.is_empty()
    {
        let currency = require_currency_by_id(ctx, transaction.currency_id)?;
        let settlement_val = params
            .settlement_amount
            .unwrap_or(transaction.settlement_amount);
        let settlement_minor = pilot_money_minor_units(settlement_val, currency.decimal_places)?;
        let direction_str = match transaction.direction {
            PaymentDirection::Inbound => "inbound",
            PaymentDirection::Outbound => "outbound",
        };
        let mut refs = Vec::new();
        if let Some(ref ext) = external_reference {
            if !ext.trim().is_empty() {
                refs.push(ext.clone());
            }
        }
        ensure_no_cross_channel_duplicate(
            ctx,
            organization_id,
            &DuplicateCandidate {
                channel: PaymentIntakeChannel::ManualPayment,
                company_id: transaction.company_id,
                currency_id: transaction.currency_id,
                direction: direction_str.to_string(),
                amount_minor: settlement_minor,
                occurred_at_micros: params
                    .occurred_at
                    .unwrap_or(transaction.occurred_at)
                    .to_micros_since_unix_epoch(),
                counterparty_key: Some(format!("partner:{}", transaction.partner_id)),
                idempotency_key: None,
                provider_references: refs,
                originating_record: None,
            },
            Some(transaction.id),
        )?;
    }

    let gross = params
        .gross_external_amount
        .unwrap_or(transaction.gross_external_amount);
    let settlement = params
        .settlement_amount
        .unwrap_or(transaction.settlement_amount);
    let net = params
        .net_account_amount
        .unwrap_or(transaction.net_account_amount);

    if gross <= 0.0 {
        return Err("gross_external_amount must be positive".to_string());
    }
    if settlement <= 0.0 {
        return Err("settlement_amount must be positive".to_string());
    }
    if net < 0.0 {
        return Err("net_account_amount must be non-negative".to_string());
    }

    ctx.db
        .payment_transaction()
        .id()
        .update(PaymentTransaction {
            external_reference,
            reference_fingerprint,
            gross_external_amount: gross,
            settlement_amount: settlement,
            net_account_amount: net,
            occurred_at: params.occurred_at.unwrap_or(transaction.occurred_at),
            evidence_document_ids: params
                .evidence_document_ids
                .unwrap_or(transaction.evidence_document_ids),
            updated_at: ctx.timestamp,
            updated_by: ctx.sender(),
            metadata: params.metadata.unwrap_or(transaction.metadata),
            ..transaction
        });

    write_business_audit(
        ctx,
        organization_id,
        "update_payment_transaction",
        AuditLogParams {
            company_id: Some(transaction.company_id),
            table_name: "payment_transaction",
            record_id: transaction_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Post a draft payment transaction. Creates the ledger payment and move atomically.
#[reducer]
pub fn post_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
) -> Result<(), String> {
    post_payment_transaction_impl(ctx, organization_id, transaction_id, false)
}

pub fn post_payment_transaction_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_transaction", "post")?;
    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&transaction_id)
        .ok_or("Payment transaction not found")?;
    if transaction.organization_id != organization_id {
        return Err("Payment transaction belongs to a different organization".to_string());
    }
    if transaction.status == PaymentTransactionStatus::Posted {
        return validate_committed_payment_ledger_effect(ctx, &transaction);
    }
    if transaction.status != PaymentTransactionStatus::Draft {
        return Err("Only draft transactions can be posted".to_string());
    }

    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&transaction.payment_account_id)
        .ok_or("Payment account not found")?;

    let fees: Vec<PaymentFee> = ctx
        .db
        .payment_fee()
        .iter()
        .filter(|f| f.payment_transaction_id == transaction_id)
        .collect();
    let _ =
        evaluate_transaction_fee_plan_in_db(ctx, organization_id, &account, &transaction, &fees)?;

    if !skip_approval_check {
        if !transaction.evidence_document_ids.is_empty() && transaction.created_by != ctx.sender() {
            return Err("Only the payment author can submit supporting files for review".into());
        }
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: transaction.company_id,
                    action: GuardedActionKey::PostPaymentTransaction,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::PostPaymentTransaction { transaction_id },
                    idempotency_key: format!("post-payment-transaction:{transaction_id}"),
                    correlation_id: format!("payment-transaction:{transaction_id}:post"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
        // Never silently post a payment presented to the author as a joint review.
        if !transaction.evidence_document_ids.is_empty() {
            return Err("A payment with supporting files requires a published payment transaction approval workflow".into());
        }
    }

    let (account_payment_id, posting_link) = post_ledger_payment(
        ctx,
        organization_id,
        transaction.company_id,
        &account,
        &transaction,
        &fees,
    )?;

    let updated_metadata = merge_json_metadata(
        transaction.metadata.as_deref(),
        PAYMENT_FEE_POSTING_META_KEY,
        serde_json::to_value(&posting_link)
            .map_err(|_| "failed to serialize payment fee posting link".to_string())?,
    )?;

    ctx.db
        .payment_transaction()
        .id()
        .update(PaymentTransaction {
            status: PaymentTransactionStatus::Posted,
            account_payment_id: Some(account_payment_id),
            metadata: Some(updated_metadata),
            updated_at: ctx.timestamp,
            updated_by: ctx.sender(),
            ..transaction
        });

    write_business_audit(
        ctx,
        organization_id,
        "post_payment_transaction",
        AuditLogParams {
            company_id: Some(transaction.company_id),
            table_name: "payment_transaction",
            record_id: transaction_id,
            action: "POST",
            old_values: None,
            new_values: None,
            changed_fields: vec!["status".to_string(), "account_payment_id".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Void a draft payment transaction.
#[reducer]
pub fn void_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_transaction", "void")?;
    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&transaction_id)
        .ok_or("Payment transaction not found")?;
    if transaction.organization_id != organization_id {
        return Err("Payment transaction belongs to a different organization".to_string());
    }
    if transaction.status != PaymentTransactionStatus::Draft {
        return Err("Only draft transactions can be voided".to_string());
    }

    ctx.db
        .payment_transaction()
        .id()
        .update(PaymentTransaction {
            status: PaymentTransactionStatus::Voided,
            voided_at: Some(ctx.timestamp),
            updated_at: ctx.timestamp,
            updated_by: ctx.sender(),
            ..transaction
        });

    write_business_audit(
        ctx,
        organization_id,
        "void_payment_transaction",
        AuditLogParams {
            company_id: Some(transaction.company_id),
            table_name: "payment_transaction",
            record_id: transaction_id,
            action: "VOID",
            old_values: None,
            new_values: None,
            changed_fields: vec!["status".to_string(), "voided_at".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

// ── Payment fee reducers ──────────────────────────────────────────────────────

/// Add a fee component to a draft payment transaction.
#[reducer]
pub fn create_payment_fee(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreatePaymentFeeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_transaction", "write")?;
    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&params.payment_transaction_id)
        .ok_or("Payment transaction not found")?;
    if transaction.organization_id != organization_id || transaction.company_id != params.company_id
    {
        return Err(
            "Payment transaction belongs to a different organization or company".to_string(),
        );
    }
    if transaction.status != PaymentTransactionStatus::Draft {
        return Err("Fees can only be added to draft transactions".to_string());
    }
    validate_pilot_money_amount("payment fee amount", params.amount)?;
    validate_pilot_money_amount("payment fee tax amount", params.tax_amount)?;
    if params.amount < 0.0 {
        return Err("Fee amount must be non-negative".to_string());
    }
    if params.tax_amount < 0.0 {
        return Err("Fee tax amount must be non-negative".to_string());
    }
    let payment_account = ctx
        .db
        .payment_account()
        .id()
        .find(&transaction.payment_account_id)
        .ok_or("Payment account not found")?;
    let policy = resolve_fee_bearer_policy(&params.bearer, params.metadata.as_deref())?;
    let fee_account_id = match policy {
        FeeBearerPolicy::CustomerBorne => params
            .fee_account_id
            .or(payment_account.clearing_account_id)
            .or(payment_account.fee_account_id),
        FeeBearerPolicy::MerchantBorne | FeeBearerPolicy::SeparatelyCharged => {
            params.fee_account_id.or(payment_account.fee_account_id)
        }
    };
    if params.amount > 0.0 && fee_account_id.is_none() {
        return Err(format!(
            "fee_account_id is required when {} fee amount is nonzero",
            policy.as_str()
        ));
    }
    if params.tax_amount > 0.0 && params.tax_account_id.is_none() {
        return Err("tax_account_id is required when fee tax amount is nonzero".to_string());
    }
    if let Some(account_id) = fee_account_id {
        let account = require_active_account(
            ctx,
            organization_id,
            params.company_id,
            account_id,
            "payment fee",
        )?;
        validate_fee_account_group(policy, account.internal_group.as_ref())?;
    }
    if let Some(account_id) = params.tax_account_id {
        require_active_account(
            ctx,
            organization_id,
            params.company_id,
            account_id,
            "payment fee tax",
        )?;
    }
    if let Some(offset_id) = parse_fee_settlement_account_id(params.metadata.as_deref())? {
        require_active_account(
            ctx,
            organization_id,
            params.company_id,
            offset_id,
            "separate payment fee settlement",
        )?;
    }

    let fee = ctx.db.payment_fee().insert(PaymentFee {
        id: 0,
        organization_id,
        company_id: params.company_id,
        payment_transaction_id: params.payment_transaction_id,
        bearer: params.bearer,
        amount: params.amount,
        currency_id: transaction.currency_id,
        fee_account_id,
        tax_account_id: params.tax_account_id,
        tax_amount: params.tax_amount,
        provider_reference: params.provider_reference,
        created_at: ctx.timestamp,
        created_by: ctx.sender(),
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_payment_fee",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_fee",
            record_id: fee.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

// ── Allocation / reconciliation reducers ──────────────────────────────────────

const RECONCILIATION_EPSILON: f64 = 0.000_001;

fn recompute_move_residual(
    ctx: &ReducerContext,
    organization_id: u64,
    move_record: AccountMove,
) -> Result<AccountMove, String> {
    let lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_record.id)
        .collect();
    if lines.iter().any(|line| {
        line.organization_id != organization_id
            || line.company_id != move_record.company_id
            || line.journal_id != move_record.journal_id
    }) {
        return Err("move lines do not match the parent move scope".to_string());
    }
    let residual: f64 = lines
        .iter()
        .filter(|line| is_receivable_or_payable_line_type(line.account_internal_type.as_deref()))
        .map(|line| line.amount_residual.abs())
        .sum();
    let payment_state = if residual <= RECONCILIATION_EPSILON {
        PaymentState::Paid
    } else if (residual - move_record.amount_total.abs()).abs() <= RECONCILIATION_EPSILON {
        PaymentState::NotPaid
    } else {
        PaymentState::Partial
    };
    Ok(ctx.db.account_move().id().update(AccountMove {
        amount_residual: residual,
        amount_residual_signed: residual,
        payment_state,
        invoice_has_outstanding: residual > RECONCILIATION_EPSILON,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    }))
}

fn set_line_residual(
    ctx: &ReducerContext,
    line: AccountMoveLine,
    residual_abs: f64,
    matching_number: &str,
) -> AccountMoveLine {
    let signed = if line.amount_residual < 0.0 {
        -residual_abs
    } else {
        residual_abs
    };
    ctx.db.account_move_line().id().update(AccountMoveLine {
        amount_residual: signed,
        amount_residual_currency: signed,
        matching_number: Some(matching_number.to_string()),
        is_matching: residual_abs <= RECONCILIATION_EPSILON,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..line
    })
}

fn adjust_payment_clearing_residual(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    amount: f64,
    restore: bool,
    matching_number: &str,
) -> Result<AccountMove, String> {
    let payment_move_id = payment.move_id.ok_or("ledger payment has no linked move")?;
    let payment_move = ctx
        .db
        .account_move()
        .id()
        .find(&payment_move_id)
        .ok_or("linked payment move not found")?;
    if payment_move.organization_id != payment.organization_id
        || payment_move.company_id != payment.company_id
        || payment_move.state != AccountMoveState::Posted
    {
        return Err("linked payment move is not a posted move in payment scope".to_string());
    }

    let mut clearing_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move.id)
        .filter(|line| {
            line.organization_id == payment.organization_id
                && line.company_id == payment.company_id
                && line.partner_id == Some(payment.partner_id)
                && is_receivable_or_payable_line_type(line.account_internal_type.as_deref())
        })
        .collect();
    if clearing_lines.is_empty() {
        return Err("linked payment move has no receivable/payable clearing line".to_string());
    }

    if restore {
        let line = clearing_lines.remove(0);
        let restored = line.amount_residual.abs() + amount;
        if restored > payment.amount + RECONCILIATION_EPSILON {
            return Err("payment clearing residual would exceed payment amount".to_string());
        }
        set_line_residual(ctx, line, restored, matching_number);
    } else {
        let available: f64 = clearing_lines
            .iter()
            .map(|line| line.amount_residual.abs())
            .sum();
        if amount > available + RECONCILIATION_EPSILON {
            return Err("allocation exceeds the linked payment residual".to_string());
        }
        let mut remaining = amount;
        for line in clearing_lines {
            if remaining <= RECONCILIATION_EPSILON {
                break;
            }
            let current = line.amount_residual.abs();
            let applied = remaining.min(current);
            set_line_residual(ctx, line, (current - applied).max(0.0), matching_number);
            remaining = (remaining - applied).max(0.0);
        }
    }

    recompute_move_residual(ctx, payment.organization_id, payment_move)
}

fn post_write_off_move(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    payment_move: &AccountMove,
    target_line: &AccountMoveLine,
    write_off_account_id: u64,
    amount: f64,
    reconciliation_id: u64,
) -> Result<u64, String> {
    let name = next_doc_number(ctx, payment.organization_id, "PAYWO");
    let write_off_move = ctx.db.account_move().insert(AccountMove {
        id: 0,
        name: name.clone(),
        ref_: Some(format!("payment reconciliation {reconciliation_id}")),
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_origin: Some(format!("payment-reconciliation:{reconciliation_id}")),
        payment_reference: Some(format!("payment reconciliation {reconciliation_id}")),
        partner_id: Some(payment.partner_id),
        commercial_partner_id: Some(payment.partner_id),
        amount_untaxed: amount,
        amount_tax: 0.0,
        amount_total: amount,
        amount_residual: 0.0,
        amount_untaxed_signed: amount,
        amount_tax_signed: 0.0,
        amount_total_signed: amount,
        amount_total_in_currency_signed: amount,
        amount_residual_signed: 0.0,
        posted_before: false,
        payment_state: PaymentState::Paid,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some(
            serde_json::json!({ "payment_reconciliation_id": reconciliation_id }).to_string(),
        ),
        ..payment_move.clone()
    });

    let target_is_debit = target_line.balance >= 0.0;
    let (write_off_debit, write_off_credit, target_debit, target_credit) = if target_is_debit {
        (amount, 0.0, 0.0, amount)
    } else {
        (0.0, amount, amount, 0.0)
    };
    for (sequence, account_id, line_name, debit, credit) in [
        (
            1,
            write_off_account_id,
            "Payment write-off",
            write_off_debit,
            write_off_credit,
        ),
        (
            2,
            target_line.account_id,
            "Payment write-off clearing",
            target_debit,
            target_credit,
        ),
    ] {
        let line = insert_draft_account_move_line(
            ctx,
            &write_off_move,
            payment_line_params(
                account_id,
                line_name.to_string(),
                debit,
                credit,
                sequence,
                payment.partner_id,
                payment.id,
            ),
        )?;
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Posted,
            amount_residual: 0.0,
            amount_residual_currency: 0.0,
            is_matching: true,
            ..line
        });
    }
    let write_off_move_id = write_off_move.id;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..write_off_move
    });
    Ok(write_off_move_id)
}

fn reverse_write_off_move(
    ctx: &ReducerContext,
    payment: &AccountPayment,
    original_move_id: u64,
    reconciliation_id: u64,
) -> Result<u64, String> {
    let original = ctx
        .db
        .account_move()
        .id()
        .find(&original_move_id)
        .ok_or("write-off move not found")?;
    if original.organization_id != payment.organization_id
        || original.company_id != payment.company_id
        || original.state != AccountMoveState::Posted
    {
        return Err("write-off move is not posted in payment scope".to_string());
    }
    let original_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&original.id)
        .collect();
    if original_lines.len() != 2 {
        return Err("write-off move must have exactly two lines".to_string());
    }

    let name = next_doc_number(ctx, payment.organization_id, "PAYWOR");
    let reversal = ctx.db.account_move().insert(AccountMove {
        id: 0,
        name,
        ref_: Some(format!("reversal of write-off move {original_move_id}")),
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_origin: Some(format!(
            "reversal-payment-reconciliation:{reconciliation_id}"
        )),
        posted_before: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some(
            serde_json::json!({ "reverses_write_off_move_id": original_move_id }).to_string(),
        ),
        ..original
    });
    for (sequence, line) in original_lines.into_iter().enumerate() {
        let inserted = insert_draft_account_move_line(
            ctx,
            &reversal,
            payment_line_params(
                line.account_id,
                format!("Reversal: {}", line.name),
                line.credit,
                line.debit,
                (sequence + 1) as u32,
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
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        posted_before: true,
        ..reversal
    });
    Ok(reversal_id)
}

fn reverse_payment_allocations(
    ctx: &ReducerContext,
    transaction: &PaymentTransaction,
    account_payment_id: u64,
) -> Result<(), String> {
    let mut ledger_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&account_payment_id)
        .ok_or("original ledger payment not found")?;
    if ledger_payment.organization_id != transaction.organization_id
        || ledger_payment.company_id != transaction.company_id
        || ledger_payment.partner_id != transaction.partner_id
    {
        return Err("original ledger payment does not match transaction scope".to_string());
    }

    let all_rows: Vec<_> = ctx
        .db
        .payment_reconciliation()
        .iter()
        .filter(|row| row.payment_transaction_id == transaction.id)
        .collect();
    if all_rows.iter().any(|row| {
        row.organization_id != transaction.organization_id
            || row.company_id != transaction.company_id
            || row.account_payment_id != account_payment_id
    }) {
        return Err("reconciliation rows do not match transaction scope".to_string());
    }
    let active_rows: Vec<_> = all_rows
        .iter()
        .filter(|row| {
            !row.is_reversal
                && !all_rows.iter().any(|candidate| {
                    candidate.is_reversal && candidate.reversed_reconciliation_id == Some(row.id)
                })
        })
        .cloned()
        .collect();

    for row in active_rows {
        let line = ctx
            .db
            .account_move_line()
            .id()
            .find(&row.allocated_move_line_id)
            .ok_or("allocated move line not found during reversal")?;
        let parent = ctx
            .db
            .account_move()
            .id()
            .find(&line.move_id)
            .ok_or("allocated parent move not found during reversal")?;
        if line.organization_id != transaction.organization_id
            || line.company_id != transaction.company_id
            || parent.organization_id != transaction.organization_id
            || parent.company_id != transaction.company_id
            || parent.journal_id != line.journal_id
            || parent.state != AccountMoveState::Posted
            || line.partner_id != Some(transaction.partner_id)
        {
            return Err("allocated ledger rows do not match reversal scope".to_string());
        }
        if (line.amount_residual.abs() - row.residual_after).abs() > RECONCILIATION_EPSILON {
            return Err("allocated move line residual changed after reconciliation".to_string());
        }

        let matching_number = format!("REV-PAYMENT-TXN-{}", transaction.id);
        let residual_before = line.amount_residual.abs();
        set_line_residual(ctx, line, row.residual_before, &matching_number);
        recompute_move_residual(ctx, transaction.organization_id, parent)?;
        adjust_payment_clearing_residual(
            ctx,
            &ledger_payment,
            row.allocated_amount,
            true,
            &matching_number,
        )?;

        let reversal_write_off_move_id = match row.write_off_move_id {
            Some(move_id) => Some(reverse_write_off_move(
                ctx,
                &ledger_payment,
                move_id,
                row.id,
            )?),
            None => None,
        };
        ctx.db
            .payment_reconciliation()
            .insert(PaymentReconciliation {
                id: 0,
                organization_id: transaction.organization_id,
                company_id: transaction.company_id,
                payment_transaction_id: transaction.id,
                account_payment_id,
                allocated_move_line_id: row.allocated_move_line_id,
                allocated_amount: -row.allocated_amount,
                currency_id: row.currency_id,
                residual_before,
                residual_after: row.residual_before,
                write_off_amount: -row.write_off_amount,
                write_off_account_id: row.write_off_account_id,
                write_off_move_id: reversal_write_off_move_id,
                is_reversal: true,
                reversed_reconciliation_id: Some(row.id),
                created_at: ctx.timestamp,
                created_by: ctx.sender(),
                metadata: Some(
                    serde_json::json!({ "reversal_of_reconciliation_id": row.id }).to_string(),
                ),
            });
    }

    ledger_payment.reconciled_invoice_ids.clear();
    ledger_payment.reconciled_bill_ids.clear();
    ctx.db.account_payment().id().update(ledger_payment);
    Ok(())
}

/// Execute a selective allocation release or reassignment without cancelling
/// the posted payment transaction or modifying its cash movement (FIN-02).
fn execute_selective_allocation_correction(
    ctx: &ReducerContext,
    organization_id: u64,
    params: AllocatePaymentParams,
    directive: super::allocation_unwind::AllocationCorrectionDirective,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_reconciliation", "create")?;
    check_permission(ctx, organization_id, "payment", "reconcile")?;
    check_permission(ctx, organization_id, "account_move", "write")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let reason = super::allocation_unwind::validate_correction_reason(&directive.reason)?;
    let approval_ref = directive.approval_reference.trim().to_string();
    if approval_ref.is_empty() || approval_ref.len() > 256 {
        return Err("allocation correction requires a valid approval reference".to_string());
    }

    // Verify approval evidence: either an approved WorkflowHumanTask when numeric
    // task ID is referenced, or an authorized approver with payment:reverse capability.
    let approved_by = if let Ok(task_id) = approval_ref.parse::<u64>() {
        let task = ctx
            .db
            .workflow_human_task()
            .id()
            .find(&task_id)
            .ok_or("referenced approval task not found")?;
        if task.organization_id != organization_id
            || task.company_id != params.company_id
            || !matches!(
                task.status,
                crate::workflow::approvals::WorkflowHumanTaskStatus::Approved
                    | crate::workflow::approvals::WorkflowHumanTaskStatus::Completed
            )
        {
            return Err(
                "allocation correction requires an approved workflow task in company scope"
                    .to_string(),
            );
        }
        task.decided_by
            .map(|id| id.to_hex().to_string())
            .unwrap_or_else(|| ctx.sender().to_hex().to_string())
    } else {
        check_permission(ctx, organization_id, "payment", "reverse")?;
        directive
            .approved_by
            .as_deref()
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| ctx.sender().to_hex().to_string())
    };
    let approval = super::allocation_unwind::AllocationCorrectionApproval {
        approval_reference: approval_ref.clone(),
        is_approved: true,
        approved_by: approved_by.clone(),
        requested_by: ctx.sender().to_hex().to_string(),
        enforce_segregation_of_duties: false,
    };
    super::allocation_unwind::validate_correction_approval(&approval)?;

    let payload_fingerprint = format!("{params:?}");
    if replayed_result(
        ctx,
        organization_id,
        params.company_id,
        "allocate_payment_transaction",
        &params.idempotency_key,
        &payload_fingerprint,
    )?
    .is_some()
    {
        return Ok(());
    }

    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&params.payment_transaction_id)
        .ok_or("payment transaction not found")?;
    if transaction.organization_id != organization_id || transaction.company_id != params.company_id
    {
        return Err("payment transaction does not match organization and company".to_string());
    }
    if transaction.status != PaymentTransactionStatus::Posted {
        return Err(
            "only posted transactions can have allocations selectively released".to_string(),
        );
    }
    let account_payment_id = transaction
        .account_payment_id
        .ok_or("payment transaction has no linked ledger payment")?;
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        account_payment_id,
    )?;

    let correction_date = directive
        .correction_date_micros
        .map(Timestamp::from_micros_since_unix_epoch)
        .unwrap_or(ctx.timestamp);
    ensure_accounting_period_open_for_date(ctx, transaction.company_id, correction_date)?;

    let mut ledger_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&account_payment_id)
        .ok_or("linked ledger payment not found")?;
    if ledger_payment.organization_id != organization_id
        || ledger_payment.company_id != params.company_id
        || ledger_payment.state != PaymentState::Paid
    {
        return Err("linked ledger payment is not posted in transaction scope".to_string());
    }

    let all_rows: Vec<PaymentReconciliation> = ctx
        .db
        .payment_reconciliation()
        .iter()
        .filter(|row| row.payment_transaction_id == transaction.id)
        .collect();
    let target = all_rows
        .iter()
        .find(|row| row.id == directive.reconciliation_id && !row.is_reversal)
        .cloned()
        .ok_or("selected payment allocation not found on this transaction")?;
    if target.organization_id != organization_id
        || target.company_id != params.company_id
        || target.account_payment_id != account_payment_id
    {
        return Err("selected payment allocation does not match transaction scope".to_string());
    }
    if all_rows.iter().any(|candidate| {
        candidate.is_reversal && candidate.reversed_reconciliation_id == Some(target.id)
    }) {
        return Err("selected payment allocation has already been released".to_string());
    }

    let currency = require_currency_by_id(ctx, transaction.currency_id)?;
    let decimals = currency.decimal_places;
    let scale = 10_f64.powi(i32::from(decimals));
    let released_minor = pilot_money_minor_units(target.allocated_amount, decimals)?;
    let write_off_minor = pilot_money_minor_units(target.write_off_amount, decimals)?;

    let line = ctx
        .db
        .account_move_line()
        .id()
        .find(&target.allocated_move_line_id)
        .ok_or("allocated move line not found")?;
    let parent = ctx
        .db
        .account_move()
        .id()
        .find(&line.move_id)
        .ok_or("allocated parent move not found")?;
    if line.organization_id != organization_id
        || line.company_id != params.company_id
        || parent.organization_id != organization_id
        || parent.company_id != params.company_id
        || parent.state != AccountMoveState::Posted
    {
        return Err("allocated invoice is not posted in transaction scope".to_string());
    }
    let current_line_residual_minor =
        pilot_money_minor_units(line.amount_residual.abs(), decimals)?;
    let line_balance_minor = pilot_money_minor_units(line.balance.abs(), decimals)?;
    let reopen_delta_minor = released_minor
        .checked_add(write_off_minor)
        .ok_or("allocation release overflow")?;
    let next_line_residual_minor = current_line_residual_minor
        .checked_add(reopen_delta_minor)
        .ok_or("allocation residual overflow")?;
    if next_line_residual_minor > line_balance_minor {
        return Err("releasing this allocation would exceed the invoice line balance".to_string());
    }
    let next_line_residual = next_line_residual_minor as f64 / scale;
    let residual_before = line.amount_residual.abs();

    let matching_number = format!("CORR-RELEASE-{}", target.id);
    set_line_residual(ctx, line, next_line_residual, &matching_number);
    recompute_move_residual(ctx, organization_id, parent.clone())?;
    adjust_payment_clearing_residual(
        ctx,
        &ledger_payment,
        target.allocated_amount,
        true,
        &matching_number,
    )?;

    let reversal_write_off_move_id = match target.write_off_move_id {
        Some(move_id) => Some(reverse_write_off_move(
            ctx,
            &ledger_payment,
            move_id,
            target.id,
        )?),
        None => None,
    };

    let linked_correction = super::allocation_unwind::LinkedAllocationCorrection {
        action: directive.action,
        payment_id: account_payment_id,
        released_allocation_id: target.id,
        released_invoice_id: parent.id,
        released_move_line_id: target.allocated_move_line_id,
        released_minor,
        reassigned_invoice_id: None,
        reassigned_move_line_id: directive.target_move_line_id,
        reassigned_minor: 0,
        reason: reason.clone(),
        approval_reference: approval_ref.clone(),
        approved_by: approved_by.clone(),
        period_open_verified: true,
    };

    let correction_row = ctx
        .db
        .payment_reconciliation()
        .insert(PaymentReconciliation {
            id: 0,
            organization_id,
            company_id: transaction.company_id,
            payment_transaction_id: transaction.id,
            account_payment_id,
            allocated_move_line_id: target.allocated_move_line_id,
            allocated_amount: -target.allocated_amount,
            currency_id: target.currency_id,
            residual_before,
            residual_after: next_line_residual,
            write_off_amount: -target.write_off_amount,
            write_off_account_id: target.write_off_account_id,
            write_off_move_id: reversal_write_off_move_id,
            is_reversal: true,
            reversed_reconciliation_id: Some(target.id),
            created_at: ctx.timestamp,
            created_by: ctx.sender(),
            metadata: Some(
                serde_json::json!({
                    "allocationCorrection": linked_correction,
                    "reversal_of_reconciliation_id": target.id,
                })
                .to_string(),
            ),
        });

    // Remove parent invoice/bill from ledger_payment reconciled list ONLY if no other
    // active allocation on this transaction still points to that invoice/bill.
    let still_linked_to_parent = all_rows.iter().any(|row| {
        row.id != target.id
            && !row.is_reversal
            && !all_rows
                .iter()
                .any(|cand| cand.is_reversal && cand.reversed_reconciliation_id == Some(row.id))
            && ctx
                .db
                .account_move_line()
                .id()
                .find(&row.allocated_move_line_id)
                .is_some_and(|ml| ml.move_id == parent.id)
    });
    if !still_linked_to_parent {
        ledger_payment
            .reconciled_invoice_ids
            .retain(|id| *id != parent.id);
        ledger_payment
            .reconciled_bill_ids
            .retain(|id| *id != parent.id);
        ctx.db.account_payment().id().update(ledger_payment);
    }

    // If reassigning, immediately apply released funds to the target open move line.
    if directive.action == super::allocation_unwind::AllocationCorrectionAction::Reassign {
        let target_move_line_id = directive
            .target_move_line_id
            .ok_or("reassignment requires a target move line id")?;
        if target_move_line_id == target.allocated_move_line_id {
            return Err("reassignment target must differ from the released move line".to_string());
        }
        let reassign_amount = directive
            .reassigned_amount
            .unwrap_or(target.allocated_amount);
        let reassign_minor = pilot_money_minor_units(reassign_amount, decimals)?;
        if reassign_minor <= 0 || reassign_minor > released_minor {
            return Err(
                "reassigned amount must be positive and within the released amount".to_string(),
            );
        }
        allocate_payment_transaction(
            ctx,
            organization_id,
            AllocatePaymentParams {
                idempotency_key: format!("{}:reassign", params.idempotency_key),
                company_id: params.company_id,
                payment_transaction_id: params.payment_transaction_id,
                allocated_move_line_id: target_move_line_id,
                allocated_amount: reassign_minor as f64 / scale,
                currency_id: params.currency_id,
                write_off_amount: 0.0,
                write_off_account_id: None,
                metadata: Some(
                    serde_json::json!({
                        "reassignedFromReconciliationId": target.id,
                        "correctionReconciliationId": correction_row.id,
                        "reason": reason,
                        "approvalReference": approval_ref,
                    })
                    .to_string(),
                ),
            },
        )?;
    }

    write_business_audit(
        ctx,
        organization_id,
        "allocate_payment_transaction",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_reconciliation",
            record_id: correction_row.id,
            action: if directive.action
                == super::allocation_unwind::AllocationCorrectionAction::Reassign
            {
                "SELECTIVE_REASSIGN_ALLOCATION"
            } else {
                "SELECTIVE_RELEASE_ALLOCATION"
            },
            old_values: Some(
                serde_json::json!({
                    "released_reconciliation_id": target.id,
                    "move_line_id": target.allocated_move_line_id,
                    "residual_before": residual_before,
                })
                .to_string(),
            ),
            new_values: Some(
                serde_json::json!({
                    "correction_reconciliation_id": correction_row.id,
                    "residual_after": next_line_residual,
                    "released_amount": target.allocated_amount,
                    "target_move_line_id": directive.target_move_line_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["amount_residual".to_string(), "payment_state".to_string()],
            metadata: Some(
                serde_json::json!({
                    "reason": reason,
                    "approval_reference": approval_ref,
                    "approved_by": approved_by,
                })
                .to_string(),
            ),
        },
    )?;

    record_result(
        ctx,
        organization_id,
        params.company_id,
        "allocate_payment_transaction",
        params.idempotency_key,
        payload_fingerprint,
        "payment_reconciliation",
        correction_row.id,
    );
    Ok(())
}

/// Allocate a posted payment transaction to a receivable/payable move line.
#[reducer]
pub fn allocate_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    params: AllocatePaymentParams,
) -> Result<(), String> {
    if let Some(directive) =
        super::allocation_unwind::parse_correction_directive(params.metadata.as_deref())?
    {
        return execute_selective_allocation_correction(ctx, organization_id, params, directive);
    }
    check_permission(ctx, organization_id, "payment_reconciliation", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;
    validate_pilot_money_amount("allocated amount", params.allocated_amount)?;
    validate_pilot_money_amount("write-off amount", params.write_off_amount)?;
    if params.allocated_amount <= 0.0 {
        return Err("allocated amount must be positive".to_string());
    }
    if params.write_off_amount < 0.0 {
        return Err("write-off amount cannot be negative".to_string());
    }

    let transaction = ctx
        .db
        .payment_transaction()
        .id()
        .find(&params.payment_transaction_id)
        .ok_or("payment transaction not found")?;
    if transaction.organization_id != organization_id || transaction.company_id != params.company_id
    {
        return Err("payment transaction does not match organization and company".to_string());
    }
    if let Some(payment_id) = transaction.account_payment_id {
        crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
            ctx,
            organization_id,
            payment_id,
        )?;
    }
    let payload_fingerprint = format!("{params:?}");
    if replayed_result(
        ctx,
        organization_id,
        params.company_id,
        "allocate_payment_transaction",
        &params.idempotency_key,
        &payload_fingerprint,
    )?
    .is_some()
    {
        return Ok(());
    }
    validate_pilot_money_amount("payment settlement amount", transaction.settlement_amount)?;
    if transaction.status != PaymentTransactionStatus::Posted {
        return Err("only posted transactions can be allocated".to_string());
    }
    let account_payment_id = transaction
        .account_payment_id
        .ok_or("payment transaction has no linked ledger payment")?;
    let operational_account = ctx
        .db
        .payment_account()
        .id()
        .find(&transaction.payment_account_id)
        .ok_or("payment account not found")?;
    if operational_account.organization_id != organization_id
        || operational_account.company_id != params.company_id
        || operational_account.archived_at.is_some()
    {
        return Err("payment account is not active in transaction scope".to_string());
    }
    let mut ledger_payment = ctx
        .db
        .account_payment()
        .id()
        .find(&account_payment_id)
        .ok_or("linked ledger payment not found")?;
    if ledger_payment.organization_id != organization_id
        || ledger_payment.company_id != params.company_id
        || ledger_payment.partner_id != transaction.partner_id
        || ledger_payment.partner_type != transaction.partner_type
        || ledger_payment.state != PaymentState::Paid
    {
        return Err("linked ledger payment does not match the posted transaction".to_string());
    }
    let expected_payment_type = match transaction.direction {
        PaymentDirection::Inbound => PaymentType::InBound,
        PaymentDirection::Outbound => PaymentType::OutBound,
    };
    if ledger_payment.payment_type != expected_payment_type {
        return Err("ledger payment direction does not match the transaction".to_string());
    }

    let move_line = ctx
        .db
        .account_move_line()
        .id()
        .find(&params.allocated_move_line_id)
        .ok_or("account move line not found")?;
    if move_line.organization_id != organization_id || move_line.company_id != params.company_id {
        return Err("move line does not match organization and company".to_string());
    }
    let parent_move = ctx
        .db
        .account_move()
        .id()
        .find(&move_line.move_id)
        .ok_or("parent move not found")?;
    if parent_move.organization_id != organization_id
        || parent_move.company_id != params.company_id
        || parent_move.journal_id != move_line.journal_id
        || parent_move.state != AccountMoveState::Posted
    {
        return Err("move line parent is not a posted move in allocation scope".to_string());
    }
    if !matches!(
        parent_move.move_type,
        MoveType::OutInvoice | MoveType::OutRefund | MoveType::InInvoice | MoveType::InRefund
    ) {
        return Err("target move is not an invoice or bill".to_string());
    }
    if parent_move.partner_id != Some(transaction.partner_id)
        || move_line.partner_id != Some(transaction.partner_id)
        || ledger_payment.partner_id != transaction.partner_id
    {
        return Err("payment and target move line must have the same partner".to_string());
    }
    let partner = ctx
        .db
        .contact()
        .id()
        .find(&transaction.partner_id)
        .ok_or("payment partner not found")?;
    if partner.organization_id != organization_id
        || partner
            .company_id
            .is_some_and(|company_id| company_id != params.company_id)
        || partner.deleted_at.is_some()
        || partner.merge_target_id.is_some()
    {
        return Err("payment partner is not active in allocation scope".to_string());
    }
    match transaction.partner_type {
        PartnerType::Customer if !partner.is_customer => {
            return Err("payment partner is not a customer".to_string())
        }
        PartnerType::Supplier if !partner.is_vendor => {
            return Err("payment partner is not a supplier".to_string())
        }
        _ => {}
    }

    let target_account = ctx
        .db
        .account_account()
        .id()
        .find(&move_line.account_id)
        .ok_or("target account not found")?;
    if target_account.organization_id != organization_id
        || target_account.company_id != params.company_id
        || target_account.deprecated
    {
        return Err("target account is not active in allocation scope".to_string());
    }
    let expected_account_type = match transaction.partner_type {
        PartnerType::Customer => AccountTypeInternal::Receivable,
        PartnerType::Supplier => AccountTypeInternal::Payable,
    };
    if target_account.internal_type.as_ref() != Some(&expected_account_type) {
        return Err("target line is not on the required receivable/payable account".to_string());
    }

    let currency = require_currency_by_id(ctx, transaction.currency_id)?;
    if !currency.active
        || params.currency_id != transaction.currency_id
        || ledger_payment.currency_id != transaction.currency_id
        || operational_account.currency_id != transaction.currency_id
        || parent_move.currency_id != transaction.currency_id
        || move_line.currency_id != transaction.currency_id
    {
        return Err(
            "allocation currency does not match payment and target ledger rows".to_string(),
        );
    }

    let write_off_account = match (
        params.write_off_amount > RECONCILIATION_EPSILON,
        params.write_off_account_id,
    ) {
        (true, Some(account_id)) => {
            let account = ctx
                .db
                .account_account()
                .id()
                .find(&account_id)
                .ok_or("write-off account not found")?;
            if account.organization_id != organization_id
                || account.company_id != params.company_id
                || account.deprecated
            {
                return Err("write-off account is not active in allocation scope".to_string());
            }
            let expected_group = match transaction.partner_type {
                PartnerType::Customer => AccountInternalGroup::Expense,
                PartnerType::Supplier => AccountInternalGroup::Income,
            };
            if account.internal_group.as_ref() != Some(&expected_group) {
                return Err("write-off account has an incompatible account role".to_string());
            }
            Some(account)
        }
        (true, None) => {
            return Err("write-off account is required for a nonzero write-off".to_string())
        }
        (false, Some(_)) => {
            return Err("write-off account requires a nonzero write-off".to_string())
        }
        (false, None) => None,
    };

    let existing: Vec<PaymentReconciliation> = ctx
        .db
        .payment_reconciliation()
        .iter()
        .filter(|r| r.payment_transaction_id == params.payment_transaction_id)
        .collect();
    if existing
        .iter()
        .any(|row| row.organization_id != organization_id || row.company_id != params.company_id)
    {
        return Err("existing reconciliation rows do not match transaction scope".to_string());
    }
    if let Some(previous) = existing.iter().find(|row| {
        !row.is_reversal
            && row.allocated_move_line_id == params.allocated_move_line_id
            && !existing.iter().any(|candidate| {
                candidate.is_reversal && candidate.reversed_reconciliation_id == Some(row.id)
            })
    }) {
        if (previous.allocated_amount - params.allocated_amount).abs() <= RECONCILIATION_EPSILON
            && (previous.write_off_amount - params.write_off_amount).abs() <= RECONCILIATION_EPSILON
            && previous.currency_id == params.currency_id
            && previous.write_off_account_id == params.write_off_account_id
        {
            record_result(
                ctx,
                organization_id,
                params.company_id,
                "allocate_payment_transaction",
                params.idempotency_key,
                payload_fingerprint,
                "payment_reconciliation",
                previous.id,
            );
            return Ok(());
        }
        return Err(
            "payment transaction already has an active allocation for this move line".to_string(),
        );
    }
    let already_allocated: f64 = existing.iter().map(|row| row.allocated_amount).sum();
    let available_payment = (transaction.settlement_amount - already_allocated).max(0.0);
    if params.allocated_amount > available_payment + RECONCILIATION_EPSILON {
        return Err("allocation exceeds the available payment amount".to_string());
    }

    let residual_before = move_line.amount_residual.abs();
    let target_reduction = params.allocated_amount + params.write_off_amount;
    validate_pilot_money_amount("allocation plus write-off", target_reduction)?;
    if target_reduction > residual_before + RECONCILIATION_EPSILON {
        return Err("allocation and write-off exceed the target residual".to_string());
    }
    let residual_after = (residual_before - target_reduction).max(0.0);
    let matching_number = format!("PAYMENT-TXN-{}", transaction.id);

    let mut reconciliation = ctx
        .db
        .payment_reconciliation()
        .insert(PaymentReconciliation {
            id: 0,
            organization_id,
            company_id: transaction.company_id,
            payment_transaction_id: transaction.id,
            account_payment_id,
            allocated_move_line_id: move_line.id,
            allocated_amount: params.allocated_amount,
            currency_id: transaction.currency_id,
            residual_before,
            residual_after,
            write_off_amount: params.write_off_amount,
            write_off_account_id: params.write_off_account_id,
            write_off_move_id: None,
            is_reversal: false,
            reversed_reconciliation_id: None,
            created_at: ctx.timestamp,
            created_by: ctx.sender(),
            metadata: params.metadata,
        });

    let payment_move = adjust_payment_clearing_residual(
        ctx,
        &ledger_payment,
        params.allocated_amount,
        false,
        &matching_number,
    )?;
    set_line_residual(ctx, move_line, residual_after, &matching_number);
    recompute_move_residual(ctx, organization_id, parent_move.clone())?;

    if let Some(write_off_account) = write_off_account {
        let write_off_move_id = post_write_off_move(
            ctx,
            &ledger_payment,
            &payment_move,
            &ctx.db
                .account_move_line()
                .id()
                .find(&params.allocated_move_line_id)
                .ok_or("target move line missing after residual update")?,
            write_off_account.id,
            params.write_off_amount,
            reconciliation.id,
        )?;
        reconciliation = ctx
            .db
            .payment_reconciliation()
            .id()
            .update(PaymentReconciliation {
                write_off_move_id: Some(write_off_move_id),
                ..reconciliation
            });
    }

    match parent_move.move_type {
        MoveType::OutInvoice | MoveType::OutRefund => {
            if !ledger_payment
                .reconciled_invoice_ids
                .contains(&parent_move.id)
            {
                ledger_payment.reconciled_invoice_ids.push(parent_move.id);
            }
        }
        MoveType::InInvoice | MoveType::InRefund => {
            if !ledger_payment.reconciled_bill_ids.contains(&parent_move.id) {
                ledger_payment.reconciled_bill_ids.push(parent_move.id);
            }
        }
        _ => return Err("target move is not an invoice or bill".to_string()),
    }
    ctx.db.account_payment().id().update(ledger_payment);

    write_business_audit(
        ctx,
        organization_id,
        "allocate_payment_transaction",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_reconciliation",
            record_id: reconciliation.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "payment_transaction_id": transaction.id,
                    "move_line_id": params.allocated_move_line_id,
                    "residual_before": residual_before,
                    "residual_after": residual_after,
                    "write_off_move_id": reconciliation.write_off_move_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["amount_residual".to_string(), "payment_state".to_string()],
            metadata: None,
        },
    )?;

    record_result(
        ctx,
        organization_id,
        params.company_id,
        "allocate_payment_transaction",
        params.idempotency_key,
        payload_fingerprint,
        "payment_reconciliation",
        reconciliation.id,
    );
    Ok(())
}

// ── Reversal reducers ─────────────────────────────────────────────────────────

fn validate_committed_reversal_replay(
    ctx: &ReducerContext,
    original: &PaymentTransaction,
    params: &ReversePaymentTransactionParams,
) -> Result<(), String> {
    let reversals: Vec<_> = ctx
        .db
        .payment_reversal()
        .reversal_by_original()
        .filter(&original.id)
        .collect();
    let [reversal] = reversals.as_slice() else {
        return Err(format!(
            "reversed payment transaction has {} reversal records",
            reversals.len()
        ));
    };

    let original_account_payment_id = original
        .account_payment_id
        .ok_or("reversed payment transaction has no original ledger payment")?;
    if reversal.organization_id != original.organization_id
        || reversal.company_id != original.company_id
        || reversal.original_transaction_id != original.id
        || reversal.original_account_payment_id != original_account_payment_id
    {
        return Err("reversal record does not match the original payment transaction".to_string());
    }
    if reversal.reason != params.reason || reversal.metadata != params.metadata {
        return Err("reversal retry payload differs from the committed reversal".to_string());
    }

    validate_committed_payment_ledger_effect(ctx, original)?;

    let correcting = ctx
        .db
        .payment_transaction()
        .id()
        .find(&reversal.correcting_transaction_id)
        .ok_or("reversal correcting payment transaction is missing")?;
    let expected_direction = match original.direction {
        PaymentDirection::Inbound => PaymentDirection::Outbound,
        PaymentDirection::Outbound => PaymentDirection::Inbound,
    };
    if correcting.organization_id != original.organization_id
        || correcting.company_id != original.company_id
        || correcting.payment_account_id != original.payment_account_id
        || correcting.direction != expected_direction
        || correcting.partner_type != original.partner_type
        || correcting.partner_id != original.partner_id
        || correcting.currency_id != original.currency_id
        || (correcting.gross_external_amount - original.gross_external_amount).abs()
            > RECONCILIATION_EPSILON
        || (correcting.settlement_amount - original.settlement_amount).abs()
            > RECONCILIATION_EPSILON
        || (correcting.net_account_amount - original.net_account_amount).abs()
            > RECONCILIATION_EPSILON
        || correcting.status != PaymentTransactionStatus::Posted
        || correcting.source_entity.as_deref() != Some("reversal")
        || correcting.source_entity_id != Some(original.id)
        || correcting.account_payment_id != Some(reversal.correcting_account_payment_id)
    {
        return Err("reversal correcting payment transaction is inconsistent".to_string());
    }

    validate_committed_payment_ledger_effect(ctx, &correcting)?;

    // Verify any linked separate fee moves were also reversed exactly once.
    if let Some(link) = parse_posting_link_from_metadata(original.metadata.as_deref())? {
        if link.reversal_separate_fee_move_ids.len() != link.separate_fee_move_ids.len() {
            return Err(
                "reversal separate fee settlement moves are incomplete or inconsistent".to_string(),
            );
        }
        for rev_sep_id in &link.reversal_separate_fee_move_ids {
            let rev_move = ctx
                .db
                .account_move()
                .id()
                .find(rev_sep_id)
                .ok_or("reversal separate fee move is missing")?;
            if rev_move.organization_id != original.organization_id
                || rev_move.company_id != original.company_id
                || rev_move.state != AccountMoveState::Posted
            {
                return Err("reversal separate fee move is not posted in scope".to_string());
            }
        }
    }
    Ok(())
}

/// Reverse a posted payment transaction. Creates a compensating transaction,
/// ledger payment, and reversal record without mutating the original.
#[reducer]
pub fn reverse_payment_transaction(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
    params: ReversePaymentTransactionParams,
) -> Result<(), String> {
    reverse_payment_transaction_impl(ctx, organization_id, transaction_id, params, false)
}

pub fn reverse_payment_transaction_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    transaction_id: u64,
    params: ReversePaymentTransactionParams,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "payment_transaction", "reverse")?;
    let original = ctx
        .db
        .payment_transaction()
        .id()
        .find(&transaction_id)
        .ok_or("Payment transaction not found")?;
    if original.organization_id != organization_id || original.company_id != params.company_id {
        return Err(
            "Payment transaction belongs to a different organization or company".to_string(),
        );
    }
    if original.status == PaymentTransactionStatus::Reversed {
        return validate_committed_reversal_replay(ctx, &original, &params);
    }
    if original.status != PaymentTransactionStatus::Posted {
        return Err("Only posted transactions can be reversed".to_string());
    }
    let original_account_payment_id = original
        .account_payment_id
        .ok_or("Original transaction has no linked ledger payment")?;
    crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
        ctx,
        organization_id,
        original_account_payment_id,
    )?;

    let account = ctx
        .db
        .payment_account()
        .id()
        .find(&original.payment_account_id)
        .ok_or("Payment account not found")?;
    if account.organization_id != organization_id
        || account.company_id != original.company_id
        || account.archived_at.is_some()
    {
        return Err("Payment account is not active in transaction scope".to_string());
    }

    if !skip_approval_check {
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: params.company_id,
                    action: GuardedActionKey::ReversePaymentTransaction,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::ReversePaymentTransaction { transaction_id },
                    idempotency_key: format!("reverse-payment-transaction:{transaction_id}"),
                    correlation_id: format!("payment-transaction:{transaction_id}:reverse"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
    }

    // Exact-once guard: reject if any reversal row already exists for this transaction.
    if ctx
        .db
        .payment_reversal()
        .reversal_by_original()
        .filter(&transaction_id)
        .next()
        .is_some()
    {
        return Err("Payment transaction already has a committed reversal record".to_string());
    }

    // Compensating transaction with inverted direction.
    let correcting_direction = match original.direction {
        PaymentDirection::Inbound => PaymentDirection::Outbound,
        PaymentDirection::Outbound => PaymentDirection::Inbound,
    };

    let correcting = ctx.db.payment_transaction().insert(PaymentTransaction {
        id: 0,
        organization_id,
        company_id: params.company_id,
        payment_account_id: original.payment_account_id,
        direction: correcting_direction,
        partner_type: original.partner_type.clone(),
        partner_id: original.partner_id,
        external_reference: original
            .external_reference
            .clone()
            .map(|r| format!("REV:{}", r)),
        reference_fingerprint: String::new(),
        gross_external_amount: original.gross_external_amount,
        settlement_amount: original.settlement_amount,
        net_account_amount: original.net_account_amount,
        currency_id: original.currency_id,
        occurred_at: ctx.timestamp,
        status: PaymentTransactionStatus::Posted,
        account_payment_id: None,
        source_entity: Some("reversal".to_string()),
        source_entity_id: Some(transaction_id),
        evidence_document_ids: vec![],
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        created_by: ctx.sender(),
        updated_by: ctx.sender(),
        voided_at: None,
        metadata: params.metadata.clone(),
    });

    let (correcting_account_payment_id, rev_collection_move_id, rev_sep_fee_move_ids) =
        post_reversal_ledger_payment(
            ctx,
            organization_id,
            params.company_id,
            &account,
            &original,
            &correcting,
            original_account_payment_id,
        )?;

    ctx.db
        .payment_transaction()
        .id()
        .update(PaymentTransaction {
            account_payment_id: Some(correcting_account_payment_id),
            ..correcting
        });

    reverse_payment_allocations(ctx, &original, original_account_payment_id)?;

    let updated_original_metadata =
        if let Some(mut link) = parse_posting_link_from_metadata(original.metadata.as_deref())? {
            link.reversal_collection_move_id = Some(rev_collection_move_id);
            link.reversal_separate_fee_move_ids = rev_sep_fee_move_ids;
            Some(merge_json_metadata(
                original.metadata.as_deref(),
                PAYMENT_FEE_POSTING_META_KEY,
                serde_json::to_value(&link)
                    .map_err(|_| "failed to serialize reversal fee link".to_string())?,
            )?)
        } else {
            original.metadata.clone()
        };

    // Mark original as reversed.
    ctx.db
        .payment_transaction()
        .id()
        .update(PaymentTransaction {
            status: PaymentTransactionStatus::Reversed,
            metadata: updated_original_metadata,
            updated_at: ctx.timestamp,
            updated_by: ctx.sender(),
            ..original
        });

    let reversal = ctx.db.payment_reversal().insert(PaymentReversal {
        id: 0,
        organization_id,
        company_id: params.company_id,
        original_transaction_id: transaction_id,
        original_account_payment_id,
        correcting_transaction_id: correcting.id,
        correcting_account_payment_id,
        reason: params.reason,
        created_at: ctx.timestamp,
        created_by: ctx.sender(),
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "reverse_payment_transaction",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "payment_reversal",
            record_id: reversal.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}
