//! Journal owner for paid, non-invoiced register orders. The checkout reducer
//! calls this in its transaction and includes the resulting rows in its commit.
use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::json;
use spacetimedb::ReducerContext;

use super::fiscal_periods::ensure_accounting_period_open_for_date;
use super::idempotency::{accounting_operation_receipt, receipt_id, replayed_result};
use super::journal_entries::{
    account_move, account_move_line, add_account_move_line, create_account_move, post_account_move,
    AccountMove, AccountMoveLine, CreateAccountMoveParams,
};
use super::line_params::journal_line_params;
use super::money::pilot_money_minor_units;
use super::relations::{
    require_active_account, require_active_currency_id, require_active_journal, require_active_tax,
    require_contact_in_scope,
};
use super::tax_management::account_tax_group;
use crate::core::organization::company;
use crate::core::persistence::RowChange;
use crate::core::reference::{document_sequence, uom};
use crate::inventory::product::{product, Product};
use crate::inventory::product_category::product_category;
use crate::inventory::warehouse::stock_location;
use crate::sales::pos_config::{pos_payment_method, PosConfig};
use crate::sales::pos_transactions::{pos_order_line, pos_payment, PosOrder, PosOrderLine};
use crate::types::{
    AccountInternalGroup as Group, AccountMoveState, AccountTypeInternal as Kind, JournalType,
    MoveType, PaymentMethodType, PaymentStatus, PosOrderState, TaxAmountType, TaxTypeUse,
};
use crate::workflow::authorization::require_workflow_company_access;

mod amounts {
    use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};

    pub(super) fn amount(units: i64, decimals: u8) -> Result<f64, String> {
        let value = units as f64 / 10f64.powi(i32::from(decimals));
        if pilot_money_minor_units(value, decimals)? != units {
            return Err("POS posting exceeds currency precision".into());
        }
        Ok(value)
    }

    /// The register enters net unit prices. Inclusive catalog prices are
    /// backed out before multiplying, then the gross rounding residual is tax.
    pub(super) fn sale_line(
        decimals: u8,
        catalog_price: f64,
        unit_price: f64,
        qty: f64,
        rate: f64,
        included: bool,
    ) -> Result<(i64, i64), String> {
        pilot_money_minor_units(catalog_price, decimals)?;
        if catalog_price < 0.0
            || !qty.is_finite()
            || qty <= 0.0
            || !rate.is_finite()
            || rate < 0.0
            || !unit_price.is_finite()
            || unit_price < 0.0
        {
            return Err("Invalid POS price, quantity or tax rate".into());
        }
        let factor = 1.0 + rate / 100.0;
        let expected = if included {
            catalog_price / factor
        } else {
            catalog_price
        };
        if (unit_price - expected).abs() > 1e-10 {
            return Err("POS unit price differs from the product price".into());
        }
        let net = expected * qty;
        let gross = if included {
            catalog_price * qty
        } else {
            net * factor
        };
        validate_pilot_money_amount("POS gross amount", gross)?;
        let scale = 10f64.powi(i32::from(decimals));
        let base = (net * scale).round() as i64;
        let total = ((gross + f64::EPSILON) * scale).round() as i64;
        Ok((base, total - base))
    }

    pub(super) fn net_cash(cash: i64, change: i64) -> Result<i64, String> {
        if change < 0 || (change > 0 && change > cash) {
            return Err("POS change must come from the cash tender".into());
        }
        Ok(cash - change)
    }

    pub(super) fn check_balance(units: impl Iterator<Item = i64>) -> Result<(), String> {
        let mut debit = 0i128;
        let mut credit = 0i128;
        for value in units {
            if value > 0 {
                debit += i128::from(value);
            } else {
                credit -= i128::from(value);
            }
        }
        if debit == 0 || debit != credit {
            return Err("POS entry must balance exactly in company currency".into());
        }
        Ok(())
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn inclusive_and_exclusive_prices_validate_against_the_catalog() {
            assert_eq!(
                sale_line(2, 12.10, 10.0, 2.0, 21.0, true).unwrap(),
                (2000, 420)
            );
            assert_eq!(
                sale_line(2, 10.0, 10.0, 2.0, 21.0, false).unwrap(),
                (2000, 420)
            );
            assert_eq!(
                sale_line(2, 1.0, 1.0 / 1.21, 1.0, 21.0, true).unwrap(),
                (83, 17)
            );
            assert_eq!(
                sale_line(3, 1.235, 1.235, 1.0, 0.0, false).unwrap(),
                (1235, 0)
            );
            assert!(sale_line(2, 10.0, 9.99, 1.0, 0.0, false).is_err());
            assert!(sale_line(2, 10.0, 10.0, 1.0, f64::NAN, false).is_err());
            assert!(sale_line(2, 1.001, 1.001, 1.0, 0.0, false).is_err());
        }

        #[test]
        fn split_cash_clearing_revenue_tax_and_stock_balance_in_both_directions() {
            let cash = net_cash(1500, 290).unwrap();
            let entry = [cash, 1210, -2000, -420, 785, -785];
            check_balance(entry.into_iter()).unwrap();
            check_balance(entry.into_iter().map(|value| -value)).unwrap();
            assert_eq!(net_cash(-500, 0).unwrap(), -500);
            assert!(net_cash(100, 101).is_err());
            assert!(net_cash(-100, 1).is_err());
            assert!(check_balance([100, -99].into_iter()).is_err());
            assert!(check_balance([0, 0].into_iter()).is_err());
            assert_eq!(amount(-1210, 2).unwrap(), -12.1);
        }
    }
}

// Keys refer to the paid order: payment method, receipt line, or stock product.
// An actual refund resolves these keys in the posted source, never in today's
// product or payment account mappings.
#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Deserialize)]
pub(super) enum Source {
    Cash(u64),
    Clearing(u64),
    Revenue(u64),
    Tax(u64),
    Cost(u64),
    Inventory(u64),
}

impl Source {
    fn label(self) -> &'static str {
        match self {
            Self::Cash(_) => "POS cash",
            Self::Clearing(_) => "POS clearing",
            Self::Revenue(_) => "POS sales",
            Self::Tax(_) => "POS sales tax",
            Self::Cost(_) => "POS cost of sales",
            Self::Inventory(_) => "POS inventory",
        }
    }

    fn accepts_account(self, kind: Option<Kind>, group: Option<Group>) -> bool {
        // Never introduce an open customer or supplier balance for a paid order.
        if matches!(kind, Some(Kind::Receivable | Kind::Payable)) {
            return false;
        }
        let (expected, expected_group) = match self {
            Self::Cash(_) => (Kind::Liquidity, Group::Asset),
            Self::Clearing(_) if kind == Some(Kind::Liquidity) => (Kind::Liquidity, Group::Asset),
            Self::Clearing(_) | Self::Inventory(_) => (Kind::Asset, Group::Asset),
            Self::Revenue(_) => (Kind::Income, Group::Income),
            Self::Tax(_) => (Kind::Liability, Group::Liability),
            Self::Cost(_) => (Kind::Expense, Group::Expense),
        };
        if matches!(self, Self::Cash(_)) && kind != Some(Kind::Liquidity) {
            return false;
        }
        (kind.is_some() || group.is_some())
            && kind.is_none_or(|value| value == expected)
            && group.is_none_or(|value| value == expected_group)
    }
}

#[cfg(test)]
mod accounts {
    use super::{Group, Kind, Source};

    #[test]
    fn account_roles_require_evidence_and_exclude_trade_balances() {
        assert!(Source::Revenue(1).accepts_account(None, Some(Group::Income)));
        assert!(Source::Cash(1).accepts_account(Some(Kind::Liquidity), Some(Group::Asset)));
        assert!(Source::Clearing(1).accepts_account(Some(Kind::Asset), Some(Group::Asset)));
        assert!(Source::Tax(1).accepts_account(Some(Kind::Liability), None));
        assert!(Source::Cost(1).accepts_account(None, Some(Group::Expense)));
        assert!(!Source::Cash(1).accepts_account(None, Some(Group::Asset)));
        assert!(!Source::Clearing(1).accepts_account(Some(Kind::Receivable), Some(Group::Asset)));
        assert!(!Source::Tax(1).accepts_account(Some(Kind::Payable), Some(Group::Liability)));
        assert!(!Source::Inventory(1).accepts_account(Some(Kind::Liquidity), Some(Group::Asset)));
        assert!(!Source::Cost(1).accepts_account(Some(Kind::Expense), Some(Group::Income)));
        assert!(!Source::Revenue(1).accepts_account(None, None));
    }
}

struct Leg {
    source: Source,
    account_id: u64,
    units: i64,
    product_id: Option<u64>,
    tax: Option<(u64, u64)>,
}

struct Posting<'a> {
    ctx: &'a ReducerContext,
    config: &'a PosConfig,
    order: &'a PosOrder,
    decimals: u8,
    original: Option<&'a PosOrder>,
    prior: BTreeMap<Source, AccountMoveLine>,
    legs: Vec<Leg>,
}

impl Posting<'_> {
    fn units(&self, value: f64) -> Result<i64, String> {
        pilot_money_minor_units(value, self.decimals)
    }

    fn add(
        &mut self,
        source: Source,
        configured: Option<u64>,
        units: i64,
        product_id: Option<u64>,
        tax: Option<(u64, u64)>,
    ) -> Result<(), String> {
        if units == 0 {
            return Ok(());
        }
        let account_id = if self.original.is_some() {
            let prior = self
                .prior
                .get(&source)
                .ok_or("Missing original POS account mapping")?;
            let balance = self.units(prior.balance)?;
            if prior.product_id != product_id
                || balance.signum() == units.signum()
                || balance.abs() < units.abs()
            {
                return Err("POS return does not match the posted sale".into());
            }
            prior.account_id
        } else {
            configured.ok_or_else(|| format!("{} requires a configured account", source.label()))?
        };
        let cfg = self.config;
        let account = require_active_account(
            self.ctx,
            cfg.organization_id,
            cfg.company_id,
            account_id,
            source.label(),
        )?;
        if account.is_off_balance
            || account.currency_id.is_some_and(|id| id != cfg.currency_id)
            || (!account.allowed_journal_ids.is_empty()
                && !account.allowed_journal_ids.contains(&cfg.journal_id))
            || !source.accepts_account(account.internal_type, account.internal_group)
        {
            return Err(format!(
                "{} account type, journal or currency is invalid",
                source.label()
            ));
        }
        self.legs.push(Leg {
            source,
            account_id,
            units,
            product_id,
            tax,
        });
        Ok(())
    }

    fn tenders(&mut self, total: i64) -> Result<(), String> {
        let cfg = self.config;
        let order = self.order;
        let mut tenders = BTreeMap::<u64, i64>::new();
        let mut payments = BTreeSet::new();
        let mut paid = 0i64;
        for id in &order.statement_ids {
            let payment = self
                .ctx
                .db
                .pos_payment()
                .id()
                .find(id)
                .filter(|p| {
                    p.organization_id == cfg.organization_id
                        && p.company_id == cfg.company_id
                        && p.order_id == order.id
                        && p.session_id == order.session_id
                        && p.currency_id == cfg.currency_id
                        && p.payment_status == PaymentStatus::Done
                        && !p.is_change
                })
                .ok_or("POS tender is not confirmed for this receipt")?;
            let units = self.units(payment.amount)?;
            if !payments.insert(*id) || units.signum() != total.signum() {
                return Err("Duplicate or incorrectly signed POS tender".into());
            }
            paid = paid.checked_add(units).ok_or("POS tender overflow")?;
            *tenders.entry(payment.payment_method_id).or_default() += units;
        }
        let change = self.units(order.amount_return)?;
        if paid != self.units(order.amount_paid)?
            || paid.checked_sub(change) != Some(total)
            || (self.original.is_some() && change != 0)
        {
            return Err("POS tenders and change do not settle the sale".into());
        }

        let mut cash = None;
        for (method_id, units) in tenders {
            let method = self
                .ctx
                .db
                .pos_payment_method()
                .id()
                .find(&method_id)
                .filter(|m| {
                    m.organization_id == cfg.organization_id
                        && m.company_id == cfg.company_id
                        && m.active
                })
                .ok_or("POS payment method is not active for this company")?;
            match method.payment_method_type {
                PaymentMethodType::Cash => {
                    let account = if self.original.is_none() {
                        let journal = require_active_journal(
                            self.ctx,
                            cfg.organization_id,
                            cfg.company_id,
                            method
                                .cash_journal_id
                                .ok_or("POS cash method requires a cash journal")?,
                            "POS cash",
                        )?;
                        if journal.type_ != JournalType::Cash
                            || journal.currency_id.is_some_and(|id| id != cfg.currency_id)
                        {
                            return Err("POS cash journal type or currency is invalid".into());
                        }
                        Some(
                            journal
                                .default_account_id
                                .ok_or("POS cash journal requires a liquidity account")?,
                        )
                    } else {
                        None
                    };
                    if cash.replace((method_id, units, account)).is_some() {
                        return Err("Use one cash method per receipt for change allocation".into());
                    }
                }
                PaymentMethodType::Bank
                | PaymentMethodType::Card
                | PaymentMethodType::DigitalWallet => {
                    if let Some(id) = method.journal_id {
                        let journal = require_active_journal(
                            self.ctx,
                            cfg.organization_id,
                            cfg.company_id,
                            id,
                            "POS clearing",
                        )?;
                        if journal.type_ != JournalType::Bank
                            || journal.currency_id.is_some_and(|id| id != cfg.currency_id)
                        {
                            return Err("POS clearing journal type or currency is invalid".into());
                        }
                    }
                    self.add(
                        Source::Clearing(method_id),
                        method.outstanding_account_id,
                        units,
                        None,
                        None,
                    )?;
                }
                _ => return Err("Unsupported POS tender for accounting".into()),
            }
        }
        if let Some((id, units, account)) = cash {
            self.add(
                Source::Cash(id),
                account,
                amounts::net_cash(units, change)?,
                None,
                None,
            )?;
        } else if change != 0 {
            return Err("POS change requires a cash tender".into());
        }
        Ok(())
    }

    fn sale_line(
        &mut self,
        line: &PosOrderLine,
        item: &Product,
        net: i64,
        vat: i64,
    ) -> Result<(), String> {
        let cfg = self.config;
        if !item.sale_ok
            || !item.available_in_pos
            || line.refunded_orderline_id.is_some()
            || line.discount != 0.0
            || line.price_extra != 0.0
            || line.is_reward_line
            || line.tax_ids != item.taxes_id
        {
            return Err(
                "POS sale must use an eligible product, catalog price and configured taxes".into(),
            );
        }
        let (rate, included, tax, liability) = match item.taxes_id.as_slice() {
            [] => (0.0, false, None, None),
            [id] => {
                let rule = require_active_tax(
                    self.ctx,
                    cfg.organization_id,
                    cfg.company_id,
                    *id,
                    "POS sale",
                )?;
                if rule.type_tax_use != TaxTypeUse::Sale
                    || rule.amount_type != TaxAmountType::Percent
                    || rule.include_base_amount
                    || rule.has_negative_factor
                    || !rule.invoice_repartition_line_ids.is_empty()
                    || !rule.refund_repartition_line_ids.is_empty()
                {
                    return Err("POS requires a simple percentage sales tax".into());
                }
                let group = self
                    .ctx
                    .db
                    .account_tax_group()
                    .id()
                    .find(
                        &rule
                            .tax_group_id
                            .ok_or("POS sales tax requires a tax group")?,
                    )
                    .filter(|group| {
                        group.organization_id == cfg.organization_id
                            && group.company_id == cfg.company_id
                    })
                    .ok_or("POS sales tax group is outside this company")?;
                (
                    rule.amount,
                    rule.price_include,
                    Some((*id, group.id)),
                    group.tax_payable_account_id,
                )
            }
            _ => return Err("POS accounting supports one sales tax per product".into()),
        };
        let expected = amounts::sale_line(
            self.decimals,
            item.list_price,
            line.price_unit,
            line.qty,
            rate,
            included,
        )?;
        if (net, vat) != expected {
            return Err("POS line price or tax differs from the configured product".into());
        }
        self.add(
            Source::Revenue(line.id),
            item.property_account_income_id,
            -net,
            Some(item.id),
            None,
        )?;
        self.add(Source::Tax(line.id), liability, -vat, Some(item.id), tax)
    }

    fn refund_line(
        &mut self,
        line: &PosOrderLine,
        original: &PosOrder,
        net: i64,
        vat: i64,
    ) -> Result<(), String> {
        let id = line
            .refunded_orderline_id
            .ok_or("Missing source line for POS return")?;
        let source = self
            .ctx
            .db
            .pos_order_line()
            .id()
            .find(&id)
            .filter(|row| {
                row.organization_id == original.organization_id
                    && row.order_id == original.id
                    && original.lines.contains(&id)
                    && row.product_id == line.product_id
                    && row.product_uom_id == line.product_uom_id
                    && row.tax_ids == line.tax_ids
                    && row.price_unit == line.price_unit
                    && row.discount == line.discount
            })
            .ok_or("POS return does not match the original sale line")?;
        if !line.qty.is_finite() || line.qty >= 0.0 || -line.qty > source.qty || net > 0 || vat > 0
        {
            return Err("Invalid POS return quantity or amounts".into());
        }
        // The return reducer tracks cumulative quantity and allocates any
        // rounding residual. Ledger dimensions come from the original lines.
        let tax = self
            .prior
            .get(&Source::Tax(id))
            .and_then(|row| row.tax_line_id.zip(row.tax_group_id));
        if vat != 0 && tax.is_none() {
            return Err("POS return tax has no posted source".into());
        }
        self.add(
            Source::Revenue(id),
            None,
            -net,
            Some(source.product_id),
            None,
        )?;
        self.add(Source::Tax(id), None, -vat, Some(source.product_id), tax)
    }

    fn products(&mut self, costs: &BTreeMap<u64, f64>, total: i64) -> Result<(), String> {
        let cfg = self.config;
        let mut seen = BTreeSet::new();
        let mut stock = BTreeMap::new();
        let (mut subtotal, mut tax) = (0i64, 0i64);
        for id in &self.order.lines {
            let line = self
                .ctx
                .db
                .pos_order_line()
                .id()
                .find(id)
                .filter(|l| {
                    l.organization_id == cfg.organization_id
                        && l.order_id == self.order.id
                        && seen.insert(l.id)
                })
                .ok_or("Invalid or duplicate POS order line")?;
            let item = self
                .ctx
                .db
                .product()
                .id()
                .find(&line.product_id)
                .filter(|item| {
                    item.organization_id == cfg.organization_id
                        && item.active
                        && item.currency_id == cfg.currency_id
                        && item.uom_id == line.product_uom_id
                })
                .ok_or(
                    "POS line requires an active product in company currency and its stock unit",
                )?;
            self.ctx
                .db
                .uom()
                .id()
                .find(&item.uom_id)
                .filter(|unit| unit.organization_id == cfg.organization_id && unit.is_active)
                .ok_or("POS product unit is inactive or outside the organization")?;
            self.ctx
                .db
                .product_category()
                .id()
                .find(&item.categ_id)
                .filter(|category| {
                    category.organization_id == cfg.organization_id
                        && category.company_id.is_none_or(|id| id == cfg.company_id)
                        && category.deleted_at.is_none()
                })
                .ok_or("POS product category is unavailable to this company")?;
            match item.type_.as_str() {
                "service" => {}
                "product" | "storable" | "consumable" | "consu" => {
                    stock.insert(item.id, item.property_account_expense_id);
                }
                _ => return Err("Unsupported POS product type".into()),
            }
            let net = self.units(line.price_subtotal)?;
            let vat = self.units(line.tax_amount)?;
            if net + vat != self.units(line.price_subtotal_incl)?
                || vat != self.units(line.tax_amount_currency)?
            {
                return Err("POS line totals are inconsistent".into());
            }
            if let Some(original) = self.original {
                self.refund_line(&line, original, net, vat)?;
            } else {
                self.sale_line(&line, &item, net, vat)?;
            }
            subtotal = subtotal.checked_add(net).ok_or("POS subtotal overflow")?;
            tax = tax.checked_add(vat).ok_or("POS tax overflow")?;
        }
        if subtotal != self.units(self.order.amount_subtotal)?
            || tax != self.units(self.order.amount_tax)?
            || subtotal.checked_add(tax) != Some(total)
            || stock.keys().ne(costs.keys())
        {
            return Err("POS receipt totals or delivered products do not match".into());
        }
        if stock.is_empty() {
            return Ok(());
        }

        let location = self
            .ctx
            .db
            .stock_location()
            .id()
            .find(&cfg.stock_location_id)
            .filter(|l| {
                l.organization_id == cfg.organization_id
                    && l.active
                    && l.company_id.is_none_or(|id| id == cfg.company_id)
                    && l.usage == "internal"
            })
            .ok_or("POS stock location is unavailable to this company")?;
        for (product, expense) in stock {
            let cost = self.units(costs[&product])?;
            if cost < 0 {
                return Err("Invalid POS stock value".into());
            }
            let signed = total.signum() * cost;
            self.add(Source::Cost(product), expense, signed, Some(product), None)?;
            self.add(
                Source::Inventory(product),
                location.valuation_out_account_id,
                -signed,
                Some(product),
                None,
            )?;
        }
        Ok(())
    }
}

pub(crate) fn posted_header(
    ctx: &ReducerContext,
    order: &PosOrder,
    move_id: u64,
) -> Result<AccountMove, String> {
    ctx.db
        .account_move()
        .id()
        .find(&move_id)
        .filter(|m| {
            m.organization_id == order.organization_id
                && m.company_id == order.company_id
                && m.journal_id == order.sale_journal
                && m.date == order.date_order
                && m.state == AccountMoveState::Posted
                && m.move_type == MoveType::Entry
                && m.ref_ == Some(format!("POS/{}", order.id))
                && m.currency_id == m.company_currency_id
        })
        .ok_or("POS receipt has no matching posted journal entry".into())
}

fn posted_entry(
    ctx: &ReducerContext,
    order: &PosOrder,
    move_id: u64,
) -> Result<(AccountMove, Vec<AccountMoveLine>), String> {
    let entry = posted_header(ctx, order, move_id)?;
    let mut lines: Vec<_> = ctx
        .db
        .account_move_line()
        .move_line_by_move()
        .filter(&move_id)
        .collect();
    lines.sort_by_key(|line| line.id);
    if lines.is_empty()
        || lines.iter().any(|line| {
            line.organization_id != entry.organization_id
                || line.company_id != entry.company_id
                || line.journal_id != entry.journal_id
                || line.currency_id != entry.currency_id
                || line.parent_state != AccountMoveState::Posted
        })
    {
        return Err("Missing or inconsistent POS journal lines".into());
    }
    Ok((entry, lines))
}

fn source_accounts(
    ctx: &ReducerContext,
    config: &PosConfig,
    original: &PosOrder,
) -> Result<BTreeMap<Source, AccountMoveLine>, String> {
    if original.organization_id != config.organization_id
        || original.company_id != config.company_id
        || original.sale_journal != config.journal_id
        || original.config_id != config.id
        || original.amount_total <= 0.0
        || original.to_invoice
    {
        return Err("POS return requires an original paid sale from this register".into());
    }
    let (entry, lines) = posted_entry(
        ctx,
        original,
        original
            .account_move
            .ok_or("Original POS sale has no posting")?,
    )?;
    if entry.currency_id != config.currency_id {
        return Err("POS return must use the original company currency".into());
    }
    let mut accounts = BTreeMap::new();
    for line in lines {
        let source = serde_json::from_str(
            line.metadata
                .as_deref()
                .ok_or("Missing original POS posting source")?,
        )
        .map_err(|_| "Invalid original POS posting source")?;
        if accounts.insert(source, line).is_some() {
            return Err("Duplicate source in the original POS posting".into());
        }
    }
    Ok(accounts)
}

pub(super) fn posting_key(order_id: u64) -> String {
    format!("pos-entry:{order_id}")
}

fn create_entry(
    ctx: &ReducerContext,
    order: &PosOrder,
    original: Option<&PosOrder>,
) -> Result<u64, String> {
    let key = posting_key(order.id);
    let params = CreateAccountMoveParams {
        idempotency_key: key.clone(),
        company_id: Some(order.company_id),
        journal_id: order.sale_journal,
        move_type: MoveType::Entry,
        date: order.date_order,
        name: String::new(),
        ref_: Some(format!("POS/{}", order.id)),
        auto_post: false,
        to_check: false,
        is_storno: false,
        partner_id: order.partner_id,
        partner_bank_id: None,
        fiscal_position_id: None,
        invoice_date: None,
        invoice_date_due: None,
        invoice_payment_term_id: None,
        payment_reference: None,
        invoice_origin: None,
        invoice_partner_display_name: None,
        invoice_cash_rounding_id: None,
        partner_shipping_id: None,
        sale_order_id: None,
        invoice_incoterm_id: None,
        incoterm_location: None,
        campaign_id: None,
        source_id: None,
        medium_id: None,
        secure_sequence_number: None,
        metadata: Some(
            json!({
                "pos_order_id": order.id.to_string(),
                "reverses_pos_order_id": original.map(|o| o.id.to_string()),
                "reverses_pos_move_id": original.and_then(|o| o.account_move).map(|id| id.to_string()),
            })
            .to_string(),
        ),
    };
    let fingerprint = format!("{params:?}");
    let receipt = || {
        replayed_result(
            ctx,
            order.organization_id,
            order.company_id,
            "create_account_move",
            &key,
            &fingerprint,
        )
    };
    // Whole-checkout retries are handled by the checkout owner. An existing
    // entry here must never accept another set of lines.
    if receipt()?.is_some() {
        return Err("POS receipt already has a journal entry".into());
    }
    create_account_move(ctx, order.organization_id, params)?;
    receipt()?.ok_or_else(|| "Missing accounting receipt for POS entry".into())
}

pub(crate) fn post_paid_order(
    ctx: &ReducerContext,
    config: &PosConfig,
    order: &PosOrder,
    original: Option<&PosOrder>,
    cost_by_product: &BTreeMap<u64, f64>,
) -> Result<u64, String> {
    let org = config.organization_id;
    if !config.is_active
        || !config.module_account
        || config.module_invoice
        || config.invoice_journal_id.is_some()
        || order.to_invoice
        || order.is_partially_paid
        || order.state != PosOrderState::Paid
        || order.account_move.is_some()
        || order.organization_id != org
        || order.company_id != config.company_id
        || order.config_id != config.id
        || order.sale_journal != config.journal_id
        || order.location_id != config.stock_location_id
    {
        return Err(
            "POS posting requires a fully paid, non-invoiced receipt on this register".into(),
        );
    }
    require_workflow_company_access(ctx, org, order.company_id, ctx.sender())?;
    let owner = ctx
        .db
        .company()
        .id()
        .find(&order.company_id)
        .filter(|company| company.organization_id == org && company.deleted_at.is_none())
        .ok_or("POS company is unavailable")?;
    let currency = require_active_currency_id(ctx, config.currency_id, "POS")?;
    let journal =
        require_active_journal(ctx, org, order.company_id, config.journal_id, "POS sales")?;
    if currency.organization_id != org
        || owner.currency_id != currency.id
        || journal.currency_id.is_some_and(|id| id != currency.id)
        || !matches!(journal.type_, JournalType::Sale | JournalType::PointOfSale)
    {
        return Err("POS requires a sales or POS journal in the company currency".into());
    }
    if let Some(partner) = order.partner_id {
        require_contact_in_scope(ctx, org, order.company_id, partner, "POS customer")?;
    }
    ensure_accounting_period_open_for_date(ctx, order.company_id, order.date_order)?;
    let mut posting = Posting {
        ctx,
        config,
        order,
        original,
        decimals: currency.decimal_places,
        prior: original
            .map(|sale| source_accounts(ctx, config, sale))
            .transpose()?
            .unwrap_or_default(),
        legs: Vec::new(),
    };
    let total = posting.units(order.amount_total)?;
    if total == 0 || (total < 0) != original.is_some() {
        return Err("POS posting requires a signed sale or a linked refund".into());
    }
    posting.tenders(total)?;
    posting.products(cost_by_product, total)?;
    amounts::check_balance(posting.legs.iter().map(|line| line.units))?;

    let move_id = create_entry(ctx, order, original)?;
    for (index, leg) in posting.legs.into_iter().enumerate() {
        let amount = amounts::amount(leg.units, posting.decimals)?;
        let mut line = journal_line_params(
            leg.account_id,
            leg.source.label().into(),
            amount.max(0.0),
            (-amount).max(0.0),
            u32::try_from(index + 1).map_err(|_| "Too many POS journal lines")?,
        );
        line.product_id = leg.product_id;
        line.partner_id = order.partner_id;
        if let Some((id, group)) = leg.tax {
            line.tax_line_id = Some(id);
            line.tax_group_id = Some(group);
        }
        line.metadata =
            Some(serde_json::to_string(&leg.source).map_err(|_| "Invalid POS posting source")?);
        add_account_move_line(ctx, org, move_id, line)?;
    }
    post_account_move(ctx, org, move_id)?;
    posted_entry(ctx, order, move_id)?;
    Ok(move_id)
}

/// Snapshot the final posted state into the same durable outcome as the POS
/// receipt. Empty for registers that do not post to the ledger.
pub(crate) fn posting_changes(
    ctx: &ReducerContext,
    order: &PosOrder,
) -> Result<Vec<RowChange>, String> {
    let Some(move_id) = order.account_move else {
        return Ok(Vec::new());
    };
    let (entry, lines) = posted_entry(ctx, order, move_id)?;
    let mut changes = vec![RowChange::upsert_stdb_row(
        "account_move",
        json!({"id":entry.id}),
        &entry,
    )?];
    for line in lines {
        changes.push(RowChange::upsert_stdb_row(
            "account_move_line",
            json!({"id":line.id}),
            &line,
        )?);
    }
    let sequence = ctx
        .db
        .document_sequence()
        .document_sequence_by_organization_and_type()
        .filter((&order.organization_id, &"JRNL".to_string()))
        .next()
        .ok_or("Missing document sequence for POS posting")?;
    changes.push(RowChange::upsert_stdb_row(
        "document_sequence",
        json!({"sequence_key":sequence.sequence_key}),
        &sequence,
    )?);
    let key = posting_key(order.id);
    let id = receipt_id(
        order.organization_id,
        order.company_id,
        "create_account_move",
        &key,
    );
    let receipt = ctx
        .db
        .accounting_operation_receipt()
        .id()
        .find(&id)
        .filter(|receipt| {
            receipt.organization_id == order.organization_id
                && receipt.company_id == order.company_id
                && receipt.action_kind == "create_account_move"
                && receipt.idempotency_key == key
                && receipt.result_table == "account_move"
                && receipt.result_id == move_id
        })
        .ok_or("Missing durable POS journal receipt")?;
    changes.push(RowChange::upsert_stdb_row(
        "accounting_operation_receipt",
        json!({"id":receipt.id}),
        &receipt,
    )?);
    Ok(changes)
}
