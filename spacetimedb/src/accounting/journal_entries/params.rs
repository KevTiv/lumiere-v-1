//! Input parameter structs for Journal Entry and Billing reducers.

use spacetimedb::{SpacetimeType, Timestamp};

use crate::types::MoveType;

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
