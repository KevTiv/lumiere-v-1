use crate::accounting::chart_of_accounts::AccountAccount;
use crate::accounting::journal_entries::AccountMove;
use crate::types::{AccountTypeInternal, MoveType};

use super::helpers::ImportFieldError;

// Keep import admission aligned with the journal posting check. A move may be
// built on top of existing draft lines, but the state after this import must be
// balanced before any new line is persisted.
pub(super) const MOVE_BALANCE_TOLERANCE: f64 = 0.01;
// Must stay aligned with historical_payment_migration::MONEY_EPSILON so an
// accepted original-total document is always eligible for payment replay.
pub(super) const HISTORICAL_REPLAY_EPSILON: f64 = 0.000_001;
pub(super) const ACCOUNT_MOVE_BUNDLE_METADATA_KEY: &str = "lumiere_account_move_bundle";
const HISTORICAL_DOCUMENT_METADATA_KEY: &str = "lumiere_historical_document";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum HistoricalDocumentMode {
    CutoverOpenResidual,
    OriginalTotal,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct HistoricalDocumentMarker {
    pub(super) mode: HistoricalDocumentMode,
    pub(super) source_total: f64,
    pub(super) source_paid_to_date: f64,
    pub(super) expected_open_residual: f64,
}

pub(super) fn historical_document_marker(
    metadata: Option<&str>,
) -> Result<Option<HistoricalDocumentMarker>, String> {
    let Some(raw) = metadata else {
        return Ok(None);
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(raw) else {
        return Ok(None);
    };
    let Some(marker) = value
        .get("extra")
        .and_then(|extra| extra.get(HISTORICAL_DOCUMENT_METADATA_KEY))
    else {
        return Ok(None);
    };
    if marker.get("version").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("historical document marker version must be 1".to_string());
    }
    let mode =
        match marker.get("mode").and_then(serde_json::Value::as_str) {
            Some("cutover_open_residual") => HistoricalDocumentMode::CutoverOpenResidual,
            Some("original_total") => HistoricalDocumentMode::OriginalTotal,
            _ => return Err(
                "historical document marker mode must be cutover_open_residual or original_total"
                    .to_string(),
            ),
        };
    let finite_number = |field: &str| {
        marker
            .get(field)
            .and_then(serde_json::Value::as_f64)
            .filter(|amount| amount.is_finite())
            .ok_or_else(|| format!("historical document {field} must be a finite number"))
    };
    Ok(Some(HistoricalDocumentMarker {
        mode,
        source_total: finite_number("source_total")?,
        source_paid_to_date: finite_number("source_paid_to_date")?,
        expected_open_residual: finite_number("expected_open_residual")?,
    }))
}

pub(super) fn validate_historical_document_parent(
    move_type: &MoveType,
    partner_id: Option<u64>,
    currency_id: u64,
    company_currency_id: u64,
    posting_date: spacetimedb::Timestamp,
    invoice_date: Option<spacetimedb::Timestamp>,
    invoice_date_due: Option<spacetimedb::Timestamp>,
    amount_untaxed: f64,
    amount_tax: f64,
    amount_total: f64,
    opening_residual: Option<f64>,
    marker: Option<&HistoricalDocumentMarker>,
) -> Result<(), ImportFieldError> {
    if opening_residual.is_none() && marker.is_none() {
        return Ok(());
    }
    let residual = opening_residual.ok_or_else(|| {
        ImportFieldError::new(
            "opening_residual",
            "",
            "historical document metadata requires opening_residual",
        )
    })?;
    let marker = marker.ok_or_else(|| {
        ImportFieldError::new(
            "metadata",
            "",
            "opening_residual requires historical-document audit metadata",
        )
    })?;
    if currency_id != company_currency_id {
        return Err(ImportFieldError::new(
            "currency_id",
            &currency_id.to_string(),
            "historical outstanding documents must use the company currency",
        ));
    }
    if !matches!(move_type, MoveType::OutInvoice | MoveType::InInvoice) {
        return Err(ImportFieldError::new(
            "move_type",
            &format!("{move_type:?}"),
            "outstanding document import supports only customer invoices and vendor bills",
        ));
    }
    if partner_id.is_none() {
        return Err(ImportFieldError::new(
            "partner_id",
            "",
            "outstanding document import requires partner_id",
        ));
    }
    let invoice_date = invoice_date.ok_or_else(|| {
        ImportFieldError::new(
            "invoice_date",
            "",
            "outstanding document import requires invoice_date",
        )
    })?;
    let due_date = invoice_date_due.ok_or_else(|| {
        ImportFieldError::new(
            "invoice_date_due",
            "",
            "outstanding document import requires invoice_date_due",
        )
    })?;
    if posting_date.to_micros_since_unix_epoch() < invoice_date.to_micros_since_unix_epoch() {
        return Err(ImportFieldError::new(
            "date",
            &posting_date.to_micros_since_unix_epoch().to_string(),
            "historical document posting date cannot be before invoice_date",
        ));
    }
    if due_date.to_micros_since_unix_epoch() < invoice_date.to_micros_since_unix_epoch() {
        return Err(ImportFieldError::new(
            "invoice_date_due",
            &due_date.to_micros_since_unix_epoch().to_string(),
            "invoice_date_due cannot be before invoice_date",
        ));
    }
    if residual <= 0.0 {
        return Err(ImportFieldError::new(
            "opening_residual",
            &residual.to_string(),
            "opening_residual must be greater than zero",
        ));
    }
    let expected_booked_residual = match marker.mode {
        HistoricalDocumentMode::CutoverOpenResidual => marker.expected_open_residual,
        HistoricalDocumentMode::OriginalTotal => marker.source_total,
    };
    let historical_tolerance = match marker.mode {
        HistoricalDocumentMode::CutoverOpenResidual => MOVE_BALANCE_TOLERANCE,
        HistoricalDocumentMode::OriginalTotal => HISTORICAL_REPLAY_EPSILON,
    };
    if (residual - expected_booked_residual).abs() > historical_tolerance {
        let expectation = match marker.mode {
            HistoricalDocumentMode::CutoverOpenResidual => "expected_open_residual",
            HistoricalDocumentMode::OriginalTotal => "source_total",
        };
        return Err(ImportFieldError::new(
            "opening_residual",
            &residual.to_string(),
            format!("historical document opening_residual must equal marker {expectation}"),
        ));
    }
    if (amount_total - residual).abs() > historical_tolerance
        || (amount_total - expected_booked_residual).abs() > historical_tolerance
    {
        return Err(ImportFieldError::new(
            "amount_total",
            &amount_total.to_string(),
            "historical document amount_total must equal its booked opening_residual",
        ));
    }
    if (amount_untaxed + amount_tax - amount_total).abs() > MOVE_BALANCE_TOLERANCE {
        return Err(ImportFieldError::new(
            "amount_total",
            &amount_total.to_string(),
            "amount_untaxed plus amount_tax must equal amount_total",
        ));
    }
    if marker.source_total <= 0.0
        || marker.expected_open_residual <= 0.0
        || marker.expected_open_residual > marker.source_total
        || residual > marker.source_total
        || marker.source_paid_to_date < 0.0
        || (marker.source_total - marker.source_paid_to_date - marker.expected_open_residual).abs()
            > historical_tolerance
    {
        return Err(ImportFieldError::new(
            "metadata",
            "",
            "historical document audit totals do not reconcile to expected_open_residual",
        ));
    }
    Ok(())
}

pub(super) fn validate_historical_counterpart_line(
    parent_move: &AccountMove,
    account: &AccountAccount,
    partner_id: Option<u64>,
    debit: f64,
    credit: f64,
    opening_residual: f64,
    marker: &HistoricalDocumentMarker,
) -> Result<(), ImportFieldError> {
    let (expected_type, expected_debit, expected_credit) = match &parent_move.move_type {
        MoveType::OutInvoice => (AccountTypeInternal::Receivable, opening_residual, 0.0),
        MoveType::InInvoice => (AccountTypeInternal::Payable, 0.0, opening_residual),
        _ => {
            return Err(ImportFieldError::new(
                "move_id",
                &parent_move.id.to_string(),
                "opening_residual lines require a customer invoice or vendor bill",
            ));
        }
    };
    if account.internal_type.as_ref() != Some(&expected_type)
        || account.is_off_balance
        || !account.reconcile
    {
        return Err(ImportFieldError::new(
            "account_id",
            &account.id.to_string(),
            format!(
                "outstanding {:?} requires an on-balance reconciliable {:?} account",
                parent_move.move_type, expected_type
            ),
        ));
    }
    if account
        .currency_id
        .is_some_and(|currency_id| currency_id != parent_move.currency_id)
    {
        return Err(ImportFieldError::new(
            "account_id",
            &account.id.to_string(),
            "counterpart account currency does not match the outstanding document currency",
        ));
    }
    if !account.allowed_journal_ids.is_empty()
        && !account
            .allowed_journal_ids
            .contains(&parent_move.journal_id)
    {
        return Err(ImportFieldError::new(
            "account_id",
            &account.id.to_string(),
            "counterpart account is not allowed for the outstanding document journal",
        ));
    }
    if partner_id != parent_move.partner_id {
        return Err(ImportFieldError::new(
            "partner_id",
            &partner_id.map_or_else(String::new, |id| id.to_string()),
            "outstanding counterpart line partner_id must match the document partner_id",
        ));
    }
    let historical_tolerance = match marker.mode {
        HistoricalDocumentMode::CutoverOpenResidual => MOVE_BALANCE_TOLERANCE,
        HistoricalDocumentMode::OriginalTotal => HISTORICAL_REPLAY_EPSILON,
    };
    if (opening_residual - parent_move.amount_total).abs() > historical_tolerance {
        return Err(ImportFieldError::new(
            "opening_residual",
            &opening_residual.to_string(),
            "counterpart opening_residual must equal the document amount_total",
        ));
    }
    if (debit - expected_debit).abs() > historical_tolerance
        || (credit - expected_credit).abs() > historical_tolerance
    {
        return Err(ImportFieldError::new(
            "opening_residual",
            &opening_residual.to_string(),
            "counterpart debit and credit direction must match the document type and opening_residual",
        ));
    }
    Ok(())
}

pub(super) fn validate_historical_line_scope(
    parent_move: &AccountMove,
    account: &AccountAccount,
    partner_id: Option<u64>,
    currency_id: u64,
    company_currency_id: u64,
    date: spacetimedb::Timestamp,
) -> Result<(), ImportFieldError> {
    validate_historical_line_dimensions(
        parent_move.currency_id,
        parent_move.company_currency_id,
        parent_move.date,
        parent_move.partner_id,
        currency_id,
        company_currency_id,
        date,
        partner_id,
    )?;
    validate_historical_account_dimensions(
        account.id,
        account.is_off_balance,
        account.currency_id,
        &account.allowed_journal_ids,
        parent_move.currency_id,
        parent_move.journal_id,
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn validate_historical_line_dimensions(
    parent_currency_id: u64,
    parent_company_currency_id: u64,
    parent_date: spacetimedb::Timestamp,
    parent_partner_id: Option<u64>,
    currency_id: u64,
    company_currency_id: u64,
    date: spacetimedb::Timestamp,
    partner_id: Option<u64>,
) -> Result<(), ImportFieldError> {
    if parent_currency_id != parent_company_currency_id
        || currency_id != parent_currency_id
        || company_currency_id != parent_company_currency_id
    {
        return Err(ImportFieldError::new(
            "currency_id",
            &currency_id.to_string(),
            "historical document lines and parent must use the company currency",
        ));
    }
    if date != parent_date {
        return Err(ImportFieldError::new(
            "date",
            &date.to_micros_since_unix_epoch().to_string(),
            "historical document line date must match its parent",
        ));
    }
    if partner_id != parent_partner_id {
        return Err(ImportFieldError::new(
            "partner_id",
            &partner_id.map_or_else(String::new, |id| id.to_string()),
            "historical document line partner_id must match its parent",
        ));
    }
    Ok(())
}

pub(super) fn validate_historical_account_dimensions(
    account_id: u64,
    is_off_balance: bool,
    account_currency_id: Option<u64>,
    allowed_journal_ids: &[u64],
    parent_currency_id: u64,
    parent_journal_id: u64,
) -> Result<(), ImportFieldError> {
    if is_off_balance {
        return Err(ImportFieldError::new(
            "account_id",
            &account_id.to_string(),
            "historical document lines require on-balance accounts",
        ));
    }
    if account_currency_id.is_some_and(|currency_id| currency_id != parent_currency_id) {
        return Err(ImportFieldError::new(
            "account_id",
            &account_id.to_string(),
            "historical document account currency must match the company currency",
        ));
    }
    if !allowed_journal_ids.is_empty() && !allowed_journal_ids.contains(&parent_journal_id) {
        return Err(ImportFieldError::new(
            "account_id",
            &account_id.to_string(),
            "historical document account is not allowed for the parent journal",
        ));
    }
    Ok(())
}
