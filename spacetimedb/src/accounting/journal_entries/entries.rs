//! Core journal entry lifecycle reducers: create, post, cancel, and reset to draft.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::budgeting::{
    budget_post, crossovered_budget, crossovered_budget_lines, CrossoveredBudget,
    CrossoveredBudgetLines,
};
use crate::accounting::fiscal_periods::ensure_accounting_period_open_for_date;
use crate::accounting::idempotency::{record_result, replayed_result};
use crate::accounting::relations::require_explicit_company_id;
use crate::core::business_changes::write_business_audit;
use crate::core::organization::company;
use crate::helpers::{check_permission, next_doc_number, AuditLogParams};
use crate::types::{AccountMoveState, BudgetState, MoveType, PaymentState};
use crate::workflow::action_registry::{
    GuardedActionInput, GuardedActionKey, GUARDED_ACTION_SCHEMA_VERSION,
};
use crate::workflow::approval_gate::{
    request_guarded_action, GuardedActionGateOutcome, RequestGuardedActionParams,
};

use super::helpers::{
    load_account_move_in_scope, load_active_journal_in_scope, load_move_lines_in_scope,
};
use super::manual_invoice::capture_invoice_metadata_for_move;
use super::params::CreateAccountMoveParams;
use super::posting::{mark_move_lines_posted, validate_in_invoice_three_way_match};
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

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
