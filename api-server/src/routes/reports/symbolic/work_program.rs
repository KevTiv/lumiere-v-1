//! Execute a confirmed reservation. A saved Reports row only becomes a
//! releasable result when the native owner commits its matching receipt.

use axum::response::Response;
use chrono::Utc;
use futures_util::{stream, StreamExt};
use lumiere_policy_core::symbolic::{ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH, RENDERER};

use super::super::{
    proposals::{completed_receipt, ReportWriter},
    ProtectedReportAdmission, EXPENSE_REPORT,
};
use super::download_response;
use crate::reports::symbolic::program::{Receipt, RunBinding};
use crate::{
    error::ApiError,
    reports::{
        artifacts::{read_work_program, record_work_program},
        auth::ReportAccess,
        common::{GeneratedOwnerReportHistoryRow, ReportPreviewRequest},
        render::render_symbolic_pdf,
        service::ReportPreview,
        symbolic::program::Witness,
    },
    session::ApiSession,
    state::AppState,
};

fn denied() -> ApiError {
    ApiError::Forbidden("The confirmed report is unavailable for this account".into())
}

fn unavailable() -> ApiError {
    ApiError::Unavailable("The monthly expense review could not be verified".into())
}

fn current(admission: &ProtectedReportAdmission, run: &RunBinding) -> Result<(), ApiError> {
    if !run.valid()
        || run.actor_identity != admission.context.actor_identity()
        || run.organization_id != admission.context.organization_id()
        || run.company_id != admission.company
        || run.privacy_revision != admission.revision
        || run.placement_generation != admission.context.placement_generation()?.get()
    {
        return Err(denied());
    }
    Ok(())
}

/// Only invoked after the native, single-use claim. Pin the exact source
/// before rendering and verify both stored objects before proposing completion.
pub(in crate::routes::reports) async fn render(
    state: &AppState,
    session: &mut ApiSession,
    request: ReportPreviewRequest,
    manifest: &ManifestV2,
    run: &RunBinding,
    writer: &ReportWriter<'_>,
) -> Result<Receipt, ApiError> {
    if request.company_id != run.company_id
        || request.scenario.is_some()
        || manifest.graph_hash != GRAPH_HASH
        || manifest.application_contract != APPLICATION_CONTRACT
        || manifest.content_hash().map_err(|_| denied())? != run.manifest_sha256
    {
        return Err(denied());
    }
    let admission =
        ProtectedReportAdmission::for_expense(state, session, run.company_id, ReportAccess::Export)
            .await?;
    current(&admission, run)?;
    let live = || {
        if Utc::now().timestamp() >= run.expires_at_unix {
            return Err(denied());
        }
        Ok(())
    };
    live()?;
    let preview = admission.preview(state, session, request).await?;
    let ReportPreview::ExpensePostingReviewV1(source) = &preview else {
        return Err(unavailable());
    };
    let binding = run.bind(manifest, source).ok_or_else(unavailable)?;
    let witness = Witness::new(run, manifest, &binding).ok_or_else(unavailable)?;
    let observation = witness.observation_digest().ok_or_else(unavailable)?;
    writer.pin_observation(run, &observation).await?;
    admission.recheck(state, session).await?;
    live()?;
    let bytes = render_symbolic_pdf(state, &binding)
        .await
        .map_err(|_| unavailable())?;
    if !bytes.starts_with(b"%PDF-") {
        return Err(unavailable());
    }
    let principal = admission.recheck(state, session).await?;
    live()?;
    let receipt = record_work_program(state, &principal, &preview, &bytes, witness).await?;
    let principal = admission.recheck(state, session).await?;
    read_work_program(state, &principal, run, &receipt).await?;
    admission.recheck(state, session).await?;
    live()?;
    Ok(receipt)
}

async fn verified_bytes(
    state: &AppState,
    session: &mut ApiSession,
    run: &RunBinding,
    receipt: &Receipt,
) -> Result<Vec<u8>, ApiError> {
    let admission =
        ProtectedReportAdmission::for_expense(state, session, run.company_id, ReportAccess::Export)
            .await?;
    current(&admission, run)?;
    let bytes = read_work_program(state, &admission.context, run, receipt).await?;
    let (active, committed) =
        completed_receipt(state, session, run.company_id, receipt.report_id).await?;
    if &active != run || &committed != receipt {
        return Err(denied());
    }
    admission.recheck(state, session).await?;
    Ok(bytes)
}

pub(in crate::routes::reports) async fn verify(
    state: &AppState,
    session: &mut ApiSession,
    run: &RunBinding,
    receipt: &Receipt,
) -> Result<(), ApiError> {
    verified_bytes(state, session, run, receipt).await.map(drop)
}

pub(in crate::routes::reports) async fn download(
    state: &AppState,
    session: &mut ApiSession,
    run: &RunBinding,
    receipt: &Receipt,
) -> Result<Response, ApiError> {
    let bytes = verified_bytes(state, session, run, receipt).await?;
    Ok(download_response(bytes, receipt.report_id))
}

pub(in crate::routes::reports) async fn reopen(
    state: &AppState,
    session: &mut ApiSession,
    company: u64,
    report_id: u64,
) -> Result<Response, ApiError> {
    let (run, receipt) = completed_receipt(state, session, company, report_id).await?;
    if run.company_id != company || receipt.report_id != report_id {
        return Err(denied());
    }
    download(state, session, &run, &receipt).await
}

/// Preserve the existing order and skip uncommitted, malformed or revoked
/// program rows. Ordinary history entries need no additional callback.
pub(in crate::routes::reports) async fn filter_history(
    state: &AppState,
    session: &ApiSession,
    admission: &ProtectedReportAdmission,
    rows: &mut Vec<GeneratedOwnerReportHistoryRow>,
) {
    // Share one native transport deadline across the page, including queues.
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
    *rows = stream::iter(std::mem::take(rows))
        .map(|mut row| async move {
            if row.report_key != EXPENSE_REPORT.as_str() || row.renderer_version != RENDERER {
                return Some(row);
            }
            if row.program_layout? {
                let completion = completed_receipt(state, session, row.company_id, row.id);
                let (run, receipt) = tokio::time::timeout_at(deadline, completion)
                    .await
                    .ok()?
                    .ok()?;
                current(admission, &run).ok()?;
                if receipt.report_id != row.id
                    || run.company_id != row.company_id
                    || row.output_hash.strip_prefix("sha256:")
                        != Some(receipt.artifact_sha256.as_str())
                {
                    return None;
                }
                row.requires_confirmation = Some(true);
            }
            Some(row)
        })
        .buffered(4)
        .filter_map(std::future::ready)
        .collect()
        .await;
}
