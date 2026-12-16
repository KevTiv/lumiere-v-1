/// Opportunities Module — Opportunity Management
///
/// Tables:
///   - Opportunity
///   - OpportunityStage
///   - OpportunityLine
use crate::core::business_changes::{capture_business_audit, merge_business_audit_changes};
use crate::core::business_changes::{history_fields, write_business_audit};
use spacetimedb::{Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::accounting::tax_management::account_tax;
use crate::core::organization::company_id_from_scope;
use crate::core::permissions::role;
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::core::reference::{currency, uom};
use crate::core::users::{find_user_profile_for_organization, user_organization};
use crate::core::utm::{utm_campaign, utm_medium, utm_source};
use crate::crm::contacts::{contact, contact_tag, Contact};
use crate::crm::leads::lead_lost_reason;
use crate::crm::require_single_company_crm_scope;
use crate::helpers::{check_permission, AuditLogParams};
use crate::inventory::product::product;
use crate::sales::sales_core::{
    create_sale_order, sale_order, sale_order_line, CreateSaleOrderLineParams,
    CreateSaleOrderParams,
};

// ══════════════════════════════════════════════════════════════════════════════
// PARAMS TYPES
// ══════════════════════════════════════════════════════════════════════════════

/// Params for creating an opportunity.
/// Scope: `organization_id` is a flat reducer param (not in this struct).
///
/// `is_won`/`is_lost` (CRM-RI-011) are NOT trusted as-is: `create_opportunity`
/// derives the true lifecycle state from `stage_id`'s `is_won` flag and
/// rejects any caller-supplied combination that disagrees with it (including
/// `(true, true)`, which is always rejected). See `OpportunityState` and
/// `resolve_target_state` for the exact rule.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateOpportunityParams {
    pub name: String,
    pub expected_revenue: f64,
    pub probability: f64,
    pub stage_id: u64,
    pub priority: String,
    pub is_won: bool,
    pub is_lost: bool,
    pub tag_ids: Vec<u64>,
    // Relations
    pub lead_id: Option<u64>,
    pub partner_id: Option<u64>,
    pub contact_id: Option<u64>,
    pub campaign_id: Option<u64>,
    pub medium_id: Option<u64>,
    pub source_id: Option<u64>,
    pub user_id: Option<Identity>,
    pub team_id: Option<u64>,
    pub company_id: Option<u64>,
    pub company_currency_id: Option<u64>,
    pub lost_reason_id: Option<u64>,
    // Dates
    pub date_open: Option<Timestamp>,
    pub date_closed: Option<Timestamp>,
    pub date_deadline: Option<Timestamp>,
    pub date_last_stage_update: Option<Timestamp>,
    // Metrics
    pub day_open: Option<i32>,
    pub day_close: Option<i32>,
    // Display
    pub color: Option<String>,
    pub description: Option<String>,
    pub metadata: Option<String>,
}

/// Params for the `convert_opportunity_to_sale_order` workflow action.
#[derive(SpacetimeType, Clone, Debug)]
pub struct ConvertOpportunityParams {
    pub pricelist_id: u64,
    pub warehouse_id: u64,
}

/// Params for adding a product line to an open opportunity.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateOpportunityLineParams {
    pub product_id: u64,
    pub name: Option<String>,
    pub quantity: f64,
    pub uom_id: u64,
    pub price_unit: f64,
    pub discount: f64,
    pub tax_ids: Vec<u64>,
    pub sequence: i32,
    pub metadata: Option<String>,
}

/// Params for updating an opportunity.
///
/// Nullable relations use the three-state `Option<Option<T>>` patch contract
/// (CRM-RI-012; precedent: `accounting::chart_of_accounts::UpdateAccountAccountParams`,
/// `crm::leads::UpdateLeadParams`): outer `None` = field not sent (leave
/// unchanged), outer `Some(None)` = explicit clear, outer `Some(Some(v))` =
/// validate and replace. Applies to `partner_id`, `contact_id`,
/// `lost_reason_id`, `date_deadline`, `date_closed`, `description`.
///
/// Non-nullable table columns (`name`, `expected_revenue`, `probability`,
/// `stage_id`, `priority`) stay single-level `Option<T>`: `None` = unchanged,
/// `Some(v)` = replace. They can never be cleared because the underlying
/// column itself is not nullable.
///
/// `tag_ids: Option<Vec<u64>>` is a collection governed by the plan's §4.4
/// collection-patch contract, not the scalar contract above: absent =
/// unchanged, `Some(vec)` = full replace (including `Some(vec![])` to clear
/// all tags). No incremental add/remove ops.
///
/// `is_won`/`is_lost` (CRM-RI-011) are replaced by a single `desired_state`:
/// absent = no explicit lifecycle transition requested this call (the
/// current state is kept, subject to the stage-consistency rule below);
/// `Some(state)` = explicitly request that transition, checked against
/// `validate_transition`. Regardless of `desired_state`, the *final* state
/// is always forced consistent with the resolved stage's `is_won` flag: a
/// won stage always forces `Won` (even with no explicit request — moving
/// onto a won stage is itself a win), a non-won stage always rejects `Won`
/// (explicit or implied by leaving the opportunity at a prior `Won` state —
/// the caller must explicitly reopen or lose it when moving off a won
/// stage). See `resolve_target_state` for the exact rule.
/// `date_closed`/`lost_reason_id` are server-derived whenever a lifecycle
/// transition actually occurs; on calls that don't change lifecycle state,
/// the normal three-state patch contract governs them (see
/// `update_opportunity`).
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateOpportunityParams {
    pub name: Option<String>,
    pub expected_revenue: Option<f64>,
    pub probability: Option<f64>,
    pub stage_id: Option<u64>,
    pub priority: Option<String>,
    pub desired_state: Option<OpportunityState>,
    pub partner_id: Option<Option<u64>>,
    pub contact_id: Option<Option<u64>>,
    pub date_deadline: Option<Option<Timestamp>>,
    pub date_closed: Option<Option<Timestamp>>,
    pub lost_reason_id: Option<Option<u64>>,
    pub description: Option<Option<String>>,
    pub tag_ids: Option<Vec<u64>>,
}

/// Params for creating an opportunity pipeline stage.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateOpportunityStageParams {
    pub name: String,
    pub sequence: i32,
    pub probability: f64,
    pub requirements: Option<String>,
    pub fold: bool,
    pub is_won: bool,
    pub team_id: Option<u64>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

/// Params for updating an opportunity pipeline stage.
/// `None` = keep existing value for every field.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateOpportunityStageParams {
    pub name: Option<String>,
    pub sequence: Option<i32>,
    pub probability: Option<f64>,
    pub requirements: Option<String>,
    pub fold: Option<bool>,
    pub is_won: Option<bool>,
    pub team_id: Option<u64>,
    pub is_active: Option<bool>,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// LIFECYCLE STATE (CRM-RI-011)
// ══════════════════════════════════════════════════════════════════════════════

/// Opportunity lifecycle state, derived from `(is_won, is_lost)`.
///
/// The two boolean columns are kept on `Opportunity` for client binding
/// compatibility (a schema/binding change is out of scope here), but every
/// write path resolves through this enum instead of trusting the raw
/// booleans directly, so `(is_won, is_lost) = (true, true)` can never be
/// written. See `validate_transition` for the allowed state graph and
/// `resolve_target_state` for how the target stage's `is_won` flag governs
/// the Won axis of this state.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum OpportunityState {
    Open,
    Won,
    Lost,
}

impl OpportunityState {
    /// Infallible read of persisted flags, used when loading the *existing*
    /// row. Legacy data that somehow has `(true, true)` (should be
    /// unreachable once every write path goes through this module) is
    /// treated as `Won` rather than panicking on read.
    fn from_flags(is_won: bool, is_lost: bool) -> OpportunityState {
        match (is_won, is_lost) {
            (false, true) => OpportunityState::Lost,
            (true, _) => OpportunityState::Won,
            (false, false) => OpportunityState::Open,
        }
    }

    /// Strict parse of freshly caller-supplied flags (`CreateOpportunityParams`):
    /// `(true, true)` is rejected outright instead of being silently resolved.
    fn from_flags_strict(is_won: bool, is_lost: bool) -> Result<OpportunityState, String> {
        match (is_won, is_lost) {
            (true, true) => Err("opportunity cannot be both won and lost".to_string()),
            (true, false) => Ok(OpportunityState::Won),
            (false, true) => Ok(OpportunityState::Lost),
            (false, false) => Ok(OpportunityState::Open),
        }
    }

    fn to_flags(self) -> (bool, bool) {
        match self {
            OpportunityState::Open => (false, false),
            OpportunityState::Won => (true, false),
            OpportunityState::Lost => (false, true),
        }
    }
}

/// Validates a lifecycle transition. Allowed edges: no-op (state -> itself),
/// `Open -> Won`, `Open -> Lost`, `Won -> Open` (explicit reopen), `Lost ->
/// Open` (explicit reopen). `Won -> Lost` and `Lost -> Won` are rejected
/// outright — the caller must reopen first, then move to the other terminal
/// state in a separate call.
fn validate_transition(from: OpportunityState, to: OpportunityState) -> Result<(), String> {
    use OpportunityState::{Lost, Open, Won};
    match (from, to) {
        (Open, Open) | (Won, Won) | (Lost, Lost) => Ok(()),
        (Open, Won) | (Open, Lost) | (Won, Open) | (Lost, Open) => Ok(()),
        (Won, Lost) | (Lost, Won) => Err(
            "cannot move directly between won and lost — reopen the opportunity first".to_string(),
        ),
    }
}

/// Resolves the final lifecycle state for a write, given the opportunity's
/// current state, an optional explicit transition request, and whether the
/// resolved target stage is a won stage.
///
/// Stage-consistency rule (CRM-RI-011 — chosen and documented here so every
/// write path agrees): the target stage's `is_won` flag is authoritative for
/// the Won axis.
/// - A won stage always forces the final state to `Won` — moving an
///   opportunity onto a won stage is itself a win, even with no explicit
///   `desired_state` (derive, don't trust). An explicit request for
///   anything other than `Won` (i.e. `Lost`) while targeting a won stage is
///   a contradiction and is rejected outright.
/// - A non-won stage never allows `Won`, whether requested explicitly or
///   implied by leaving the opportunity at its current `Won` state — moving
///   an opportunity off a won stage requires the caller to explicitly
///   reopen (`Open`) or lose (`Lost`) it in the same call.
/// Every resolved transition is additionally checked against
/// `validate_transition`.
fn resolve_target_state(
    existing_state: OpportunityState,
    desired_state: Option<OpportunityState>,
    stage_is_won: bool,
) -> Result<OpportunityState, String> {
    if stage_is_won {
        if let Some(d) = desired_state {
            if d != OpportunityState::Won {
                return Err(
                    "cannot request this lifecycle change while the target stage is a won stage"
                        .to_string(),
                );
            }
        }
        validate_transition(existing_state, OpportunityState::Won)?;
        return Ok(OpportunityState::Won);
    }

    let target = desired_state.unwrap_or(existing_state);
    if target == OpportunityState::Won {
        return Err("target stage is not a won stage — the opportunity cannot be won".to_string());
    }

    validate_transition(existing_state, target)?;
    Ok(target)
}

// ══════════════════════════════════════════════════════════════════════════════
// TABLES: OPPORTUNITIES
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::table(
    accessor = opportunity,
    index(name = "opp_by_org_idx", accessor = opp_by_org, btree(columns = [organization_id])),
    index(name = "opp_by_stage_idx", accessor = opp_by_stage, btree(columns = [stage_id]))
)]
#[derive(Clone)]
pub struct Opportunity {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub lead_id: Option<u64>,
    pub name: String,
    pub expected_revenue: f64,
    pub probability: f64,
    pub stage_id: u64,
    pub priority: String,
    pub color: Option<String>,
    pub partner_id: Option<u64>,
    pub contact_id: Option<u64>,
    pub campaign_id: Option<u64>,
    pub medium_id: Option<u64>,
    pub source_id: Option<u64>,
    pub user_id: Option<Identity>,
    pub team_id: Option<u64>,
    pub company_currency_id: Option<u64>,
    pub company_id: Option<u64>,
    pub date_open: Option<Timestamp>,
    pub date_closed: Option<Timestamp>,
    pub date_deadline: Option<Timestamp>,
    pub date_last_stage_update: Option<Timestamp>,
    pub day_open: Option<i32>,
    pub day_close: Option<i32>,
    pub is_won: bool,
    pub is_lost: bool,
    pub lost_reason_id: Option<u64>,
    pub description: Option<String>,
    pub tag_ids: Vec<u64>,
    pub created_by: Identity,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = opp_stage,
    index(accessor = stage_by_org, btree(columns = [organization_id]))
)]
pub struct OpportunityStage {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub sequence: i32,
    pub probability: f64,
    pub requirements: Option<String>,
    pub fold: bool,
    pub is_won: bool,
    pub team_id: Option<u64>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = opportunity_line,
    index(accessor = opportunity_line_by_organization, btree(columns = [organization_id]))
)]
pub struct OpportunityLine {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub opportunity_id: u64,
    pub product_id: Option<u64>,
    pub name: String,
    pub quantity: f64,
    pub uom_id: Option<u64>,
    pub price_unit: f64,
    pub price_subtotal: f64,
    pub discount: f64,
    pub tax_ids: Vec<u64>,
    pub sequence: i32,
    pub created_at: Timestamp,
    pub metadata: Option<String>,
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: OPPORTUNITY MANAGEMENT
// ══════════════════════════════════════════════════════════════════════════════

/// Lead-converted opportunities may have `company_id: None` until a company-scoped write.
fn resolve_opportunity_company_id(opp: &Opportunity, company_id: u64) -> Result<u64, String> {
    match opp.company_id {
        Some(cid) if cid != company_id => Err("Record does not belong to this company".to_string()),
        Some(cid) => Ok(cid),
        None => Ok(company_id),
    }
}

// ── Relation validation helpers (CRM-RI-002) ────────────────────────────────
//
// Note: `team_id` is intentionally not validated here — this schema has no
// backing "sales team" table (no `crm_team`/`sales_team` accessor exists
// anywhere in the codebase), so there is nothing to load and check it
// against. Flagging this as a follow-up rather than inventing a table.

/// Validates that `campaign_id`, if present, references a UTM campaign owned
/// by this organization.
fn validate_opportunity_campaign_id(
    ctx: &ReducerContext,
    organization_id: u64,
    campaign_id: Option<u64>,
) -> Result<(), String> {
    let Some(campaign_id) = campaign_id else {
        return Ok(());
    };
    let campaign = ctx
        .db
        .utm_campaign()
        .id()
        .find(&campaign_id)
        .ok_or("Campaign not found")?;
    if campaign.organization_id != organization_id {
        return Err("Campaign does not belong to this organization".to_string());
    }
    Ok(())
}

/// Validates that `medium_id`, if present, references a UTM medium owned by
/// this organization.
fn validate_opportunity_medium_id(
    ctx: &ReducerContext,
    organization_id: u64,
    medium_id: Option<u64>,
) -> Result<(), String> {
    let Some(medium_id) = medium_id else {
        return Ok(());
    };
    let medium = ctx
        .db
        .utm_medium()
        .id()
        .find(&medium_id)
        .ok_or("Medium not found")?;
    if medium.organization_id != organization_id {
        return Err("Medium does not belong to this organization".to_string());
    }
    Ok(())
}

/// Validates that `source_id`, if present, references a UTM source owned by
/// this organization.
fn validate_opportunity_source_id(
    ctx: &ReducerContext,
    organization_id: u64,
    source_id: Option<u64>,
) -> Result<(), String> {
    let Some(source_id) = source_id else {
        return Ok(());
    };
    let source = ctx
        .db
        .utm_source()
        .id()
        .find(&source_id)
        .ok_or("Source not found")?;
    if source.organization_id != organization_id {
        return Err("Source does not belong to this organization".to_string());
    }
    Ok(())
}

/// Validates that `lost_reason_id`, if present, references an active lost
/// reason owned by this organization.
fn validate_opportunity_lost_reason_id(
    ctx: &ReducerContext,
    organization_id: u64,
    lost_reason_id: Option<u64>,
) -> Result<(), String> {
    let Some(lost_reason_id) = lost_reason_id else {
        return Ok(());
    };
    let reason = ctx
        .db
        .lead_lost_reason()
        .id()
        .find(&lost_reason_id)
        .ok_or("Lost reason not found")?;
    if reason.organization_id != organization_id {
        return Err("Lost reason does not belong to this organization".to_string());
    }
    if !reason.is_active {
        return Err("Lost reason is inactive".to_string());
    }
    Ok(())
}

/// Validates a `partner_id`/`contact_id`-style relation: the referenced
/// contact must exist, belong to this organization, and not be soft-deleted
/// or merged away. `field_label` is used to produce a field-specific error
/// (e.g. "Partner", "Contact").
fn validate_opportunity_contact_relation(
    ctx: &ReducerContext,
    organization_id: u64,
    field_label: &str,
    contact_id: Option<u64>,
) -> Result<(), String> {
    let Some(contact_id) = contact_id else {
        return Ok(());
    };
    let contact = ctx
        .db
        .contact()
        .id()
        .find(&contact_id)
        .ok_or_else(|| format!("{field_label} not found"))?;
    if contact.organization_id != organization_id {
        return Err(format!(
            "{field_label} does not belong to this organization"
        ));
    }
    if contact.deleted_at.is_some() {
        return Err(format!("{field_label} has been deleted"));
    }
    if contact.merge_target_id.is_some() {
        return Err(format!(
            "{field_label} has been merged into another contact"
        ));
    }
    Ok(())
}

/// Validates every id in `tag_ids` exists and belongs to this organization.
/// Rejects the whole operation if any tag is invalid — tags are never
/// silently dropped.
fn validate_opportunity_tag_ids(
    ctx: &ReducerContext,
    organization_id: u64,
    tag_ids: &[u64],
) -> Result<(), String> {
    for tag_id in tag_ids {
        let tag = ctx
            .db
            .contact_tag()
            .id()
            .find(tag_id)
            .ok_or_else(|| format!("Tag {tag_id} not found"))?;
        if tag.organization_id != organization_id {
            return Err(format!("Tag {tag_id} does not belong to this organization"));
        }
    }
    Ok(())
}

/// Validates that `company_currency_id`, if present, references a real,
/// active currency. `Currency` is a global reference table (no organization
/// column), so only existence and active state are checked.
fn validate_opportunity_currency_id(
    ctx: &ReducerContext,
    company_currency_id: Option<u64>,
) -> Result<(), String> {
    let Some(currency_id) = company_currency_id else {
        return Ok(());
    };
    let currency = ctx
        .db
        .currency()
        .id()
        .find(&currency_id)
        .ok_or("Currency not found")?;
    if !currency.active {
        return Err("Currency is inactive".to_string());
    }
    Ok(())
}

/// Validates every id in an opportunity line's `tax_ids` exists, belongs to
/// this organization and company, and is active.
fn validate_opportunity_line_tax_ids(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    tax_ids: &[u64],
) -> Result<(), String> {
    for tax_id in tax_ids {
        let tax = ctx
            .db
            .account_tax()
            .id()
            .find(tax_id)
            .ok_or_else(|| format!("Tax {tax_id} not found"))?;
        if tax.organization_id != organization_id || tax.company_id != company_id {
            return Err(format!(
                "Tax {tax_id} does not belong to this organization and company"
            ));
        }
        if !tax.active {
            return Err(format!("Tax {tax_id} is inactive"));
        }
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn create_opportunity(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateOpportunityParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "opportunity", "create")?;

    require_single_company_crm_scope(ctx, organization_id, params.company_id)?;
    let operating_company_id = company_id_from_scope(ctx, organization_id, params.company_id)?;
    let (creation, replay) = crate::forms::record_creation::prepare_creation(
        ctx,
        organization_id,
        operating_company_id,
        "opportunity",
        params.metadata.as_deref(),
        &params,
    )?;
    if replay.is_some() {
        return Ok(());
    }

    if params.name.is_empty() {
        return Err("Opportunity name cannot be empty".to_string());
    }

    let stage = ctx
        .db
        .opp_stage()
        .id()
        .find(&params.stage_id)
        .ok_or("Stage not found")?;
    if stage.organization_id != organization_id {
        return Err("Stage does not belong to this organization".to_string());
    }

    require_single_company_crm_scope(ctx, organization_id, params.company_id)?;
    validate_opportunity_contact_relation(ctx, organization_id, "Partner", params.partner_id)?;
    validate_opportunity_contact_relation(ctx, organization_id, "Contact", params.contact_id)?;
    validate_opportunity_campaign_id(ctx, organization_id, params.campaign_id)?;
    validate_opportunity_medium_id(ctx, organization_id, params.medium_id)?;
    validate_opportunity_source_id(ctx, organization_id, params.source_id)?;
    validate_opportunity_currency_id(ctx, params.company_currency_id)?;
    validate_opportunity_tag_ids(ctx, organization_id, &params.tag_ids)?;

    // CRM-RI-011: derive the true lifecycle state from the target stage
    // rather than trusting the caller's raw (is_won, is_lost) pair.
    let requested_state = OpportunityState::from_flags_strict(params.is_won, params.is_lost)?;
    let target_state =
        resolve_target_state(OpportunityState::Open, Some(requested_state), stage.is_won)?;
    let (is_won, is_lost) = target_state.to_flags();

    let date_closed = match target_state {
        OpportunityState::Open => None,
        OpportunityState::Won | OpportunityState::Lost => Some(ctx.timestamp),
    };

    let lost_reason_id = match target_state {
        OpportunityState::Lost => {
            let lr = params
                .lost_reason_id
                .ok_or_else(|| "lost opportunities require a lost_reason_id".to_string())?;
            validate_opportunity_lost_reason_id(ctx, organization_id, Some(lr))?;
            Some(lr)
        }
        OpportunityState::Won | OpportunityState::Open => {
            if params.lost_reason_id.is_some() {
                return Err(
                    "lost_reason_id can only be set when the opportunity is lost".to_string(),
                );
            }
            None
        }
    };

    let opp = ctx.db.opportunity().insert(Opportunity {
        id: 0,
        organization_id,
        lead_id: params.lead_id,
        name: params.name.clone(),
        expected_revenue: params.expected_revenue,
        probability: params.probability,
        stage_id: params.stage_id,
        priority: params.priority,
        color: params.color,
        partner_id: params.partner_id,
        contact_id: params.contact_id,
        campaign_id: params.campaign_id,
        medium_id: params.medium_id,
        source_id: params.source_id,
        user_id: params.user_id,
        team_id: params.team_id,
        company_currency_id: params.company_currency_id,
        company_id: Some(operating_company_id),
        date_open: params.date_open,
        date_closed,
        date_deadline: params.date_deadline,
        date_last_stage_update: params.date_last_stage_update,
        day_open: params.day_open,
        day_close: params.day_close,
        is_won,
        is_lost,
        lost_reason_id,
        description: params.description,
        tag_ids: params.tag_ids,
        // System-managed
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: params.metadata,
    });

    let creation_receipt = crate::forms::record_creation::finish_creation(
        ctx,
        organization_id,
        operating_company_id,
        "opportunity",
        opp.id,
        creation,
    )?;

    write_business_audit(
        ctx,
        organization_id,
        "create_opportunity",
        AuditLogParams {
            company_id: Some(operating_company_id),
            table_name: "opportunity",
            record_id: opp.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "name": params.name, "expected_revenue": params.expected_revenue })
                    .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "expected_revenue".to_string()],
            metadata: None,
        },
    )?;

    if let Some(receipt) = creation_receipt {
        crate::forms::record_creation_persistence::record_opportunity_creation(
            ctx,
            organization_id,
            operating_company_id,
            opp.id,
            &receipt,
        )?;
    }
    Ok(())
}

// ══════════════════════════════════════════════════════════════════════════════
// REDUCERS: OPPORTUNITY STAGE ADMIN
// ══════════════════════════════════════════════════════════════════════════════

#[spacetimedb::reducer]
pub fn create_opportunity_stage(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateOpportunityStageParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "opportunity_stage", "create")?;

    if params.name.is_empty() {
        return Err("Stage name cannot be empty".to_string());
    }

    let stage = ctx.db.opp_stage().insert(OpportunityStage {
        id: 0,
        organization_id,
        name: params.name.clone(),
        sequence: params.sequence,
        probability: params.probability,
        requirements: params.requirements,
        fold: params.fold,
        is_won: params.is_won,
        team_id: params.team_id,
        is_active: params.is_active,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_opportunity_stage",
        AuditLogParams {
            company_id: None,
            table_name: "opp_stage",
            record_id: stage.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({ "name": params.name, "sequence": params.sequence }).to_string(),
            ),
            changed_fields: vec!["name".to_string(), "sequence".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_opportunity_stage(
    ctx: &ReducerContext,
    organization_id: u64,
    stage_id: u64,
    params: UpdateOpportunityStageParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "opportunity_stage", "write")?;

    let stage = ctx
        .db
        .opp_stage()
        .id()
        .find(&stage_id)
        .ok_or("Stage not found")?;

    if stage.organization_id != organization_id {
        return Err("Stage does not belong to this organization".to_string());
    }

    let mut changed_fields = Vec::new();

    let name = match params.name {
        Some(v) => {
            if v.is_empty() {
                return Err("Stage name cannot be empty".to_string());
            }
            changed_fields.push("name".to_string());
            v
        }
        None => stage.name.clone(),
    };
    let sequence = params.sequence.unwrap_or(stage.sequence);
    if params.sequence.is_some() {
        changed_fields.push("sequence".to_string());
    }
    let probability = params.probability.unwrap_or(stage.probability);
    if params.probability.is_some() {
        changed_fields.push("probability".to_string());
    }
    if params.requirements.is_some() {
        changed_fields.push("requirements".to_string());
    }
    let requirements = params.requirements.or_else(|| stage.requirements.clone());
    let fold = params.fold.unwrap_or(stage.fold);
    if params.fold.is_some() {
        changed_fields.push("fold".to_string());
    }
    let is_won = params.is_won.unwrap_or(stage.is_won);
    if params.is_won.is_some() {
        changed_fields.push("is_won".to_string());
    }
    let team_id = params.team_id.or(stage.team_id);
    if params.team_id.is_some() {
        changed_fields.push("team_id".to_string());
    }
    let is_active = params.is_active.unwrap_or(stage.is_active);
    if params.is_active.is_some() {
        changed_fields.push("is_active".to_string());
    }
    if params.metadata.is_some() {
        changed_fields.push("metadata".to_string());
    }
    let metadata = params.metadata.or_else(|| stage.metadata.clone());

    let history = |source: &OpportunityStage| {
        history_fields!(
            source,
            name,
            sequence,
            probability,
            fold,
            is_won,
            team_id,
            is_active
        )
    };
    let history_before = history(&stage);
    let saved = ctx.db.opp_stage().id().update(OpportunityStage {
        name,
        sequence,
        probability,
        requirements,
        fold,
        is_won,
        team_id,
        is_active,
        metadata,
        ..stage
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_opportunity_stage",
        AuditLogParams {
            company_id: None,
            table_name: "opp_stage",
            record_id: stage_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields,
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_opportunity(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    opportunity_id: u64,
    params: UpdateOpportunityParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "opportunity", "write")?;

    let opp = ctx
        .db
        .opportunity()
        .id()
        .find(&opportunity_id)
        .ok_or("Opportunity not found")?;

    if opp.organization_id != organization_id {
        return Err("Opportunity does not belong to this organization".to_string());
    }

    require_single_company_crm_scope(ctx, organization_id, Some(company_id))?;
    let opp_company_id = resolve_opportunity_company_id(&opp, company_id)?;
    let opp = if opp.company_id.is_none() {
        Opportunity {
            company_id: Some(opp_company_id),
            ..opp
        }
    } else {
        opp
    };

    let mut name = opp.name.clone();
    let mut expected_revenue = opp.expected_revenue;
    let mut probability = opp.probability;
    let mut stage_id = opp.stage_id;
    let mut priority = opp.priority.clone();
    let mut partner_id = opp.partner_id;
    let mut contact_id = opp.contact_id;
    let mut date_deadline = opp.date_deadline;
    let mut date_last_stage_update = opp.date_last_stage_update;
    let mut description = opp.description.clone();
    let mut tag_ids = opp.tag_ids.clone();
    let mut changed_fields = Vec::new();

    if let Some(v) = &params.name {
        if v.is_empty() {
            return Err("Opportunity name cannot be empty".to_string());
        }
        name = v.clone();
        changed_fields.push("name".to_string());
    }
    if let Some(v) = params.expected_revenue {
        expected_revenue = v;
        changed_fields.push("expected_revenue".to_string());
    }
    if let Some(v) = &params.priority {
        priority = v.clone();
        changed_fields.push("priority".to_string());
    }

    // CRM-RI-012: nullable relations use the three-state patch contract —
    // absent = unchanged, Some(None) = explicit clear, Some(Some(v)) =
    // validate and replace.
    if let Some(inner) = params.partner_id {
        if let Some(v) = inner {
            validate_opportunity_contact_relation(ctx, organization_id, "Partner", Some(v))?;
        }
        partner_id = inner;
        changed_fields.push("partner_id".to_string());
    }
    if let Some(inner) = params.contact_id {
        if let Some(v) = inner {
            validate_opportunity_contact_relation(ctx, organization_id, "Contact", Some(v))?;
        }
        contact_id = inner;
        changed_fields.push("contact_id".to_string());
    }
    if let Some(inner) = params.date_deadline {
        date_deadline = inner;
        changed_fields.push("date_deadline".to_string());
    }
    if let Some(inner) = &params.description {
        description = inner.clone();
        changed_fields.push("description".to_string());
    }
    if let Some(v) = &params.tag_ids {
        validate_opportunity_tag_ids(ctx, organization_id, v)?;
        tag_ids = v.clone();
        changed_fields.push("tag_ids".to_string());
    }

    if let Some(new_stage_id) = params.stage_id {
        if new_stage_id != opp.stage_id {
            let stage = ctx
                .db
                .opp_stage()
                .id()
                .find(&new_stage_id)
                .ok_or("Stage not found")?;

            if stage.organization_id != organization_id {
                return Err("Stage does not belong to this organization".to_string());
            }

            stage_id = new_stage_id;
            date_last_stage_update = Some(ctx.timestamp);
            changed_fields.push("stage_id".to_string());
            changed_fields.push("date_last_stage_update".to_string());

            if params.probability.is_none() {
                probability = stage.probability;
                changed_fields.push("probability".to_string());
            }
        }
    }

    if let Some(v) = params.probability {
        probability = v;
        if !changed_fields.contains(&"probability".to_string()) {
            changed_fields.push("probability".to_string());
        }
    }

    // CRM-RI-011: derive the final lifecycle state from the (possibly just
    // updated) target stage rather than trusting caller-set is_won/is_lost
    // directly. `effective_stage` reflects `stage_id` after the block above,
    // whether or not the stage actually changed in this call.
    let effective_stage = ctx
        .db
        .opp_stage()
        .id()
        .find(&stage_id)
        .ok_or("Stage not found")?;
    let existing_state = OpportunityState::from_flags(opp.is_won, opp.is_lost);
    let target_state =
        resolve_target_state(existing_state, params.desired_state, effective_stage.is_won)?;
    let (is_won, is_lost) = target_state.to_flags();
    let state_changed = target_state != existing_state;
    if state_changed {
        changed_fields.push("is_won".to_string());
        changed_fields.push("is_lost".to_string());
    }

    // date_closed/lost_reason_id: normal three-state patch contract applies
    // when the lifecycle state isn't changing this call; on an actual
    // transition the server derives both, never trusting the caller's
    // values (CRM-RI-011).
    let mut date_closed = params.date_closed.unwrap_or(opp.date_closed);
    if params.date_closed.is_some() && !state_changed {
        changed_fields.push("date_closed".to_string());
    }
    if state_changed {
        date_closed = match target_state {
            OpportunityState::Open => None,
            OpportunityState::Won | OpportunityState::Lost => Some(ctx.timestamp),
        };
        if !changed_fields.contains(&"date_closed".to_string()) {
            changed_fields.push("date_closed".to_string());
        }
    }

    let mut lost_reason_id = params.lost_reason_id.unwrap_or(opp.lost_reason_id);
    match target_state {
        OpportunityState::Lost => {
            let lr = lost_reason_id
                .ok_or_else(|| "lost opportunities require a lost_reason_id".to_string())?;
            validate_opportunity_lost_reason_id(ctx, organization_id, Some(lr))?;
        }
        OpportunityState::Won | OpportunityState::Open => {
            if matches!(params.lost_reason_id, Some(Some(_))) {
                return Err(
                    "lost_reason_id can only be set when the opportunity is lost".to_string(),
                );
            }
            // Won/Open opportunities never carry a lost_reason — normalize
            // any pre-existing inconsistency rather than blocking unrelated
            // edits to a legacy row.
            lost_reason_id = None;
        }
    }
    if params.lost_reason_id.is_some() && !changed_fields.contains(&"lost_reason_id".to_string()) {
        changed_fields.push("lost_reason_id".to_string());
    }

    let user = find_user_profile_for_organization(ctx, ctx.sender(), organization_id)
        .ok_or("User not found")?;
    let user_org = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .find(|uo| uo.organization_id == organization_id && uo.is_active)
        .ok_or("User is not a member of this organization")?;
    let role_row = ctx
        .db
        .role()
        .id()
        .find(user_org.role_id)
        .ok_or("Role not found")?;
    crate::core::permissions::ensure_resource_fields_writable(
        ctx,
        organization_id,
        ctx.sender(),
        role_row.id,
        &role_row.name,
        user.is_superuser,
        "opportunity",
        &changed_fields,
    )?;

    let history = |source: &Opportunity| {
        history_fields!(
            source,
            name,
            expected_revenue,
            probability,
            stage_id,
            priority,
            is_won,
            is_lost,
            partner_id,
            contact_id,
            date_deadline,
            date_closed
        )
    };
    let history_before = history(&opp);
    let saved = ctx.db.opportunity().id().update(Opportunity {
        name,
        expected_revenue,
        probability,
        stage_id,
        priority,
        is_won,
        is_lost,
        partner_id,
        contact_id,
        date_deadline,
        date_closed,
        date_last_stage_update,
        lost_reason_id,
        description,
        tag_ids,
        updated_at: ctx.timestamp,
        ..opp
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_opportunity",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "opportunity",
            record_id: opportunity_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields,
            metadata: None,
        }
        .with_private_changes(history_before, history(&saved)),
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn create_opportunity_line(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    opportunity_id: u64,
    params: CreateOpportunityLineParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "opportunity", "write")?;

    if params.quantity <= 0.0 {
        return Err("Quantity must be greater than zero".to_string());
    }
    if params.price_unit < 0.0 {
        return Err("Unit price cannot be negative".to_string());
    }
    if params.discount < 0.0 || params.discount > 100.0 {
        return Err("Discount must be between 0 and 100".to_string());
    }

    let opp = ctx
        .db
        .opportunity()
        .id()
        .find(&opportunity_id)
        .ok_or("Opportunity not found")?;

    if opp.organization_id != organization_id {
        return Err("Opportunity does not belong to this organization".to_string());
    }

    require_single_company_crm_scope(ctx, organization_id, Some(company_id))?;
    let opp_company_id = resolve_opportunity_company_id(&opp, company_id)?;

    if opp.is_won || opp.is_lost {
        return Err("Cannot add lines to a closed opportunity".to_string());
    }

    if opp.company_id.is_none() {
        ctx.db.opportunity().id().update(Opportunity {
            company_id: Some(opp_company_id),
            updated_at: ctx.timestamp,
            ..opp
        });
    }

    let product = ctx
        .db
        .product()
        .id()
        .find(&params.product_id)
        .ok_or("Product not found")?;

    if product.organization_id != organization_id {
        return Err("Product does not belong to this organization".to_string());
    }

    let line_uom = ctx
        .db
        .uom()
        .id()
        .find(&params.uom_id)
        .ok_or("UoM not found")?;
    if line_uom.organization_id != organization_id {
        return Err("UoM does not belong to this organization".to_string());
    }
    if !line_uom.is_active {
        return Err("UoM is inactive".to_string());
    }
    let product_uom = ctx
        .db
        .uom()
        .id()
        .find(&product.uom_id)
        .ok_or("Product UoM not found")?;
    if line_uom.category_id != product_uom.category_id {
        return Err("UoM is not compatible with the product's UoM category".to_string());
    }

    validate_opportunity_line_tax_ids(ctx, organization_id, opp_company_id, &params.tax_ids)?;

    let discount_amount = params.price_unit * params.quantity * (params.discount / 100.0);
    let price_subtotal = params.price_unit * params.quantity - discount_amount;

    let line_name = params.name.unwrap_or_else(|| {
        product
            .display_name
            .clone()
            .unwrap_or_else(|| product.name.clone())
    });

    let line = ctx.db.opportunity_line().insert(OpportunityLine {
        id: 0,
        organization_id,
        company_id: opp_company_id,
        opportunity_id,
        product_id: Some(params.product_id),
        name: line_name,
        quantity: params.quantity,
        uom_id: Some(params.uom_id),
        price_unit: params.price_unit,
        price_subtotal,
        discount: params.discount,
        tax_ids: params.tax_ids.clone(),
        sequence: params.sequence,
        created_at: ctx.timestamp,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_opportunity_line",
        AuditLogParams {
            company_id: Some(opp_company_id),
            table_name: "opportunity_line",
            record_id: line.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "opportunity_id": opportunity_id,
                    "product_id": params.product_id,
                    "quantity": params.quantity,
                    "price_unit": params.price_unit,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "opportunity_id".to_string(),
                "product_id".to_string(),
                "quantity".to_string(),
                "price_unit".to_string(),
            ],
            metadata: None,
        },
    )?;

    Ok(())
}

/// Convert a CRM Opportunity into a Sale Order.
///
/// Fetches the opportunity and its lines, ensures the partner is flagged as
/// a customer, then creates a Sale Order with one line per OpportunityLine
/// (lines without a product_id are skipped).
#[spacetimedb::reducer]
pub fn convert_opportunity_to_sale_order(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    opportunity_id: u64,
    params: ConvertOpportunityParams,
) -> Result<(), String> {
    let mut business_audit_changes = Vec::new();
    check_permission(ctx, organization_id, "opportunity", "write")?;

    let opp = ctx
        .db
        .opportunity()
        .id()
        .find(&opportunity_id)
        .ok_or("Opportunity not found")?;

    if opp.organization_id != organization_id {
        return Err("Opportunity does not belong to this organization".to_string());
    }
    require_single_company_crm_scope(ctx, organization_id, Some(company_id))?;
    let opp_company_id = resolve_opportunity_company_id(&opp, company_id)?;

    // CRM-RI-005: idempotency is the exact 0..1 relation for this tenant,
    // company, and opportunity. One row is an already-applied retry; multiple
    // rows are an invariant failure and must never be hidden by picking one.
    let existing_orders: Vec<_> = ctx
        .db
        .sale_order()
        .iter()
        .filter(|order| {
            order.organization_id == organization_id
                && order.company_id == opp_company_id
                && order.opportunity_id == Some(opportunity_id)
        })
        .collect();
    match existing_orders.len() {
        0 => {}
        1 => return Ok(()),
        count => {
            return Err(format!(
                "Invariant violation: opportunity {opportunity_id} has {count} sale orders in company {opp_company_id}"
            ))
        }
    }

    let partner_id = opp
        .partner_id
        .ok_or("Opportunity has no partner — set a partner before converting")?;

    let currency_id = opp
        .company_currency_id
        .ok_or("Opportunity has no company_currency_id — set currency before converting")?;

    // Validate the partner up front (read-only) — the customer flag is only
    // flipped once every other validation below has passed.
    let partner = ctx.db.contact().id().find(&partner_id);
    let partner_needs_customer_flag = partner.as_ref().is_some_and(|p| !p.is_customer);
    if let Some(partner) = &partner {
        if partner.organization_id != organization_id {
            return Err("Opportunity partner does not belong to this organization".to_string());
        }
    }

    // Build SO lines from opportunity lines (skip those without a product).
    // All product/UoM validation happens here, before any row is mutated.
    let opp_lines: Vec<_> = ctx
        .db
        .opportunity_line()
        .iter()
        .filter(|l| l.opportunity_id == opportunity_id)
        .collect();

    let mut order_lines: Vec<CreateSaleOrderLineParams> = Vec::new();
    for l in &opp_lines {
        let Some(product_id) = l.product_id else {
            continue;
        };
        let product = ctx
            .db
            .product()
            .id()
            .find(&product_id)
            .ok_or_else(|| format!("Opportunity line product {product_id} not found"))?;
        if product.organization_id != organization_id {
            return Err(format!(
                "Opportunity line product {product_id} does not belong to this organization"
            ));
        }
        let uom_id = l.uom_id.unwrap_or(product.uom_id);
        if uom_id == 0 {
            return Err(format!(
                "Opportunity line product {product_id} has no UoM — set uom before converting"
            ));
        }
        order_lines.push(CreateSaleOrderLineParams {
            product_id,
            quantity: l.quantity,
            uom_id,
            price_unit: Some(l.price_unit),
            discount: l.discount,
            tax_ids: l.tax_ids.clone(),
            name: Some(l.name.clone()),
            sequence: l.sequence as u32,
            is_downpayment: false,
            display_type: None,
            product_variant_id: None,
            packaging_id: None,
            route_id: None,
            analytic_tag_ids: vec![],
            customer_lead: None,
            metadata: None,
        });
    }

    let so_params = CreateSaleOrderParams {
        company_id: Some(opp_company_id),
        partner_id,
        partner_invoice_id: partner_id,
        partner_shipping_id: partner_id,
        pricelist_id: params.pricelist_id,
        currency_id,
        warehouse_id: params.warehouse_id,
        order_lines,
        origin: Some(format!("CRM/{}", opportunity_id)),
        client_order_ref: None,
        payment_term_id: None,
        fiscal_position_id: None,
        team_id: opp.team_id,
        opportunity_id: Some(opportunity_id),
        proposal_id: None,
        note: opp.description.clone(),
        terms_and_conditions: None,
        validity_days: None,
        shipping_policy: None,
        picking_policy: None,
        campaign_id: opp.campaign_id,
        medium_id: opp.medium_id,
        source_id: opp.source_id,
        commitment_date: None,
        expected_date: opp.date_deadline,
        incoterm_id: None,
        incoterm: None,
        incoterm_location: None,
        carrier_id: None,
        customer_lead: None,
        analytic_account_id: None,
        user_id: opp.user_id,
        is_printed: None,
        is_locked: None,
        is_dropship: None,
        invoice_policy: None,
        message_follower_ids: None,
        message_partner_ids: None,
        message_channel_ids: None,
        activity_ids: None,
        metadata: None,
    };

    // CRM-RI-005: resolve the won stage deterministically before any mutation.
    // `OpportunityStage` has no company column, so scoping is organization-only
    // (flagged: cannot additionally scope by company without a schema change).
    // More than one `is_won` stage for the scope is a configuration error that
    // must be surfaced rather than silently resolved by picking the first match.
    let matching_won_stages: Vec<_> = ctx
        .db
        .opp_stage()
        .iter()
        .filter(|s| s.organization_id == organization_id && s.is_won)
        .collect();
    let won_stage = match matching_won_stages.len() {
        0 => return Err("Won stage not found".to_string()),
        1 => matching_won_stages.into_iter().next().expect("checked len == 1"),
        _ => {
            return Err(
                "organization has more than one won stage configured — resolve stage configuration before converting"
                    .to_string(),
            )
        }
    };

    // All validation above has passed — commit the mutations together.
    if let Some(partner) = partner {
        if !partner.is_customer {
            ctx.db.contact().id().update(Contact {
                is_customer: true,
                ..partner
            });
        }
    }

    create_sale_order(ctx, organization_id, so_params)?;

    ctx.db.opportunity().id().update(Opportunity {
        is_won: true,
        is_lost: false,
        stage_id: won_stage.id,
        date_closed: Some(ctx.timestamp),
        date_last_stage_update: Some(ctx.timestamp),
        probability: 100.0,
        updated_at: ctx.timestamp,
        ..opp
    });

    business_audit_changes.extend(capture_business_audit(
        ctx,
        organization_id,
        "convert_opportunity_to_sale_order",
        AuditLogParams {
            company_id: Some(opp_company_id),
            table_name: "opportunity",
            record_id: opportunity_id,
            action: "CONVERT_TO_SO",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "partner_id": partner_id,
                    "currency_id": currency_id,
                    "stage_id": won_stage.id,
                    "is_won": true,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "stage_id".to_string(),
                "is_won".to_string(),
                "is_lost".to_string(),
                "date_closed".to_string(),
                "date_last_stage_update".to_string(),
                "probability".to_string(),
            ],
            metadata: None,
        },
    )?);

    let opportunity = ctx
        .db
        .opportunity()
        .id()
        .find(&opportunity_id)
        .ok_or("Opportunity not found after conversion")?;
    let sale_orders: Vec<_> = ctx
        .db
        .sale_order()
        .iter()
        .filter(|order| {
            order.organization_id == organization_id
                && order.company_id == opp_company_id
                && order.opportunity_id == Some(opportunity_id)
        })
        .collect();
    let sale_order = match sale_orders.len() {
        1 => sale_orders
            .into_iter()
            .next()
            .expect("checked exactly one sale order"),
        0 => return Err("Sale order not found after opportunity conversion".to_string()),
        count => {
            return Err(format!(
                "Invariant violation: opportunity {opportunity_id} produced {count} sale orders in company {opp_company_id}"
            ))
        }
    };
    let mut changes = Vec::new();
    if partner_needs_customer_flag {
        let contact = ctx
            .db
            .contact()
            .id()
            .find(&partner_id)
            .ok_or("Opportunity partner not found after conversion")?;
        changes.push(RowChange::upsert_stdb_row(
            "contact",
            serde_json::json!({"id": contact.id}),
            &contact,
        )?);
    }
    changes.push(RowChange::upsert_stdb_row(
        "opportunity",
        serde_json::json!({"id": opportunity.id}),
        &opportunity,
    )?);
    changes.push(RowChange::upsert_stdb_row(
        "sale_order",
        serde_json::json!({"id": sale_order.id}),
        &sale_order,
    )?);
    let mut sale_order_lines: Vec<_> = ctx
        .db
        .sale_order_line()
        .iter()
        .filter(|line| line.order_id == sale_order.id)
        .collect();
    sale_order_lines.sort_by_key(|line| line.id);
    for line in sale_order_lines {
        changes.push(RowChange::upsert_stdb_row(
            "sale_order_line",
            serde_json::json!({"id": line.id}),
            &line,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.convert_opportunity_to_sale_order".to_string(),
            correlation_id: format!("opportunity:{opportunity_id}:sale-order:{}", sale_order.id),
            changes: merge_business_audit_changes(changes, business_audit_changes)?,
        },
    )?;

    Ok(())
}
