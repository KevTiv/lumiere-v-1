//! A reviewed difference changes a complete two-sided general entry in one transaction.
//! Posting, changing dimensions, and correcting invoices are separate accounting operations.
use super::{
    account_move, load_account_move_in_scope, load_move_lines_in_scope, record_result,
    replayed_result, require_active_account, require_active_currency_id, require_active_journal,
    update_account_move_line, write_business_audit, AccountMove, AccountMoveLine,
    UpdateAccountMoveLineParams,
};
use crate::{
    accounting::fiscal_periods::ensure_accounting_period_open_for_date,
    core::organization::company,
    helpers::{check_permission, AuditLogParams},
    types::{AccountMoveState, MoveType},
};
use serde::Deserialize;
use serde_json::{json, Value};
use spacetimedb::ReducerContext;

const ACTION: &str = "amend_reviewed_import_draft";
const CLAIM: &str = "reviewed_import_draft_source";
const MARKER: &str = "lumiere_reviewed_draft_amendment";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Side {
    id: u64,
    account: u64,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Amendment {
    operation: String,
    approval: String,
    source: String,
    target: u64,
    revision: i64,
    journal: u64,
    currency: u64,
    day: i64,
    before: i64,
    after: i64,
    debit: Side,
    credit: Side,
}

fn request(input: &str) -> Result<Amendment, String> {
    if input.len() > 2048 {
        return Err("Reviewed draft payload is too large".into());
    }
    let req: Amendment = serde_json::from_str(input).map_err(|_| "Invalid reviewed draft")?;
    if [&req.operation, &req.approval, &req.source]
        .iter()
        .any(|s| {
            s.len() != 64
                || !s
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        || !(1..=1_000_000_000).contains(&req.before)
        || !(1..=1_000_000_000).contains(&req.after)
        || req.before.abs_diff(req.after) <= 1
        || req.day % 86_400_000_000 != 0
        || req.debit.id == req.credit.id
        || req.debit.account == req.credit.account
    {
        return Err("Invalid or unresolved reviewed draft difference".into());
    }
    Ok(req)
}

fn check_side(
    header: &AccountMove,
    lines: &[AccountMoveLine],
    expected: &Side,
    debit: f64,
    credit: f64,
) -> Result<(), String> {
    let line = lines
        .iter()
        .find(|line| line.id == expected.id)
        .ok_or("Reviewed draft line missing")?;
    if line.move_id != header.id
        || line.account_id != expected.account
        || line.parent_state != AccountMoveState::Draft
        || line.date != header.date
        || line.journal_id != header.journal_id
        || line.currency_id != header.currency_id
        || line.company_currency_id != header.currency_id
        || line.write_date.map(|d| d.to_micros_since_unix_epoch()) != Some(expected.revision)
        || line.debit != debit
        || line.credit != credit
        || line.debit_currency != debit
        || line.credit_currency != credit
        || [
            line.balance,
            line.amount_currency,
            line.amount_residual,
            line.amount_residual_currency,
        ]
        .iter()
        .any(|&v| v != debit - credit)
        || line.payment_id.is_some()
        || line.partner_id.is_some()
        || line.statement_line_id.is_some()
        || line.matching_number.is_some()
        || line.is_matching
        || line.reconcile_model_id.is_some()
        || line.product_id.is_some()
        || line.is_downpayment
        || line.blocked
        || line.tax_line_id.is_some()
        || !line.tax_ids.is_empty()
        || line.group_tax_id.is_some()
        || line.tax_group_id.is_some()
        || line.tax_repartition_line_id.is_some()
        || line.expected_pay_date.is_some()
        || [
            line.price_unit,
            line.price,
            line.price_subtotal,
            line.price_total,
            line.tax_base_amount,
            line.cogs_amount,
            line.expected_pay_date_amount,
            line.expected_pay_date_residual,
        ]
        .iter()
        .any(|&v| v != 0.0)
    {
        return Err("Reviewed line changed or requires a specialized correction".into());
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn amend_reviewed_import_draft(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    request_json: String,
) -> Result<(), String> {
    crate::workflow::authorization::require_workflow_company_access(
        ctx,
        organization_id,
        company_id,
        ctx.sender(),
    )?;
    check_permission(ctx, organization_id, "account_move", "write")?;
    check_permission(ctx, organization_id, "account_move_line", "write")?;
    let req = request(&request_json)?;
    let mut header = load_account_move_in_scope(ctx, organization_id, req.target)?;
    if header.company_id != company_id {
        return Err("Reviewed draft company changed".into());
    }
    if let Some(target) = replayed_result(
        ctx,
        organization_id,
        company_id,
        ACTION,
        &req.operation,
        &request_json,
    )? {
        return if target == req.target {
            Ok(())
        } else {
            Err("Review receipt target changed".into())
        };
    }
    // A competing target cannot claim the same reviewed report, including
    // when the original API process lost its PostgreSQL transaction.
    if replayed_result(
        ctx,
        organization_id,
        company_id,
        CLAIM,
        &req.source,
        &request_json,
    )?
    .is_some()
    {
        return Err("Reviewed report already claimed".into());
    }
    let before = req.before as f64;
    let after = req.after as f64;
    if header.move_type != MoveType::Entry
        || header.state != AccountMoveState::Draft
        || header.posted_before
        || header.auto_post
        || header.is_storno
        || header.partner_id.is_some()
        || header.sale_order_id.is_some()
        || header.payment_reference.is_some()
        || header.journal_id != req.journal
        || header.currency_id != req.currency
        || header.company_currency_id != req.currency
        || header.write_date.map(|d| d.to_micros_since_unix_epoch()) != Some(req.revision)
        || header.date.to_micros_since_unix_epoch() != req.day
        || header.amount_total != before
        || [
            header.amount_residual,
            header.amount_residual_signed,
            header.amount_tax,
            header.amount_tax_signed,
        ]
        .iter()
        .any(|&v| v != 0.0)
    {
        return Err("Only the reviewed, never-posted draft may be corrected".into());
    }
    ensure_accounting_period_open_for_date(ctx, company_id, header.date)?;
    let currency = require_active_currency_id(ctx, req.currency, "Reviewed draft")?;
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company missing")?;
    let journal = require_active_journal(
        ctx,
        organization_id,
        company_id,
        req.journal,
        "Reviewed draft",
    )?;
    if currency.organization_id != organization_id
        || currency.code != "RWF"
        || currency.decimal_places != 0
        || company.currency_id != req.currency
        || journal.currency_id.unwrap_or(req.currency) != req.currency
    {
        return Err("Reviewed draft currency changed".into());
    }
    let lines = load_move_lines_in_scope(ctx, organization_id, &header)?;
    if lines.len() != 2 {
        return Err("Reviewed draft must have exactly two lines".into());
    }
    check_side(&header, &lines, &req.debit, before, 0.0)?;
    check_side(&header, &lines, &req.credit, 0.0, before)?;
    for side in [&req.debit, &req.credit] {
        let account = require_active_account(
            ctx,
            organization_id,
            company_id,
            side.account,
            "Reviewed draft",
        )?;
        if account.currency_id.unwrap_or(req.currency) != req.currency
            || (!account.allowed_journal_ids.is_empty()
                && !account.allowed_journal_ids.contains(&req.journal))
        {
            return Err("Reviewed account no longer admits this journal or currency".into());
        }
    }

    // The marker is persisted by this owner with the two lines and private receipt.
    // It supports a read-only recovery after the API loses its PostgreSQL transaction.
    let mut metadata = match &header.metadata {
        None => json!({}),
        Some(raw) => serde_json::from_str::<Value>(raw).map_err(|_| "Invalid draft metadata")?,
    };
    if !metadata.is_object()
        || metadata.get(MARKER).is_some()
        || metadata.get("lumiere_import_proposal").is_some()
    {
        return Err("Draft already claimed by another accounting workflow".into());
    }
    let marker = json!({"operation":req.operation,"source":req.source,"approval":req.approval});
    metadata[MARKER] = marker.clone();
    header.metadata = Some(metadata.to_string());
    for derived in [
        &mut header.amount_untaxed,
        &mut header.amount_untaxed_signed,
        &mut header.amount_total_signed,
        &mut header.amount_total_in_currency_signed,
    ] {
        if *derived == 0.0 {
            continue;
        }
        if derived.abs() != before {
            return Err("Draft has incompatible derived amounts".into());
        }
        *derived = after.copysign(*derived);
    }
    header.amount_total = after;
    header.write_uid = Some(ctx.sender());
    header.write_date = Some(ctx.timestamp);
    // Reuse the native row permissions, business-change events, and line audit.
    ctx.db.account_move().id().update(header);
    for (id, debit, credit) in [(req.debit.id, after, 0.0), (req.credit.id, 0.0, after)] {
        update_account_move_line(
            ctx,
            organization_id,
            id,
            UpdateAccountMoveLineParams {
                company_id: Some(company_id),
                debit: Some(debit),
                credit: Some(credit),
                name: None,
                partner_id: None,
                analytic_account_id: None,
                metadata: None,
                quantity: None,
                price_unit: None,
                expected_quantity: None,
                expected_price_unit: None,
            },
        )?;
    }
    // The history verifier requires the locked operation name at the audit call.
    write_business_audit(
        ctx,
        organization_id,
        "amend_reviewed_import_draft",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "account_move",
            record_id: req.target,
            action: "UPDATE",
            old_values: Some(
                json!({"amount_total":req.before,"debit":req.debit.id,"credit":req.credit.id})
                    .to_string(),
            ),
            new_values: Some(
                json!({"amount_total":req.after,"debit":req.debit.id,"credit":req.credit.id})
                    .to_string(),
            ),
            changed_fields: vec!["amount_total".into(), "lines".into()],
            metadata: Some(marker.to_string()),
        },
    )?;
    record_result(
        ctx,
        organization_id,
        company_id,
        CLAIM,
        req.source,
        request_json.clone(),
        "account_move",
        req.target,
    );
    record_result(
        ctx,
        organization_id,
        company_id,
        ACTION,
        req.operation,
        request_json,
        "account_move",
        req.target,
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn admits_only_an_exact_two_sided_review() {
        let valid = json!({"operation":"a".repeat(64),"source":"b".repeat(64),"approval":"c".repeat(64),
            "target":85,"revision":50,"journal":11,"currency":2,"day":1715472000000000i64,"before":5580,"after":162457,
            "debit":{"id":1,"account":13,"revision":51},"credit":{"id":2,"account":14,"revision":52}});
        assert!(request(&valid.to_string()).is_ok());
        for (field, val) in [
            ("after", json!(5581)),
            ("after", json!(1.25)),
            ("approval", json!("")),
            ("day", json!(10)),
            ("credit", valid["debit"].clone()),
            ("post", json!(true)),
        ] {
            let mut changed = valid.clone();
            changed[field] = val;
            assert!(request(&changed.to_string()).is_err())
        }
    }
}
