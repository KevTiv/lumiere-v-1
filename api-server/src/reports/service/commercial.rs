use chrono::{SecondsFormat, Utc};
use serde::Deserialize;
use serde_json::Value;
use stdb_client::StdbClient;

use crate::error::ApiError;

use crate::reports::{
    commercial::{
        monthly_owner, payment_fee_summary, purchase_spend, sales_by_product, AmountRow,
        ContactRow, LandedCostRow, MovementRow, PaymentTransactionRow, ProductRow,
    },
    common::{ReportEnvelope, ReportKey, SourceRowCount},
    daily_business_summary::{PaymentStatus, PurchaseState, SaleState},
    timezone::{day_window, month_window},
};

/// Commercial report preview source loading.
use super::{
    query_company, query_company_rows_by_id_column, query_report_currency, query_typed, scope_for,
    source_watermark, ReportPreview, StdbTimestamp, ValidatedPreviewRequest, PREVIEW_WATERMARK,
    QUERY_LIMIT,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
enum LandedCostState {
    Draft,
    Posted,
    Cancelled,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaleOrderIdQueryRow {
    id: u64,
    state: SaleState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PurchaseOrderIdQueryRow {
    id: u64,
    state: PurchaseState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LandedCostQueryRow {
    amount_total: f64,
    currency_id: u64,
    state: LandedCostState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PaymentTransactionQueryRow {
    id: u64,
    payment_account_id: u64,
    currency_id: u64,
    status: PaymentStatus,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaleOrderAmountQueryRow {
    amount_total: f64,
    currency_id: u64,
    state: SaleState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PurchaseOrderAmountQueryRow {
    amount_total: f64,
    currency_id: u64,
    state: PurchaseState,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StockMoveQueryRow {
    quantity_done: f64,
    price_unit: f64,
    state: String,
    date: Option<StdbTimestamp>,
}

pub(super) async fn commercial_products(
    client: &StdbClient,
    organization_id: u64,
) -> Result<Vec<ProductRow>, ApiError> {
    query_typed(client, "product_variant", format!("SELECT product_tmpl_id, name, display_name, default_code FROM product_variant WHERE organization_id = {organization_id} AND is_active = true LIMIT {QUERY_LIMIT}")).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PurchaseContactSource {
    id: u64,
    organization_id: u64,
    // Missing columns must not become deliberate shared/undeleted rows.
    #[serde(deserialize_with = "serde::Deserialize::deserialize")]
    company_id: Option<u64>,
    display_name: String,
    #[serde(deserialize_with = "serde::Deserialize::deserialize")]
    deleted_at: Option<Value>,
}

#[cfg(test)]
mod company_read_tests;

async fn purchase_contacts(
    client: &StdbClient,
    organization_id: u64,
    company_id: u64,
) -> Result<Vec<ContactRow>, ApiError> {
    // Bound the entire source before filtering decoded nullable columns.
    let rows: Vec<PurchaseContactSource> = query_typed(client, "contact", format!(
        "SELECT id, organization_id, company_id, display_name, deleted_at FROM contact WHERE organization_id = {organization_id} LIMIT {QUERY_LIMIT}"
    )).await?;
    let mut contacts = Vec::new();
    for row in rows {
        if row.organization_id != organization_id {
            return Err(ApiError::Internal(
                "purchase contact organization mismatch".into(),
            ));
        }
        if row.deleted_at.is_none() && row.company_id.is_none_or(|id| id == company_id) {
            contacts.push(ContactRow {
                id: row.id,
                display_name: row.display_name,
            });
        }
    }
    Ok(contacts)
}

pub(super) async fn preview_sales_by_product(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    request: ValidatedPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let company = query_company(client, organization_id, request.company_id).await?;
    let window = day_window(request.date, &request.timezone)?;
    let orders: Vec<SaleOrderIdQueryRow> = query_typed(
        client,
        "sale_order",
        format!(
            "SELECT id, state FROM sale_order WHERE organization_id = {organization_id} AND company_id = {} AND date_order >= '{}' AND date_order < '{}' LIMIT {QUERY_LIMIT}",
            company.id, window.start_sql, window.end_sql
        ),
    )
    .await?;
    let confirmed_order_ids: Vec<u64> = orders
        .into_iter()
        .filter(|row| matches!(row.state, SaleState::Sale | SaleState::Done))
        .map(|row| row.id)
        .collect();
    let lines = if confirmed_order_ids.is_empty() {
        vec![]
    } else {
        query_company_rows_by_id_column(
            client,
            organization_id,
            company.id,
            "sale_order_line",
            "product_id, product_template_id, product_uom_qty, price_subtotal, price_total, margin, currency_id, display_type",
            "order_id",
            &confirmed_order_ids,
        )
        .await?
    };
    let products = commercial_products(client, organization_id).await?;
    let currency = query_report_currency(client, organization_id, company.currency_id, 2).await;
    let generated_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(ReportPreview::SalesByProductV1(ReportEnvelope { report_key: ReportKey::SalesByProductV1, schema_version: 1, scope: scope_for(&company, &window), generated_at: generated_at.clone(), generated_by: identity_hex.into(), currency, source_watermark: source_watermark(&window, generated_at, vec![SourceRowCount { source: "sale_order_line", rows: lines.len() }, SourceRowCount { source: "product_variant", rows: products.len() }]), caveats: vec!["Only confirmed and completed sales-order lines in the selected local-day window are included.".into(), "Returns are represented only by negative order-line amounts; dedicated return orders are not yet joined.".into(), "Margin is the operational line margin, not a posted accounting margin.".into()], watermark: PREVIEW_WATERMARK.into(), report: sales_by_product(lines, products, company.currency_id) }))
}

pub(super) async fn preview_purchase_spend(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    request: ValidatedPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let company = query_company(client, organization_id, request.company_id).await?;
    let window = day_window(request.date, &request.timezone)?;
    let orders: Vec<PurchaseOrderIdQueryRow> = query_typed(
        client,
        "purchase_order",
        format!(
            "SELECT id, state FROM purchase_order WHERE organization_id = {organization_id} AND company_id = {} AND date_order >= '{}' AND date_order < '{}' LIMIT {QUERY_LIMIT}",
            company.id, window.start_sql, window.end_sql
        ),
    )
    .await?;
    let confirmed_order_ids: Vec<u64> = orders
        .into_iter()
        .filter(|row| matches!(row.state, PurchaseState::Purchase | PurchaseState::Done))
        .map(|row| row.id)
        .collect();
    let lines = if confirmed_order_ids.is_empty() {
        vec![]
    } else {
        query_company_rows_by_id_column(
            client,
            organization_id,
            company.id,
            "purchase_order_line",
            "product_id, product_template_id, partner_id, product_qty, price_total, currency_id, display_type",
            "order_id",
            &confirmed_order_ids,
        )
        .await?
    };
    let products = commercial_products(client, organization_id);
    let contacts = purchase_contacts(client, organization_id, company.id);
    let landed_cost_rows = query_typed::<LandedCostQueryRow>(
        client,
        "stock_landed_cost",
        format!(
            "SELECT amount_total, currency_id, state FROM stock_landed_cost WHERE organization_id = {organization_id} AND company_id = {} AND date >= '{}' AND date < '{}' LIMIT {QUERY_LIMIT}",
            company.id, window.start_sql, window.end_sql
        ),
    );
    let (products, contacts, landed_cost_rows) =
        tokio::try_join!(products, contacts, landed_cost_rows)?;
    let landed_costs: Vec<LandedCostRow> = landed_cost_rows
        .into_iter()
        .filter(|row| row.state == LandedCostState::Posted)
        .map(|row| LandedCostRow {
            amount_total: row.amount_total,
            currency_id: row.currency_id,
        })
        .collect();
    let currency = query_report_currency(client, organization_id, company.currency_id, 2).await;
    let generated_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(ReportPreview::PurchaseSpendV1(ReportEnvelope { report_key: ReportKey::PurchaseSpendV1, schema_version: 1, scope: scope_for(&company, &window), generated_at: generated_at.clone(), generated_by: identity_hex.into(), currency, source_watermark: source_watermark(&window, generated_at, vec![SourceRowCount { source: "purchase_order_line", rows: lines.len() }, SourceRowCount { source: "product_variant", rows: products.len() }, SourceRowCount { source: "contact", rows: contacts.len() }, SourceRowCount { source: "stock_landed_cost", rows: landed_costs.len() }]), caveats: vec!["Only confirmed and completed purchase-order lines in the selected local-day window are included.".into(), "Posted landed costs in the same window are included as a company total; allocation to individual purchase lines is not yet available.".into()], watermark: PREVIEW_WATERMARK.into(), report: purchase_spend(lines, products, contacts, landed_costs, company.currency_id) }))
}

pub(super) async fn preview_payment_fee_summary(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    request: ValidatedPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let company = query_company(client, organization_id, request.company_id).await?;
    let window = day_window(request.date, &request.timezone)?;
    let fees = query_typed(client, "payment_fee", format!("SELECT payment_transaction_id, bearer, amount, tax_amount, currency_id FROM payment_fee WHERE organization_id = {organization_id} AND company_id = {} AND created_at >= '{}' AND created_at < '{}' LIMIT {QUERY_LIMIT}", company.id, window.start_sql, window.end_sql));
    let transaction_rows = query_typed::<PaymentTransactionQueryRow>(
        client,
        "payment_transaction",
        format!(
            "SELECT id, payment_account_id, currency_id, status FROM payment_transaction WHERE organization_id = {organization_id} AND company_id = {} LIMIT {QUERY_LIMIT}",
            company.id
        ),
    );
    let accounts = query_typed(client, "payment_account", format!("SELECT id, name, provider_code FROM payment_account WHERE organization_id = {organization_id} AND company_id = {} LIMIT {QUERY_LIMIT}", company.id));
    let (fees, transaction_rows, accounts) = tokio::try_join!(fees, transaction_rows, accounts)?;
    let transactions: Vec<PaymentTransactionRow> = transaction_rows
        .into_iter()
        .filter(|row| row.status == PaymentStatus::Posted)
        .map(|row| PaymentTransactionRow {
            id: row.id,
            payment_account_id: row.payment_account_id,
            currency_id: row.currency_id,
        })
        .collect();
    let currency = query_report_currency(client, organization_id, company.currency_id, 2).await;
    let generated_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(ReportPreview::PaymentFeeSummaryV1(ReportEnvelope { report_key: ReportKey::PaymentFeeSummaryV1, schema_version: 1, scope: scope_for(&company, &window), generated_at: generated_at.clone(), generated_by: identity_hex.into(), currency, source_watermark: source_watermark(&window, generated_at, vec![SourceRowCount { source: "payment_fee", rows: fees.len() }, SourceRowCount { source: "payment_transaction", rows: transactions.len() }, SourceRowCount { source: "payment_account", rows: accounts.len() }]), caveats: vec!["Fees are linked only to posted payment transactions.".into(), "Fee rates and accounting-posting status require provider and journal extensions not yet modelled.".into()], watermark: PREVIEW_WATERMARK.into(), report: payment_fee_summary(fees, transactions, accounts, company.currency_id) }))
}

pub(super) async fn preview_monthly_owner(
    client: &StdbClient,
    organization_id: u64,
    identity_hex: &str,
    request: ValidatedPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let company = query_company(client, organization_id, request.company_id).await?;
    let window = month_window(request.date, &request.timezone)?;
    let sale_rows = query_typed::<SaleOrderAmountQueryRow>(
        client,
        "sale_order",
        format!(
            "SELECT amount_total, currency_id, state FROM sale_order WHERE organization_id = {organization_id} AND company_id = {} AND date_order >= '{}' AND date_order < '{}' LIMIT {QUERY_LIMIT}",
            company.id, window.start_sql, window.end_sql
        ),
    );
    let purchase_rows = query_typed::<PurchaseOrderAmountQueryRow>(
        client,
        "purchase_order",
        format!(
            "SELECT amount_total, currency_id, state FROM purchase_order WHERE organization_id = {organization_id} AND company_id = {} AND date_order >= '{}' AND date_order < '{}' LIMIT {QUERY_LIMIT}",
            company.id, window.start_sql, window.end_sql
        ),
    );
    let fees = query_typed(client, "payment_fee", format!("SELECT payment_transaction_id, bearer, amount, tax_amount, currency_id FROM payment_fee WHERE organization_id = {organization_id} AND company_id = {} AND created_at >= '{}' AND created_at < '{}' LIMIT {QUERY_LIMIT}", company.id, window.start_sql, window.end_sql));
    let move_rows = query_typed::<StockMoveQueryRow>(
        client,
        "stock_move",
        format!(
            "SELECT quantity_done, price_unit, state, date FROM stock_move WHERE organization_id = {organization_id} AND company_id = {} LIMIT {QUERY_LIMIT}",
            company.id
        ),
    );
    let (sale_rows, purchase_rows, fees, move_rows) =
        tokio::try_join!(sale_rows, purchase_rows, fees, move_rows)?;
    let sales: Vec<AmountRow> = sale_rows
        .into_iter()
        .filter(|row| matches!(row.state, SaleState::Sale | SaleState::Done))
        .map(|row| AmountRow {
            amount_total: row.amount_total,
            currency_id: row.currency_id,
        })
        .collect();
    let purchases: Vec<AmountRow> = purchase_rows
        .into_iter()
        .filter(|row| matches!(row.state, PurchaseState::Purchase | PurchaseState::Done))
        .map(|row| AmountRow {
            amount_total: row.amount_total,
            currency_id: row.currency_id,
        })
        .collect();
    let moves: Vec<MovementRow> = move_rows
        .into_iter()
        .filter(|row| {
            row.state.eq_ignore_ascii_case("done")
                && row.date.is_some_and(|date| {
                    date.is_between(window.window_start_utc, window.window_end_utc)
                })
        })
        .map(|row| MovementRow {
            quantity_done: row.quantity_done,
            price_unit: row.price_unit,
        })
        .collect();
    let currency = query_report_currency(client, organization_id, company.currency_id, 2).await;
    let generated_at = Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true);
    Ok(ReportPreview::MonthlyOwnerReportV1(ReportEnvelope { report_key: ReportKey::MonthlyOwnerReportV1, schema_version: 1, scope: scope_for(&company, &window), generated_at: generated_at.clone(), generated_by: identity_hex.into(), currency, source_watermark: source_watermark(&window, generated_at, vec![SourceRowCount { source: "sale_order", rows: sales.len() }, SourceRowCount { source: "purchase_order", rows: purchases.len() }, SourceRowCount { source: "payment_fee", rows: fees.len() }, SourceRowCount { source: "stock_move", rows: moves.len() }]), caveats: vec!["This is a month-to-date operational roll-up for the requested calendar month.".into(), "It composes authoritative operational sources directly; report-section approval and stored monthly schedules are still pending.".into(), "Sales and purchases are order totals, not posted ledger totals.".into()], watermark: PREVIEW_WATERMARK.into(), report: monthly_owner(sales, purchases, fees, moves, company.currency_id) }))
}
