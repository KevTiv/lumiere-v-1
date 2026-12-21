//! Helper structs and functions supporting `create_manual_invoice`.

use spacetimedb::ReducerContext;

use crate::accounting::chart_of_accounts::{account_account_type, AccountAccount};
use crate::types::MoveType;

use super::params::ManualInvoiceLineParams;
use super::tables::{account_move_line, AccountMoveLine};

#[derive(Clone)]
pub(super) struct CalculatedManualInvoiceLine {
    pub(super) params: ManualInvoiceLineParams,
    pub(super) untaxed: f64,
    pub(super) total: f64,
}

#[derive(Clone)]
pub(super) struct CalculatedManualTaxLine {
    pub(super) tax_id: u64,
    pub(super) tax_group_id: u64,
    pub(super) account_id: u64,
    pub(super) amount: f64,
    pub(super) base_amount: f64,
}

pub(super) fn capture_invoice_metadata_for_move(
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

pub(super) fn manual_invoice_metadata(metadata: Option<&str>, request_id: &str) -> String {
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

pub(super) fn round_manual_invoice_amount(
    amount: f64,
    rounding_factor: f64,
    decimal_places: u8,
) -> f64 {
    if rounding_factor.is_finite() && rounding_factor > 0.0 {
        return (amount / rounding_factor).round() * rounding_factor;
    }
    let scale = 10_f64.powi(i32::from(decimal_places.min(9)));
    (amount * scale).round() / scale
}

pub(super) fn update_manual_line_amounts(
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

pub(super) fn account_matches_manual_invoice_line_type(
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
