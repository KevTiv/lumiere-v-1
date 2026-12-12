//! Exact arithmetic for the register. A cash tender records what the cashier
//! received. Change is stored on the order once, never as another tender.
use std::collections::BTreeSet;

use crate::accounting::money::{pilot_money_minor_units, validate_pilot_money_amount};

pub(super) struct RegisterMoney(pub u8);

impl RegisterMoney {
    pub fn units(&self, amount: f64) -> Result<i64, String> {
        pilot_money_minor_units(amount, self.0)
    }

    pub fn amount(&self, units: i64) -> Result<f64, String> {
        let amount = units as f64 / 10_f64.powi(i32::from(self.0));
        if self.units(amount)? != units {
            return Err("POS amount cannot be stored at currency precision".into());
        }
        Ok(amount)
    }

    pub fn count(&self, amount: f64) -> Result<i64, String> {
        let units = self.units(amount)?;
        if amount < 0.0 {
            return Err("Drawer count cannot be negative".into());
        }
        Ok(units)
    }

    pub fn line(
        &self,
        unit_price: f64,
        quantity: f64,
        discount: f64,
        tax: f64,
    ) -> Result<LineAmounts, String> {
        if unit_price < 0.0
            || !quantity.is_finite()
            || quantity <= 0.0
            || !(0.0..=100.0).contains(&discount)
        {
            return Err("Invalid POS line price, quantity or discount".into());
        }
        let base = unit_price * quantity;
        validate_pilot_money_amount("POS line", base)?;
        let net = base - base * (discount / 100.0);
        // Tax-inclusive prices may have fractional minor units after removing
        // tax. The gross line must still be exact. Assign its residual to tax.
        let gross = self.units(net + tax)?;
        let scale = 10_f64.powi(i32::from(self.0));
        let subtotal = (net * scale).round() as i64;
        if gross < subtotal || tax * scale < -0.000001 {
            return Err("POS sale tax cannot be negative".into());
        }
        Ok(LineAmounts {
            subtotal,
            tax: gross - subtotal,
            discount: (base * scale).round() as i64 - subtotal,
        })
    }
}

#[derive(Default, Debug, PartialEq)]
pub(super) struct LineAmounts {
    pub subtotal: i64,
    pub tax: i64,
    pub discount: i64,
}

impl LineAmounts {
    pub fn add(&mut self, line: &Self) -> Result<(), String> {
        self.subtotal = self
            .subtotal
            .checked_add(line.subtotal)
            .ok_or("POS subtotal overflow")?;
        self.tax = self.tax.checked_add(line.tax).ok_or("POS tax overflow")?;
        self.discount = self
            .discount
            .checked_add(line.discount)
            .ok_or("POS discount overflow")?;
        Ok(())
    }

    pub fn total(&self) -> Result<i64, String> {
        self.subtotal
            .checked_add(self.tax)
            .ok_or_else(|| "POS total overflow".into())
    }
}

#[derive(Default)]
pub(super) struct Tenders {
    paid: i64,
    cash: i64,
}

#[derive(Debug, PartialEq)]
pub(super) struct Settlement {
    pub paid: i64,
    pub change: i64,
    pub drawer: i64,
}

impl Tenders {
    pub fn add(&mut self, amount: i64, cash: bool) -> Result<(), String> {
        if amount <= 0 {
            return Err("Each POS tender must be positive".into());
        }
        self.paid = self.paid.checked_add(amount).ok_or("POS tender overflow")?;
        if cash {
            self.cash += amount;
        }
        Ok(())
    }

    pub fn settle(&self, due: i64) -> Result<Settlement, String> {
        if due <= 0 || self.paid < due {
            return Err("A POS sale must have a positive total and be fully paid".into());
        }
        let change = self.paid - due;
        if change > self.cash {
            return Err("Non-cash tenders cannot exceed the sale total".into());
        }
        Ok(Settlement {
            paid: self.paid,
            change,
            drawer: self.cash - change,
        })
    }
}

/// A manual checkout uses one stable UUID and an ordinal per tender. Existing
/// callers may instead submit external references, scoped by payment method,
/// or omit references entirely. Never silently downgrade a malformed key.
pub(super) fn checkout_keys<'a>(
    payments: impl IntoIterator<Item = (u64, Option<&'a str>)>,
) -> Result<Vec<String>, String> {
    let mut keys = BTreeSet::new();
    let mut manual_methods = BTreeSet::new();
    for (index, (method_id, reference)) in payments.into_iter().enumerate() {
        if reference == Some("") {
            return Err("POS payment reference cannot be empty".into());
        }
        let reference = reference.unwrap_or_default();
        if let Some(manual_key) = reference.strip_prefix("pos:") {
            // Only updated clients can explicitly request native stock and ledger posting.
            let (token, ordinal) = manual_key
                .rsplit_once(':')
                .ok_or("Invalid POS checkout key")?;
            let uuid = token.strip_prefix("post:").unwrap_or(token);
            if uuid.len() != 36
                || !uuid.bytes().enumerate().all(|(i, b)| match i {
                    8 | 13 | 18 | 23 => b == b'-',
                    _ => b.is_ascii_hexdigit() && !b.is_ascii_uppercase(),
                })
                || ordinal != index.to_string()
            {
                return Err("Invalid POS checkout key or tender index".into());
            }
            let key = format!("pos:{token}");
            if !manual_methods.insert(method_id) {
                return Err("Use each payment method only once per POS checkout".into());
            }
            if index == 0 {
                keys.insert(key);
            } else if !keys.contains(&key) {
                return Err("POS tenders must use the same checkout key".into());
            }
        } else if !manual_methods.is_empty() {
            return Err("Missing POS checkout key on a tender".into());
        } else if !reference.is_empty() {
            let key = format!("{method_id}:{reference}");
            if reference.trim() != reference || key.len() > 256 {
                return Err("Invalid POS payment reference".into());
            }
            if !keys.insert(key) {
                return Err("Duplicate POS payment reference".into());
            }
        }
    }
    Ok(keys.into_iter().collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mixed_sale_returns_only_cash_change() {
        let mut tenders = Tenders::default();
        tenders.add(14_000, true).unwrap();
        tenders.add(18_000, false).unwrap();
        assert_eq!(
            tenders.settle(30_000).unwrap(),
            Settlement {
                paid: 32_000,
                change: 2_000,
                drawer: 12_000,
            }
        );
        let mut wallet = Tenders::default();
        wallet.add(30_000, false).unwrap();
        assert_eq!(wallet.settle(30_000).unwrap().drawer, 0);
    }

    #[test]
    fn sums_lines_and_bounds_the_persisted_drawer() {
        let rwf = RegisterMoney(0);
        let mut totals = LineAmounts::default();
        for price in [12_000.0, 18_000.0] {
            totals
                .add(&rwf.line(price, 1.0, 0.0, 0.0).unwrap())
                .unwrap();
        }
        assert_eq!(rwf.amount(totals.total().unwrap()), Ok(30_000.0));
        assert!(rwf.amount(1_000_000_001).is_err());
        assert!(RegisterMoney(7).amount(10).is_err());
    }

    #[test]
    fn rejects_underpayment_and_non_cash_overpayment() {
        let mut tenders = Tenders::default();
        assert!(tenders.settle(1).is_err());
        assert!(tenders.add(0, true).is_err());
        assert!(tenders.add(-1, false).is_err());
        tenders.add(8, false).unwrap();
        tenders.add(1, true).unwrap();
        assert!(tenders.settle(10).is_err());
        assert!(tenders.settle(7).is_err());
        assert!(tenders.settle(0).is_err());
    }

    #[test]
    fn fractional_unit_prices_reconcile_with_exact_gross() {
        let usd = RegisterMoney(2);
        let price = 3.19 / 1.18;
        let line = usd.line(price, 2.0, 0.0, 6.38 - price * 2.0).unwrap();
        assert_eq!(
            line,
            LineAmounts {
                subtotal: 541,
                tax: 97,
                discount: 0
            }
        );
        assert_eq!(usd.line(2.0, 1.0, 25.0, 0.25).unwrap().total(), Ok(175));
        assert_eq!(usd.units(0.1 + 0.2), Ok(30));
        assert!(usd.line(1.0, 0.0, 0.0, 0.0).is_err());
        assert!(usd.line(1.0, 1.0, 101.0, 0.0).is_err());
        assert!(usd.line(1.0, 1.0, 0.0, -0.01).is_err());
        assert!(usd.line(1.0, 1.0, 0.0, 0.001).is_err());
        for value in [f64::INFINITY, f64::NAN, -5.0, 1.5] {
            assert!(RegisterMoney(0).count(value).is_err());
        }
    }

    #[test]
    fn all_manual_tenders_share_one_stable_order_reference() {
        let first = Some("pos:744fff44-1ba1-4412-b1e5-f7a6cff7654b:0");
        let second = Some("pos:744fff44-1ba1-4412-b1e5-f7a6cff7654b:1");
        let posting = Some("pos:post:744fff44-1ba1-4412-b1e5-f7a6cff7654b:0");
        assert_eq!(
            checkout_keys([(1, posting)]).unwrap(),
            ["pos:post:744fff44-1ba1-4412-b1e5-f7a6cff7654b"]
        );
        assert!(checkout_keys([(1, posting), (2, second)]).is_err());
        assert_eq!(
            checkout_keys([(1, first), (2, second)]).unwrap(),
            ["pos:744fff44-1ba1-4412-b1e5-f7a6cff7654b"]
        );
        for other in [
            first,
            None,
            Some("pos:broken:1"),
            Some("pos:744fff44-1ba1-4412-b1e5-f7a6cff7654c:1"),
        ] {
            assert!(checkout_keys([(1, first), (2, other)]).is_err());
        }
        assert!(checkout_keys([(1, first), (1, second)]).is_err());
        assert!(checkout_keys([(1, None), (2, second)]).is_err());
        assert_eq!(
            checkout_keys([(1, None), (2, Some("receipt42"))]).unwrap(),
            ["2:receipt42"]
        );
        assert!(checkout_keys([(1, Some("ref")), (1, Some("ref"))]).is_err());
        assert!(checkout_keys([(1, None)]).unwrap().is_empty());
    }
}
