use crate::accounting::analytic_accounting::account_analytic_account;
use crate::accounting::chart_of_accounts::{account_account_type, account_group};
use crate::accounting::payment_terms::account_payment_term;
use crate::accounting::tax_management::account_tax_group;
use crate::core::organization::company;
use crate::core::reference::require_active_currency_for_organization;
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::record_import_error;
use crate::inventory::product::product;
use crate::manufacturing::relations::{require_uom_compatible, require_uom_in_org};
use crate::projects::projects::project_project;
use crate::types::{AccountInternalGroup, AccountTypeInternal, MoveType};
use spacetimedb::{ReducerContext, Table};

#[derive(Debug)]
pub(super) struct ImportFieldError {
    pub(super) field: &'static str,
    pub(super) raw_value: String,
    pub(super) message: String,
}

impl ImportFieldError {
    pub(super) fn new(field: &'static str, raw_value: &str, message: impl Into<String>) -> Self {
        Self {
            field,
            raw_value: raw_value.to_string(),
            message: message.into(),
        }
    }
}

pub(super) fn required_id(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<u64, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_id(raw)
        .map_err(|message| ImportFieldError::new(field, raw, message))?
        .ok_or_else(|| ImportFieldError::new(field, raw, format!("{field} is required")))
}

pub(super) fn optional_id(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<Option<u64>, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_id(raw).map_err(|message| ImportFieldError::new(field, raw, message))
}

pub(super) fn id_list(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<Vec<u64>, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_ids(raw).map_err(|message| ImportFieldError::new(field, raw, message))
}

pub(super) fn number_or_zero(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<f64, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_number(raw)
        .map_err(|message| ImportFieldError::new(field, raw, message))
        .map(|value| value.unwrap_or(0.0))
}

pub(super) fn optional_number(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<Option<f64>, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_number(raw).map_err(|message| ImportFieldError::new(field, raw, message))
}

pub(super) fn normalized_opening_balance(
    debit: f64,
    credit: f64,
    raw_debit: &str,
    raw_credit: &str,
    raw_balance: &str,
) -> Result<f64, ImportFieldError> {
    let imported_balance = parse_import_number(raw_balance)
        .map_err(|message| ImportFieldError::new("opening_balance", raw_balance, message))?;
    if raw_debit.trim().is_empty() && raw_credit.trim().is_empty() {
        return Ok(imported_balance.unwrap_or(0.0));
    }

    if debit < 0.0 {
        return Err(ImportFieldError::new(
            "opening_debit",
            &debit.to_string(),
            "opening_debit cannot be negative",
        ));
    }
    if credit < 0.0 {
        return Err(ImportFieldError::new(
            "opening_credit",
            &credit.to_string(),
            "opening_credit cannot be negative",
        ));
    }
    if debit > 0.0 && credit > 0.0 {
        return Err(ImportFieldError::new(
            "opening_credit",
            &credit.to_string(),
            "an account opening balance cannot have both debit and credit amounts",
        ));
    }

    let derived = debit - credit;
    let Some(imported) = imported_balance else {
        return Ok(derived);
    };
    if (imported - derived).abs() > 0.000_001 {
        return Err(ImportFieldError::new(
            "opening_balance",
            raw_balance,
            format!("opening_balance must equal opening_debit - opening_credit ({derived})"),
        ));
    }
    Ok(derived)
}

pub(super) fn imported_move_type(raw: &str) -> Result<MoveType, ImportFieldError> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "entry" => Ok(MoveType::Entry),
        "out_invoice" => Ok(MoveType::OutInvoice),
        "out_refund" => Ok(MoveType::OutRefund),
        "in_invoice" => Ok(MoveType::InInvoice),
        "in_refund" => Ok(MoveType::InRefund),
        "out_receipt" => Ok(MoveType::OutInvoice),
        "in_receipt" => Ok(MoveType::InInvoice),
        _ => Err(ImportFieldError::new(
            "move_type",
            raw,
            "unsupported move_type; expected entry, out_invoice, out_refund, in_invoice, in_refund, out_receipt, or in_receipt",
        )),
    }
}

pub(super) fn validate_imported_debit_credit(
    debit: f64,
    credit: f64,
) -> Result<(), ImportFieldError> {
    if debit < 0.0 {
        return Err(ImportFieldError::new(
            "debit",
            &debit.to_string(),
            "debit cannot be negative",
        ));
    }
    if credit < 0.0 {
        return Err(ImportFieldError::new(
            "credit",
            &credit.to_string(),
            "credit cannot be negative",
        ));
    }
    if debit > 0.0 && credit > 0.0 {
        return Err(ImportFieldError::new(
            "credit",
            &credit.to_string(),
            "a journal line cannot have both debit and credit amounts",
        ));
    }
    if debit == 0.0 && credit == 0.0 {
        return Err(ImportFieldError::new(
            "debit",
            "0",
            "a journal line requires a debit or credit amount",
        ));
    }
    Ok(())
}

pub(super) fn integer_or_zero(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<u32, ImportFieldError> {
    let raw = col(headers, row, field);
    if raw.is_empty() {
        return Ok(0);
    }
    raw.parse::<u32>()
        .map_err(|_| ImportFieldError::new(field, raw, "must be a non-negative integer"))
}

pub(super) fn required_date(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<spacetimedb::Timestamp, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_timestamp(raw)
        .map_err(|message| ImportFieldError::new(field, raw, message))?
        .ok_or_else(|| ImportFieldError::new(field, raw, format!("{field} is required")))
}

pub(super) fn optional_date(
    headers: &[String],
    row: &[String],
    field: &'static str,
) -> Result<Option<spacetimedb::Timestamp>, ImportFieldError> {
    let raw = col(headers, row, field);
    parse_import_timestamp(raw).map_err(|message| ImportFieldError::new(field, raw, message))
}

pub(super) fn relation_result(
    field: &'static str,
    raw_value: &str,
    result: Result<(), String>,
) -> Result<(), ImportFieldError> {
    result.map_err(|message| ImportFieldError::new(field, raw_value, message))
}

pub(super) fn validate_currency(
    ctx: &ReducerContext,
    organization_id: u64,
    currency_id: Option<u64>,
) -> Result<(), String> {
    let Some(currency_id) = currency_id else {
        return Ok(());
    };
    require_active_currency_for_organization(ctx, organization_id, currency_id).map(|_| ())
}

pub(super) fn internal_type_from_account_type(
    type_name: &str,
    internal_group: &AccountInternalGroup,
) -> AccountTypeInternal {
    match type_name.trim().to_ascii_lowercase().as_str() {
        "receivable" => AccountTypeInternal::Receivable,
        "payable" => AccountTypeInternal::Payable,
        "liquidity" => AccountTypeInternal::Liquidity,
        "asset" => AccountTypeInternal::Asset,
        "liability" => AccountTypeInternal::Liability,
        "equity" => AccountTypeInternal::Equity,
        "income" => AccountTypeInternal::Income,
        "expense" => AccountTypeInternal::Expense,
        _ => match internal_group {
            AccountInternalGroup::Asset => AccountTypeInternal::Asset,
            AccountInternalGroup::Liability => AccountTypeInternal::Liability,
            AccountInternalGroup::Equity => AccountTypeInternal::Equity,
            AccountInternalGroup::Income => AccountTypeInternal::Income,
            AccountInternalGroup::Expense => AccountTypeInternal::Expense,
            AccountInternalGroup::Other => AccountTypeInternal::Other,
        },
    }
}

pub(super) fn account_classification(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    account_type_id: u64,
    raw_value: &str,
) -> Result<(AccountTypeInternal, AccountInternalGroup), ImportFieldError> {
    let account_type = ctx
        .db
        .account_account_type()
        .id()
        .find(&account_type_id)
        .ok_or_else(|| {
            ImportFieldError::new("user_type_id", raw_value, "Account type not found")
        })?;
    if account_type.organization_id != organization_id
        || account_type.company_id.is_some_and(|id| id != company_id)
    {
        return Err(ImportFieldError::new(
            "user_type_id",
            raw_value,
            "Account type does not belong to this organization and company",
        ));
    }
    if account_type.is_deprecated {
        return Err(ImportFieldError::new(
            "user_type_id",
            raw_value,
            "Account type is deprecated",
        ));
    }

    let internal_type =
        internal_type_from_account_type(&account_type.type_, &account_type.internal_group);
    Ok((internal_type, account_type.internal_group))
}

pub(super) fn validate_account_group(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    group_id: Option<u64>,
) -> Result<(), String> {
    let Some(group_id) = group_id else {
        return Ok(());
    };
    let group = ctx
        .db
        .account_group()
        .id()
        .find(&group_id)
        .ok_or_else(|| "Account group not found".to_string())?;
    if group.organization_id != organization_id || group.company_id != company_id {
        return Err("Account group does not belong to this organization and company".to_string());
    }
    Ok(())
}

pub(super) fn validate_payment_term(
    ctx: &ReducerContext,
    organization_id: u64,
    payment_term_id: Option<u64>,
) -> Result<(), String> {
    let Some(payment_term_id) = payment_term_id else {
        return Ok(());
    };
    let payment_term = ctx
        .db
        .account_payment_term()
        .id()
        .find(&payment_term_id)
        .ok_or_else(|| "Payment term not found".to_string())?;
    if payment_term.organization_id != organization_id {
        return Err("Payment term does not belong to this organization".to_string());
    }
    if !payment_term.is_active {
        return Err("Payment term is inactive".to_string());
    }
    Ok(())
}

pub(super) fn validate_tax_group(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    tax_group_id: Option<u64>,
) -> Result<(), String> {
    let Some(tax_group_id) = tax_group_id else {
        return Ok(());
    };
    let group = ctx
        .db
        .account_tax_group()
        .id()
        .find(&tax_group_id)
        .ok_or_else(|| "Tax group not found".to_string())?;
    if group.organization_id != organization_id || group.company_id != company_id {
        return Err("Tax group does not belong to this organization and company".to_string());
    }
    Ok(())
}

pub(super) fn validate_project(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    project_id: Option<u64>,
) -> Result<(), String> {
    let Some(project_id) = project_id else {
        return Ok(());
    };
    let project = ctx
        .db
        .project_project()
        .id()
        .find(&project_id)
        .ok_or_else(|| "Project not found".to_string())?;
    if project.organization_id != organization_id || project.company_id != company_id {
        return Err("Project does not belong to this organization and company".to_string());
    }
    if !project.active {
        return Err("Project is inactive".to_string());
    }
    Ok(())
}

pub(super) fn validate_product_uom_compatibility(
    ctx: &ReducerContext,
    organization_id: u64,
    product_id: Option<u64>,
    product_uom_id: Option<u64>,
) -> Result<(), String> {
    if let (Some(product_id), Some(product_uom_id)) = (product_id, product_uom_id) {
        let product = ctx
            .db
            .product()
            .id()
            .find(&product_id)
            .ok_or_else(|| format!("product {product_id} not found"))?;
        let product_uom = require_uom_in_org(ctx, organization_id, product.uom_id, "product")?;
        let selected_uom = require_uom_in_org(ctx, organization_id, product_uom_id, "import")?;
        require_uom_compatible(&product_uom, &selected_uom, "import")?;
    }
    Ok(())
}

pub(super) fn validate_analytic_parent(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    parent_id: Option<u64>,
) -> Result<(), String> {
    let Some(parent_id) = parent_id else {
        return Ok(());
    };
    let parent = ctx
        .db
        .account_analytic_account()
        .id()
        .find(&parent_id)
        .ok_or_else(|| "Parent analytic account not found".to_string())?;
    if parent.organization_id != organization_id || parent.company_id != company_id {
        return Err(
            "Parent analytic account does not belong to this organization and company".to_string(),
        );
    }
    if !parent.active {
        return Err("Parent analytic account is inactive".to_string());
    }
    Ok(())
}

pub(super) fn company_currency_id(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<u64, String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or_else(|| format!("company_id {company_id} was not found"))?;
    if company.organization_id != organization_id {
        return Err(format!(
            "company_id {company_id} is outside organization {organization_id}"
        ));
    }
    if company.currency_id == 0 {
        return Err(format!(
            "company_id {company_id} does not have a valid default currency"
        ));
    }
    require_active_currency_for_organization(ctx, organization_id, company.currency_id)?;
    Ok(company.currency_id)
}

pub(super) fn move_currency_ids(
    imported_currency_id: Option<u64>,
    company_currency_id: u64,
) -> (u64, u64) {
    (
        imported_currency_id.unwrap_or(company_currency_id),
        company_currency_id,
    )
}

pub(super) fn line_currency_ids(
    imported_currency_id: Option<u64>,
    parent_transaction_currency_id: u64,
    parent_company_currency_id: u64,
) -> (u64, u64) {
    (
        imported_currency_id.unwrap_or(parent_transaction_currency_id),
        parent_company_currency_id,
    )
}

macro_rules! row_value {
    ($ctx:expr, $job:expr, $row_num:expr, $errors:ident, $result:expr) => {
        match $result {
            Ok(value) => value,
            Err(error) => {
                record_import_error(
                    $ctx,
                    $job.id,
                    $row_num,
                    Some(error.field),
                    Some(&error.raw_value),
                    &error.message,
                );
                $errors += 1;
                continue;
            }
        }
    };
}
