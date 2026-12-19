//! Private reservation and receipt exchanged with the trusted Reports owner.
//! Neither type belongs in a browser proposal, model response or public row.

use lumiere_policy_core::symbolic::ManifestV2;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{
    binding::{bind, PrivateBinding},
    compiler::CompiledDesign,
    ExpensePostingReviewReportV1, ReportEnvelope,
};

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct RunBinding {
    pub organization_id: u64,
    pub company_id: u64,
    pub actor_identity: String,
    pub run_id: u64,
    pub manifest_sha256: String,
    pub request_sha256: String,
    pub observation: String,
    pub placement_generation: u64,
    pub authorization_revision: u64,
    pub privacy_revision: u64,
    pub expires_at_unix: i64,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Receipt {
    pub report_id: u64,
    pub observation_sha256: String,
    pub artifact_sha256: String,
}

pub(crate) fn digest_text(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl RunBinding {
    pub(crate) fn valid(&self) -> bool {
        self.organization_id != 0
            && self.company_id != 0
            && self.run_id != 0
            && self.placement_generation != 0
            && self.authorization_revision != 0
            && self.privacy_revision != 0
            && self.expires_at_unix > 0
            && digest_text(&self.actor_identity)
            && self.actor_identity.bytes().any(|b| b != b'0')
            && digest_text(&self.manifest_sha256)
            && digest_text(&self.request_sha256)
            && uuid::Uuid::parse_str(&self.observation).is_ok_and(|id| {
                id.get_version_num() == 4
                    && id.get_variant() == uuid::Variant::RFC4122
                    && id.to_string() == self.observation
            })
    }

    /// Opaque on the public report. Independently reconstructed by the
    /// registration reducer from the authenticated actor and reserved run.
    pub(crate) fn correlation_suffix(&self) -> String {
        let material = format!(
            "{}:{}:{}:{}:{}",
            self.organization_id,
            self.company_id,
            self.actor_identity,
            self.run_id,
            self.observation
        );
        hex::encode(
            Sha256::new()
                .chain_update(b"lumiere:private-expense-run:v1\0")
                .chain_update(material)
                .finalize(),
        )
    }

    pub(crate) fn bind<'a>(
        &self,
        manifest: &ManifestV2,
        source: &'a ReportEnvelope<ExpensePostingReviewReportV1>,
    ) -> Option<PrivateBinding<'a>> {
        if !self.valid()
            || source.scope.organization_id != self.organization_id
            || source.scope.company_id != self.company_id
            || source.generated_by != self.actor_identity
        {
            return None;
        }
        let layout = CompiledDesign::restore(manifest, &self.manifest_sha256).ok()?;
        bind(&layout, source).ok()
    }
}

/// Stored only in the protected sidecar. The observation commits to the
/// complete typed envelope, including its coverage and capped evidence.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Witness {
    pub run: RunBinding,
    pub manifest: ManifestV2,
    source_sha256: String,
}

impl Witness {
    pub(crate) fn new(
        run: &RunBinding,
        manifest: &ManifestV2,
        binding: &PrivateBinding<'_>,
    ) -> Option<Self> {
        let source = serde_json::to_vec(binding.source()).ok()?;
        Some(Self {
            run: run.clone(),
            manifest: manifest.clone(),
            source_sha256: hex::encode(Sha256::digest(source)),
        })
    }

    pub(crate) fn observation_digest(&self) -> Option<String> {
        if !self.run.valid()
            || !digest_text(&self.source_sha256)
            || self.manifest.content_hash().ok()? != self.run.manifest_sha256
        {
            return None;
        }
        let encoded = serde_json::to_vec(&(&self.run, &self.source_sha256)).ok()?;
        Some(hex::encode(
            Sha256::new()
                .chain_update(b"lumiere:private-expense-observation:v1\0")
                .chain_update(encoded)
                .finalize(),
        ))
    }
}
