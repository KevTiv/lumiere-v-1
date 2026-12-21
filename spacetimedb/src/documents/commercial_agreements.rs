//! Commercial agreements lifecycle domain engine (AGR-01 & AGR-02).
//!
//! Scope: Commercial agreements ONLY (customers, suppliers, partners, sales orders,
//! purchase orders, subscriptions, and proposals). Excludes statutory/regulatory filings.
//!
//! Storage contract: Serializes deterministically into existing `Document.metadata`
//! (`"commercialAgreement"`) and `DocumentSignatureRequest.metadata`
//! (`"commercialAgreementCallback"`) so zero SpacetimeDB table or reducer schema drift
//! occurs on `lumiere-contracts-rust`.

use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

/// Reserved metadata key inside `Document.metadata`.
pub const COMMERCIAL_AGREEMENT_METADATA_KEY: &str = "commercialAgreement";

/// Reserved metadata key inside `DocumentSignatureRequest.metadata`.
pub const ESIGN_CALLBACK_METADATA_KEY: &str = "commercialAgreementCallback";

/// Domain errors for commercial agreement lifecycle operations.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AgreementError {
    /// Input validation failure.
    Validation(String),
    /// Actor belongs to a different company than the agreement.
    CrossCompanyActorRejected { expected: u64, actual: u64 },
    /// Actor belongs to a different organization than the agreement.
    CrossOrganizationRejected { expected: u64, actual: u64 },
    /// Author or requester attempted to approve their own agreement revision.
    SelfApprovalForbidden { actor: String },
    /// State transition is not permitted from the current lifecycle state.
    InvalidStateTransition {
        from: AgreementState,
        action: &'static str,
    },
    /// Referenced revision number does not exist.
    RevisionNotFound { revision_number: u32 },
    /// Agreement requires a currently valid independent approval before signing or activation.
    ApprovalRequired(String),
    /// Signed copy references a different revision than the currently approved revision.
    SignedCopyRevisionMismatch { expected: u32, actual: u32 },
    /// Signed copy base content hash does not match the approved revision content hash.
    SignedCopyContentMismatch { expected: String, actual: String },
    /// Signed copy is missing one or more required signatures.
    MissingRequiredSignatures { missing: Vec<String> },
    /// E-sign connector is disabled or unavailable; manual signed-copy upload remains available.
    ConnectorUnavailable { provider: String, reason: String },
    /// Callback references an envelope not dispatched for this agreement.
    EnvelopeMismatch { expected: String, actual: String },
    /// Duplicate e-sign envelope dispatch attempt.
    DuplicateEnvelope { envelope_id: String },
    /// Referenced commitment was not found.
    CommitmentNotFound { commitment_id: String },
    /// Referenced date string could not be parsed as YYYY-MM-DD.
    InvalidDate { field: String, value: String },
}

impl fmt::Display for AgreementError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Validation(msg) => write!(f, "{msg}"),
            Self::CrossCompanyActorRejected { expected, actual } => write!(
                f,
                "cross-company actor rejected: expected company {expected}, got {actual}"
            ),
            Self::CrossOrganizationRejected { expected, actual } => write!(
                f,
                "cross-organization operation rejected: expected organization {expected}, got {actual}"
            ),
            Self::SelfApprovalForbidden { actor } => write!(
                f,
                "independent approval required: requester or author '{actor}' cannot self-approve"
            ),
            Self::InvalidStateTransition { from, action } => write!(
                f,
                "cannot perform '{action}' while agreement is in state '{from}'"
            ),
            Self::RevisionNotFound { revision_number } => {
                write!(f, "agreement revision {revision_number} not found")
            }
            Self::ApprovalRequired(reason) => write!(f, "valid independent approval required: {reason}"),
            Self::SignedCopyRevisionMismatch { expected, actual } => write!(
                f,
                "signed copy revision mismatch: expected approved revision {expected}, got {actual}"
            ),
            Self::SignedCopyContentMismatch { expected, actual } => write!(
                f,
                "signed copy content hash mismatch: expected '{expected}', got '{actual}'"
            ),
            Self::MissingRequiredSignatures { missing } => write!(
                f,
                "activation blocked: missing required signatures from {}",
                missing.join(", ")
            ),
            Self::ConnectorUnavailable { provider, reason } => write!(
                f,
                "e-sign connector '{provider}' unavailable ({reason}); use manual signed-copy upload"
            ),
            Self::EnvelopeMismatch { expected, actual } => write!(
                f,
                "e-sign callback envelope mismatch: expected '{expected}', got '{actual}'"
            ),
            Self::DuplicateEnvelope { envelope_id } => {
                write!(f, "e-sign envelope '{envelope_id}' is already registered")
            }
            Self::CommitmentNotFound { commitment_id } => {
                write!(f, "agreement commitment '{commitment_id}' not found")
            }
            Self::InvalidDate { field, value } => {
                write!(f, "invalid date for '{field}': expected YYYY-MM-DD, got '{value}'")
            }
        }
    }
}

impl std::error::Error for AgreementError {}

impl From<AgreementError> for String {
    fn from(value: AgreementError) -> Self {
        value.to_string()
    }
}

/// Commercial agreement lifecycle state.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgreementState {
    Draft,
    InNegotiation,
    UnderReview,
    ApprovedForSignature,
    AwaitingSignatures,
    Executed,
    Effective,
    Expiring,
    Renewed,
    Terminated,
    Expired,
    Archived,
}

impl fmt::Display for AgreementState {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let label = match self {
            Self::Draft => "draft",
            Self::InNegotiation => "in_negotiation",
            Self::UnderReview => "under_review",
            Self::ApprovedForSignature => "approved_for_signature",
            Self::AwaitingSignatures => "awaiting_signatures",
            Self::Executed => "executed",
            Self::Effective => "effective",
            Self::Expiring => "expiring",
            Self::Renewed => "renewed",
            Self::Terminated => "terminated",
            Self::Expired => "expired",
            Self::Archived => "archived",
        };
        f.write_str(label)
    }
}

/// Role of the commercial counterparty.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CounterpartyRole {
    Customer,
    Supplier,
    Partner,
}

/// Role the tenant company plays in the agreement.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TenantRole {
    Buyer,
    Seller,
    Partner,
}

/// Supported commercial ERP record kinds that an agreement can link to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ErpRecordKind {
    SaleOrder,
    PurchaseOrder,
    Subscription,
    Proposal,
}

/// Typed link to an ERP commercial record.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ErpRecordLink {
    pub kind: ErpRecordKind,
    pub record_id: u64,
    pub reference: Option<String>,
}

/// Counterparty bound to a commercial agreement.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counterparty {
    pub contact_id: u64,
    pub display_name: String,
    pub role: CounterpartyRole,
    pub signatory_name: Option<String>,
    pub signatory_email: Option<String>,
    pub signatory_capacity: Option<String>,
}

/// Category of a commercial clause.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClauseCategory {
    CommercialTerms,
    Payment,
    Deliverables,
    ServiceLevels,
    Liability,
    Confidentiality,
    TermAndRenewal,
    Termination,
    Notice,
    GoverningLaw,
    Custom,
}

/// Structured commercial clause inside an agreement revision.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommercialClause {
    pub clause_id: String,
    pub title: String,
    pub category: ClauseCategory,
    pub body: String,
    pub material: bool,
}

/// Structured commercial terms of an agreement revision or effective version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommercialTerms {
    pub currency: String,
    /// Monetary value in minor units (e.g. cents) for exact deterministic comparison.
    pub total_value_minor: Option<i64>,
    /// ISO date YYYY-MM-DD.
    pub effective_date: Option<String>,
    /// ISO date YYYY-MM-DD.
    pub term_end_date: Option<String>,
    pub auto_renews: bool,
    pub notice_window_days: Option<u32>,
    pub renewal_term_months: Option<u32>,
    pub governing_law: Option<String>,
}

/// Numbered immutable revision of a commercial agreement during drafting and negotiation.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementRevision {
    pub revision_number: u32,
    pub author_actor: String,
    pub author_company_id: u64,
    pub created_at_micros: i64,
    pub summary: String,
    pub clauses: Vec<CommercialClause>,
    pub terms: CommercialTerms,
    pub content_hash: String,
    pub document_version_id: Option<u64>,
    pub file_checksum: Option<String>,
}

/// Negotiation comment recorded against a revision or specific clause.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NegotiationComment {
    pub comment_id: String,
    pub revision_number: u32,
    pub clause_id: Option<String>,
    pub author_actor: String,
    pub created_at_micros: i64,
    pub message: String,
    pub resolved: bool,
}

/// Kind of clause change between two revisions.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClauseDiffKind {
    Added,
    Removed,
    Modified,
}

/// Structured diff entry for a single clause between two revisions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClauseDiffEntry {
    pub clause_id: String,
    pub title: String,
    pub kind: ClauseDiffKind,
    pub material: bool,
    pub previous_body: Option<String>,
    pub current_body: Option<String>,
}

/// Structured diff entry for a commercial term field between two revisions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TermDiffEntry {
    pub field: String,
    pub previous_value: Option<String>,
    pub current_value: Option<String>,
}

/// Comparison result between two numbered revisions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RevisionComparison {
    pub from_revision: u32,
    pub to_revision: u32,
    pub clause_diffs: Vec<ClauseDiffEntry>,
    pub term_diffs: Vec<TermDiffEntry>,
    pub has_material_changes: bool,
}

/// Side represented by a required signer.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SignerSide {
    Tenant,
    Counterparty,
}

/// Signatory required before an agreement can be activated.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequiredSigner {
    pub email: String,
    pub name: String,
    pub role: String,
    pub side: SignerSide,
    pub signed: bool,
    pub signed_at_micros: Option<i64>,
    pub signature_reference: Option<String>,
}

/// Independent approval bound cryptographically to a specific revision and signer set.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRecord {
    pub revision_number: u32,
    pub approval_fingerprint: String,
    pub requested_by: String,
    pub approver_actor: String,
    pub approver_company_id: u64,
    pub approved_at_micros: i64,
    pub valid: bool,
    pub invalidated_reason: Option<String>,
    pub invalidated_at_micros: Option<i64>,
}

/// How the executed signed copy entered the system.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SigningIntakeMode {
    ManualUpload,
    ElectronicSignature,
}

/// Verified signed-copy intake payload required to activate an approved agreement.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedCopyIntake {
    pub intake_mode: SigningIntakeMode,
    pub document_version_id: Option<u64>,
    pub approved_revision_number: u32,
    pub approved_content_hash: String,
    /// SHA-256 hex digest of the uploaded/executed signed copy bytes.
    pub signed_file_checksum: String,
    /// Verified content hash of the agreement text inside the signed copy (excluding provider
    /// signature certificate pages). Must match the approved revision's `content_hash`.
    pub verified_base_content_hash: String,
    pub provider_name: Option<String>,
    pub external_envelope_id: Option<String>,
    pub provider_event_id: Option<String>,
    /// Verified signer email addresses present on the signed copy.
    pub verified_signers: Vec<String>,
    pub verified_at_micros: i64,
    pub verified_by: String,
}

/// Dispatched external e-sign envelope intent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ESignDispatchIntent {
    pub provider: String,
    pub external_envelope_id: String,
    pub approval_fingerprint: String,
    pub revision_number: u32,
    pub content_hash: String,
    pub signer_emails: Vec<String>,
    pub dispatched_at_micros: i64,
    pub dispatched_by: String,
}

/// Status reported by an external e-sign provider callback.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ESignCallbackStatus {
    PartiallySigned,
    Completed,
    Declined,
    Voided,
}

/// Callback event from an external e-sign provider.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ESignCallbackEvent {
    pub provider: String,
    pub provider_event_id: String,
    pub external_envelope_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub status: ESignCallbackStatus,
    pub approved_revision_number: u32,
    pub verified_base_content_hash: String,
    pub signed_file_checksum: Option<String>,
    pub document_version_id: Option<u64>,
    pub verified_signers: Vec<String>,
    pub reason: Option<String>,
}

/// Outcome of processing an e-sign callback event.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ESignCallbackOutcome {
    Activated { effective_version_number: u32 },
    RecordedPartialSignature,
    DuplicateIgnored { original_event_id: String },
    Declined,
    Voided,
}

/// Idempotency receipt persisted for every processed e-sign callback.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallbackReceipt {
    pub provider: String,
    pub provider_event_id: String,
    pub external_envelope_id: String,
    pub processed_at_micros: i64,
    pub outcome: String,
}

/// Optional electronic signing connector interface.
///
/// Manual signed-copy upload (`record_signed_copy_and_activate`) always works regardless of
/// whether an `ESignConnector` is enabled or available.
pub trait ESignConnector {
    fn provider_id(&self) -> &str;
    fn is_enabled(&self) -> bool;
    fn prepare_envelope(
        &self,
        agreement: &CommercialAgreement,
        external_envelope_id: &str,
        actor: &str,
        now_micros: i64,
    ) -> Result<ESignDispatchIntent, AgreementError>;
}

/// Connector implementation used when electronic signing is disabled for a tenant/company.
#[derive(Clone, Debug)]
pub struct DisabledESignConnector {
    provider: String,
    reason: String,
}

impl DisabledESignConnector {
    #[must_use]
    pub fn new(provider: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            provider: provider.into(),
            reason: reason.into(),
        }
    }
}

impl ESignConnector for DisabledESignConnector {
    fn provider_id(&self) -> &str {
        &self.provider
    }

    fn is_enabled(&self) -> bool {
        false
    }

    fn prepare_envelope(
        &self,
        _agreement: &CommercialAgreement,
        _external_envelope_id: &str,
        _actor: &str,
        _now_micros: i64,
    ) -> Result<ESignDispatchIntent, AgreementError> {
        Err(AgreementError::ConnectorUnavailable {
            provider: self.provider.clone(),
            reason: self.reason.clone(),
        })
    }
}

/// Configurable electronic signing connector that validates agreement approval state before
/// issuing a deterministic dispatch intent.
#[derive(Clone, Debug)]
pub struct StandardESignConnector {
    provider: String,
    enabled: bool,
    disabled_reason: String,
}

impl StandardESignConnector {
    #[must_use]
    pub fn enabled(provider: impl Into<String>) -> Self {
        Self {
            provider: provider.into(),
            enabled: true,
            disabled_reason: String::new(),
        }
    }

    #[must_use]
    pub fn disabled(provider: impl Into<String>, reason: impl Into<String>) -> Self {
        Self {
            provider: provider.into(),
            enabled: false,
            disabled_reason: reason.into(),
        }
    }
}

impl ESignConnector for StandardESignConnector {
    fn provider_id(&self) -> &str {
        &self.provider
    }

    fn is_enabled(&self) -> bool {
        self.enabled
    }

    fn prepare_envelope(
        &self,
        agreement: &CommercialAgreement,
        external_envelope_id: &str,
        actor: &str,
        now_micros: i64,
    ) -> Result<ESignDispatchIntent, AgreementError> {
        if !self.enabled {
            return Err(AgreementError::ConnectorUnavailable {
                provider: self.provider.clone(),
                reason: if self.disabled_reason.is_empty() {
                    "connector disabled".to_string()
                } else {
                    self.disabled_reason.clone()
                },
            });
        }
        let trimmed_envelope = external_envelope_id.trim();
        if trimmed_envelope.is_empty() {
            return Err(AgreementError::Validation(
                "external_envelope_id is required".to_string(),
            ));
        }
        let approval = agreement.require_current_valid_approval()?;
        let revision = agreement.current_revision()?;
        let mut signer_emails: Vec<String> = agreement
            .required_signers
            .iter()
            .map(|s| normalize_email(&s.email))
            .collect();
        signer_emails.sort();
        signer_emails.dedup();
        if signer_emails.is_empty() {
            return Err(AgreementError::Validation(
                "at least one required signer must be configured before e-sign dispatch"
                    .to_string(),
            ));
        }
        Ok(ESignDispatchIntent {
            provider: self.provider.clone(),
            external_envelope_id: trimmed_envelope.to_string(),
            approval_fingerprint: approval.approval_fingerprint.clone(),
            revision_number: revision.revision_number,
            content_hash: revision.content_hash.clone(),
            signer_emails,
            dispatched_at_micros: now_micros,
            dispatched_by: actor.trim().to_string(),
        })
    }
}

/// Immutable snapshot of an effective version of the agreement (base execution or amendment).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveVersion {
    pub effective_version_number: u32,
    pub source_revision_number: u32,
    pub amendment_id: Option<String>,
    pub effective_from: String,
    pub activated_at_micros: i64,
    pub superseded_at_micros: Option<i64>,
    pub superseded_by_version: Option<u32>,
    pub terms_snapshot: CommercialTerms,
    pub clauses_snapshot: Vec<CommercialClause>,
    pub signed_copy_checksum: String,
    pub immutable_fingerprint: String,
}

/// Direction of a contractual commitment/obligation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommitmentDirection {
    OwedByTenant,
    ExpectedFromCounterparty,
    Mutual,
}

/// Lifecycle state of an extracted commitment/obligation.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommitmentStatus {
    Open,
    InProgress,
    Fulfilled,
    Overdue,
    Waived,
    Cancelled,
}

/// Evidence artifact supporting a commitment, notice delivery, or renewal action.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitmentEvidence {
    pub evidence_id: String,
    pub description: String,
    pub document_id: Option<u64>,
    pub checksum: Option<String>,
    pub recorded_by: String,
    pub recorded_at_micros: i64,
}

/// Structured contractual commitment/obligation tracked under AGR-02.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementCommitment {
    pub commitment_id: String,
    pub clause_ref: String,
    pub title: String,
    pub direction: CommitmentDirection,
    pub trigger: String,
    pub owner_actor: String,
    pub due_date: Option<String>,
    pub survives_termination: bool,
    pub status: CommitmentStatus,
    pub evidence: Vec<CommitmentEvidence>,
}

/// Executed amendment that supersedes the active effective version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementAmendment {
    pub amendment_id: String,
    pub amendment_number: u32,
    pub title: String,
    pub effective_date: String,
    pub applied_at_micros: i64,
    pub applied_by: String,
    pub base_effective_version: u32,
    pub resulting_effective_version: u32,
    pub changes_summary: String,
    pub new_terms: CommercialTerms,
    pub updated_clauses: Vec<CommercialClause>,
    pub signed_copy_checksum: String,
}

/// Input parameters for applying an effective amendment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ApplyAmendmentInput {
    pub amendment_id: String,
    pub title: String,
    pub effective_date: String,
    pub changes_summary: String,
    pub new_terms: CommercialTerms,
    pub updated_clauses: Vec<CommercialClause>,
    pub signed_copy_checksum: String,
}

/// Result of applying an effective amendment, fed directly into `AgreementReminderSchedule`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AmendmentApplicationResult {
    pub agreement_id: String,
    pub amendment_id: String,
    pub previous_effective_version: u32,
    pub new_effective_version: u32,
    pub previous_terms: CommercialTerms,
    pub new_terms: CommercialTerms,
    pub effective_date: String,
    pub signed_copy_checksum: String,
    pub active_commitments: Vec<AgreementCommitment>,
}

/// Termination metadata preserving reason and optional notice delivery evidence.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerminationRecord {
    pub terminated_at_micros: i64,
    pub effective_date: String,
    pub terminated_by: String,
    pub reason: String,
    pub notice_delivery_evidence: Option<CommitmentEvidence>,
}

/// Archival metadata preserving retention policy and all signed artifact checksums.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivalRecord {
    pub archived_at_micros: i64,
    pub archived_by: String,
    pub retention_until: Option<String>,
    pub preserved_artifact_checksums: Vec<String>,
}

/// Immutable append-only audit entry for commercial agreement transitions.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgreementAuditEvent {
    pub seq: u64,
    pub occurred_at_micros: i64,
    pub actor: String,
    pub action: String,
    pub detail: String,
}

/// Input parameters to create a new commercial agreement draft.
#[derive(Clone, Debug)]
pub struct CreateAgreementInput {
    pub agreement_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub document_id: Option<u64>,
    pub title: String,
    pub tenant_role: TenantRole,
    pub counterparty: Counterparty,
    pub erp_links: Vec<ErpRecordLink>,
    pub requester_actor: String,
    pub initial_clauses: Vec<CommercialClause>,
    pub initial_terms: CommercialTerms,
    pub required_signers: Vec<RequiredSigner>,
    pub created_at_micros: i64,
}

/// Aggregate root for a commercial agreement covering AGR-01 and AGR-02 lifecycles.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommercialAgreement {
    pub agreement_id: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub document_id: Option<u64>,
    pub title: String,
    pub tenant_role: TenantRole,
    pub counterparty: Counterparty,
    pub erp_links: Vec<ErpRecordLink>,
    pub requester_actor: String,
    pub state: AgreementState,
    pub current_revision_number: u32,
    pub revisions: Vec<AgreementRevision>,
    pub negotiation_comments: Vec<NegotiationComment>,
    pub required_signers: Vec<RequiredSigner>,
    pub approvals: Vec<ApprovalRecord>,
    pub active_esign_intent: Option<ESignDispatchIntent>,
    pub signed_copy: Option<SignedCopyIntake>,
    pub processed_callbacks: Vec<CallbackReceipt>,
    pub active_effective_version: Option<u32>,
    pub effective_versions: Vec<EffectiveVersion>,
    pub commitments: Vec<AgreementCommitment>,
    pub amendments: Vec<AgreementAmendment>,
    pub termination: Option<TerminationRecord>,
    pub archival: Option<ArchivalRecord>,
    pub audit_trail: Vec<AgreementAuditEvent>,
}

impl CommercialAgreement {
    /// Create a new commercial agreement starting at numbered revision 1 in `Draft` state.
    pub fn create(input: CreateAgreementInput) -> Result<Self, AgreementError> {
        let agreement_id = input.agreement_id.trim().to_string();
        if agreement_id.is_empty() {
            return Err(AgreementError::Validation(
                "agreement_id is required".to_string(),
            ));
        }
        let title = input.title.trim().to_string();
        if title.is_empty() {
            return Err(AgreementError::Validation(
                "agreement title is required".to_string(),
            ));
        }
        let requester_actor = input.requester_actor.trim().to_string();
        if requester_actor.is_empty() {
            return Err(AgreementError::Validation(
                "requester_actor is required".to_string(),
            ));
        }
        if input.counterparty.display_name.trim().is_empty() {
            return Err(AgreementError::Validation(
                "counterparty display_name is required".to_string(),
            ));
        }
        validate_terms(&input.initial_terms)?;
        let clauses = normalize_clauses(input.initial_clauses)?;
        let required_signers = normalize_signers(input.required_signers)?;
        let erp_links = normalize_erp_links(input.erp_links);

        let content_hash = compute_revision_content_hash(1, &clauses, &input.initial_terms);
        let initial_revision = AgreementRevision {
            revision_number: 1,
            author_actor: requester_actor.clone(),
            author_company_id: input.company_id,
            created_at_micros: input.created_at_micros,
            summary: "Initial draft".to_string(),
            clauses,
            terms: input.initial_terms,
            content_hash,
            document_version_id: None,
            file_checksum: None,
        };

        let mut agreement = Self {
            agreement_id,
            organization_id: input.organization_id,
            company_id: input.company_id,
            document_id: input.document_id,
            title,
            tenant_role: input.tenant_role,
            counterparty: input.counterparty,
            erp_links,
            requester_actor: requester_actor.clone(),
            state: AgreementState::Draft,
            current_revision_number: 1,
            revisions: vec![initial_revision],
            negotiation_comments: Vec::new(),
            required_signers,
            approvals: Vec::new(),
            active_esign_intent: None,
            signed_copy: None,
            processed_callbacks: Vec::new(),
            active_effective_version: None,
            effective_versions: Vec::new(),
            commitments: Vec::new(),
            amendments: Vec::new(),
            termination: None,
            archival: None,
            audit_trail: Vec::new(),
        };
        agreement.push_audit(
            input.created_at_micros,
            &requester_actor,
            "create_agreement",
            "created revision 1 in draft state",
        );
        Ok(agreement)
    }

    /// Link an additional commercial ERP record (sale order, purchase order, subscription, proposal).
    pub fn link_erp_record(
        &mut self,
        link: ErpRecordLink,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        if link.record_id == 0 {
            return Err(AgreementError::Validation(
                "erp record_id must be greater than zero".to_string(),
            ));
        }
        if !self
            .erp_links
            .iter()
            .any(|existing| existing.kind == link.kind && existing.record_id == link.record_id)
        {
            self.erp_links.push(link.clone());
            self.erp_links
                .sort_by(|a, b| a.kind.cmp(&b.kind).then(a.record_id.cmp(&b.record_id)));
            self.push_audit(
                now_micros,
                actor,
                "link_erp_record",
                format!("linked {:?}#{}", link.kind, link.record_id),
            );
        }
        Ok(())
    }

    /// Move agreement into active negotiation.
    pub fn enter_negotiation(
        &mut self,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::Draft | AgreementState::UnderReview => {
                self.state = AgreementState::InNegotiation;
                self.push_audit(
                    now_micros,
                    actor,
                    "enter_negotiation",
                    format!(
                        "revision {} entered negotiation",
                        self.current_revision_number
                    ),
                );
                Ok(())
            }
            other => Err(AgreementError::InvalidStateTransition {
                from: other,
                action: "enter_negotiation",
            }),
        }
    }

    /// Submit current revision for independent review & approval.
    pub fn submit_for_review(
        &mut self,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::Draft | AgreementState::InNegotiation => {
                self.state = AgreementState::UnderReview;
                self.push_audit(
                    now_micros,
                    actor,
                    "submit_for_review",
                    format!(
                        "submitted revision {} for independent review",
                        self.current_revision_number
                    ),
                );
                Ok(())
            }
            other => Err(AgreementError::InvalidStateTransition {
                from: other,
                action: "submit_for_review",
            }),
        }
    }

    /// Record a negotiation comment against the current or specified revision.
    pub fn add_negotiation_comment(
        &mut self,
        comment_id: impl Into<String>,
        clause_id: Option<String>,
        actor: &str,
        actor_company_id: u64,
        message: &str,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        let msg = message.trim();
        if msg.is_empty() {
            return Err(AgreementError::Validation(
                "negotiation comment message cannot be empty".to_string(),
            ));
        }
        let cid = comment_id.into().trim().to_string();
        if cid.is_empty() {
            return Err(AgreementError::Validation(
                "comment_id is required".to_string(),
            ));
        }
        self.negotiation_comments.push(NegotiationComment {
            comment_id: cid,
            revision_number: self.current_revision_number,
            clause_id,
            author_actor: actor.trim().to_string(),
            created_at_micros: now_micros,
            message: msg.to_string(),
            resolved: false,
        });
        Ok(())
    }

    /// Edit clauses and/or commercial terms, creating a new numbered revision.
    ///
    /// AGR-01 acceptance rule: editing any clause or material term on an approved revision
    /// automatically invalidates prior approval and transitions the agreement back to
    /// `InNegotiation` so fresh independent approval is required.
    pub fn edit_revision(
        &mut self,
        editor_actor: &str,
        editor_company_id: u64,
        summary: &str,
        updated_clauses: Vec<CommercialClause>,
        updated_terms: CommercialTerms,
        now_micros: i64,
    ) -> Result<RevisionComparison, AgreementError> {
        self.require_same_company(editor_company_id)?;
        match self.state {
            AgreementState::Draft
            | AgreementState::InNegotiation
            | AgreementState::UnderReview
            | AgreementState::ApprovedForSignature
            | AgreementState::AwaitingSignatures => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "edit_revision",
                });
            }
        }
        let editor = editor_actor.trim();
        if editor.is_empty() {
            return Err(AgreementError::Validation(
                "editor_actor is required".to_string(),
            ));
        }
        validate_terms(&updated_terms)?;
        let normalized_clauses = normalize_clauses(updated_clauses)?;

        let prev = self.current_revision()?.clone();
        let next_revision_number = prev
            .revision_number
            .checked_add(1)
            .ok_or_else(|| AgreementError::Validation("revision number overflow".to_string()))?;

        let content_hash = compute_revision_content_hash(
            next_revision_number,
            &normalized_clauses,
            &updated_terms,
        );
        let new_revision = AgreementRevision {
            revision_number: next_revision_number,
            author_actor: editor.to_string(),
            author_company_id: editor_company_id,
            created_at_micros: now_micros,
            summary: if summary.trim().is_empty() {
                format!("Revision {next_revision_number}")
            } else {
                summary.trim().to_string()
            },
            clauses: normalized_clauses,
            terms: updated_terms,
            content_hash,
            document_version_id: None,
            file_checksum: None,
        };

        let comparison = compare_revision_pair(&prev, &new_revision);
        self.revisions.push(new_revision);
        self.current_revision_number = next_revision_number;

        let changed_anything =
            !comparison.clause_diffs.is_empty() || !comparison.term_diffs.is_empty();
        if changed_anything {
            let reason = format!(
                "revision {} edited ({} clause diff(s), {} term diff(s))",
                next_revision_number,
                comparison.clause_diffs.len(),
                comparison.term_diffs.len()
            );
            let invalidated_any = self.invalidate_approvals(&reason, now_micros);
            if invalidated_any
                || matches!(
                    self.state,
                    AgreementState::ApprovedForSignature | AgreementState::AwaitingSignatures
                )
            {
                self.active_esign_intent = None;
                self.state = AgreementState::InNegotiation;
                self.push_audit(
                    now_micros,
                    editor,
                    "invalidate_prior_approval",
                    format!(
                        "revision {next_revision_number} edit invalidated prior approval; fresh independent approval required"
                    ),
                );
            }
        }

        self.push_audit(
            now_micros,
            editor,
            "create_revision",
            format!(
                "created revision {next_revision_number} ({} clause diffs, {} term diffs)",
                comparison.clause_diffs.len(),
                comparison.term_diffs.len()
            ),
        );
        Ok(comparison)
    }

    /// Compare two numbered revisions and produce deterministic clause and term diffs.
    pub fn compare_revisions(
        &self,
        from_revision: u32,
        to_revision: u32,
    ) -> Result<RevisionComparison, AgreementError> {
        let from = self.revision(from_revision)?;
        let to = self.revision(to_revision)?;
        Ok(compare_revision_pair(from, to))
    }

    /// Grant independent approval for the current revision.
    ///
    /// AGR-01 acceptance rule:
    /// - Rejects cross-company actors (`CrossCompanyActorRejected`).
    /// - Rejects self-approval by either the agreement requester or the current revision author
    ///   (`SelfApprovalForbidden`).
    pub fn approve_current_revision(
        &mut self,
        approver_actor: &str,
        approver_company_id: u64,
        now_micros: i64,
    ) -> Result<ApprovalRecord, AgreementError> {
        self.require_same_company(approver_company_id)?;
        match self.state {
            AgreementState::Draft | AgreementState::InNegotiation | AgreementState::UnderReview => {
            }
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "approve_current_revision",
                });
            }
        }
        let approver = approver_actor.trim();
        if approver.is_empty() {
            return Err(AgreementError::Validation(
                "approver_actor is required".to_string(),
            ));
        }
        let revision = self.current_revision()?.clone();
        if approver.eq_ignore_ascii_case(&self.requester_actor)
            || approver.eq_ignore_ascii_case(&revision.author_actor)
        {
            return Err(AgreementError::SelfApprovalForbidden {
                actor: approver.to_string(),
            });
        }
        if self.required_signers.is_empty() {
            return Err(AgreementError::Validation(
                "at least one required signer must be configured before approval".to_string(),
            ));
        }

        let fingerprint = self.compute_approval_fingerprint(&revision);
        // Supersede any stale approvals on earlier revisions.
        self.invalidate_approvals(
            &format!(
                "superseded by approval on revision {}",
                revision.revision_number
            ),
            now_micros,
        );

        let record = ApprovalRecord {
            revision_number: revision.revision_number,
            approval_fingerprint: fingerprint,
            requested_by: self.requester_actor.clone(),
            approver_actor: approver.to_string(),
            approver_company_id,
            approved_at_micros: now_micros,
            valid: true,
            invalidated_reason: None,
            invalidated_at_micros: None,
        };
        self.approvals.push(record.clone());
        self.state = AgreementState::ApprovedForSignature;
        self.push_audit(
            now_micros,
            approver,
            "approve_revision",
            format!(
                "independently approved revision {} with fingerprint {}",
                revision.revision_number, record.approval_fingerprint
            ),
        );
        Ok(record)
    }

    /// Dispatch an optional electronic signature envelope through the supplied connector.
    ///
    /// If the connector is disabled or unavailable, this returns `ConnectorUnavailable` without
    /// mutating state — manual signed-copy upload remains fully operational.
    pub fn dispatch_esign_envelope(
        &mut self,
        connector: &dyn ESignConnector,
        external_envelope_id: &str,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<ESignDispatchIntent, AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::ApprovedForSignature => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "dispatch_esign_envelope",
                });
            }
        }
        let trimmed_envelope = external_envelope_id.trim();
        if self
            .processed_callbacks
            .iter()
            .any(|c| c.external_envelope_id == trimmed_envelope)
            || self
                .active_esign_intent
                .as_ref()
                .is_some_and(|i| i.external_envelope_id == trimmed_envelope)
        {
            return Err(AgreementError::DuplicateEnvelope {
                envelope_id: trimmed_envelope.to_string(),
            });
        }
        let intent = connector.prepare_envelope(self, trimmed_envelope, actor, now_micros)?;
        self.active_esign_intent = Some(intent.clone());
        self.state = AgreementState::AwaitingSignatures;
        self.push_audit(
            now_micros,
            actor,
            "dispatch_esign_envelope",
            format!(
                "dispatched envelope '{}' via '{}' for revision {}",
                intent.external_envelope_id, intent.provider, intent.revision_number
            ),
        );
        Ok(intent)
    }

    /// Verify a signed copy (manual upload or e-sign completion) and activate the agreement.
    ///
    /// AGR-01 fail-closed activation guard:
    /// 1. Requires a valid independent approval matching the current revision and fingerprint.
    /// 2. Requires `intake.approved_revision_number == current_revision_number`.
    /// 3. Requires `intake.approved_content_hash` AND `intake.verified_base_content_hash` to match
    ///    the approved revision's `content_hash`.
    /// 4. Requires a valid 64-char SHA-256 `signed_file_checksum`.
    /// 5. Requires EVERY configured `RequiredSigner` to appear in `intake.verified_signers`.
    ///
    /// Always works via `SigningIntakeMode::ManualUpload` even when e-sign is disabled/offline.
    pub fn record_signed_copy_and_activate(
        &mut self,
        intake: SignedCopyIntake,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<EffectiveVersion, AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::ApprovedForSignature | AgreementState::AwaitingSignatures => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "record_signed_copy_and_activate",
                });
            }
        }

        let approval = self.require_current_valid_approval()?.clone();
        let revision = self.current_revision()?.clone();

        if intake.approved_revision_number != revision.revision_number {
            return Err(AgreementError::SignedCopyRevisionMismatch {
                expected: revision.revision_number,
                actual: intake.approved_revision_number,
            });
        }
        if intake.approved_content_hash != revision.content_hash {
            return Err(AgreementError::SignedCopyContentMismatch {
                expected: revision.content_hash.clone(),
                actual: intake.approved_content_hash,
            });
        }
        if intake.verified_base_content_hash != revision.content_hash {
            return Err(AgreementError::SignedCopyContentMismatch {
                expected: revision.content_hash.clone(),
                actual: intake.verified_base_content_hash,
            });
        }
        validate_sha256_hex(&intake.signed_file_checksum, "signed_file_checksum")?;

        let verified_set: BTreeSet<String> = intake
            .verified_signers
            .iter()
            .map(|email| normalize_email(email))
            .filter(|email| !email.is_empty())
            .collect();
        let mut missing_signers = Vec::new();
        for signer in &self.required_signers {
            let email = normalize_email(&signer.email);
            if !verified_set.contains(&email) {
                missing_signers.push(email);
            }
        }
        if !missing_signers.is_empty() {
            missing_signers.sort();
            return Err(AgreementError::MissingRequiredSignatures {
                missing: missing_signers,
            });
        }

        // All fail-closed checks passed: mark signers, record signed copy, activate version 1.
        for signer in &mut self.required_signers {
            signer.signed = true;
            signer.signed_at_micros = Some(intake.verified_at_micros);
            signer.signature_reference = intake
                .external_envelope_id
                .clone()
                .or_else(|| Some(intake.signed_file_checksum.clone()));
        }

        let effective_from = revision
            .terms
            .effective_date
            .clone()
            .unwrap_or_else(|| format_micros_as_iso_date(now_micros));
        let immutable_fingerprint = compute_effective_version_fingerprint(
            &self.agreement_id,
            1,
            revision.revision_number,
            &revision.content_hash,
            &intake.signed_file_checksum,
            &approval.approval_fingerprint,
        );
        let version = EffectiveVersion {
            effective_version_number: 1,
            source_revision_number: revision.revision_number,
            amendment_id: None,
            effective_from,
            activated_at_micros: now_micros,
            superseded_at_micros: None,
            superseded_by_version: None,
            terms_snapshot: revision.terms,
            clauses_snapshot: revision.clauses,
            signed_copy_checksum: intake.signed_file_checksum.to_lowercase(),
            immutable_fingerprint,
        };

        self.signed_copy = Some(intake);
        self.effective_versions.push(version.clone());
        self.active_effective_version = Some(1);
        self.state = AgreementState::Effective;

        self.push_audit(
            now_micros,
            actor,
            "activate_agreement",
            format!(
                "verified signed copy and activated effective version 1 from revision {}",
                revision.revision_number
            ),
        );
        Ok(version)
    }

    /// Process an e-signing provider callback idempotently.
    ///
    /// AGR-01 acceptance rule: a repeated callback with the same `provider_event_id` or a repeated
    /// completion callback for an already-completed `external_envelope_id` returns
    /// `DuplicateIgnored` and cannot create a duplicate agreement or duplicate activation.
    pub fn handle_esign_callback(
        &mut self,
        event: ESignCallbackEvent,
        now_micros: i64,
    ) -> Result<ESignCallbackOutcome, AgreementError> {
        if event.organization_id != self.organization_id {
            return Err(AgreementError::CrossOrganizationRejected {
                expected: self.organization_id,
                actual: event.organization_id,
            });
        }
        self.require_same_company(event.company_id)?;

        let event_id = event.provider_event_id.trim().to_string();
        if event_id.is_empty() {
            return Err(AgreementError::Validation(
                "provider_event_id is required".to_string(),
            ));
        }
        let envelope_id = event.external_envelope_id.trim().to_string();
        if envelope_id.is_empty() {
            return Err(AgreementError::Validation(
                "external_envelope_id is required".to_string(),
            ));
        }

        // Idempotency check 1: exact provider_event_id replay.
        if let Some(existing) = self
            .processed_callbacks
            .iter()
            .find(|receipt| receipt.provider_event_id == event_id)
        {
            return Ok(ESignCallbackOutcome::DuplicateIgnored {
                original_event_id: existing.provider_event_id.clone(),
            });
        }

        // Idempotency check 2: repeated Completed callback on an already-activated envelope.
        if event.status == ESignCallbackStatus::Completed {
            if let Some(signed) = &self.signed_copy {
                if signed.external_envelope_id.as_deref() == Some(envelope_id.as_str())
                    && self.active_effective_version.is_some()
                {
                    let original_event_id = signed
                        .provider_event_id
                        .clone()
                        .unwrap_or_else(|| event_id.clone());
                    self.processed_callbacks.push(CallbackReceipt {
                        provider: event.provider,
                        provider_event_id: event_id,
                        external_envelope_id: envelope_id,
                        processed_at_micros: now_micros,
                        outcome: "duplicate_envelope_completion_ignored".to_string(),
                    });
                    return Ok(ESignCallbackOutcome::DuplicateIgnored { original_event_id });
                }
            }
        }

        // Verify the callback belongs to this agreement's dispatched envelope.
        let expected_envelope = self
            .active_esign_intent
            .as_ref()
            .map(|intent| intent.external_envelope_id.as_str())
            .ok_or_else(|| AgreementError::EnvelopeMismatch {
                expected: "<none>".to_string(),
                actual: envelope_id.clone(),
            })?;
        if expected_envelope != envelope_id {
            return Err(AgreementError::EnvelopeMismatch {
                expected: expected_envelope.to_string(),
                actual: envelope_id,
            });
        }

        let outcome = match event.status {
            ESignCallbackStatus::PartiallySigned => {
                let signed_set: BTreeSet<String> = event
                    .verified_signers
                    .iter()
                    .map(|e| normalize_email(e))
                    .collect();
                for signer in &mut self.required_signers {
                    if signed_set.contains(&normalize_email(&signer.email)) && !signer.signed {
                        signer.signed = true;
                        signer.signed_at_micros = Some(now_micros);
                        signer.signature_reference = Some(envelope_id.clone());
                    }
                }
                self.push_audit(
                    now_micros,
                    &format!("esign:{}", event.provider),
                    "esign_partial_signature",
                    format!("recorded partial signatures for envelope '{envelope_id}'"),
                );
                ESignCallbackOutcome::RecordedPartialSignature
            }
            ESignCallbackStatus::Completed => {
                let checksum = event.signed_file_checksum.ok_or_else(|| {
                    AgreementError::Validation(
                        "completed e-sign callback requires signed_file_checksum".to_string(),
                    )
                })?;
                let revision = self.current_revision()?.clone();
                let intake = SignedCopyIntake {
                    intake_mode: SigningIntakeMode::ElectronicSignature,
                    document_version_id: event.document_version_id,
                    approved_revision_number: event.approved_revision_number,
                    approved_content_hash: revision.content_hash,
                    signed_file_checksum: checksum,
                    verified_base_content_hash: event.verified_base_content_hash,
                    provider_name: Some(event.provider.clone()),
                    external_envelope_id: Some(envelope_id.clone()),
                    provider_event_id: Some(event_id.clone()),
                    verified_signers: event.verified_signers,
                    verified_at_micros: now_micros,
                    verified_by: format!("esign:{}", event.provider),
                };
                let effective = self.record_signed_copy_and_activate(
                    intake,
                    &format!("esign:{}", event.provider),
                    event.company_id,
                    now_micros,
                )?;
                ESignCallbackOutcome::Activated {
                    effective_version_number: effective.effective_version_number,
                }
            }
            ESignCallbackStatus::Declined => {
                self.state = AgreementState::InNegotiation;
                self.active_esign_intent = None;
                self.push_audit(
                    now_micros,
                    &format!("esign:{}", event.provider),
                    "esign_declined",
                    event
                        .reason
                        .unwrap_or_else(|| format!("envelope '{envelope_id}' declined")),
                );
                ESignCallbackOutcome::Declined
            }
            ESignCallbackStatus::Voided => {
                self.state = AgreementState::ApprovedForSignature;
                self.active_esign_intent = None;
                self.push_audit(
                    now_micros,
                    &format!("esign:{}", event.provider),
                    "esign_voided",
                    event
                        .reason
                        .unwrap_or_else(|| format!("envelope '{envelope_id}' voided")),
                );
                ESignCallbackOutcome::Voided
            }
        };

        let outcome_label = match &outcome {
            ESignCallbackOutcome::Activated {
                effective_version_number,
            } => format!("activated_v{effective_version_number}"),
            ESignCallbackOutcome::RecordedPartialSignature => "partial_signature".to_string(),
            ESignCallbackOutcome::DuplicateIgnored { .. } => "duplicate_ignored".to_string(),
            ESignCallbackOutcome::Declined => "declined".to_string(),
            ESignCallbackOutcome::Voided => "voided".to_string(),
        };
        self.processed_callbacks.push(CallbackReceipt {
            provider: event.provider,
            provider_event_id: event_id,
            external_envelope_id: envelope_id,
            processed_at_micros: now_micros,
            outcome: outcome_label,
        });

        Ok(outcome)
    }

    /// Add a structured commercial commitment/obligation to an active agreement (AGR-02).
    pub fn add_commitment(
        &mut self,
        commitment: AgreementCommitment,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        if commitment.commitment_id.trim().is_empty() {
            return Err(AgreementError::Validation(
                "commitment_id is required".to_string(),
            ));
        }
        if commitment.title.trim().is_empty() {
            return Err(AgreementError::Validation(
                "commitment title is required".to_string(),
            ));
        }
        if let Some(ref due) = commitment.due_date {
            parse_iso_date(due, "commitment.due_date")?;
        }
        if self
            .commitments
            .iter()
            .any(|c| c.commitment_id == commitment.commitment_id)
        {
            return Err(AgreementError::Validation(format!(
                "duplicate commitment_id '{}'",
                commitment.commitment_id
            )));
        }
        let cid = commitment.commitment_id.clone();
        self.commitments.push(commitment);
        self.commitments
            .sort_by(|a, b| a.commitment_id.cmp(&b.commitment_id));
        self.push_audit(
            now_micros,
            actor,
            "add_commitment",
            format!("added commitment '{cid}'"),
        );
        Ok(())
    }

    /// Attach verification evidence to a commitment and optionally mark it fulfilled.
    pub fn record_commitment_evidence(
        &mut self,
        commitment_id: &str,
        evidence: CommitmentEvidence,
        mark_fulfilled: bool,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        if let Some(ref checksum) = evidence.checksum {
            validate_sha256_hex(checksum, "evidence.checksum")?;
        }
        let commitment = self
            .commitments
            .iter_mut()
            .find(|c| c.commitment_id == commitment_id)
            .ok_or_else(|| AgreementError::CommitmentNotFound {
                commitment_id: commitment_id.to_string(),
            })?;
        commitment.evidence.push(evidence);
        if mark_fulfilled {
            commitment.status = CommitmentStatus::Fulfilled;
        }
        self.push_audit(
            now_micros,
            actor,
            "record_commitment_evidence",
            format!(
                "recorded evidence on commitment '{commitment_id}' (fulfilled={mark_fulfilled})"
            ),
        );
        Ok(())
    }

    /// Apply an executed amendment that supersedes the current active effective version (AGR-02).
    ///
    /// Prior effective versions remain completely immutable and inspectable; only their
    /// `superseded_at_micros` and `superseded_by_version` lineage pointers are recorded.
    pub fn apply_effective_amendment(
        &mut self,
        input: ApplyAmendmentInput,
        actor: &str,
        actor_company_id: u64,
        now_micros: i64,
    ) -> Result<AmendmentApplicationResult, AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::Effective | AgreementState::Expiring | AgreementState::Renewed => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "apply_effective_amendment",
                });
            }
        }
        let amendment_id = input.amendment_id.trim().to_string();
        if amendment_id.is_empty() {
            return Err(AgreementError::Validation(
                "amendment_id is required".to_string(),
            ));
        }
        if self
            .amendments
            .iter()
            .any(|existing| existing.amendment_id == amendment_id)
        {
            return Err(AgreementError::Validation(format!(
                "amendment '{amendment_id}' is already applied"
            )));
        }
        parse_iso_date(&input.effective_date, "amendment.effective_date")?;
        validate_terms(&input.new_terms)?;
        validate_sha256_hex(
            &input.signed_copy_checksum,
            "amendment.signed_copy_checksum",
        )?;
        let normalized_clauses = normalize_clauses(input.updated_clauses)?;

        let current_eff_num = self.active_effective_version.ok_or_else(|| {
            AgreementError::InvalidStateTransition {
                from: self.state,
                action: "apply_effective_amendment",
            }
        })?;
        let next_eff_num = current_eff_num
            .checked_add(1)
            .ok_or_else(|| AgreementError::Validation("effective version overflow".to_string()))?;

        let previous_terms = self
            .effective_versions
            .iter()
            .find(|v| v.effective_version_number == current_eff_num)
            .map(|v| v.terms_snapshot.clone())
            .ok_or_else(|| {
                AgreementError::Validation(format!(
                    "active effective version {current_eff_num} missing"
                ))
            })?;

        // Mark prior effective version as superseded without mutating its snapshot content.
        if let Some(prev_version) = self
            .effective_versions
            .iter_mut()
            .find(|v| v.effective_version_number == current_eff_num)
        {
            prev_version.superseded_at_micros = Some(now_micros);
            prev_version.superseded_by_version = Some(next_eff_num);
        }

        let amendment_number = (self.amendments.len() as u32)
            .checked_add(1)
            .ok_or_else(|| AgreementError::Validation("amendment number overflow".to_string()))?;
        let next_rev_number = self
            .current_revision_number
            .checked_add(1)
            .ok_or_else(|| AgreementError::Validation("revision number overflow".to_string()))?;
        let content_hash =
            compute_revision_content_hash(next_rev_number, &normalized_clauses, &input.new_terms);
        let checksum_lower = input.signed_copy_checksum.trim().to_lowercase();
        let immutable_fingerprint = compute_effective_version_fingerprint(
            &self.agreement_id,
            next_eff_num,
            next_rev_number,
            &content_hash,
            &checksum_lower,
            &amendment_id,
        );

        self.revisions.push(AgreementRevision {
            revision_number: next_rev_number,
            author_actor: actor.trim().to_string(),
            author_company_id: actor_company_id,
            created_at_micros: now_micros,
            summary: format!("Amendment #{amendment_number}: {}", input.title.trim()),
            clauses: normalized_clauses.clone(),
            terms: input.new_terms.clone(),
            content_hash,
            document_version_id: None,
            file_checksum: Some(checksum_lower.clone()),
        });
        self.current_revision_number = next_rev_number;

        self.effective_versions.push(EffectiveVersion {
            effective_version_number: next_eff_num,
            source_revision_number: next_rev_number,
            amendment_id: Some(amendment_id.clone()),
            effective_from: input.effective_date.clone(),
            activated_at_micros: now_micros,
            superseded_at_micros: None,
            superseded_by_version: None,
            terms_snapshot: input.new_terms.clone(),
            clauses_snapshot: normalized_clauses.clone(),
            signed_copy_checksum: checksum_lower.clone(),
            immutable_fingerprint,
        });
        self.active_effective_version = Some(next_eff_num);

        self.amendments.push(AgreementAmendment {
            amendment_id: amendment_id.clone(),
            amendment_number,
            title: input.title.trim().to_string(),
            effective_date: input.effective_date.clone(),
            applied_at_micros: now_micros,
            applied_by: actor.trim().to_string(),
            base_effective_version: current_eff_num,
            resulting_effective_version: next_eff_num,
            changes_summary: input.changes_summary.trim().to_string(),
            new_terms: input.new_terms.clone(),
            updated_clauses: normalized_clauses,
            signed_copy_checksum: checksum_lower.clone(),
        });

        self.push_audit(
            now_micros,
            actor,
            "apply_effective_amendment",
            format!(
                "applied amendment '{amendment_id}': effective version {current_eff_num} -> {next_eff_num}"
            ),
        );

        Ok(AmendmentApplicationResult {
            agreement_id: self.agreement_id.clone(),
            amendment_id,
            previous_effective_version: current_eff_num,
            new_effective_version: next_eff_num,
            previous_terms,
            new_terms: input.new_terms,
            effective_date: input.effective_date,
            signed_copy_checksum: checksum_lower,
            active_commitments: self.commitments.clone(),
        })
    }

    /// Terminate an active agreement while preserving surviving obligations, audit history,
    /// and signed artifacts (AGR-02).
    pub fn terminate(
        &mut self,
        actor: &str,
        actor_company_id: u64,
        effective_date: &str,
        reason: &str,
        notice_delivery_evidence: Option<CommitmentEvidence>,
        now_micros: i64,
    ) -> Result<(), AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::Effective | AgreementState::Expiring | AgreementState::Renewed => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "terminate",
                });
            }
        }
        parse_iso_date(effective_date, "termination.effective_date")?;
        let trimmed_reason = reason.trim();
        if trimmed_reason.is_empty() {
            return Err(AgreementError::Validation(
                "termination reason is required".to_string(),
            ));
        }

        // Cancel only non-surviving open/in-progress commitments; surviving duties stay active.
        for commitment in &mut self.commitments {
            if !commitment.survives_termination
                && matches!(
                    commitment.status,
                    CommitmentStatus::Open | CommitmentStatus::InProgress
                )
            {
                commitment.status = CommitmentStatus::Cancelled;
            }
        }

        self.termination = Some(TerminationRecord {
            terminated_at_micros: now_micros,
            effective_date: effective_date.to_string(),
            terminated_by: actor.trim().to_string(),
            reason: trimmed_reason.to_string(),
            notice_delivery_evidence,
        });
        self.state = AgreementState::Terminated;
        self.push_audit(
            now_micros,
            actor,
            "terminate_agreement",
            format!("terminated effective {effective_date}: {trimmed_reason}"),
        );
        Ok(())
    }

    /// Archive a terminated or expired agreement while preserving all signed artifact checksums
    /// and audit evidence (AGR-02).
    pub fn archive(
        &mut self,
        actor: &str,
        actor_company_id: u64,
        retention_until: Option<String>,
        now_micros: i64,
    ) -> Result<ArchivalRecord, AgreementError> {
        self.require_same_company(actor_company_id)?;
        match self.state {
            AgreementState::Terminated | AgreementState::Expired => {}
            other => {
                return Err(AgreementError::InvalidStateTransition {
                    from: other,
                    action: "archive",
                });
            }
        }
        if let Some(ref date) = retention_until {
            parse_iso_date(date, "archival.retention_until")?;
        }

        let mut checksums = BTreeSet::new();
        if let Some(ref signed) = self.signed_copy {
            checksums.insert(signed.signed_file_checksum.to_lowercase());
        }
        for ver in &self.effective_versions {
            checksums.insert(ver.signed_copy_checksum.to_lowercase());
        }
        for commitment in &self.commitments {
            for ev in &commitment.evidence {
                if let Some(ref c) = ev.checksum {
                    checksums.insert(c.to_lowercase());
                }
            }
        }

        let record = ArchivalRecord {
            archived_at_micros: now_micros,
            archived_by: actor.trim().to_string(),
            retention_until,
            preserved_artifact_checksums: checksums.into_iter().collect(),
        };
        self.archival = Some(record.clone());
        self.state = AgreementState::Archived;
        self.push_audit(
            now_micros,
            actor,
            "archive_agreement",
            format!(
                "archived agreement with {} preserved artifact checksum(s)",
                record.preserved_artifact_checksums.len()
            ),
        );
        Ok(record)
    }

    /// Return the current numbered revision.
    pub fn current_revision(&self) -> Result<&AgreementRevision, AgreementError> {
        self.revision(self.current_revision_number)
    }

    /// Return a specific numbered revision.
    pub fn revision(&self, revision_number: u32) -> Result<&AgreementRevision, AgreementError> {
        self.revisions
            .iter()
            .find(|r| r.revision_number == revision_number)
            .ok_or(AgreementError::RevisionNotFound { revision_number })
    }

    /// Return the currently active effective version, if activated.
    #[must_use]
    pub fn active_effective_version_record(&self) -> Option<&EffectiveVersion> {
        let active_num = self.active_effective_version?;
        self.effective_versions
            .iter()
            .find(|v| v.effective_version_number == active_num)
    }

    /// Return a specific effective version (including immutable superseded historical versions).
    #[must_use]
    pub fn effective_version(&self, version_number: u32) -> Option<&EffectiveVersion> {
        self.effective_versions
            .iter()
            .find(|v| v.effective_version_number == version_number)
    }

    /// Verify there is a currently valid approval matching the current revision and fingerprint.
    pub fn require_current_valid_approval(&self) -> Result<&ApprovalRecord, AgreementError> {
        let revision = self.current_revision()?;
        let expected_fp = self.compute_approval_fingerprint(revision);
        self.approvals
            .iter()
            .rev()
            .find(|approval| {
                approval.valid
                    && approval.revision_number == revision.revision_number
                    && approval.approval_fingerprint == expected_fp
                    && approval.approver_company_id == self.company_id
                    && !approval
                        .approver_actor
                        .eq_ignore_ascii_case(&self.requester_actor)
                    && !approval
                        .approver_actor
                        .eq_ignore_ascii_case(&revision.author_actor)
            })
            .ok_or_else(|| {
                AgreementError::ApprovalRequired(format!(
                    "no valid independent approval for revision {}",
                    revision.revision_number
                ))
            })
    }

    /// Compute the deterministic approval fingerprint for a revision.
    #[must_use]
    pub fn compute_approval_fingerprint(&self, revision: &AgreementRevision) -> String {
        let mut signers: Vec<String> = self
            .required_signers
            .iter()
            .map(|s| normalize_email(&s.email))
            .collect();
        signers.sort();
        signers.dedup();
        let mut hasher = Sha256::new();
        hasher.update(format!(
            "org:{}|company:{}|agreement:{}|rev:{}|hash:{}|signers:{}",
            self.organization_id,
            self.company_id,
            self.agreement_id,
            revision.revision_number,
            revision.content_hash,
            signers.join(",")
        ));
        hex::encode(hasher.finalize())
    }

    fn require_same_company(&self, actor_company_id: u64) -> Result<(), AgreementError> {
        if actor_company_id != self.company_id {
            return Err(AgreementError::CrossCompanyActorRejected {
                expected: self.company_id,
                actual: actor_company_id,
            });
        }
        Ok(())
    }

    fn invalidate_approvals(&mut self, reason: &str, now_micros: i64) -> bool {
        let mut changed = false;
        for approval in &mut self.approvals {
            if approval.valid {
                approval.valid = false;
                approval.invalidated_reason = Some(reason.to_string());
                approval.invalidated_at_micros = Some(now_micros);
                changed = true;
            }
        }
        changed
    }

    fn push_audit(
        &mut self,
        occurred_at_micros: i64,
        actor: &str,
        action: &str,
        detail: impl Into<String>,
    ) {
        let seq = (self.audit_trail.len() as u64) + 1;
        self.audit_trail.push(AgreementAuditEvent {
            seq,
            occurred_at_micros,
            actor: actor.trim().to_string(),
            action: action.to_string(),
            detail: detail.into(),
        });
    }
}

/// Read an embedded `CommercialAgreement` from a `Document.metadata` JSON string.
pub fn read_agreement_metadata(
    metadata: Option<&str>,
) -> Result<Option<CommercialAgreement>, String> {
    let Some(raw) = metadata else {
        return Ok(None);
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return Ok(None);
    };
    let Some(value) = map.get(COMMERCIAL_AGREEMENT_METADATA_KEY) else {
        return Ok(None);
    };
    serde_json::from_value(value.clone())
        .map(Some)
        .map_err(|err| format!("invalid commercial agreement metadata: {err}"))
}

/// Write an updated `CommercialAgreement` into a `Document.metadata` JSON string,
/// preserving unrelated keys.
pub fn write_agreement_metadata(
    existing_metadata: Option<&str>,
    agreement: &CommercialAgreement,
) -> Result<String, String> {
    let mut map = match existing_metadata.and_then(|raw| serde_json::from_str::<Value>(raw).ok()) {
        Some(Value::Object(obj)) => obj,
        _ => Map::new(),
    };
    let encoded = serde_json::to_value(agreement)
        .map_err(|err| format!("failed to serialize commercial agreement: {err}"))?;
    map.insert(COMMERCIAL_AGREEMENT_METADATA_KEY.to_string(), encoded);
    serde_json::to_string(&map)
        .map_err(|err| format!("failed to encode document metadata json: {err}"))
}

/// Server-side metadata guard invoked from `documents::update_document`.
///
/// - Leaves all non-agreement documents completely untouched (`Ok(None)`).
/// - Validates company scope, rejects forged self-approval, and automatically invalidates prior
///   approval if clauses or terms changed relative to the previous snapshot.
pub(crate) fn validate_document_agreement_metadata_update(
    previous_metadata: Option<&str>,
    next_metadata: Option<&str>,
    actor: &str,
    company_id: Option<u64>,
    now_micros: i64,
) -> Result<Option<String>, String> {
    let prev = read_agreement_metadata(previous_metadata)?;
    let next = read_agreement_metadata(next_metadata)?;

    let Some(mut next_agr) = next else {
        // Prevent silent stripping of an active/effective commercial agreement marker.
        if let Some(prev_agr) = prev {
            if matches!(
                prev_agr.state,
                AgreementState::Effective
                    | AgreementState::Expiring
                    | AgreementState::Renewed
                    | AgreementState::Archived
            ) {
                return Err(
                    "cannot remove commercial agreement metadata from an active or archived agreement"
                        .to_string(),
                );
            }
        }
        return Ok(None);
    };

    if let Some(cid) = company_id {
        if next_agr.company_id != cid {
            return Err(AgreementError::CrossCompanyActorRejected {
                expected: cid,
                actual: next_agr.company_id,
            }
            .to_string());
        }
    }

    // Reject forged valid self-approvals or cross-company approvals in metadata payloads.
    let current_rev = next_agr.current_revision().map_err(String::from)?.clone();
    for approval in &next_agr.approvals {
        if approval.valid {
            if approval.approver_company_id != next_agr.company_id {
                return Err(AgreementError::CrossCompanyActorRejected {
                    expected: next_agr.company_id,
                    actual: approval.approver_company_id,
                }
                .to_string());
            }
            if approval
                .approver_actor
                .eq_ignore_ascii_case(&next_agr.requester_actor)
                || approval
                    .approver_actor
                    .eq_ignore_ascii_case(&current_rev.author_actor)
            {
                return Err(AgreementError::SelfApprovalForbidden {
                    actor: approval.approver_actor.clone(),
                }
                .to_string());
            }
        }
    }

    // If clauses or terms changed relative to previous metadata, automatically invalidate any
    // carried-over prior approval.
    if let Some(prev_agr) = prev {
        if let (Ok(prev_rev), Ok(curr_rev)) =
            (prev_agr.current_revision(), next_agr.current_revision())
        {
            let diff = compare_revision_pair(prev_rev, curr_rev);
            let content_changed = !diff.clause_diffs.is_empty() || !diff.term_diffs.is_empty();
            if content_changed {
                let mut invalidated = false;
                for approval in &mut next_agr.approvals {
                    if approval.valid && approval.revision_number <= prev_rev.revision_number {
                        approval.valid = false;
                        approval.invalidated_reason = Some(
                            "clause or commercial term edit invalidated prior approval".to_string(),
                        );
                        approval.invalidated_at_micros = Some(now_micros);
                        invalidated = true;
                    }
                }
                if invalidated
                    && matches!(
                        next_agr.state,
                        AgreementState::ApprovedForSignature | AgreementState::AwaitingSignatures
                    )
                {
                    next_agr.state = AgreementState::InNegotiation;
                    next_agr.active_esign_intent = None;
                    next_agr.push_audit(
                        now_micros,
                        actor,
                        "invalidate_prior_approval",
                        "server guard invalidated prior approval after clause/term change",
                    );
                }
                let rewritten = write_agreement_metadata(next_metadata, &next_agr)?;
                return Ok(Some(rewritten));
            }
        }
    }

    Ok(None)
}

/// Optional callback envelope payload extracted from `CompleteDocumentSignatureRequestParams.metadata`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureCallbackMetadata {
    pub provider_event_id: String,
    pub approved_revision_number: Option<u32>,
    pub verified_base_content_hash: Option<String>,
    pub verified_signers: Option<Vec<String>>,
}

/// Extract callback metadata from `DocumentSignatureRequest` or completion params metadata.
#[must_use]
pub fn extract_signature_callback_metadata(
    metadata: Option<&str>,
) -> Option<SignatureCallbackMetadata> {
    let raw = metadata?;
    let Value::Object(map) = serde_json::from_str::<Value>(raw).ok()? else {
        return None;
    };
    if let Some(nested) = map.get(ESIGN_CALLBACK_METADATA_KEY) {
        if let Ok(parsed) = serde_json::from_value::<SignatureCallbackMetadata>(nested.clone()) {
            if !parsed.provider_event_id.trim().is_empty() {
                return Some(parsed);
            }
        }
    }
    let event_id = map
        .get("providerEventId")
        .or_else(|| map.get("idempotencyKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let approved_revision_number = map
        .get("approvedRevisionNumber")
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    let verified_base_content_hash = map
        .get("verifiedBaseContentHash")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase());
    let verified_signers = map
        .get("verifiedSigners")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(normalize_email)
                .filter(|s| !s.is_empty())
                .collect()
        });
    Some(SignatureCallbackMetadata {
        provider_event_id: event_id.to_string(),
        approved_revision_number,
        verified_base_content_hash,
        verified_signers,
    })
}

/// Check whether `existing_metadata` already recorded the given `provider_event_id`.
#[must_use]
pub fn metadata_has_processed_event(
    existing_metadata: Option<&str>,
    provider_event_id: &str,
) -> bool {
    let Some(raw) = existing_metadata else {
        return false;
    };
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    if let Some(Value::Array(events)) = map.get("processedProviderEventIds") {
        if events
            .iter()
            .filter_map(Value::as_str)
            .any(|seen| seen == provider_event_id)
        {
            return true;
        }
    }
    extract_signature_callback_metadata(Some(raw))
        .is_some_and(|meta| meta.provider_event_id == provider_event_id)
}

/// Record a processed `provider_event_id` in `DocumentSignatureRequest.metadata` for idempotency.
pub fn record_processed_event_in_metadata(
    existing_metadata: Option<&str>,
    provider_event_id: &str,
) -> Result<String, String> {
    let mut map = match existing_metadata.and_then(|raw| serde_json::from_str::<Value>(raw).ok()) {
        Some(Value::Object(obj)) => obj,
        _ => Map::new(),
    };
    let mut ids: Vec<String> = map
        .get("processedProviderEventIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();
    if !ids.iter().any(|existing| existing == provider_event_id) {
        ids.push(provider_event_id.to_string());
    }
    map.insert(
        "processedProviderEventIds".to_string(),
        Value::Array(ids.into_iter().map(Value::String).collect()),
    );
    serde_json::to_string(&map)
        .map_err(|err| format!("failed to serialize signature request metadata: {err}"))
}

// ============================================================================
// DETERMINISTIC COMPARISON, HASHING, AND VALIDATION HELPERS
// ============================================================================

/// Compute canonical SHA-256 hex digest of a revision's clauses and commercial terms.
#[must_use]
pub fn compute_revision_content_hash(
    revision_number: u32,
    clauses: &[CommercialClause],
    terms: &CommercialTerms,
) -> String {
    let mut sorted_clauses: Vec<&CommercialClause> = clauses.iter().collect();
    sorted_clauses.sort_by(|a, b| a.clause_id.cmp(&b.clause_id));

    let mut hasher = Sha256::new();
    hasher.update(format!("rev:{revision_number}\n"));
    hasher.update(format!(
        "terms:currency={}|value={:?}|effective={:?}|end={:?}|auto_renew={}|notice_days={:?}|renewal_months={:?}|law={:?}\n",
        terms.currency,
        terms.total_value_minor,
        terms.effective_date,
        terms.term_end_date,
        terms.auto_renews,
        terms.notice_window_days,
        terms.renewal_term_months,
        terms.governing_law
    ));
    for clause in sorted_clauses {
        hasher.update(format!(
            "clause:id={}|title={}|cat={:?}|material={}|body={}\n",
            clause.clause_id, clause.title, clause.category, clause.material, clause.body
        ));
    }
    hex::encode(hasher.finalize())
}

fn compute_effective_version_fingerprint(
    agreement_id: &str,
    effective_version_number: u32,
    source_revision_number: u32,
    content_hash: &str,
    signed_copy_checksum: &str,
    authority_ref: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(format!(
        "agreement:{agreement_id}|eff_v:{effective_version_number}|rev:{source_revision_number}|content:{content_hash}|signed:{signed_copy_checksum}|auth:{authority_ref}"
    ));
    hex::encode(hasher.finalize())
}

/// Compare two `AgreementRevision` snapshots deterministically.
#[must_use]
pub fn compare_revision_pair(
    from: &AgreementRevision,
    to: &AgreementRevision,
) -> RevisionComparison {
    let prev_map: BTreeMap<&str, &CommercialClause> = from
        .clauses
        .iter()
        .map(|c| (c.clause_id.as_str(), c))
        .collect();
    let curr_map: BTreeMap<&str, &CommercialClause> = to
        .clauses
        .iter()
        .map(|c| (c.clause_id.as_str(), c))
        .collect();

    let mut all_ids: BTreeSet<&str> = BTreeSet::new();
    all_ids.extend(prev_map.keys().copied());
    all_ids.extend(curr_map.keys().copied());

    let mut clause_diffs = Vec::new();
    for id in all_ids {
        match (prev_map.get(id), curr_map.get(id)) {
            (None, Some(curr)) => {
                clause_diffs.push(ClauseDiffEntry {
                    clause_id: curr.clause_id.clone(),
                    title: curr.title.clone(),
                    kind: ClauseDiffKind::Added,
                    material: curr.material,
                    previous_body: None,
                    current_body: Some(curr.body.clone()),
                });
            }
            (Some(prev), None) => {
                clause_diffs.push(ClauseDiffEntry {
                    clause_id: prev.clause_id.clone(),
                    title: prev.title.clone(),
                    kind: ClauseDiffKind::Removed,
                    material: prev.material,
                    previous_body: Some(prev.body.clone()),
                    current_body: None,
                });
            }
            (Some(prev), Some(curr)) => {
                if prev.body != curr.body
                    || prev.title != curr.title
                    || prev.category != curr.category
                    || prev.material != curr.material
                {
                    clause_diffs.push(ClauseDiffEntry {
                        clause_id: curr.clause_id.clone(),
                        title: curr.title.clone(),
                        kind: ClauseDiffKind::Modified,
                        material: prev.material || curr.material,
                        previous_body: Some(prev.body.clone()),
                        current_body: Some(curr.body.clone()),
                    });
                }
            }
            (None, None) => {}
        }
    }

    let mut term_diffs = Vec::new();
    push_term_diff(
        &mut term_diffs,
        "currency",
        Some(from.terms.currency.clone()),
        Some(to.terms.currency.clone()),
    );
    push_term_diff(
        &mut term_diffs,
        "total_value_minor",
        from.terms.total_value_minor.map(|v| v.to_string()),
        to.terms.total_value_minor.map(|v| v.to_string()),
    );
    push_term_diff(
        &mut term_diffs,
        "effective_date",
        from.terms.effective_date.clone(),
        to.terms.effective_date.clone(),
    );
    push_term_diff(
        &mut term_diffs,
        "term_end_date",
        from.terms.term_end_date.clone(),
        to.terms.term_end_date.clone(),
    );
    push_term_diff(
        &mut term_diffs,
        "auto_renews",
        Some(from.terms.auto_renews.to_string()),
        Some(to.terms.auto_renews.to_string()),
    );
    push_term_diff(
        &mut term_diffs,
        "notice_window_days",
        from.terms.notice_window_days.map(|v| v.to_string()),
        to.terms.notice_window_days.map(|v| v.to_string()),
    );
    push_term_diff(
        &mut term_diffs,
        "renewal_term_months",
        from.terms.renewal_term_months.map(|v| v.to_string()),
        to.terms.renewal_term_months.map(|v| v.to_string()),
    );
    push_term_diff(
        &mut term_diffs,
        "governing_law",
        from.terms.governing_law.clone(),
        to.terms.governing_law.clone(),
    );

    let has_material_changes =
        !term_diffs.is_empty() || clause_diffs.iter().any(|entry| entry.material);

    RevisionComparison {
        from_revision: from.revision_number,
        to_revision: to.revision_number,
        clause_diffs,
        term_diffs,
        has_material_changes,
    }
}

fn push_term_diff(
    diffs: &mut Vec<TermDiffEntry>,
    field: &str,
    previous_value: Option<String>,
    current_value: Option<String>,
) {
    if previous_value != current_value {
        diffs.push(TermDiffEntry {
            field: field.to_string(),
            previous_value,
            current_value,
        });
    }
}

pub(crate) fn validate_sha256_hex(checksum: &str, field: &str) -> Result<(), AgreementError> {
    let trimmed = checksum.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(AgreementError::Validation(format!(
            "{field} must be a 64-character sha-256 hex digest"
        )));
    }
    Ok(())
}

pub(crate) fn parse_iso_date(
    value: &str,
    field: &str,
) -> Result<chrono::NaiveDate, AgreementError> {
    chrono::NaiveDate::parse_from_str(value.trim(), "%Y-%m-%d").map_err(|_| {
        AgreementError::InvalidDate {
            field: field.to_string(),
            value: value.to_string(),
        }
    })
}

fn format_micros_as_iso_date(micros: i64) -> String {
    let secs = micros.div_euclid(1_000_000);
    chrono::DateTime::from_timestamp(secs, 0)
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "1970-01-01".to_string())
}

fn normalize_email(email: &str) -> String {
    email.trim().to_ascii_lowercase()
}

fn validate_terms(terms: &CommercialTerms) -> Result<(), AgreementError> {
    if terms.currency.trim().is_empty() {
        return Err(AgreementError::Validation(
            "commercial terms currency is required".to_string(),
        ));
    }
    let start = match terms.effective_date.as_deref() {
        Some(d) => Some(parse_iso_date(d, "terms.effective_date")?),
        None => None,
    };
    let end = match terms.term_end_date.as_deref() {
        Some(d) => Some(parse_iso_date(d, "terms.term_end_date")?),
        None => None,
    };
    if let (Some(s), Some(e)) = (start, end) {
        if e < s {
            return Err(AgreementError::Validation(
                "term_end_date cannot precede effective_date".to_string(),
            ));
        }
    }
    Ok(())
}

fn normalize_clauses(
    clauses: Vec<CommercialClause>,
) -> Result<Vec<CommercialClause>, AgreementError> {
    let mut seen = BTreeSet::new();
    let mut normalized = Vec::with_capacity(clauses.len());
    for mut clause in clauses {
        clause.clause_id = clause.clause_id.trim().to_string();
        clause.title = clause.title.trim().to_string();
        if clause.clause_id.is_empty() {
            return Err(AgreementError::Validation(
                "clause_id is required".to_string(),
            ));
        }
        if clause.title.is_empty() {
            return Err(AgreementError::Validation(format!(
                "title is required for clause '{}'",
                clause.clause_id
            )));
        }
        if !seen.insert(clause.clause_id.clone()) {
            return Err(AgreementError::Validation(format!(
                "duplicate clause_id '{}'",
                clause.clause_id
            )));
        }
        normalized.push(clause);
    }
    normalized.sort_by(|a, b| a.clause_id.cmp(&b.clause_id));
    Ok(normalized)
}

fn normalize_signers(signers: Vec<RequiredSigner>) -> Result<Vec<RequiredSigner>, AgreementError> {
    let mut seen = BTreeSet::new();
    let mut out = Vec::with_capacity(signers.len());
    for mut signer in signers {
        signer.email = normalize_email(&signer.email);
        if signer.email.is_empty() || !signer.email.contains('@') {
            return Err(AgreementError::Validation(format!(
                "invalid signer email '{}'",
                signer.email
            )));
        }
        if seen.insert(signer.email.clone()) {
            out.push(signer);
        }
    }
    out.sort_by(|a, b| a.email.cmp(&b.email));
    Ok(out)
}

fn normalize_erp_links(mut links: Vec<ErpRecordLink>) -> Vec<ErpRecordLink> {
    links.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.record_id.cmp(&b.record_id)));
    links.dedup_by(|a, b| a.kind == b.kind && a.record_id == b.record_id);
    links
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_terms() -> CommercialTerms {
        CommercialTerms {
            currency: "USD".to_string(),
            total_value_minor: Some(120_000_00),
            effective_date: Some("2028-01-01".to_string()),
            term_end_date: Some("2028-12-31".to_string()),
            auto_renews: true,
            notice_window_days: Some(60),
            renewal_term_months: Some(12),
            governing_law: Some("New York".to_string()),
        }
    }

    fn sample_clauses() -> Vec<CommercialClause> {
        vec![
            CommercialClause {
                clause_id: "1.1".to_string(),
                title: "Pricing and Payment".to_string(),
                category: ClauseCategory::Payment,
                body: "Net 30 days from invoice receipt.".to_string(),
                material: true,
            },
            CommercialClause {
                clause_id: "8.2".to_string(),
                title: "Auto-Renewal and Notice".to_string(),
                category: ClauseCategory::Notice,
                body: "Renews annually unless 60 days prior written notice is given.".to_string(),
                material: true,
            },
        ]
    }

    fn sample_signers() -> Vec<RequiredSigner> {
        vec![
            RequiredSigner {
                email: "cfo@tenant.example".to_string(),
                name: "Tenant CFO".to_string(),
                role: "Authorized Signatory".to_string(),
                side: SignerSide::Tenant,
                signed: false,
                signed_at_micros: None,
                signature_reference: None,
            },
            RequiredSigner {
                email: "vp@supplier.example".to_string(),
                name: "Supplier VP".to_string(),
                role: "VP Sales".to_string(),
                side: SignerSide::Counterparty,
                signed: false,
                signed_at_micros: None,
                signature_reference: None,
            },
        ]
    }

    fn build_sample_agreement() -> CommercialAgreement {
        CommercialAgreement::create(CreateAgreementInput {
            agreement_id: "agr-msa-2028-01".to_string(),
            organization_id: 1,
            company_id: 10,
            document_id: Some(42),
            title: "Acme Logistics Master Supply Agreement".to_string(),
            tenant_role: TenantRole::Buyer,
            counterparty: Counterparty {
                contact_id: 500,
                display_name: "Acme Logistics Ltd".to_string(),
                role: CounterpartyRole::Supplier,
                signatory_name: Some("Supplier VP".to_string()),
                signatory_email: Some("vp@supplier.example".to_string()),
                signatory_capacity: Some("VP Sales".to_string()),
            },
            erp_links: vec![
                ErpRecordLink {
                    kind: ErpRecordKind::PurchaseOrder,
                    record_id: 9001,
                    reference: Some("PO-2028-001".to_string()),
                },
                ErpRecordLink {
                    kind: ErpRecordKind::Proposal,
                    record_id: 301,
                    reference: Some("PROP-301".to_string()),
                },
            ],
            requester_actor: "alice@tenant.example".to_string(),
            initial_clauses: sample_clauses(),
            initial_terms: sample_terms(),
            required_signers: sample_signers(),
            created_at_micros: 1_830_297_600_000_000,
        })
        .expect("sample agreement should construct")
    }

    #[test]
    fn agr01_independent_approval_rejects_self_approval_and_cross_company_actor() {
        let mut agr = build_sample_agreement();
        agr.submit_for_review("alice@tenant.example", 10, 1_830_298_000_000_000)
            .expect("submit should succeed");

        // Author / requester cannot self-approve.
        let self_err =
            agr.approve_current_revision("alice@tenant.example", 10, 1_830_299_000_000_000);
        assert!(matches!(
            self_err,
            Err(AgreementError::SelfApprovalForbidden { .. })
        ));

        // Cross-company actor is rejected.
        let cross_err =
            agr.approve_current_revision("bob@other-company.example", 99, 1_830_299_000_000_000);
        assert!(matches!(
            cross_err,
            Err(AgreementError::CrossCompanyActorRejected {
                expected: 10,
                actual: 99
            })
        ));

        // Independent approver in the same company succeeds.
        let approval = agr
            .approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("independent approval should succeed");
        assert!(approval.valid);
        assert_eq!(approval.revision_number, 1);
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);
    }

    #[test]
    fn agr01_clause_edit_invalidates_prior_approval_and_requires_fresh_independent_approval() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("initial independent approval");
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);
        assert!(agr.require_current_valid_approval().is_ok());

        // Edit clause 1.1 and total value.
        let mut updated_clauses = sample_clauses();
        updated_clauses[0].body = "Net 15 days from invoice receipt with 2% late fee.".to_string();
        let mut updated_terms = sample_terms();
        updated_terms.total_value_minor = Some(135_000_00);

        let diff = agr
            .edit_revision(
                "negotiator@tenant.example",
                10,
                "Counterparty revised payment terms and contract value",
                updated_clauses,
                updated_terms,
                1_830_310_000_000_000,
            )
            .expect("edit revision should succeed");

        assert_eq!(diff.from_revision, 1);
        assert_eq!(diff.to_revision, 2);
        assert!(diff.has_material_changes);
        assert_eq!(diff.clause_diffs.len(), 1);
        assert_eq!(diff.clause_diffs[0].clause_id, "1.1");
        assert_eq!(diff.clause_diffs[0].kind, ClauseDiffKind::Modified);
        assert_eq!(diff.term_diffs.len(), 1);
        assert_eq!(diff.term_diffs[0].field, "total_value_minor");

        // Prior approval is automatically invalidated and state reset to InNegotiation.
        assert_eq!(agr.state, AgreementState::InNegotiation);
        assert!(!agr.approvals[0].valid);
        assert!(agr.approvals[0].invalidated_reason.is_some());
        assert!(agr.require_current_valid_approval().is_err());

        // Revision 2 author cannot self-approve.
        assert!(matches!(
            agr.approve_current_revision("negotiator@tenant.example", 10, 1_830_320_000_000_000),
            Err(AgreementError::SelfApprovalForbidden { .. })
        ));

        // Fresh independent approval restores ApprovedForSignature on revision 2.
        let fresh = agr
            .approve_current_revision("cfo@tenant.example", 10, 1_830_325_000_000_000)
            .expect("fresh independent approval should succeed");
        assert!(fresh.valid);
        assert_eq!(fresh.revision_number, 2);
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);
    }

    #[test]
    fn agr01_activation_guard_blocks_missing_signatures_and_hash_or_revision_mismatch() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("approval");
        let approved_hash = agr.current_revision().expect("rev 1").content_hash.clone();
        let valid_checksum = "a".repeat(64);

        // 1. Mismatched revision number blocks activation.
        let wrong_rev = agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(7),
                approved_revision_number: 2,
                approved_content_hash: approved_hash.clone(),
                signed_file_checksum: valid_checksum.clone(),
                verified_base_content_hash: approved_hash.clone(),
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec![
                    "cfo@tenant.example".to_string(),
                    "vp@supplier.example".to_string(),
                ],
                verified_at_micros: 1_830_350_000_000_000,
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            1_830_350_000_000_000,
        );
        assert!(matches!(
            wrong_rev,
            Err(AgreementError::SignedCopyRevisionMismatch {
                expected: 1,
                actual: 2
            })
        ));
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);

        // 2. Mismatched content hash blocks activation.
        let wrong_hash = agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(7),
                approved_revision_number: 1,
                approved_content_hash: approved_hash.clone(),
                signed_file_checksum: valid_checksum.clone(),
                verified_base_content_hash: "f".repeat(64),
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec![
                    "cfo@tenant.example".to_string(),
                    "vp@supplier.example".to_string(),
                ],
                verified_at_micros: 1_830_350_000_000_000,
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            1_830_350_000_000_000,
        );
        assert!(matches!(
            wrong_hash,
            Err(AgreementError::SignedCopyContentMismatch { .. })
        ));
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);

        // 3. Missing required signer blocks activation.
        let missing_sig = agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(7),
                approved_revision_number: 1,
                approved_content_hash: approved_hash.clone(),
                signed_file_checksum: valid_checksum.clone(),
                verified_base_content_hash: approved_hash.clone(),
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec!["cfo@tenant.example".to_string()],
                verified_at_micros: 1_830_350_000_000_000,
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            1_830_350_000_000_000,
        );
        assert!(matches!(
            missing_sig,
            Err(AgreementError::MissingRequiredSignatures { missing })
                if missing == vec!["vp@supplier.example".to_string()]
        ));
        assert_eq!(agr.state, AgreementState::ApprovedForSignature);

        // 4. Disabled e-sign connector fails gracefully while manual signed-copy upload succeeds.
        let disabled = DisabledESignConnector::new("docusign", "provider disabled by tenant");
        assert!(matches!(
            agr.dispatch_esign_envelope(
                &disabled,
                "env-1",
                "ops@tenant.example",
                10,
                1_830_351_000_000_000
            ),
            Err(AgreementError::ConnectorUnavailable { .. })
        ));
        let eff = agr
            .record_signed_copy_and_activate(
                SignedCopyIntake {
                    intake_mode: SigningIntakeMode::ManualUpload,
                    document_version_id: Some(8),
                    approved_revision_number: 1,
                    approved_content_hash: approved_hash.clone(),
                    signed_file_checksum: valid_checksum,
                    verified_base_content_hash: approved_hash,
                    provider_name: None,
                    external_envelope_id: None,
                    provider_event_id: None,
                    verified_signers: vec![
                        "CFO@TENANT.EXAMPLE".to_string(),
                        "vp@supplier.example".to_string(),
                    ],
                    verified_at_micros: 1_830_360_000_000_000,
                    verified_by: "ops@tenant.example".to_string(),
                },
                "ops@tenant.example",
                10,
                1_830_360_000_000_000,
            )
            .expect("verified manual signed copy must activate");
        assert_eq!(eff.effective_version_number, 1);
        assert_eq!(agr.state, AgreementState::Effective);
        assert_eq!(agr.effective_versions.len(), 1);
    }

    #[test]
    fn agr01_esign_callback_is_idempotent_and_prevents_duplicate_activation() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("approval");
        let approved_hash = agr.current_revision().expect("rev 1").content_hash.clone();

        let connector = StandardESignConnector::enabled("docusign");
        let intent = agr
            .dispatch_esign_envelope(
                &connector,
                "env-docusign-001",
                "ops@tenant.example",
                10,
                1_830_310_000_000_000,
            )
            .expect("dispatch should succeed");
        assert_eq!(intent.external_envelope_id, "env-docusign-001");
        assert_eq!(agr.state, AgreementState::AwaitingSignatures);

        let callback = ESignCallbackEvent {
            provider: "docusign".to_string(),
            provider_event_id: "evt-complete-001".to_string(),
            external_envelope_id: "env-docusign-001".to_string(),
            organization_id: 1,
            company_id: 10,
            status: ESignCallbackStatus::Completed,
            approved_revision_number: 1,
            verified_base_content_hash: approved_hash.clone(),
            signed_file_checksum: Some("b".repeat(64)),
            document_version_id: Some(11),
            verified_signers: vec![
                "cfo@tenant.example".to_string(),
                "vp@supplier.example".to_string(),
            ],
            reason: None,
        };

        let first = agr
            .handle_esign_callback(callback.clone(), 1_830_320_000_000_000)
            .expect("first callback should activate");
        assert_eq!(
            first,
            ESignCallbackOutcome::Activated {
                effective_version_number: 1
            }
        );
        assert_eq!(agr.effective_versions.len(), 1);

        // Replay with exact same provider_event_id -> DuplicateIgnored, no duplicate activation.
        let replay_same_event = agr
            .handle_esign_callback(callback.clone(), 1_830_321_000_000_000)
            .expect("duplicate callback must be idempotent");
        assert_eq!(
            replay_same_event,
            ESignCallbackOutcome::DuplicateIgnored {
                original_event_id: "evt-complete-001".to_string()
            }
        );
        assert_eq!(agr.effective_versions.len(), 1);

        // Replay with a new event ID for the same already-completed envelope -> DuplicateIgnored.
        let mut replay_same_envelope = callback;
        replay_same_envelope.provider_event_id = "evt-complete-002-retry".to_string();
        let second = agr
            .handle_esign_callback(replay_same_envelope, 1_830_322_000_000_000)
            .expect("duplicate envelope completion must be idempotent");
        assert_eq!(
            second,
            ESignCallbackOutcome::DuplicateIgnored {
                original_event_id: "evt-complete-001".to_string()
            }
        );
        assert_eq!(agr.effective_versions.len(), 1);
    }

    #[test]
    fn agr02_effective_version_lineage_keeps_prior_versions_immutable_and_inspectable() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("approve");
        let hash = agr.current_revision().expect("rev 1").content_hash.clone();
        agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(1),
                approved_revision_number: 1,
                approved_content_hash: hash.clone(),
                signed_file_checksum: "c".repeat(64),
                verified_base_content_hash: hash,
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec![
                    "cfo@tenant.example".to_string(),
                    "vp@supplier.example".to_string(),
                ],
                verified_at_micros: 1_830_320_000_000_000,
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            1_830_320_000_000_000,
        )
        .expect("activate");

        let v1_before = agr.effective_version(1).expect("v1").clone();
        let mut amended_terms = sample_terms();
        amended_terms.notice_window_days = Some(90);
        let mut amended_clauses = sample_clauses();
        amended_clauses[1].body =
            "Renews annually unless 90 days prior written notice is given.".to_string();

        let applied = agr
            .apply_effective_amendment(
                ApplyAmendmentInput {
                    amendment_id: "amd-2028-01".to_string(),
                    title: "Amendment #1 — Extended Notice Window".to_string(),
                    effective_date: "2028-06-01".to_string(),
                    changes_summary: "Increased notice window from 60 to 90 days".to_string(),
                    new_terms: amended_terms,
                    updated_clauses: amended_clauses,
                    signed_copy_checksum: "d".repeat(64),
                },
                "counsel@tenant.example",
                10,
                1_843_430_400_000_000,
            )
            .expect("amendment should apply");

        assert_eq!(applied.previous_effective_version, 1);
        assert_eq!(applied.new_effective_version, 2);
        assert_eq!(agr.active_effective_version, Some(2));
        assert_eq!(agr.effective_versions.len(), 2);

        // Prior v1 snapshot remains completely immutable and inspectable.
        let v1_after = agr.effective_version(1).expect("v1 still present");
        assert_eq!(v1_after.terms_snapshot, v1_before.terms_snapshot);
        assert_eq!(v1_after.clauses_snapshot, v1_before.clauses_snapshot);
        assert_eq!(
            v1_after.immutable_fingerprint,
            v1_before.immutable_fingerprint
        );
        assert_eq!(v1_after.superseded_by_version, Some(2));
        assert!(v1_after.superseded_at_micros.is_some());

        // Active v2 carries amended notice window.
        let v2 = agr.active_effective_version_record().expect("active v2");
        assert_eq!(v2.effective_version_number, 2);
        assert_eq!(v2.terms_snapshot.notice_window_days, Some(90));
        assert_eq!(v2.superseded_by_version, None);
    }

    #[test]
    fn agr02_termination_and_archival_preserve_surviving_duties_and_signed_artifacts() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("approve");
        let hash = agr.current_revision().expect("rev 1").content_hash.clone();
        agr.record_signed_copy_and_activate(
            SignedCopyIntake {
                intake_mode: SigningIntakeMode::ManualUpload,
                document_version_id: Some(1),
                approved_revision_number: 1,
                approved_content_hash: hash.clone(),
                signed_file_checksum: "e".repeat(64),
                verified_base_content_hash: hash,
                provider_name: None,
                external_envelope_id: None,
                provider_event_id: None,
                verified_signers: vec![
                    "cfo@tenant.example".to_string(),
                    "vp@supplier.example".to_string(),
                ],
                verified_at_micros: 1_830_320_000_000_000,
                verified_by: "ops@tenant.example".to_string(),
            },
            "ops@tenant.example",
            10,
            1_830_320_000_000_000,
        )
        .expect("activate");

        agr.add_commitment(
            AgreementCommitment {
                commitment_id: "cmt-delivery-q4".to_string(),
                clause_ref: "3.1".to_string(),
                title: "Q4 quarterly delivery report".to_string(),
                direction: CommitmentDirection::ExpectedFromCounterparty,
                trigger: "Quarterly".to_string(),
                owner_actor: "ops@tenant.example".to_string(),
                due_date: Some("2028-10-15".to_string()),
                survives_termination: false,
                status: CommitmentStatus::Open,
                evidence: Vec::new(),
            },
            "ops@tenant.example",
            10,
            1_830_400_000_000_000,
        )
        .expect("add non-surviving commitment");

        agr.add_commitment(
            AgreementCommitment {
                commitment_id: "cmt-nda-survival".to_string(),
                clause_ref: "9.4".to_string(),
                title: "3-year post-termination confidentiality".to_string(),
                direction: CommitmentDirection::Mutual,
                trigger: "On termination".to_string(),
                owner_actor: "counsel@tenant.example".to_string(),
                due_date: Some("2031-12-31".to_string()),
                survives_termination: true,
                status: CommitmentStatus::Open,
                evidence: Vec::new(),
            },
            "counsel@tenant.example",
            10,
            1_830_400_000_000_000,
        )
        .expect("add surviving commitment");

        agr.terminate(
            "cfo@tenant.example",
            10,
            "2028-12-31",
            "Non-renewal notice delivered",
            Some(CommitmentEvidence {
                evidence_id: "ev-term-1".to_string(),
                description: "Signed courier delivery receipt".to_string(),
                document_id: Some(77),
                checksum: Some("1".repeat(64)),
                recorded_by: "cfo@tenant.example".to_string(),
                recorded_at_micros: 1_855_000_000_000_000,
            }),
            1_855_000_000_000_000,
        )
        .expect("terminate should succeed");

        assert_eq!(agr.state, AgreementState::Terminated);
        let delivery = agr
            .commitments
            .iter()
            .find(|c| c.commitment_id == "cmt-delivery-q4")
            .expect("delivery commitment");
        assert_eq!(delivery.status, CommitmentStatus::Cancelled);
        let nda = agr
            .commitments
            .iter()
            .find(|c| c.commitment_id == "cmt-nda-survival")
            .expect("surviving commitment");
        assert_eq!(nda.status, CommitmentStatus::Open);

        let archival = agr
            .archive(
                "counsel@tenant.example",
                10,
                Some("2035-12-31".to_string()),
                1_862_000_000_000_000,
            )
            .expect("archive should succeed");
        assert_eq!(agr.state, AgreementState::Archived);
        assert!(archival
            .preserved_artifact_checksums
            .contains(&"e".repeat(64)));
        assert!(!agr.audit_trail.is_empty());
    }

    #[test]
    fn metadata_roundtrip_and_server_guard_invalidate_approval_on_clause_edit() {
        let mut agr = build_sample_agreement();
        agr.approve_current_revision("counsel@tenant.example", 10, 1_830_300_000_000_000)
            .expect("approve");
        let prev_meta =
            write_agreement_metadata(Some(r#"{"customTag":"supply"}"#), &agr).expect("write");

        // Simulate a client updating clauses in metadata while leaving prior approval marked valid.
        let mut tampered = agr.clone();
        tampered.revisions[0].clauses[0].body = "Modified without re-approval".to_string();
        let next_meta = write_agreement_metadata(Some(&prev_meta), &tampered).expect("write next");

        let rewritten = validate_document_agreement_metadata_update(
            Some(&prev_meta),
            Some(&next_meta),
            "editor@tenant.example",
            Some(10),
            1_830_350_000_000_000,
        )
        .expect("guard should rewrite and invalidate")
        .expect("guard must return rewritten metadata");

        let parsed = read_agreement_metadata(Some(&rewritten))
            .expect("parse rewritten")
            .expect("agreement present");
        assert_eq!(parsed.state, AgreementState::InNegotiation);
        assert!(!parsed.approvals[0].valid);
    }
}
