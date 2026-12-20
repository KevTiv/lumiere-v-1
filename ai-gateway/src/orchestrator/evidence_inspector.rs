//! AIH-16: the source and decision inspector, plus the read side of AIH-17
//! (scoped knowledge reuse) and AIH-18 (honest historical state).
//!
//! Given a component, decision, claim or knowledge version, this assembles the
//! persisted chain a reviewer needs — exact passage and version, original
//! author, introducing contribution, adaptations, validation outcome and
//! dependency state — and lists every reason the chain needs review. A source
//! may also be inspected directly by id, without first knowing a claim that
//! cites it: its versions, their lifecycle history and every passage recorded
//! against it, re-authorized the same way.
//!
//! # Access
//!
//! Every read is re-authorized against the viewer's organization/company at
//! request time; nothing relies on the access that existed when a record was
//! written. A source outside the viewer's scope is reduced to an id and an
//! `out_of_scope` marker: no excerpt, title, author, hash or coordinates are
//! returned, so the inspector, and anything cached from it, cannot leak them.
//! `restricted` (access revoked) and `tombstoned` (deleted) passages likewise
//! return no excerpt. Whether the *acting user* may see a source is not
//! modelled yet: scope is organization/company, matching the AIH-15 catalog.
//!
//! # Honesty about history
//!
//! A retained hash without content is reported as `hash_only`, never as full
//! replay, and unavailable originals are explicit. Today's document is never
//! substituted for a version that was superseded or deleted.

use std::collections::{BTreeMap, BTreeSet};

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use serde::Serialize;
use serde_json::Value;
use stdb_client::StdbClient;

#[path = "guide_source_authority.rs"]
mod guide_source_authority;

/// Longest excerpt returned for a passage.
const MAX_EXCERPT_CHARS: usize = 1_000;
/// Longest revision chain followed for an edited/forked component.
const MAX_REVISION_DEPTH: usize = 64;

// ── Row access ───────────────────────────────────────────────────────────────

/// Read access to the evidence tables. Implemented for the STDB client; tests
/// use an in-memory fake.
#[async_trait]
pub trait EvidenceRows: Send + Sync {
    /// Current source resource/body policy, not a capability or saved membership snapshot.
    async fn guide_source_read_allowed(&self, _viewer: Viewer) -> Result<bool> {
        Ok(false)
    }
    async fn row(&self, table: &'static str, id: u64) -> Result<Option<Value>>;
    /// Edges whose dependent is `(dependent_kind, id)`.
    async fn dependencies_of(
        &self,
        organization_id: u64,
        dependent_kind: &'static str,
        id: u64,
    ) -> Result<Vec<Value>>;
    async fn knowledge_entry_by_key(
        &self,
        organization_id: u64,
        company_id: u64,
        entry_key: &str,
    ) -> Result<Option<Value>>;
    async fn knowledge_versions_of(&self, entry_id: u64) -> Result<Vec<Value>>;
    async fn knowledge_reviews_of(&self, version_id: u64) -> Result<Vec<Value>>;
    async fn knowledge_membership(
        &self,
        organization_id: u64,
        company_id: u64,
        actor: ActorIdentity,
    ) -> Result<Option<KnowledgeMembership>> {
        let _ = (organization_id, company_id, actor);
        Ok(None)
    }
    /// The current component of one workflow step, if it has one.
    async fn workflow_step_component(
        &self,
        organization_id: u64,
        company_id: u64,
        workflow_version_id: u64,
        node_key: &str,
    ) -> Result<Option<Value>> {
        let _ = (organization_id, company_id, workflow_version_id, node_key);
        Ok(None)
    }
    /// Claims a person reviewed whose recorded statement is exactly
    /// `statement`, in one organization and company. Bounded; used only to
    /// look for a reusable review, never as authority by itself.
    async fn human_reviewed_claims(
        &self,
        organization_id: u64,
        company_id: u64,
        statement: &str,
    ) -> Result<Vec<Value>> {
        let _ = (organization_id, company_id, statement);
        Ok(Vec::new())
    }
    /// Every version of a source, newest and oldest alike.
    async fn source_versions_of(&self, source_id: u64) -> Result<Vec<Value>> {
        let _ = source_id;
        Ok(Vec::new())
    }
    /// Passages recorded against a source's stable `(source_kind, source_key)`,
    /// scoped to the source's own organization/company — never the viewer's,
    /// so an organization-scoped source's passages are found under whichever
    /// company ingested them.
    async fn passages_of_source(
        &self,
        organization_id: u64,
        company_id: u64,
        source_kind: &str,
        source_key: &str,
    ) -> Result<Vec<Value>> {
        let _ = (organization_id, company_id, source_kind, source_key);
        Ok(Vec::new())
    }
    /// Lifecycle changes (correction, supersession, retraction, access
    /// revocation, deletion) recorded against one source version.
    async fn source_changes_of_version(&self, source_version_id: u64) -> Result<Vec<Value>> {
        let _ = source_version_id;
        Ok(Vec::new())
    }
}

#[async_trait]
impl EvidenceRows for StdbClient {
    async fn guide_source_read_allowed(&self, viewer: Viewer) -> Result<bool> {
        guide_source_authority::allowed(self, viewer).await
    }
    async fn row(&self, table: &'static str, id: u64) -> Result<Option<Value>> {
        let table = evidence_read_view(table)?;
        let rows = self
            .query_sql(&format!("SELECT * FROM {table} WHERE id = {id} LIMIT 1"))
            .await
            .with_context(|| format!("load {table} {id}"))?;
        Ok(rows.into_iter().next())
    }

    async fn dependencies_of(
        &self,
        organization_id: u64,
        dependent_kind: &'static str,
        id: u64,
    ) -> Result<Vec<Value>> {
        self.query_sql(&format!(
            "SELECT * FROM ai_evidence_dependency_read WHERE organization_id = {organization_id} \
             AND dependent_kind = '{dependent_kind}' AND dependent_id = {id}"
        ))
        .await
        .context("load evidence dependencies")
    }

    async fn knowledge_entry_by_key(
        &self,
        organization_id: u64,
        company_id: u64,
        entry_key: &str,
    ) -> Result<Option<Value>> {
        // The key comes from a caller; anything that could not be a stored
        // key resolves to no entry rather than reaching the query.
        if entry_key.trim().is_empty()
            || entry_key.len() > 128
            || entry_key.chars().any(char::is_control)
        {
            return Ok(None);
        }
        let key = entry_key.replace('\'', "''");
        let rows = self
            .query_sql(&format!(
                "SELECT * FROM ai_knowledge_entry_read WHERE organization_id = {organization_id} \
                 AND company_id = {company_id} AND entry_key = '{key}' LIMIT 1"
            ))
            .await
            .context("load knowledge entry")?;
        Ok(rows.into_iter().next())
    }

    async fn knowledge_versions_of(&self, entry_id: u64) -> Result<Vec<Value>> {
        self.query_sql(&format!(
            "SELECT * FROM ai_knowledge_entry_version_read WHERE entry_id = {entry_id}"
        ))
        .await
        .context("load knowledge versions")
    }

    async fn knowledge_reviews_of(&self, version_id: u64) -> Result<Vec<Value>> {
        self.query_sql(&format!(
            "SELECT * FROM ai_knowledge_review_read WHERE version_id = {version_id}"
        ))
        .await
        .context("load knowledge reviews")
    }

    async fn workflow_step_component(
        &self,
        organization_id: u64,
        company_id: u64,
        workflow_version_id: u64,
        node_key: &str,
    ) -> Result<Option<Value>> {
        // A node key is a stable key: anything else could not be stored, so it
        // resolves to no step rather than reaching the query.
        if !is_stable_key(node_key) {
            return Ok(None);
        }
        let rows = self
            .query_sql(&format!(
                "SELECT * FROM ai_artifact_component_read WHERE organization_id = {organization_id} \
                 AND artifact_ref = 'workflow-version:{workflow_version_id}' \
                 AND component_key = 'node:{node_key}' AND status = 'current' LIMIT 2"
            ))
            .await
            .context("load workflow step component")?;
        Ok(rows
            .into_iter()
            .find(|row| number(row, "companyId") == Some(company_id)))
    }

    async fn human_reviewed_claims(
        &self,
        organization_id: u64,
        company_id: u64,
        statement: &str,
    ) -> Result<Vec<Value>> {
        // The statement is a plain string column, so it can be filtered in
        // SQL; every other property is matched in Rust because `Option`
        // columns cannot be.
        if statement.trim().is_empty() || statement.chars().any(char::is_control) {
            return Ok(Vec::new());
        }
        let literal = statement.replace('\'', "''");
        self.query_sql(&format!(
            "SELECT * FROM ai_evidence_claim_read WHERE organization_id = {organization_id} \
             AND company_id = {company_id} AND verification_method = 'human_reviewed' \
             AND statement = '{literal}' LIMIT 200"
        ))
        .await
        .context("load human-reviewed claims")
    }

    async fn knowledge_membership(
        &self,
        organization_id: u64,
        company_id: u64,
        actor: ActorIdentity,
    ) -> Result<Option<KnowledgeMembership>> {
        let rows = self
            .query_sql(&format!(
                "SELECT company_id, department_id FROM user_organization \
                 WHERE organization_id = {organization_id} AND user_identity = {} \
                 AND is_active = true",
                actor.sql_literal()
            ))
            .await
            .context("load knowledge team membership")?;
        let [membership] = rows.as_slice() else {
            return Ok(None);
        };
        if number(membership, "companyId").is_some_and(|id| id != company_id) {
            return Ok(None);
        }
        Ok(Some(KnowledgeMembership {
            department_id: number(membership, "departmentId").filter(|id| *id > 0),
        }))
    }

    async fn source_versions_of(&self, source_id: u64) -> Result<Vec<Value>> {
        self.query_sql(&format!(
            "SELECT * FROM ai_evidence_source_version_read WHERE source_id = {source_id}"
        ))
        .await
        .context("load source versions")
    }

    async fn passages_of_source(
        &self,
        organization_id: u64,
        company_id: u64,
        source_kind: &str,
        source_key: &str,
    ) -> Result<Vec<Value>> {
        if source_kind.trim().is_empty()
            || source_kind.chars().any(char::is_control)
            || source_key.trim().is_empty()
            || source_key.chars().any(char::is_control)
        {
            return Ok(Vec::new());
        }
        let kind = source_kind.replace('\'', "''");
        let key = source_key.replace('\'', "''");
        self.query_sql(&format!(
            "SELECT * FROM ai_evidence_passage_read WHERE organization_id = {organization_id} \
             AND company_id = {company_id} AND source_kind = '{kind}' AND source_key = '{key}'"
        ))
        .await
        .context("load source passages")
    }

    async fn source_changes_of_version(&self, source_version_id: u64) -> Result<Vec<Value>> {
        self.query_sql(&format!(
            "SELECT * FROM ai_evidence_source_change_read WHERE source_version_id = {source_version_id}"
        ))
        .await
        .context("load source version changes")
    }
}

/// Resolve only the private evidence tables used by the inspector.
fn evidence_read_view(table: &str) -> Result<&'static str> {
    match table {
        "ai_evidence_passage" => Ok("ai_evidence_passage_read"),
        "ai_evidence_source" => Ok("ai_evidence_source_read"),
        "ai_evidence_source_version" => Ok("ai_evidence_source_version_read"),
        "ai_evidence_contribution" => Ok("ai_evidence_contribution_read"),
        "ai_evidence_claim" => Ok("ai_evidence_claim_read"),
        "ai_evidence_decision" => Ok("ai_evidence_decision_read"),
        "ai_artifact_component" => Ok("ai_artifact_component_read"),
        "ai_evidence_dependency" => Ok("ai_evidence_dependency_read"),
        "ai_evidence_source_change" => Ok("ai_evidence_source_change_read"),
        "ai_knowledge_entry" => Ok("ai_knowledge_entry_read"),
        "ai_knowledge_entry_version" => Ok("ai_knowledge_entry_version_read"),
        "ai_knowledge_review" => Ok("ai_knowledge_review_read"),
        "knowledge_guide" => Ok("knowledge_guide_authority_read"),
        _ => bail!("unsupported evidence table"),
    }
}

/// A stable key as the workflow module stores it: short, and made only of
/// characters that need no escaping in a query.
pub(super) fn is_stable_key(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 128
        && value
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b':'))
}

/// Who is looking. Resolved server-side by the caller; never model input.
#[derive(Debug, Clone, Copy)]
pub struct Viewer {
    pub organization_id: u64,
    pub company_id: u64,
    /// Present only when a trusted session boundary supplied a valid STDB
    /// identity. Missing identity denies personal and team reuse.
    pub actor_identity: Option<ActorIdentity>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ActorIdentity([u8; 32]);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KnowledgeMembership {
    pub department_id: Option<u64>,
}

impl ActorIdentity {
    pub fn parse(value: &str) -> Option<Self> {
        let hex = value
            .trim()
            .strip_prefix("0x")
            .or_else(|| value.trim().strip_prefix("0X"))
            .unwrap_or(value.trim());
        if hex.len() != 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return None;
        }
        let mut bytes = [0_u8; 32];
        for (index, pair) in hex.as_bytes().chunks_exact(2).enumerate() {
            let text = std::str::from_utf8(pair).ok()?;
            bytes[index] = u8::from_str_radix(text, 16).ok()?;
        }
        Some(Self(bytes))
    }

    pub(super) fn to_hex(self) -> String {
        self.sql_literal().trim_start_matches("0x").to_string()
    }

    pub(super) fn sql_literal(self) -> String {
        let mut hex = String::with_capacity(66);
        hex.push_str("0x");
        for byte in self.0 {
            use std::fmt::Write as _;
            let _ = write!(hex, "{byte:02x}");
        }
        hex
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InspectTarget {
    Component(u64),
    Decision(u64),
    Claim(u64),
    KnowledgeVersion(u64),
    /// An `ai_evidence_source` id, inspected directly rather than reached
    /// through a claim/decision/component that cites it.
    Source(u64),
}

impl InspectTarget {
    pub fn parse(kind: &str, id: u64) -> Option<Self> {
        match kind {
            "component" => Some(Self::Component(id)),
            "decision" => Some(Self::Decision(id)),
            "claim" => Some(Self::Claim(id)),
            "knowledge_version" => Some(Self::KnowledgeVersion(id)),
            "source" => Some(Self::Source(id)),
            _ => None,
        }
    }

    fn dependent_kind(self) -> &'static str {
        match self {
            Self::Component(_) => "component",
            Self::Decision(_) => "decision",
            Self::Claim(_) => "claim",
            Self::KnowledgeVersion(_) => "knowledge_version",
            Self::Source(_) => "source",
        }
    }

    fn id(self) -> u64 {
        match self {
            Self::Component(id)
            | Self::Decision(id)
            | Self::Claim(id)
            | Self::KnowledgeVersion(id)
            | Self::Source(id) => id,
        }
    }
}

// ── Views ────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Inspection {
    pub target_kind: String,
    pub target_id: u64,
    /// Newest first: the target and the versions it was edited/forked from.
    pub revisions: Vec<ComponentView>,
    pub decisions: Vec<DecisionView>,
    pub claims: Vec<ClaimView>,
    pub passages: Vec<PassageView>,
    pub source_versions: Vec<SourceVersionView>,
    pub sources: Vec<SourceView>,
    pub contributions: Vec<ContributionView>,
    /// Lifecycle history for the inspected source's versions. Empty unless
    /// `target_kind == "source"`.
    pub source_changes: Vec<SourceChangeView>,
    pub dependencies: Vec<DependencyView>,
    pub findings: Vec<Finding>,
    /// False while any blocking finding exists. A bibliography with no
    /// component-to-decision links can never pass.
    pub lineage_passes: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ComponentView {
    pub id: u64,
    pub artifact_ref: String,
    pub component_key: String,
    pub component_kind: String,
    pub version: u64,
    pub content_hash: String,
    pub parent_component_id: Option<u64>,
    pub forked_from_artifact_ref: Option<String>,
    pub decision_ids: Vec<u64>,
    pub claim_ids: Vec<u64>,
    pub link_state: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DecisionView {
    pub id: u64,
    pub title: String,
    pub adopted_claim_ids: Vec<u64>,
    pub supporting_claim_ids: Vec<u64>,
    pub applicability: Vec<String>,
    pub alternatives: Vec<String>,
    pub adaptations: Vec<String>,
    pub assumptions: Vec<String>,
    pub rationale: String,
    pub contribution_id: Option<u64>,
    pub supersedes_decision_id: Option<u64>,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ClaimView {
    pub id: u64,
    pub kind: String,
    pub statement: String,
    pub supporting_passage_ids: Vec<u64>,
    pub contradicting_passage_ids: Vec<u64>,
    pub calculation_ref: Option<String>,
    pub assumptions: Vec<String>,
    pub contribution_id: Option<u64>,
    /// none | deterministic | model_assisted | human_reviewed
    pub verification_method: String,
    pub verification_outcome: String,
    pub supersedes_claim_id: Option<u64>,
    pub status: String,
    /// The person behind a `human_reviewed` verdict, as persisted on the claim
    /// by the review reducer, and when they gave it.
    pub reviewer_uid: Option<String>,
    pub reviewed_at_micros: Option<i64>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Availability {
    Available,
    /// Access was revoked; content is kept for authorized history only.
    Restricted,
    /// The content was deleted; only its hash remains.
    Tombstoned,
    /// Outside the viewer's scope. Nothing about it is revealed.
    OutOfScope,
    /// The referenced row does not exist.
    Missing,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PassageView {
    pub id: u64,
    pub availability: Availability,
    // Everything below is `None` unless the viewer may see the passage.
    pub source_version_id: Option<u64>,
    pub status: Option<String>,
    pub excerpt: Option<String>,
    pub excerpt_truncated: bool,
    /// Empty means the location is unknown; it is never guessed.
    pub coordinates: Vec<String>,
    pub text_origin: Option<String>,
    pub processor_ref: Option<String>,
    pub content_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceVersionView {
    pub id: u64,
    pub source_id: u64,
    pub version: String,
    pub edition: Option<String>,
    pub publication_date_micros: Option<i64>,
    pub uri: Option<String>,
    pub origin: String,
    /// unverified_recollection | user_reported | inspected
    pub verification: String,
    pub status: String,
    pub snapshot_state: String,
    /// full_replay | hash_only | restricted | unavailable — see `replay_state`.
    pub replay: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceView {
    pub id: u64,
    pub out_of_scope: bool,
    pub source_kind: Option<String>,
    pub source_key: Option<String>,
    pub title: Option<String>,
    /// known | unknown. `unknown` is stated, not inferred.
    pub author_attribution: Option<String>,
    pub authors: Vec<String>,
    pub author_organization: Option<String>,
    pub scope: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SourceChangeView {
    pub id: u64,
    pub source_version_id: u64,
    /// corrected | superseded | retracted | access_revoked | deleted
    pub change_kind: String,
    pub replacement_version_id: Option<u64>,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ContributionView {
    pub id: u64,
    pub contributor_kind: String,
    pub agent_run_id: Option<u64>,
    pub session_ref: String,
    pub turn_ref: Option<String>,
    pub introduced_kind: String,
    pub source_version_id: Option<u64>,
    pub inspection_state: String,
    pub is_secondary_quotation: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DependencyView {
    pub dependent_kind: String,
    pub dependent_id: u64,
    pub upstream_kind: String,
    pub upstream_id: u64,
    pub requirement: String,
    pub state: String,
    pub acknowledged: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Severity {
    /// The chain must not be published, reused or executed as it stands.
    Blocking,
    /// A reviewer should look; nothing forbids proceeding.
    Review,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub severity: Severity,
    pub code: String,
    pub message: String,
}

// ── Pure rules ───────────────────────────────────────────────────────────────

/// Mirrors `reference_in_scope` in the STDB module: a company-scoped source is
/// visible to its own company, an organization-scoped one to the organization,
/// and nothing crosses an organization.
pub fn source_in_scope(
    source_org: u64,
    source_company: u64,
    source_scope: &str,
    viewer: Viewer,
) -> bool {
    if source_org != viewer.organization_id {
        return false;
    }
    match source_scope {
        "organization" => true,
        "company" => source_company == viewer.company_id,
        _ => false,
    }
}

pub fn passage_availability(in_scope: bool, text_state: &str) -> Availability {
    if !in_scope {
        return Availability::OutOfScope;
    }
    match text_state {
        "present" => Availability::Available,
        "restricted" => Availability::Restricted,
        // Unknown reads as the most restrictive state, never as available.
        _ => Availability::Tombstoned,
    }
}

/// What can truthfully be said about replaying a source version. A retained
/// hash proves what the content was; it does not reconstruct it.
pub fn replay_state(status: &str, snapshot_state: &str) -> &'static str {
    match (status, snapshot_state) {
        ("access_revoked", _) => "restricted",
        ("deleted", "hash_only") => "hash_only",
        ("deleted", _) => "unavailable",
        (_, "retained") => "full_replay",
        (_, "hash_only") => "hash_only",
        _ => "unavailable",
    }
}

fn truncate_excerpt(text: &str) -> (String, bool) {
    if text.chars().count() <= MAX_EXCERPT_CHARS {
        (text.to_string(), false)
    } else {
        (text.chars().take(MAX_EXCERPT_CHARS).collect(), true)
    }
}

// ── Row parsing ──────────────────────────────────────────────────────────────

pub(super) fn text(row: &Value, field: &str) -> Option<String> {
    row.get(field).and_then(Value::as_str).map(str::to_string)
}

pub(super) fn number(row: &Value, field: &str) -> Option<u64> {
    row.get(field).and_then(Value::as_u64)
}

pub(super) fn identity(row: &Value, field: &str) -> Option<ActorIdentity> {
    let value = row.get(field)?;
    value
        .as_str()
        .or_else(|| value.get("__identity__").and_then(Value::as_str))
        .and_then(parse_stored_identity)
}

/// An identity as SpacetimeDB renders a stored `Identity` column. The database
/// prints the 256-bit value without leading zeros, so about one identity in
/// sixteen arrives with fewer than 64 hex digits. Left-pad those; anything that
/// is not hex, or is longer than 64 digits, is still rejected. Trusted request
/// headers keep the strict [`ActorIdentity::parse`].
fn parse_stored_identity(value: &str) -> Option<ActorIdentity> {
    let hex = value
        .trim()
        .strip_prefix("0x")
        .or_else(|| value.trim().strip_prefix("0X"))
        .unwrap_or(value.trim());
    if hex.is_empty() || hex.len() > 64 || !hex.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    ActorIdentity::parse(&format!("{hex:0>64}"))
}

/// An optional `Timestamp` column in microseconds: a bare number or the SATS
/// timestamp wrapper.
pub(super) fn micros(row: &Value, field: &str) -> Option<i64> {
    let value = row.get(field)?;
    value
        .as_i64()
        .or_else(|| value.get("microsSinceUnixEpoch")?.as_i64())
        .or_else(|| value.get("__timestamp_micros_since_unix_epoch__")?.as_i64())
}

pub(super) fn strings(row: &Value, field: &str) -> Vec<String> {
    row.get(field)
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

pub(super) fn ids(row: &Value, field: &str) -> Vec<u64> {
    row.get(field)
        .and_then(Value::as_array)
        .map(|items| items.iter().filter_map(Value::as_u64).collect())
        .unwrap_or_default()
}

fn required_text(row: &Value, field: &str) -> Result<String> {
    text(row, field).with_context(|| format!("row is missing '{field}'"))
}

fn required_id(row: &Value) -> Result<u64> {
    number(row, "id").context("row is missing 'id'")
}

/// Rows must be in the viewer's organization; company-owned records must be in
/// its company. A row that fails is reported as absent, not as forbidden, so
/// the inspector does not confirm that an id exists elsewhere.
pub(super) fn owned_by(row: &Value, viewer: Viewer) -> bool {
    number(row, "organizationId") == Some(viewer.organization_id)
        && number(row, "companyId") == Some(viewer.company_id)
}

fn component_view(row: &Value) -> Result<ComponentView> {
    Ok(ComponentView {
        id: required_id(row)?,
        artifact_ref: required_text(row, "artifactRef")?,
        component_key: required_text(row, "componentKey")?,
        component_kind: required_text(row, "componentKind")?,
        version: number(row, "version").unwrap_or(1),
        content_hash: required_text(row, "contentHash")?,
        parent_component_id: number(row, "parentComponentId"),
        forked_from_artifact_ref: text(row, "forkedFromArtifactRef"),
        decision_ids: ids(row, "decisionIds"),
        claim_ids: ids(row, "claimIds"),
        link_state: required_text(row, "linkState")?,
        status: required_text(row, "status")?,
    })
}

fn decision_view(row: &Value) -> Result<DecisionView> {
    Ok(DecisionView {
        id: required_id(row)?,
        title: required_text(row, "title")?,
        adopted_claim_ids: ids(row, "adoptedClaimIds"),
        supporting_claim_ids: ids(row, "supportingClaimIds"),
        applicability: strings(row, "applicability"),
        alternatives: strings(row, "alternatives"),
        adaptations: strings(row, "adaptations"),
        assumptions: strings(row, "assumptions"),
        rationale: required_text(row, "rationale")?,
        contribution_id: number(row, "contributionId"),
        supersedes_decision_id: number(row, "supersedesDecisionId"),
        status: required_text(row, "status")?,
    })
}

fn claim_view(row: &Value) -> Result<ClaimView> {
    Ok(ClaimView {
        id: required_id(row)?,
        kind: required_text(row, "kind")?,
        statement: required_text(row, "statement")?,
        supporting_passage_ids: ids(row, "supportingPassageIds"),
        contradicting_passage_ids: ids(row, "contradictingPassageIds"),
        calculation_ref: text(row, "calculationRef"),
        assumptions: strings(row, "assumptions"),
        contribution_id: number(row, "contributionId"),
        verification_method: required_text(row, "verificationMethod")?,
        verification_outcome: required_text(row, "verificationOutcome")?,
        supersedes_claim_id: number(row, "supersedesClaimId"),
        status: required_text(row, "status")?,
        reviewer_uid: identity(row, "reviewerUid").map(ActorIdentity::to_hex),
        reviewed_at_micros: micros(row, "reviewedAt"),
    })
}

fn contribution_view(row: &Value) -> Result<ContributionView> {
    Ok(ContributionView {
        id: required_id(row)?,
        contributor_kind: required_text(row, "contributorKind")?,
        agent_run_id: number(row, "agentRunId"),
        session_ref: required_text(row, "sessionRef")?,
        turn_ref: text(row, "turnRef"),
        introduced_kind: required_text(row, "introducedKind")?,
        source_version_id: number(row, "sourceVersionId"),
        inspection_state: required_text(row, "inspectionState")?,
        is_secondary_quotation: row
            .get("isSecondaryQuotation")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    })
}

fn source_change_view(row: &Value) -> Result<SourceChangeView> {
    Ok(SourceChangeView {
        id: required_id(row)?,
        source_version_id: number(row, "sourceVersionId")
            .context("change missing sourceVersionId")?,
        change_kind: required_text(row, "changeKind")?,
        replacement_version_id: number(row, "replacementVersionId"),
        reason: required_text(row, "reason")?,
    })
}

fn dependency_view(row: &Value) -> Result<DependencyView> {
    Ok(DependencyView {
        dependent_kind: required_text(row, "dependentKind")?,
        dependent_id: number(row, "dependentId").context("dependency missing dependentId")?,
        upstream_kind: required_text(row, "upstreamKind")?,
        upstream_id: number(row, "upstreamId").context("dependency missing upstreamId")?,
        requirement: required_text(row, "requirement")?,
        state: required_text(row, "state")?,
        acknowledged: row
            .get("acknowledgedBy")
            .is_some_and(|value| !value.is_null()),
    })
}

// ── Assembly ─────────────────────────────────────────────────────────────────

/// Assemble the chain behind `target`, re-authorized for `viewer`.
pub async fn inspect(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    target: InspectTarget,
) -> Result<Inspection> {
    let mut revisions: Vec<ComponentView> = Vec::new();
    let mut decision_ids: Vec<u64> = Vec::new();
    let mut claim_ids: BTreeSet<u64> = BTreeSet::new();
    let mut passage_ids: BTreeSet<u64> = BTreeSet::new();

    // Roots.
    match target {
        InspectTarget::Source(id) => {
            return inspect_source(rows, viewer, id).await;
        }
        InspectTarget::Component(id) => {
            let mut cursor = Some(id);
            while let Some(current) = cursor {
                if revisions.len() >= MAX_REVISION_DEPTH {
                    bail!("component revision chain exceeds {MAX_REVISION_DEPTH} versions");
                }
                let row = rows
                    .row("ai_artifact_component", current)
                    .await?
                    .filter(|row| owned_by(row, viewer))
                    .with_context(|| format!("component {current} not found"))?;
                let view = component_view(&row)?;
                cursor = view.parent_component_id;
                revisions.push(view);
            }
            let head = &revisions[0];
            decision_ids = head.decision_ids.clone();
            claim_ids.extend(head.claim_ids.iter().copied());
        }
        InspectTarget::Decision(id) => decision_ids.push(id),
        InspectTarget::Claim(id) => {
            claim_ids.insert(id);
        }
        InspectTarget::KnowledgeVersion(id) => {
            let row = rows
                .row("ai_knowledge_entry_version", id)
                .await?
                .filter(|row| owned_by(row, viewer))
                .with_context(|| format!("knowledge version {id} not found"))?;
            let entry_id = number(&row, "entryId").context("knowledge version has no entry")?;
            let entry = rows
                .row("ai_knowledge_entry", entry_id)
                .await?
                .filter(|entry| owned_by(entry, viewer))
                .with_context(|| format!("knowledge version {id} not found"))?;
            if !knowledge_scope_allowed(rows, viewer, &entry).await? {
                bail!("knowledge version {id} not found");
            }
            decision_ids = ids(&row, "decisionIds");
            claim_ids.extend(ids(&row, "claimIds"));
            passage_ids.extend(ids(&row, "sourcePassageIds"));
        }
    }

    // Decisions -> claims.
    let mut decisions: Vec<DecisionView> = Vec::new();
    for id in &decision_ids {
        let row = rows
            .row("ai_evidence_decision", *id)
            .await?
            .filter(|row| owned_by(row, viewer))
            .with_context(|| format!("decision {id} not found"))?;
        let view = decision_view(&row)?;
        claim_ids.extend(view.adopted_claim_ids.iter().copied());
        claim_ids.extend(view.supporting_claim_ids.iter().copied());
        decisions.push(view);
    }

    // Claims -> passages.
    let mut claims: Vec<ClaimView> = Vec::new();
    for id in &claim_ids {
        let row = rows
            .row("ai_evidence_claim", *id)
            .await?
            .filter(|row| owned_by(row, viewer))
            .with_context(|| format!("claim {id} not found"))?;
        let view = claim_view(&row)?;
        passage_ids.extend(view.supporting_passage_ids.iter().copied());
        passage_ids.extend(view.contradicting_passage_ids.iter().copied());
        claims.push(view);
    }

    // Passages -> versions -> sources, with per-source scope decisions.
    let mut passages: Vec<PassageView> = Vec::new();
    let mut version_ids: BTreeSet<u64> = BTreeSet::new();
    let mut passage_versions: BTreeMap<u64, u64> = BTreeMap::new();
    for id in &passage_ids {
        let Some(row) = rows.row("ai_evidence_passage", *id).await? else {
            passages.push(redacted_passage(*id, Availability::Missing));
            continue;
        };
        if number(&row, "organizationId") != Some(viewer.organization_id) {
            passages.push(redacted_passage(*id, Availability::OutOfScope));
            continue;
        }
        let version_id = number(&row, "sourceVersionId");
        let in_scope = match version_id {
            Some(version_id) => source_of_version(rows, version_id)
                .await?
                .is_some_and(|source| {
                    source_in_scope(
                        number(&source, "organizationId").unwrap_or(0),
                        number(&source, "companyId").unwrap_or(0),
                        &text(&source, "scope").unwrap_or_default(),
                        viewer,
                    )
                }),
            // Passages recorded before source registration are company-owned.
            None => number(&row, "companyId") == Some(viewer.company_id),
        };
        let availability = passage_availability(
            in_scope,
            &text(&row, "textState").unwrap_or_else(|| "tombstoned".to_string()),
        );
        if let (true, Some(version_id)) = (in_scope, version_id) {
            version_ids.insert(version_id);
            passage_versions.insert(*id, version_id);
        }
        passages.push(passage_view(&row, *id, availability));
    }

    let mut source_versions: Vec<SourceVersionView> = Vec::new();
    let mut source_ids: BTreeSet<u64> = BTreeSet::new();
    for id in &version_ids {
        if let Some(row) = rows.row("ai_evidence_source_version", *id).await? {
            let view = source_version_view(&row)?;
            source_ids.insert(view.source_id);
            source_versions.push(view);
        }
    }
    let mut sources: Vec<SourceView> = Vec::new();
    for id in &source_ids {
        if let Some(row) = rows.row("ai_evidence_source", *id).await? {
            sources.push(source_view(&row, viewer)?);
        }
    }

    // Contributions introduced by claims and decisions.
    let contribution_ids: BTreeSet<u64> = claims
        .iter()
        .filter_map(|claim| claim.contribution_id)
        .chain(
            decisions
                .iter()
                .filter_map(|decision| decision.contribution_id),
        )
        .collect();
    let mut contributions: Vec<ContributionView> = Vec::new();
    for id in contribution_ids {
        if let Some(row) = rows
            .row("ai_evidence_contribution", id)
            .await?
            .filter(|row| owned_by(row, viewer))
        {
            contributions.push(contribution_view(&row)?);
        }
    }

    // Dependency edges for the target and every node above it.
    let mut dependencies: Vec<DependencyView> = Vec::new();
    let mut edge_targets: Vec<(&'static str, u64)> = vec![(target.dependent_kind(), target.id())];
    edge_targets.extend(decisions.iter().map(|d| ("decision", d.id)));
    edge_targets.extend(claims.iter().map(|c| ("claim", c.id)));
    edge_targets.sort_unstable();
    edge_targets.dedup();
    for (kind, id) in edge_targets {
        for row in rows
            .dependencies_of(viewer.organization_id, kind, id)
            .await?
        {
            dependencies.push(dependency_view(&row)?);
        }
    }

    let findings = findings_for(
        target,
        &revisions,
        &decisions,
        &claims,
        &passages,
        &source_versions,
        &dependencies,
    );
    let lineage_passes = !findings
        .iter()
        .any(|finding| finding.severity == Severity::Blocking);

    Ok(Inspection {
        target_kind: target.dependent_kind().to_string(),
        target_id: target.id(),
        revisions,
        decisions,
        claims,
        passages,
        source_versions,
        sources,
        contributions,
        source_changes: Vec::new(),
        dependencies,
        findings,
        lineage_passes,
    })
}

/// Inspect an evidence source directly by id: itself, every version, their
/// lifecycle history and every passage recorded against it. Unlike the other
/// targets this is not a publishable lineage chain, so `findings` is always
/// empty and `lineage_passes` is always true.
async fn inspect_source(rows: &dyn EvidenceRows, viewer: Viewer, id: u64) -> Result<Inspection> {
    let row = rows
        .row("ai_evidence_source", id)
        .await?
        .with_context(|| format!("source {id} not found"))?;
    if number(&row, "organizationId") != Some(viewer.organization_id) {
        bail!("source {id} not found");
    }
    let view = source_view(&row, viewer)?;
    if view.out_of_scope {
        bail!("source {id} not found");
    }
    let source_kind = text(&row, "sourceKind").unwrap_or_default();
    let source_key = text(&row, "sourceKey").unwrap_or_default();
    let source_company_id = number(&row, "companyId").unwrap_or(viewer.company_id);

    let mut source_versions: Vec<SourceVersionView> = Vec::new();
    let mut source_changes: Vec<SourceChangeView> = Vec::new();
    for version_row in rows.source_versions_of(id).await? {
        if number(&version_row, "organizationId") != Some(viewer.organization_id) {
            continue;
        }
        let version_view = source_version_view(&version_row)?;
        for change_row in rows.source_changes_of_version(version_view.id).await? {
            source_changes.push(source_change_view(&change_row)?);
        }
        source_versions.push(version_view);
    }

    let mut passages: Vec<PassageView> = Vec::new();
    for passage_row in rows
        .passages_of_source(
            viewer.organization_id,
            source_company_id,
            &source_kind,
            &source_key,
        )
        .await?
    {
        let passage_id = required_id(&passage_row)?;
        let text_state =
            text(&passage_row, "textState").unwrap_or_else(|| "tombstoned".to_string());
        let availability = passage_availability(true, &text_state);
        passages.push(passage_view(&passage_row, passage_id, availability));
    }

    Ok(Inspection {
        target_kind: "source".to_string(),
        target_id: id,
        revisions: Vec::new(),
        decisions: Vec::new(),
        claims: Vec::new(),
        passages,
        source_versions,
        sources: vec![view],
        contributions: Vec::new(),
        source_changes,
        dependencies: Vec::new(),
        findings: Vec::new(),
        lineage_passes: true,
    })
}

/// Inspect one step of a workflow version: the step's current component and,
/// through its revisions, decisions, claims and passages. The step is found by
/// version and stable node key, so a reviewer can start from the workflow
/// rather than from an internal component id.
pub async fn inspect_workflow_step(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    workflow_version_id: u64,
    node_key: &str,
) -> Result<Inspection> {
    let component = rows
        .workflow_step_component(
            viewer.organization_id,
            viewer.company_id,
            workflow_version_id,
            node_key,
        )
        .await?
        .filter(|row| owned_by(row, viewer))
        .with_context(|| format!("workflow step {workflow_version_id}/{node_key} not found"))?;
    inspect(
        rows,
        viewer,
        InspectTarget::Component(required_id(&component)?),
    )
    .await
}

async fn source_of_version(rows: &dyn EvidenceRows, version_id: u64) -> Result<Option<Value>> {
    let Some(version) = rows.row("ai_evidence_source_version", version_id).await? else {
        return Ok(None);
    };
    let Some(source_id) = number(&version, "sourceId") else {
        return Ok(None);
    };
    rows.row("ai_evidence_source", source_id).await
}

fn redacted_passage(id: u64, availability: Availability) -> PassageView {
    PassageView {
        id,
        availability,
        source_version_id: None,
        status: None,
        excerpt: None,
        excerpt_truncated: false,
        coordinates: Vec::new(),
        text_origin: None,
        processor_ref: None,
        content_hash: None,
    }
}

fn passage_view(row: &Value, id: u64, availability: Availability) -> PassageView {
    if availability == Availability::OutOfScope {
        return redacted_passage(id, availability);
    }
    let (excerpt, excerpt_truncated) = if availability == Availability::Available {
        text(row, "passageText")
            .map(|body| {
                let (excerpt, truncated) = truncate_excerpt(&body);
                (Some(excerpt), truncated)
            })
            .unwrap_or((None, false))
    } else {
        // Restricted or tombstoned: no excerpt, only the fact and the hash.
        (None, false)
    };
    PassageView {
        id,
        availability,
        source_version_id: number(row, "sourceVersionId"),
        status: text(row, "status"),
        excerpt,
        excerpt_truncated,
        coordinates: strings(row, "coordinates"),
        text_origin: text(row, "textOrigin"),
        processor_ref: text(row, "processorRef"),
        content_hash: text(row, "contentHash"),
    }
}

fn source_version_view(row: &Value) -> Result<SourceVersionView> {
    let status = required_text(row, "status")?;
    let snapshot_state = required_text(row, "snapshotState")?;
    Ok(SourceVersionView {
        id: required_id(row)?,
        source_id: number(row, "sourceId").context("version missing sourceId")?,
        version: required_text(row, "version")?,
        edition: text(row, "edition"),
        publication_date_micros: row.get("publicationDateMicros").and_then(Value::as_i64),
        uri: text(row, "uri"),
        origin: required_text(row, "origin")?,
        verification: required_text(row, "verification")?,
        replay: replay_state(&status, &snapshot_state).to_string(),
        status,
        snapshot_state,
    })
}

fn source_view(row: &Value, viewer: Viewer) -> Result<SourceView> {
    let id = required_id(row)?;
    let in_scope = source_in_scope(
        number(row, "organizationId").unwrap_or(0),
        number(row, "companyId").unwrap_or(0),
        &text(row, "scope").unwrap_or_default(),
        viewer,
    );
    if !in_scope {
        return Ok(SourceView {
            id,
            out_of_scope: true,
            source_kind: None,
            source_key: None,
            title: None,
            author_attribution: None,
            authors: Vec::new(),
            author_organization: None,
            scope: None,
        });
    }
    Ok(SourceView {
        id,
        out_of_scope: false,
        source_kind: text(row, "sourceKind"),
        source_key: text(row, "sourceKey"),
        title: text(row, "title"),
        author_attribution: text(row, "authorAttribution"),
        authors: strings(row, "authors"),
        author_organization: text(row, "authorOrganization"),
        scope: text(row, "scope"),
    })
}

fn finding(severity: Severity, code: &str, message: String) -> Finding {
    Finding {
        severity,
        code: code.to_string(),
        message,
    }
}

/// Every reason the chain needs review. Pure, so the same rules can be
/// applied at publication and reuse gates.
fn findings_for(
    target: InspectTarget,
    revisions: &[ComponentView],
    decisions: &[DecisionView],
    claims: &[ClaimView],
    passages: &[PassageView],
    source_versions: &[SourceVersionView],
    dependencies: &[DependencyView],
) -> Vec<Finding> {
    let mut findings = Vec::new();

    if let Some(head) = revisions.first() {
        if head.status != "current" {
            findings.push(finding(
                Severity::Blocking,
                "component_superseded",
                format!("component {} is {}, not current", head.id, head.status),
            ));
        }
        if head.link_state != "linked" {
            findings.push(finding(
                Severity::Blocking,
                "component_links_unconfirmed",
                format!(
                    "component links are '{}'; a reviewer must confirm they still support this version",
                    head.link_state
                ),
            ));
        }
        if head.decision_ids.is_empty() {
            findings.push(finding(
                Severity::Blocking,
                "component_without_decision",
                "the component links no decision; sources and claims alone are only a bibliography"
                    .to_string(),
            ));
        }
    }
    if matches!(target, InspectTarget::Component(_)) && decisions.is_empty() {
        findings.push(finding(
            Severity::Blocking,
            "no_decision_chain",
            "no decision could be resolved from the component".to_string(),
        ));
    }
    for decision in decisions {
        if decision.status != "accepted" {
            findings.push(finding(
                Severity::Blocking,
                "decision_not_accepted",
                format!("decision {} is {}", decision.id, decision.status),
            ));
        }
    }
    for claim in claims {
        if claim.status != "current" {
            findings.push(finding(
                Severity::Blocking,
                "claim_not_current",
                format!("claim {} is {}", claim.id, claim.status),
            ));
        }
        if claim.verification_outcome == "unsupported" {
            findings.push(finding(
                Severity::Blocking,
                "claim_unsupported",
                format!("claim {} was judged unsupported", claim.id),
            ));
        } else if claim.verification_outcome == "unverified" {
            findings.push(finding(
                Severity::Review,
                "claim_unverified",
                format!("claim {} has not been verified", claim.id),
            ));
        }
        if claim.verification_method == "model_assisted" {
            findings.push(finding(
                Severity::Review,
                "claim_model_assisted_only",
                format!(
                    "claim {} was checked by a model; that is not human or domain approval",
                    claim.id
                ),
            ));
        }
    }
    for passage in passages {
        match passage.availability {
            Availability::Available => {}
            Availability::Restricted | Availability::Tombstoned | Availability::Missing => {
                findings.push(finding(
                    Severity::Blocking,
                    "passage_unavailable",
                    format!("passage {} is {:?}", passage.id, passage.availability),
                ));
            }
            Availability::OutOfScope => findings.push(finding(
                Severity::Review,
                "passage_out_of_scope",
                format!(
                    "passage {} is outside your access and is not shown",
                    passage.id
                ),
            )),
        }
        // A superseded passage is history a reviewer may have reaffirmed
        // (the dependency edges carry that judgement), so it is shown for
        // review. A withdrawn one, or an unrecognised status, blocks.
        if let Some(status) = passage
            .status
            .as_deref()
            .filter(|status| *status != "current")
        {
            if passage.availability == Availability::Available {
                findings.push(finding(
                    if status == "superseded" {
                        Severity::Review
                    } else {
                        Severity::Blocking
                    },
                    "passage_not_current",
                    format!("passage {} is {status}", passage.id),
                ));
            }
        }
    }
    for version in source_versions {
        if version.verification != "inspected" {
            findings.push(finding(
                Severity::Review,
                "source_unverified",
                format!(
                    "source version {} is {}, not inspected",
                    version.id, version.verification
                ),
            ));
        }
        if version.status != "current" {
            findings.push(finding(
                // Superseded is history to review; retracted, revoked or
                // deleted evidence blocks.
                if version.status == "superseded" {
                    Severity::Review
                } else {
                    Severity::Blocking
                },
                "source_version_not_current",
                format!(
                    "source version {} is {} (replay: {})",
                    version.id, version.status, version.replay
                ),
            ));
        }
    }
    for edge in dependencies {
        if edge.state == "valid" {
            continue;
        }
        let required = edge.requirement == "required";
        if !required && edge.acknowledged {
            continue;
        }
        findings.push(finding(
            if required {
                Severity::Blocking
            } else {
                Severity::Review
            },
            "dependency_not_valid",
            format!(
                "{} {} depends on {} {} ({}), which is {}",
                edge.dependent_kind,
                edge.dependent_id,
                edge.upstream_kind,
                edge.upstream_id,
                edge.requirement,
                edge.state
            ),
        ));
    }
    findings
}

// ── Knowledge reuse (AIH-17) ─────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeReuse {
    pub entry_id: u64,
    pub entry_key: String,
    pub kind: String,
    pub version_id: u64,
    pub version: u64,
    pub title: String,
    pub body: String,
    pub applicability: Vec<String>,
    pub domain_tags: Vec<String>,
    /// The source/decision lineage behind this version, re-authorized now.
    pub lineage: Inspection,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "outcome", rename_all = "snake_case")]
pub enum KnowledgeRetrieval {
    Reusable(Box<KnowledgeReuse>),
    /// Nothing approved is reusable, with the reasons why.
    Denied {
        reasons: Vec<String>,
    },
}

/// Retrieve the approved version of an entry for a fresh task. Reuse is
/// re-decided from current state — approval, scope, and dependencies — and
/// never from what was true when the entry was written.
pub async fn retrieve_reusable_knowledge(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    entry_key: &str,
) -> Result<KnowledgeRetrieval> {
    let Some(entry) = rows
        .knowledge_entry_by_key(viewer.organization_id, viewer.company_id, entry_key)
        .await?
    else {
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec!["no such knowledge entry in this scope".to_string()],
        });
    };
    let scope_allowed = knowledge_scope_allowed(rows, viewer, &entry).await?;
    if !scope_allowed {
        return Ok(KnowledgeRetrieval::Denied {
            // Do not confirm which private/team entry exists.
            reasons: vec!["no such knowledge entry in this scope".to_string()],
        });
    }
    let entry_id = required_id(&entry)?;
    let versions = rows.knowledge_versions_of(entry_id).await?;
    let Some(approved) = versions
        .iter()
        .filter(|row| text(row, "reviewState").as_deref() == Some("approved"))
        .max_by_key(|row| number(row, "version").unwrap_or(0))
    else {
        let states: Vec<String> = versions
            .iter()
            .filter_map(|row| text(row, "reviewState"))
            .collect();
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec![format!(
                "no approved version (versions: {})",
                if states.is_empty() {
                    "none".to_string()
                } else {
                    states.join(", ")
                }
            )],
        });
    };
    if !owned_by(approved, viewer) {
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec!["no such knowledge entry in this scope".to_string()],
        });
    }
    let version_id = required_id(approved)?;
    if !guide_version_matches(rows, viewer, &entry, approved).await? {
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec!["guide revision is unavailable or changed".into()],
        });
    }
    let review_epoch = number(approved, "reviewEpoch");
    let owner = identity(&entry, "ownerUid");
    let proposer = identity(approved, "createUid");
    let reviews = rows.knowledge_reviews_of(version_id).await?;
    if !reviews_establish_independent_approval(
        required_text(&entry, "kind")?.as_str(),
        review_epoch,
        owner,
        proposer,
        &reviews,
    ) {
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec![
                "approved state lacks complete independent reviews in its current epoch"
                    .to_string(),
            ],
        });
    }
    let lineage = inspect(rows, viewer, InspectTarget::KnowledgeVersion(version_id)).await?;

    // Reuse needs a chain with nothing blocking. A knowledge version rests
    // directly on passages and claims, so an unresolved or invalid required
    // edge denies it even though the version still says "approved".
    // Evidence the viewer cannot see also denies reuse: text derived from a
    // source must not reach someone who could not read the source.
    let blocking: Vec<String> = lineage
        .findings
        .iter()
        .filter(|finding| {
            finding.severity == Severity::Blocking || finding.code == "passage_out_of_scope"
        })
        .map(|finding| finding.message.clone())
        .collect();
    if !blocking.is_empty() {
        return Ok(KnowledgeRetrieval::Denied { reasons: blocking });
    }
    if !guide_binding_access(rows, viewer, &entry).await?
        || !guide_version_matches(rows, viewer, &entry, approved).await?
    {
        return Ok(KnowledgeRetrieval::Denied {
            reasons: vec!["guide access or revision changed during retrieval".into()],
        });
    }
    Ok(KnowledgeRetrieval::Reusable(Box::new(KnowledgeReuse {
        entry_id,
        entry_key: required_text(&entry, "entryKey")?,
        kind: required_text(&entry, "kind")?,
        version_id,
        version: number(approved, "version").unwrap_or(1),
        title: required_text(approved, "title")?,
        body: required_text(approved, "body")?,
        applicability: strings(approved, "applicability"),
        domain_tags: strings(&entry, "domainTags"),
        lineage,
    })))
}

async fn knowledge_scope_allowed(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    entry: &Value,
) -> Result<bool> {
    if !guide_binding_access(rows, viewer, entry).await? {
        return Ok(false);
    }
    let guide_bound = guide_binding(entry)?.is_some();
    let share_scope = text(entry, "shareScope").unwrap_or_default();
    let membership = match viewer.actor_identity {
        Some(actor) if !guide_bound => {
            rows.knowledge_membership(viewer.organization_id, viewer.company_id, actor)
                .await?
        }
        _ => None,
    };
    Ok(match share_scope.as_str() {
        "organization" => true,
        "personal" => {
            (guide_bound || membership.is_some())
                && identity(&entry, "ownerUid") == viewer.actor_identity
        }
        "team" => {
            membership.is_some()
                && text(&entry, "teamRef")
                    .and_then(|team_ref| {
                        team_ref
                            .strip_prefix("department:")
                            .and_then(|value| value.parse::<u64>().ok())
                    })
                    .filter(|department_id| *department_id > 0)
                    == membership.and_then(|membership| membership.department_id)
        }
        _ => false,
    })
}

fn guide_binding(entry: &Value) -> Result<Option<(u64, u64)>> {
    let key = text(entry, "entryKey").unwrap_or_default();
    if !key.starts_with("guide:") {
        return Ok(None);
    }
    let parts: Vec<_> = key.split(':').collect();
    let ["guide", id, "revision", revision] = parts.as_slice() else {
        bail!("invalid guide association");
    };
    let canonical = |value: &str| {
        value
            .parse::<u64>()
            .ok()
            .filter(|id| *id > 0 && id.to_string() == value)
    };
    Ok(Some((
        canonical(id).context("invalid guide identity")?,
        canonical(revision).context("invalid guide revision")?,
    )))
}

async fn guide_binding_access(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    entry: &Value,
) -> Result<bool> {
    let Some((id, revision)) = guide_binding(entry)? else {
        return Ok(true);
    };
    let Some(actor) = viewer.actor_identity else {
        return Ok(false);
    };
    if !rows.guide_source_read_allowed(viewer).await? {
        return Ok(false);
    }
    let Some(guide) = rows
        .row("knowledge_guide", id)
        .await?
        .filter(|row| owned_by(row, viewer))
    else {
        return Ok(false);
    };
    let member = guide
        .get("memberIds")
        .and_then(Value::as_array)
        .is_some_and(|members| {
            members.iter().any(|member| {
                let text = member.as_str().or_else(|| {
                    member
                        .as_array()
                        .filter(|items| items.len() == 1)?
                        .first()?
                        .as_str()
                });
                text.and_then(parse_stored_identity) == Some(actor)
            })
        });
    Ok(member
        && number(&guide, "revision") == Some(revision)
        && identity(&guide, "revisionAuthor") == identity(entry, "ownerUid"))
}

async fn guide_version_matches(
    rows: &dyn EvidenceRows,
    viewer: Viewer,
    entry: &Value,
    version: &Value,
) -> Result<bool> {
    let Some((id, _)) = guide_binding(entry)? else {
        return Ok(true);
    };
    let Some(guide) = rows
        .row("knowledge_guide", id)
        .await?
        .filter(|row| owned_by(row, viewer))
    else {
        return Ok(false);
    };
    use sha2::{Digest, Sha256};
    let body = text(version, "body").unwrap_or_default();
    let hash = format!("{:x}", Sha256::digest(body.as_bytes()));
    Ok(
        identity(version, "createUid") == identity(&guide, "revisionAuthor")
            && text(version, "title") == text(&guide, "title")
            && text(&guide, "contentHash").as_deref() == Some(hash.as_str())
            && strings(version, "applicability").contains(&format!(
                "language:{}",
                text(&guide, "language").unwrap_or_default()
            ))
            && strings(version, "applicability").contains(&format!(
                "module:{}",
                text(&guide, "module").unwrap_or_default()
            )),
    )
}

fn reviews_establish_independent_approval(
    kind: &str,
    review_epoch: Option<u64>,
    owner: Option<ActorIdentity>,
    proposer: Option<ActorIdentity>,
    reviews: &[Value],
) -> bool {
    let (Some(epoch), Some(owner), Some(proposer)) = (review_epoch, owner, proposer) else {
        return false;
    };
    let mut latest = BTreeMap::<String, (u64, String)>::new();
    for review in reviews {
        if number(review, "reviewEpoch") != Some(epoch) {
            continue;
        }
        let Some(reviewer) = identity(review, "reviewerUid") else {
            return false;
        };
        if reviewer == owner || reviewer == proposer {
            return false;
        }
        let (Some(review_kind), Some(outcome), Some(id)) = (
            text(review, "reviewKind"),
            text(review, "outcome"),
            number(review, "id"),
        ) else {
            return false;
        };
        let replace = latest
            .get(&review_kind)
            .is_none_or(|(current_id, _)| id > *current_id);
        if replace {
            latest.insert(review_kind, (id, outcome));
        }
    }
    if latest.values().any(|(_, outcome)| outcome == "rejected") {
        return false;
    }
    let required = if kind == "procedure" {
        &["source_fidelity", "domain_interpretation", "implementation"][..]
    } else {
        &["source_fidelity", "domain_interpretation"][..]
    };
    required.iter().all(|required_kind| {
        latest
            .get(*required_kind)
            .is_some_and(|(_, outcome)| outcome == "accepted")
    })
}

#[cfg(test)]
#[path = "evidence_inspector_tests.rs"]
mod tests;
