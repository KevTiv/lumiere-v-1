//! Proposal-only connector. The endpoint owner, tenant, receiving actor and
//! registered intake worker have separate authorities. No reducer reads ERP
//! observations or executes a report. Only decisions can create personal drafts.
use std::collections::BTreeSet;

use lumiere_policy_core::{
    ai_skills::USER_SKILL_PERMISSION_PREFIX,
    symbolic::{DesignV1, ManifestV2, APPLICATION_CONTRACT, GRAPH_HASH, SKILL},
    tenant_privacy::{
        recipient::{
            authorize_proposal, RecipientContext, RecipientGrant, RecipientProfile, RecipientScope,
            VerifiedEndpoint,
        },
        PrivacyPolicyDocument, ProtectedOperation,
    },
};
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use spacetimedb::{
    procedure, reducer, Identity, ProcedureContext, ReducerContext, SpacetimeType, Table, Timestamp,
};

use super::{
    platform_defaults::require_platform,
    work_programs::{
        ai_work_program_version, save_draft_rows, AiWorkProgramVersion,
        SaveAiWorkProgramDraftParams,
    },
};
use crate::{
    core::{
        audit::{audit_log, AuditLog},
        cold_tier_identity::{cold_tier_service_identity, require_active_service_identity},
        organization::{company, organization_settings},
        permissions::{
            build_policy_snapshot_row, caller_delegated_company_scope, effective_roles,
            PolicyActionGrant,
        },
        persistence::{record_organization_commit, OrganizationCommitInput, RowChange},
        reconstruction::require_writes_unfenced,
        users::{find_user_profile_for_identity, find_user_profile_for_organization},
    },
    helpers::{check_permission, roles_allow_permission},
    workflow::authorization::require_workflow_company_access,
};

const INTAKE_SERVICE: &str = "symbolic_proposal_intake";
const DENIED: &str = "symbolic proposal denied";
const CONFLICT: &str = "symbolic proposal idempotency conflict";
const PENDING: &str = "pending";
const ACCEPTED: &str = "accepted";
const DECLINED: &str = "declined";
const MAX_PENDING: usize = 20;
const MAX_INBOX: usize = 50;
const DAY: i64 = 86_400;

#[derive(Clone)]
#[spacetimedb::table(accessor = ai_symbolic_endpoint,
    index(accessor = ai_symbolic_endpoint_by_org, btree(columns = [organization_id])))]
pub struct AiSymbolicEndpoint {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[unique]
    pub scope_key: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub endpoint_id: String,
    pub issuer: String,
    pub audience: String,
    pub client_id: String,
    pub placement_generation: u64,
    pub valid_until_unix: i64,
    pub zero_retention: bool,
    pub enabled: bool,
    pub revision: u64,
    pub updated_at: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(accessor = ai_symbolic_grant,
    index(accessor = ai_symbolic_grant_by_org, btree(columns = [organization_id])))]
pub struct AiSymbolicGrant {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[unique]
    pub scope_key: String,
    #[unique]
    pub grant_digest: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub owner_identity: Identity,
    pub endpoint_row_id: u64,
    pub endpoint_revision: u64,
    pub revision: u64,
    pub expires_at_unix: i64,
    pub revoked: bool,
    pub updated_at: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(accessor = ai_symbolic_proposal,
    index(accessor = ai_symbolic_proposal_by_org, btree(columns = [organization_id])),
    index(accessor = ai_symbolic_proposal_by_owner, btree(columns = [organization_id, company_id, owner_identity])),
    index(accessor = ai_symbolic_proposal_by_status, btree(columns = [organization_id, owner_identity, status])))]
pub struct AiSymbolicProposal {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[unique]
    pub request_key: String,
    pub request_digest: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub owner_identity: Identity,
    pub grant_id: u64,
    pub grant_revision: u64,
    pub grant_digest: String,
    pub client_id: String,
    pub design_json: String,
    pub status: String,
    pub program_version_id: Option<u64>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(SpacetimeType)]
pub struct ConfigureAiSymbolicEndpointParams {
    pub company_id: u64,
    pub endpoint_id: String,
    pub expected_revision: u64,
    pub issuer: String,
    pub audience: String,
    pub client_id: String,
    pub placement_generation: u64,
    pub valid_until_unix: i64,
    pub zero_retention: bool,
}

#[derive(SpacetimeType)]
pub struct SetAiSymbolicEndpointEnabledParams {
    pub company_id: u64,
    pub endpoint_id: String,
    pub expected_revision: u64,
    pub enabled: bool,
}

#[derive(SpacetimeType)]
pub struct SetAiSymbolicGrantParams {
    pub company_id: u64,
    pub endpoint_id: String,
    pub endpoint_revision: u64,
    pub expected_revision: u64,
    pub expires_at_unix: i64,
    pub revoke: bool,
}

#[derive(SpacetimeType)]
pub struct SubmitAiSymbolicProposalParams {
    pub company_id: u64,
    pub grant_digest: String,
    pub request_id: String,
    pub design_json: String,
}

#[derive(SpacetimeType)]
pub struct DecideAiSymbolicProposalParams {
    pub company_id: u64,
    pub proposal_id: u64,
    pub accept: bool,
}

fn now(ctx: &ReducerContext) -> i64 {
    ctx.timestamp.to_micros_since_unix_epoch() / 1_000_000
}

fn next_revision(current: u64, expected: u64) -> Result<u64, String> {
    if current != expected {
        return Err(DENIED.into());
    }
    current.checked_add(1).ok_or_else(|| DENIED.into())
}

fn key(org: u64, company: u64, endpoint_id: &str) -> Result<String, String> {
    if org == 0
        || company == 0
        || endpoint_id.is_empty()
        || endpoint_id.len() > 128
        || !endpoint_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    {
        return Err(DENIED.into());
    }
    Ok(format!("{org}:{company}:{endpoint_id}"))
}

fn endpoint(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    id: &str,
) -> Result<AiSymbolicEndpoint, String> {
    ctx.db
        .ai_symbolic_endpoint()
        .scope_key()
        .find(&key(org, company, id)?)
        .ok_or_else(|| DENIED.into())
}

fn authorization_revision(hash: &str, grants: &[PolicyActionGrant]) -> Result<u64, String> {
    let resource = format!("{USER_SKILL_PERMISSION_PREFIX}{SKILL}");
    if grants
        .iter()
        .any(|grant| grant.resource == resource && grant.effect == "deny")
        || hash.len() != 16
    {
        return Err(DENIED.into());
    }
    // Same u64 FNV-1a representation as core::permissions::fnv1a_hash.
    u64::from_str_radix(hash, 16)
        .ok()
        .filter(|v| *v != 0)
        .ok_or_else(|| DENIED.into())
}

/// Read live actor permissions, never a cached or caller-provided snapshot.
pub(super) fn privacy_context(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    actor: Identity,
) -> Result<(PrivacyPolicyDocument, BTreeSet<u64>, u64), String> {
    if require_workflow_company_access(ctx, organization_id, company_id, actor)?
        || find_user_profile_for_organization(ctx, actor, organization_id)
            .and_then(|profile| profile.metadata)
            .is_some_and(|metadata| {
                metadata.contains(lumiere_policy_core::PERSISTENT_PLATFORM_OPERATOR_METADATA_PREFIX)
            })
        || ctx
            .db
            .cold_tier_service_identity()
            .cold_tier_service_identity_by_identity()
            .filter(&actor)
            .next()
            .is_some()
    {
        return Err(DENIED.into());
    }
    let settings = ctx
        .db
        .organization_settings()
        .organization_id()
        .find(organization_id)
        .ok_or(DENIED)?;
    let policy = PrivacyPolicyDocument::from_flags(&settings.feature_flags)?;
    let roles = effective_roles(ctx, organization_id, actor)?
        .into_iter()
        .map(|role| role.id)
        .collect();
    let snapshot = build_policy_snapshot_row(ctx, organization_id, actor)?;
    let revision = authorization_revision(&snapshot.version_hash, &snapshot.org_permission_grants)?;
    Ok((policy, roles, revision))
}

// Only explicit role and organization grants can authorize these actions.
// A platform operator or superuser bypass cannot supply user consent.
fn require_member_write(
    ctx: &ReducerContext,
    org: u64,
    actor: Identity,
    resource: &str,
) -> Result<(), String> {
    let roles = effective_roles(ctx, org, actor)?;
    if !roles_allow_permission(ctx, org, actor, &roles, false, resource, "write") {
        return Err(DENIED.into());
    }
    Ok(())
}

/// The pilot accepts only an issuer mapping its subject to the canonical native
/// identity. Neither the worker nor the user can choose another subject.
fn live_grant(
    ctx: &ReducerContext,
    ep: &AiSymbolicEndpoint,
    owner: Identity,
    revision: u64,
    expires_at_unix: i64,
) -> Result<RecipientGrant, String> {
    let (policy, role_ids, authorization_revision) =
        privacy_context(ctx, ep.organization_id, ep.company_id, owner)?;
    require_member_write(ctx, ep.organization_id, owner, "ai_work_program")?;
    let grant = RecipientGrant {
        scope: RecipientScope {
            organization_id: ep.organization_id,
            company_id: ep.company_id,
            actor_identity: owner.to_hex().to_string(),
            subject: owner.to_hex().to_string(),
            issuer: ep.issuer.clone(),
            audience: ep.audience.clone(),
            client_id: ep.client_id.clone(),
            endpoint_id: ep.endpoint_id.clone(),
            role_ids,
            authorization_revision,
            placement_generation: ep.placement_generation,
            privacy_revision: policy.revision,
            grant_revision: revision,
        },
        operation: ProtectedOperation::ExpensePostingReviewV1,
        profile: RecipientProfile::MonthlyExpenseReviewV1,
        expires_at_unix,
        revoked: false,
    };
    authorize_proposal(
        &grant,
        &RecipientContext {
            scope: &grant.scope,
            policy: &policy,
            now_unix: now(ctx),
            active_human_member: true,
            may_author: true,
            proposal_enabled: ep.enabled,
            endpoint: Some(VerifiedEndpoint {
                endpoint_id: &ep.endpoint_id,
                valid_until_unix: ep.valid_until_unix,
                zero_retention: ep.zero_retention,
            }),
        },
    )
    .map_err(|_| DENIED)?;
    Ok(grant)
}

/// Compare the newly resolved authority to the consent captured at grant time.
fn reauthorize(ctx: &ReducerContext, row: &AiSymbolicGrant) -> Result<RecipientGrant, String> {
    let ep = ctx
        .db
        .ai_symbolic_endpoint()
        .id()
        .find(row.endpoint_row_id)
        .ok_or(DENIED)?;
    if row.revoked
        || row.endpoint_revision != ep.revision
        || row.company_id != ep.company_id
        || row.organization_id != ep.organization_id
    {
        return Err(DENIED.into());
    }
    let grant = live_grant(
        ctx,
        &ep,
        row.owner_identity,
        row.revision,
        row.expires_at_unix,
    )?;
    if grant.fingerprint()? != row.grant_digest {
        return Err(DENIED.into());
    }
    Ok(grant)
}

// The restricted row captures the actor and exact grant pins. The general
// audit stream records only the sender, record and operation, never the layout.
fn audited_change(
    ctx: &ReducerContext,
    scope: (u64, u64),
    table: &'static str,
    record_id: u64,
    created: bool,
    operation: &'static str,
    change: RowChange,
) -> Result<Vec<RowChange>, String> {
    let audit = ctx.db.audit_log().insert(AuditLog {
        id: 0,
        organization_id: scope.0,
        company_id: Some(scope.1),
        table_name: table.into(),
        record_id,
        action: if created { "CREATE" } else { "UPDATE" }.into(),
        old_values: None,
        new_values: None,
        changed_fields: vec![operation.into()],
        user_identity: ctx.sender(),
        session_id: ctx.connection_id().map(|id| id.to_u128() as u64),
        ip_address: None,
        user_agent: None,
        timestamp: ctx.timestamp,
        metadata: None,
    });
    Ok(vec![
        change,
        RowChange::upsert_stdb_row("audit_log", json!({"id":audit.id}), &audit)?,
    ])
}

fn store_endpoint(
    ctx: &ReducerContext,
    row: AiSymbolicEndpoint,
    operation: &'static str,
) -> Result<Vec<RowChange>, String> {
    let table = ctx.db.ai_symbolic_endpoint();
    let created = row.id == 0;
    let row = if created {
        table.insert(row)
    } else {
        table.id().update(row)
    };
    audited_change(
        ctx,
        (row.organization_id, row.company_id),
        "ai_symbolic_endpoint",
        row.id,
        created,
        operation,
        RowChange::upsert_stdb_row("ai_symbolic_endpoint", json!({"id":row.id}), &row)?,
    )
}

fn store_grant(ctx: &ReducerContext, row: AiSymbolicGrant) -> Result<Vec<RowChange>, String> {
    let table = ctx.db.ai_symbolic_grant();
    let created = row.id == 0;
    let row = if created {
        table.insert(row)
    } else {
        table.id().update(row)
    };
    audited_change(
        ctx,
        (row.organization_id, row.company_id),
        "ai_symbolic_grant",
        row.id,
        created,
        if row.revoked { "revoke" } else { "consent" },
        RowChange::upsert_stdb_row("ai_symbolic_grant", json!({"id":row.id}), &row)?,
    )
}

fn store_proposal(ctx: &ReducerContext, row: AiSymbolicProposal) -> Result<Vec<RowChange>, String> {
    let table = ctx.db.ai_symbolic_proposal();
    let created = row.id == 0;
    let row = if created {
        table.insert(row)
    } else {
        table.id().update(row)
    };
    audited_change(
        ctx,
        (row.organization_id, row.company_id),
        "ai_symbolic_proposal",
        row.id,
        created,
        match row.status.as_str() {
            PENDING => "receive",
            ACCEPTED => "approve",
            DECLINED => "decline",
            _ => return Err(DENIED.into()),
        },
        RowChange::upsert_stdb_row("ai_symbolic_proposal", json!({"id":row.id}), &row)?,
    )
}

fn valid_registration(params: &ConfigureAiSymbolicEndpointParams, at: i64) -> bool {
    let reference = |s: &str| {
        !s.is_empty() && s.len() <= 512 && s.bytes().all(|b| b.is_ascii_graphic() && b != b'*')
    };
    let https = |s: &str| {
        reference(s)
            && s.strip_prefix("https://").is_some_and(|rest| {
                !rest.is_empty() && !rest.starts_with('/') && !rest.contains(['?', '#', '@', '\\'])
            })
    };
    reference(&params.client_id)
        && https(&params.issuer)
        && https(&params.audience)
        && params.placement_generation > 0
        && params.valid_until_unix > at
        && params.valid_until_unix <= at.saturating_add(365 * DAY)
}

/// The platform verifies an exact issuer, client, audience and deployment.
/// Even replacement with identical settings requires new organizational consent.
#[reducer]
pub fn configure_ai_symbolic_endpoint(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ConfigureAiSymbolicEndpointParams,
) -> Result<(), String> {
    require_platform(ctx)?;
    require_writes_unfenced(ctx, organization_id)?;
    let scope_key = key(organization_id, params.company_id, &params.endpoint_id)?;
    if !valid_registration(&params, now(ctx))
        || !ctx
            .db
            .company()
            .id()
            .find(params.company_id)
            .is_some_and(|c| c.organization_id == organization_id && c.deleted_at.is_none())
    {
        return Err(DENIED.into());
    }
    let prior = ctx.db.ai_symbolic_endpoint().scope_key().find(&scope_key);
    let revision = next_revision(
        prior.as_ref().map_or(0, |row| row.revision),
        params.expected_revision,
    )?;
    let correlation_id = format!("symbolic-endpoint:{scope_key}:{revision}");
    let row = AiSymbolicEndpoint {
        id: prior.map_or(0, |row| row.id),
        scope_key,
        organization_id,
        company_id: params.company_id,
        endpoint_id: params.endpoint_id,
        issuer: params.issuer,
        audience: params.audience,
        client_id: params.client_id,
        placement_generation: params.placement_generation,
        valid_until_unix: params.valid_until_unix,
        zero_retention: params.zero_retention,
        enabled: false,
        revision,
        updated_at: ctx.timestamp,
    };
    let changes = store_endpoint(ctx, row, "verify")?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.configure_ai_symbolic_endpoint".to_string(),
            correlation_id,
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn set_ai_symbolic_endpoint_enabled(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SetAiSymbolicEndpointEnabledParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "organization", "write")?;
    require_member_write(ctx, organization_id, ctx.sender(), "organization")?;
    if caller_delegated_company_scope(ctx, organization_id).is_some()
        || require_workflow_company_access(ctx, organization_id, params.company_id, ctx.sender())?
    {
        return Err(DENIED.into());
    }
    let mut row = endpoint(ctx, organization_id, params.company_id, &params.endpoint_id)?;
    if params.enabled && row.valid_until_unix <= now(ctx) {
        return Err(DENIED.into());
    }
    row.revision = next_revision(row.revision, params.expected_revision)?;
    row.enabled = params.enabled;
    row.updated_at = ctx.timestamp;
    let correlation_id = format!("symbolic-endpoint:{}:{}", row.id, row.revision);
    let changes = store_endpoint(ctx, row, if params.enabled { "enable" } else { "disable" })?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.set_ai_symbolic_endpoint_enabled".to_string(),
            correlation_id,
            changes,
        },
    )?;
    Ok(())
}

/// Only the present member can authorize this endpoint for their own account.
/// Revocation requires no valid endpoint, live external policy or author role.
#[reducer]
pub fn set_ai_symbolic_grant(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SetAiSymbolicGrantParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let ep = endpoint(ctx, organization_id, params.company_id, &params.endpoint_id)?;
    let owner = ctx.sender();
    let scope_key = format!("{}:{}", ep.id, owner.to_hex());
    let prior = ctx.db.ai_symbolic_grant().scope_key().find(&scope_key);
    let revision = next_revision(
        prior.as_ref().map_or(0, |r| r.revision),
        params.expected_revision,
    )?;
    let row = if params.revoke {
        let mut row = prior.ok_or(DENIED)?;
        if row.owner_identity != owner
            || row.organization_id != organization_id
            || row.company_id != params.company_id
        {
            return Err(DENIED.into());
        }
        row.revoked = true;
        row.revision = revision;
        row.updated_at = ctx.timestamp;
        row
    } else {
        check_permission(ctx, organization_id, "ai_work_program", "write")?;
        if params.endpoint_revision != ep.revision
            || params.expires_at_unix > ep.valid_until_unix
            || params.expires_at_unix > now(ctx).saturating_add(30 * DAY)
        {
            return Err(DENIED.into());
        }
        let grant = live_grant(ctx, &ep, owner, revision, params.expires_at_unix)?;
        AiSymbolicGrant {
            id: prior.map_or(0, |row| row.id),
            scope_key,
            grant_digest: grant.fingerprint()?,
            organization_id,
            company_id: params.company_id,
            owner_identity: owner,
            endpoint_row_id: ep.id,
            endpoint_revision: ep.revision,
            revision,
            expires_at_unix: params.expires_at_unix,
            revoked: false,
            updated_at: ctx.timestamp,
        }
    };
    let correlation_id = format!("symbolic-grant:{}:{revision}", row.scope_key);
    let changes = store_grant(ctx, row)?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.set_ai_symbolic_grant".to_string(),
            correlation_id,
            changes,
        },
    )?;
    Ok(())
}

fn fingerprint(domain: &[u8], data: &impl Serialize) -> Result<String, String> {
    let encoded = serde_json::to_vec(data).map_err(|_| DENIED)?;
    Ok(hex::encode(
        Sha256::new()
            .chain_update(domain)
            .chain_update(encoded)
            .finalize(),
    ))
}

fn design_from_canonical(raw: &str) -> Result<DesignV1, String> {
    if raw.len() > 1024 {
        return Err(DENIED.into());
    }
    let design: DesignV1 = serde_json::from_str(raw).map_err(|_| DENIED)?;
    design.digest()?;
    if serde_json::to_string(&design).map_err(|_| DENIED)? != raw {
        return Err(DENIED.into());
    }
    Ok(design)
}

fn request_key(grant: &RecipientGrant, id: &str) -> Result<String, String> {
    if id.len() != 36
        || !id.bytes().enumerate().all(|(index, ch)| match index {
            8 | 13 | 18 | 23 => ch == b'-',
            14 => ch == b'4',
            19 => matches!(ch, b'8' | b'9' | b'a' | b'b'),
            _ => ch.is_ascii_digit() || (b'a'..=b'f').contains(&ch),
        })
    {
        return Err(DENIED.into());
    }
    let s = &grant.scope;
    fingerprint(
        b"lumiere:reports.expense_review.propose:v1\0",
        &(
            s.organization_id,
            s.company_id,
            &s.actor_identity,
            &s.issuer,
            &s.audience,
            &s.subject,
            &s.client_id,
            id,
        ),
    )
}

fn request_digest(key: &str, design: &DesignV1, grant_digest: &str) -> Result<String, String> {
    fingerprint(
        b"lumiere:proposal-content:v1\0",
        &(key, design, grant_digest),
    )
}

fn active_consent(
    ctx: &ReducerContext,
    proposal: &AiSymbolicProposal,
) -> Result<AiSymbolicGrant, String> {
    let grant = ctx
        .db
        .ai_symbolic_grant()
        .id()
        .find(proposal.grant_id)
        .ok_or(DENIED)?;
    if !matches_consent(proposal, &grant, now(ctx)) {
        return Err(DENIED.into());
    }
    Ok(grant)
}

fn matches_consent(proposal: &AiSymbolicProposal, grant: &AiSymbolicGrant, at: i64) -> bool {
    grant.id == proposal.grant_id
        && grant.organization_id == proposal.organization_id
        && grant.company_id == proposal.company_id
        && grant.owner_identity == proposal.owner_identity
        && grant.revision == proposal.grant_revision
        && grant.grant_digest == proposal.grant_digest
        && !grant.revoked
        && grant.expires_at_unix > at
}

/// Intake is reserved to a separately provisioned non-interactive worker.
/// The grant digest locates stored consent. It is never a bearer credential.
#[reducer]
pub fn submit_ai_symbolic_proposal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: SubmitAiSymbolicProposalParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    require_active_service_identity(ctx, organization_id, INTAKE_SERVICE).map_err(|_| DENIED)?;
    if find_user_profile_for_identity(ctx, ctx.sender()).is_some()
        || params.grant_digest.len() != 64
    {
        return Err(DENIED.into());
    }
    let row = ctx
        .db
        .ai_symbolic_grant()
        .grant_digest()
        .find(&params.grant_digest)
        .ok_or(DENIED)?;
    if row.organization_id != organization_id
        || row.company_id != params.company_id
        || row.owner_identity == ctx.sender()
    {
        return Err(DENIED.into());
    }
    let grant = reauthorize(ctx, &row).map_err(|_| DENIED)?;
    let design = design_from_canonical(&params.design_json)?;
    let request_key = request_key(&grant, &params.request_id)?;
    let request_digest = request_digest(&request_key, &design, &row.grant_digest)?;
    let proposals = ctx.db.ai_symbolic_proposal();
    if let Some(prior) = proposals.request_key().find(&request_key) {
        return if prior.request_digest == request_digest && prior.grant_id == row.id {
            Ok(())
        } else {
            Err(CONFLICT.into())
        };
    }
    // Shared across companies and clients. Identical retries consume no slots.
    let pending = proposals
        .ai_symbolic_proposal_by_status()
        .filter((&organization_id, &row.owner_identity, &PENDING.to_string()))
        .filter(|p| {
            active_consent(ctx, p)
                .and_then(|g| reauthorize(ctx, &g))
                .is_ok()
        })
        .take(MAX_PENDING)
        .count();
    if pending >= MAX_PENDING {
        return Err(DENIED.into());
    }
    let changes = store_proposal(
        ctx,
        AiSymbolicProposal {
            id: 0,
            request_key: request_key.clone(),
            request_digest,
            organization_id,
            company_id: params.company_id,
            owner_identity: row.owner_identity,
            grant_id: row.id,
            grant_revision: row.revision,
            grant_digest: row.grant_digest,
            client_id: grant.scope.client_id,
            design_json: params.design_json,
            status: PENDING.into(),
            program_version_id: None,
            created_at: ctx.timestamp,
            updated_at: ctx.timestamp,
        },
    )?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.submit_ai_symbolic_proposal".to_string(),
            correlation_id: request_key,
            changes,
        },
    )?;
    Ok(())
}

fn owner_proposal(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    id: u64,
) -> Result<AiSymbolicProposal, String> {
    ctx.db
        .ai_symbolic_proposal()
        .id()
        .find(id)
        .filter(|row| {
            row.organization_id == org
                && row.company_id == company
                && row.owner_identity == ctx.sender()
        })
        .ok_or_else(|| DENIED.into())
}

fn verified_design(row: &AiSymbolicProposal) -> Result<DesignV1, String> {
    let design = design_from_canonical(&row.design_json)?;
    if request_digest(&row.request_key, &design, &row.grant_digest)? != row.request_digest {
        return Err(DENIED.into());
    }
    Ok(design)
}

fn manifest(row: &AiSymbolicProposal) -> Result<ManifestV2, String> {
    Ok(ManifestV2::new(
        &format!("symbolic-{}", row.request_key),
        1,
        APPLICATION_CONTRACT,
        GRAPH_HASH,
        verified_design(row)?,
    )?)
}

fn stored_version(
    ctx: &ReducerContext,
    row: &AiSymbolicProposal,
) -> Result<AiWorkProgramVersion, String> {
    let id = row.program_version_id.ok_or(DENIED)?;
    let version = ctx
        .db
        .ai_work_program_version()
        .id()
        .find(id)
        .ok_or(DENIED)?;
    let expected = manifest(row)?;
    if row.status != ACCEPTED
        || version.owner_identity != row.owner_identity
        || version.organization_id != row.organization_id
        || version.company_id != row.company_id
        || version.revision != expected.version
        || version.manifest_json != expected.canonical()?
        || version.manifest_hash != expected.content_hash()?
    {
        return Err(DENIED.into());
    }
    Ok(version)
}

/// A disconnected client cannot rescind an already accepted personal design.
/// Caller must perform independent run authorization against current policy.
pub(super) fn accepted_version(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    proposal_id: u64,
) -> Result<AiWorkProgramVersion, String> {
    let row = owner_proposal(ctx, organization_id, company_id, proposal_id)?;
    if require_workflow_company_access(ctx, organization_id, company_id, ctx.sender())? {
        return Err(DENIED.into());
    }
    stored_version(ctx, &row)
}

pub(super) fn has_proposal(ctx: &ReducerContext, organization_id: u64, version_id: u64) -> bool {
    let Some(version) = ctx.db.ai_work_program_version().id().find(version_id) else {
        return false;
    };
    ctx.db
        .ai_symbolic_proposal()
        .ai_symbolic_proposal_by_status()
        .filter((organization_id, version.owner_identity, ACCEPTED))
        .any(|proposal| proposal.program_version_id == Some(version_id))
}

fn transition(status: &str, accept: bool) -> Result<Option<&'static str>, String> {
    let target = if accept { ACCEPTED } else { DECLINED };
    match status {
        PENDING => Ok(Some(target)),
        prior if prior == target => Ok(None),
        _ => Err(CONFLICT.into()),
    }
}

/// A decision is final and idempotent. Approval writes the personal version,
/// its head, the decision and both audits in one native transaction and commit.
#[reducer]
pub fn decide_ai_symbolic_proposal(
    ctx: &ReducerContext,
    organization_id: u64,
    params: DecideAiSymbolicProposalParams,
) -> Result<(), String> {
    let mut row = owner_proposal(ctx, organization_id, params.company_id, params.proposal_id)?;
    check_permission(ctx, organization_id, "ai_work_program", "write")?;
    if require_workflow_company_access(ctx, organization_id, params.company_id, ctx.sender())? {
        return Err(DENIED.into());
    }
    require_member_write(ctx, organization_id, ctx.sender(), "ai_work_program")?;
    let Some(target) = transition(&row.status, params.accept)? else {
        return Ok(());
    };
    let mut changes = Vec::new();
    if params.accept {
        reauthorize(ctx, &active_consent(ctx, &row)?)?;
        let expected = manifest(&row)?;
        let (version, draft_changes) = save_draft_rows(
            ctx,
            organization_id,
            SaveAiWorkProgramDraftParams {
                company_id: params.company_id,
                expected_revision: None,
                idempotency_key: expected.program_key.clone(),
                manifest_json: expected.canonical()?,
            },
        )?;
        if draft_changes.is_empty() || version.manifest_hash != expected.content_hash()? {
            return Err(CONFLICT.into());
        }
        row.program_version_id = Some(version.id);
        changes.extend(draft_changes);
    }
    let correlation_id = format!("symbolic-decision:{}", row.request_key);
    row.status = target.into();
    row.updated_at = ctx.timestamp;
    changes.extend(store_proposal(ctx, row)?);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.decide_ai_symbolic_proposal".to_string(),
            correlation_id,
            changes,
        },
    )?;
    Ok(())
}

/// Only the authenticated owner receives this private projection. Denials
/// return JSON null, distinct from an authorized empty inbox.
#[procedure]
pub fn list_ai_symbolic_proposals(
    ctx: &mut ProcedureContext,
    organization_id: u64,
    company_id: u64,
) -> String {
    ctx.try_with_tx(|tx| -> Result<String, String> {
        privacy_context(tx, organization_id, company_id, tx.sender())?;
        require_member_write(tx, organization_id, tx.sender(), "ai_work_program")?;
        let mut rows: Vec<_> = tx
            .db
            .ai_symbolic_proposal()
            .ai_symbolic_proposal_by_owner()
            .filter((&organization_id, &company_id, &tx.sender()))
            .filter(|row| {
                row.status == ACCEPTED
                    || (row.status == PENDING
                        && active_consent(tx, row)
                            .and_then(|grant| reauthorize(tx, &grant))
                            .is_ok())
            })
            .collect();
        rows.sort_unstable_by_key(|row| (row.status != PENDING, std::cmp::Reverse(row.id)));
        let mut result = Vec::new();
        for row in rows.into_iter().take(MAX_INBOX) {
            let version = if row.status == ACCEPTED {
                Some(stored_version(tx, &row)?)
            } else {
                None
            };
            result.push(json!({
                "proposalId": row.id.to_string(),
                "status": row.status,
                "clientId": row.client_id,
                "createdAtUnix": row.created_at.to_micros_since_unix_epoch() / 1_000_000,
                "design": verified_design(&row)?,
                "programVersionId": version.as_ref().map(|v| v.id.to_string()),
                "manifestHash": version.as_ref().map(|v| &v.manifest_hash),
                "manifestJson": version.as_ref().map(|v| &v.manifest_json),
            }));
        }
        serde_json::to_string(&result).map_err(|_| DENIED.into())
    })
    .unwrap_or_else(|_| "null".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use lumiere_policy_core::symbolic::Block::{CountAndTotal, Posting, Receipts};

    const REQUEST_ID: &str = "31fd988c-312f-42f6-818a-ad8dc321bbd0";

    fn grant() -> RecipientGrant {
        RecipientGrant {
            scope: RecipientScope {
                organization_id: 7,
                company_id: 42,
                actor_identity: "a".repeat(64),
                subject: "a".repeat(64),
                role_ids: [2].into(),
                issuer: "https://id.test".into(),
                audience: "https://mcp.test/mcp".into(),
                client_id: "client".into(),
                endpoint_id: "endpoint-v1".into(),
                placement_generation: 1,
                authorization_revision: 1,
                privacy_revision: 1,
                grant_revision: 1,
            },
            operation: ProtectedOperation::ExpensePostingReviewV1,
            profile: RecipientProfile::MonthlyExpenseReviewV1,
            expires_at_unix: 200,
            revoked: false,
        }
    }

    fn proposal() -> AiSymbolicProposal {
        let design = DesignV1::new([Posting, CountAndTotal, Receipts]).unwrap();
        let key = request_key(&grant(), REQUEST_ID).unwrap();
        let grant_digest = grant().fingerprint().unwrap();
        let digest = request_digest(&key, &design, &grant_digest).unwrap();
        AiSymbolicProposal {
            id: 8,
            organization_id: 7,
            company_id: 42,
            owner_identity: Identity::from_byte_array([0xaa; 32]),
            grant_id: 10,
            grant_revision: 1,
            grant_digest,
            client_id: "client".into(),
            request_key: key,
            request_digest: digest,
            design_json: serde_json::to_string(&design).unwrap(),
            status: PENDING.into(),
            program_version_id: None,
            created_at: Timestamp::from_micros_since_unix_epoch(100_000_000),
            updated_at: Timestamp::from_micros_since_unix_epoch(100_000_000),
        }
    }

    #[test]
    fn member_skill_revocation_denies_even_an_otherwise_valid_snapshot() {
        let hash = "ffffffffffffffff";
        assert_eq!(authorization_revision(hash, &[]).unwrap(), u64::MAX);
        assert!(authorization_revision("0000000000000000", &[]).is_err());
        assert!(authorization_revision("10000000000000000", &[]).is_err());
        let mut grant = PolicyActionGrant {
            resource: "ai_skill.symbolic_expense_review".into(),
            action: "*".into(),
            effect: "deny".into(),
        };
        assert!(authorization_revision(hash, &[grant.clone()]).is_err());
        grant.resource = "ai_skill.expense_evidence_review".into();
        assert!(authorization_revision(hash, &[grant]).is_ok());
    }

    #[test]
    fn registration_requires_exact_https_clients_and_monotonic_revisions() {
        let mut config = ConfigureAiSymbolicEndpointParams {
            company_id: 42,
            endpoint_id: "endpoint-v1".into(),
            expected_revision: 0,
            issuer: "https://id.test".into(),
            audience: "https://mcp.test/mcp".into(),
            client_id: "client".into(),
            placement_generation: 1,
            valid_until_unix: 200,
            zero_retention: false,
        };
        assert!(valid_registration(&config, 100));
        assert!(!valid_registration(&config, 200));
        for uri in [
            "http://mcp.test",
            "https://*",
            "https://user@host",
            "https://host?key=1",
        ] {
            config.audience = uri.into();
            assert!(!valid_registration(&config, 100));
        }
        assert_eq!(next_revision(0, 0).unwrap(), 1);
        assert!(next_revision(2, 1).is_err());
        assert!(next_revision(u64::MAX, u64::MAX).is_err());
        assert!(key(7, 42, "*").is_err());
    }

    #[test]
    fn request_keys_and_body_digests_match_the_api_and_bind_separate_grants() {
        let row = proposal();
        assert_eq!(
            row.request_key,
            "f580f702ec6b3773f4bbbb69a303847485a319f51d1dd653f8c72e4e723101d5"
        );
        assert_eq!(
            row.request_digest,
            "d11f11024d66e31c14e93960771fb011caec639d60d32484bdb64b38abda61eb"
        );
        let mut other = grant();
        other.scope.client_id.push('2');
        assert_ne!(request_key(&other, REQUEST_ID).unwrap(), row.request_key);
        assert!(request_key(&other, "not-a-uuid").is_err());
        let mut newer = grant();
        newer.scope.grant_revision += 1;
        assert_eq!(request_key(&newer, REQUEST_ID).unwrap(), row.request_key);
        assert_ne!(
            request_digest(
                &row.request_key,
                &verified_design(&row).unwrap(),
                &newer.fingerprint().unwrap()
            )
            .unwrap(),
            row.request_digest
        );
    }

    #[test]
    fn pending_authority_cannot_survive_revocation_expiry_or_replacement() {
        let row = proposal();
        let mut consent = AiSymbolicGrant {
            id: row.grant_id,
            scope_key: "scope".into(),
            grant_digest: row.grant_digest.clone(),
            organization_id: 7,
            company_id: 42,
            owner_identity: row.owner_identity,
            endpoint_row_id: 1,
            endpoint_revision: 2,
            revision: 1,
            expires_at_unix: 200,
            revoked: false,
            updated_at: row.updated_at,
        };
        assert!(matches_consent(&row, &consent, 100));
        assert!(!matches_consent(&row, &consent, 200));
        consent.revoked = true;
        assert!(!matches_consent(&row, &consent, 100));
        consent.revoked = false;
        consent.revision += 1;
        assert!(!matches_consent(&row, &consent, 100));
        consent.revision -= 1;
        consent.company_id += 1;
        assert!(!matches_consent(&row, &consent, 100));
    }

    #[test]
    fn approval_builds_exact_unbound_v2_and_refuses_mutated_layouts() {
        let mut row = proposal();
        let original = manifest(&row).unwrap();
        assert_eq!(original.version, 1);
        assert_eq!(original.application_contract, APPLICATION_CONTRACT);
        assert_eq!(original.graph_hash, GRAPH_HASH);
        assert_eq!(original.design.blocks, [Posting, CountAndTotal, Receipts]);
        let raw = original.canonical().unwrap();
        assert_eq!(ManifestV2::parse(raw.as_bytes()).unwrap(), original);
        assert!(!raw.contains(&row.grant_digest));
        assert!(!raw.contains(&row.owner_identity.to_hex().to_string()));
        assert!(design_from_canonical(&row.design_json.replace("posting", "receipts")).is_err());
        assert!(design_from_canonical(&format!(" {}", row.design_json)).is_err());
        let changed = DesignV1::new([Receipts, CountAndTotal, Posting]).unwrap();
        row.design_json = serde_json::to_string(&changed).unwrap();
        assert!(manifest(&row).is_err());
    }

    #[test]
    fn terminal_decisions_replay_without_changes_and_cannot_be_reversed() {
        assert_eq!(transition(PENDING, true).unwrap(), Some(ACCEPTED));
        assert_eq!(transition(PENDING, false).unwrap(), Some(DECLINED));
        assert_eq!(transition(ACCEPTED, true).unwrap(), None);
        assert_eq!(transition(DECLINED, false).unwrap(), None);
        assert!(transition(ACCEPTED, false).is_err());
        assert!(transition(DECLINED, true).is_err());
        assert!(transition("unknown", true).is_err());
    }
}
