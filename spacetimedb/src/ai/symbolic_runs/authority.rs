use super::*;
use crate::{
    ai::{
        agents::ai_agent,
        platform_runtime::WRITER_SERVICE,
        skills::ai_skill,
        symbolic_proposals::{accepted_version, has_proposal, privacy_context},
        work_programs::{ai_work_program, ai_work_program_version},
    },
    core::{cold_tier_identity::require_active_service_identity, permissions::effective_roles},
    helpers::{check_permission, roles_allow_permission},
};
use lumiere_policy_core::{
    symbolic::{APPLICATION_CONTRACT, GRAPH_HASH, SKILL},
    tenant_privacy::ProtectedOperation,
};

pub(super) fn writer(ctx: &ReducerContext, org: u64) -> Result<(), String> {
    require_active_service_identity(ctx, org, WRITER_SERVICE)?;
    check_permission(ctx, org, "ai_agent_run", "write")
}

pub(super) fn authority(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    actor: Identity,
) -> Result<(u64, u64), String> {
    let (policy, roles, revision) = privacy_context(ctx, org, company, actor)?;
    let effective = policy.for_actor(
        &roles.into_iter().collect::<Vec<_>>(),
        &actor.to_hex().to_string(),
    );
    let current = effective_roles(ctx, org, actor)?;
    // No implicit service/operator bypass. The protected Reports owner additionally
    // checks live field permissions before reading any source or artifact bytes.
    if revision == 0
        || !effective.allows(ProtectedOperation::ExpensePostingReviewV1)
        || ![
            ("ai_work_program", "write"),
            ("report", "read"),
            ("report", "export"),
            ("hr_expense", "read"),
            ("expense_sheet", "read"),
            ("account_move", "read"),
        ]
        .into_iter()
        .all(|(resource, action)| {
            roles_allow_permission(ctx, org, actor, &current, false, resource, action)
        })
    {
        return Err(DENIED.into());
    }
    Ok((revision, policy.revision))
}

pub(super) fn check_proposal(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    proposal: Option<u64>,
    version: u64,
) -> Result<(), String> {
    match proposal {
        Some(id) if accepted_version(ctx, org, company, id)?.id == version => Ok(()),
        None if !has_proposal(ctx, org, version) => Ok(()),
        _ => Err(DENIED.into()),
    }
}

pub(super) fn version(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    actor: Identity,
    id: u64,
    current: bool,
) -> Result<(AiWorkProgramVersion, ManifestV2), String> {
    let version = ctx
        .db
        .ai_work_program_version()
        .id()
        .find(id)
        .ok_or(DENIED)?;
    if version.organization_id != org
        || version.company_id != company
        || version.owner_identity != actor
    {
        return Err(DENIED.into());
    }
    let head = ctx
        .db
        .ai_work_program()
        .id()
        .find(version.program_id)
        .ok_or(DENIED)?;
    let manifest = ManifestV2::parse(version.manifest_json.as_bytes())?;
    if head.organization_id != org
        || head.company_id != company
        || head.owner_identity != actor
        || (current && head.current_revision != version.revision)
        || head.program_key != manifest.program_key
        || version.revision != manifest.version
        || version.manifest_json != manifest.canonical()?
        || version.manifest_hash != manifest.content_hash()?
        || version.reviewed_skill_key != SKILL
        || version.graph_hash != manifest.graph_hash
        || version.application_contract != manifest.application_contract
        || manifest.graph_hash != GRAPH_HASH
        || manifest.application_contract != APPLICATION_CONTRACT
    {
        return Err(DENIED.into());
    }
    Ok((version, manifest))
}

/// Resolve existing native run attribution only. No prompts, model credentials,
/// agent actions, tool lists or configurable behavior enter the execution graph.
pub(super) fn run_attribution(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
) -> Result<(u64, u64), String> {
    let skill_key = SKILL.to_owned();
    let mut skills = ctx
        .db
        .ai_skill()
        .ai_skill_by_org_key()
        .filter((&0u64, &skill_key))
        .filter(|s| s.is_active && s.is_system);
    let skill = skills.next().ok_or(DENIED)?;
    let mut agents = ctx
        .db
        .ai_agent()
        .ai_agent_by_org()
        .filter(org)
        .filter(|a| a.is_active && a.is_default && a.company_id.is_none_or(|id| id == company));
    let agent = agents.next().ok_or(DENIED)?;
    if skills.next().is_some() || agents.next().is_some() {
        return Err(DENIED.into());
    }
    Ok((skill.id, agent.id))
}

pub(super) fn reauthorize(
    ctx: &ReducerContext,
    row: &AiSymbolicRun,
) -> Result<AiWorkProgramVersion, String> {
    let org = row.organization_id;
    let company = row.company_id;
    let current = row.live() || row.state == "uncertain";
    let revisions = authority(ctx, org, company, row.owner_identity)?;
    let (version, manifest) = version(
        ctx,
        org,
        company,
        row.owner_identity,
        row.program_version_id,
        current,
    )?;
    row.verify_pins(revisions, now(ctx))?;
    if version.manifest_hash != row.manifest_sha_256 || manifest.design_digest != row.design_sha_256
    {
        return Err(DENIED.into());
    }
    Ok(version)
}

pub(super) fn native_run(ctx: &ReducerContext, row: &AiSymbolicRun) -> Result<AiAgentRun, String> {
    let run = ctx.db.ai_agent_run().id().find(row.run_id).ok_or(DENIED)?;
    if run.organization_id != row.organization_id
        || run.company_id != row.company_id
        || run.triggered_by_hex != row.owner_identity.to_hex().to_string()
        || run.run_key != row.run_key()
        || run.status != row.status()?
        || run.inputs_json != "{}"
        || run.artifacts_json.is_some()
        || run.summary.is_some()
        || run.citations_json.is_some()
        || !run.action_draft_ids.is_empty()
        || run.skill_config_id.is_some()
        || run.team_member_id.is_some()
        || run.tokens_used != 0
        || run.metadata.is_some()
        || run.error_message.is_some()
    {
        return Err(DENIED.into());
    }
    Ok(run)
}
