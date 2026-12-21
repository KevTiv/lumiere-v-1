//! Exact effects of ordinary payment registration. An invoice's matching number
//! is only its latest owner. Append a private, ordered receipt per application
//! and release so an earlier payment can be removed without erasing a later one.
//! Statement settlements retain their own snapshot and reversal protocol.

use super::idempotency::{accounting_operation_receipt, record_result};
use super::journal_entries::{AccountMove, AccountMoveLine};
use super::money::pilot_money_minor_units;
use super::payments::AccountPayment;
use serde::{Deserialize, Serialize};
use spacetimedb::ReducerContext;
use std::collections::BTreeMap;

const CONFLICT: &str = "Reconciled invoices have allocations owned by another payment or missing evidence. Review in Finance.";

#[derive(Serialize, Deserialize)]
struct Share {
    line: u64,
    account: u64,
    balance: i64,
    applied: i64,
}

impl Share {
    fn new(line: &AccountMoveLine, applied: i64, decimals: u8) -> Result<Self, String> {
        Ok(Self {
            line: line.id,
            account: line.account_id,
            balance: pilot_money_minor_units(line.balance, decimals)?,
            applied,
        })
    }

    fn validate(&self, line: &AccountMoveLine, decimals: u8) -> Result<(), String> {
        if self.applied <= 0
            || self.account != line.account_id
            || self.balance != pilot_money_minor_units(line.balance, decimals)?
        {
            return Err(CONFLICT.into());
        }
        Ok(())
    }
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Effect {
    invoice: Vec<Share>,
    clearing: Vec<Share>,
}

impl Effect {
    pub(super) fn invoice(
        &mut self,
        line: &AccountMoveLine,
        applied: i64,
        decimals: u8,
    ) -> Result<(), String> {
        self.invoice.push(Share::new(line, applied, decimals)?);
        Ok(())
    }

    pub(super) fn clearing(
        &mut self,
        line: &AccountMoveLine,
        applied: i64,
        decimals: u8,
    ) -> Result<(), String> {
        self.clearing.push(Share::new(line, applied, decimals)?);
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct Entry {
    payment_move: u64,
    currency: u64,
    decimals: u8,
    order: Option<u64>,
    // None releases the exact previous registration. Do not edit historical receipts.
    effect: Option<Effect>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    correction: Option<super::allocation_unwind::LinkedAllocationCorrection>,
}

fn stream(invoice_id: u64) -> String {
    format!("invoice_application:{invoice_id}")
}

pub(super) fn record(
    ctx: &ReducerContext,
    invoice: &AccountMove,
    payment: &AccountPayment,
    decimals: u8,
    effect: Option<Effect>,
) -> Result<(), String> {
    record_with_correction(ctx, invoice, payment, decimals, effect, None)
}

pub(super) fn record_with_correction(
    ctx: &ReducerContext,
    invoice: &AccountMove,
    payment: &AccountPayment,
    decimals: u8,
    effect: Option<Effect>,
    correction: Option<super::allocation_unwind::LinkedAllocationCorrection>,
) -> Result<(), String> {
    let kind = stream(invoice.id);
    let next = ctx
        .db
        .accounting_operation_receipt()
        .accounting_operation_receipt_by_scope()
        .filter((&invoice.organization_id, &invoice.company_id, &kind))
        .count();
    let payload = serde_json::to_string(&Entry {
        payment_move: payment.move_id.ok_or(CONFLICT)?,
        currency: invoice.currency_id,
        decimals,
        order: invoice.sale_order_id,
        effect,
        correction,
    })
    .map_err(|e| e.to_string())?;
    record_result(
        ctx,
        invoice.organization_id,
        invoice.company_id,
        &kind,
        format!("{next:020}"),
        payload,
        "account_payment",
        payment.id,
    );
    Ok(())
}

struct Application {
    payment: u64,
    journal: u64,
    shares: Effect,
}

fn active(
    ctx: &ReducerContext,
    invoice: &AccountMove,
    decimals: u8,
) -> Result<Vec<Application>, String> {
    let mut receipts: Vec<_> = ctx
        .db
        .accounting_operation_receipt()
        .accounting_operation_receipt_by_scope()
        .filter((
            &invoice.organization_id,
            &invoice.company_id,
            &stream(invoice.id),
        ))
        .collect();
    receipts.sort_unstable_by(|a, b| a.idempotency_key.cmp(&b.idempotency_key));
    let mut active = Vec::<Application>::new();
    for (index, receipt) in receipts.into_iter().enumerate() {
        let entry: Entry =
            serde_json::from_str(&receipt.payload_fingerprint).map_err(|_| CONFLICT)?;
        if receipt.result_table != "account_payment"
            || receipt.idempotency_key != format!("{index:020}")
            || entry.order != invoice.sale_order_id
            || entry.currency != invoice.currency_id
            || entry.decimals != decimals
        {
            return Err(CONFLICT.into());
        }
        let payment = receipt.result_id;
        let prior = active.iter().position(|a| a.payment == payment);
        match (entry.effect, prior) {
            (Some(shares), None) => active.push(Application {
                payment,
                journal: entry.payment_move,
                shares,
            }),
            (None, Some(i)) if active[i].journal == entry.payment_move => {
                active.remove(i);
            }
            _ => return Err(CONFLICT.into()),
        }
    }
    Ok(active)
}

pub(super) struct Restoration {
    pub lines: Vec<AccountMoveLine>,
    pub applied: i64,
    pub tracked: bool,
}

#[derive(Default)]
pub(super) struct Clearing {
    amounts: BTreeMap<u64, (u64, i64, i64)>,
}

impl Clearing {
    pub(super) fn verify(&self, lines: &[AccountMoveLine], decimals: u8) -> Result<(), String> {
        if self.amounts.is_empty() {
            return Ok(());
        }
        for (&id, &(account, balance, applied)) in &self.amounts {
            let line = lines.iter().find(|line| line.id == id).ok_or(CONFLICT)?;
            if line.account_id != account
                || pilot_money_minor_units(line.balance, decimals)? != balance
                || balance.abs() - pilot_money_minor_units(line.amount_residual, decimals)?.abs()
                    != applied
            {
                return Err(CONFLICT.into());
            }
        }
        Ok(())
    }

    /// Verify a selective release of one (or a subset) of a payment's allocations
    /// without requiring the entire payment clearing line to be unwound.
    /// Returns exact `(clearing_line_id, restored_minor)` deltas to add back.
    pub(super) fn verify_selective(
        &self,
        lines: &[AccountMoveLine],
        decimals: u8,
    ) -> Result<BTreeMap<u64, i64>, String> {
        let mut deltas = BTreeMap::new();
        for (&id, &(account, balance, applied)) in &self.amounts {
            let line = lines.iter().find(|line| line.id == id).ok_or(CONFLICT)?;
            let current_residual = pilot_money_minor_units(line.amount_residual, decimals)?.abs();
            let total_applied = balance
                .abs()
                .checked_sub(current_residual)
                .ok_or(CONFLICT)?;
            if line.account_id != account
                || pilot_money_minor_units(line.balance, decimals)? != balance
                || applied <= 0
                || applied > total_applied
            {
                return Err(CONFLICT.into());
            }
            deltas.insert(id, applied);
        }
        Ok(deltas)
    }

    /// Build a complete restoration plan before writing any journal or order.
    pub(super) fn plan(
        &mut self,
        ctx: &ReducerContext,
        payment: &AccountPayment,
        invoice: &AccountMove,
        lines: &[AccountMoveLine],
        decimals: u8,
    ) -> Result<Option<Restoration>, String> {
        let active = active(ctx, invoice, decimals)?;
        if active.is_empty() {
            return Ok(None);
        } // Original single-owner checks only for legacy records.
        let selected = active
            .iter()
            .find(|a| a.payment == payment.id)
            .ok_or(CONFLICT)?;
        if Some(selected.journal) != payment.move_id || payment.currency_id != invoice.currency_id {
            return Err(CONFLICT.into());
        }
        let mut clearing = 0_i64;
        for share in &selected.shares.clearing {
            let entry = self
                .amounts
                .entry(share.line)
                .or_insert((share.account, share.balance, 0));
            if entry.0 != share.account || entry.1 != share.balance || share.applied <= 0 {
                return Err(CONFLICT.into());
            }
            entry.2 = entry.2.checked_add(share.applied).ok_or(CONFLICT)?;
            clearing = clearing.checked_add(share.applied).ok_or(CONFLICT)?;
        }
        let mut restored = Vec::new();
        let mut total = 0_i64;
        let mut residual = 0_i64;
        for line in lines {
            if line.organization_id != invoice.organization_id
                || line.company_id != invoice.company_id
                || line.currency_id != invoice.currency_id
            {
                return Err(CONFLICT.into());
            }
            let mut applied = 0_i64;
            let mut owned = 0_i64;
            let mut latest = None;
            let mut survivor = None;
            for row in &active {
                for share in row.shares.invoice.iter().filter(|s| s.line == line.id) {
                    share.validate(line, decimals)?;
                    applied = applied.checked_add(share.applied).ok_or(CONFLICT)?;
                    latest = Some(format!("MATCH-{}-{}", row.journal, invoice.id));
                    if row.payment == payment.id {
                        owned = owned.checked_add(share.applied).ok_or(CONFLICT)?;
                    } else {
                        survivor = latest.clone();
                    }
                }
            }
            let balance = pilot_money_minor_units(line.balance, decimals)?;
            let open = pilot_money_minor_units(line.amount_residual, decimals)?;
            residual = residual.checked_add(open.abs()).ok_or(CONFLICT)?;
            if latest != line.matching_number
                || balance.abs() - open.abs() != applied
                || (open != 0 && open.signum() != balance.signum())
            {
                return Err(CONFLICT.into());
            }
            if owned == 0 {
                continue;
            }
            total = total.checked_add(owned).ok_or(CONFLICT)?;
            let value = (open.abs() + owned) as f64 * balance.signum() as f64
                / 10_f64.powi(i32::from(decimals));
            restored.push(AccountMoveLine {
                amount_residual: value,
                amount_residual_currency: value,
                matching_number: survivor,
                is_matching: false,
                ..line.clone()
            });
        }
        if total == 0
            || total != clearing
            || residual != pilot_money_minor_units(invoice.amount_residual, decimals)?.abs()
        {
            return Err(CONFLICT.into());
        }
        Ok(Some(Restoration {
            lines: restored,
            applied: total,
            tracked: true,
        }))
    }
}
