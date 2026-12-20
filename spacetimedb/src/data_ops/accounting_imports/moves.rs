use crate::accounting::journal_entries::{account_move, AccountMove};
use crate::accounting::relations::{require_active_journal, require_contact_in_scope};
use crate::data_ops::helpers::*;
use crate::data_ops::import_tracker::{
    begin_import_job, finish_import_job, record_import_created_id, record_import_error,
    stamp_account_move_bundle_job, ACCOUNT_MOVE_BUNDLE_JOB_METADATA_KEY,
};
use crate::helpers::check_permission;
use crate::types::{AccountMoveState, JournalType, MoveType, PaymentState};
use spacetimedb::{ReducerContext, Table};
use std::collections::BTreeSet;

use super::bundle::{
    account_move_bundle_marker_present, account_move_parent_bundle_marker,
    marker_owned_empty_draft, AccountMoveBundleMarker,
};
use super::helpers::{
    company_currency_id, imported_move_type, move_currency_ids, number_or_zero, optional_date,
    optional_id, optional_number, relation_result, required_date, required_id, validate_currency,
    validate_payment_term, ImportFieldError,
};
use super::historical::{historical_document_marker, validate_historical_document_parent};

// ── AccountMove ───────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn import_account_move_csv(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    csv_data: String,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "account_move", "create")?;
    let default_currency_id = company_currency_id(ctx, organization_id, company_id)?;
    let (headers, rows) = parse_csv(&csv_data)?;
    let mut job = begin_import_job(
        ctx,
        organization_id,
        "account_move",
        None,
        rows.len() as u32,
    );
    let mut imported = 0u32;
    let mut errors = 0u32;
    let mut staged_moves: Vec<(u32, AccountMove, Option<AccountMoveBundleMarker>)> = Vec::new();
    let mut reused_parent_records = Vec::new();
    let mut saw_bundle_marker = false;
    let mut unmarked_rows = Vec::new();
    let mut bundle_token: Option<String> = None;

    for (i, row) in rows.iter().enumerate() {
        let row_num = (i + 2) as u32;
        let metadata = opt_str(col(&headers, row, "metadata"));
        let marker_present = account_move_bundle_marker_present(metadata.as_deref());
        let bundle_marker = account_move_parent_bundle_marker(metadata.as_deref());
        if marker_present {
            saw_bundle_marker = true;
            let Some(marker) = &bundle_marker else {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("metadata"),
                    None,
                    "account move bundle marker requires version 1, token, and fingerprint",
                );
                errors += 1;
                continue;
            };
            if bundle_token
                .as_ref()
                .is_some_and(|expected| expected != &marker.token)
            {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("metadata"),
                    None,
                    "all account move bundle parent rows must carry the same token",
                );
                errors += 1;
                continue;
            }
            bundle_token.get_or_insert_with(|| marker.token.clone());
        } else {
            unmarked_rows.push(row_num);
        }
        let journal_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_id(&headers, row, "journal_id")
        );
        if let Err(message) =
            require_active_journal(ctx, organization_id, company_id, journal_id, "import")
        {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("journal_id"),
                Some(col(&headers, row, "journal_id")),
                &message,
            );
            errors += 1;
            continue;
        }
        let imported_currency_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "currency_id")
        );
        let (currency_id, company_currency_id) =
            move_currency_ids(imported_currency_id, default_currency_id);
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "currency_id",
                col(&headers, row, "currency_id"),
                validate_currency(ctx, organization_id, Some(currency_id)),
            )
        );

        let move_type = row_value!(
            ctx,
            job,
            row_num,
            errors,
            imported_move_type(col(&headers, row, "move_type"))
        );

        let date = row_value!(
            ctx,
            job,
            row_num,
            errors,
            required_date(&headers, row, "date")
        );
        let invoice_date = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_date(&headers, row, "invoice_date")
        );
        let invoice_date_due = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_date(&headers, row, "invoice_date_due")
        );
        let invoice_payment_term_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "invoice_payment_term_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "invoice_payment_term_id",
                col(&headers, row, "invoice_payment_term_id"),
                validate_payment_term(ctx, organization_id, invoice_payment_term_id),
            )
        );
        let partner_id = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_id(&headers, row, "partner_id")
        );
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            relation_result(
                "partner_id",
                col(&headers, row, "partner_id"),
                partner_id.map_or(Ok(()), |partner_id| {
                    require_contact_in_scope(ctx, organization_id, company_id, partner_id, "import")
                        .map(|_| ())
                }),
            )
        );
        let amount_untaxed = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "amount_untaxed")
        );
        let amount_tax = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "amount_tax")
        );
        let amount_total = row_value!(
            ctx,
            job,
            row_num,
            errors,
            number_or_zero(&headers, row, "amount_total")
        );
        let opening_residual = row_value!(
            ctx,
            job,
            row_num,
            errors,
            optional_number(&headers, row, "opening_residual")
        );
        let historical_marker = row_value!(
            ctx,
            job,
            row_num,
            errors,
            historical_document_marker(metadata.as_deref()).map_err(|message| {
                ImportFieldError::new("metadata", col(&headers, row, "metadata"), message)
            })
        );
        if opening_residual.is_some() && bundle_marker.is_none() {
            record_import_error(
                ctx,
                job.id,
                row_num,
                Some("metadata"),
                None,
                "historical outstanding documents must use the atomic account move bundle",
            );
            errors += 1;
            continue;
        }
        if opening_residual.is_some() {
            let journal = row_value!(
                ctx,
                job,
                row_num,
                errors,
                require_active_journal(ctx, organization_id, company_id, journal_id, "import")
                    .map_err(|message| ImportFieldError::new(
                        "journal_id",
                        col(&headers, row, "journal_id"),
                        message,
                    ))
            );
            let expected_journal_type = match &move_type {
                MoveType::OutInvoice => JournalType::Sale,
                MoveType::InInvoice => JournalType::Purchase,
                _ => journal.type_.clone(),
            };
            if journal.type_ != expected_journal_type {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("journal_id"),
                    Some(col(&headers, row, "journal_id")),
                    "journal type does not match the outstanding document type",
                );
                errors += 1;
                continue;
            }
            if let Some(partner_id) = partner_id {
                let partner = row_value!(
                    ctx,
                    job,
                    row_num,
                    errors,
                    require_contact_in_scope(
                        ctx,
                        organization_id,
                        company_id,
                        partner_id,
                        "import",
                    )
                    .map_err(|message| ImportFieldError::new(
                        "partner_id",
                        col(&headers, row, "partner_id"),
                        message,
                    ))
                );
                let has_role = match &move_type {
                    MoveType::OutInvoice => partner.is_customer,
                    MoveType::InInvoice => partner.is_vendor,
                    _ => true,
                };
                if !has_role {
                    record_import_error(
                        ctx,
                        job.id,
                        row_num,
                        Some("partner_id"),
                        Some(col(&headers, row, "partner_id")),
                        "partner role does not match the outstanding document type",
                    );
                    errors += 1;
                    continue;
                }
            }
        }
        row_value!(
            ctx,
            job,
            row_num,
            errors,
            validate_historical_document_parent(
                &move_type,
                partner_id,
                currency_id,
                company_currency_id,
                date,
                invoice_date,
                invoice_date_due,
                amount_untaxed,
                amount_tax,
                amount_total,
                opening_residual,
                historical_marker.as_ref(),
            )
        );

        staged_moves.push((
            row_num,
            AccountMove {
                id: 0,
                organization_id,
                name: col(&headers, row, "name").to_string(),
                ref_: opt_str(col(&headers, row, "ref_")),
                move_type,
                auto_post: false,
                state: AccountMoveState::Draft,
                date,
                invoice_date,
                invoice_date_due,
                invoice_payment_term_id,
                invoice_origin: opt_str(col(&headers, row, "invoice_origin")),
                invoice_partner_display_name: None,
                invoice_cash_rounding_id: None,
                payment_reference: opt_str(col(&headers, row, "payment_reference")),
                partner_shipping_id: None,
                sale_order_id: None,
                partner_id,
                commercial_partner_id: None,
                partner_bank_id: None,
                fiscal_position_id: None,
                invoice_user_id: Some(ctx.sender()),
                invoice_incoterm_id: None,
                incoterm_location: None,
                campaign_id: None,
                source_id: None,
                medium_id: None,
                company_id,
                journal_id,
                currency_id,
                company_currency_id,
                amount_untaxed,
                amount_tax,
                amount_total,
                amount_residual: opening_residual.unwrap_or(amount_total),
                amount_untaxed_signed: if opening_residual.is_some() {
                    amount_untaxed
                } else {
                    0.0
                },
                amount_tax_signed: if opening_residual.is_some() {
                    amount_tax
                } else {
                    0.0
                },
                amount_total_signed: if opening_residual.is_some() {
                    amount_total
                } else {
                    0.0
                },
                amount_total_in_currency_signed: if opening_residual.is_some() {
                    amount_total
                } else {
                    0.0
                },
                amount_residual_signed: opening_residual.unwrap_or(0.0),
                to_check: false,
                posted_before: false,
                is_storno: false,
                is_move_sent: false,
                secure_sequence_number: None,
                invoice_has_outstanding: false,
                payment_state: PaymentState::NotPaid,
                restrict_mode_hash_table: false,
                create_uid: Some(ctx.sender()),
                create_date: Some(ctx.timestamp),
                write_uid: Some(ctx.sender()),
                write_date: Some(ctx.timestamp),
                metadata,
            },
            bundle_marker,
        ));
    }

    let staged_row_numbers: BTreeSet<u32> = staged_moves
        .iter()
        .map(|(row_number, _, _)| *row_number)
        .collect();
    let mut error_row_numbers: BTreeSet<u32> = (2..(rows.len() as u32 + 2))
        .filter(|row_number| !staged_row_numbers.contains(row_number))
        .collect();

    if saw_bundle_marker {
        for row_num in unmarked_rows {
            if error_row_numbers.insert(row_num) {
                record_import_error(
                    ctx,
                    job.id,
                    row_num,
                    Some("metadata"),
                    None,
                    "every row in an account move bundle must carry the private bundle marker",
                );
                errors += 1;
            }
        }

        let mut reusable_ids = BTreeSet::new();
        let mut staged_refs = BTreeSet::new();
        if errors == 0 {
            for (row_num, move_row, marker) in &staged_moves {
                let raw_ref = move_row.ref_.as_deref().unwrap_or("").trim();
                if raw_ref.is_empty() {
                    if error_row_numbers.insert(*row_num) {
                        record_import_error(
                            ctx,
                            job.id,
                            *row_num,
                            Some("ref_"),
                            None,
                            "ref_ is required for an account move bundle",
                        );
                        errors += 1;
                    }
                    continue;
                }
                if !staged_refs.insert(raw_ref.to_string()) {
                    if error_row_numbers.insert(*row_num) {
                        record_import_error(
                            ctx,
                            job.id,
                            *row_num,
                            Some("ref_"),
                            Some(raw_ref),
                            "ref_ occurs more than once in the account move bundle",
                        );
                        errors += 1;
                    }
                    continue;
                }

                let matching: Vec<_> = ctx
                    .db
                    .account_move()
                    .account_move_by_org()
                    .filter(&organization_id)
                    .filter(|existing| {
                        existing.company_id == company_id
                            && existing.ref_.as_deref().map(str::trim) == Some(raw_ref)
                    })
                    .collect();
                let reusable: Vec<_> = matching
                    .iter()
                    .filter(|existing| {
                        marker.as_ref().is_some_and(|marker| {
                            marker_owned_empty_draft(
                                ctx,
                                existing,
                                organization_id,
                                company_id,
                                &marker.token,
                                marker.fingerprint.as_deref().unwrap_or_default(),
                            )
                        })
                    })
                    .collect();
                if matching.is_empty() {
                    continue;
                }
                if matching.len() == 1 && reusable.len() == 1 {
                    reusable_ids.insert(reusable[0].id);
                    reused_parent_records.push(serde_json::json!({
                        "record_id": reusable[0].id,
                        "row_number": row_num,
                    }));
                    continue;
                }
                if error_row_numbers.insert(*row_num) {
                    record_import_error(
                        ctx,
                        job.id,
                        *row_num,
                        Some("ref_"),
                        Some(raw_ref),
                        "ref_ already belongs to an accounting move; only an exact interrupted bundle draft can be reused",
                    );
                    errors += 1;
                }
            }
        }

        if errors == 0 {
            imported = staged_moves.len() as u32;
            for (row_number, move_row, marker) in staged_moves {
                let is_reused = ctx
                    .db
                    .account_move()
                    .account_move_by_org()
                    .filter(&organization_id)
                    .any(|existing| {
                        reusable_ids.contains(&existing.id)
                            && existing.ref_.as_deref().map(str::trim)
                                == move_row.ref_.as_deref().map(str::trim)
                            && marker.as_ref().is_some_and(|marker| {
                                marker_owned_empty_draft(
                                    ctx,
                                    &existing,
                                    organization_id,
                                    company_id,
                                    &marker.token,
                                    marker.fingerprint.as_deref().unwrap_or_default(),
                                )
                            })
                    });
                if !is_reused {
                    let created = ctx.db.account_move().insert(move_row);
                    record_import_created_id(ctx, job.id, "account_move", created.id, row_number)?;
                }
            }
        } else {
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
        }
    } else {
        imported = staged_moves.len() as u32;
        for (row_number, move_row, _) in staged_moves {
            let created = ctx.db.account_move().insert(move_row);
            record_import_created_id(ctx, job.id, "account_move", created.id, row_number)?;
        }
    }

    if saw_bundle_marker && errors == 0 {
        let token = bundle_token
            .as_deref()
            .ok_or("validated account move bundle token is missing")?;
        job = stamp_account_move_bundle_job(job, "parent", token, None)?;
        if !reused_parent_records.is_empty() {
            // Reused parents still belong to the job that created them for
            // rollback. The current receipt needs their IDs after line import
            // consumes the draft markers.
            let mut metadata: serde_json::Value = serde_json::from_str(
                job.metadata
                    .as_deref()
                    .ok_or("missing bundle job metadata")?,
            )
            .map_err(|error| error.to_string())?;
            metadata[ACCOUNT_MOVE_BUNDLE_JOB_METADATA_KEY]["reused_records"] =
                serde_json::Value::Array(reused_parent_records);
            job.metadata = Some(metadata.to_string());
        }
    }

    finish_import_job(ctx, job, imported, errors);
    log::info!(
        "Import account_move: imported={}, errors={}",
        imported,
        errors
    );
    Ok(())
}
