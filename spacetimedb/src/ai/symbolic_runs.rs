//! Actor-owned monthly expense intents. These rows are deliberately private.
//! Public run rows contain no dates, design, observation, token or output.
use crate::{
    ai::{
        skills::{ai_agent_run, AiAgentRun},
        work_programs::AiWorkProgramVersion,
    },
    core::{
        audit::{audit_log, AuditLog},
        persistence::{record_organization_commit, OrganizationCommitInput, RowChange},
        reconstruction::require_writes_unfenced,
    },
    helpers::check_permission,
};
use lumiere_policy_core::symbolic::ManifestV2;
use serde_json::json;
use spacetimedb::{
    procedure, reducer, Identity, ProcedureContext, ReducerContext, SpacetimeType, Table, Timestamp,
};

mod authority;
mod report;
pub(super) mod runtime;
mod state;
#[cfg(test)]
mod tests;

use authority::{
    authority, check_proposal, native_run, reauthorize, run_attribution, version, writer,
};
use report::check_report;
use state::{public_run_key, request_key, Transition};

const DENIED: &str = "symbolic run unavailable";
const LIFETIME_SECS: i64 = 900;
const MAX_PENDING: usize = 8;
const MAX_VERSION_RUNS: usize = 256;

#[derive(Clone)]
#[spacetimedb::table(
    accessor = ai_symbolic_run,
    index(accessor = ai_symbolic_run_by_org, btree(columns = [organization_id])),
    index(accessor = ai_symbolic_run_by_owner, btree(columns = [organization_id, company_id, owner_identity, pending])),
    index(accessor = ai_symbolic_run_by_version, btree(columns = [program_version_id]))
)]
pub struct AiSymbolicRun {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub owner_identity: Identity,
    #[unique]
    pub request_key: String,
    #[unique]
    pub run_id: u64,
    pub program_version_id: u64,
    pub proposal_id: Option<u64>,
    pub parent_run_id: Option<u64>,
    pub manifest_sha_256: String,
    pub design_sha_256: String,
    pub request_sha_256: String,
    pub month: String,
    pub timezone: String,
    pub nonce: String,
    #[unique]
    pub observation: String,
    pub placement_generation: u64,
    pub authorization_revision: u64,
    pub privacy_revision: u64,
    pub expires_at_unix: i64,
    pub state: String,
    pub pending: bool,
    pub observation_sha_256: Option<String>,
    pub report_id: Option<u64>,
    pub artifact_sha_256: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

#[derive(SpacetimeType)]
pub struct ReserveAiSymbolicRunParams {
    pub company_id: u64,
    pub program_version_id: u64,
    pub proposal_id: Option<u64>,
    pub request_id: String,
    pub month: String,
    pub timezone: String,
    pub parent_run_id: Option<u64>,
    pub placement_generation: u64,
    pub observation: String,
    pub nonce: String,
}

#[derive(SpacetimeType)]
pub struct ConfirmAiSymbolicRunParams {
    pub company_id: u64,
    pub run_id: u64,
    pub nonce: String,
    pub request_sha_256: String,
}

#[derive(SpacetimeType)]
pub struct ClaimAiSymbolicRunParams {
    pub company_id: u64,
    pub run_id: u64,
    pub observation: String,
    pub nonce: String,
    pub request_sha_256: String,
    pub placement_generation: u64,
}

#[derive(SpacetimeType)]
pub struct PinAiSymbolicObservationParams {
    pub company_id: u64,
    pub run_id: u64,
    pub observation: String,
    pub observation_sha_256: String,
    pub placement_generation: u64,
}

#[derive(SpacetimeType)]
pub struct RegisterAiSymbolicReportParams {
    pub company_id: u64,
    pub run_id: u64,
    pub report_id: u64,
    pub observation_sha_256: String,
    pub artifact_sha_256: String,
    pub placement_generation: u64,
}

#[derive(SpacetimeType)]
pub struct FailAiSymbolicRunParams {
    pub company_id: u64,
    pub run_id: u64,
    pub placement_generation: u64,
    pub uncertain: bool,
}

fn now(ctx: &ReducerContext) -> i64 {
    ctx.timestamp.to_micros_since_unix_epoch() / 1_000_000
}

fn commit_changes(
    ctx: &ReducerContext,
    row: &AiSymbolicRun,
    run: Option<&AiAgentRun>,
) -> Result<Vec<RowChange>, String> {
    let audit = ctx.db.audit_log().insert(AuditLog {
        id: 0,
        organization_id: row.organization_id,
        company_id: Some(row.company_id),
        table_name: "ai_symbolic_run".into(),
        record_id: row.id,
        action: if row.state == "reserved" {
            "CREATE"
        } else {
            "UPDATE"
        }
        .into(),
        old_values: None,
        new_values: None,
        changed_fields: vec!["state".into()],
        user_identity: ctx.sender(),
        session_id: ctx.connection_id().map(|id| id.to_u128() as u64),
        ip_address: None,
        user_agent: None,
        timestamp: ctx.timestamp,
        metadata: None,
    });
    let mut changes = vec![
        RowChange::upsert_stdb_row("ai_symbolic_run", json!({"id": row.id}), row)?,
        RowChange::upsert_stdb_row("audit_log", json!({"id": audit.id}), &audit)?,
    ];
    if let Some(run) = run {
        changes.push(RowChange::upsert_stdb_row(
            "ai_agent_run",
            json!({"id": run.id}),
            run,
        )?);
    }
    Ok(changes)
}

fn advance(
    ctx: &ReducerContext,
    mut row: AiSymbolicRun,
    command: Transition<'_>,
) -> Result<Vec<RowChange>, String> {
    let mut run = native_run(ctx, &row)?;
    if !matches!(
        command,
        Transition::Cancel | Transition::Expire | Transition::Stop { .. }
    ) {
        reauthorize(ctx, &row)?;
        if row.state != "completed"
            && (run.skill_id, run.agent_id)
                != run_attribution(ctx, row.organization_id, row.company_id)?
        {
            return Err(DENIED.into());
        }
    }
    if !row.transition(command)? {
        return Ok(vec![]);
    }
    row.updated_at = ctx.timestamp;
    ctx.db.ai_symbolic_run().id().update(row.clone());
    let changed = run.status != row.status()?;
    if changed {
        run.status = row.status()?.into();
        run.write_date = ctx.timestamp;
        run.completed_at = (!row.pending).then_some(ctx.timestamp);
        ctx.db.ai_agent_run().id().update(run.clone());
    }
    commit_changes(ctx, &row, changed.then_some(&run))
}

/// Expired pending rows cannot be dispatched. Close abandoned attempts without
/// re-reading expenses. Keep a bounded ledger of immutable request receipts.
fn sweep(ctx: &ReducerContext, org: u64, company: u64) -> Result<Vec<RowChange>, String> {
    let mut changes = vec![];
    let mut count = 0;
    let pending = ctx
        .db
        .ai_symbolic_run()
        .ai_symbolic_run_by_owner()
        .filter((org, company, ctx.sender(), true))
        .take(MAX_PENDING + 1)
        .collect::<Vec<_>>();
    for row in pending {
        if row.company_id == company && row.expires_at_unix <= now(ctx) {
            changes.extend(advance(ctx, row, Transition::Expire)?);
        } else {
            count += 1;
        }
    }
    if count >= MAX_PENDING {
        return Err(DENIED.into());
    }
    Ok(changes)
}

#[reducer]
pub fn reserve_ai_symbolic_run(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ReserveAiSymbolicRunParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let actor = ctx.sender();
    let company = params.company_id;
    params.validate()?;
    check_permission(ctx, organization_id, "ai_agent_run", "create")?;
    let (authorization_revision, privacy_revision) =
        authority(ctx, organization_id, company, actor)?;
    let (version, manifest) = version(
        ctx,
        organization_id,
        company,
        actor,
        params.program_version_id,
        true,
    )?;
    check_proposal(
        ctx,
        organization_id,
        company,
        params.proposal_id,
        version.id,
    )?;
    let key = request_key(organization_id, company, actor, &params.request_id)?;
    if let Some(row) = ctx.db.ai_symbolic_run().request_key().find(&key) {
        if !params.matches(&row)
            || row.owner_identity != actor
            || row.organization_id != organization_id
        {
            return Err(DENIED.into());
        }
        reauthorize(ctx, &row)?;
        return Ok(());
    }
    if let Some(id) = params.parent_run_id {
        let parent = scoped(ctx, organization_id, company, id)?;
        if parent.owner_identity != actor
            || parent.state != "completed"
            || parent.program_version_id != version.id
            || parent.month != params.month
            || parent.timezone != params.timezone
            || parent.proposal_id != params.proposal_id
        {
            return Err(DENIED.into());
        }
        reauthorize(ctx, &parent)?;
        native_run(ctx, &parent)?;
        check_report(
            ctx,
            &parent,
            parent.report_id.ok_or(DENIED)?,
            parent.artifact_sha_256.as_deref().ok_or(DENIED)?,
        )?;
    }
    let run_key = public_run_key(&key);
    if ctx
        .db
        .ai_agent_run()
        .ai_agent_run_by_run_key()
        .filter(&run_key)
        .next()
        .is_some()
        || ctx
            .db
            .ai_symbolic_run()
            .observation()
            .find(&params.observation)
            .is_some()
        || ctx
            .db
            .ai_symbolic_run()
            .ai_symbolic_run_by_version()
            .filter(version.id)
            .take(MAX_VERSION_RUNS)
            .count()
            >= MAX_VERSION_RUNS
    {
        return Err(DENIED.into());
    }
    let (skill_id, agent_id) = run_attribution(ctx, organization_id, company)?;
    let mut changes = sweep(ctx, organization_id, company)?;
    let run = ctx.db.ai_agent_run().insert(AiAgentRun {
        id: 0,
        organization_id,
        company_id: company,
        skill_id,
        skill_config_id: None,
        agent_id,
        team_member_id: None,
        run_key,
        status: "pending".into(),
        inputs_json: "{}".into(),
        summary: None,
        artifacts_json: None,
        citations_json: None,
        action_draft_ids: vec![],
        step_count: 0,
        tokens_used: 0,
        error_message: None,
        triggered_by_hex: actor.to_hex().to_string(),
        started_at: ctx.timestamp,
        completed_at: None,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: None,
    });
    let mut row = AiSymbolicRun {
        id: 0,
        organization_id,
        company_id: company,
        owner_identity: actor,
        request_key: key,
        run_id: run.id,
        program_version_id: version.id,
        proposal_id: params.proposal_id,
        parent_run_id: params.parent_run_id,
        manifest_sha_256: version.manifest_hash,
        design_sha_256: manifest.design_digest,
        request_sha_256: String::new(),
        month: params.month,
        timezone: params.timezone,
        nonce: params.nonce,
        observation: params.observation,
        placement_generation: params.placement_generation,
        authorization_revision,
        privacy_revision,
        expires_at_unix: now(ctx).checked_add(LIFETIME_SECS).ok_or(DENIED)?,
        state: "reserved".into(),
        pending: true,
        observation_sha_256: None,
        report_id: None,
        artifact_sha_256: None,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
    };
    row.request_sha_256 = row.fingerprint();
    let row = ctx.db.ai_symbolic_run().insert(row);
    changes.extend(commit_changes(ctx, &row, Some(&run))?);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.reserve_ai_symbolic_run".to_string(),
            correlation_id: row.run_key(),
            changes,
        },
    )?;
    Ok(())
}

fn scoped(ctx: &ReducerContext, org: u64, company: u64, id: u64) -> Result<AiSymbolicRun, String> {
    ctx.db
        .ai_symbolic_run()
        .run_id()
        .find(id)
        .filter(|row| row.organization_id == org && row.company_id == company)
        .ok_or_else(|| DENIED.into())
}

fn owned(
    ctx: &ReducerContext,
    org: u64,
    params: &ConfirmAiSymbolicRunParams,
) -> Result<AiSymbolicRun, String> {
    let row = scoped(ctx, org, params.company_id, params.run_id)?;
    if row.owner_identity != ctx.sender()
        || row.nonce != params.nonce
        || row.request_sha_256 != params.request_sha_256
    {
        return Err(DENIED.into());
    }
    Ok(row)
}

fn trusted(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    id: u64,
    generation: u64,
) -> Result<AiSymbolicRun, String> {
    writer(ctx, org)?;
    let row = scoped(ctx, org, company, id)?;
    if row.placement_generation != generation
        || generation == 0
        || ctx.sender() == row.owner_identity
    {
        return Err(DENIED.into());
    }
    Ok(row)
}

#[reducer]
pub fn confirm_ai_symbolic_run(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ConfirmAiSymbolicRunParams,
) -> Result<(), String> {
    require_writes_unfenced(ctx, organization_id)?;
    let row = owned(ctx, organization_id, &params)?;
    check_proposal(
        ctx,
        organization_id,
        params.company_id,
        row.proposal_id,
        row.program_version_id,
    )?;
    let changes = advance(ctx, row, Transition::Confirm)?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.confirm_ai_symbolic_run".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn cancel_ai_symbolic_run(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ConfirmAiSymbolicRunParams,
) -> Result<(), String> {
    let row = owned(ctx, organization_id, &params)?;
    let changes = advance(ctx, row, Transition::Cancel)?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.cancel_ai_symbolic_run".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn claim_ai_symbolic_run(
    ctx: &ReducerContext,
    organization_id: u64,
    params: ClaimAiSymbolicRunParams,
) -> Result<(), String> {
    let row = trusted(
        ctx,
        organization_id,
        params.company_id,
        params.run_id,
        params.placement_generation,
    )?;
    if row.nonce != params.nonce
        || row.observation != params.observation
        || row.request_sha_256 != params.request_sha_256
    {
        return Err(DENIED.into());
    }
    runtime::require_claim(ctx, &row)?;
    let changes = advance(ctx, row, Transition::Claim)?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.claim_ai_symbolic_run".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn pin_ai_symbolic_observation(
    ctx: &ReducerContext,
    organization_id: u64,
    params: PinAiSymbolicObservationParams,
) -> Result<(), String> {
    let row = trusted(
        ctx,
        organization_id,
        params.company_id,
        params.run_id,
        params.placement_generation,
    )?;
    if row.observation != params.observation {
        return Err(DENIED.into());
    }
    let changes = advance(ctx, row, Transition::Pin(&params.observation_sha_256))?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.pin_ai_symbolic_observation".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn register_ai_symbolic_report(
    ctx: &ReducerContext,
    organization_id: u64,
    params: RegisterAiSymbolicReportParams,
) -> Result<(), String> {
    let row = trusted(
        ctx,
        organization_id,
        params.company_id,
        params.run_id,
        params.placement_generation,
    )?;
    check_report(ctx, &row, params.report_id, &params.artifact_sha_256)?;
    if ctx
        .db
        .ai_symbolic_run()
        .ai_symbolic_run_by_owner()
        .filter((
            organization_id,
            params.company_id,
            row.owner_identity,
            false,
        ))
        .any(|prior| prior.id != row.id && prior.report_id == Some(params.report_id))
    {
        return Err(DENIED.into());
    }
    let changes = advance(
        ctx,
        row,
        Transition::Register(
            params.report_id,
            &params.observation_sha_256,
            &params.artifact_sha_256,
        ),
    )?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.register_ai_symbolic_report".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn fail_ai_symbolic_run(
    ctx: &ReducerContext,
    organization_id: u64,
    params: FailAiSymbolicRunParams,
) -> Result<(), String> {
    let row = trusted(
        ctx,
        organization_id,
        params.company_id,
        params.run_id,
        params.placement_generation,
    )?;
    let changes = advance(
        ctx,
        row,
        Transition::Stop {
            uncertain: params.uncertain,
        },
    )?;
    if changes.is_empty() {
        return Ok(());
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.fail_ai_symbolic_run".to_string(),
            correlation_id: format!("symbolic:{}", params.run_id),
            changes,
        },
    )?;
    Ok(())
}

fn receipt(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    row: AiSymbolicRun,
) -> Result<String, String> {
    if row.organization_id != org || row.company_id != company || row.owner_identity != ctx.sender()
    {
        return Err(DENIED.into());
    }
    let version = reauthorize(ctx, &row)?;
    native_run(ctx, &row)?;
    if row.state == "completed" {
        check_report(
            ctx,
            &row,
            row.report_id.ok_or(DENIED)?,
            row.artifact_sha_256.as_deref().ok_or(DENIED)?,
        )?;
    }
    Ok(json!({
        "binding": {
            "organizationId": org,
            "companyId": company,
            "actorIdentity": row.owner_identity.to_hex().to_string(),
            "runId": row.run_id,
            "manifestSha256": row.manifest_sha_256,
            "requestSha256": row.request_sha_256,
            "observation": row.observation,
            "placementGeneration": row.placement_generation,
            "authorizationRevision": row.authorization_revision,
            "privacyRevision": row.privacy_revision,
            "expiresAtUnix": row.expires_at_unix
        },
        "manifestJson": version.manifest_json,
        "confirmed": matches!(row.state.as_str(), "confirmed" | "claimed" | "observed" | "completed"),
        "nonce": row.nonce,
        "month": row.month,
        "timezone": row.timezone,
        "state": row.state,
        "programVersionId": row.program_version_id,
        "proposalId": row.proposal_id,
        "parentRunId": row.parent_run_id,
        "reportId": row.report_id,
        "observationSha256": row.observation_sha_256,
        "artifactSha256": row.artifact_sha_256,
    }).to_string())
}

#[procedure]
pub fn get_ai_symbolic_run(
    ctx: &mut ProcedureContext,
    organization_id: u64,
    company_id: u64,
    request_id: String,
) -> String {
    ctx.try_with_tx(|tx| {
        let key = request_key(organization_id, company_id, tx.sender(), &request_id)?;
        let row = tx
            .db
            .ai_symbolic_run()
            .request_key()
            .find(&key)
            .ok_or(DENIED)?;
        receipt(tx, organization_id, company_id, row)
    })
    .unwrap_or_else(|_| "null".into())
}

#[procedure]
pub fn get_ai_symbolic_report_run(
    ctx: &mut ProcedureContext,
    organization_id: u64,
    company_id: u64,
    report_id: u64,
) -> String {
    ctx.try_with_tx(|tx| {
        let row = tx
            .db
            .ai_symbolic_run()
            .ai_symbolic_run_by_owner()
            .filter((organization_id, company_id, tx.sender(), false))
            .find(|row| row.state == "completed" && row.report_id == Some(report_id))
            .ok_or(DENIED)?;
        receipt(tx, organization_id, company_id, row)
    })
    .unwrap_or_else(|_| "null".into())
}
