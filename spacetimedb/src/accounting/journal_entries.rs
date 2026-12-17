use crate::core::business_changes::write_business_audit;
/// Journal Entries — AccountMove, AccountMoveLine
///
/// # 7.2 Journal Entries
///
/// Tables for accounting journal entries and move lines.
use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use spacetimedb::{Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::budgeting::{
    budget_post, crossovered_budget, crossovered_budget_lines, CrossoveredBudget,
    CrossoveredBudgetLines,
};
use crate::accounting::chart_of_accounts::{
    account_account, account_account_type, account_journal, AccountAccount,
};
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::accounting::idempotency::{record_result, replayed_result};
use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};
use crate::accounting::relations::{
    require_active_account, require_active_currency_id, require_active_journal, require_active_tax,
    require_contact_in_scope, require_explicit_company_id,
};
use crate::accounting::tax_management::{account_tax, account_tax_group};
use crate::core::audit::audit_log;
use crate::core::business_changes::{capture_business_change, BusinessChangeInput};
use crate::core::organization::{company, require_company_in_organization};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::crm::contacts::contact;
use crate::helpers::{calculate_tax, check_permission, next_doc_number, AuditLogParams};
use crate::inventory::product::product;
use crate::inventory::stock::stock_quant;
use crate::projects::milestones::{project_milestone, ProjectMilestone};
use crate::projects::project_accounting::refresh_project_margin_for_projects;
use crate::projects::projects::project_project;
use crate::projects::timesheets::{
    ensure_timesheet_fx_snapshot, project_timesheet, ProjectTimesheet,
};
use crate::purchasing::purchase_orders::{
    purchase_order, purchase_order_line, validate_three_way_match_po_lines,
};
use crate::sales::sales_core::{sale_order, sale_order_line, SaleOrderLine};
use crate::types::{
    AccountMoveState, AccountTypeInternal, BudgetState, InvoiceStatus, LineInvoiceStatus, MoveType,
    PaymentState, TaxTypeUse,
};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::{
    request_guarded_action, GuardedActionGateOutcome, RequestGuardedActionParams,
};

// ── Tables ───────────────────────────────────────────────────────────────────

#[spacetimedb::table(
    accessor = account_move,
    public,
    index(accessor = account_move_by_org, btree(columns = [organization_id])),
    index(accessor = move_by_company, btree(columns = [company_id])),
    index(accessor = move_by_journal, btree(columns = [journal_id])),
    index(accessor = move_by_partner, btree(columns = [partner_id])),
    index(accessor = move_by_state, btree(columns = [state])),
    index(accessor = move_by_date, btree(columns = [date])),
    index(accessor = move_by_name, btree(columns = [name]))
)]
#[derive(Clone)]
pub struct AccountMove {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// Tenant isolation — always required
    pub organization_id: u64,
    pub name: String,
    pub ref_: Option<String>,
    pub move_type: MoveType,
    pub auto_post: bool,
    pub state: AccountMoveState,
    pub date: Timestamp,
    pub invoice_date: Option<Timestamp>,
    pub invoice_date_due: Option<Timestamp>,
    pub invoice_payment_term_id: Option<u64>,
    pub invoice_origin: Option<String>,
    pub invoice_partner_display_name: Option<String>,
    pub invoice_cash_rounding_id: Option<u64>,
    pub payment_reference: Option<String>,
    pub partner_shipping_id: Option<u64>,
    pub sale_order_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub commercial_partner_id: Option<u64>,
    pub partner_bank_id: Option<u64>,
    pub fiscal_position_id: Option<u64>,
    pub invoice_user_id: Option<Identity>,
    pub invoice_incoterm_id: Option<u64>,
    pub incoterm_location: Option<String>,
    pub campaign_id: Option<u64>,
    pub source_id: Option<u64>,
    pub medium_id: Option<u64>,
    pub company_id: u64,
    pub journal_id: u64,
    pub currency_id: u64,
    pub company_currency_id: u64,
    pub amount_untaxed: f64,
    pub amount_tax: f64,
    pub amount_total: f64,
    pub amount_residual: f64,
    pub amount_untaxed_signed: f64,
    pub amount_tax_signed: f64,
    pub amount_total_signed: f64,
    pub amount_total_in_currency_signed: f64,
    pub amount_residual_signed: f64,
    pub to_check: bool,
    pub posted_before: bool,
    pub is_storno: bool,
    pub is_move_sent: bool,
    pub secure_sequence_number: Option<u64>,
    pub invoice_has_outstanding: bool,
    pub payment_state: PaymentState,
    pub restrict_mode_hash_table: bool,
    pub create_uid: Option<Identity>,
    pub create_date: Option<Timestamp>,
    pub write_uid: Option<Identity>,
    pub write_date: Option<Timestamp>,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = account_move_line,
    public,
    index(accessor = account_move_line_by_org, btree(columns = [organization_id])),
    index(accessor = move_line_by_move, btree(columns = [move_id])),
    index(accessor = move_line_by_account, btree(columns = [account_id])),
    index(accessor = move_line_by_partner, btree(columns = [partner_id])),
    index(accessor = move_line_by_date, btree(columns = [date]))
)]
#[derive(Clone)]
pub struct AccountMoveLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// Tenant isolation — always required
    pub organization_id: u64,
    pub move_id: u64,
    pub move_name: Option<String>,
    pub date: Timestamp,
    pub ref_: Option<String>,
    pub parent_state: AccountMoveState,
    pub journal_id: u64,
    pub company_id: u64,
    pub company_currency_id: u64,
    pub sequence: u32,
    pub name: String,
    pub quantity: f64,
    pub price_unit: f64,
    pub price: f64,
    pub price_subtotal: f64,
    pub price_total: f64,
    pub discount: f64,
    pub balance: f64,
    pub currency_id: u64,
    pub amount_currency: f64,
    pub amount_residual: f64,
    pub amount_residual_currency: f64,
    pub debit: f64,
    pub credit: f64,
    pub debit_currency: f64,
    pub credit_currency: f64,
    pub tax_base_amount: f64,
    pub account_id: u64,
    pub account_internal_type: Option<String>,
    pub account_internal_group: Option<String>,
    pub account_root_id: Option<u64>,
    pub group_tax_id: Option<u64>,
    pub tax_line_id: Option<u64>,
    pub tax_group_id: Option<u64>,
    pub tax_ids: Vec<u64>,
    pub tax_repartition_line_id: Option<u64>,
    pub tax_audit: Option<String>,
    pub partner_id: Option<u64>,
    pub commercial_partner_id: Option<u64>,
    pub reconcile_model_id: Option<u64>,
    pub payment_id: Option<u64>,
    pub statement_line_id: Option<u64>,
    pub currency_id_field: Option<u64>,
    pub blocked: bool,
    pub matching_number: Option<String>,
    pub matching_label: Option<String>,
    pub is_matching: bool,
    pub expected_pay_date: Option<Timestamp>,
    pub expected_pay_date_currency_id: Option<u64>,
    pub expected_pay_date_amount: f64,
    pub expected_pay_date_residual: f64,
    pub display_type: Option<String>,
    pub is_downpayment: bool,
    pub exclude_from_invoice_tab: bool,
    pub analytic_account_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
    pub product_id: Option<u64>,
    pub product_uom_id: Option<u64>,
    pub product_category_id: Option<u64>,
    pub cogs_amount: f64,
    pub create_uid: Option<Identity>,
    pub create_date: Option<Timestamp>,
    pub write_uid: Option<Identity>,
    pub write_date: Option<Timestamp>,
    pub metadata: Option<String>,
}

// ── Input Params ─────────────────────────────────────────────────────────────

/// Parameters for creating a new journal entry (account move).
/// All user-settable fields are required; system-managed fields
/// (state, payment_state, amounts, posted_before) are initialized by the reducer.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateAccountMoveParams {
    pub idempotency_key: String,
    /// Legal entity; default company for the org when omitted.
    pub company_id: Option<u64>,
    pub journal_id: u64,
    pub move_type: MoveType,
    pub date: Timestamp,
    /// Pre-set name; leave empty to auto-generate on post.
    pub name: String,
    pub ref_: Option<String>,
    pub auto_post: bool,
    pub to_check: bool,
    pub is_storno: bool,
    pub partner_id: Option<u64>,
    pub partner_bank_id: Option<u64>,
    pub fiscal_position_id: Option<u64>,
    pub invoice_date: Option<Timestamp>,
    pub invoice_date_due: Option<Timestamp>,
    pub invoice_payment_term_id: Option<u64>,
    pub payment_reference: Option<String>,
    pub invoice_origin: Option<String>,
    pub invoice_partner_display_name: Option<String>,
    pub invoice_cash_rounding_id: Option<u64>,
    pub partner_shipping_id: Option<u64>,
    pub sale_order_id: Option<u64>,
    pub invoice_incoterm_id: Option<u64>,
    pub incoterm_location: Option<String>,
    pub campaign_id: Option<u64>,
    pub source_id: Option<u64>,
    pub medium_id: Option<u64>,
    pub secure_sequence_number: Option<u64>,
    pub metadata: Option<String>,
}

/// Parameters for adding a move line to a draft journal entry.
/// System-derived fields (move_name, date, parent_state, journal_id, company_id,
/// company_currency_id, currency_id_field, balance, amount_currency, amount_residual,
/// debit_currency, credit_currency, price, price_subtotal, price_total,
/// tax_base_amount, account_internal_type/group/root, commercial_partner_id,
/// is_matching, cogs_amount) are computed by the reducer.
#[derive(SpacetimeType, Clone, Debug)]
pub struct AddAccountMoveLineParams {
    pub account_id: u64,
    pub name: String,
    pub debit: f64,
    pub credit: f64,
    pub sequence: u32,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub tax_ids: Vec<u64>,
    pub partner_id: Option<u64>,
    pub product_id: Option<u64>,
    pub product_uom_id: Option<u64>,
    pub product_category_id: Option<u64>,
    pub analytic_account_id: Option<u64>,
    pub analytic_tag_ids: Vec<u64>,
    pub display_type: Option<String>,
    pub is_downpayment: bool,
    pub exclude_from_invoice_tab: bool,
    pub blocked: bool,
    pub group_tax_id: Option<u64>,
    pub tax_line_id: Option<u64>,
    pub tax_group_id: Option<u64>,
    pub tax_repartition_line_id: Option<u64>,
    pub tax_audit: Option<String>,
    pub reconcile_model_id: Option<u64>,
    pub payment_id: Option<u64>,
    pub statement_line_id: Option<u64>,
    pub matching_number: Option<String>,
    pub matching_label: Option<String>,
    pub expected_pay_date: Option<Timestamp>,
    pub expected_pay_date_currency_id: Option<u64>,
    pub expected_pay_date_amount: f64,
    pub expected_pay_date_residual: f64,
    pub metadata: Option<String>,
}

/// One commercial line for an atomic manually entered customer invoice or vendor bill.
#[derive(SpacetimeType, Clone, Debug)]
pub struct ManualInvoiceLineParams {
    pub account_id: u64,
    pub name: String,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub tax_ids: Vec<u64>,
}

/// Create one complete draft invoice in a single transaction. The reducer derives all
/// debits, credits, tax lines, totals, and residuals from these commercial inputs.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateManualInvoiceParams {
    pub idempotency_key: String,
    pub company_id: u64,
    pub journal_id: u64,
    pub move_type: MoveType,
    pub currency_id: u64,
    pub partner_id: u64,
    pub counterpart_account_id: u64,
    pub date: Timestamp,
    pub invoice_date: Timestamp,
    pub invoice_date_due: Option<Timestamp>,
    pub ref_: Option<String>,
    pub lines: Vec<ManualInvoiceLineParams>,
    pub metadata: Option<String>,
}

/// Parameters for creating a customer invoice from a confirmed sale order.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateInvoiceFromSaleOrderParams {
    pub journal_id: u64,
    pub default_income_account_id: u64,
    pub receivable_line: AddAccountMoveLineParams,
    pub income_line: AddAccountMoveLineParams,
    /// User-entered invoice narration; falls back to the sale order's `note` when omitted.
    pub metadata: Option<String>,
}

/// Parameters for creating a customer credit note (OutRefund) from a posted invoice.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateCreditNoteParams {
    /// Invoice line ids to credit; empty means full reversal of all lines on the invoice.
    pub line_ids: Vec<u64>,
    /// Optional correction reason stored on the credit note metadata.
    pub reason: Option<String>,
}

/// Parameters for creating a vendor bill from a confirmed purchase order.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateBillFromPurchaseOrderParams {
    pub journal_id: u64,
    pub default_expense_account_id: u64,
    pub invoice_date: Timestamp,
    pub expense_line: AddAccountMoveLineParams,
    pub payable_line: AddAccountMoveLineParams,
    /// User-entered bill narration; falls back to the PO's `notes` when omitted.
    pub metadata: Option<String>,
}

/// Parameters for updating an existing draft move line.
/// `None` means "no change"; `Some(None)` clears a nullable field.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateAccountMoveLineParams {
    /// Economic correction: optional replacements with mandatory reviewed values.
    pub quantity: Option<f64>,
    pub price_unit: Option<f64>,
    pub expected_quantity: Option<f64>,
    pub expected_price_unit: Option<f64>,
    pub company_id: Option<u64>,
    pub name: Option<String>,
    pub debit: Option<f64>,
    pub credit: Option<f64>,
    pub partner_id: Option<Option<u64>>,
    pub analytic_account_id: Option<Option<u64>>,
    pub metadata: Option<Option<String>>,
}

/// Parameters for the `bill_timesheets` workflow action.
/// Creates a draft OutInvoice for a set of validated, billable timesheets.
#[derive(SpacetimeType, Clone, Debug)]
pub struct BillTimesheetsParams {
    pub company_id: Option<u64>,
    pub timesheet_ids: Vec<u64>,
    pub journal_id: u64,
    pub income_account_id: u64,
    pub partner_id: u64,
    pub invoice_date: Option<Timestamp>,
    /// Sale tax IDs for services invoice lines. When empty, the first active
    /// company Sale tax (e.g. country-pack GST/VAT) is applied if present.
    pub tax_ids: Vec<u64>,
    pub fiscal_position_id: Option<u64>,
}

/// Parameters for fixed-fee / milestone AR billing (extends same OutInvoice path).
#[derive(SpacetimeType, Clone, Debug)]
pub struct BillProjectMilestoneParams {
    /// Override amount; when None uses milestone.bill_amount × percent_complete/100.
    pub amount: Option<f64>,
    pub percent_complete: Option<f64>,
    pub journal_id: u64,
    pub income_account_id: u64,
    pub partner_id: Option<u64>,
    pub invoice_date: Option<Timestamp>,
    pub tax_ids: Vec<u64>,
    pub fiscal_position_id: Option<u64>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct DeleteAccountMoveLineParams {
    pub company_id: Option<u64>,
}

// ── Accounting helpers and invoice posting ───────────────────────────────────

fn load_active_journal_in_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    journal_id: u64,
) -> Result<crate::accounting::chart_of_accounts::AccountJournal, String> {
    let journal = ctx
        .db
        .account_journal()
        .id()
        .find(&journal_id)
        .ok_or("journal not found")?;
    if journal.organization_id != organization_id || journal.company_id != company_id {
        return Err("journal does not match the organization and company".to_string());
    }
    if !journal.active {
        return Err("journal is inactive".to_string());
    }
    Ok(journal)
}

fn load_account_move_in_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<AccountMove, String> {
    let move_record = ctx
        .db
        .account_move()
        .id()
        .find(&move_id)
        .ok_or("move not found")?;
    if move_record.organization_id != organization_id {
        return Err("move does not belong to this organization".to_string());
    }
    require_company_in_organization(ctx, organization_id, move_record.company_id)?;
    load_active_journal_in_scope(
        ctx,
        organization_id,
        move_record.company_id,
        move_record.journal_id,
    )?;
    Ok(move_record)
}

fn load_move_lines_in_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    move_record: &AccountMove,
) -> Result<Vec<AccountMoveLine>, String> {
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
        return Err(
            "move lines do not match the move organization, company, and journal".to_string(),
        );
    }
    Ok(lines)
}

fn compute_invoice_totals_internal(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    let mut move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    if lines.is_empty() {
        return Err("Cannot compute totals for a move without lines".to_string());
    }

    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let mut amount_total = 0.0f64;
    let mut amount_residual = 0.0f64;
    let mut untaxed_ledger = 0.0f64;
    let mut tax_ledger = 0.0f64;
    let mut total_ledger = 0.0f64;
    let mut residual_ledger = 0.0f64;

    for line in lines {
        let is_counterpart =
            is_receivable_or_payable_line_type(line.account_internal_type.as_deref());
        if is_counterpart {
            // The AR/AP balance is the invoice face value. Summing every debit and credit would
            // count the balanced invoice twice and make a wholly unpaid invoice look partially
            // paid as soon as it is posted.
            amount_total += line.amount_currency.abs();
            amount_residual += line.amount_residual_currency.abs();
            total_ledger += line.balance.abs();
            residual_ledger += line.amount_residual.abs();
            continue;
        }

        if line.tax_line_id.is_some() || line.tax_group_id.is_some() {
            amount_tax += line.price_total.abs();
            tax_ledger += line.balance.abs();
        } else if !line.exclude_from_invoice_tab {
            amount_untaxed += line.price_subtotal.abs();
            untaxed_ledger += line.balance.abs();
        }
    }

    move_record.amount_untaxed = amount_untaxed;
    move_record.amount_tax = amount_tax;
    move_record.amount_total = if amount_total > 0.0 {
        amount_total
    } else {
        amount_untaxed + amount_tax
    };
    move_record.amount_residual = amount_residual;
    move_record.amount_untaxed_signed = untaxed_ledger;
    move_record.amount_tax_signed = tax_ledger;
    move_record.amount_total_signed = if total_ledger > 0.0 {
        total_ledger
    } else {
        untaxed_ledger + tax_ledger
    };
    move_record.amount_total_in_currency_signed = move_record.amount_total;
    move_record.amount_residual_signed = residual_ledger;
    move_record.write_uid = Some(ctx.sender());
    move_record.write_date = Some(ctx.timestamp);

    ctx.db.account_move().id().update(move_record);
    Ok(())
}

fn compute_weighted_average_cost(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    required_qty: f64,
) -> f64 {
    if required_qty <= 0.0 {
        return 0.0;
    }

    let mut total_qty = 0.0f64;
    let mut total_value = 0.0f64;

    for quant in ctx.db.stock_quant().quant_by_product().filter(&product_id) {
        if quant.organization_id != organization_id || quant.company_id != company_id {
            continue;
        }
        if quant.quantity <= 0.0 {
            continue;
        }

        total_qty += quant.quantity;
        total_value += quant.value;
    }

    if total_qty <= 0.0 {
        0.0
    } else {
        (total_value / total_qty) * required_qty
    }
}

fn compute_fifo_cost(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    required_qty: f64,
) -> f64 {
    if required_qty <= 0.0 {
        return 0.0;
    }

    let mut quants: Vec<_> = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id && q.company_id == company_id && q.quantity > 0.0
        })
        .collect();

    quants.sort_by_key(|q| q.in_date);

    let mut remaining = required_qty;
    let mut total_cost = 0.0f64;

    for quant in quants {
        if remaining <= 0.0 {
            break;
        }

        let take_qty = remaining.min(quant.quantity);
        let unit_cost = if quant.quantity.abs() > f64::EPSILON {
            quant.value / quant.quantity
        } else {
            quant.cost
        };

        total_cost += take_qty * unit_cost;
        remaining -= take_qty;
    }

    total_cost
}

fn compute_lifo_cost(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    product_id: u64,
    required_qty: f64,
) -> f64 {
    if required_qty <= 0.0 {
        return 0.0;
    }

    let mut quants: Vec<_> = ctx
        .db
        .stock_quant()
        .quant_by_product()
        .filter(&product_id)
        .filter(|q| {
            q.organization_id == organization_id && q.company_id == company_id && q.quantity > 0.0
        })
        .collect();

    quants.sort_by_key(|q| q.in_date);
    quants.reverse();

    let mut remaining = required_qty;
    let mut total_cost = 0.0f64;

    for quant in quants {
        if remaining <= 0.0 {
            break;
        }

        let take_qty = remaining.min(quant.quantity);
        let unit_cost = if quant.quantity.abs() > f64::EPSILON {
            quant.value / quant.quantity
        } else {
            quant.cost
        };

        total_cost += take_qty * unit_cost;
        remaining -= take_qty;
    }

    total_cost
}

fn resolve_cost_for_line(
    ctx: &ReducerContext,
    line: &AccountMoveLine,
    organization_id: u64,
    company_id: u64,
) -> f64 {
    let product_id = match line.product_id {
        Some(id) => id,
        None => return 0.0,
    };

    let product = match ctx.db.product().id().find(&product_id) {
        Some(p) => p,
        None => return 0.0,
    };

    match product.cost_method.as_str() {
        "fifo" => compute_fifo_cost(ctx, organization_id, company_id, product_id, line.quantity),
        "lifo" => compute_lifo_cost(ctx, organization_id, company_id, product_id, line.quantity),
        "average" | "weighted_average" => compute_weighted_average_cost(
            ctx,
            organization_id,
            company_id,
            product_id,
            line.quantity,
        ),
        _ => line.quantity * product.standard_price,
    }
}

fn post_cogs_entries(
    ctx: &ReducerContext,
    organization_id: u64,
    move_record: &AccountMove,
    cogs_account_id: u64,
    inventory_account_id: u64,
) -> Result<(), String> {
    for account_id in [cogs_account_id, inventory_account_id] {
        let account = ctx
            .db
            .account_account()
            .id()
            .find(&account_id)
            .ok_or("COGS account not found")?;
        if account.organization_id != organization_id
            || account.company_id != move_record.company_id
        {
            return Err(
                "COGS account does not match the move organization and company".to_string(),
            );
        }
        if account.deprecated {
            return Err("COGS account is deprecated".to_string());
        }
    }

    let lines = load_move_lines_in_scope(ctx, organization_id, move_record)?;

    let mut sequence: u32 = lines.iter().map(|l| l.sequence).max().unwrap_or(0) + 1;
    let mut total_cogs = 0.0f64;

    for line in lines {
        let cost = resolve_cost_for_line(ctx, &line, organization_id, move_record.company_id);
        if cost <= 0.0 {
            continue;
        }

        total_cogs += cost;

        ctx.db.account_move_line().id().update(AccountMoveLine {
            cogs_amount: cost,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }

    if total_cogs <= 0.0 {
        return Ok(());
    }

    let cogs_line = AccountMoveLine {
        id: 0,
        organization_id: move_record.organization_id,
        move_id: move_record.id,
        move_name: Some(move_record.name.clone()),
        date: move_record.date,
        ref_: move_record.ref_.clone(),
        parent_state: move_record.state.clone(),
        journal_id: move_record.journal_id,
        company_id: move_record.company_id,
        company_currency_id: move_record.company_currency_id,
        sequence,
        name: "Cost of Goods Sold".to_string(),
        quantity: 1.0,
        price_unit: total_cogs,
        price: total_cogs,
        price_subtotal: total_cogs,
        price_total: total_cogs,
        discount: 0.0,
        balance: total_cogs,
        currency_id: move_record.currency_id,
        amount_currency: total_cogs,
        amount_residual: 0.0,
        amount_residual_currency: 0.0,
        debit: total_cogs,
        credit: 0.0,
        debit_currency: total_cogs,
        credit_currency: 0.0,
        tax_base_amount: 0.0,
        account_id: cogs_account_id,
        account_internal_type: Some("Expense".to_string()),
        account_internal_group: Some("Expense".to_string()),
        account_root_id: None,
        group_tax_id: None,
        tax_line_id: None,
        tax_group_id: None,
        tax_ids: vec![],
        tax_repartition_line_id: None,
        tax_audit: None,
        partner_id: move_record.partner_id,
        commercial_partner_id: move_record.commercial_partner_id,
        reconcile_model_id: None,
        payment_id: None,
        statement_line_id: None,
        currency_id_field: Some(move_record.currency_id),
        blocked: false,
        matching_number: None,
        matching_label: None,
        is_matching: false,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab: true,
        analytic_account_id: None,
        analytic_tag_ids: vec![],
        product_id: None,
        product_uom_id: None,
        product_category_id: None,
        cogs_amount: total_cogs,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"auto_generated\":\"cogs_debit\"}".to_string()),
    };
    ctx.db.account_move_line().insert(cogs_line);

    sequence += 1;

    let inventory_line = AccountMoveLine {
        id: 0,
        organization_id: move_record.organization_id,
        move_id: move_record.id,
        move_name: Some(move_record.name.clone()),
        date: move_record.date,
        ref_: move_record.ref_.clone(),
        parent_state: move_record.state.clone(),
        journal_id: move_record.journal_id,
        company_id: move_record.company_id,
        company_currency_id: move_record.company_currency_id,
        sequence,
        name: "Inventory Valuation".to_string(),
        quantity: 1.0,
        price_unit: total_cogs,
        price: total_cogs,
        price_subtotal: total_cogs,
        price_total: total_cogs,
        discount: 0.0,
        balance: -total_cogs,
        currency_id: move_record.currency_id,
        amount_currency: -total_cogs,
        amount_residual: 0.0,
        amount_residual_currency: 0.0,
        debit: 0.0,
        credit: total_cogs,
        debit_currency: 0.0,
        credit_currency: total_cogs,
        tax_base_amount: 0.0,
        account_id: inventory_account_id,
        account_internal_type: Some("Asset".to_string()),
        account_internal_group: Some("Asset".to_string()),
        account_root_id: None,
        group_tax_id: None,
        tax_line_id: None,
        tax_group_id: None,
        tax_ids: vec![],
        tax_repartition_line_id: None,
        tax_audit: None,
        partner_id: move_record.partner_id,
        commercial_partner_id: move_record.commercial_partner_id,
        reconcile_model_id: None,
        payment_id: None,
        statement_line_id: None,
        currency_id_field: Some(move_record.currency_id),
        blocked: false,
        matching_number: None,
        matching_label: None,
        is_matching: false,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab: true,
        analytic_account_id: None,
        analytic_tag_ids: vec![],
        product_id: None,
        product_uom_id: None,
        product_category_id: None,
        cogs_amount: total_cogs,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: Some("{\"auto_generated\":\"cogs_credit\"}".to_string()),
    };
    ctx.db.account_move_line().insert(inventory_line);

    Ok(())
}

// ── Reducers ─────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn compute_invoice_totals(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    match move_record.move_type {
        MoveType::OutInvoice | MoveType::InInvoice | MoveType::OutRefund | MoveType::InRefund => {}
        _ => {
            return Err("compute_invoice_totals is only valid for invoice/refund moves".to_string())
        }
    }

    compute_invoice_totals_internal(ctx, organization_id, move_id)?;

    write_business_audit(
        ctx,
        organization_id,
        "compute_invoice_totals",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "COMPUTE_TOTALS",
            old_values: None,
            new_values: None,
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Mark all lines on a draft move as posted, re-loading each row by primary key so
/// stale index snapshots cannot trigger WASM update panics.
fn mark_move_lines_posted(ctx: &ReducerContext, move_id: u64, name: &str) -> Result<(), String> {
    let line_ids: Vec<u64> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .map(|l| l.id)
        .collect();

    if line_ids.is_empty() {
        return Err("Cannot post a move without lines".to_string());
    }

    for line_id in line_ids {
        if line_id == 0 {
            return Err("Encountered move line with invalid id 0".to_string());
        }
        let line = ctx
            .db
            .account_move_line()
            .id()
            .find(&line_id)
            .ok_or_else(|| format!("Move line {line_id} not found before post"))?;
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Posted,
            move_name: Some(name.to_string()),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }

    Ok(())
}

/// PO-owned relations are authority; origin is only a consistency label.
/// Legacy bills without exact line provenance must be repaired from evidence, not guessed.
fn validate_in_invoice_three_way_match(
    ctx: &ReducerContext,
    move_record: &AccountMove,
    move_id: u64,
) -> Result<(), String> {
    // Scan all owners, including other tenants: a foreign or duplicate owner
    // must not disappear merely because the current-company read is scoped.
    let bill_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .collect();
    for ml in &bill_lines {
        if ml.organization_id != move_record.organization_id
            || ml.company_id != move_record.company_id
        {
            return Err(
                "strict PO provenance failed: bill line has inconsistent scope or parent".into(),
            );
        }
        if !ml.quantity.is_finite() || !ml.price_unit.is_finite() {
            return Err(format!(
                "strict PO provenance failed: bill line {} has nonfinite quantity or price",
                ml.id
            ));
        }
    }
    let mut source_po = None;
    for po in ctx.db.purchase_order().iter() {
        let occurrences = po.invoice_ids.iter().filter(|&&id| id == move_id).count();
        if occurrences == 0 {
            continue;
        }
        if occurrences != 1 || source_po.is_some() {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} has multiple or duplicate PO owners"
            ));
        }
        if po.organization_id != move_record.organization_id
            || po.company_id != move_record.company_id
        {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} PO owner is outside bill scope"
            ));
        }
        source_po = Some(po);
    }

    let Some(po) = source_po else {
        if ctx.db.purchase_order_line().iter().any(|source| {
            source
                .invoice_lines
                .iter()
                .any(|id| bill_lines.iter().any(|line| line.id == *id))
        }) {
            return Err(format!("strict PO provenance failed: bill {move_id} has source membership without canonical PO ownership"));
        }
        if move_record.invoice_origin.as_deref().is_some_and(|origin| {
            origin
                .strip_prefix("PO")
                .and_then(|id| id.parse::<u64>().ok())
                .is_some_and(|id| origin == format!("PO{id}"))
        }) {
            return Err(format!("strict PO provenance failed: bill {move_id} asserts PO origin without canonical PO ownership"));
        }
        return Ok(()); // Legitimate manual, non-PO vendor invoice.
    };
    let po_id = po.id;
    if move_record.partner_id != Some(po.partner_id) {
        return Err(format!(
            "strict PO provenance failed: bill {move_id} partner disagrees with PO {po_id}"
        ));
    }
    for ml in &bill_lines {
        if (ml.product_id.is_some()
            || ctx
                .db
                .account_account()
                .id()
                .find(&ml.account_id)
                .is_some_and(|account| account.internal_type == Some(AccountTypeInternal::Payable)))
            && ml.partner_id != Some(po.partner_id)
        {
            return Err(format!(
                "strict PO provenance failed: bill line {} partner disagrees with PO {po_id}",
                ml.id
            ));
        }
    }
    if let Some(origin) = move_record.invoice_origin.as_deref() {
        if origin != format!("PO{po_id}") {
            return Err(format!(
                "strict PO provenance failed: bill {move_id} origin disagrees with PO {po_id}"
            ));
        }
    }

    let po_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&po_id)
        .collect();

    if po_lines.is_empty() {
        return Err(format!(
            "strict PO provenance failed: PO {po_id} has no source lines"
        ));
    }
    for line in &po_lines {
        if line.organization_id != po.organization_id
            || line.company_id != po.company_id
            || line.order_id != po_id
            || line.partner_id != po.partner_id
            || line.currency_id != po.currency_id
        {
            return Err(
                "strict PO provenance failed: PO line has inconsistent scope or parent".into(),
            );
        }
        if !line.qty_received.is_finite()
            || !line.qty_invoiced.is_finite()
            || !line.price_unit.is_finite()
        {
            return Err(format!(
                "strict PO provenance failed: PO line {} has nonfinite quantity or price",
                line.id
            ));
        }
    }

    // Reverse edges must survive deletion/rebalancing, not just forward lookup.
    let mut current_memberships = std::collections::BTreeSet::new();
    for source in &po_lines {
        for &id in &source.invoice_lines {
            let occurrences = ctx
                .db
                .purchase_order_line()
                .iter()
                .map(|line| {
                    line.invoice_lines
                        .iter()
                        .filter(|&&member| member == id)
                        .count()
                })
                .sum::<usize>();
            if occurrences != 1 {
                return Err(
                    "strict PO provenance failed: multiple or duplicate source memberships".into(),
                );
            }
            let referenced = ctx
                .db
                .account_move_line()
                .id()
                .find(&id)
                .ok_or("strict PO provenance failed: dangling source invoice membership")?;
            if referenced.organization_id != po.organization_id
                || referenced.company_id != po.company_id
                || po
                    .invoice_ids
                    .iter()
                    .filter(|&&bill| bill == referenced.move_id)
                    .count()
                    != 1
            {
                return Err("strict PO provenance failed: source invoice membership has inconsistent scope or parent".into());
            }
            let parent =
                ctx.db.account_move().id().find(&referenced.move_id).ok_or(
                    "strict PO provenance failed: source invoice membership parent missing",
                )?;
            if parent.organization_id != po.organization_id || parent.company_id != po.company_id {
                return Err("strict PO provenance failed: source invoice membership has inconsistent scope or parent".into());
            }
            if referenced.product_id != Some(source.product_id) {
                return Err(format!(
                    "strict PO provenance failed: product disagrees with source PO line {}",
                    source.id
                ));
            }
            if !referenced.quantity.is_finite() || !referenced.price_unit.is_finite() {
                return Err("strict PO provenance failed: source invoice membership has nonfinite quantity or price".into());
            }
            if referenced.move_id == move_id {
                current_memberships.insert(id);
            }
        }
    }

    let tolerance = crate::purchasing::purchase_orders::qty_match_tolerance_for_order(&po);
    let price_tol = crate::purchasing::purchase_orders::price_match_tolerance_for_order(&po);
    validate_three_way_match_po_lines(&po_lines, tolerance)?;

    for ml in &bill_lines {
        if ml.organization_id != move_record.organization_id
            || ml.company_id != move_record.company_id
            || ml.move_id != move_id
        {
            return Err(
                "strict PO provenance failed: bill line has inconsistent scope or parent".into(),
            );
        }
        let Some(product_id) = ml.product_id else {
            continue; // Payable and tax lines retain their Accounting owners.
        };
        let mut source_line = None;
        for line in ctx.db.purchase_order_line().iter() {
            let occurrences = line.invoice_lines.iter().filter(|&&id| id == ml.id).count();
            if occurrences == 0 {
                continue;
            }
            if occurrences != 1 || source_line.is_some() {
                return Err(format!("strict PO provenance failed: bill line {} has multiple or duplicate source memberships", ml.id));
            }
            if line.order_id != po_id
                || line.organization_id != po.organization_id
                || line.company_id != po.company_id
                || line.partner_id != po.partner_id
                || line.currency_id != po.currency_id
            {
                return Err(format!("strict PO provenance failed: bill line {} source has inconsistent scope or parent", ml.id));
            }
            source_line = Some(line);
        }
        let po_line = source_line.ok_or_else(|| {
            format!(
                "strict PO provenance failed: bill line {} has no exact source PO line membership",
                ml.id
            )
        })?;
        if po_line.product_id != product_id {
            return Err(format!("strict PO provenance failed: bill line {} product disagrees with source PO line {}", ml.id, po_line.id));
        };
        if ml.quantity > po_line.qty_received + tolerance {
            return Err(format!(
                "three-way match failed: line {} billed {:.4} exceeds received {:.4}",
                po_line.id, ml.quantity, po_line.qty_received
            ));
        }
        if (ml.price_unit - po_line.price_unit).abs() > price_tol {
            return Err(format!(
                "three-way match failed: line {} bill price {:.4} differs from PO price {:.4} (tol {:.4})",
                po_line.id, ml.price_unit, po_line.price_unit, price_tol
            ));
        }
    }

    let actual_products: std::collections::BTreeSet<_> = bill_lines
        .iter()
        .filter(|line| line.product_id.is_some())
        .map(|line| line.id)
        .collect();
    if current_memberships != actual_products {
        return Err("strict PO provenance failed: bill product lines do not exactly match source memberships".into());
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn post_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    cogs_account_id: u64,
    inventory_account_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    if move_record.state != AccountMoveState::Draft {
        return Err("Invoice is not in draft state".to_string());
    }

    match move_record.move_type {
        MoveType::OutInvoice | MoveType::InInvoice | MoveType::OutRefund | MoveType::InRefund => {}
        _ => return Err("post_invoice is only valid for invoice/refund moves".to_string()),
    }

    if move_record.move_type == MoveType::InInvoice {
        validate_in_invoice_three_way_match(ctx, &move_record, move_id)?;
    }

    ensure_accounting_period_open_for_date(ctx, move_record.company_id, move_record.date)?;

    crate::accounting::credit_control::ensure_partner_credit_allows_invoice(
        ctx,
        organization_id,
        move_record.company_id,
        move_record.partner_id,
        move_record.amount_total,
    )?;
    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        move_record.company_id,
        &move_record.move_type,
        move_record.partner_id,
        move_record.metadata.as_deref(),
    )?;

    compute_invoice_totals_internal(ctx, organization_id, move_id)?;
    post_cogs_entries(
        ctx,
        organization_id,
        &move_record,
        cogs_account_id,
        inventory_account_id,
    )?;

    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    let total_debit: f64 = lines.iter().map(|l| l.debit).sum();
    let total_credit: f64 = lines.iter().map(|l| l.credit).sum();

    if (total_debit - total_credit).abs() > 0.01 {
        return Err("Invoice move is not balanced after COGS posting".to_string());
    }

    let name = if move_record.name.is_empty() {
        format!("INV{}/{}", move_record.journal_id, move_id)
    } else {
        move_record.name.clone()
    };

    mark_move_lines_posted(ctx, move_id, &name)?;

    let refreshed = load_account_move_in_scope(ctx, organization_id, move_id)?;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        name,
        posted_before: true,
        payment_state: PaymentState::NotPaid,
        metadata,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..refreshed
    });

    write_business_audit(
        ctx,
        organization_id,
        "post_invoice",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "POST_INVOICE",
            old_values: Some(serde_json::json!({ "state": "Draft" }).to_string()),
            new_values: Some(serde_json::json!({ "state": "Posted" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    if move_record.move_type == MoveType::OutInvoice {
        if let Some(sale_order_id) = move_record.sale_order_id {
            crate::sales::oms_extensions::maybe_accrue_commission_on_invoice_post(
                ctx,
                organization_id,
                sale_order_id,
            )?;
        }
        crate::workflow::designer::events::dispatch(
            ctx,
            organization_id,
            move_record.company_id,
            move_id,
            crate::workflow::designer::events::RecordEvent::CustomerInvoicePosted,
        )?;
    }

    Ok(())
}

#[spacetimedb::reducer]
pub fn create_account_move(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateAccountMoveParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let company_id =
        require_explicit_company_id(ctx, organization_id, params.company_id, "move creation")?;
    let payload_fingerprint = format!("{params:?}");
    if replayed_result(
        ctx,
        organization_id,
        company_id,
        "create_account_move",
        &params.idempotency_key,
        &payload_fingerprint,
    )?
    .is_some()
    {
        return Ok(());
    }

    let journal =
        load_active_journal_in_scope(ctx, organization_id, company_id, params.journal_id)?;

    // Get company for currency
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let move_type_str = format!("{:?}", params.move_type);
    let date_str = params.date.to_string();
    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        company_id,
        &params.move_type,
        params.partner_id,
        params.metadata.as_deref(),
    )?;

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: params.name.clone(),
        ref_: params.ref_,
        move_type: params.move_type,
        auto_post: params.auto_post,
        // System-managed: always starts as Draft
        state: AccountMoveState::Draft,
        date: params.date,
        invoice_date: params.invoice_date,
        invoice_date_due: params.invoice_date_due,
        invoice_payment_term_id: params.invoice_payment_term_id,
        invoice_origin: params.invoice_origin,
        invoice_partner_display_name: params.invoice_partner_display_name,
        invoice_cash_rounding_id: params.invoice_cash_rounding_id,
        payment_reference: params.payment_reference,
        partner_shipping_id: params.partner_shipping_id,
        sale_order_id: params.sale_order_id,
        partner_id: params.partner_id,
        // Derived: commercial partner mirrors billing partner on create
        commercial_partner_id: params.partner_id,
        partner_bank_id: params.partner_bank_id,
        fiscal_position_id: params.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: params.invoice_incoterm_id,
        incoterm_location: params.incoterm_location,
        campaign_id: params.campaign_id,
        source_id: params.source_id,
        medium_id: params.medium_id,
        company_id,
        journal_id: params.journal_id,
        // Derived from journal/company lookup
        currency_id: journal.currency_id.unwrap_or(company.currency_id),
        company_currency_id: company.currency_id,
        // System-managed: amounts start at 0, computed on post
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: params.to_check,
        // System-managed: set to true on first post
        posted_before: false,
        is_storno: params.is_storno,
        // System-managed: set when move is sent
        is_move_sent: false,
        secure_sequence_number: params.secure_sequence_number,
        // System-managed: set during reconciliation
        invoice_has_outstanding: false,
        // System-managed: starts as not paid
        payment_state: PaymentState::NotPaid,
        // Derived from journal configuration
        restrict_mode_hash_table: journal.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_account_move",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "move_type": move_type_str, "date": date_str }).to_string(),
            ),
            changed_fields: vec!["move_type".to_string(), "date".to_string()],
            metadata: None,
        },
    )?;

    record_result(
        ctx,
        organization_id,
        company_id,
        "create_account_move",
        params.idempotency_key,
        payload_fingerprint,
        "account_move",
        move_record.id,
    );

    Ok(())
}

#[derive(Clone)]
struct CalculatedManualInvoiceLine {
    params: ManualInvoiceLineParams,
    untaxed: f64,
    total: f64,
}

#[derive(Clone)]
struct CalculatedManualTaxLine {
    tax_id: u64,
    tax_group_id: u64,
    account_id: u64,
    amount: f64,
    base_amount: f64,
}

fn capture_invoice_metadata_for_move(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    move_type: &MoveType,
    partner_id: Option<u64>,
    metadata: Option<&str>,
) -> Result<Option<String>, String> {
    if matches!(move_type, MoveType::OutInvoice | MoveType::OutRefund) {
        crate::documents::invoice_profile::capture_invoice_document_metadata(
            ctx,
            organization_id,
            company_id,
            partner_id,
            metadata,
        )
        .map(Some)
    } else {
        Ok(crate::documents::invoice_profile::without_invoice_document_metadata(metadata))
    }
}

fn manual_invoice_metadata(metadata: Option<&str>, request_id: &str) -> String {
    let mut object = metadata
        .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
        .and_then(|value| value.as_object().cloned())
        .unwrap_or_default();
    if object.is_empty() {
        if let Some(raw) = metadata.filter(|raw| !raw.trim().is_empty()) {
            object.insert(
                "notes".to_string(),
                serde_json::Value::String(raw.to_string()),
            );
        }
    }
    object.insert(
        "manualInvoiceRequestId".to_string(),
        serde_json::Value::String(request_id.to_string()),
    );
    serde_json::Value::Object(object).to_string()
}

fn round_manual_invoice_amount(amount: f64, rounding_factor: f64, decimal_places: u8) -> f64 {
    if rounding_factor.is_finite() && rounding_factor > 0.0 {
        return (amount / rounding_factor).round() * rounding_factor;
    }
    let scale = 10_f64.powi(i32::from(decimal_places.min(9)));
    (amount * scale).round() / scale
}

fn update_manual_line_amounts(
    ctx: &ReducerContext,
    line: AccountMoveLine,
    debit: f64,
    credit: f64,
    price_subtotal: f64,
    price_total: f64,
    tax_base_amount: f64,
    residual: f64,
) -> AccountMoveLine {
    let balance = debit - credit;
    ctx.db.account_move_line().id().update(AccountMoveLine {
        price: price_subtotal,
        price_subtotal,
        price_total,
        balance,
        amount_currency: balance,
        amount_residual: residual,
        amount_residual_currency: residual,
        debit,
        credit,
        debit_currency: debit,
        credit_currency: credit,
        tax_base_amount,
        ..line
    })
}

/// Atomically create a complete, balanced draft customer invoice or vendor bill.
///
/// The commercial form never supplies debits or credits. Accounts, taxes, currency,
/// partner ownership, totals, and balancing are validated and derived here so a
/// failed line cannot leave an orphan draft header behind.
#[spacetimedb::reducer]
pub fn create_manual_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateManualInvoiceParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;
    check_permission(ctx, organization_id, "account_move_line", "create")?;
    require_company_in_organization(ctx, organization_id, params.company_id)?;

    let payload_fingerprint = format!("{params:?}");
    if let Some(move_id) = replayed_result(
        ctx,
        organization_id,
        params.company_id,
        "create_manual_invoice",
        &params.idempotency_key,
        &payload_fingerprint,
    )? {
        let replayed = load_account_move_in_scope(ctx, organization_id, move_id)?;
        if replayed.company_id != params.company_id {
            return Err("manual invoice replay resolved outside the requested company".to_string());
        }
        return Ok(());
    }

    let (expected_journal_type, expected_counterpart_type, expected_line_type, expected_tax_use) =
        match &params.move_type {
            MoveType::OutInvoice => (
                crate::types::JournalType::Sale,
                crate::types::AccountTypeInternal::Receivable,
                crate::types::AccountTypeInternal::Income,
                TaxTypeUse::Sale,
            ),
            MoveType::InInvoice => (
                crate::types::JournalType::Purchase,
                crate::types::AccountTypeInternal::Payable,
                crate::types::AccountTypeInternal::Expense,
                TaxTypeUse::Purchase,
            ),
            _ => return Err("manual invoice move_type must be OutInvoice or InInvoice".to_string()),
        };

    if params.lines.is_empty() {
        return Err("manual invoice requires at least one line".to_string());
    }
    if params.lines.len() > 200 {
        return Err("manual invoice supports at most 200 lines".to_string());
    }
    if params.invoice_date_due.is_some_and(|due| {
        due.to_micros_since_unix_epoch() < params.invoice_date.to_micros_since_unix_epoch()
    }) {
        return Err("invoice due date cannot be before invoice date".to_string());
    }

    ensure_accounting_period_open_for_date(ctx, params.company_id, params.date)?;
    let currency = require_active_currency_id(ctx, params.currency_id, "invoice")?;
    let company = ctx
        .db
        .company()
        .id()
        .find(&params.company_id)
        .ok_or("Company not found")?;
    let journal = require_active_journal(
        ctx,
        organization_id,
        params.company_id,
        params.journal_id,
        "invoice",
    )?;
    if journal.type_ != expected_journal_type {
        return Err("journal type does not match the manual invoice type".to_string());
    }
    let effective_currency_id = journal.currency_id.unwrap_or(company.currency_id);
    if effective_currency_id != params.currency_id {
        return Err(
            "invoice currency does not match the selected journal/company currency".to_string(),
        );
    }
    if params.currency_id != company.currency_id {
        return Err(
            "foreign-currency manual invoices require validated FX conversion support".to_string(),
        );
    }

    let partner = require_contact_in_scope(
        ctx,
        organization_id,
        params.company_id,
        params.partner_id,
        "invoice partner",
    )?;
    if params.move_type == MoveType::OutInvoice && !partner.is_customer {
        return Err("customer invoice partner is not enabled as a customer".to_string());
    }
    if params.move_type == MoveType::InInvoice && !partner.is_vendor {
        return Err("vendor bill partner is not enabled as a vendor".to_string());
    }

    let counterpart = require_active_account(
        ctx,
        organization_id,
        params.company_id,
        params.counterpart_account_id,
        "invoice counterpart",
    )?;
    if counterpart.internal_type.as_ref() != Some(&expected_counterpart_type) {
        return Err("counterpart account type does not match the manual invoice type".to_string());
    }
    if counterpart
        .currency_id
        .is_some_and(|currency_id| currency_id != params.currency_id)
    {
        return Err("counterpart account currency does not match invoice currency".to_string());
    }

    let mut calculated_lines = Vec::with_capacity(params.lines.len());
    let mut calculated_tax_lines: Vec<CalculatedManualTaxLine> = Vec::new();
    let mut amount_untaxed = 0.0;
    let mut amount_tax = 0.0;
    let mut amount_total = 0.0;

    for (index, line) in params.lines.iter().enumerate() {
        let label = format!("invoice line {}", index + 1);
        if line.name.trim().is_empty() || line.name.trim().len() > 500 {
            return Err(format!("{label} description must be 1 to 500 bytes"));
        }
        if !line.quantity.is_finite() || line.quantity <= 0.0 {
            return Err(format!("{label} quantity must be a positive finite number"));
        }
        if !line.price_unit.is_finite() || line.price_unit < 0.0 {
            return Err(format!(
                "{label} unit price must be a non-negative finite number"
            ));
        }
        if !line.discount.is_finite() || !(0.0..=100.0).contains(&line.discount) {
            return Err(format!("{label} discount must be between 0 and 100"));
        }
        if line.tax_ids.len() > 1 {
            return Err(format!(
                "{label} supports one configured tax in the alpha invoice flow"
            ));
        }

        let account = require_active_account(
            ctx,
            organization_id,
            params.company_id,
            line.account_id,
            &label,
        )?;
        if !account_matches_manual_invoice_line_type(ctx, &account, &expected_line_type) {
            return Err(format!(
                "{label} account type does not match the invoice type"
            ));
        }
        if account
            .currency_id
            .is_some_and(|currency_id| currency_id != params.currency_id)
        {
            return Err(format!(
                "{label} account currency does not match invoice currency"
            ));
        }

        let entered_amount_raw = line.quantity * line.price_unit * (1.0 - line.discount / 100.0);
        validate_pilot_money_amount(&format!("{label} amount"), entered_amount_raw)?;
        let entered_amount = round_manual_invoice_amount(
            entered_amount_raw,
            currency.rounding_factor,
            currency.decimal_places,
        );
        if entered_amount <= 0.0 {
            return Err(format!("{label} amount must be positive"));
        }

        let mut included_tax = 0.0;
        let mut excluded_tax = 0.0;
        let mut seen_tax_ids = std::collections::HashSet::with_capacity(line.tax_ids.len());
        for tax_id in &line.tax_ids {
            if !seen_tax_ids.insert(*tax_id) {
                return Err(format!("{label} tax {tax_id} is duplicated"));
            }
            let tax = require_active_tax(ctx, organization_id, params.company_id, *tax_id, &label)?;
            if tax.type_tax_use != expected_tax_use {
                return Err(format!("{label} tax use does not match the invoice type"));
            }
            if tax.has_negative_factor
                || !tax.amount.is_finite()
                || !(0.0..=100.0).contains(&tax.amount)
            {
                return Err(format!(
                    "{label} tax rate must be a non-negative percentage no greater than 100"
                ));
            }
            if tax.amount_type != crate::types::TaxAmountType::Percent {
                return Err(format!(
                    "{label} tax must use the percentage amount type in the alpha invoice flow"
                ));
            }
            let tax_group_id = tax
                .tax_group_id
                .ok_or_else(|| format!("{label} tax requires a tax group"))?;
            let group = ctx
                .db
                .account_tax_group()
                .id()
                .find(&tax_group_id)
                .ok_or_else(|| format!("{label} tax group not found"))?;
            if group.organization_id != organization_id || group.company_id != params.company_id {
                return Err(format!("{label} tax group does not belong to this company"));
            }
            let tax_account_id = match &params.move_type {
                MoveType::OutInvoice => group.tax_payable_account_id,
                MoveType::InInvoice => group.tax_receivable_account_id,
                _ => None,
            }
            .ok_or_else(|| format!("{label} tax group has no posting account"))?;
            let tax_account = require_active_account(
                ctx,
                organization_id,
                params.company_id,
                tax_account_id,
                "tax posting",
            )?;
            if matches!(
                tax_account.internal_type,
                Some(crate::types::AccountTypeInternal::Receivable)
                    | Some(crate::types::AccountTypeInternal::Payable)
            ) {
                return Err(format!(
                    "{label} tax posting account cannot be a receivable or payable counterpart account"
                ));
            }
            if tax_account
                .currency_id
                .is_some_and(|currency_id| currency_id != params.currency_id)
            {
                return Err(format!(
                    "{label} tax posting account currency does not match invoice currency"
                ));
            }

            let tax_amount = round_manual_invoice_amount(
                calculate_tax(ctx, &[*tax_id], entered_amount_raw),
                currency.rounding_factor,
                currency.decimal_places,
            );
            validate_pilot_money_amount(&format!("{label} tax"), tax_amount)?;
            let tax_base_amount = round_manual_invoice_amount(
                if tax.price_include {
                    entered_amount_raw - tax_amount
                } else {
                    entered_amount_raw
                },
                currency.rounding_factor,
                currency.decimal_places,
            );
            if tax.price_include {
                included_tax += tax_amount;
            } else {
                excluded_tax += tax_amount;
            }
            amount_tax += tax_amount;
            if let Some(existing) = calculated_tax_lines.iter_mut().find(|item| {
                item.tax_id == *tax_id
                    && item.tax_group_id == tax_group_id
                    && item.account_id == tax_account_id
            }) {
                existing.amount += tax_amount;
                existing.base_amount += tax_base_amount;
            } else {
                calculated_tax_lines.push(CalculatedManualTaxLine {
                    tax_id: *tax_id,
                    tax_group_id,
                    account_id: tax_account_id,
                    amount: tax_amount,
                    base_amount: tax_base_amount,
                });
            }
        }

        let untaxed = round_manual_invoice_amount(
            entered_amount - included_tax,
            currency.rounding_factor,
            currency.decimal_places,
        );
        let total = round_manual_invoice_amount(
            untaxed + included_tax + excluded_tax,
            currency.rounding_factor,
            currency.decimal_places,
        );
        validate_pilot_money_amount(&format!("{label} untaxed amount"), untaxed)?;
        validate_pilot_money_amount(&format!("{label} total"), total)?;
        amount_untaxed += untaxed;
        amount_total += total;
        calculated_lines.push(CalculatedManualInvoiceLine {
            params: line.clone(),
            untaxed,
            total,
        });
    }
    amount_untaxed = round_manual_invoice_amount(
        amount_untaxed,
        currency.rounding_factor,
        currency.decimal_places,
    );
    amount_tax = round_manual_invoice_amount(
        amount_tax,
        currency.rounding_factor,
        currency.decimal_places,
    );
    amount_total = round_manual_invoice_amount(
        amount_total,
        currency.rounding_factor,
        currency.decimal_places,
    );
    for tax_line in &mut calculated_tax_lines {
        tax_line.amount = round_manual_invoice_amount(
            tax_line.amount,
            currency.rounding_factor,
            currency.decimal_places,
        );
        tax_line.base_amount = round_manual_invoice_amount(
            tax_line.base_amount,
            currency.rounding_factor,
            currency.decimal_places,
        );
    }
    validate_pilot_money_amount("invoice untaxed amount", amount_untaxed)?;
    validate_pilot_money_amount("invoice tax amount", amount_tax)?;
    validate_pilot_money_amount("invoice total", amount_total)?;

    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        params.company_id,
        &params.move_type,
        Some(params.partner_id),
        params.metadata.as_deref(),
    )?;
    let metadata = manual_invoice_metadata(metadata.as_deref(), &params.idempotency_key);
    let header_params = CreateAccountMoveParams {
        idempotency_key: params.idempotency_key.clone(),
        company_id: Some(params.company_id),
        journal_id: params.journal_id,
        move_type: params.move_type.clone(),
        date: params.date,
        name: String::new(),
        ref_: params.ref_.clone(),
        auto_post: false,
        to_check: false,
        is_storno: false,
        partner_id: Some(params.partner_id),
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_date: Some(params.invoice_date),
        invoice_date_due: params.invoice_date_due,
        invoice_payment_term_id: None,
        payment_reference: None,
        invoice_origin: None,
        invoice_partner_display_name: Some(partner.display_name),
        invoice_cash_rounding_id: None,
        partner_shipping_id: None,
        sale_order_id: None,
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        secure_sequence_number: None,
        metadata: Some(metadata),
    };
    let header_fingerprint = format!("{header_params:?}");
    create_account_move(ctx, organization_id, header_params.clone())?;
    let move_id = replayed_result(
        ctx,
        organization_id,
        params.company_id,
        "create_account_move",
        &header_params.idempotency_key,
        &header_fingerprint,
    )?
    .ok_or("manual invoice header receipt was not persisted")?;
    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    let mut sequence = 1u32;
    for calculated in calculated_lines {
        let (debit, credit) = match &params.move_type {
            MoveType::OutInvoice => (0.0, calculated.untaxed),
            MoveType::InInvoice => (calculated.untaxed, 0.0),
            _ => unreachable!(),
        };
        let line = insert_draft_account_move_line(
            ctx,
            &move_record,
            AddAccountMoveLineParams {
                account_id: calculated.params.account_id,
                name: calculated.params.name,
                debit,
                credit,
                sequence,
                quantity: calculated.params.quantity,
                price_unit: calculated.params.price_unit,
                discount: calculated.params.discount,
                tax_ids: calculated.params.tax_ids,
                partner_id: Some(params.partner_id),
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
                payment_id: None,
                statement_line_id: None,
                matching_number: None,
                matching_label: None,
                expected_pay_date: params.invoice_date_due,
                expected_pay_date_currency_id: Some(params.currency_id),
                expected_pay_date_amount: calculated.total,
                expected_pay_date_residual: calculated.total,
                metadata: None,
            },
        )?;
        update_manual_line_amounts(
            ctx,
            line,
            debit,
            credit,
            calculated.untaxed,
            calculated.total,
            calculated.untaxed,
            0.0,
        );
        sequence += 1;
    }

    for calculated in calculated_tax_lines {
        let (debit, credit) = match &params.move_type {
            MoveType::OutInvoice => (0.0, calculated.amount),
            MoveType::InInvoice => (calculated.amount, 0.0),
            _ => unreachable!(),
        };
        let line = insert_draft_account_move_line(
            ctx,
            &move_record,
            AddAccountMoveLineParams {
                account_id: calculated.account_id,
                name: "Tax".to_string(),
                debit,
                credit,
                sequence,
                quantity: 1.0,
                price_unit: calculated.amount,
                discount: 0.0,
                tax_ids: vec![],
                partner_id: Some(params.partner_id),
                product_id: None,
                product_uom_id: None,
                product_category_id: None,
                analytic_account_id: None,
                analytic_tag_ids: vec![],
                display_type: None,
                is_downpayment: false,
                exclude_from_invoice_tab: true,
                blocked: false,
                group_tax_id: Some(calculated.tax_group_id),
                tax_line_id: Some(calculated.tax_id),
                tax_group_id: Some(calculated.tax_group_id),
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
            },
        )?;
        update_manual_line_amounts(
            ctx,
            line,
            debit,
            credit,
            calculated.amount,
            calculated.amount,
            calculated.base_amount,
            0.0,
        );
        sequence += 1;
    }

    let (counterpart_debit, counterpart_credit) = match &params.move_type {
        MoveType::OutInvoice => (amount_total, 0.0),
        MoveType::InInvoice => (0.0, amount_total),
        _ => unreachable!(),
    };
    let counterpart_line = insert_draft_account_move_line(
        ctx,
        &move_record,
        AddAccountMoveLineParams {
            account_id: params.counterpart_account_id,
            name: counterpart.name,
            debit: counterpart_debit,
            credit: counterpart_credit,
            sequence,
            quantity: 1.0,
            price_unit: amount_total,
            discount: 0.0,
            tax_ids: vec![],
            partner_id: Some(params.partner_id),
            product_id: None,
            product_uom_id: None,
            product_category_id: None,
            analytic_account_id: None,
            analytic_tag_ids: vec![],
            display_type: None,
            is_downpayment: false,
            exclude_from_invoice_tab: true,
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
            expected_pay_date: params.invoice_date_due,
            expected_pay_date_currency_id: Some(params.currency_id),
            expected_pay_date_amount: amount_total,
            expected_pay_date_residual: amount_total,
            metadata: None,
        },
    )?;
    let counterpart_balance = counterpart_debit - counterpart_credit;
    update_manual_line_amounts(
        ctx,
        counterpart_line,
        counterpart_debit,
        counterpart_credit,
        amount_total,
        amount_total,
        0.0,
        counterpart_balance,
    );

    let persisted_lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;
    let total_debit: f64 = persisted_lines.iter().map(|line| line.debit).sum();
    let total_credit: f64 = persisted_lines.iter().map(|line| line.credit).sum();
    if (total_debit - total_credit).abs() > 0.005 {
        return Err("manual invoice lines are not balanced".to_string());
    }
    compute_invoice_totals_internal(ctx, organization_id, move_id)?;
    let persisted_move = load_account_move_in_scope(ctx, organization_id, move_id)?;
    if (persisted_move.amount_untaxed - amount_untaxed).abs() > 0.005
        || (persisted_move.amount_tax - amount_tax).abs() > 0.005
        || (persisted_move.amount_total - amount_total).abs() > 0.005
        || (persisted_move.amount_residual - amount_total).abs() > 0.005
    {
        return Err("manual invoice persisted totals do not match derived totals".to_string());
    }

    write_business_audit(
        ctx,
        organization_id,
        "create_manual_invoice",
        AuditLogParams {
            company_id: Some(params.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CREATE_MANUAL_INVOICE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": format!("{:?}", params.move_type),
                    "line_count": persisted_lines.len(),
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "amount_total": amount_total,
                })
                .to_string(),
            ),
            changed_fields: vec!["lines".to_string(), "amount_total".to_string()],
            metadata: None,
        },
    )?;
    record_result(
        ctx,
        organization_id,
        params.company_id,
        "create_manual_invoice",
        params.idempotency_key,
        payload_fingerprint,
        "account_move",
        move_id,
    );

    Ok(())
}

fn account_matches_manual_invoice_line_type(
    ctx: &ReducerContext,
    account: &AccountAccount,
    expected_type: &crate::types::AccountTypeInternal,
) -> bool {
    use crate::types::{AccountInternalGroup, AccountTypeInternal};

    // An explicit specialization is authoritative. In particular, receivable and
    // payable accounts must never become invoice revenue/expense lines merely
    // because broader classification metadata is inconsistent.
    if let Some(actual_type) = account.internal_type.as_ref() {
        return actual_type == expected_type;
    }

    let expected_group = match expected_type {
        AccountTypeInternal::Income => AccountInternalGroup::Income,
        AccountTypeInternal::Expense => AccountInternalGroup::Expense,
        _ => return false,
    };

    if let Some(actual_group) = account.internal_group.as_ref() {
        return actual_group == &expected_group;
    }

    // Older and manually-created charts may store the classification only on the
    // referenced account type. Accept that canonical relation when the duplicated
    // fields on the account are absent, while keeping the lookup tenant-scoped.
    ctx.db
        .account_account_type()
        .id()
        .find(&account.user_type_id)
        .is_some_and(|account_type| {
            account_type.organization_id == account.organization_id
                && account_type
                    .company_id
                    .is_none_or(|company_id| company_id == account.company_id)
                && !account_type.is_deprecated
                && (account_type.internal_group == expected_group
                    || account_type
                        .type_
                        .trim()
                        .eq_ignore_ascii_case(match expected_type {
                            AccountTypeInternal::Income => "income",
                            AccountTypeInternal::Expense => "expense",
                            _ => return false,
                        }))
        })
}

/// Insert a line on a draft move using caller-supplied [`AddAccountMoveLineParams`].
pub(crate) fn insert_draft_account_move_line(
    ctx: &ReducerContext,
    move_record: &AccountMove,
    params: AddAccountMoveLineParams,
) -> Result<AccountMoveLine, String> {
    let account = ctx
        .db
        .account_account()
        .id()
        .find(&params.account_id)
        .ok_or("Account not found")?;
    if account.organization_id != move_record.organization_id
        || account.company_id != move_record.company_id
    {
        return Err("account does not match the move organization and company".to_string());
    }
    if account.deprecated {
        return Err("account is deprecated".to_string());
    }

    for tax_id in &params.tax_ids {
        require_active_tax(
            ctx,
            move_record.organization_id,
            move_record.company_id,
            *tax_id,
            "line",
        )?;
    }

    let balance = params.debit - params.credit;
    let subtotal = params.quantity * params.price_unit * (1.0 - params.discount / 100.0);

    let line = ctx.db.account_move_line().insert(AccountMoveLine {
        id: 0,
        organization_id: move_record.organization_id,
        move_id: move_record.id,
        move_name: Some(move_record.name.clone()),
        date: move_record.date,
        ref_: move_record.ref_.clone(),
        parent_state: move_record.state.clone(),
        journal_id: move_record.journal_id,
        company_id: move_record.company_id,
        company_currency_id: move_record.company_currency_id,
        sequence: params.sequence,
        name: params.name.clone(),
        quantity: params.quantity,
        price_unit: params.price_unit,
        price: subtotal,
        price_subtotal: subtotal,
        price_total: subtotal,
        discount: params.discount,
        balance,
        currency_id: move_record.currency_id,
        amount_currency: balance,
        amount_residual: balance,
        amount_residual_currency: balance,
        debit: params.debit,
        credit: params.credit,
        debit_currency: params.debit,
        credit_currency: params.credit,
        tax_base_amount: 0.0,
        account_id: params.account_id,
        account_internal_type: account.internal_type.as_ref().map(|t| format!("{:?}", t)),
        account_internal_group: account.internal_group.as_ref().map(|g| format!("{:?}", g)),
        account_root_id: account.root_id,
        group_tax_id: params.group_tax_id,
        tax_line_id: params.tax_line_id,
        tax_group_id: params.tax_group_id,
        tax_ids: params.tax_ids,
        tax_repartition_line_id: params.tax_repartition_line_id,
        tax_audit: params.tax_audit,
        partner_id: params.partner_id,
        commercial_partner_id: params.partner_id,
        reconcile_model_id: params.reconcile_model_id,
        payment_id: params.payment_id,
        statement_line_id: params.statement_line_id,
        currency_id_field: Some(move_record.currency_id),
        blocked: params.blocked,
        matching_number: params.matching_number,
        matching_label: params.matching_label,
        is_matching: false,
        expected_pay_date: params.expected_pay_date,
        expected_pay_date_currency_id: params.expected_pay_date_currency_id,
        expected_pay_date_amount: params.expected_pay_date_amount,
        expected_pay_date_residual: params.expected_pay_date_residual,
        display_type: params.display_type,
        is_downpayment: params.is_downpayment,
        exclude_from_invoice_tab: params.exclude_from_invoice_tab,
        analytic_account_id: params.analytic_account_id,
        analytic_tag_ids: params.analytic_tag_ids,
        product_id: params.product_id,
        product_uom_id: params.product_uom_id,
        product_category_id: params.product_category_id,
        cogs_amount: 0.0,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: params.metadata,
    });

    Ok(line)
}

#[spacetimedb::reducer]
pub fn add_account_move_line(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    params: AddAccountMoveLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move_line", "create")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    if move_record.state != AccountMoveState::Draft {
        return Err("Cannot add lines to a posted move".to_string());
    }

    let balance = params.debit - params.credit;
    if [params.debit, params.credit, balance]
        .iter()
        .any(|value| !value.is_finite())
    {
        return Err("draft-line addition requires finite accounting amounts".into());
    }
    let line = insert_draft_account_move_line(ctx, &move_record, params)?;
    let mut after = accounting_line_change_snapshot(&line)?;
    let object = after
        .as_object_mut()
        .ok_or("invalid draft-line addition snapshot")?;
    object.insert(
        "account_id".into(),
        serde_json::Value::String(line.account_id.to_string()),
    );
    object.insert(
        "currency_id".into(),
        serde_json::Value::String(line.currency_id.to_string()),
    );
    let before = serde_json::Value::Object(
        object
            .keys()
            .map(|field| (field.clone(), serde_json::Value::Null))
            .collect(),
    );
    let captured = capture_business_change(
        ctx,
        BusinessChangeInput {
            organization_id,
            company_id: move_record.company_id,
            resource: "account_move",
            record_id: move_id,
            subject_resource: "account_move_line",
            subject_record_id: line.id,
            operation: "add_account_move_line",
            audit_action: "CREATE",
            before,
            after,
            summary_only_changed_fields: vec![],
        },
    )?
    .ok_or("draft-line addition did not produce evidence")?;
    let change = captured
        .change
        .as_ref()
        .ok_or("draft-line addition evidence is missing")?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.add_account_move_line".into(),
            correlation_id: format!("business-change:{}", change.id),
            changes: vec![
                RowChange::upsert_stdb_row(
                    "account_move",
                    serde_json::json!({"id": move_record.id}),
                    &move_record,
                )?,
                RowChange::upsert_stdb_row(
                    "account_move_line",
                    serde_json::json!({"id": line.id}),
                    &line,
                )?,
                RowChange::upsert_stdb_row(
                    "audit_log",
                    serde_json::json!({"id": captured.audit.id}),
                    &captured.audit,
                )?,
                RowChange::upsert_stdb_row(
                    "business_change",
                    serde_json::json!({"id": change.id}),
                    change,
                )?,
            ],
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn post_account_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    post_account_move_impl(ctx, organization_id, move_id, false)
}

pub fn post_account_move_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
    skip_approval_check: bool,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    if move_record.state != AccountMoveState::Draft {
        return Err("Only draft moves can be posted".to_string());
    }

    // Approval re-entry skips only the gate, never persisted provenance.
    if move_record.move_type == MoveType::InInvoice {
        validate_in_invoice_three_way_match(ctx, &move_record, move_id)?;
    }

    let is_vendor_bill = matches!(
        move_record.move_type,
        MoveType::InInvoice | MoveType::InRefund
    );

    if !skip_approval_check && is_vendor_bill {
        if matches!(
            request_guarded_action(
                ctx,
                organization_id,
                RequestGuardedActionParams {
                    company_id: move_record.company_id,
                    action: GuardedActionKey::PostAccountMove,
                    action_version: GUARDED_ACTION_SCHEMA_VERSION,
                    input: GuardedActionInput::PostAccountMove { move_id },
                    idempotency_key: format!("post-account-move:{move_id}"),
                    correlation_id: format!("account-move:{move_id}:post"),
                    causation_id: None,
                },
            )?,
            GuardedActionGateOutcome::HumanTaskCreated { .. }
        ) {
            return Ok(());
        }
    }

    // Check balance - sum of debit must equal sum of credit
    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    let total_debit: f64 = lines.iter().map(|l| l.debit).sum();
    let total_credit: f64 = lines.iter().map(|l| l.credit).sum();

    if (total_debit - total_credit).abs() > 0.01 {
        return Err("Move is not balanced".to_string());
    }

    if lines.is_empty() {
        return Err("Cannot post a move without lines".to_string());
    }

    ensure_accounting_period_open_for_date(ctx, move_record.company_id, move_record.date)?;

    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        move_record.company_id,
        &move_record.move_type,
        move_record.partner_id,
        move_record.metadata.as_deref(),
    )?;

    // Generate name from document sequence if not set
    let name = if move_record.name.is_empty() {
        let doc_type = match move_record.move_type {
            MoveType::OutInvoice | MoveType::OutRefund => "INV",
            MoveType::InInvoice | MoveType::InRefund => "BILL",
            _ => "JRNL",
        };
        next_doc_number(ctx, organization_id, doc_type)
    } else {
        move_record.name.clone()
    };

    // Update all lines to posted state (re-fetch each row by id — avoid stale snapshots).
    mark_move_lines_posted(ctx, move_id, &name)?;

    // Update move to posted
    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;
    let is_customer_invoice = move_record.move_type == MoveType::OutInvoice;
    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Posted,
        name,
        posted_before: true,
        metadata,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    });

    write_business_audit(
        ctx,
        organization_id,
        "post_account_move",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "POST",
            old_values: Some(serde_json::json!({ "state": "Draft" }).to_string()),
            new_values: Some(serde_json::json!({ "state": "Posted" }).to_string()),
            changed_fields: vec!["state".to_string(), "posted_before".to_string()],
            metadata: None,
        },
    )?;

    // Auto-sync budget actuals for lines that carry an analytic account
    let move_date = move_record.date;
    let move_company_id = move_record.company_id;
    let posted_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .collect();
    for line in posted_lines {
        let Some(analytic_id) = line.analytic_account_id else {
            continue;
        };
        let net_amount = line.debit - line.credit;
        if net_amount == 0.0 {
            continue;
        }
        // Find all BudgetPosts that include this line's GL account
        for bp in ctx.db.budget_post().iter().filter(|bp| {
            bp.company_id == move_company_id && bp.account_ids.contains(&line.account_id)
        }) {
            // Find matching budget lines (analytic + date range)
            for bline in ctx
                .db
                .crossovered_budget_lines()
                .iter()
                .filter(|bl| bl.analytic_account_id == Some(analytic_id))
            {
                if bline.general_budget_id != bp.id {
                    continue;
                }
                if move_date < bline.date_from || move_date > bline.date_to {
                    continue;
                }
                let Some(budget) = ctx
                    .db
                    .crossovered_budget()
                    .id()
                    .find(&bline.general_budget_id)
                else {
                    continue;
                };
                if budget.state != BudgetState::Validate && budget.state != BudgetState::Confirm {
                    continue;
                }
                let old_practical = bline.practical_amount;
                let new_practical = old_practical + net_amount;
                let variance = new_practical - bline.planned_amount;
                let achieve_pct = if bline.planned_amount != 0.0 {
                    (new_practical / bline.planned_amount) * 100.0
                } else {
                    0.0
                };
                let variance_pct = if bline.planned_amount != 0.0 {
                    (variance / bline.planned_amount) * 100.0
                } else {
                    0.0
                };
                ctx.db
                    .crossovered_budget_lines()
                    .id()
                    .update(CrossoveredBudgetLines {
                        practical_amount: new_practical,
                        variance,
                        variance_percentage: variance_pct,
                        achieve_percentage: achieve_pct,
                        is_above_budget: new_practical > bline.planned_amount,
                        write_uid: Some(ctx.sender()),
                        write_date: Some(ctx.timestamp),
                        ..bline
                    });
                let new_total = budget.total_practical - old_practical + new_practical;
                let total_var_pct = if budget.total_planned != 0.0 {
                    ((new_total - budget.total_planned) / budget.total_planned) * 100.0
                } else {
                    0.0
                };
                ctx.db.crossovered_budget().id().update(CrossoveredBudget {
                    total_practical: new_total,
                    variance_percentage: total_var_pct,
                    write_uid: Some(ctx.sender()),
                    write_date: Some(ctx.timestamp),
                    ..budget
                });
            }
        }
    }

    if is_customer_invoice {
        crate::workflow::designer::events::dispatch(
            ctx,
            organization_id,
            move_company_id,
            move_id,
            crate::workflow::designer::events::RecordEvent::CustomerInvoicePosted,
        )?;
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn cancel_account_move(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    match move_record.state {
        AccountMoveState::Draft => {}
        AccountMoveState::Posted => {
            return Err(
                "Posted moves cannot be cancelled; create a credit note or reversal instead"
                    .to_string(),
            )
        }
        AccountMoveState::Cancelled => return Err("Only draft moves can be cancelled".to_string()),
    }

    let old_state = format!("{:?}", move_record.state);

    // Update all lines
    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    for line in lines {
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Cancelled,
            ..line
        });
    }

    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Cancelled,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    });

    write_business_audit(
        ctx,
        organization_id,
        "cancel_account_move",
        AuditLogParams {
            company_id: Some(move_record.company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CANCEL",
            old_values: Some(serde_json::json!({ "state": old_state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "Cancelled" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Return a cancelled move to draft so its lines can be edited again.
///
/// Only `Cancelled -> Draft` is supported. Only draft moves can be cancelled; `Posted -> Draft`
/// is refused because posting is
/// not exactly invertible from the code: `post_invoice` inserts COGS lines, may accrue sale
/// commissions and re-derives totals, and `post_account_move` pushes budget actuals and may
/// issue a document number. Posted moves must be reversed with a credit note or reversal.
/// The document number (`name` / `move_name`) is kept, so no number is ever re-issued; the
/// payment/residual fields are untouched because cancel does not modify them.
#[spacetimedb::reducer]
pub fn reset_account_move_to_draft(
    ctx: &ReducerContext,
    organization_id: u64,
    move_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;

    let move_record = load_account_move_in_scope(ctx, organization_id, move_id)?;

    match move_record.state {
        AccountMoveState::Cancelled => {}
        AccountMoveState::Draft => return Err("Move is already in draft state".to_string()),
        AccountMoveState::Posted => {
            return Err(
                "Posted moves cannot be reset to draft; issue a credit note or reversal"
                    .to_string(),
            )
        }
    }

    if move_record.posted_before {
        return Err(
            "Previously posted moves cannot be reset to draft; issue a credit note".to_string(),
        );
    }

    let company_id = move_record.company_id;
    let old_state = format!("{:?}", move_record.state);

    let lines = load_move_lines_in_scope(ctx, organization_id, &move_record)?;

    for line in lines {
        ctx.db.account_move_line().id().update(AccountMoveLine {
            parent_state: AccountMoveState::Draft,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..line
        });
    }

    ctx.db.account_move().id().update(AccountMove {
        state: AccountMoveState::Draft,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record
    });

    write_business_audit(
        ctx,
        organization_id,
        "reset_account_move_to_draft",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "RESET_TO_DRAFT",
            old_values: Some(serde_json::json!({ "state": old_state }).to_string()),
            new_values: Some(serde_json::json!({ "state": "Draft" }).to_string()),
            changed_fields: vec!["state".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Correct a PO bill with exact source, tax-line and FX evidence without changing identities.
/// All validation precedes writes; SpacetimeDB commits the correction atomically.
fn correct_po_bill_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line: AccountMoveLine,
    params: &UpdateAccountMoveLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;
    let bill = load_account_move_in_scope(ctx, organization_id, line.move_id)?;
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        bill.company_id,
        ctx.sender(),
    )?;
    if bill.move_type != MoveType::InInvoice
        || bill.state != AccountMoveState::Draft
        || bill.posted_before
    {
        return Err("Economic correction requires a never-posted draft vendor bill".into());
    }
    let (fx, rounding) = correction_fx(ctx, &bill)?;
    if params.debit.is_some()
        || params.credit.is_some()
        || params.partner_id.is_some()
        || params.analytic_account_id.is_some()
        || params.metadata.is_some()
    {
        return Err("Economic correction cannot be combined with journal or relation edits".into());
    }
    let expected_qty = params
        .expected_quantity
        .ok_or("Reviewed quantity is required")?;
    let expected_price = params
        .expected_price_unit
        .ok_or("Reviewed unit price is required")?;
    if !expected_qty.is_finite()
        || !expected_price.is_finite()
        || line.quantity != expected_qty
        || line.price_unit != expected_price
    {
        return Err("Bill line changed; refresh and review before correcting".into());
    }
    let quantity = params.quantity.unwrap_or(line.quantity);
    let price = params.price_unit.unwrap_or(line.price_unit);
    let proposed = correction_economics(ctx, &bill, &line, quantity, price)?;
    let subtotal = proposed.subtotal;
    let origin = bill
        .invoice_origin
        .as_deref()
        .ok_or("Canonical PO origin is required")?;
    let po_id: u64 = origin
        .strip_prefix("PO")
        .and_then(|v| v.parse().ok())
        .ok_or("Canonical PO origin is required")?;
    if origin != format!("PO{po_id}") {
        return Err("Canonical PO origin is required".into());
    }
    let po = ctx
        .db
        .purchase_order()
        .id()
        .find(&po_id)
        .ok_or("Linked purchase order unavailable")?;
    if po.organization_id != organization_id
        || po.company_id != bill.company_id
        || po.currency_id != bill.currency_id
        || Some(po.partner_id) != bill.partner_id
        || po.invoice_ids.iter().filter(|id| **id == bill.id).count() != 1
        || ctx
            .db
            .purchase_order()
            .iter()
            .filter(|p| p.invoice_ids.contains(&bill.id))
            .count()
            != 1
    {
        return Err("Bill purchase-order lineage is invalid".into());
    }
    let po_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&po.id)
        .collect();
    let owners: Vec<_> = po_lines
        .iter()
        .filter(|p| p.invoice_lines.contains(&line.id))
        .collect();
    if owners.len() != 1
        || owners[0]
            .invoice_lines
            .iter()
            .filter(|id| **id == line.id)
            .count()
            != 1
    {
        return Err(
            "Bill line requires one exact PO-line relationship; legacy lineage cannot be guessed"
                .into(),
        );
    }
    let mut source = ctx
        .db
        .purchase_order_line()
        .id()
        .find(&owners[0].id)
        .ok_or("Source PO line unavailable")?;
    if ctx
        .db
        .purchase_order_line()
        .iter()
        .filter(|p| p.invoice_lines.contains(&line.id))
        .count()
        != 1
        || source.organization_id != organization_id
        || source.company_id != bill.company_id
        || source.currency_id != bill.currency_id
        || line.product_id != Some(source.product_id)
        || line.product_uom_id != Some(source.product_uom)
        || line.partner_id != bill.partner_id
    {
        return Err("Bill-line source identity is invalid".into());
    }
    let mut source_billed = 0.0;
    let mut unique_ids = std::collections::BTreeSet::new();
    for id in &source.invoice_lines {
        if !unique_ids.insert(*id) {
            return Err("Duplicate bill-line relationship".into());
        }
        let related = ctx
            .db
            .account_move_line()
            .id()
            .find(id)
            .ok_or("Dangling bill-line relationship")?;
        let related_bill = load_account_move_in_scope(ctx, organization_id, related.move_id)?;
        if related.company_id != bill.company_id
            || related.organization_id != organization_id
            || related.product_id != line.product_id
            || related.product_uom_id != line.product_uom_id
            || related_bill.move_type != MoveType::InInvoice
            || related_bill.currency_id != bill.currency_id
            || related_bill.state == AccountMoveState::Cancelled
            || related_bill.invoice_origin.as_deref() != Some(origin)
            || !po.invoice_ids.contains(&related.move_id)
            || !related.quantity.is_finite()
            || related.quantity < 0.0
        {
            return Err("Bill-line quantity lineage is invalid".into());
        }
        source_billed += related.quantity;
    }
    let tolerance = crate::purchasing::purchase_orders::qty_match_tolerance_for_order(&po);
    if !tolerance.is_finite()
        || !source.qty_invoiced.is_finite()
        || (source_billed - source.qty_invoiced).abs() > 1e-8
        || !source.qty_received.is_finite()
        || !source.product_qty.is_finite()
        || source.qty_received < 0.0
        || source.product_qty < 0.0
        || source.qty_invoiced < 0.0
    {
        return Err("PO billed quantity does not agree with exact bill-line lineage".into());
    }
    let next_billed = source_billed - line.quantity + quantity;
    if !next_billed.is_finite()
        || next_billed > source.qty_received + tolerance
        || next_billed > source.product_qty + tolerance
    {
        return Err("Corrected billed quantity exceeds received or ordered quantity".into());
    }
    let bill_lines = load_move_lines_in_scope(ctx, organization_id, &bill)?;
    let counterparts: Vec<_> = bill_lines
        .iter()
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .collect();
    if counterparts.len() != 1
        || !counterparts[0]
            .account_internal_type
            .as_deref()
            .is_some_and(|v| v.eq_ignore_ascii_case("payable"))
        || counterparts[0].partner_id != bill.partner_id
    {
        return Err("Economic correction requires one canonical payable line".into());
    }
    let mut payable = counterparts[0].clone();
    let mut total = 0.0;
    let mut previous_total = 0.0;
    let mut ledger_total = 0.0;
    let mut previous_ledger_total = 0.0;
    // Each tax must have one explicit aggregate journal row. Repartitioned or
    // unlinked tax amounts cannot be reconstructed from PO price_tax.
    let mut tax_totals = std::collections::BTreeMap::<u64, (f64, f64, f64, f64)>::new();
    for expense in bill_lines
        .iter()
        .filter(|l| l.id != payable.id && l.tax_line_id.is_none())
    {
        let exact_sources: Vec<_> = po_lines
            .iter()
            .filter(|p| p.invoice_lines.contains(&expense.id))
            .collect();
        if exact_sources.len() != 1
            || ctx
                .db
                .purchase_order_line()
                .iter()
                .filter(|p| p.invoice_lines.contains(&expense.id))
                .count()
                != 1
            || expense.product_id != Some(exact_sources[0].product_id)
            || expense.product_uom_id != Some(exact_sources[0].product_uom)
            || expense.partner_id != bill.partner_id
            || expense.exclude_from_invoice_tab
            || expense.display_type.is_some()
            || expense.tax_group_id.is_some()
            || expense.tax_repartition_line_id.is_some()
            || exact_sources[0].organization_id != organization_id
            || exact_sources[0].company_id != bill.company_id
            || exact_sources[0].currency_id != bill.currency_id
            || exact_sources[0]
                .invoice_lines
                .iter()
                .filter(|id| **id == expense.id)
                .count()
                != 1
        {
            return Err("Economic correction requires canonical PO expense lines".into());
        }
        let old = correction_economics(ctx, &bill, expense, expense.quantity, expense.price_unit)?;
        let new = if expense.id == line.id {
            &proposed
        } else {
            &old
        };
        let old_ledger =
            crate::accounting::bill_economics::ledger_amount(old.subtotal, fx, rounding)?;
        let new_ledger =
            crate::accounting::bill_economics::ledger_amount(new.subtotal, fx, rounding)?;
        validate_correction_amounts(
            ctx,
            expense,
            &bill,
            old.subtotal,
            old.total,
            old_ledger,
            false,
        )?;
        previous_total += old.subtotal;
        total += new.subtotal;
        previous_ledger_total += old_ledger;
        ledger_total += new_ledger;
        for (id, old_tax) in &old.taxes {
            let values = tax_totals.entry(*id).or_default();
            values.0 += old_tax;
            values.1 += new.taxes[id];
            values.2 += old.subtotal;
            values.3 += new.subtotal;
        }
    }
    let mut tax_updates = Vec::new();
    let mut seen_taxes = std::collections::BTreeSet::new();
    for tax_line in bill_lines.iter().filter(|l| l.tax_line_id.is_some()) {
        let id = tax_line.tax_line_id.ok_or("Tax identity missing")?;
        let values = tax_totals
            .get(&id)
            .ok_or("Tax journal row has no expense tax relationship")?;
        let tax = require_active_tax(ctx, organization_id, bill.company_id, id, "correction")?;
        if !seen_taxes.insert(id)
            || tax_line.product_id.is_some()
            || !tax_line.tax_ids.is_empty()
            || tax_line.tax_repartition_line_id.is_some()
            || tax_line.tax_group_id != tax.tax_group_id
            || tax_line.partner_id != bill.partner_id
            || tax_line.discount != 0.0
            || !correction_equal(tax_line.tax_base_amount, values.2)
        {
            return Err("Tax journal identity or base is inconsistent".into());
        }
        let old_ledger = crate::accounting::bill_economics::ledger_amount(values.0, fx, rounding)?;
        let new_ledger = crate::accounting::bill_economics::ledger_amount(values.1, fx, rounding)?;
        validate_correction_amounts(ctx, tax_line, &bill, values.0, values.0, old_ledger, false)?;
        let mut updated_tax = tax_line.clone();
        apply_correction_amounts(&mut updated_tax, values.1, new_ledger, false);
        updated_tax.quantity = 1.0;
        updated_tax.price_unit = values.1;
        updated_tax.tax_base_amount = values.3;
        updated_tax.write_uid = Some(ctx.sender());
        updated_tax.write_date = Some(ctx.timestamp);
        tax_updates.push(updated_tax);
        previous_total += values.0;
        total += values.1;
        previous_ledger_total += old_ledger;
        ledger_total += new_ledger;
    }
    if seen_taxes.len() != tax_totals.len() {
        return Err("Every expense tax requires one exact tax journal row".into());
    }
    validate_correction_amounts(
        ctx,
        &payable,
        &bill,
        previous_total,
        previous_total,
        previous_ledger_total,
        true,
    )?;
    let old_tax_total: f64 = tax_totals.values().map(|v| v.0).sum();
    if !correction_equal(bill.amount_tax, old_tax_total)
        || !total.is_finite()
        || !ledger_total.is_finite()
        || !payable.tax_ids.is_empty()
        || payable.tax_line_id.is_some()
        || payable.tax_group_id.is_some()
    {
        return Err("Bill tax or payable economics do not agree".into());
    }
    let before = serde_json::json!({"quantity": line.quantity, "price_unit": line.price_unit, "discount": line.discount, "subtotal": line.price_subtotal, "total": bill.amount_total});
    let mut updated = line;
    updated.quantity = quantity;
    updated.price_unit = price;
    updated.name = params.name.clone().unwrap_or(updated.name);
    apply_correction_amounts(
        &mut updated,
        subtotal,
        crate::accounting::bill_economics::ledger_amount(subtotal, fx, rounding)?,
        false,
    );
    updated.price_total = proposed.total;
    updated.write_uid = Some(ctx.sender());
    updated.write_date = Some(ctx.timestamp);
    payable.quantity = 1.0;
    payable.price_unit = total;
    apply_correction_amounts(&mut payable, total, ledger_total, true);
    payable.write_uid = Some(ctx.sender());
    payable.write_date = Some(ctx.timestamp);
    source.qty_invoiced = next_billed;
    source.qty_to_invoice = (source.qty_received - next_billed).max(0.0);
    source.match_state =
        crate::purchasing::purchase_orders::compute_line_match_state(&source, tolerance);
    source.write_uid = ctx.sender();
    source.write_date = ctx.timestamp;
    ctx.db.account_move_line().id().update(updated.clone());
    ctx.db.account_move_line().id().update(payable);
    for tax_line in tax_updates {
        ctx.db.account_move_line().id().update(tax_line);
    }
    crate::purchasing::purchase_orders::persist_line_match_state(ctx, &po, source);
    crate::purchasing::purchase_orders::refresh_po_invoice_status(ctx, organization_id, po.id)?;
    compute_invoice_totals_internal(ctx, organization_id, bill.id)?;
    write_business_audit(ctx, organization_id,
        "update_account_move_line", AuditLogParams { company_id: Some(bill.company_id), table_name: "account_move_line", record_id: updated.id, action: "CORRECT_ECONOMICS", old_values: Some(before.to_string()), new_values: Some(serde_json::json!({"quantity": quantity, "price_unit": price, "subtotal": subtotal, "total": total}).to_string()), changed_fields: vec!["quantity".into(), "price_unit".into(), "price_subtotal".into()], metadata: Some(serde_json::json!({"currency_id": bill.currency_id, "company_currency_id": bill.company_currency_id, "fx_rate": fx, "discount": updated.discount, "tax_ids": updated.tax_ids}).to_string()) })?;
    Ok(())
}

fn correction_economics(
    ctx: &ReducerContext,
    bill: &AccountMove,
    line: &AccountMoveLine,
    quantity: f64,
    price: f64,
) -> Result<crate::accounting::bill_economics::BillEconomics, String> {
    let taxes = purchase_bill_tax_rules(ctx, bill.organization_id, bill.company_id, &line.tax_ids)?;
    crate::accounting::bill_economics::calculate(quantity, price, line.discount, &taxes)
}

fn correction_fx(ctx: &ReducerContext, bill: &AccountMove) -> Result<(f64, Option<f64>), String> {
    let created_at = bill
        .create_date
        .ok_or("Bill creation timestamp is unavailable")?;
    let creator = bill.create_uid.ok_or("Bill creator is unavailable")?;
    let creation_events: Vec<_> = ctx
        .db
        .audit_log()
        .audit_by_table()
        .filter(&"account_move".to_string())
        .filter(|event| {
            event.organization_id == bill.organization_id
                && event.company_id == Some(bill.company_id)
                && event.record_id == bill.id
                && event.action == "CREATE"
                && event.timestamp == created_at
                && event.user_identity == creator
        })
        .collect();
    if creation_events.len() != 1 {
        return Err("Bill FX snapshot audit evidence is missing or ambiguous".into());
    }
    let values: serde_json::Value = serde_json::from_str(
        creation_events[0]
            .new_values
            .as_deref()
            .ok_or("Bill FX snapshot audit evidence is missing")?,
    )
    .map_err(|_| "Bill FX snapshot audit evidence is invalid")?;
    let snapshot = values
        .get("fx_snapshot")
        .and_then(serde_json::Value::as_object)
        .ok_or("Bill FX snapshot audit evidence is missing")?;

    let required_u64 = |name: &str| {
        snapshot
            .get(name)
            .and_then(serde_json::Value::as_u64)
            .ok_or_else(|| format!("Bill FX snapshot {name} is invalid"))
    };
    if required_u64("version")? != 1
        || required_u64("from_currency_id")? != bill.currency_id
        || required_u64("to_currency_id")? != bill.company_currency_id
        || snapshot
            .get("as_of_micros")
            .and_then(serde_json::Value::as_i64)
            != Some(
                bill.invoice_date
                    .unwrap_or(bill.date)
                    .to_micros_since_unix_epoch(),
            )
    {
        return Err("Bill FX snapshot does not match the bill identity or date".into());
    }
    let rate = snapshot
        .get("rate")
        .and_then(serde_json::Value::as_f64)
        .filter(|rate| rate.is_finite() && *rate > 0.0)
        .ok_or("Bill FX snapshot rate is invalid")?;
    let rounding = match snapshot.get("company_rounding") {
        Some(serde_json::Value::Null) | None => None,
        Some(value) => Some(
            value
                .as_f64()
                .filter(|rounding| rounding.is_finite() && *rounding > 0.0)
                .ok_or("Bill FX snapshot rounding is invalid")?,
        ),
    };

    if bill.currency_id == bill.company_currency_id {
        if !correction_equal(rate, 1.0)
            || rounding.is_some()
            || snapshot
                .get("source_kind")
                .and_then(serde_json::Value::as_str)
                != Some("identity")
            || !snapshot
                .get("source_id")
                .is_none_or(serde_json::Value::is_null)
        {
            return Err("Bill identity-currency FX snapshot is inconsistent".into());
        }
        return Ok((rate, rounding));
    }

    if snapshot
        .get("source_kind")
        .and_then(serde_json::Value::as_str)
        != Some("currency_rate")
    {
        return Err("Bill foreign-currency FX snapshot source is invalid".into());
    }
    let _source_id = required_u64("source_id")?;
    let source_date_micros = snapshot
        .get("source_date_micros")
        .and_then(serde_json::Value::as_i64)
        .ok_or("Bill FX snapshot source date is invalid")?;
    let source_company_id = match snapshot.get("source_company_id") {
        Some(serde_json::Value::Null) | None => None,
        Some(value) => Some(
            value
                .as_u64()
                .ok_or("Bill FX snapshot source company is invalid")?,
        ),
    };
    if source_date_micros
        > bill
            .invoice_date
            .unwrap_or(bill.date)
            .to_micros_since_unix_epoch()
        || source_company_id.is_some_and(|id| id != bill.company_id)
    {
        return Err("Bill FX snapshot source is inconsistent with the bill".into());
    }
    Ok((rate, rounding))
}

fn correction_equal(actual: f64, expected: f64) -> bool {
    actual.is_finite() && expected.is_finite() && (actual - expected).abs() <= 1e-8
}

fn validate_correction_amounts(
    ctx: &ReducerContext,
    line: &AccountMoveLine,
    bill: &AccountMove,
    amount: f64,
    total: f64,
    ledger: f64,
    credit: bool,
) -> Result<(), String> {
    let sign = if credit { -1.0 } else { 1.0 };
    let account = ctx
        .db
        .account_account()
        .id()
        .find(&line.account_id)
        .ok_or("Correction account unavailable")?;
    let payable = matches!(account.internal_type, Some(AccountTypeInternal::Payable));
    if account.organization_id != bill.organization_id
        || account.company_id != bill.company_id
        || account.deprecated
        || payable != credit
        || matches!(account.internal_type, Some(AccountTypeInternal::Receivable))
        || line.currency_id != bill.currency_id
        || line.company_currency_id != bill.company_currency_id
        || line.currency_id_field != Some(bill.currency_id)
        || line.parent_state != AccountMoveState::Draft
        || line.is_matching
        || line.payment_id.is_some()
        || line.statement_line_id.is_some()
        || line.matching_number.is_some()
        || !correction_equal(line.price_subtotal, amount)
        || !correction_equal(line.price, amount)
        || !correction_equal(line.price_total, total)
        || !correction_equal(line.debit, if credit { 0.0 } else { ledger })
        || !correction_equal(line.credit, if credit { ledger } else { 0.0 })
        || !correction_equal(line.balance, sign * ledger)
        || !correction_equal(line.amount_residual, sign * ledger)
        || !correction_equal(line.amount_currency, sign * amount)
        || !correction_equal(line.amount_residual_currency, sign * amount)
        || !correction_equal(line.debit_currency, if credit { 0.0 } else { amount })
        || !correction_equal(line.credit_currency, if credit { amount } else { 0.0 })
    {
        return Err("Stored bill amounts, reconciliation or currency evidence is inconsistent; refresh and review".into());
    }
    Ok(())
}

fn apply_correction_amounts(line: &mut AccountMoveLine, amount: f64, ledger: f64, credit: bool) {
    let sign = if credit { -1.0 } else { 1.0 };
    line.price = amount;
    line.price_subtotal = amount;
    line.price_total = amount;
    line.debit = if credit { 0.0 } else { ledger };
    line.credit = if credit { ledger } else { 0.0 };
    line.balance = sign * ledger;
    line.amount_currency = sign * amount;
    line.amount_residual = sign * ledger;
    line.amount_residual_currency = sign * amount;
    line.debit_currency = if credit { 0.0 } else { amount };
    line.credit_currency = if credit { amount } else { 0.0 };
}

fn is_po_owned_vendor_bill(
    ctx: &ReducerContext,
    organization_id: u64,
    move_record: &AccountMove,
) -> Result<bool, String> {
    if move_record.move_type != MoveType::InInvoice {
        return Ok(false);
    }
    let owners: Vec<_> = ctx
        .db
        .purchase_order()
        .iter()
        .filter_map(|order| {
            let occurrences = order
                .invoice_ids
                .iter()
                .filter(|id| **id == move_record.id)
                .count();
            (occurrences > 0).then_some((order, occurrences))
        })
        .collect();
    if owners.is_empty() {
        return Ok(false);
    }
    if owners.len() != 1
        || owners[0].1 != 1
        || owners[0].0.organization_id != organization_id
        || owners[0].0.company_id != move_record.company_id
    {
        return Err("PO-owned bill has invalid or cross-scope purchase-order lineage".into());
    }
    Ok(true)
}

#[spacetimedb::reducer]
pub fn update_account_move_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    params: UpdateAccountMoveLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move_line", "write")?;

    let company_id =
        require_explicit_company_id(ctx, organization_id, params.company_id, "move-line update")?;

    let line = ctx
        .db
        .account_move_line()
        .id()
        .find(&line_id)
        .ok_or("Move line not found")?;

    // Check parent move is draft
    let move_record = ctx
        .db
        .account_move()
        .id()
        .find(&line.move_id)
        .ok_or("Parent move not found")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    if move_record.state != AccountMoveState::Draft {
        return Err("Cannot edit lines of a posted move".to_string());
    }

    if line.organization_id != organization_id
        || line.company_id != company_id
        || move_record.organization_id != organization_id
    {
        return Err("Move line does not belong to this scope".into());
    }
    if (params.debit.is_some() || params.credit.is_some())
        && is_po_owned_vendor_bill(ctx, organization_id, &move_record)?
    {
        return Err(
            "PO-owned bill amounts are derived; use the reviewed economic correction path".into(),
        );
    }
    if params.quantity.is_some() || params.price_unit.is_some() {
        return correct_po_bill_line(ctx, organization_id, line, &params);
    }
    if params.expected_quantity.is_some() || params.expected_price_unit.is_some() {
        return Err("Reviewed economic values require an economic correction".into());
    }

    let new_debit = params.debit.unwrap_or(line.debit);
    let new_credit = params.credit.unwrap_or(line.credit);
    let new_balance = new_debit - new_credit;

    let before = accounting_line_change_snapshot(&line)?;
    let metadata_changed = params
        .metadata
        .as_ref()
        .is_some_and(|metadata| metadata != &line.metadata);
    let updated = AccountMoveLine {
        name: params.name.unwrap_or(line.name),
        debit: new_debit,
        credit: new_credit,
        balance: new_balance,
        amount_currency: new_balance,
        amount_residual: new_balance,
        amount_residual_currency: new_balance,
        debit_currency: new_debit,
        credit_currency: new_credit,
        partner_id: params.partner_id.unwrap_or(line.partner_id),
        analytic_account_id: params
            .analytic_account_id
            .unwrap_or(line.analytic_account_id),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: params.metadata.unwrap_or(line.metadata),
        ..line
    };
    let after = accounting_line_change_snapshot(&updated)?;
    let Some(captured) = capture_business_change(
        ctx,
        BusinessChangeInput {
            organization_id,
            company_id,
            resource: "account_move",
            record_id: move_record.id,
            subject_resource: "account_move_line",
            subject_record_id: line_id,
            operation: "update_account_move_line",
            audit_action: "UPDATE",
            before,
            after,
            summary_only_changed_fields: if metadata_changed {
                vec!["metadata"]
            } else {
                vec![]
            },
        },
    )?
    else {
        // A replay of an already-applied value is not another business change.
        return Ok(());
    };
    ctx.db.account_move_line().id().update(updated.clone());
    let mut changes = vec![
        RowChange::upsert_stdb_row(
            "account_move",
            serde_json::json!({"id": move_record.id}),
            &move_record,
        )?,
        RowChange::upsert_stdb_row(
            "account_move_line",
            serde_json::json!({"id": updated.id}),
            &updated,
        )?,
        RowChange::upsert_stdb_row(
            "audit_log",
            serde_json::json!({"id": captured.audit.id}),
            &captured.audit,
        )?,
    ];
    if let Some(change) = &captured.change {
        changes.push(RowChange::upsert_stdb_row(
            "business_change",
            serde_json::json!({"id": change.id}),
            change,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.update_account_move_line".into(),
            correlation_id: captured
                .change
                .as_ref()
                .map(|change| format!("business-change:{}", change.id))
                .unwrap_or_else(|| format!("accounting-audit:{}", captured.audit.id)),
            changes,
        },
    )?;

    Ok(())
}

/// Material fields covered by schema-v1 ordinary draft-line update history.
/// Strings preserve full-width IDs and native decimal representations when
/// values cross the JSON/browser boundary. This is not an approval snapshot.
fn accounting_line_change_snapshot(line: &AccountMoveLine) -> Result<serde_json::Value, String> {
    let amounts = [
        line.debit,
        line.credit,
        line.balance,
        line.amount_currency,
        line.amount_residual,
        line.amount_residual_currency,
        line.debit_currency,
        line.credit_currency,
    ];
    if amounts.iter().any(|amount| !amount.is_finite()) {
        return Err("draft-line change evidence requires finite accounting amounts".into());
    }
    Ok(serde_json::json!({
        "name": line.name,
        "debit": line.debit.to_string(),
        "credit": line.credit.to_string(),
        "balance": line.balance.to_string(),
        "amount_currency": line.amount_currency.to_string(),
        "amount_residual": line.amount_residual.to_string(),
        "amount_residual_currency": line.amount_residual_currency.to_string(),
        "debit_currency": line.debit_currency.to_string(),
        "credit_currency": line.credit_currency.to_string(),
        "partner_id": line.partner_id.map(|id| id.to_string()),
        "analytic_account_id": line.analytic_account_id.map(|id| id.to_string()),
    }))
}

#[spacetimedb::reducer]
pub fn delete_account_move_line(
    ctx: &ReducerContext,
    organization_id: u64,
    line_id: u64,
    params: DeleteAccountMoveLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move_line", "delete")?;

    let company_id = require_explicit_company_id(
        ctx,
        organization_id,
        params.company_id,
        "move-line deletion",
    )?;

    let line = ctx
        .db
        .account_move_line()
        .id()
        .find(&line_id)
        .ok_or("Move line not found")?;

    // Check parent move is draft
    let move_record = ctx
        .db
        .account_move()
        .id()
        .find(&line.move_id)
        .ok_or("Parent move not found")?;

    if move_record.company_id != company_id {
        return Err("Move does not belong to this company".to_string());
    }

    if move_record.state != AccountMoveState::Draft {
        return Err("Cannot delete lines from a posted move".to_string());
    }

    ctx.db.account_move_line().id().delete(&line_id);

    write_business_audit(
        ctx,
        organization_id,
        "delete_account_move_line",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move_line",
            record_id: line_id,
            action: "DELETE",
            old_values: Some(
                serde_json::json!({
                    "name": line.name,
                    "debit": line.debit,
                    "credit": line.credit,
                })
                .to_string(),
            ),
            new_values: None,
            changed_fields: vec!["id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

// ── Billing flow reducers ─────────────────────────────────────────────────────

// A Production & Jobs retry must never invoice a later delivery on the same
// order. Check the original invoice set in the reducer transaction, including
// when two API calls overlap after a lost response. Other callers are unchanged.
fn validate_job_invoice_baseline(
    metadata: Option<&str>,
    company: u64,
    order: u64,
    invoices: &[u64],
) -> Result<(), String> {
    let Some(value) = metadata.and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
    else {
        return Ok(());
    };
    let Some(job) = value.get("productionJobInvoice") else {
        return Ok(());
    };
    if job["companyId"].as_u64() != Some(company)
        || job["orderId"].as_u64() != Some(order)
        || job["key"].as_str().is_none_or(str::is_empty)
        || job["invoiceIds"] != serde_json::json!(invoices)
    {
        return Err(
            "Job invoicing requires the original company, order and invoice history".into(),
        );
    }
    Ok(())
}

#[cfg(test)]
#[test]
fn job_invoice_guard_rejects_rebilling_later_deliveries() {
    let marker =
        r#"{"productionJobInvoice":{"key":"once","companyId":2,"orderId":8,"invoiceIds":[1]}}"#;
    assert!(validate_job_invoice_baseline(Some(marker), 2, 8, &[1]).is_ok());
    assert!(validate_job_invoice_baseline(Some(marker), 2, 8, &[1, 2]).is_err());
    assert!(validate_job_invoice_baseline(Some(marker), 3, 8, &[1]).is_err());
    assert!(validate_job_invoice_baseline(Some(marker), 2, 9, &[1]).is_err());
    assert!(validate_job_invoice_baseline(Some("Order note"), 2, 8, &[1, 2]).is_ok());
}

/// Create a customer invoice (OutInvoice) from a confirmed Sale Order.
///
/// Returns an error if there are no lines to invoice.
#[spacetimedb::reducer]
pub fn create_invoice_from_sale_order(
    ctx: &ReducerContext,
    organization_id: u64,
    sale_order_id: u64,
    params: CreateInvoiceFromSaleOrderParams,
) -> Result<(), String> {
    let mut business_audit_changes = Vec::new();
    check_permission(ctx, organization_id, "account_move", "create")?;

    let order = ctx
        .db
        .sale_order()
        .id()
        .find(&sale_order_id)
        .ok_or("Sale order not found")?;

    if order.organization_id != organization_id {
        return Err("Sale order does not belong to this organization".to_string());
    }

    use crate::types::SaleState;
    if order.state != SaleState::Sale && order.state != SaleState::Done {
        return Err("Sale order must be confirmed before invoicing".to_string());
    }

    let billing = super::sales_receipts::Billing::check(ctx, &order, &params)?;
    if matches!(billing, super::sales_receipts::Billing::Replay) {
        return Ok(());
    }
    validate_job_invoice_baseline(
        params.metadata.as_deref(),
        order.company_id,
        order.id,
        &order.invoice_ids,
    )?;

    // Delivery-based policy: refresh qty_to_invoice from delivered residual before selecting lines.
    if order.invoice_policy == "delivery" {
        for line in ctx
            .db
            .sale_order_line()
            .order_line_by_order()
            .filter(&sale_order_id)
        {
            if line.display_type.is_some() {
                continue;
            }
            let qty_to_invoice = (line.qty_delivered - line.qty_invoiced).max(0.0);
            if (qty_to_invoice - line.qty_to_invoice).abs() > f64::EPSILON {
                ctx.db.sale_order_line().id().update(SaleOrderLine {
                    qty_to_invoice,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..line
                });
            }
        }
    }

    let invoiceable_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .order_line_by_order()
        .filter(&sale_order_id)
        .filter(|l| billing.quantity(l.id, l.qty_to_invoice) > 0.0 && l.display_type.is_none())
        .collect();

    if invoiceable_lines.is_empty() {
        return Err("No lines to invoice on this sale order".to_string());
    }

    let journal =
        load_active_journal_in_scope(ctx, organization_id, order.company_id, params.journal_id)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&order.company_id)
        .ok_or("Company not found")?;

    let partner_display_name = ctx
        .db
        .contact()
        .id()
        .find(&order.partner_invoice_id)
        .map(|c| c.display_name.clone());

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(), // auto-assigned on post
        ref_: order.client_order_ref.clone(),
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: order.payment_term_id,
        invoice_origin: Some(format!("SO{}", sale_order_id)),
        invoice_partner_display_name: partner_display_name.clone(),
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: Some(order.partner_shipping_id),
        sale_order_id: Some(sale_order_id),
        partner_id: Some(order.partner_invoice_id),
        commercial_partner_id: Some(order.partner_invoice_id),
        partner_bank_id: None,
        fiscal_position_id: order.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: order.incoterm_id,
        incoterm_location: order.incoterm_location.clone(),
        campaign_id: order.campaign_id,
        source_id: order.source_id,
        medium_id: order.medium_id,
        company_id: order.company_id,
        journal_id: params.journal_id,
        currency_id: journal.currency_id.unwrap_or(order.currency_id),
        company_currency_id: company.currency_id,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: journal.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: capture_invoice_metadata_for_move(
            ctx,
            organization_id,
            order.company_id,
            &MoveType::OutInvoice,
            Some(order.partner_invoice_id),
            if matches!(billing, super::sales_receipts::Billing::Native) {
                params.metadata.as_deref().or(order.note.as_deref())
            } else {
                order.note.as_deref()
            },
        )?,
    });

    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let invoice_line_count = invoiceable_lines.len();

    for (seq, line) in invoiceable_lines.into_iter().enumerate() {
        let qty = billing.quantity(line.id, line.qty_to_invoice);
        let subtotal = qty * line.price_unit * (1.0 - line.discount / 100.0);
        let tax_amount = calculate_tax(ctx, &line.tax_id, subtotal);
        let tax_ids = line.tax_id.clone();
        let analytic_tag_ids = line.analytic_tag_ids.clone();
        let is_downpayment = line.is_downpayment;
        let product_id = line.product_id;
        let product_uom = line.product_uom;
        let line_name = line.name.clone();
        let line_discount = line.discount;
        let qty_invoiced_prev = line.qty_invoiced;

        let mut line_params = params.income_line.clone();
        line_params.account_id = params.default_income_account_id;
        line_params.name = line_name;
        line_params.debit = 0.0;
        line_params.credit = subtotal;
        line_params.sequence = seq as u32;
        line_params.quantity = qty;
        line_params.price_unit = line.price_unit;
        line_params.discount = line_discount;
        line_params.tax_ids = tax_ids;
        // Always take tags from the sale line — do not treat template `[]` as preserve.
        line_params.analytic_tag_ids = analytic_tag_ids;
        if line_params.partner_id.is_none() {
            line_params.partner_id = Some(order.partner_invoice_id);
        }
        line_params.product_id = Some(product_id);
        line_params.product_uom_id = Some(product_uom);
        line_params.is_downpayment = is_downpayment;
        if line_params.analytic_account_id.is_none() {
            line_params.analytic_account_id = order.analytic_account_id;
        }

        insert_draft_account_move_line(ctx, &move_record, line_params)?;

        ctx.db
            .sale_order_line()
            .id()
            .update(crate::sales::sales_core::SaleOrderLine {
                qty_invoiced: qty_invoiced_prev + qty,
                qty_to_invoice: line.qty_to_invoice - qty,
                invoice_status: if qty < line.qty_to_invoice {
                    LineInvoiceStatus::ToInvoice
                } else {
                    LineInvoiceStatus::Invoiced
                },
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..line
            });

        amount_untaxed += subtotal;
        amount_tax += tax_amount;
    }

    let amount_total = amount_untaxed + amount_tax;

    let mut receivable_params = params.receivable_line.clone();
    receivable_params.debit = amount_total;
    receivable_params.credit = 0.0;
    receivable_params.sequence = invoice_line_count as u32;
    receivable_params.quantity = 1.0;
    receivable_params.price_unit = amount_total;
    if receivable_params.name.is_empty() {
        receivable_params.name = partner_display_name
            .clone()
            .unwrap_or_else(|| "Accounts Receivable".to_string());
    }
    if receivable_params.partner_id.is_none() {
        receivable_params.partner_id = Some(order.partner_invoice_id);
    }
    insert_draft_account_move_line(ctx, &move_record, receivable_params)?;

    // Update AccountMove totals
    ctx.db.account_move().id().update(AccountMove {
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..move_record.clone()
    });

    // Determine new invoice_status. `Invoiced` means every product line is billed in full; it must
    // not be inferred from "nothing billable right now", which is also true while the rest of the
    // order is still undelivered under the delivery policy. In that case the order is `NoInvoice`
    // (nothing to bill yet) and a later delivery moves it back to `ToInvoice`. Marking it
    // `Invoiced` would stay sticky and block billing the remainder.
    let (any_remaining, fully_invoiced) = {
        let mut any_remaining = false;
        let mut fully_invoiced = true;
        for l in ctx
            .db
            .sale_order_line()
            .order_line_by_order()
            .filter(&sale_order_id)
            .filter(|l| l.display_type.is_none())
        {
            any_remaining |= l.qty_to_invoice > 0.0;
            if !l.is_downpayment && l.qty_invoiced + 1e-9 < l.product_uom_qty {
                fully_invoiced = false;
            }
        }
        (any_remaining, fully_invoiced)
    };

    let new_invoice_status = if any_remaining {
        InvoiceStatus::ToInvoice
    } else if fully_invoiced {
        InvoiceStatus::Invoiced
    } else {
        InvoiceStatus::NoInvoice
    };

    // Update SaleOrder
    let mut updated_invoice_ids = order.invoice_ids.clone();
    updated_invoice_ids.push(move_record.id);
    let new_invoice_count = order.invoice_count + 1;
    let company_id = order.company_id;

    ctx.db
        .sale_order()
        .id()
        .update(crate::sales::sales_core::SaleOrder {
            invoice_ids: updated_invoice_ids,
            invoice_count: new_invoice_count,
            invoice_status: new_invoice_status,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..order
        });

    billing.save(ctx, organization_id, company_id, move_record.id);

    business_audit_changes.extend(capture_business_audit(
        ctx,
        organization_id,
        "create_invoice_from_sale_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "sale_order_id": sale_order_id,
                    "amount_total": amount_total,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "sale_order_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?);

    let committed_order = ctx
        .db
        .sale_order()
        .id()
        .find(&sale_order_id)
        .ok_or("Sale order disappeared before commit recording")?;
    let committed_move = ctx
        .db
        .account_move()
        .id()
        .find(&move_record.id)
        .ok_or("Invoice disappeared before commit recording")?;
    let mut committed_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_record.id)
        .collect();
    committed_lines.sort_by_key(|line| line.id);
    let mut committed_sale_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .order_line_by_order()
        .filter(&sale_order_id)
        .collect();
    committed_sale_lines.sort_by_key(|line| line.id);
    let mut changes = vec![
        RowChange::upsert_stdb_row(
            "sale_order",
            serde_json::json!({"id": committed_order.id}),
            &committed_order,
        )?,
        RowChange::upsert_stdb_row(
            "account_move",
            serde_json::json!({"id": committed_move.id}),
            &committed_move,
        )?,
    ];
    for line in &committed_lines {
        changes.push(RowChange::upsert_stdb_row(
            "account_move_line",
            serde_json::json!({"id": line.id}),
            line,
        )?);
    }
    for line in &committed_sale_lines {
        changes.push(RowChange::upsert_stdb_row(
            "sale_order_line",
            serde_json::json!({"id": line.id}),
            line,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.create_invoice_from_sale_order".to_string(),
            correlation_id: format!("sale-order:{sale_order_id}:invoice:{}", move_record.id),
            changes: merge_business_audit_changes(changes, business_audit_changes)?,
        },
    )?;

    log::info!(
        "Created invoice {} for sale order {}",
        move_record.id,
        sale_order_id
    );
    Ok(())
}

fn purchase_bill_tax_rules(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    ids: &[u64],
) -> Result<Vec<crate::accounting::bill_economics::PercentageTax>, String> {
    let mut taxes = Vec::with_capacity(ids.len());
    for id in ids {
        let tax = require_active_tax(ctx, organization_id, company_id, *id, "vendor bill")?;
        if tax.amount_type != crate::types::TaxAmountType::Percent
            || !matches!(tax.type_tax_use, TaxTypeUse::Purchase | TaxTypeUse::None)
            || tax.include_base_amount
            || tax.has_negative_factor
            || !tax.invoice_repartition_line_ids.is_empty()
        {
            return Err(
                "vendor bills support non-compounding percentage purchase taxes only".into(),
            );
        }
        taxes.push(crate::accounting::bill_economics::PercentageTax {
            id: *id,
            rate: tax.amount,
            included: tax.price_include,
        });
    }
    Ok(taxes)
}

#[derive(Clone, Copy)]
struct PurchaseBillFx {
    rate: f64,
    company_rounding: Option<f64>,
    source_id: Option<u64>,
    source_date: Option<Timestamp>,
    source_company_id: Option<u64>,
}

fn validate_uniform_po_tax_evidence(
    lines: &[crate::purchasing::purchase_orders::PurchaseOrderLine],
) -> Result<(), String> {
    validate_uniform_tax_evidence_values(
        lines
            .iter()
            .map(|line| (line.product_qty, line.price_unit, line.price_tax)),
    )
}

fn validate_uniform_tax_evidence_values(
    lines: impl IntoIterator<Item = (f64, f64, f64)>,
) -> Result<(), String> {
    let mut effective_rate: Option<f64> = None;
    for (quantity, price, tax) in lines {
        let gross = quantity * price;
        if !gross.is_finite() || !tax.is_finite() || tax < 0.0 {
            return Err("PO line tax evidence is invalid".into());
        }
        if gross.abs() <= 1e-12 {
            if tax.abs() > 1e-8 {
                return Err("zero-value PO line carries unexplained tax evidence".into());
            }
            continue;
        }
        let rate = tax / gross;
        if let Some(expected) = effective_rate {
            if (rate - expected).abs() > 1e-8 {
                return Err("PO lines have mixed tax evidence; per-line tax identities are required before billing".into());
            }
        } else {
            effective_rate = Some(rate);
        }
    }
    Ok(())
}

#[cfg(test)]
mod po_tax_evidence_tests {
    use super::validate_uniform_tax_evidence_values;

    #[test]
    fn mixed_line_tax_evidence_fails_closed() {
        assert!(
            validate_uniform_tax_evidence_values([(1.0, 100.0, 20.0), (1.0, 50.0, 10.0)]).is_ok()
        );
        let error = validate_uniform_tax_evidence_values([(1.0, 100.0, 20.0), (1.0, 50.0, 0.0)])
            .unwrap_err();
        assert!(error.contains("per-line tax identities"));
    }
}

fn purchase_bill_fx(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    currency_id: u64,
    company_currency_id: u64,
    invoice_date: Timestamp,
) -> Result<PurchaseBillFx, String> {
    require_company_in_organization(ctx, organization_id, company_id)?;
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("bill company unavailable")?;
    if company.currency_id != company_currency_id {
        return Err("bill company currency is inconsistent".into());
    }
    if currency_id == company_currency_id {
        return Ok(PurchaseBillFx {
            rate: 1.0,
            company_rounding: None,
            source_id: None,
            source_date: None,
            source_company_id: None,
        });
    }

    crate::core::reference::require_active_currency_for_organization(
        ctx,
        organization_id,
        currency_id,
    )?;
    let company_currency = crate::core::reference::require_active_currency_for_organization(
        ctx,
        organization_id,
        company_currency_id,
    )?;
    let resolved = crate::core::reference::resolve_currency_rate_snapshot_as_of(
        ctx,
        organization_id,
        company_id,
        currency_id,
        company_currency_id,
        invoice_date,
    )?;
    Ok(PurchaseBillFx {
        rate: resolved.rate,
        company_rounding: Some(company_currency.rounding_factor),
        source_id: resolved.source_id,
        source_date: resolved.source_date,
        source_company_id: resolved.source_company_id,
    })
}

fn set_bill_line_amounts(
    line: &mut AccountMoveLine,
    document_amount: f64,
    ledger_amount: f64,
    credit: bool,
) {
    let sign = if credit { -1.0 } else { 1.0 };
    line.price = document_amount;
    line.price_subtotal = document_amount;
    line.price_total = document_amount;
    line.debit = if credit { 0.0 } else { ledger_amount };
    line.credit = if credit { ledger_amount } else { 0.0 };
    line.balance = sign * ledger_amount;
    line.amount_currency = sign * document_amount;
    line.amount_residual = sign * ledger_amount;
    line.amount_residual_currency = sign * document_amount;
    line.debit_currency = if credit { 0.0 } else { document_amount };
    line.credit_currency = if credit { document_amount } else { 0.0 };
}

/// Create a vendor bill (InInvoice) from a confirmed Purchase Order.
///
/// Lines are created for any PO line where `qty_received > qty_invoiced`.
/// Returns an error if there are no uninvoiced received quantities.
#[spacetimedb::reducer]
pub fn create_bill_from_purchase_order(
    ctx: &ReducerContext,
    organization_id: u64,
    purchase_order_id: u64,
    params: CreateBillFromPurchaseOrderParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let po = ctx
        .db
        .purchase_order()
        .id()
        .find(&purchase_order_id)
        .ok_or("Purchase order not found")?;

    if po.organization_id != organization_id {
        return Err("Purchase order does not belong to this organization".to_string());
    }

    use crate::types::PoState;
    if po.state != PoState::Purchase && po.state != PoState::Done {
        return Err("Purchase order must be confirmed before billing".to_string());
    }

    let order_lines: Vec<_> = ctx
        .db
        .purchase_order_line()
        .purchase_order_line_by_order()
        .filter(&purchase_order_id)
        .collect();

    for line in &order_lines {
        if line.organization_id != organization_id
            || line.company_id != po.company_id
            || line.currency_id != po.currency_id
            || line.partner_id != po.partner_id
            || !line.qty_received.is_finite()
            || !line.qty_invoiced.is_finite()
            || line.qty_received < 0.0
            || line.qty_invoiced < 0.0
        {
            return Err("PO bill source scope or quantities are inconsistent".into());
        }
    }
    let billable_lines: Vec<_> = order_lines
        .into_iter()
        .filter(|line| line.qty_received > line.qty_invoiced)
        .collect();

    if billable_lines.is_empty() {
        return Err("No received quantity to bill on this purchase order".to_string());
    }
    validate_uniform_po_tax_evidence(&billable_lines)?;

    let journal =
        load_active_journal_in_scope(ctx, organization_id, po.company_id, params.journal_id)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&po.company_id)
        .ok_or("Company not found")?;

    let workflow_superuser_bypass =
        crate::workflow::authorization::require_workflow_company_access(
            ctx,
            organization_id,
            po.company_id,
            ctx.sender(),
        )?;
    if journal
        .currency_id
        .is_some_and(|id| id != po.currency_id && id != company.currency_id)
    {
        return Err("purchase journal currency is incompatible with the PO".into());
    }

    let expense_account = require_active_account(
        ctx,
        organization_id,
        po.company_id,
        params.default_expense_account_id,
        "expense",
    )?;
    let payable_account = require_active_account(
        ctx,
        organization_id,
        po.company_id,
        params.payable_line.account_id,
        "payable",
    )?;
    if matches!(
        expense_account.internal_type,
        Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
    ) || payable_account.internal_type != Some(AccountTypeInternal::Payable)
    {
        return Err("vendor bill expense/payable account roles are invalid".into());
    }

    for template in [&params.expense_line, &params.payable_line] {
        if template.tax_line_id.is_some()
            || template.tax_group_id.is_some()
            || template.tax_repartition_line_id.is_some()
            || template.display_type.is_some()
            || template.payment_id.is_some()
            || template.statement_line_id.is_some()
            || template.matching_number.is_some()
            || template.is_downpayment
        {
            return Err(
                "PO bills cannot inherit tax journal, display, or payment identities from templates"
                    .into(),
            );
        }
    }
    if params.expense_line.exclude_from_invoice_tab
        || params.expense_line.discount != 0.0
        || params.payable_line.discount != 0.0
        || !params.payable_line.tax_ids.is_empty()
        || params.payable_line.product_id.is_some()
    {
        return Err(
            "PO bill templates require zero discount, expense visibility, and a plain payable until PO lines retain discount evidence".into(),
        );
    }

    let fx_snapshot = purchase_bill_fx(
        ctx,
        organization_id,
        po.company_id,
        po.currency_id,
        company.currency_id,
        params.invoice_date,
    )?;
    let taxes = purchase_bill_tax_rules(
        ctx,
        organization_id,
        po.company_id,
        &params.expense_line.tax_ids,
    )?;

    let mut tax_accounts = std::collections::BTreeMap::new();
    for rule in &taxes {
        let tax = require_active_tax(ctx, organization_id, po.company_id, rule.id, "vendor bill")?;
        let group_id = tax
            .tax_group_id
            .ok_or("selected purchase tax needs a configured input-tax group")?;
        let group = ctx
            .db
            .account_tax_group()
            .id()
            .find(&group_id)
            .ok_or("input-tax group unavailable")?;
        if group.organization_id != organization_id || group.company_id != po.company_id {
            return Err("input-tax group is outside the bill company".into());
        }
        let account_id = group
            .tax_receivable_account_id
            .ok_or("tax group needs an input-tax account")?;
        let account =
            require_active_account(ctx, organization_id, po.company_id, account_id, "input tax")?;
        if account.internal_group != Some(crate::types::AccountInternalGroup::Asset)
            || matches!(
                account.internal_type,
                Some(AccountTypeInternal::Receivable | AccountTypeInternal::Payable)
            )
        {
            return Err(
                "input-tax account must be an asset account outside receivable/payable control"
                    .into(),
            );
        }
        tax_accounts.insert(rule.id, (account_id, group_id));
    }

    let mut planned_lines = Vec::with_capacity(billable_lines.len());
    let mut tax_totals = std::collections::BTreeMap::<u64, (f64, f64)>::new();
    let mut document_total = 0.0;
    let mut ledger_total = 0.0;
    for line in billable_lines {
        let quantity = line.qty_received - line.qty_invoiced;
        let economics = crate::accounting::bill_economics::calculate(
            quantity,
            line.price_unit,
            params.expense_line.discount,
            &taxes,
        )?;
        let tax_amount: f64 = economics.taxes.values().sum();
        crate::accounting::bill_economics::validate_po_tax_evidence(
            line.price_tax,
            line.product_qty,
            quantity,
            params.expense_line.discount,
            tax_amount,
        )?;
        let ledger_subtotal = crate::accounting::bill_economics::ledger_amount(
            economics.subtotal,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
        document_total += economics.total;
        ledger_total += ledger_subtotal;
        for (tax_id, amount) in &economics.taxes {
            let aggregate = tax_totals.entry(*tax_id).or_default();
            aggregate.0 += amount;
            aggregate.1 += economics.subtotal;
        }
        planned_lines.push((line, quantity, economics, ledger_subtotal));
    }
    for (amount, _) in tax_totals.values() {
        ledger_total += crate::accounting::bill_economics::ledger_amount(
            *amount,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
    }
    validate_pilot_money_amount("vendor bill total", document_total)?;
    validate_pilot_money_amount("vendor bill company total", ledger_total)?;

    let partner_display_name = ctx
        .db
        .contact()
        .id()
        .find(&po.partner_id)
        .map(|c| c.display_name.clone());

    let move_record = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: po.partner_ref.clone(),
        move_type: MoveType::InInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: Some(params.invoice_date),
        invoice_date_due: None,
        invoice_payment_term_id: po.payment_term_id,
        invoice_origin: Some(format!("PO{}", purchase_order_id)),
        invoice_partner_display_name: partner_display_name.clone(),
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(po.partner_id),
        commercial_partner_id: Some(po.partner_id),
        partner_bank_id: None,
        fiscal_position_id: po.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: po.incoterm_id,
        incoterm_location: po.incoterm_location.clone(),
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id: po.company_id,
        journal_id: params.journal_id,
        currency_id: po.currency_id,
        company_currency_id: company.currency_id,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: journal.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: crate::documents::invoice_profile::without_invoice_document_metadata(
            params.metadata.as_deref().or(po.notes.as_deref()),
        ),
    });

    let bill_line_count = planned_lines.len();
    for (seq, (line, quantity, economics, ledger_subtotal)) in planned_lines.into_iter().enumerate()
    {
        let analytic_tag_ids = line.analytic_tag_ids.clone();
        let account_analytic_id = line.account_analytic_id;
        let product_id = line.product_id;
        let product_uom = line.product_uom;
        let price_unit = line.price_unit;
        let qty_invoiced_prev = line.qty_invoiced;
        let product_qty = line.product_qty;

        let mut line_params = params.expense_line.clone();
        line_params.account_id = params.default_expense_account_id;
        line_params.name = format!("Product {}", product_id);
        line_params.debit = ledger_subtotal;
        line_params.credit = 0.0;
        line_params.sequence = seq as u32;
        line_params.quantity = quantity;
        line_params.price_unit = price_unit;
        line_params.partner_id = Some(po.partner_id);
        line_params.product_id = Some(product_id);
        line_params.product_uom_id = Some(product_uom);
        if line_params.analytic_account_id.is_none() {
            line_params.analytic_account_id = account_analytic_id;
        }
        // Always take tags from the PO line — do not treat template `[]` as preserve.
        line_params.analytic_tag_ids = analytic_tag_ids;

        let mut created_line = insert_draft_account_move_line(ctx, &move_record, line_params)?;
        set_bill_line_amounts(
            &mut created_line,
            economics.subtotal,
            ledger_subtotal,
            false,
        );
        created_line.price_total = economics.total;
        ctx.db.account_move_line().id().update(created_line.clone());
        let mut invoice_lines = line.invoice_lines.clone();
        // Capture provenance while the exact source and inserted row are both known.
        if !invoice_lines.contains(&created_line.id) {
            invoice_lines.push(created_line.id);
        }

        ctx.db.purchase_order_line().id().update(
            crate::purchasing::purchase_orders::PurchaseOrderLine {
                invoice_lines,
                qty_invoiced: qty_invoiced_prev + quantity,
                qty_to_invoice: (product_qty - (qty_invoiced_prev + quantity)).max(0.0),
                write_uid: ctx.sender(),
                write_date: ctx.timestamp,
                ..line
            },
        );
    }

    for (offset, (tax_id, (amount, base))) in tax_totals.iter().enumerate() {
        let (account_id, group_id) = tax_accounts[tax_id];
        let ledger_amount = crate::accounting::bill_economics::ledger_amount(
            *amount,
            fx_snapshot.rate,
            fx_snapshot.company_rounding,
        )?;
        let mut tax_params = crate::accounting::line_params::journal_line_params(
            account_id,
            format!("Purchase tax {tax_id}"),
            ledger_amount,
            0.0,
            (bill_line_count + offset) as u32,
        );
        tax_params.quantity = 1.0;
        tax_params.price_unit = *amount;
        tax_params.partner_id = Some(po.partner_id);
        tax_params.tax_line_id = Some(*tax_id);
        tax_params.tax_group_id = Some(group_id);
        tax_params.exclude_from_invoice_tab = true;
        let mut tax_line = insert_draft_account_move_line(ctx, &move_record, tax_params)?;
        set_bill_line_amounts(&mut tax_line, *amount, ledger_amount, false);
        tax_line.tax_base_amount = *base;
        ctx.db.account_move_line().id().update(tax_line);
    }

    let mut payable_params = params.payable_line.clone();
    payable_params.credit = ledger_total;
    payable_params.debit = 0.0;
    payable_params.sequence = (bill_line_count + tax_totals.len()) as u32;
    payable_params.quantity = 1.0;
    payable_params.price_unit = document_total;
    if payable_params.name.is_empty() {
        payable_params.name = partner_display_name
            .clone()
            .unwrap_or_else(|| "Accounts Payable".to_string());
    }
    payable_params.partner_id = Some(po.partner_id);
    let mut payable = insert_draft_account_move_line(ctx, &move_record, payable_params)?;
    set_bill_line_amounts(&mut payable, document_total, ledger_total, true);
    ctx.db.account_move_line().id().update(payable);

    compute_invoice_totals_internal(ctx, organization_id, move_record.id)?;

    // Preserve exact bill relations; Purchasing owns derived invoice coverage.
    let mut updated_invoice_ids = po.invoice_ids.clone();
    updated_invoice_ids.push(move_record.id);
    let new_invoice_count = po.invoice_count + 1;
    let company_id = po.company_id;

    ctx.db
        .purchase_order()
        .id()
        .update(crate::purchasing::purchase_orders::PurchaseOrder {
            invoice_ids: updated_invoice_ids,
            invoice_count: new_invoice_count,
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..po
        });
    crate::purchasing::purchase_orders::refresh_po_invoice_status(
        ctx,
        organization_id,
        purchase_order_id,
    )?;

    write_business_audit(
        ctx,
        organization_id,
        "create_bill_from_purchase_order",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_record.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "InInvoice",
                    "purchase_order_id": purchase_order_id,
                    "amount_total": document_total,
                    "company_amount_total": ledger_total,
                    "currency_id": move_record.currency_id,
                    "fx_rate": fx_snapshot.rate,
                    "fx_snapshot": {
                        "version": 1,
                        "rate": fx_snapshot.rate,
                        "company_rounding": fx_snapshot.company_rounding,
                        "source_kind": if fx_snapshot.source_id.is_some() { "currency_rate" } else { "identity" },
                        "source_id": fx_snapshot.source_id,
                        "source_date_micros": fx_snapshot.source_date.map(|date| date.to_micros_since_unix_epoch()),
                        "source_company_id": fx_snapshot.source_company_id,
                        "as_of_micros": params.invoice_date.to_micros_since_unix_epoch(),
                        "from_currency_id": move_record.currency_id,
                        "to_currency_id": move_record.company_currency_id,
                    },
                    "tax_ids": params.expense_line.tax_ids,
                    "discount": params.expense_line.discount,
                    "workflow_superuser_bypass": workflow_superuser_bypass,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "purchase_order_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    log::info!(
        "Created bill {} for purchase order {}",
        move_record.id,
        purchase_order_id
    );
    Ok(())
}

fn inverted_move_line_params(line: &AccountMoveLine, sequence: u32) -> AddAccountMoveLineParams {
    AddAccountMoveLineParams {
        account_id: line.account_id,
        name: if line.name.starts_with("Credit: ") {
            line.name.clone()
        } else {
            format!("Credit: {}", line.name)
        },
        debit: line.credit,
        credit: line.debit,
        sequence,
        quantity: line.quantity,
        price_unit: line.price_unit,
        discount: line.discount,
        tax_ids: line.tax_ids.clone(),
        partner_id: line.partner_id,
        product_id: line.product_id,
        product_uom_id: line.product_uom_id,
        product_category_id: line.product_category_id,
        analytic_account_id: line.analytic_account_id,
        analytic_tag_ids: line.analytic_tag_ids.clone(),
        display_type: line.display_type.clone(),
        is_downpayment: line.is_downpayment,
        exclude_from_invoice_tab: line.exclude_from_invoice_tab,
        blocked: line.blocked,
        group_tax_id: line.group_tax_id,
        tax_line_id: line.tax_line_id,
        tax_group_id: line.tax_group_id,
        tax_repartition_line_id: line.tax_repartition_line_id,
        tax_audit: line.tax_audit.clone(),
        reconcile_model_id: line.reconcile_model_id,
        payment_id: line.payment_id,
        statement_line_id: line.statement_line_id,
        matching_number: line.matching_number.clone(),
        matching_label: line.matching_label.clone(),
        expected_pay_date: line.expected_pay_date,
        expected_pay_date_currency_id: line.expected_pay_date_currency_id,
        expected_pay_date_amount: line.expected_pay_date_amount,
        expected_pay_date_residual: line.expected_pay_date_residual,
        metadata: line.metadata.clone(),
    }
}

/// Create a draft customer credit note (OutRefund) reversing a posted customer invoice.
#[spacetimedb::reducer]
pub fn create_credit_note_from_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    invoice_id: u64,
    params: CreateCreditNoteParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let source = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_id)
        .ok_or("Invoice not found")?;

    if source.organization_id != organization_id {
        return Err("Invoice does not belong to this organization".to_string());
    }
    if source.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }

    if source.move_type != MoveType::OutInvoice {
        return Err("Credit notes can only be created from customer invoices".to_string());
    }

    if source.state != AccountMoveState::Posted {
        return Err("Invoice must be posted before creating a credit note".to_string());
    }

    let all_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice_id)
        .collect();

    if all_lines.is_empty() {
        return Err("Invoice has no lines".to_string());
    }

    let metadata = Some(
        serde_json::json!({
            "reversed_entry_id": invoice_id,
            "reason": params.reason,
        })
        .to_string(),
    );
    let metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        company_id,
        &MoveType::OutRefund,
        source.partner_id,
        metadata.as_deref(),
    )?;

    let credit_note = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: source.ref_.clone(),
        move_type: MoveType::OutRefund,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: ctx.timestamp,
        invoice_date: source.invoice_date,
        invoice_date_due: source.invoice_date_due,
        invoice_payment_term_id: source.invoice_payment_term_id,
        invoice_origin: Some(format!("Reversal of {}", source.name)),
        invoice_partner_display_name: source.invoice_partner_display_name.clone(),
        invoice_cash_rounding_id: source.invoice_cash_rounding_id,
        payment_reference: source.payment_reference.clone(),
        partner_shipping_id: source.partner_shipping_id,
        sale_order_id: source.sale_order_id,
        partner_id: source.partner_id,
        commercial_partner_id: source.commercial_partner_id,
        partner_bank_id: source.partner_bank_id,
        fiscal_position_id: source.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: source.invoice_incoterm_id,
        incoterm_location: source.incoterm_location.clone(),
        campaign_id: source.campaign_id,
        source_id: source.source_id,
        medium_id: source.medium_id,
        company_id: source.company_id,
        journal_id: source.journal_id,
        currency_id: source.currency_id,
        company_currency_id: source.company_currency_id,
        amount_untaxed: 0.0,
        amount_tax: 0.0,
        amount_total: 0.0,
        amount_residual: 0.0,
        amount_untaxed_signed: 0.0,
        amount_tax_signed: 0.0,
        amount_total_signed: 0.0,
        amount_total_in_currency_signed: 0.0,
        amount_residual_signed: 0.0,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: source.restrict_mode_hash_table,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: metadata.clone(),
    });

    let full_reversal = params.line_ids.is_empty();
    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let amount_total;
    let mut sequence = 0u32;

    if full_reversal {
        for line in &all_lines {
            insert_draft_account_move_line(
                ctx,
                &credit_note,
                inverted_move_line_params(line, sequence),
            )?;
            sequence += 1;
        }
        amount_untaxed = source.amount_untaxed;
        amount_tax = source.amount_tax;
        amount_total = source.amount_total;
    } else {
        let selected: Vec<_> = all_lines
            .iter()
            .filter(|line| params.line_ids.contains(&line.id))
            .collect();

        if selected.is_empty() {
            return Err("No matching invoice lines found for credit note".to_string());
        }

        let mut receivable_credit = 0.0f64;
        for line in selected {
            let line_amount = line.debit.max(line.credit).max(line.price_subtotal.abs());
            receivable_credit += line_amount;
            if line.product_id.is_some() && line.display_type.is_none() {
                amount_untaxed += line.price_subtotal.abs();
            }
            insert_draft_account_move_line(
                ctx,
                &credit_note,
                inverted_move_line_params(line, sequence),
            )?;
            sequence += 1;
        }

        let receivable_source = all_lines
            .iter()
            .find(|line| line.product_id.is_none() && line.debit > line.credit)
            .or_else(|| all_lines.iter().find(|line| line.debit > line.credit));

        let receivable_account_id = receivable_source
            .map(|line| line.account_id)
            .ok_or("Could not resolve receivable account on source invoice")?;

        let receivable_partner = receivable_source
            .and_then(|line| line.partner_id)
            .or(source.partner_id);

        insert_draft_account_move_line(
            ctx,
            &credit_note,
            AddAccountMoveLineParams {
                account_id: receivable_account_id,
                name: format!(
                    "Credit: {}",
                    source
                        .invoice_partner_display_name
                        .clone()
                        .unwrap_or_else(|| "Accounts Receivable".to_string())
                ),
                debit: 0.0,
                credit: receivable_credit,
                sequence,
                quantity: 1.0,
                price_unit: receivable_credit,
                discount: 0.0,
                tax_ids: Vec::new(),
                partner_id: receivable_partner,
                product_id: None,
                product_uom_id: None,
                product_category_id: None,
                analytic_account_id: None,
                analytic_tag_ids: Vec::new(),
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
            },
        )?;

        amount_total = receivable_credit;
    }

    ctx.db.account_move().id().update(AccountMove {
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..credit_note.clone()
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_credit_note_from_invoice",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: credit_note.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutRefund",
                    "reversed_entry_id": invoice_id,
                    "amount_total": amount_total,
                    "reason": params.reason,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "move_type".to_string(),
                "reversed_entry_id".to_string(),
                "amount_total".to_string(),
            ],
            metadata: None,
        },
    )?;

    log::info!(
        "Created credit note {} from invoice {}",
        credit_note.id,
        invoice_id
    );
    Ok(())
}

/// Match Debug (`Receivable`) or snake (`receivable`) stamps on move lines.
pub(crate) fn is_receivable_or_payable_line_type(account_internal_type: Option<&str>) -> bool {
    account_internal_type
        .is_some_and(|t| t.eq_ignore_ascii_case("receivable") || t.eq_ignore_ascii_case("payable"))
}

/// Reconcile a payment AccountMove against an invoice AccountMove.
///
/// Marks the receivable/payable lines as matched and updates the invoice's
/// `payment_state` to `Partial` or `Paid` depending on remaining residual.
#[spacetimedb::reducer]
pub fn reconcile_payment_with_invoice(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_move_id: u64,
    invoice_move_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;
    use crate::accounting::payments::account_payment;
    for payment in ctx
        .db
        .account_payment()
        .payment_by_org()
        .filter(&organization_id)
        .filter(|payment| {
            payment.move_id == Some(payment_move_id) || payment.move_id == Some(invoice_move_id)
        })
    {
        if super::reviewed_sales::is_bound(ctx, &payment) {
            return Err("Allocate the receipt through its Sales order".into());
        }
        crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
            ctx,
            organization_id,
            payment.id,
        )?;
    }
    reconcile_payment_with_invoice_impl(
        ctx,
        organization_id,
        payment_move_id,
        invoice_move_id,
        None,
        None,
    )
}

/// A bank-owned payment can only be the payment side of its authorized settlement.
/// Generic invoice registration must validate this before recording invoice links.
pub(super) fn require_invoice_not_bank_payment(
    ctx: &ReducerContext,
    organization_id: u64,
    invoice_move_id: u64,
) -> Result<(), String> {
    use crate::accounting::payments::account_payment;
    for payment in ctx
        .db
        .account_payment()
        .payment_by_org()
        .filter(&organization_id)
        .filter(|payment| payment.move_id == Some(invoice_move_id))
    {
        if super::reviewed_sales::is_bound(ctx, &payment) {
            return Err("Allocate the receipt through its Sales order".into());
        }
        crate::accounting::bank_reconciliation::require_payment_not_bank_linked(
            ctx,
            organization_id,
            payment.id,
        )?;
    }
    Ok(())
}

pub(super) fn reconcile_payment_with_invoice_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_move_id: u64,
    invoice_move_id: u64,
    allocation_minor: Option<i64>,
    registered_payment: Option<&super::payments::AccountPayment>,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "write")?;
    require_invoice_not_bank_payment(ctx, organization_id, invoice_move_id)?;

    let payment_move = ctx
        .db
        .account_move()
        .id()
        .find(&payment_move_id)
        .ok_or("Payment move not found")?;

    let invoice_move = ctx
        .db
        .account_move()
        .id()
        .find(&invoice_move_id)
        .ok_or("Invoice move not found")?;

    if payment_move.organization_id != organization_id
        || invoice_move.organization_id != organization_id
    {
        return Err("Payment or invoice move belongs to a different organization".to_string());
    }
    if payment_move.company_id != invoice_move.company_id {
        return Err("Payment and invoice must belong to the same company".to_string());
    }

    if payment_move.state != AccountMoveState::Posted {
        return Err("Payment move must be posted".to_string());
    }
    if invoice_move.state != AccountMoveState::Posted {
        return Err("Invoice move must be posted".to_string());
    }

    let matching_number = format!("MATCH-{}-{}", payment_move_id, invoice_move_id);

    // Find the receivable/payable line on the invoice
    let invoice_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice_move_id)
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .collect();

    // Find the matching line on the payment
    let payment_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .collect();

    if invoice_lines.is_empty() {
        return Err("Invoice has no receivable/payable lines to reconcile".to_string());
    }
    if payment_lines.is_empty() {
        return Err("Payment has no receivable/payable lines to reconcile".to_string());
    }

    let currency =
        require_active_currency_id(ctx, invoice_move.currency_id, "invoice reconciliation")?;
    if payment_move.currency_id != currency.id {
        return Err("payment and invoice reconciliation currencies must match".to_string());
    }
    let scale = 10_f64.powi(i32::from(currency.decimal_places));
    // Allocate in exact minor units. Previously a valid last cent was treated as
    // already settled, and repeated f64 subtraction could leave a Partial dust balance.
    let minor = |value: f64| pilot_money_minor_units(value, currency.decimal_places).map(i64::abs);
    let sum_minor = |lines: &[AccountMoveLine]| -> Result<i64, String> {
        lines.iter().try_fold(0_i64, |total, line| {
            if line.organization_id != organization_id
                || line.company_id != invoice_move.company_id
                || line.currency_id != currency.id
            {
                return Err(
                    "reconciliation lines do not match organization, company and currency"
                        .to_string(),
                );
            }
            total
                .checked_add(minor(line.amount_residual)?)
                .ok_or_else(|| "reconciliation residual overflow".to_string())
        })
    };
    let invoice_amount = sum_minor(&invoice_lines)?;
    let payment_amount = sum_minor(&payment_lines)?;
    if invoice_amount == 0 {
        return Err("Invoice is already reconciled".to_string());
    }
    if payment_amount == 0 {
        return Err("Payment is already fully applied".to_string());
    }

    // A reviewed order may receive less than the first open invoice even
    // when the payment has enough money to clear it. Reserve the rest for
    // the other orders on the same payment.
    let budget = allocation_minor.unwrap_or(payment_amount);
    if allocation_minor.is_some()
        && (budget <= 0
            || budget > payment_amount
            || budget > invoice_amount
            || minor(invoice_move.amount_residual)? != invoice_amount)
    {
        return Err("Reviewed allocation no longer matches journal balances".into());
    }
    let mut remaining_payment = budget;
    let mut shares = super::payment_shares::Effect::default();

    for line in &invoice_lines {
        if remaining_payment == 0 {
            break;
        }
        let apply = remaining_payment.min(minor(line.amount_residual)?);
        if apply == 0 {
            continue;
        }
        shares.invoice(line, apply, currency.decimal_places)?;
        let new_residual = (minor(line.amount_residual)? - apply) as f64 / scale;
        remaining_payment -= apply;

        // Preserve debit/credit sign on residual (AR usually debit-positive).
        let signed_residual = if line.amount_residual < 0.0 {
            -new_residual
        } else {
            new_residual
        };

        ctx.db.account_move_line().id().update(AccountMoveLine {
            amount_residual: signed_residual,
            amount_residual_currency: signed_residual,
            matching_number: Some(matching_number.clone()),
            is_matching: new_residual == 0.0,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..(*line).clone()
        });
    }

    // A3: reduce payment residual by amount applied to this invoice only — never zero
    // the full payment when registering against the first of several invoices.
    let applied_to_invoices = budget - remaining_payment;
    let mut remaining_apply_on_payment = applied_to_invoices;
    for line in &payment_lines {
        let current = minor(line.amount_residual)?;
        let apply = remaining_apply_on_payment.min(current);
        if apply == 0 {
            continue;
        }
        shares.clearing(line, apply, currency.decimal_places)?;
        let new_residual = (current - apply) as f64 / scale;
        remaining_apply_on_payment = remaining_apply_on_payment - apply;
        let signed_residual = if line.amount_residual < 0.0 {
            -new_residual
        } else {
            new_residual
        };
        ctx.db.account_move_line().id().update(AccountMoveLine {
            matching_number: Some(matching_number.clone()),
            is_matching: new_residual == 0.0,
            amount_residual: signed_residual,
            amount_residual_currency: signed_residual,
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            ..(*line).clone()
        });
    }

    if let Some(payment) = registered_payment {
        super::payment_shares::record(
            ctx,
            &invoice_move,
            payment,
            currency.decimal_places,
            Some(shares),
        )?;
    }

    // Recompute from normalized line values at the currency's precision.
    let current_invoice_lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&invoice_move_id)
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .collect();
    let remaining_invoice_residual = sum_minor(&current_invoice_lines)? as f64 / scale;

    let new_payment_state = if remaining_invoice_residual == 0.0 {
        PaymentState::Paid
    } else {
        PaymentState::Partial
    };

    // A refund clears the credit note, never a second receipt on the sale.
    if let Some(so_id) = invoice_move
        .sale_order_id
        .filter(|_| invoice_move.move_type == MoveType::OutInvoice)
    {
        if let Some(so) = ctx.db.sale_order().id().find(&so_id) {
            ctx.db
                .sale_order()
                .id()
                .update(crate::sales::sales_core::SaleOrder {
                    amount_paid: (minor(so.amount_paid)? + applied_to_invoices) as f64 / scale,
                    amount_residual: (minor(so.amount_residual)? - applied_to_invoices).max(0)
                        as f64
                        / scale,
                    write_uid: ctx.sender(),
                    write_date: ctx.timestamp,
                    ..so
                });
        }
    }

    let company_id = invoice_move.company_id;

    ctx.db.account_move().id().update(AccountMove {
        payment_state: new_payment_state,
        amount_residual: remaining_invoice_residual,
        amount_residual_signed: remaining_invoice_residual,
        invoice_has_outstanding: remaining_invoice_residual > 0.0,
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..invoice_move
    });

    // Keep payment move residual in sync with normalized line residuals.
    let remaining_payment_residual: f64 = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&payment_move_id)
        .filter(|l| is_receivable_or_payable_line_type(l.account_internal_type.as_deref()))
        .map(|line| minor(line.amount_residual))
        .collect::<Result<Vec<_>, _>>()?
        .iter()
        .sum::<i64>() as f64
        / scale;
    ctx.db.account_move().id().update(AccountMove {
        amount_residual: remaining_payment_residual,
        amount_residual_signed: remaining_payment_residual,
        payment_state: if remaining_payment_residual == 0.0 {
            PaymentState::Paid
        } else {
            PaymentState::Partial
        },
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        ..payment_move
    });

    write_business_audit(
        ctx,
        organization_id,
        "reconcile_payment_with_invoice",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: invoice_move_id,
            action: "RECONCILE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "payment_move_id": payment_move_id,
                    "matching_number": matching_number,
                    "applied_amount_minor": applied_to_invoices,
                })
                .to_string(),
            ),
            changed_fields: vec!["payment_state".to_string(), "amount_residual".to_string()],
            metadata: None,
        },
    )?;

    log::info!(
        "Reconciled payment {} against invoice {}",
        payment_move_id,
        invoice_move_id
    );
    Ok(())
}

/// Resolve sale tax IDs for T&M timesheet billing.
/// Explicit `tax_ids` win, but each must be an active tax owned by this
/// organization/company; otherwise the lowest-sequence active Sale tax for
/// the company (typically country-pack GST/VAT) is used so a non-zero tax
/// path is available when configured.
fn resolve_timesheet_bill_tax_ids(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    explicit: &[u64],
) -> Result<Vec<u64>, String> {
    if !explicit.is_empty() {
        for tax_id in explicit {
            let tax = ctx
                .db
                .account_tax()
                .id()
                .find(tax_id)
                .ok_or_else(|| format!("Tax {tax_id} not found"))?;
            if tax.organization_id != organization_id || tax.company_id != company_id {
                return Err(format!(
                    "Tax {tax_id} does not belong to this organization and company"
                ));
            }
            if !tax.active {
                return Err(format!("Tax {tax_id} is inactive"));
            }
        }
        return Ok(explicit.to_vec());
    }
    let mut sale_taxes: Vec<_> = ctx
        .db
        .account_tax()
        .tax_by_company()
        .filter(&company_id)
        .filter(|t| {
            t.organization_id == organization_id && t.active && t.type_tax_use == TaxTypeUse::Sale
        })
        .collect();
    sale_taxes.sort_by_key(|t| t.sequence);
    Ok(sale_taxes
        .into_iter()
        .next()
        .map(|t| vec![t.id])
        .unwrap_or_default())
}

/// Create a customer invoice from validated billable timesheets.
///
/// Validates each timesheet (must be validated, billable, not yet invoiced),
/// creates an OutInvoice AccountMove with one line per timesheet priced from
/// `sell_rate`, applies sale tax, enforces an open accounting period, then marks
/// each timesheet with the resulting invoice id in the same transaction.
#[spacetimedb::reducer]
pub fn bill_timesheets(
    ctx: &ReducerContext,
    organization_id: u64,
    params: BillTimesheetsParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;

    let company_id =
        require_explicit_company_id(ctx, organization_id, params.company_id, "timesheet billing")?;

    if params.timesheet_ids.is_empty() {
        return Err("No timesheets provided".to_string());
    }

    let inv_date = params
        .invoice_date
        .ok_or_else(|| "invoice_date is required for timesheet billing".to_string())?;
    ensure_accounting_period_open_for_date(ctx, company_id, inv_date)?;

    // Fetch and validate all timesheets upfront
    let mut billable_sheets: Vec<ProjectTimesheet> = Vec::new();
    for ts_id in &params.timesheet_ids {
        let ts = ctx
            .db
            .project_timesheet()
            .id()
            .find(ts_id)
            .ok_or_else(|| format!("Timesheet {} not found", ts_id))?;
        if ts.company_id != company_id {
            return Err(format!(
                "Timesheet {} does not belong to this company",
                ts_id
            ));
        }
        if ts.validation_status != "validated" {
            return Err(format!(
                "Timesheet {} must be validated before billing",
                ts_id
            ));
        }
        if ts.timesheet_invoice_type != "billable" {
            return Err(format!("Timesheet {} is not billable", ts_id));
        }
        if ts.timesheet_invoice_id.is_some() {
            return Err(format!("Timesheet {} is already invoiced", ts_id));
        }
        // Snapshot FX at bill if validate did not (e.g. legacy rows)
        let ts = ensure_timesheet_fx_snapshot(ctx, organization_id, ts)?;
        billable_sheets.push(ts);
    }

    // Bill partner must match project partner when the project has one.
    for ts in &billable_sheets {
        let project = ctx
            .db
            .project_project()
            .id()
            .find(&ts.project_id)
            .ok_or_else(|| format!("Project for timesheet {} not found", ts.id))?;
        if let Some(project_partner) = project.partner_id {
            if project_partner != params.partner_id {
                return Err(format!(
                    "Bill partner does not match project {} partner",
                    project.id
                ));
            }
        }
    }

    // billable_sheets is guaranteed non-empty (checked above)
    let currency_id = billable_sheets[0].currency_id;
    if billable_sheets
        .iter()
        .any(|ts| ts.currency_id != currency_id)
    {
        return Err(
            "Mixed currencies across timesheet batch are not supported; bill separately per currency"
                .to_string(),
        );
    }

    let tax_ids =
        resolve_timesheet_bill_tax_ids(ctx, organization_id, company_id, &params.tax_ids)?;

    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let mut amount_untaxed = 0.0f64;
    let mut amount_tax = 0.0f64;
    let mut line_amounts: Vec<(f64, f64)> = Vec::with_capacity(billable_sheets.len());
    for ts in &billable_sheets {
        let line_untaxed = ts.unit_amount * ts.sell_rate;
        let line_tax = calculate_tax(ctx, &tax_ids, line_untaxed);
        amount_untaxed += line_untaxed;
        amount_tax += line_tax;
        line_amounts.push((line_untaxed, line_tax));
    }
    let amount_total = amount_untaxed + amount_tax;

    let invoice_metadata = capture_invoice_metadata_for_move(
        ctx,
        organization_id,
        company_id,
        &MoveType::OutInvoice,
        Some(params.partner_id),
        None,
    )?;
    let move_row = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: None,
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: inv_date,
        invoice_date: Some(inv_date),
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some("Timesheets".to_string()),
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(params.partner_id),
        commercial_partner_id: Some(params.partner_id),
        partner_bank_id: None,
        fiscal_position_id: params.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: params.journal_id,
        currency_id,
        company_currency_id: company.currency_id,
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: invoice_metadata,
    });

    let move_id = move_row.id;

    // One AccountMoveLine per timesheet entry — priced from sell_rate (not cost)
    for (seq, ts) in billable_sheets.iter().enumerate() {
        let (line_untaxed, line_tax) = line_amounts[seq];
        let price_total = line_untaxed + line_tax;
        ctx.db.account_move_line().insert(AccountMoveLine {
            id: 0,
            organization_id,
            move_id,
            move_name: None,
            date: inv_date,
            ref_: None,
            parent_state: AccountMoveState::Draft,
            journal_id: params.journal_id,
            company_id,
            company_currency_id: company.currency_id,
            sequence: (seq + 1) as u32,
            name: ts.name.clone(),
            quantity: ts.unit_amount,
            price_unit: ts.sell_rate,
            price: line_untaxed,
            price_subtotal: line_untaxed,
            price_total,
            discount: 0.0,
            balance: line_untaxed,
            currency_id: ts.currency_id,
            amount_currency: line_untaxed,
            amount_residual: line_untaxed,
            amount_residual_currency: line_untaxed,
            debit: line_untaxed,
            credit: 0.0,
            debit_currency: line_untaxed,
            credit_currency: 0.0,
            tax_base_amount: line_untaxed,
            account_id: params.income_account_id,
            account_internal_type: None,
            account_internal_group: None,
            account_root_id: None,
            group_tax_id: None,
            tax_line_id: None,
            tax_group_id: None,
            tax_ids: tax_ids.clone(),
            tax_repartition_line_id: None,
            tax_audit: None,
            partner_id: Some(params.partner_id),
            commercial_partner_id: Some(params.partner_id),
            reconcile_model_id: None,
            payment_id: None,
            statement_line_id: None,
            currency_id_field: None,
            blocked: false,
            matching_number: None,
            matching_label: None,
            is_matching: false,
            expected_pay_date: None,
            expected_pay_date_currency_id: None,
            expected_pay_date_amount: 0.0,
            expected_pay_date_residual: 0.0,
            display_type: None,
            is_downpayment: false,
            exclude_from_invoice_tab: false,
            analytic_account_id: ts.account_id,
            analytic_tag_ids: vec![],
            product_id: ts.product_id,
            product_uom_id: ts.product_uom_id,
            product_category_id: None,
            cogs_amount: 0.0,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: None,
        });
    }

    // Mark each timesheet as invoiced (atomic with move create)
    let mut project_ids: Vec<u64> = Vec::new();
    for ts in billable_sheets {
        project_ids.push(ts.project_id);
        ctx.db.project_timesheet().id().update(ProjectTimesheet {
            timesheet_invoice_id: Some(move_id),
            write_uid: ctx.sender(),
            write_date: ctx.timestamp,
            ..ts
        });
    }

    write_business_audit(
        ctx,
        organization_id,
        "bill_timesheets",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "timesheet_count": params.timesheet_ids.len(),
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "amount_total": amount_total,
                    "currency_id": currency_id,
                    "tax_ids": tax_ids,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "amount_total".to_string(),
                "timesheet_invoice_id".to_string(),
            ],
            metadata: None,
        },
    )?;

    refresh_project_margin_for_projects(ctx, organization_id, company_id, project_ids);

    log::info!(
        "Created invoice {} from {} timesheets (untaxed: {}, tax: {}, total: {})",
        move_id,
        params.timesheet_ids.len(),
        amount_untaxed,
        amount_tax,
        amount_total
    );
    Ok(())
}

/// Create a draft OutInvoice from a project milestone (fixed-fee / % complete).
/// Reuses period lock + tax patterns from `bill_timesheets`; does not fork AR.
#[spacetimedb::reducer]
pub fn bill_project_milestone(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    milestone_id: u64,
    params: BillProjectMilestoneParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;

    let milestone = ctx
        .db
        .project_milestone()
        .id()
        .find(&milestone_id)
        .ok_or("Milestone not found")?;
    if milestone.organization_id != organization_id {
        return Err("Milestone does not belong to this organization".to_string());
    }
    if milestone.company_id != company_id {
        return Err("Record does not belong to this company".to_string());
    }
    if milestone.invoice_move_id.is_some() {
        return Err("Milestone is already billed".to_string());
    }
    if !milestone.active {
        return Err("Milestone is inactive".to_string());
    }

    let project = ctx
        .db
        .project_project()
        .id()
        .find(&milestone.project_id)
        .ok_or("Project not found")?;
    if project.company_id != company_id {
        return Err("Project does not belong to this company".to_string());
    }

    let percent = params
        .percent_complete
        .unwrap_or(if milestone.percent_complete > 0.0 {
            milestone.percent_complete
        } else {
            100.0
        });
    if percent <= 0.0 || percent > 100.0 {
        return Err("percent_complete must be between 0 and 100".to_string());
    }

    let amount_untaxed = match params.amount {
        Some(a) if a > 0.0 => a,
        Some(_) => return Err("amount must be positive".to_string()),
        None => {
            if milestone.bill_amount <= 0.0 {
                return Err(
                    "Milestone bill_amount must be set (or pass amount in params)".to_string(),
                );
            }
            milestone.bill_amount * (percent / 100.0)
        }
    };

    let partner_id = params
        .partner_id
        .or(project.partner_id)
        .ok_or("Milestone bill requires partner_id (project or params)")?;
    if let (Some(param_partner), Some(project_partner)) = (params.partner_id, project.partner_id) {
        if param_partner != project_partner {
            return Err("Bill partner does not match project partner".to_string());
        }
    }

    let inv_date = params
        .invoice_date
        .ok_or_else(|| "invoice_date is required for milestone billing".to_string())?;
    ensure_accounting_period_open_for_date(ctx, company_id, inv_date)?;

    let tax_ids =
        resolve_timesheet_bill_tax_ids(ctx, organization_id, company_id, &params.tax_ids)?;
    let amount_tax = calculate_tax(ctx, &tax_ids, amount_untaxed);
    let amount_total = amount_untaxed + amount_tax;

    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    let invoice_metadata = capture_invoice_metadata_for_move(ctx, organization_id, company_id, &MoveType::OutInvoice, Some(partner_id), Some(&serde_json::json!({ "kind": "project_milestone_bill", "milestone_id": milestone_id, "project_id": milestone.project_id, "percent_complete": percent }).to_string()))?;
    let move_row = ctx.db.account_move().insert(AccountMove {
        id: 0,
        organization_id,
        name: String::new(),
        ref_: Some(format!("MS-{}", milestone.id)),
        move_type: MoveType::OutInvoice,
        auto_post: false,
        state: AccountMoveState::Draft,
        date: inv_date,
        invoice_date: Some(inv_date),
        invoice_date_due: None,
        invoice_payment_term_id: None,
        invoice_origin: Some(format!("Milestone: {}", milestone.name)),
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        payment_reference: None,
        partner_shipping_id: None,
        sale_order_id: None,
        partner_id: Some(partner_id),
        commercial_partner_id: Some(partner_id),
        partner_bank_id: None,
        fiscal_position_id: params.fiscal_position_id,
        invoice_user_id: Some(ctx.sender()),
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        company_id,
        journal_id: params.journal_id,
        currency_id: project.currency_id,
        company_currency_id: company.currency_id,
        amount_untaxed,
        amount_tax,
        amount_total,
        amount_residual: amount_total,
        amount_untaxed_signed: amount_untaxed,
        amount_tax_signed: amount_tax,
        amount_total_signed: amount_total,
        amount_total_in_currency_signed: amount_total,
        amount_residual_signed: amount_total,
        to_check: false,
        posted_before: false,
        is_storno: false,
        is_move_sent: false,
        secure_sequence_number: None,
        invoice_has_outstanding: false,
        payment_state: PaymentState::NotPaid,
        restrict_mode_hash_table: false,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: invoice_metadata,
    });
    let move_id = move_row.id;

    let price_total = amount_untaxed + amount_tax;
    ctx.db.account_move_line().insert(AccountMoveLine {
        id: 0,
        organization_id,
        move_id,
        move_name: None,
        date: inv_date,
        ref_: None,
        parent_state: AccountMoveState::Draft,
        journal_id: params.journal_id,
        company_id,
        company_currency_id: company.currency_id,
        sequence: 1,
        name: format!("{} ({:.0}%)", milestone.name, percent),
        quantity: 1.0,
        price_unit: amount_untaxed,
        price: amount_untaxed,
        price_subtotal: amount_untaxed,
        price_total,
        discount: 0.0,
        balance: amount_untaxed,
        currency_id: project.currency_id,
        amount_currency: amount_untaxed,
        amount_residual: amount_untaxed,
        amount_residual_currency: amount_untaxed,
        debit: amount_untaxed,
        credit: 0.0,
        debit_currency: amount_untaxed,
        credit_currency: 0.0,
        tax_base_amount: amount_untaxed,
        account_id: params.income_account_id,
        account_internal_type: None,
        account_internal_group: None,
        account_root_id: None,
        group_tax_id: None,
        tax_line_id: None,
        tax_group_id: None,
        tax_ids: tax_ids.clone(),
        tax_repartition_line_id: None,
        tax_audit: None,
        partner_id: Some(partner_id),
        commercial_partner_id: Some(partner_id),
        reconcile_model_id: None,
        payment_id: None,
        statement_line_id: None,
        currency_id_field: None,
        blocked: false,
        matching_number: None,
        matching_label: None,
        is_matching: false,
        expected_pay_date: None,
        expected_pay_date_currency_id: None,
        expected_pay_date_amount: 0.0,
        expected_pay_date_residual: 0.0,
        display_type: None,
        is_downpayment: false,
        exclude_from_invoice_tab: false,
        analytic_account_id: project.analytic_account_id,
        analytic_tag_ids: vec![],
        product_id: None,
        product_uom_id: None,
        product_category_id: None,
        cogs_amount: 0.0,
        create_uid: Some(ctx.sender()),
        create_date: Some(ctx.timestamp),
        write_uid: Some(ctx.sender()),
        write_date: Some(ctx.timestamp),
        metadata: None,
    });

    let project_id = milestone.project_id;
    ctx.db.project_milestone().id().update(ProjectMilestone {
        invoice_move_id: Some(move_id),
        billed_amount: amount_untaxed,
        percent_complete: percent,
        is_reached: true,
        write_uid: ctx.sender(),
        write_date: ctx.timestamp,
        ..milestone
    });

    write_business_audit(
        ctx,
        organization_id,
        "bill_project_milestone",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: move_id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "move_type": "OutInvoice",
                    "kind": "project_milestone_bill",
                    "milestone_id": milestone_id,
                    "amount_untaxed": amount_untaxed,
                    "amount_tax": amount_tax,
                    "percent_complete": percent,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "amount_untaxed".to_string(),
                "amount_tax".to_string(),
                "milestone_invoice".to_string(),
            ],
            metadata: None,
        },
    )?;

    refresh_project_margin_for_projects(ctx, organization_id, company_id, [project_id]);

    log::info!(
        "Created milestone invoice {} for milestone {} (untaxed: {}, tax: {})",
        move_id,
        milestone_id,
        amount_untaxed,
        amount_tax
    );
    Ok(())
}
