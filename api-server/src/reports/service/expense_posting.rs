use std::collections::{BTreeMap, BTreeSet};

use chrono::{SecondsFormat, Utc};
use serde::{de::DeserializeOwned, Deserialize};
use stdb_auth::company_ids_equality_or_clause;
use stdb_client::StdbClient;

use crate::{
    error::ApiError,
    reports::{
        common::{ReportCurrency, ReportEnvelope, ReportKey, SourceRowCount},
        expense_posting::{
            build_report, to_minor_units, ExpenseReviewLine, ExpenseState, CAVEATS,
            MAX_CURRENCY_SCALE, WATERMARK,
        },
        timezone::month_window,
    },
};

use super::{
    query_company, query_typed, scope_for, source_watermark, ReportPreview, StdbTimestamp,
    ValidatedPreviewRequest, QUERY_LIMIT,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExpenseRow {
    id: u64,
    organization_id: u64,
    company_id: u64,
    date: StdbTimestamp,
    state: ExpenseState,
    total_amount: f64,
    currency_id: u64,
    sheet_id: Option<u64>,
    line_kind: String,
    has_receipt: bool,
    policy_hold: bool,
    fraud_hold: bool,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SheetRow {
    id: u64,
    organization_id: u64,
    company_id: u64,
    account_move_id: Option<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveRow {
    id: u64,
    organization_id: u64,
    company_id: u64,
    state: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CurrencyRow {
    id: u64,
    organization_id: u64,
    active: bool,
    decimal_places: u8,
    #[serde(default)]
    code: Option<String>,
}

pub(super) async fn preview_expense_posting_review(
    client: &StdbClient,
    organization: u64,
    actor: &str,
    request: ValidatedPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let company = query_company(client, organization, request.company_id).await?;
    if company.id != request.company_id
        || company.organization_id != organization
        || company.currency_id == 0
    {
        return Err(invalid_source());
    }
    let window = month_window(request.date, &request.timezone)?;
    let company_id = company.id;
    let currencies: Vec<CurrencyRow> = query_typed(
        client,
        "currency",
        format!(
            "SELECT id, organization_id, active, decimal_places, code FROM currency
                 WHERE organization_id = {organization} AND id = {} LIMIT 2",
            company.currency_id
        ),
    )
    .await?;
    let (scale, currency_code) = currency_details(&currencies, organization, company.currency_id)?;
    let expenses: Vec<ExpenseRow> = query_typed(
        client,
        "hr_expense",
        format!(
            "SELECT id, organization_id, company_id, date, state, total_amount, currency_id, sheet_id, \
             line_kind, has_receipt, policy_hold, fraud_hold FROM hr_expense \
             WHERE organization_id = {organization} AND company_id = {company_id} \
             AND date >= '{}' AND date < '{}' LIMIT {QUERY_LIMIT}",
            window.start_sql, window.end_sql,
        ),
    )
    .await?;
    let expense_count = expenses.len();
    let mut ids = BTreeSet::new();
    for row in &expenses {
        require_source_scope(
            row.id,
            row.organization_id,
            row.company_id,
            organization,
            company_id,
        )?;
        if !row
            .date
            .is_between(window.window_start_utc, window.window_end_utc)
            || !ids.insert(row.id)
        {
            return Err(invalid_source());
        }
    }

    let eligible_expenses = expenses
        .into_iter()
        .filter(|row| row.currency_id == company.currency_id)
        .collect::<Vec<_>>();
    let sheet_ids = eligible_expenses
        .iter()
        .filter_map(|row| row.sheet_id)
        .collect();
    let sheets: Vec<SheetRow> = read_related(
        client,
        organization,
        company_id,
        "expense_sheet",
        "id, organization_id, company_id, account_move_id",
        &sheet_ids,
    )
    .await?;
    let mut sheet_moves = BTreeMap::new();
    for row in sheets {
        require_source_scope(
            row.id,
            row.organization_id,
            row.company_id,
            organization,
            company_id,
        )?;
        if !sheet_ids.contains(&row.id) || sheet_moves.insert(row.id, row.account_move_id).is_some()
        {
            return Err(invalid_source());
        }
    }

    let move_ids = sheet_moves.values().filter_map(|id| *id).collect();
    let moves: Vec<MoveRow> = read_related(
        client,
        organization,
        company_id,
        "account_move",
        "id, organization_id, company_id, state",
        &move_ids,
    )
    .await?;
    let move_count = moves.len();
    let mut posted = BTreeMap::new();
    for row in moves {
        require_source_scope(
            row.id,
            row.organization_id,
            row.company_id,
            organization,
            company_id,
        )?;
        if !move_ids.contains(&row.id) || posted.insert(row.id, row.state == "Posted").is_some() {
            return Err(invalid_source());
        }
    }

    let excluded = expense_count - eligible_expenses.len();
    let mut lines = Vec::with_capacity(eligible_expenses.len());
    for expense in eligible_expenses {
        if !matches!(
            expense.line_kind.as_str(),
            "Standard" | "Mileage" | "PerDiem"
        ) {
            return Err(invalid_source());
        }
        let sheet = expense
            .sheet_id
            .and_then(|id| sheet_moves.get_key_value(&id));
        let posted_move_id = sheet
            .and_then(|(_, id)| *id)
            .filter(|id| posted.get(id) == Some(&true));
        lines.push(ExpenseReviewLine {
            expense_id: expense.id,
            sheet_id: sheet.map(|(id, _)| *id),
            posted_move_id,
            state: expense.state,
            amount_minor_units: to_minor_units(expense.total_amount, scale)?,
            missing_receipt: expense.line_kind == "Standard" && !expense.has_receipt,
            on_hold: expense.policy_hold || expense.fraud_hold,
        });
    }

    let report = build_report(lines, excluded, scale)?;
    let generated_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(ReportPreview::ExpensePostingReviewV1(ReportEnvelope {
        report_key: ReportKey::ExpensePostingReviewV1,
        schema_version: 1,
        scope: scope_for(&company, &window),
        generated_at: generated_at.clone(),
        generated_by: actor.into(),
        currency: ReportCurrency {
            currency_id: company.currency_id,
            minor_unit_scale: scale,
            currency_code,
        },
        source_watermark: source_watermark(
            &window,
            generated_at,
            vec![
                SourceRowCount {
                    source: "hr_expense",
                    rows: expense_count,
                },
                SourceRowCount {
                    source: "expense_sheet",
                    rows: sheet_moves.len(),
                },
                SourceRowCount {
                    source: "account_move",
                    rows: move_count,
                },
            ],
        ),
        caveats: CAVEATS.map(String::from).into(),
        watermark: WATERMARK.into(),
        report,
    }))
}

fn currency_details(
    rows: &[CurrencyRow],
    organization: u64,
    currency_id: u64,
) -> Result<(u8, Option<String>), ApiError> {
    if let [currency] = rows {
        if currency.id == currency_id
            && currency.organization_id == organization
            && currency.active
            && currency.decimal_places <= MAX_CURRENCY_SCALE
        {
            let code = currency
                .code
                .as_deref()
                .map(|raw| raw.trim().to_ascii_uppercase())
                .filter(|c| c.len() == 3 && c.chars().all(|ch| ch.is_ascii_alphabetic()));
            return Ok((currency.decimal_places, code));
        }
    }
    Err(ApiError::Unavailable(
        "Company currency precision is unavailable for this report".into(),
    ))
}

async fn read_related<T: DeserializeOwned>(
    client: &StdbClient,
    organization: u64,
    company: u64,
    source: &'static str,
    fields: &'static str,
    ids: &BTreeSet<u64>,
) -> Result<Vec<T>, ApiError> {
    const CHUNK_SIZE: usize = 64;
    let ids = ids.iter().copied().collect::<Vec<_>>();
    let mut found = Vec::new();
    for chunk in ids.chunks(CHUNK_SIZE) {
        let predicates = company_ids_equality_or_clause("id", chunk).map_err(ApiError::Internal)?;
        let mut rows = query_typed(
            client,
            source,
            format!(
                "SELECT {fields} FROM {source} WHERE organization_id = {organization} \
                 AND company_id = {company} AND ({predicates}) LIMIT {QUERY_LIMIT}"
            ),
        )
        .await?;
        found.append(&mut rows);
        if found.len() > ids.len() {
            return Err(invalid_source());
        }
    }
    Ok(found)
}

fn require_source_scope(
    id: u64,
    row_org: u64,
    row_company: u64,
    organization: u64,
    company: u64,
) -> Result<(), ApiError> {
    if id == 0 || row_org != organization || row_company != company {
        return Err(invalid_source());
    }
    Ok(())
}

fn invalid_source() -> ApiError {
    ApiError::Unavailable(
        "Expense posting evidence could not be verified within the company".into(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_current_company_currency_with_supported_precision_is_accepted() {
        let currency = |org, scale| CurrencyRow {
            id: 8,
            organization_id: org,
            active: true,
            decimal_places: scale,
            code: Some("eur".into()),
        };
        assert_eq!(
            currency_details(&[currency(2, 0)], 2, 8).unwrap(),
            (0, Some("EUR".into()))
        );
        assert_eq!(
            currency_details(&[currency(2, 3)], 2, 8).unwrap(),
            (3, Some("EUR".into()))
        );
        assert!(currency_details(&[currency(2, 7)], 2, 8).is_err());
        assert!(currency_details(&[currency(1, 3)], 2, 8).is_err());
        assert!(currency_details(&[currency(2, 3)], 2, 9).is_err());
        assert!(currency_details(&[], 2, 8).is_err());
    }
}
