use super::*;
use crate::{
    analytics::reports::{generated_owner_report, GeneratedOwnerReport},
    documents::documents::{document, document_version},
};
use lumiere_policy_core::symbolic::{OPERATION, RENDERER};
use state::{digest, hash};

/// This validates native provenance, never substitutes for the Reports owner's
/// independent byte-for-byte readback of its private context and PDF.
pub(super) fn check_report(
    ctx: &ReducerContext,
    row: &AiSymbolicRun,
    id: u64,
    artifact: &str,
) -> Result<(), String> {
    let report = ctx
        .db
        .generated_owner_report()
        .id()
        .find(id)
        .ok_or(DENIED)?;
    verify_metadata(row, &report, artifact)?;
    let document = ctx
        .db
        .document()
        .id()
        .find(report.document_id)
        .ok_or(DENIED)?;
    let version = ctx
        .db
        .document_version()
        .id()
        .find(document.current_version_id.ok_or(DENIED)?)
        .ok_or(DENIED)?;
    let url = format!("report-artifact://{}", report.artifact_key);
    if document.organization_id != row.organization_id
        || document.company_id != Some(row.company_id)
        || document.owner_id != row.owner_identity
        || document.is_deleted
        || !document.is_locked
        || document.is_shared
        || document.share_link.is_some()
        || document.access_token.is_some()
        || document.res_model.as_deref() != Some("generated_owner_report")
        || document.res_id != Some(id)
        || document.file_size == 0
        || document.mimetype != "application/pdf"
        || document.checksum.as_ref() != Some(&report.output_hash)
        || document.url.as_ref() != Some(&url)
        || version.organization_id != row.organization_id
        || version.document_id != document.id
        || version.created_by != row.owner_identity
        || !version.is_current
        || version.version_number != 1
        || version.url != url
        || version.checksum.as_ref() != Some(&report.output_hash)
        || version.file_size != document.file_size
        || version.mimetype != "application/pdf"
    {
        return Err(DENIED.into());
    }
    Ok(())
}

pub(super) fn verify_metadata(
    row: &AiSymbolicRun,
    report: &GeneratedOwnerReport,
    artifact: &str,
) -> Result<(), String> {
    if report.organization_id != row.organization_id
        || report.company_id != row.company_id
        || report.generated_by != row.owner_identity
        || report.generated_at < row.created_at
        || report.report_key != OPERATION
        || report.renderer_version != RENDERER
        || report.schema_version != 1
        || report.parameters_json.len() > 256
        || !hash(artifact)
        || report.output_hash != format!("sha256:{artifact}")
        || report.source_watermark_json != r#"{"sourceRows":[]}"#
    {
        return Err(DENIED.into());
    }
    let params: serde_json::Value =
        serde_json::from_str(&report.parameters_json).map_err(|_| DENIED)?;
    let private = params["symbolic"]["privateDigest"].as_str().ok_or(DENIED)?;
    if !hash(private)
        || report.parameters_json
            != json!({
                "symbolic":{"kind":"work_program_v2","privateDigest":private}
            })
            .to_string()
    {
        return Err(DENIED.into());
    }
    let actor = row.owner_identity.to_hex();
    let org = row.organization_id;
    let company = row.company_id;
    let actor_scope = digest(format!("{OPERATION}:{org}:{company}:0x{actor}"));
    let scope = digest(format!(
        "lumiere:private-expense:v1\0{actor_scope}{}",
        report.parameters_json
    ));
    let suffix = digest(format!(
        "lumiere:private-expense-run:v1\0{org}:{company}:{actor}:{}:{}",
        row.run_id, row.observation
    ));
    if report.correlation_id != format!("owner-report:{OPERATION}:{scope}:{suffix}")
        || report.artifact_key != format!("expense-review-{scope}-{artifact}.pdf")
    {
        return Err(DENIED.into());
    }
    Ok(())
}
