use spacetimedb::{Identity, SpacetimeType, Timestamp};

// ============================================================================
// ENUMS
// ============================================================================

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum ProposalStatus {
    Draft,
    Review,
    Submitted,
    Awarded,
    Rejected,
    Archived,
}

impl ProposalStatus {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "draft" => Ok(Self::Draft),
            "review" => Ok(Self::Review),
            "submitted" => Ok(Self::Submitted),
            "awarded" => Ok(Self::Awarded),
            "rejected" => Ok(Self::Rejected),
            "archived" => Ok(Self::Archived),
            other => Err(format!(
                "Invalid proposal status '{}'. Valid: draft, review, submitted, awarded, rejected, archived",
                other
            )),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Review => "review",
            Self::Submitted => "submitted",
            Self::Awarded => "awarded",
            Self::Rejected => "rejected",
            Self::Archived => "archived",
        }
    }
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum SectionStatus {
    Empty,
    Draft,
    Complete,
    Reviewed,
}

impl SectionStatus {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "empty" => Ok(Self::Empty),
            "draft" => Ok(Self::Draft),
            "complete" => Ok(Self::Complete),
            "reviewed" => Ok(Self::Reviewed),
            other => Err(format!(
                "Invalid section status '{}'. Valid: empty, draft, complete, reviewed",
                other
            )),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Empty => "empty",
            Self::Draft => "draft",
            Self::Complete => "complete",
            Self::Reviewed => "reviewed",
        }
    }
}

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum BidDecisionKind {
    Undecided,
    Bid,
    NoBid,
}

impl BidDecisionKind {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "undecided" => Ok(Self::Undecided),
            "bid" => Ok(Self::Bid),
            "no_bid" | "nobid" => Ok(Self::NoBid),
            other => Err(format!(
                "Invalid bid decision '{}'. Valid: undecided, bid, no_bid",
                other
            )),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Undecided => "undecided",
            Self::Bid => "bid",
            Self::NoBid => "no_bid",
        }
    }
}

// ============================================================================
// TABLES
// ============================================================================

#[derive(Clone, PartialEq)]
#[spacetimedb::table(
    accessor = proposal,
    public,
    index(accessor = proposal_by_org, btree(columns = [organization_id])),
    index(accessor = proposal_by_company, btree(columns = [company_id])),
    index(accessor = proposal_by_status, btree(columns = [status]))
)]
pub struct Proposal {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub currency_id: u64,
    pub title: String,
    pub client_name: String,
    pub status: ProposalStatus,
    /// Commercial total — recomputed from line items when lines exist.
    pub value: f64,
    pub deadline: Option<Timestamp>,
    pub description: Option<String>,
    pub owner_id: Identity,
    pub version_count: u32,
    pub template_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub document_folder_id: Option<u64>,
    /// Set by `approve_proposal` while Submitted; required before Awarded.
    pub award_approved_at: Option<Timestamp>,
    pub award_approved_by: Option<Identity>,
    pub sale_order_id: Option<u64>,
    pub project_id: Option<u64>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_section,
    public,
    index(accessor = proposal_section_by_proposal, btree(columns = [proposal_id])),
    index(accessor = proposal_section_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalSection {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub title: String,
    pub content: String,
    pub status: SectionStatus,
    pub ai_suggestion: Option<String>,
    pub sequence: u32,
    pub word_count: u32,
    /// Optimistic concurrency token — bump on every successful write.
    pub revision: u32,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_version,
    public,
    index(accessor = proposal_version_by_proposal, btree(columns = [proposal_id])),
    index(accessor = proposal_version_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalVersion {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub version_number: u32,
    pub message: String,
    /// Server-authored JSON: `{ sections, line_items, value, currency_id }`.
    pub sections_json: String,
    pub author_id: Identity,
    pub create_date: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_source_doc,
    public,
    index(accessor = proposal_source_by_proposal, btree(columns = [proposal_id])),
    index(accessor = proposal_source_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalSourceDoc {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub name: String,
    pub content: String,
    pub doc_type: String,
    pub word_count: u32,
    pub document_id: Option<u64>,
    pub added_by: Identity,
    pub added_at: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_line_item,
    public,
    index(accessor = line_item_by_organization, btree(columns = [organization_id])),
    index(accessor = line_item_by_proposal, btree(columns = [proposal_id])),
    index(accessor = line_item_by_section, btree(columns = [section_id]))
)]
pub struct ProposalLineItem {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub section_id: Option<u64>,
    pub product_id: u64,
    pub product_name: String,
    pub product_variant_id: Option<u64>,
    pub description: Option<String>,
    pub quantity: f64,
    pub price_unit: f64,
    pub subtotal: f64,
    pub discount: f64,
    pub sequence: u32,
    pub notes: Option<String>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_presence,
    public,
    index(accessor = presence_by_organization, btree(columns = [organization_id])),
    index(accessor = presence_by_proposal, btree(columns = [proposal_id])),
    index(accessor = presence_by_user, btree(columns = [user_id]))
)]
pub struct ProposalPresence {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub section_id: Option<u64>,
    pub user_id: Identity,
    pub user_name: String,
    pub cursor_position: Option<u32>,
    pub last_seen: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_comment,
    public,
    index(accessor = comment_by_organization, btree(columns = [organization_id])),
    index(accessor = comment_by_proposal, btree(columns = [proposal_id])),
    index(accessor = comment_by_section, btree(columns = [section_id]))
)]
pub struct ProposalComment {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub proposal_id: u64,
    pub section_id: u64,
    pub author_id: Identity,
    pub author_name: String,
    pub content: String,
    pub parent_id: Option<u64>,
    pub is_resolved: bool,
    pub resolved_by: Option<Identity>,
    pub create_date: Timestamp,
    pub write_date: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_bid_decision,
    public,
    index(accessor = bid_decision_by_proposal, btree(columns = [proposal_id])),
    index(accessor = bid_decision_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalBidDecision {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub decision: BidDecisionKind,
    pub rationale: String,
    pub decided_by: Identity,
    pub decided_at: Timestamp,
}

// ============================================================================
// WAVE D/E — Templates, compliance, clauses, analyze, esign link, intents, portal
// ============================================================================

#[derive(SpacetimeType, Clone, Debug, PartialEq)]
pub enum ProposalIntentType {
    PdfRender,
    DocxRender,
    PortalSubmit,
    PortalClarification,
    EsignRequest,
}

impl ProposalIntentType {
    pub fn from_str(s: &str) -> Result<Self, String> {
        match s {
            "pdf_render" => Ok(Self::PdfRender),
            "docx_render" => Ok(Self::DocxRender),
            "portal_submit" => Ok(Self::PortalSubmit),
            "portal_clarification" => Ok(Self::PortalClarification),
            "esign_request" => Ok(Self::EsignRequest),
            other => Err(format!(
                "Invalid intent_type '{}'. Valid: pdf_render, docx_render, portal_submit, portal_clarification, esign_request",
                other
            )),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::PdfRender => "pdf_render",
            Self::DocxRender => "docx_render",
            Self::PortalSubmit => "portal_submit",
            Self::PortalClarification => "portal_clarification",
            Self::EsignRequest => "esign_request",
        }
    }
}

/// Org/company library of multilingual proposal section skeletons.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_template,
    public,
    index(accessor = proposal_template_by_org, btree(columns = [organization_id])),
    index(accessor = proposal_template_by_company, btree(columns = [company_id])),
    index(accessor = proposal_template_by_locale, btree(columns = [locale]))
)]
pub struct ProposalTemplate {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub name: String,
    pub category: String,
    pub locale: String,
    pub country_pack_key: Option<String>,
    /// JSON array: [{ "title", "sequence", "content" }]
    pub sections_json: String,
    pub is_active: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Reusable commercial / legal clause snippets (pack-aware).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_clause,
    public,
    index(accessor = proposal_clause_by_org, btree(columns = [organization_id])),
    index(accessor = proposal_clause_by_company, btree(columns = [company_id])),
    index(accessor = proposal_clause_by_key, btree(columns = [clause_key]))
)]
pub struct ProposalClause {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub clause_key: String,
    pub title: String,
    pub body: String,
    pub locale: String,
    pub country_pack_key: Option<String>,
    pub is_active: bool,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Tender compliance / document-requirement matrix rows.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_compliance_requirement,
    public,
    index(accessor = compliance_by_proposal, btree(columns = [proposal_id])),
    index(accessor = compliance_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalComplianceRequirement {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub requirement_key: String,
    pub title: String,
    pub description: Option<String>,
    pub is_required: bool,
    pub is_complete: bool,
    pub is_waived: bool,
    pub waiver_rationale: Option<String>,
    pub evidence_document_id: Option<u64>,
    pub sequence: u32,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

/// Persisted AI / RFP analysis output (not client-only JSON).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_analysis,
    public,
    index(accessor = analysis_by_proposal, btree(columns = [proposal_id])),
    index(accessor = analysis_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalAnalysis {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub source: String,
    pub is_mock: bool,
    pub findings_json: String,
    pub requirements_json: String,
    pub evaluation_criteria_json: String,
    pub suggested_sections_json: String,
    pub score_json: Option<String>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
}

/// Preferential / local-content procurement scoring (ZA B-BBEE, SEA local content, …).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_procurement_score,
    public,
    index(accessor = procurement_score_by_proposal, btree(columns = [proposal_id])),
    index(accessor = procurement_score_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalProcurementScore {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub country_pack_key: String,
    pub score_kind: String,
    pub score_value: f64,
    pub max_value: f64,
    pub notes: Option<String>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}

/// Worker intents: PDF/DOCX render, portal submit, e-sign (no HTTP in reducers).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_integration_intent,
    public,
    index(accessor = proposal_intent_by_org, btree(columns = [organization_id])),
    index(accessor = proposal_intent_by_company, btree(columns = [company_id])),
    index(accessor = proposal_intent_by_proposal, btree(columns = [proposal_id])),
    index(accessor = proposal_intent_by_status, btree(columns = [status])),
    index(accessor = proposal_intent_by_key, btree(columns = [idempotency_key]))
)]
pub struct ProposalIntegrationIntent {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub proposal_version_id: Option<u64>,
    pub intent_type: String,
    pub status: String,
    pub idempotency_key: String,
    pub payload: String,
    pub result_document_id: Option<u64>,
    pub last_error: Option<String>,
    pub attempt_count: u32,
    pub applied_at: Option<Timestamp>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
    pub metadata: Option<String>,
}

/// Bidder/customer portal clarifications (external principal flagged).
#[derive(Clone)]
#[spacetimedb::table(
    accessor = proposal_clarification,
    public,
    index(accessor = clarification_by_proposal, btree(columns = [proposal_id])),
    index(accessor = clarification_by_org, btree(columns = [organization_id]))
)]
pub struct ProposalClarification {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub proposal_id: u64,
    pub author_name: String,
    pub author_email: Option<String>,
    pub is_portal_principal: bool,
    pub question: String,
    pub answer: Option<String>,
    pub answered_by: Option<Identity>,
    pub answered_at: Option<Timestamp>,
    pub create_uid: Identity,
    pub create_date: Timestamp,
    pub write_uid: Identity,
    pub write_date: Timestamp,
}
