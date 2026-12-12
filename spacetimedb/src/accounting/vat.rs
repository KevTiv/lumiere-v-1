//! Shared VAT boxes for both report generation commands. A register entry
//! needs two server receipts. A reference or caller-supplied JSON alone is
//! insufficient, and the original POS rows may already have been archived.
use std::collections::{BTreeMap, BTreeSet};

use serde_json::{json, Value};
use spacetimedb::{Identity, ReducerContext, Timestamp};

use super::financial_statements::FinancialReport;
use super::idempotency::{accounting_operation_receipt, receipt_id};
use super::journal_entries::{account_move, account_move_line, AccountMove};
use super::money::pilot_money_minor_units;
use super::pos_posting::{posting_key, Source};
use crate::core::reference::require_currency_by_id;
use crate::sales::pos_transactions::{pos_order, POS_ORDER_HOT_RETENTION};
use crate::types::{AccountMoveState, MoveType, PosOrderState};
use crate::workflow::authorization::require_workflow_company_access;

#[derive(Default, Debug, PartialEq)]
struct RegisterAmounts {
    base: i128,
    tax: i128,
    tender: i128,
    stock: i128,
}

impl RegisterAmounts {
    fn add(&mut self, source: Source, debit: i64, credit: i64, refund: bool) -> Result<(), String> {
        if debit < 0 || credit < 0 || (debit == 0) == (credit == 0) {
            return Err("Invalid POS VAT journal amounts".into());
        }
        let signed = i128::from(credit) - i128::from(debit);
        let expected_credit = matches!(
            source,
            Source::Revenue(_) | Source::Tax(_) | Source::Inventory(_)
        );
        if (signed > 0) != (expected_credit != refund) {
            return Err("POS VAT journal direction disagrees with receipt".into());
        }
        match source {
            Source::Revenue(_) => self.base += signed,
            Source::Tax(_) => self.tax += signed,
            Source::Cash(_) | Source::Clearing(_) => self.tender -= signed,
            Source::Cost(_) | Source::Inventory(_) => self.stock += signed,
        }
        Ok(())
    }

    fn validate(&self) -> Result<(), String> {
        if self.tender == 0 || self.base + self.tax != self.tender || self.stock != 0 {
            return Err("Cannot verify POS VAT against the posted tender and stock lines".into());
        }
        Ok(())
    }
}

fn in_report(report: &FinancialReport, entry: &AccountMove) -> bool {
    entry.organization_id == report.organization_id
        && entry.company_id == report.company_id
        && entry.state == AccountMoveState::Posted
        && (report.date_from..=report.date_to).contains(&entry.date)
        && (report.filter_journal_ids.is_empty()
            || report.filter_journal_ids.contains(&entry.journal_id))
        && (report.filter_partner_ids.is_empty()
            || entry
                .partner_id
                .is_some_and(|id| report.filter_partner_ids.contains(&id)))
}

struct Checkout {
    date: Timestamp,
    actor: Identity,
}

impl Checkout {
    fn entry(
        &self,
        ctx: &ReducerContext,
        report: &FinancialReport,
        order_id: u64,
    ) -> Result<AccountMove, String> {
        let org = report.organization_id;
        let company = report.company_id;
        let key = posting_key(order_id);
        let receipt = ctx
            .db
            .accounting_operation_receipt()
            .id()
            .find(&receipt_id(org, company, "create_account_move", &key))
            .filter(|r| {
                r.organization_id == org
                    && r.company_id == company
                    && r.action_kind == "create_account_move"
                    && r.idempotency_key == key
                    && r.created_by == self.actor
                    && r.created_at == self.date
                    && r.result_table == "account_move"
            })
            .ok_or("Missing POS journal receipt for VAT report")?;
        ctx.db
            .account_move()
            .id()
            .find(&receipt.result_id)
            .filter(|entry| {
                entry.organization_id == org
                    && entry.company_id == company
                    && entry.date == self.date
                    && entry.ref_ == Some(format!("POS/{order_id}"))
                    && entry.create_uid == Some(self.actor)
                    && entry.create_date == Some(self.date)
            })
            .ok_or("POS receipt and journal entry disagree")
            .map_err(String::from)
    }
}

fn register_amounts(
    ctx: &ReducerContext,
    entry: &AccountMove,
    order_id: u64,
    decimals: u8,
    refund: bool,
) -> Result<RegisterAmounts, String> {
    let units = |value| pilot_money_minor_units(value, decimals);
    let mut amounts = RegisterAmounts::default();
    let mut sources = BTreeSet::new();
    for line in ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&entry.id)
    {
        let source: Source = serde_json::from_str(line.metadata.as_deref().unwrap_or_default())
            .map_err(|_| "Missing POS VAT line source")?;
        if line.organization_id != entry.organization_id
            || line.company_id != entry.company_id
            || line.currency_id != entry.currency_id
            || line.company_currency_id != entry.company_currency_id
            || line.date != entry.date
            || line.journal_id != entry.journal_id
            || line.parent_state != AccountMoveState::Posted
            || !sources.insert(source)
            || (matches!(source, Source::Tax(_))
                && (line.tax_line_id.is_none() || line.tax_group_id.is_none()))
        {
            return Err("POS VAT journal line is inconsistent or duplicated".into());
        }
        amounts.add(source, units(line.debit)?, units(line.credit)?, refund)?;
    }
    amounts.validate()?;
    // Hot or rehydrated orders provide an independent cross-check. The two
    // immutable command receipts and posted ledger remain after cooling.
    if let Some(order) = ctx.db.pos_order().id().find(&order_id) {
        if order.organization_id != entry.organization_id
            || order.company_id != entry.company_id
            || order.sale_journal != entry.journal_id
            || order.date_order != entry.date
            || !matches!(order.state, PosOrderState::Paid | PosOrderState::Done)
            || order.to_invoice
            || order.account_move != Some(entry.id)
            || i128::from(units(order.amount_subtotal)?) != amounts.base
            || i128::from(units(order.amount_tax)?) != amounts.tax
            || i128::from(units(order.amount_total)?) != amounts.tender
        {
            return Err("POS receipt totals do not match the posted VAT journal".into());
        }
    }
    Ok(amounts)
}

#[derive(Default)]
struct RegisterTotals {
    base: i128,
    tax: i128,
    sales: u64,
    refunds: u64,
}

fn register_totals(
    ctx: &ReducerContext,
    report: &FinancialReport,
    decimals: u8,
) -> Result<RegisterTotals, String> {
    // Keep only this period and the allowed lookback for a partial return.
    // POS rejects refunds after the original sale's hot window, even if a
    // receipt is later rehydrated.
    let mut orders = BTreeMap::new();
    for receipt in ctx
        .db
        .accounting_operation_receipt()
        .accounting_operation_receipt_by_scope()
        .filter((
            &report.organization_id,
            &report.company_id,
            &"create_pos_order".to_string(),
        ))
    {
        if receipt.result_table != "pos_order"
            || !receipt.idempotency_key.starts_with("pos:post:")
            || receipt.created_at > report.date_to
            || receipt.created_at + POS_ORDER_HOT_RETENTION < report.date_from
        {
            continue;
        }
        let checkout = Checkout {
            date: receipt.created_at,
            actor: receipt.created_by,
        };
        if orders.insert(receipt.result_id, checkout).is_some() {
            return Err("Duplicate POS checkout evidence".into());
        }
    }

    let mut totals = RegisterTotals::default();
    for (&id, checkout) in &orders {
        if checkout.date < report.date_from {
            continue;
        }
        let entry = checkout.entry(ctx, report, id)?;
        if entry.move_type != MoveType::Entry || !in_report(report, &entry) {
            continue;
        }
        if entry.currency_id != entry.company_currency_id
            || entry.currency_id != report.currency_id
            || entry.company_currency_id != report.result_currency_id
        {
            return Err("POS VAT reports require the posted company currency".into());
        }
        let metadata: Value = serde_json::from_str(entry.metadata.as_deref().unwrap_or_default())
            .map_err(|_| "Missing POS VAT entry metadata")?;
        if metadata["pos_order_id"] != id.to_string() {
            return Err("POS VAT entry does not identify its checkout".into());
        }
        let refund = match (
            &metadata["reverses_pos_order_id"],
            &metadata["reverses_pos_move_id"],
        ) {
            (Value::Null, Value::Null) => false,
            (Value::String(original), Value::String(reversed)) => {
                let source = original
                    .parse::<u64>()
                    .map_err(|_| "Invalid POS VAT refund source")?;
                let sale = orders
                    .get(&source)
                    .ok_or("Missing original POS sale receipt")?
                    .entry(ctx, report, source)?;
                if source == id
                    || sale.id.to_string() != *reversed
                    || sale.date > entry.date
                    || sale.journal_id != entry.journal_id
                    || sale.currency_id != entry.currency_id
                    || sale.move_type != MoveType::Entry
                    || sale.state != AccountMoveState::Posted
                {
                    return Err("POS VAT refund has no matching posted sale".into());
                }
                true
            }
            _ => return Err("Incomplete POS VAT reversal reference".into()),
        };
        let amounts = register_amounts(ctx, &entry, id, decimals, refund)?;
        totals.base += amounts.base;
        totals.tax += amounts.tax;
        if refund {
            totals.refunds += 1;
        } else {
            totals.sales += 1;
        }
    }
    Ok(totals)
}

pub(super) fn calculate(
    ctx: &ReducerContext,
    report: &FinancialReport,
    locale: &str,
) -> Result<Value, String> {
    require_workflow_company_access(ctx, report.organization_id, report.company_id, ctx.sender())?;
    if report.target_move != "posted"
        || !report.filter_account_ids.is_empty()
        || !report.filter_analytic_account_ids.is_empty()
    {
        return Err("VAT requires posted documents without partial ledger account filters".into());
    }
    let currency = require_currency_by_id(ctx, report.currency_id)?;
    if currency.organization_id != report.organization_id || !currency.active {
        return Err("VAT report currency is unavailable to this organization".into());
    }

    let pos = register_totals(ctx, report, currency.decimal_places)?;
    let scale = 10f64.powi(i32::from(currency.decimal_places));
    if pos.base.abs() > 9_007_199_254_740_991 || pos.tax.abs() > 9_007_199_254_740_991 {
        return Err("POS VAT total exceeds supported currency precision".into());
    }
    let pos_base = pos.base as f64 / scale;
    let pos_tax = pos.tax as f64 / scale;
    let (mut sales_base, mut sales_tax) = (pos_base, pos_tax);
    let (mut purchase_base, mut purchase_tax) = (0.0, 0.0);

    // Keep the existing invoice/refund header semantics. Ordinary journal
    // entries never enter this path, even if they look like a POS entry.
    for entry in ctx
        .db
        .account_move()
        .move_by_company()
        .filter(&report.company_id)
    {
        if !in_report(report, &entry) {
            continue;
        }
        let (base, tax) = match entry.move_type {
            MoveType::OutInvoice | MoveType::OutRefund => (&mut sales_base, &mut sales_tax),
            MoveType::InInvoice | MoveType::InRefund => (&mut purchase_base, &mut purchase_tax),
            _ => continue,
        };
        if (pos.sales != 0 || pos.refunds != 0) && entry.currency_id != report.currency_id {
            return Err("Cannot combine foreign currency invoice totals with POS VAT".into());
        }
        *base += entry.amount_untaxed;
        *tax += entry.amount_tax;
    }

    Ok(json!({
        "locale": locale,
        "boxes": {
            "box_01_taxable_supplies": sales_base,
            "box_02_vat_due_on_sales": sales_tax,
            "box_03_taxable_purchases": purchase_base,
            "box_04_vat_deductible": purchase_tax,
            "box_71_vat_payable": (sales_tax - purchase_tax).max(0.0),
            "box_72_vat_refundable": (purchase_tax - sales_tax).max(0.0),
        },
        "summary": {
            "sales_base": sales_base,
            "sales_tax": sales_tax,
            "purchase_base": purchase_base,
            "purchase_tax": purchase_tax,
            "net_vat": sales_tax - purchase_tax,
            "pos_sales_base": pos_base,
            "pos_sales_tax": pos_tax,
            "pos_receipts": pos.sales,
            "pos_refunds": pos.refunds,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::{RegisterAmounts, Source};

    #[test]
    fn exact_vat_excludes_tenders_inventory_and_cost_of_sales() {
        let mut sale = RegisterAmounts::default();
        for (source, debit, credit) in [
            (Source::Cash(1), 800, 0),
            (Source::Clearing(2), 2830, 0),
            (Source::Revenue(7), 0, 3000),
            (Source::Tax(7), 0, 630),
            (Source::Cost(4), 1234, 0),
            (Source::Inventory(4), 0, 1234),
        ] {
            sale.add(source, debit, credit, false).unwrap();
        }
        sale.validate().unwrap();
        assert_eq!((sale.base, sale.tax), (3000, 630));

        let mut returned = RegisterAmounts::default();
        returned.add(Source::Clearing(2), 0, 1210, true).unwrap();
        returned.add(Source::Revenue(7), 1000, 0, true).unwrap();
        returned.add(Source::Tax(7), 210, 0, true).unwrap();
        returned.validate().unwrap();
        assert_eq!((returned.base, returned.tax), (-1000, -210));
        assert_eq!(
            (sale.base + returned.base, sale.tax + returned.tax),
            (2000, 420)
        );
    }

    #[test]
    fn missing_tax_mismatched_signs_and_unbalanced_stock_fail_closed() {
        let mut sale = RegisterAmounts::default();
        assert!(sale.add(Source::Tax(7), 21, 0, false).is_err());
        assert!(sale.add(Source::Revenue(7), 0, 100, true).is_err());
        assert!(sale.add(Source::Cash(1), 121, 21, false).is_err());
        sale.add(Source::Cash(1), 121, 0, false).unwrap();
        sale.add(Source::Revenue(7), 0, 100, false).unwrap();
        assert!(sale.validate().is_err());
        sale.add(Source::Tax(7), 0, 21, false).unwrap();
        sale.validate().unwrap();
        sale.add(Source::Cost(4), 10, 0, false).unwrap();
        assert!(sale.validate().is_err());
    }
}
