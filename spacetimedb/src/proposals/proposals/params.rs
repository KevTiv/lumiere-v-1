use spacetimedb::{SpacetimeType, Timestamp};

// ── Input Params ─────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProposalParams {
    pub title: String,
    pub client_name: String,
    pub currency_id: u64,
    pub value: f64,
    pub deadline: Option<Timestamp>,
    pub description: Option<String>,
    pub template_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub document_folder_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProposalParams {
    pub title: Option<String>,
    pub client_name: Option<String>,
    pub currency_id: Option<u64>,
    pub value: Option<f64>,
    pub deadline: Option<Timestamp>,
    pub description: Option<String>,
    pub template_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub document_folder_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpsertProposalSectionParams {
    pub title: String,
    pub content: String,
    pub status: String,
    pub sequence: u32,
    pub ai_suggestion: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AddProposalLineItemParams {
    pub section_id: Option<u64>,
    pub product_id: u64,
    pub product_name: String,
    pub product_variant_id: Option<u64>,
    pub description: Option<String>,
    pub quantity: f64,
    pub price_unit: f64,
    pub discount: f64,
    pub notes: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProposalLineItemParams {
    pub quantity: Option<f64>,
    pub price_unit: Option<f64>,
    pub discount: Option<f64>,
    pub notes: Option<String>,
    pub description: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateProposalSourceDocParams {
    pub name: Option<String>,
    pub content: Option<String>,
    pub doc_type: Option<String>,
    pub word_count: Option<u32>,
    pub document_id: Option<u64>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RecordProposalBidDecisionParams {
    pub decision: String,
    pub rationale: String,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ConvertProposalToSaleOrderParams {
    pub warehouse_id: u64,
    pub pricelist_id: u64,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ConvertProposalToProjectParams {
    pub bill_type: String,
    pub pricing_type: String,
}

// ── Wave D/E params ──────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProposalTemplateParams {
    pub name: String,
    pub category: String,
    pub locale: String,
    pub country_pack_key: Option<String>,
    pub sections_json: String,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProposalClauseParams {
    pub clause_key: String,
    pub title: String,
    pub body: String,
    pub locale: String,
    pub country_pack_key: Option<String>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpsertProposalComplianceRequirementParams {
    pub requirement_key: String,
    pub title: String,
    pub description: Option<String>,
    pub is_required: bool,
    pub is_complete: bool,
    pub is_waived: bool,
    pub waiver_rationale: Option<String>,
    pub evidence_document_id: Option<u64>,
    pub sequence: u32,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct ApplyProposalAnalysisParams {
    pub source: String,
    pub is_mock: bool,
    pub findings_json: String,
    pub requirements_json: String,
    pub evaluation_criteria_json: String,
    pub suggested_sections_json: String,
    pub score_json: Option<String>,
    pub materialize_compliance: bool,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpsertProposalProcurementScoreParams {
    pub country_pack_key: String,
    pub score_kind: String,
    pub score_value: f64,
    pub max_value: f64,
    pub notes: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProposalIntegrationIntentParams {
    pub proposal_version_id: Option<u64>,
    pub intent_type: String,
    pub idempotency_key: String,
    pub payload: String,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CompleteProposalIntegrationIntentParams {
    pub result_document_id: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct FailProposalIntegrationIntentParams {
    pub last_error: String,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateProposalClarificationParams {
    pub author_name: String,
    pub author_email: Option<String>,
    pub is_portal_principal: bool,
    pub question: String,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct AnswerProposalClarificationParams {
    pub answer: String,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct LinkProposalVersionEsignParams {
    pub document_id: u64,
    pub proposal_version_id: u64,
    pub provider: String,
    pub external_envelope_id: String,
    pub signers_json: Option<String>,
    pub metadata: Option<String>,
}
