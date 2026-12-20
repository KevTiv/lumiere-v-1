use crate::accounting::chart_of_accounts::{account_account, AccountAccount};
use crate::accounting::relations::require_active_tax_ids;
use crate::accounting::tax_management::{account_tax, AccountTax};
use crate::core::organization::require_company_in_organization;
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{begin_import_job, finish_import_job, record_import_error};
use crate::helpers::check_permission;
use crate::types::{AccountTypeInternal, TaxAmountType, TaxTypeUse};
use spacetimedb::{ReducerContext, Table};

use super::helpers::{
    account_classification, id_list, integer_or_zero, normalized_opening_balance, number_or_zero,
    optional_id, relation_result, required_id, validate_account_group, validate_currency,
    validate_tax_group,
};

// ── AccountAccount ────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_account_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_account", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(
        ctx,
        organization_id,
        "account_account",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let code = col(&headers, row, "code").to_string();
        let name = col(&headers, row, "name").to_string();

        if code.is_empty() || name.is_empty() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("code"),
                Some(&code),
                "code and name are required",
            );
            errors += 1;
            continue;
        }

        let user_type_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_id(&headers, row, "user_type_id")
        );
        let (internal_type, internal_group) = row_value!(
            ctx,
            job,
            row_num,
            errors,
            account_classification(
                ctx,
                organization_id,
                company_id,
                user_type_id,
                col(&headers, row, "user_type_id"),
            )
        );
        let currency_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "currency_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "currency_id",
                col(&headers, row, "currency_id"),
                validate_currency(ctx, organization_id, currency_id),
            )
        );
        let group_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "group_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "group_id",
                col(&headers, row, "group_id"),
                validate_account_group(ctx, organization_id, company_id, group_id),
            )
        );
        let tax_ids = row_value!(ctx, job, row_num, errors, id_list(&headers, row, "tax_ids"));
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "tax_ids",
                col(&headers, row, "tax_ids"),
                require_active_tax_ids(ctx, organization_id, company_id, &tax_ids),
            )
        );
        let opening_debit = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "opening_debit")
        );
        let opening_credit = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "opening_credit")
        );
        let opening_balance = row_value!(
            ctx,
            job,
            row_num,
            errors,
            normalized_opening_balance(
                opening_debit,
                opening_credit,
                col(&headers, row, "opening_debit"),
                col(&headers, row, "opening_credit"),
                col(&headers, row, "opening_balance"),
            )
        );

        ctx.db.account_account().insert(AccountAccount {
            id: 0,
            organization_id,
            code,
            name,
            deprecated: false,
            used: false,
            user_type_id,
            company_id,
            currency_id,
            internal_type: Some(internal_type.clone()),
            internal_group: Some(internal_group),
            is_off_balance: parse_bool(col(&headers, row, "is_off_balance")),
            last_time_entries_checked: None,
            group_id,
            root_id: None,
            allowed_journal_ids: vec![],
            non_trade: false,
            is_bank_account: parse_bool(col(&headers, row, "is_bank_account"))
                || internal_type == AccountTypeInternal::Liquidity,
            reconcile: parse_bool(col(&headers, row, "reconcile")),
            tax_ids,
            note: opt_str(col(&headers, row, "note")),
            opening_debit,
            opening_credit,
            opening_balance,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import account_account: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}

// ── AccountTax ────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_tax_rate_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_tax", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let job = begin_import_job(ctx, organization_id, "account_tax", None, rows.len() as u32);
    let mut imported = 0u32;
    let mut errors = 0u32;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let name = col(&headers, row, "name").to_string();

        if name.is_empty() {
            record_import_error(ctx, job.id, row_num, Some("name"), None, "name is required");
            errors += 1;
            continue;
        }

        let type_tax_use = match col(&headers, row, "type_tax_use") {
            "purchase" => TaxTypeUse::Purchase,
            "withholding" | "wht" => TaxTypeUse::Withholding,
            "none" => TaxTypeUse::None,
            _ => TaxTypeUse::Sale,
        };

        let amount_type = match col(&headers, row, "amount_type") {
            "fixed" => TaxAmountType::Fixed,
            "division" => TaxAmountType::Division,
            "code" => TaxAmountType::PythonCode,
            _ => TaxAmountType::Percent,
        };
        let amount = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "amount")
        );
        let sequence = row_value!(
            ctx,
            job,
            row_num,
            errors,
            integer_or_zero(&headers, row, "sequence")
        );
        let tax_group_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "tax_group_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "tax_group_id",
                col(&headers, row, "tax_group_id"),
                validate_tax_group(ctx, organization_id, company_id, tax_group_id),
            )
        );
        let country_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "country_id")
        );

        ctx.db.account_tax().insert(AccountTax {
            id: 0,
            organization_id,
            name,
            description: opt_str(col(&headers, row, "description")),
            type_tax_use,
            amount_type,
            amount,
            active: true,
            price_include: parse_bool(col(&headers, row, "price_include")),
            include_base_amount: parse_bool(col(&headers, row, "include_base_amount")),
            is_base_affected: true,
            sequence,
            company_id,
            tax_group_id,
            country_id,
            country_code: opt_str(col(&headers, row, "country_code")),
            tags: vec![],
            has_negative_factor: false,
            invoice_repartition_line_ids: vec![],
            refund_repartition_line_ids: vec![],
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: opt_str(col(&headers, row, "metadata")),
        });
        imported += 1;
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import account_tax: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
