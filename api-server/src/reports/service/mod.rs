//! Typed preview dispatch and report service façade.
use chrono::NaiveDate;
use serde::{Deserialize, Serialize};
use stdb_client::StdbClient;

use crate::error::ApiError;

use super::{
    catalog::{catalog_entry, ReportAvailability},
    commercial::{
        MonthlyOwnerReportV1, PaymentFeeSummaryReportV1, PurchaseSpendReportV1,
        SalesByProductReportV1,
    },
    common::{ReportEnvelope, ReportKey, ReportPreviewRequest},
    daily_business_summary::DailyBusinessSummaryReportV1,
    expense_posting::ExpensePostingReviewReportV1,
    financial_position::CashMobileMoneyReportV1,
    low_stock::LowStockReportV1,
    margin_supply::MarginSupplyOutlookReportV1,
    open_balances::{CustomerBalancesReportV1, SupplierPayablesReportV1},
    stock_movement::StockMovementReportV1,
};

const MAX_ROWS_PER_SOURCE: usize = 1_000;
const QUERY_LIMIT: usize = MAX_ROWS_PER_SOURCE + 1;
const PREVIEW_WATERMARK: &str = "PREVIEW — NOT AN ACCOUNTING STATEMENT";

mod commercial;
mod daily_summary;
mod expense_posting;
mod financial;
mod history;
mod inventory;
mod margin_supply;
mod source_queries;

use self::commercial::{
    preview_monthly_owner, preview_payment_fee_summary, preview_purchase_spend,
    preview_sales_by_product,
};
use self::daily_summary::preview_daily_business_summary;
use self::expense_posting::preview_expense_posting_review;
use self::financial::{preview_cash_mobile_money, preview_open_balances};
use self::inventory::{preview_low_stock, preview_stock_movement};
use self::margin_supply::preview_margin_supply_outlook;

pub(crate) use self::history::report_artifact;
pub use self::history::report_history;
use self::source_queries::{
    query_company, query_company_rows_by_id_column, query_report_currency, query_typed, scope_for,
    source_watermark, validate_request, StdbTimestamp,
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompanyRow {
    id: u64,
    organization_id: u64,
    name: String,
    currency_id: u64,
    deleted_at: Option<serde_json::Value>,
}

#[derive(Debug)]
struct ValidatedPreviewRequest {
    company_id: u64,
    date: NaiveDate,
    timezone: String,
    scenario: crate::reports::common::MarginSupplyScenario,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum ReportPreview {
    DailyBusinessSummaryV1(ReportEnvelope<DailyBusinessSummaryReportV1>),
    CashMobileMoneyV1(ReportEnvelope<CashMobileMoneyReportV1>),
    CustomerBalancesV1(ReportEnvelope<CustomerBalancesReportV1>),
    SupplierPayablesV1(ReportEnvelope<SupplierPayablesReportV1>),
    LowStockV1(ReportEnvelope<LowStockReportV1>),
    StockMovementV1(ReportEnvelope<StockMovementReportV1>),
    SalesByProductV1(ReportEnvelope<SalesByProductReportV1>),
    PurchaseSpendV1(ReportEnvelope<PurchaseSpendReportV1>),
    PaymentFeeSummaryV1(ReportEnvelope<PaymentFeeSummaryReportV1>),
    MonthlyOwnerReportV1(ReportEnvelope<MonthlyOwnerReportV1>),
    MarginSupplyOutlookV1(ReportEnvelope<MarginSupplyOutlookReportV1>),
    ExpensePostingReviewV1(ReportEnvelope<ExpensePostingReviewReportV1>),
}

pub async fn preview_report(
    client: &StdbClient,
    report_key: ReportKey,
    organization_id: u64,
    identity_hex: &str,
    request: ReportPreviewRequest,
) -> Result<ReportPreview, ApiError> {
    let entry = catalog_entry(report_key);
    if entry.availability != ReportAvailability::Preview {
        return Err(ApiError::Unprocessable(format!(
            "Report '{report_key}' is catalogued but preview is not available yet"
        )));
    }
    if report_key != ReportKey::MarginSupplyOutlookV1 && request.scenario.is_some() {
        return Err(ApiError::Unprocessable(
            "scenario is only accepted for margin_supply_outlook_v1".into(),
        ));
    }

    let request = validate_request(request)?;
    match report_key {
        ReportKey::DailyBusinessSummaryV1 => {
            preview_daily_business_summary(client, organization_id, identity_hex, request).await
        }
        ReportKey::CashMobileMoneyV1 => {
            preview_cash_mobile_money(client, organization_id, identity_hex, request).await
        }
        ReportKey::CustomerBalancesV1 => {
            preview_open_balances(
                client,
                organization_id,
                identity_hex,
                request,
                "OutInvoice",
                ReportKey::CustomerBalancesV1,
            )
            .await
        }
        ReportKey::SupplierPayablesV1 => {
            preview_open_balances(
                client,
                organization_id,
                identity_hex,
                request,
                "InInvoice",
                ReportKey::SupplierPayablesV1,
            )
            .await
        }
        ReportKey::LowStockV1 => {
            preview_low_stock(client, organization_id, identity_hex, request).await
        }
        ReportKey::StockMovementV1 => {
            preview_stock_movement(client, organization_id, identity_hex, request).await
        }
        ReportKey::SalesByProductV1 => {
            preview_sales_by_product(client, organization_id, identity_hex, request).await
        }
        ReportKey::PurchaseSpendV1 => {
            preview_purchase_spend(client, organization_id, identity_hex, request).await
        }
        ReportKey::PaymentFeeSummaryV1 => {
            preview_payment_fee_summary(client, organization_id, identity_hex, request).await
        }
        ReportKey::MonthlyOwnerReportV1 => {
            preview_monthly_owner(client, organization_id, identity_hex, request).await
        }
        ReportKey::MarginSupplyOutlookV1 => {
            preview_margin_supply_outlook(client, organization_id, identity_hex, request).await
        }
        ReportKey::ExpensePostingReviewV1 => {
            let client = client
                .with_query_limits(QUERY_LIMIT, 512 * 1024)
                .map_err(ApiError::internal)?;
            preview_expense_posting_review(&client, organization_id, identity_hex, request).await
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_request_rejects_extra_scope_and_invalid_values() {
        let extra_scope = serde_json::from_value::<ReportPreviewRequest>(serde_json::json!({
            "organizationId": 9,
            "companyId": 1,
            "date": "2026-07-10",
            "timezone": "Africa/Nairobi"
        }));
        assert!(extra_scope.is_err());

        let invalid = validate_request(ReportPreviewRequest {
            company_id: 1,
            date: "07/10/2026".into(),
            timezone: "Africa/Nairobi' OR 1=1".into(),
            scenario: None,
        });
        assert!(invalid.is_err());
    }

    #[test]
    fn preview_request_accepts_named_timezone_as_recorded_scope() {
        let request = validate_request(ReportPreviewRequest {
            company_id: 7,
            date: "2026-07-10".into(),
            timezone: "Africa/Nairobi".into(),
            scenario: None,
        })
        .expect("valid request");

        assert_eq!(request.company_id, 7);
        assert_eq!(request.date.to_string(), "2026-07-10");
        assert_eq!(request.timezone, "Africa/Nairobi");
    }

    #[test]
    fn preview_request_rejects_invalid_iana_timezone() {
        let invalid = validate_request(ReportPreviewRequest {
            company_id: 1,
            date: "2026-07-10".into(),
            timezone: "Not/A_Real_Zone".into(),
            scenario: None,
        });
        assert!(invalid.is_err());
    }

    #[test]
    fn preview_request_validates_margin_supply_scenario_bounds() {
        let invalid = validate_request(ReportPreviewRequest {
            company_id: 1,
            date: "2026-07-10".into(),
            timezone: "UTC".into(),
            scenario: Some(crate::reports::common::MarginSupplyScenario {
                input_cost_change_pct: f64::NAN,
                demand_change_pct: 0.0,
                lead_time_change_days: 0,
                target_margin_pct: 25.0,
                provenance: None,
            }),
        });
        assert!(invalid.is_err());
    }

    #[test]
    fn preview_request_preserves_valid_controlled_csv_provenance() {
        use crate::reports::common::{
            MarginSupplyScenario, MarginSupplyScenarioProvenance, MarginSupplyScenarioSource,
        };

        let request = validate_request(ReportPreviewRequest {
            company_id: 1,
            date: "2026-07-10".into(),
            timezone: "UTC".into(),
            scenario: Some(MarginSupplyScenario {
                input_cost_change_pct: 12.0,
                demand_change_pct: -5.0,
                lead_time_change_days: 2,
                target_margin_pct: 30.0,
                provenance: Some(MarginSupplyScenarioProvenance {
                    source: MarginSupplyScenarioSource::ControlledCsv,
                    file_name: Some("october-shock.csv".into()),
                    imported_at: Some("2026-10-18T12:00:00Z".into()),
                    row_number: Some(2),
                }),
            }),
        })
        .expect("valid controlled CSV scenario");

        assert_eq!(
            request.scenario.provenance.expect("provenance").file_name,
            Some("october-shock.csv".into())
        );
    }

    #[test]
    fn preview_request_rejects_csv_fields_on_manual_provenance() {
        use crate::reports::common::{
            MarginSupplyScenario, MarginSupplyScenarioProvenance, MarginSupplyScenarioSource,
        };

        let invalid = validate_request(ReportPreviewRequest {
            company_id: 1,
            date: "2026-07-10".into(),
            timezone: "UTC".into(),
            scenario: Some(MarginSupplyScenario {
                provenance: Some(MarginSupplyScenarioProvenance {
                    source: MarginSupplyScenarioSource::Manual,
                    file_name: Some("should-not-be-accepted.csv".into()),
                    imported_at: None,
                    row_number: None,
                }),
                ..MarginSupplyScenario::default()
            }),
        });

        assert!(invalid.is_err());
    }
}
