//! Payment-to-invoice reconciliation helpers and reducer.

use spacetimedb::ReducerContext;

use crate::accounting::money::pilot_money_minor_units;
use crate::accounting::relations::require_active_currency_id;
use crate::core::business_changes::write_business_audit;
use crate::helpers::{check_permission, AuditLogParams};
use crate::sales::sales_core::sale_order;
use crate::types::{AccountMoveState, MoveType, PaymentState};

use super::tables::{account_move, account_move_line, AccountMove, AccountMoveLine};

/// Match Debug (`Receivable`) or snake (`receivable`) stamps on move lines.
pub(crate) fn is_receivable_or_payable_line_type(account_internal_type: Option<&str>) -> bool {
    account_internal_type
        .is_some_and(|t| t.eq_ignore_ascii_case("receivable") || t.eq_ignore_ascii_case("payable"))
}

/// Reject cross-partner reconciliation between a payment move and an invoice/bill move.
///
/// Cross-partner reconciliation is disallowed: if either side identifies a partner,
/// both sides must reference the same partner.
pub(crate) fn validate_reconciliation_partners(
    payment_partner_id: Option<u64>,
    invoice_partner_id: Option<u64>,
) -> Result<(), String> {
    match (payment_partner_id, invoice_partner_id) {
        (Some(payment_partner), Some(invoice_partner)) if payment_partner == invoice_partner => {
            Ok(())
        }
        (Some(_), Some(_)) => Err(
            "Payment and invoice belong to different partners; cross-partner reconciliation is not allowed"
                .to_string(),
        ),
        (Some(_), None) | (None, Some(_)) => Err(
            "Payment and invoice must specify the same partner to reconcile".to_string(),
        ),
        (None, None) => Ok(()),
    }
}

fn resolve_move_partner_id(
    move_record: &AccountMove,
    lines: &[AccountMoveLine],
    role: &str,
) -> Result<Option<u64>, String> {
    let header_partner = move_record.commercial_partner_id.or(move_record.partner_id);
    let mut resolved = header_partner;
    for line in lines {
        if let Some(line_partner) = line.partner_id {
            match resolved {
                Some(existing) if existing != line_partner => {
                    return Err(format!(
                        "{role} move {} has conflicting partners across receivable/payable lines",
                        move_record.id
                    ));
                }
                None => resolved = Some(line_partner),
                Some(_) => {}
            }
        }
    }
    Ok(resolved)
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
        if super::super::reviewed_sales::is_bound(ctx, &payment) {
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
pub(in crate::accounting) fn require_invoice_not_bank_payment(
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
        if super::super::reviewed_sales::is_bound(ctx, &payment) {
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

pub(in crate::accounting) fn reconcile_payment_with_invoice_impl(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_move_id: u64,
    invoice_move_id: u64,
    allocation_minor: Option<i64>,
    registered_payment: Option<&super::super::payments::AccountPayment>,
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

    let invoice_partner = resolve_move_partner_id(&invoice_move, &invoice_lines, "Invoice")?;
    let payment_partner = resolve_move_partner_id(&payment_move, &payment_lines, "Payment")?;
    if let Some(payment) = registered_payment {
        if payment_partner.is_some_and(|partner_id| partner_id != payment.partner_id) {
            return Err("Payment move partner does not match payment partner".to_string());
        }
        validate_reconciliation_partners(Some(payment.partner_id), invoice_partner)?;
    } else {
        validate_reconciliation_partners(payment_partner, invoice_partner)?;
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
    let mut shares = super::super::payment_shares::Effect::default();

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
        super::super::payment_shares::record(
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

#[cfg(test)]
mod tests {
    use super::validate_reconciliation_partners;

    #[test]
    fn reconciliation_allows_matching_partners() {
        assert!(validate_reconciliation_partners(Some(42), Some(42)).is_ok());
        assert!(validate_reconciliation_partners(None, None).is_ok());
    }

    #[test]
    fn reconciliation_rejects_mismatched_or_missing_partners() {
        let mismatch = validate_reconciliation_partners(Some(10), Some(20));
        assert!(mismatch.is_err());
        assert!(mismatch
            .unwrap_err()
            .contains("different partners"));

        assert!(validate_reconciliation_partners(Some(10), None).is_err());
        assert!(validate_reconciliation_partners(None, Some(20)).is_err());
    }
}
