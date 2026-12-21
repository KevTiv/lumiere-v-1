//! The native provenance row is public. Keep dates, lineage and source
//! observations in the protected object store, separate from the public layout.
//! The private nonce prevents offline guesses of a low-entropy period.

use super::*;
use crate::{
    reports::{
        common::{ReportPreviewRequest, ReportScope},
        service::report_artifact,
        symbolic::program::{digest_text, Receipt, RunBinding, Witness},
    },
    trusted_context::TrustedOperationContext,
};
use lumiere_policy_core::symbolic::{DesignV1, RENDERER};
use rand::RngCore;
use serde::{Deserialize, Serialize};

const MAX_CONTEXT_BYTES: usize = 16_384;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Layout {
    design: DesignV1,
    design_digest: String,
    private_digest: String,
}

impl Layout {
    fn monthly(private_digest: String) -> Result<Self, ApiError> {
        if !digest_text(&private_digest) {
            return Err(artifact_integrity_error());
        }
        let design = crate::reports::symbolic::monthly_design()
            .and_then(|d| d.unbound_design())
            .map_err(|_| artifact_integrity_error())?;
        let design_digest = design.digest().map_err(|_| artifact_integrity_error())?;
        Ok(Self {
            design,
            design_digest,
            private_digest,
        })
    }
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct PrivateContext {
    nonce: String,
    scope: ReportScope,
    queried_at: String,
    parent_report_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    program: Option<Witness>,
}

pub(super) struct SymbolicSave {
    pub parameters: serde_json::Value,
    pub bytes: Vec<u8>,
}

impl SymbolicSave {
    pub(super) fn prepare(
        preview: &ReportPreview,
        organization: u64,
        parent: Option<u64>,
    ) -> Result<Self, ApiError> {
        let ReportPreview::ExpensePostingReviewV1(source) = preview else {
            return Err(artifact_integrity_error());
        };
        if parent == Some(0)
            || source.scope.organization_id != organization
            || crate::reports::symbolic::monthly_expense_review(source).is_none()
        {
            return Err(artifact_integrity_error());
        }
        Self::encode(
            source.scope.clone(),
            source.source_watermark.queried_at.clone(),
            parent,
            None,
        )
    }

    pub(super) fn encode(
        scope: ReportScope,
        queried_at: String,
        parent: Option<u64>,
        program: Option<Witness>,
    ) -> Result<Self, ApiError> {
        let is_program = program.is_some();
        let mut nonce = [0u8; 32];
        rand::rngs::OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| artifact_integrity_error())?;
        let bytes = serde_json::to_vec(&PrivateContext {
            nonce: hex::encode(nonce),
            scope,
            queried_at,
            parent_report_id: parent.map(|id| id.to_string()),
            program,
        })
        .map_err(|_| artifact_integrity_error())?;
        if bytes.len() > MAX_CONTEXT_BYTES {
            return Err(artifact_integrity_error());
        }
        let parameters = parameters(is_program, hex::encode(Sha256::digest(&bytes)))?;
        Ok(Self { parameters, bytes })
    }
}

// Unlike the built-in layout, the exact order of a reviewed program is
// private. The public row carries no run, period, design or observation ID.
fn parameters(program: bool, digest: String) -> Result<serde_json::Value, ApiError> {
    if program {
        if !digest_text(&digest) {
            return Err(artifact_integrity_error());
        }
        Ok(json!({"symbolic":{"kind":"work_program_v2","privateDigest":digest}}))
    } else {
        Ok(json!({"symbolic": Layout::monthly(digest)?}))
    }
}

/// Accept only the two exact, server-serialized metadata shapes. Equality of
/// the original JSON also prevents duplicate members from hiding a marker.
pub(crate) fn program_layout(raw: &str) -> Result<bool, ApiError> {
    let value: serde_json::Value =
        serde_json::from_str(raw).map_err(|_| artifact_integrity_error())?;
    let program = value["symbolic"]["kind"] == "work_program_v2";
    let digest = value["symbolic"]["privateDigest"]
        .as_str()
        .ok_or_else(artifact_integrity_error)?;
    if parameters(program, digest.to_owned())?.to_string() != raw {
        return Err(artifact_integrity_error());
    }
    Ok(program)
}

/// A missing or changed layout cannot silently rerun through the standard PDF path.
pub(crate) fn is_symbolic_report(
    artifact: &GeneratedOwnerReportArtifactRow,
) -> Result<bool, ApiError> {
    if artifact.report_key != ReportKey::ExpensePostingReviewV1.as_str() {
        return Ok(false);
    }
    let params: serde_json::Value =
        serde_json::from_str(&artifact.parameters_json).map_err(|_| artifact_integrity_error())?;
    match (artifact.renderer_version.as_str(), params.get("symbolic")) {
        (STANDARD_RENDERER, None) => Ok(false),
        (RENDERER, Some(_)) if artifact.schema_version == 1 => {
            program_layout(&artifact.parameters_json)?;
            Ok(true)
        }
        _ => Err(artifact_integrity_error()),
    }
}

// Bind exact saved scope, layout and rerun lineage to the private object key.
// The existing protected artifact namespace and legacy keys are unchanged.
pub(super) fn symbolic_scope(actor_scope: &str, parameters: &str) -> String {
    hex::encode(
        Sha256::new()
            .chain_update(b"lumiere:private-expense:v1\0")
            .chain_update(actor_scope)
            .chain_update(parameters)
            .finalize(),
    )
}

pub(crate) async fn symbolic_rerun_request(
    store: &ReportArtifactStoreConfig,
    artifact: &GeneratedOwnerReportArtifactRow,
    organization: u64,
    actor: &str,
) -> Result<ReportPreviewRequest, ApiError> {
    if program_layout(&artifact.parameters_json)? {
        // A new observation needs a new, actor-confirmed reservation.
        return Err(ApiError::Unprocessable(
            "Review and confirm this design again in Reports".into(),
        ));
    }
    let private = read_context(store, artifact, organization, actor).await?;
    Ok(ReportPreviewRequest {
        company_id: private.scope.company_id,
        date: private.scope.local_date,
        timezone: private.scope.timezone,
        scenario: None,
    })
}

async fn read_context(
    store: &ReportArtifactStoreConfig,
    artifact: &GeneratedOwnerReportArtifactRow,
    organization: u64,
    actor: &str,
) -> Result<PrivateContext, ApiError> {
    verify_artifact_key(artifact, organization, actor)?;
    if !is_symbolic_report(artifact)? {
        return Err(artifact_integrity_error());
    }
    let bytes = read_artifact(store, &format!("{}.private.json", artifact.artifact_key))
        .await?
        .ok_or_else(artifact_integrity_error)?;
    let program = program_layout(&artifact.parameters_json)?;
    if bytes.len() > MAX_CONTEXT_BYTES
        || parameters(program, hex::encode(Sha256::digest(&bytes)))?.to_string()
            != artifact.parameters_json
    {
        return Err(artifact_integrity_error());
    }
    let private: PrivateContext =
        serde_json::from_slice(&bytes).map_err(|_| artifact_integrity_error())?;
    if private.scope.organization_id != organization
        || private.scope.company_id != artifact.company_id
        || program != private.program.is_some()
        || !digest_text(&private.nonce)
        || chrono::DateTime::parse_from_rfc3339(&private.queried_at).is_err()
    {
        return Err(artifact_integrity_error());
    }
    Ok(private)
}

/// The immutable row is staged here. Native run registration owns the
/// completion decision. A staged row alone is insufficient to reopen a PDF.
pub(crate) async fn record_work_program(
    state: &AppState,
    context: &TrustedOperationContext,
    preview: &ReportPreview,
    pdf: &[u8],
    witness: Witness,
) -> Result<Receipt, ApiError> {
    let ReportPreview::ExpensePostingReviewV1(source) = preview else {
        return Err(artifact_integrity_error());
    };
    if source.generated_by != context.actor_identity()
        || source.scope.organization_id != context.organization_id()
        || witness.run.actor_identity != source.generated_by
        || witness.run.organization_id != source.scope.organization_id
        || witness.run.company_id != source.scope.company_id
    {
        return Err(artifact_integrity_error());
    }
    context.require_company_scope(&[source.scope.company_id])?;
    let suffix = witness.run.correlation_suffix();
    let observation_sha256 = witness
        .observation_digest()
        .ok_or_else(artifact_integrity_error)?;
    let layout = SymbolicSave::encode(
        source.scope.clone(),
        source.source_watermark.queried_at.clone(),
        None,
        Some(witness),
    )?;
    let recorded = record_report(
        state,
        context.client(),
        context.organization_id(),
        preview,
        pdf,
        Some(&suffix),
        Some(layout),
    )
    .await?;
    Ok(Receipt {
        report_id: recorded.id,
        observation_sha256,
        artifact_sha256: hex::encode(Sha256::digest(pdf)),
    })
}

#[allow(dead_code)]
#[derive(Debug, Clone)]
pub(crate) struct VerifiedSymbolicPair {
    pub pdf_bytes: Vec<u8>,
    pub scope: ReportScope,
    pub is_work_program: bool,
}

/// Verify both the PDF object (hash + scoped key binding) and its paired
/// `.private.json` sidecar (SHA-256 digest + exact `parameters_json` match +
/// scope/run/witness integrity). Fails closed if either object is missing,
/// truncated, corrupted, or substituted.
pub(crate) async fn verify_symbolic_artifact_pair(
    store: &ReportArtifactStoreConfig,
    artifact: &GeneratedOwnerReportArtifactRow,
    organization: u64,
    actor: &str,
    expected_program: Option<(&RunBinding, &Receipt)>,
) -> Result<VerifiedSymbolicPair, ApiError> {
    let private = read_context(store, artifact, organization, actor).await?;
    let is_work_program = program_layout(&artifact.parameters_json)?;
    if is_work_program {
        let witness = private
            .program
            .as_ref()
            .ok_or_else(artifact_integrity_error)?;
        if !witness.run.valid()
            || witness.run.organization_id != organization
            || witness.run.company_id != artifact.company_id
            || witness.run.actor_identity != actor
            || witness.observation_digest().is_none()
        {
            return Err(artifact_integrity_error());
        }
        if let Some((expected_run, expected_receipt)) = expected_program {
            if expected_receipt.report_id == 0
                || !digest_text(&expected_receipt.artifact_sha256)
                || !digest_text(&expected_receipt.observation_sha256)
                || artifact.output_hash != format!("sha256:{}", expected_receipt.artifact_sha256)
                || &witness.run != expected_run
                || witness.observation_digest().as_deref()
                    != Some(expected_receipt.observation_sha256.as_str())
            {
                return Err(artifact_integrity_error());
            }
        }
    } else if expected_program.is_some() {
        return Err(artifact_integrity_error());
    }
    let pdf_bytes = read_artifact(store, &artifact.artifact_key)
        .await?
        .ok_or_else(artifact_integrity_error)?;
    if pdf_bytes.is_empty() {
        return Err(artifact_integrity_error());
    }
    verify_artifact_bytes(artifact, &pdf_bytes)?;
    Ok(VerifiedSymbolicPair {
        pdf_bytes,
        scope: private.scope,
        is_work_program,
    })
}

/// Verify both objects under an exact authenticated principal. Never infer
/// success from a matching PDF hash alone, or rerun a missing observation.
pub(crate) async fn read_work_program(
    state: &AppState,
    context: &TrustedOperationContext,
    run: &RunBinding,
    receipt: &Receipt,
) -> Result<Vec<u8>, ApiError> {
    if run.organization_id != context.organization_id()
        || run.actor_identity != context.actor_identity()
        || receipt.report_id == 0
        || !digest_text(&receipt.artifact_sha256)
        || !digest_text(&receipt.observation_sha256)
    {
        return Err(artifact_integrity_error());
    }
    context.require_company_scope(&[run.company_id])?;
    let artifact = report_artifact(
        context.client(),
        context.organization_id(),
        receipt.report_id,
        context.actor_identity(),
    )
    .await?;
    if artifact.company_id != run.company_id {
        return Err(artifact_integrity_error());
    }
    let store = &state.config.report_artifact_store;
    let verified = verify_symbolic_artifact_pair(
        store,
        &artifact,
        run.organization_id,
        &run.actor_identity,
        Some((run, receipt)),
    )
    .await?;
    Ok(verified.pdf_bytes)
}
