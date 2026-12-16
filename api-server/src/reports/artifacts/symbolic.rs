//! The native provenance row is public. Keep dates, lineage and source
//! observations in the protected object store, separate from the public layout.
//! The private nonce prevents offline guesses of a low-entropy period.

use super::*;
use crate::reports::common::{ReportPreviewRequest, ReportScope};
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
        if private_digest.len() != 64
            || !private_digest
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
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
        let mut nonce = [0u8; 32];
        rand::rngs::OsRng
            .try_fill_bytes(&mut nonce)
            .map_err(|_| artifact_integrity_error())?;
        let bytes = serde_json::to_vec(&PrivateContext {
            nonce: hex::encode(nonce),
            scope: source.scope.clone(),
            queried_at: source.source_watermark.queried_at.clone(),
            parent_report_id: parent.map(|id| id.to_string()),
        })
        .map_err(|_| artifact_integrity_error())?;
        if bytes.len() > MAX_CONTEXT_BYTES {
            return Err(artifact_integrity_error());
        }
        let layout = Layout::monthly(hex::encode(Sha256::digest(&bytes)))?;
        Ok(Self {
            parameters: json!({"symbolic": layout}),
            bytes,
        })
    }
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
        (RENDERER, Some(layout)) if artifact.schema_version == 1 => {
            let saved: Layout =
                serde_json::from_value(layout.clone()).map_err(|_| artifact_integrity_error())?;
            let expected = Layout::monthly(saved.private_digest)?;
            if params != json!({"symbolic":expected}) {
                return Err(artifact_integrity_error());
            }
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
    verify_artifact_key(artifact, organization, actor)?;
    if !is_symbolic_report(artifact)? {
        return Err(artifact_integrity_error());
    }
    let bytes = read_artifact(store, &format!("{}.private.json", artifact.artifact_key))
        .await?
        .ok_or_else(artifact_integrity_error)?;
    let parameters = json!({"symbolic": Layout::monthly(hex::encode(Sha256::digest(&bytes)))? });
    if bytes.len() > MAX_CONTEXT_BYTES || parameters.to_string() != artifact.parameters_json {
        return Err(artifact_integrity_error());
    }
    let private: PrivateContext =
        serde_json::from_slice(&bytes).map_err(|_| artifact_integrity_error())?;
    if private.scope.organization_id != organization
        || private.scope.company_id != artifact.company_id
    {
        return Err(artifact_integrity_error());
    }
    Ok(ReportPreviewRequest {
        company_id: private.scope.company_id,
        date: private.scope.local_date,
        timezone: private.scope.timezone,
        scenario: None,
    })
}
