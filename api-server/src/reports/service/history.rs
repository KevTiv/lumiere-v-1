//! Persisted report artifact lookup and generated-report history.
use super::source_queries::{query_company, query_typed};
use crate::error::ApiError;
use crate::reports::common::{
    GeneratedOwnerReportArtifactRow, GeneratedOwnerReportHistoryRow, ReportKey,
};
use stdb_auth::identity_sql_literal;
use stdb_client::StdbClient;

pub(crate) async fn report_artifact(
    client: &StdbClient,
    organization_id: u64,
    report_id: u64,
    actor: &str,
) -> Result<GeneratedOwnerReportArtifactRow, ApiError> {
    let owner = report_owner_predicate(actor)?;
    let sql = format!(
        "SELECT company_id, report_key, schema_version, renderer_version, artifact_key, output_hash, parameters_json \
         FROM generated_owner_report WHERE organization_id = {organization_id} AND id = {report_id} \
         AND ({owner}) LIMIT 1"
    );
    query_typed(client, "generated_owner_report", sql)
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| ApiError::NotFound("generated owner report not found".into()))
}

pub async fn report_history(
    client: &StdbClient,
    organization_id: u64,
    company_id: u64,
    actor: &str,
    preferred_report_id: Option<u64>,
) -> Result<Vec<GeneratedOwnerReportHistoryRow>, ApiError> {
    query_company(client, organization_id, company_id).await?;
    let owner = report_owner_predicate(actor)?;
    let select = format!(
        "SELECT id, company_id, report_key, schema_version, output_hash, renderer_version, document_id, \
         correlation_id, generated_at, parameters_json FROM generated_owner_report WHERE organization_id = {organization_id} \
         AND company_id = {company_id} AND ({owner})"
    );
    let mut rows: Vec<GeneratedOwnerReportHistoryRow> = query_typed(
        client,
        "generated_owner_report",
        format!("{select} LIMIT 100"),
    )
    .await?;
    if let Some(preferred) = preferred_report_id {
        if !rows.iter().any(|row| row.id == preferred) {
            rows.extend(
                query_typed::<GeneratedOwnerReportHistoryRow>(
                    client,
                    "generated_owner_report",
                    format!("{select} AND id = {preferred} LIMIT 1"),
                )
                .await?,
            );
        }
    }
    rows.sort_unstable_by_key(|row| {
        (
            Some(row.id) != preferred_report_id,
            std::cmp::Reverse(row.id),
        )
    });
    rows.truncate(100);
    for row in &mut rows {
        row.id_text = row.id.to_string();
    }
    Ok(rows)
}

fn report_owner_predicate(actor: &str) -> Result<String, ApiError> {
    let actor = identity_sql_literal(actor).map_err(ApiError::Internal)?;
    Ok(format!(
        "report_key != '{}' OR generated_by = {actor}",
        ReportKey::ExpensePostingReviewV1
    ))
}
