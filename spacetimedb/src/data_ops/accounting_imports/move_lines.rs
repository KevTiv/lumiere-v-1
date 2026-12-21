use crate::accounting::journal_entries::{account_move, account_move_line, AccountMoveLine};
use crate::accounting::relations::{
    require_active_account, require_active_tax_ids, require_analytic_account,
    require_contact_in_scope,
};
use crate::core::organization::require_company_in_organization;
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{
    begin_import_job, finish_import_job, record_import_created_id, record_import_error,
    stamp_account_move_bundle_job,
};
use crate::helpers::check_permission;
use crate::inventory::stock::require_product_in_org;
use crate::manufacturing::relations::require_uom_in_org;
use crate::types::AccountMoveState;
use spacetimedb::{ReducerContext, Table};
use std::collections::BTreeSet;

use super::bundle::{
    account_move_bundle_fingerprint, account_move_bundle_marker_present, account_move_bundle_token,
    consume_account_move_bundle_marker, marker_owned_bundle_draft, marker_owned_empty_draft,
    move_totals_are_balanced, parse_account_move_bundle_marker, resulting_move_totals,
    rollback_parent_job_for_bundle, validate_historical_document_group, MoveLineImportPlan,
};
use super::helpers::{
    company_currency_id, id_list, integer_or_zero, line_currency_ids, number_or_zero, optional_id,
    optional_number, relation_result, required_date, required_id, validate_currency,
    validate_imported_debit_credit, validate_product_uom_compatibility, ImportFieldError,
};
use super::historical::{
    historical_document_marker, validate_historical_counterpart_line,
    validate_historical_line_scope,
};

// ── AccountMoveLine ───────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_account_move_line_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move_line", "create")?;
    require_company_in_organization(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let mut job = begin_import_job(
        ctx,
        organization_id,
        "account_move_line",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;
    let mut plan = MoveLineImportPlan::default();
    let mut bundle_parent_ids = BTreeSet::new();
    let mut non_bundle_parent_rows = Vec::new();
    let mut bundle_token: Option<String> = None;
    let mut bundle_request_seen = false;
    let mut error_row_numbers = BTreeSet::new();

    macro_rules! staged_row_value {
        ($row_num:expr, $move_id:expr, $result:expr) => {
            match $result {
                Ok(value) => value,
                Err(error) => {
                    record_import_error(
                        ctx,
                        job.id,
                        $row_num,
                        Some(error.field),
                        Some(&error.raw_value),
                        &error.message,
                    );
                    error_row_numbers.insert($row_num);
                    errors += 1;
                    plan.invalidate_move($move_id);
                    continue;
                }
            }
        };
    }

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let row_metadata = opt_str(col(&headers, row, "metadata"));
        let marker_present = account_move_bundle_marker_present(row_metadata.as_deref());
        let row_bundle_token = account_move_bundle_token(row_metadata.as_deref());
        if marker_present && row_bundle_token.is_none() {
            bundle_request_seen = true;
            let message = parse_account_move_bundle_marker(row_metadata.as_deref())
                .err()
                .unwrap_or_else(|| "account move bundle marker is invalid".to_string());
            record_import_error(ctx, job.id, row_num, Some("metadata"), None, &message);
            error_row_numbers.insert(row_num);
            errors += 1;
            continue;
        }
        if let Some(token) = &row_bundle_token {
            bundle_request_seen = true;
            if bundle_token
                .as_ref()
                .is_some_and(|expected| expected != token)
            {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("metadata"),
                    None,
                    "all rows in an account move bundle must carry the same request token",
                );
                error_row_numbers.insert(row_num);
                errors += 1;
                continue;
            }
            bundle_token.get_or_insert_with(|| token.clone());
        }
        let move_id = match required_id(&headers, row, "move_id") {
            Ok(move_id) => move_id,
            Err(error) => {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some(error.field),
                    Some(&error.raw_value),
                    &error.message,
                );
                error_row_numbers.insert(row_num);
                errors += 1;
                continue;
            }
        };
        if row_bundle_token.is_none() {
            non_bundle_parent_rows.push((row_num, move_id));
        }
        if row_bundle_token.is_some() {
            if let Some(parent_move) = ctx.db.account_move().id().find(&move_id) {
                let parent_token = account_move_bundle_token(parent_move.metadata.as_deref());
                let fingerprint = account_move_bundle_fingerprint(parent_move.metadata.as_deref());
                if parent_token == row_bundle_token
                    && fingerprint.as_deref().is_some_and(|fingerprint| {
                        marker_owned_bundle_draft(
                            ctx,
                            &parent_move,
                            organization_id,
                            company_id,
                            row_bundle_token.as_deref().unwrap_or_default(),
                            fingerprint,
                        )
                    })
                {
                    bundle_parent_ids.insert(move_id);
                } else {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("move_id"),
                        Some(&move_id.to_string()),
                        "move_id is not owned by this account move bundle request",
                    );
                    error_row_numbers.insert(row_num);
                    errors += 1;
                    plan.invalidate_move(move_id);
                    continue;
                }
            }
        }
        let account_id =
            staged_row_value!(row_num, move_id, required_id(&headers, row, "account_id"));
        let account =
            match require_active_account(ctx, organization_id, company_id, account_id, "import") {
                Ok(account) => account,
                Err(message) => {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("account_id"),
                        Some(col(&headers, row, "account_id")),
                        &message,
                    );
                    error_row_numbers.insert(row_num);
                    errors += 1;
                    plan.invalidate_move(move_id);
                    continue;
                }
            };

        let Some(parent_move) = ctx.db.account_move().id().find(&move_id) else {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("move_id"),
                Some(col(&headers, row, "move_id")),
                "move_id does not reference an existing accounting move",
            );
            error_row_numbers.insert(row_num);
            errors += 1;
            plan.invalidate_move(move_id);
            continue;
        };
        if parent_move.organization_id != organization_id || parent_move.company_id != company_id {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("move_id"),
                Some(col(&headers, row, "move_id")),
                "move_id is outside the import organization or company",
            );
            error_row_numbers.insert(row_num);
            errors += 1;
            plan.invalidate_move(move_id);
            continue;
        }
        if parent_move.state != AccountMoveState::Draft {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("move_id"),
                Some(col(&headers, row, "move_id")),
                "move_id must reference a draft accounting move",
            );
            error_row_numbers.insert(row_num);
            errors += 1;
            plan.invalidate_move(move_id);
            continue;
        }

        let journal_id = parent_move.journal_id;
        let imported_currency_id =
            staged_row_value!(row_num, move_id, optional_id(&headers, row, "currency_id"));
        let (currency_id, company_currency_id) = line_currency_ids(
            imported_currency_id,
            parent_move.currency_id,
            parent_move.company_currency_id,
        );
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "currency_id",
                col(&headers, row, "currency_id"),
                validate_currency(ctx, organization_id, Some(currency_id)).and_then(|_| {
                    validate_currency(ctx, organization_id, Some(company_currency_id))
                }),
            )
        );
        let debit = staged_row_value!(row_num, move_id, number_or_zero(&headers, row, "debit"));
        let credit = staged_row_value!(row_num, move_id, number_or_zero(&headers, row, "credit"));
        staged_row_value!(
            row_num,
            move_id,
            validate_imported_debit_credit(debit, credit)
        );
        let date = staged_row_value!(row_num, move_id, required_date(&headers, row, "date"));
        let sequence =
            staged_row_value!(row_num, move_id, integer_or_zero(&headers, row, "sequence"));
        let quantity =
            staged_row_value!(row_num, move_id, number_or_zero(&headers, row, "quantity"));
        let price_unit = staged_row_value!(
            row_num,
            move_id,
            number_or_zero(&headers, row, "price_unit")
        );
        let tax_ids = staged_row_value!(row_num, move_id, id_list(&headers, row, "tax_ids"));
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "tax_ids",
                col(&headers, row, "tax_ids"),
                require_active_tax_ids(ctx, organization_id, company_id, &tax_ids),
            )
        );
        let partner_id =
            staged_row_value!(row_num, move_id, optional_id(&headers, row, "partner_id"));
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "partner_id",
                col(&headers, row, "partner_id"),
                partner_id.map_or(Ok(()), |partner_id| {
                    require_contact_in_scope(ctx, organization_id, company_id, partner_id, "import")
                        .map(|_| ())
                }),
            )
        );
        let opening_residual = staged_row_value!(
            row_num,
            move_id,
            optional_number(&headers, row, "opening_residual")
        );
        let row_historical_marker = staged_row_value!(
            row_num,
            move_id,
            historical_document_marker(row_metadata.as_deref()).map_err(|message| {
                ImportFieldError::new("metadata", col(&headers, row, "metadata"), message)
            })
        );
        let parent_historical_marker = staged_row_value!(
            row_num,
            move_id,
            historical_document_marker(parent_move.metadata.as_deref()).map_err(|message| {
                ImportFieldError::new("metadata", col(&headers, row, "metadata"), message)
            })
        );
        if row_historical_marker != parent_historical_marker {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("metadata"),
                None,
                "historical document line metadata does not match its parent",
            );
            error_row_numbers.insert(row_num);
            errors += 1;
            plan.invalidate_move(move_id);
            continue;
        }
        if parent_historical_marker.is_some() && row_bundle_token.is_none() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("metadata"),
                None,
                "historical outstanding documents must use the atomic account move bundle",
            );
            error_row_numbers.insert(row_num);
            errors += 1;
            plan.invalidate_move(move_id);
            continue;
        }
        if parent_historical_marker.is_some() {
            staged_row_value!(
                row_num,
                move_id,
                validate_historical_line_scope(
                    &parent_move,
                    &account,
                    partner_id,
                    currency_id,
                    company_currency_id,
                    date,
                )
            );
        }
        if let Some(opening_residual) = opening_residual {
            let Some(historical_marker) = parent_historical_marker.as_ref() else {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("metadata"),
                    None,
                    "opening_residual requires historical-document audit metadata",
                );
                error_row_numbers.insert(row_num);
                errors += 1;
                plan.invalidate_move(move_id);
                continue;
            };
            staged_row_value!(
                row_num,
                move_id,
                validate_historical_counterpart_line(
                    &parent_move,
                    &account,
                    partner_id,
                    debit,
                    credit,
                    opening_residual,
                    historical_marker,
                )
            );
        }
        let analytic_account_id = staged_row_value!(
            row_num,
            move_id,
            optional_id(&headers, row, "analytic_account_id")
        );
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "analytic_account_id",
                col(&headers, row, "analytic_account_id"),
                require_analytic_account(ctx, organization_id, company_id, analytic_account_id,),
            )
        );
        let product_id =
            staged_row_value!(row_num, move_id, optional_id(&headers, row, "product_id"));
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "product_id",
                col(&headers, row, "product_id"),
                product_id.map_or(Ok(()), |product_id| {
                    require_product_in_org(ctx, organization_id, product_id)
                }),
            )
        );
        let product_uom_id = staged_row_value!(
            row_num,
            move_id,
            optional_id(&headers, row, "product_uom_id")
        );
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "product_uom_id",
                col(&headers, row, "product_uom_id"),
                product_uom_id.map_or(Ok(()), |product_uom_id| {
                    require_uom_in_org(ctx, organization_id, product_uom_id, "import").map(|_| ())
                }),
            )
        );
        staged_row_value!(
            row_num,
            move_id,
            relation_result(
                "product_uom_id",
                col(&headers, row, "product_uom_id"),
                validate_product_uom_compatibility(
                    ctx,
                    organization_id,
                    product_id,
                    product_uom_id,
                ),
            )
        );
        let cogs_amount = staged_row_value!(
            row_num,
            move_id,
            number_or_zero(&headers, row, "cogs_amount")
        );
        let line_metadata = if row_bundle_token.is_some() {
            match consume_account_move_bundle_marker(
                opt_str(col(&headers, row, "metadata")).as_deref(),
            ) {
                Ok(metadata) => metadata,
                Err(message) => {
                    record_import_error(ctx, job.id, row_num, Some("metadata"), None, &message);
                    error_row_numbers.insert(row_num);
                    errors += 1;
                    plan.invalidate_move(move_id);
                    continue;
                }
            }
        } else {
            opt_str(col(&headers, row, "metadata"))
        };

        let staged_line = AccountMoveLine {
            id: 0,
            organization_id,
            move_id,
            move_name: None,
            date,
            ref_: opt_str(col(&headers, row, "ref_")),
            parent_state: AccountMoveState::Draft,
            journal_id,
            company_id,
            company_currency_id,
            sequence,
            name: col(&headers, row, "name").to_string(),
            quantity,
            price_unit,
            price: price_unit,
            price_subtotal: 0.0,
            price_total: 0.0,
            discount: 0.0,
            balance: debit - credit,
            currency_id,
            amount_currency: 0.0,
            amount_residual: opening_residual.map_or(0.0, |_| debit - credit),
            amount_residual_currency: opening_residual.map_or(0.0, |_| debit - credit),
            debit,
            credit,
            debit_currency: 0.0,
            credit_currency: 0.0,
            tax_base_amount: 0.0,
            account_id,
            account_internal_type: account.internal_type.map(|value| format!("{value:?}")),
            account_internal_group: account.internal_group.map(|value| format!("{value:?}")),
            account_root_id: account.root_id,
            group_tax_id: None,
            tax_line_id: None,
            tax_group_id: None,
            tax_ids,
            tax_repartition_line_id: None,
            tax_audit: None,
            partner_id,
            commercial_partner_id: None,
            reconcile_model_id: None,
            payment_id: None,
            statement_line_id: None,
            currency_id_field: None,
            blocked: false,
            matching_number: None,
            matching_label: None,
            is_matching: false,
            expected_pay_date: opening_residual.and(parent_move.invoice_date_due),
            expected_pay_date_currency_id: opening_residual.map(|_| currency_id),
            expected_pay_date_amount: opening_residual.unwrap_or(0.0),
            expected_pay_date_residual: opening_residual.unwrap_or(0.0),
            display_type: None,
            is_downpayment: false,
            exclude_from_invoice_tab: opening_residual.is_some(),
            analytic_account_id,
            analytic_tag_ids: vec![],
            product_id,
            product_uom_id,
            product_category_id: None,
            cogs_amount,
            create_uid: Some(ctx.sender()),
            create_date: Some(ctx.timestamp),
            write_uid: Some(ctx.sender()),
            write_date: Some(ctx.timestamp),
            metadata: line_metadata,
        };
        plan.stage(move_id, row_num, debit, credit, staged_line);
    }

    let MoveLineImportPlan {
        groups,
        invalid_move_ids,
    } = plan;
    let bundle_mode = bundle_request_seen;
    if bundle_mode {
        for (row_num, move_id) in non_bundle_parent_rows {
            if error_row_numbers.insert(row_num) {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("move_id"),
                    Some(&move_id.to_string()),
                    "an account move bundle cannot mix marked and unmarked rows",
                );
                errors += 1;
            }
        }
    }
    let mut validated_lines = Vec::new();

    for (move_id, staged_lines) in groups {
        let raw_move_id = move_id.to_string();
        if invalid_move_ids.contains(&move_id) {
            for staged in staged_lines {
                if error_row_numbers.insert(staged.row_number) {
                    record_import_error(
                        ctx,
                        job.id,
                        staged.row_number,
                        Some("move_id"),
                        Some(&raw_move_id),
                        "move group was not imported because another row for this move is invalid",
                    );
                    errors += 1;
                }
            }
            continue;
        }

        let existing_lines: Vec<_> = ctx
            .db
            .account_move_line()
            .move_line_by_move()
            .filter(&move_id)
            .collect();
        let Some(first_staged_line) = staged_lines.first() else {
            continue;
        };
        let expected_journal_id = first_staged_line.value.journal_id;
        if existing_lines.iter().any(|line| {
            line.organization_id != organization_id
                || line.company_id != company_id
                || line.journal_id != expected_journal_id
                || line.parent_state != AccountMoveState::Draft
        }) {
            for staged in staged_lines {
                if error_row_numbers.insert(staged.row_number) {
                    record_import_error(
                        ctx,
                        job.id,
                        staged.row_number,
                        Some("move_id"),
                        Some(&raw_move_id),
                        "existing move lines must belong to the same organization, company, and draft journal move",
                    );
                    errors += 1;
                }
            }
            continue;
        }

        let parent_move = ctx
            .db
            .account_move()
            .id()
            .find(&move_id)
            .expect("staged move lines retain their validated parent");
        match historical_document_marker(parent_move.metadata.as_deref()) {
            Err(message) => {
                for staged in staged_lines {
                    if error_row_numbers.insert(staged.row_number) {
                        record_import_error(
                            ctx,
                            job.id,
                            staged.row_number,
                            Some("metadata"),
                            None,
                            &message,
                        );
                        errors += 1;
                    }
                }
                continue;
            }
            Ok(Some(_)) => {
                if let Err(message) =
                    validate_historical_document_group(&parent_move, &existing_lines, &staged_lines)
                {
                    for staged in staged_lines {
                        if error_row_numbers.insert(staged.row_number) {
                            record_import_error(
                                ctx,
                                job.id,
                                staged.row_number,
                                Some("move_id"),
                                Some(&raw_move_id),
                                &message,
                            );
                            errors += 1;
                        }
                    }
                    continue;
                }
            }
            Ok(None) => {}
        }

        let existing_debit: f64 = existing_lines.iter().map(|line| line.debit).sum();
        let existing_credit: f64 = existing_lines.iter().map(|line| line.credit).sum();
        let (total_debit, total_credit) =
            resulting_move_totals(existing_debit, existing_credit, &staged_lines);
        if !move_totals_are_balanced(total_debit, total_credit) {
            let message = format!(
                "move is unbalanced after import: debit={total_debit}, credit={total_credit}"
            );
            for staged in staged_lines {
                if error_row_numbers.insert(staged.row_number) {
                    record_import_error(
                        ctx,
                        job.id,
                        staged.row_number,
                        Some("move_id"),
                        Some(&raw_move_id),
                        &message,
                    );
                    errors += 1;
                }
            }
            continue;
        }

        validated_lines.extend(staged_lines);
    }

    if bundle_mode && errors > 0 {
        for row_number in 2..(rows.len() as u32 + 2) {
            if error_row_numbers.insert(row_number) {
                record_import_error(
                    ctx,
                    job.id,
                    row_number,
                    None,
                    None,
                    "row was withheld because another row in the account move bundle is invalid",
                );
                errors += 1;
            }
        }
        let may_delete_parents =
            check_permission(ctx, organization_id, "account_move", "delete").is_ok();
        for move_id in &bundle_parent_ids {
            if !may_delete_parents {
                break;
            }
            let Some(parent_move) = ctx.db.account_move().id().find(move_id) else {
                continue;
            };
            let Some(fingerprint) =
                account_move_bundle_fingerprint(parent_move.metadata.as_deref())
            else {
                continue;
            };
            let Some(token) = account_move_bundle_token(parent_move.metadata.as_deref()) else {
                continue;
            };
            if marker_owned_empty_draft(
                ctx,
                &parent_move,
                organization_id,
                company_id,
                &token,
                &fingerprint,
            ) {
                ctx.db.account_move().id().delete(move_id);
            }
        }
    } else {
        imported = validated_lines.len() as u32;
        let rollback_parent = bundle_token.as_deref().and_then(|token| {
            rollback_parent_job_for_bundle(
                ctx,
                organization_id,
                ctx.sender(),
                token,
                &bundle_parent_ids,
            )
        });
        for staged in validated_lines {
            let created = ctx.db.account_move_line().insert(staged.value);
            record_import_created_id(
                ctx,
                job.id,
                "account_move_line",
                created.id,
                staged.row_number,
            )?;
        }
        if bundle_mode {
            for move_id in &bundle_parent_ids {
                if let Some(mut parent_move) = ctx.db.account_move().id().find(move_id) {
                    parent_move.metadata =
                        consume_account_move_bundle_marker(parent_move.metadata.as_deref())?;
                    parent_move.write_uid = Some(ctx.sender());
                    parent_move.write_date = Some(ctx.timestamp);
                    ctx.db.account_move().id().update(parent_move);
                }
            }
            if let (Some(parent_job), Some(token)) = (rollback_parent, bundle_token.as_deref()) {
                job = stamp_account_move_bundle_job(job, "complete", token, Some(parent_job.id))?;
            }
        }
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import account_move_line: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
