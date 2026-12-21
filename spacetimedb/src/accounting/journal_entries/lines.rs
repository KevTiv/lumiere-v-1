//! Draft journal entry line insertion, update, and deletion reducers.

use spacetimedb::{ReducerContext, Table};

use crate::accounting::chart_of_accounts::account_account;
use crate::accounting::relations::{require_active_tax, require_explicit_company_id};
use crate::core::business_changes::{
    capture_business_change, write_business_audit, BusinessChangeInput,
};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::{check_permission, AuditLogParams};
use crate::types::AccountMoveState;

use super::bill_correction::{correct_po_bill_line, is_po_owned_vendor_bill};
use super::helpers::load_account_move_in_scope;
use super::params::{
    AddAccountMoveLineParams, DeleteAccountMoveLineParams, UpdateAccountMoveLineParams,
};
use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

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
