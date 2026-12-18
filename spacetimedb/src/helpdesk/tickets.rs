/// Helpdesk — HelpdeskTeam, HelpdeskStage, HelpdeskSLA, HelpdeskTicket
///
/// Customer support ticketing system. Teams own stages and SLA policies;
/// tickets are assigned to agents within teams.
use spacetimedb::{reducer, Identity, ReducerContext, ScheduleAt, SpacetimeType, Table, Timestamp};

use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::crm::contacts::contact;
use crate::helpers::{check_permission, write_audit_log_v2, AuditLogParams};
use crate::types::{HelpdeskTicketState, TicketPriority};

// ── FK helpers ────────────────────────────────────────────────────────────────

/// HLP-001: Require a helpdesk team exists and belongs to the org.
pub(crate) fn require_helpdesk_team(
    ctx: &ReducerContext,
    organization_id: u64,
    team_id: u64,
) -> Result<(), String> {
    let team = ctx
        .db
        .helpdesk_team()
        .id()
        .find(&team_id)
        .ok_or_else(|| format!("Helpdesk team {} not found", team_id))?;
    if team.organization_id != organization_id {
        return Err("Helpdesk team does not belong to this organization".to_string());
    }
    Ok(())
}

/// HLP-002: Require a helpdesk stage exists and (when team-scoped) matches.
pub(crate) fn require_helpdesk_stage(
    ctx: &ReducerContext,
    organization_id: u64,
    stage_id: u64,
    team_id: Option<u64>,
) -> Result<(), String> {
    let stage = ctx
        .db
        .helpdesk_stage()
        .id()
        .find(&stage_id)
        .ok_or_else(|| format!("Helpdesk stage {} not found", stage_id))?;
    if stage.organization_id != organization_id {
        return Err("Helpdesk stage does not belong to this organization".to_string());
    }
    // When stage is team-scoped, it must match the given team (shared stages have team_id = None)
    if let (Some(tid), Some(stage_team)) = (team_id, stage.team_id) {
        if stage_team != tid {
            return Err("Helpdesk stage does not belong to this team".to_string());
        }
    }
    Ok(())
}

/// HLP-006: Require the identity is a member of the given helpdesk team.
pub(crate) fn require_team_member(
    ctx: &ReducerContext,
    organization_id: u64,
    team_id: u64,
    identity: Identity,
) -> Result<(), String> {
    let is_member = ctx
        .db
        .helpdesk_team_member()
        .team_member_by_team()
        .filter(&team_id)
        .any(|m| m.organization_id == organization_id && m.identity == identity);
    if !is_member {
        return Err("Agent is not a member of this ticket's team".to_string());
    }
    Ok(())
}

// ── Tables ────────────────────────────────────────────────────────────────────

/// Helpdesk Team — A support group that handles tickets (e.g. "Technical Support").
#[spacetimedb::table(
    accessor = helpdesk_team,
    public,
    index(accessor = team_by_org, btree(columns = [organization_id]))
)]
pub struct HelpdeskTeam {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub description: Option<String>,
    pub is_active: bool,
    pub created_at: Timestamp,
}

/// Helpdesk Stage — A pipeline stage for tickets (e.g. "New", "In Progress", "Closed").
#[spacetimedb::table(
    accessor = helpdesk_stage,
    public,
    index(accessor = stage_by_team, btree(columns = [team_id])),
    index(accessor = stage_by_org, btree(columns = [organization_id]))
)]
pub struct HelpdeskStage {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub description: Option<String>,
    pub team_id: Option<u64>, // FK → HelpdeskTeam (None = shared across all teams)
    pub sequence: u32,
    pub is_closed: bool,          // Terminal stage
    pub template: Option<String>, // Email template name on entry
    pub created_at: Timestamp,
}

/// Helpdesk SLA — A service level agreement policy for a team.
#[spacetimedb::table(
    accessor = helpdesk_sla,
    public,
    index(accessor = sla_by_team, btree(columns = [team_id])),
    index(accessor = sla_by_org, btree(columns = [organization_id]))
)]
pub struct HelpdeskSLA {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub team_id: u64,  // FK → HelpdeskTeam
    pub stage_id: u64, // Target stage to reach before deadline
    pub priority: TicketPriority,
    pub time_days: u32,  // Days to resolve
    pub time_hours: u32, // Hours (in addition to days)
    pub is_active: bool,
    pub created_at: Timestamp,
}

/// Helpdesk Ticket — A customer support request.
#[spacetimedb::table(
    accessor = helpdesk_ticket,
    public,
    index(accessor = ticket_by_team, btree(columns = [team_id])),
    index(accessor = ticket_by_partner, btree(columns = [partner_id])),
    index(accessor = ticket_by_assignee, btree(columns = [organization_id])),
    index(accessor = ticket_by_state, btree(columns = [state]))
)]
pub struct HelpdeskTicket {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String, // Ticket subject
    pub description: Option<String>,
    pub partner_id: Option<u64>, // FK → Contact (customer)
    pub partner_name: Option<String>,
    pub partner_email: Option<String>,
    pub team_id: u64,              // FK → HelpdeskTeam
    pub stage_id: u64,             // FK → HelpdeskStage
    pub user_id: Option<Identity>, // Assigned support agent
    pub priority: TicketPriority,
    pub state: HelpdeskTicketState,
    pub sla_id: Option<u64>, // FK → HelpdeskSLA
    pub sla_deadline: Option<Timestamp>,
    pub sla_reached: bool,
    pub closed_at: Option<Timestamp>,
    pub created_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
}

/// Helpdesk Team Member — HLP-006: membership roster used to reject cross-team assignment.
#[spacetimedb::table(
    accessor = helpdesk_team_member,
    public,
    index(accessor = team_member_by_team, btree(columns = [team_id])),
    index(accessor = team_member_by_org, btree(columns = [organization_id]))
)]
pub struct HelpdeskTeamMember {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub team_id: u64, // FK → HelpdeskTeam
    pub identity: Identity,
    pub created_at: Timestamp,
}

/// HLP-007: scheduled, system-only check that flips `sla_reached` once a ticket's
/// deadline passes. `sla_reached` must never be set directly by user input.
#[spacetimedb::table(
    accessor = helpdesk_sla_check_job,
    index(accessor = helpdesk_sla_check_job_by_organization, btree(columns = [organization_id])),
    scheduled(run_helpdesk_sla_check)
)]
pub struct HelpdeskSlaCheckJob {
    #[primary_key]
    #[auto_inc]
    pub scheduled_id: u64,
    pub scheduled_at: ScheduleAt,
    pub organization_id: u64,
    pub ticket_id: u64,
}

// ── Input Params ──────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateHelpdeskTeamParams {
    pub name: String,
    pub description: Option<String>,
    pub is_active: bool,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateHelpdeskStageParams {
    pub name: String,
    pub team_id: Option<u64>,
    pub sequence: u32,
    pub is_closed: bool,
    pub description: Option<String>,
    pub template: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateHelpdeskSLAParams {
    pub name: String,
    pub team_id: u64,
    pub stage_id: u64,
    pub priority: TicketPriority,
    pub time_days: u32,
    pub time_hours: u32,
    pub is_active: bool,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateTicketParams {
    pub team_id: u64,
    pub stage_id: u64,
    pub name: String,
    pub description: Option<String>,
    pub priority: TicketPriority,
    pub partner_id: Option<u64>,
    pub partner_name: Option<String>,
    pub partner_email: Option<String>,
    pub sla_id: Option<u64>,
    pub sla_deadline: Option<Timestamp>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateTicketParams {
    pub name: Option<String>,
    pub description: Option<String>,
    pub stage_id: Option<u64>,
    pub priority: Option<TicketPriority>,
}

// ── Reducers: Teams ───────────────────────────────────────────────────────────

#[reducer]
pub fn create_helpdesk_team(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateHelpdeskTeamParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_team", "create")?;
    if params.name.is_empty() {
        return Err("Team name cannot be empty".to_string());
    }
    let team = ctx.db.helpdesk_team().insert(HelpdeskTeam {
        id: 0,
        organization_id,
        name: params.name,
        description: params.description,
        is_active: params.is_active,
        created_at: ctx.timestamp,
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_team",
            record_id: team.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

/// HLP-006: add an agent to a team's membership roster (idempotent).
#[reducer]
pub fn add_helpdesk_team_member(
    ctx: &ReducerContext,
    organization_id: u64,
    team_id: u64,
    identity: Identity,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_team", "update")?;
    require_helpdesk_team(ctx, organization_id, team_id)?;
    let agent_known = ctx
        .db
        .contact()
        .iter()
        .any(|c| c.organization_id == organization_id && c.user_id == Some(identity));
    if !agent_known {
        return Err("Agent identity not found in this organization".to_string());
    }
    let already_member = ctx
        .db
        .helpdesk_team_member()
        .team_member_by_team()
        .filter(&team_id)
        .any(|m| m.identity == identity);
    if already_member {
        return Ok(());
    }
    let member = ctx.db.helpdesk_team_member().insert(HelpdeskTeamMember {
        id: 0,
        organization_id,
        team_id,
        identity,
        created_at: ctx.timestamp,
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_team_member",
            record_id: member.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

/// HLP-006: remove an agent from a team's membership roster (idempotent).
#[reducer]
pub fn remove_helpdesk_team_member(
    ctx: &ReducerContext,
    organization_id: u64,
    team_id: u64,
    identity: Identity,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_team", "update")?;
    require_helpdesk_team(ctx, organization_id, team_id)?;
    if let Some(member) = ctx
        .db
        .helpdesk_team_member()
        .team_member_by_team()
        .filter(&team_id)
        .find(|m| m.organization_id == organization_id && m.identity == identity)
    {
        ctx.db.helpdesk_team_member().id().delete(&member.id);
        write_audit_log_v2(
            ctx,
            organization_id,
            AuditLogParams {
                company_id: None,
                table_name: "helpdesk_team_member",
                record_id: member.id,
                action: "DELETE",
                old_values: None,
                new_values: None,
                changed_fields: vec![],
                metadata: None,
            },
        );
    }
    Ok(())
}

// ── Reducers: Stages ──────────────────────────────────────────────────────────

#[reducer]
pub fn create_helpdesk_stage(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateHelpdeskStageParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_stage", "create")?;
    if params.name.is_empty() {
        return Err("Stage name cannot be empty".to_string());
    }
    if let Some(team_id) = params.team_id {
        require_helpdesk_team(ctx, organization_id, team_id)?;
    }
    let stage = ctx.db.helpdesk_stage().insert(HelpdeskStage {
        id: 0,
        organization_id,
        name: params.name,
        description: params.description,
        team_id: params.team_id,
        sequence: params.sequence,
        is_closed: params.is_closed,
        template: params.template,
        created_at: ctx.timestamp,
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_stage",
            record_id: stage.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

// ── Reducers: SLAs ────────────────────────────────────────────────────────────

#[reducer]
pub fn create_helpdesk_sla(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateHelpdeskSLAParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_sla", "create")?;
    if params.name.is_empty() {
        return Err("SLA name cannot be empty".to_string());
    }
    // HLP-001: validate team FK
    require_helpdesk_team(ctx, organization_id, params.team_id)?;
    // HLP-002: validate stage FK (must belong to org; also must be compatible with the team)
    require_helpdesk_stage(ctx, organization_id, params.stage_id, Some(params.team_id))?;
    let sla = ctx.db.helpdesk_sla().insert(HelpdeskSLA {
        id: 0,
        organization_id,
        name: params.name,
        team_id: params.team_id,
        stage_id: params.stage_id,
        priority: params.priority,
        time_days: params.time_days,
        time_hours: params.time_hours,
        is_active: params.is_active,
        created_at: ctx.timestamp,
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_sla",
            record_id: sla.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

// ── Reducers: Tickets ─────────────────────────────────────────────────────────

#[reducer]
pub fn create_ticket(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateTicketParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_ticket", "create")?;
    if params.name.is_empty() {
        return Err("Ticket subject cannot be empty".to_string());
    }

    let team = ctx
        .db
        .helpdesk_team()
        .id()
        .find(&params.team_id)
        .ok_or("Helpdesk team not found")?;
    if team.organization_id != organization_id {
        return Err("Helpdesk team does not belong to this organization".to_string());
    }

    let stage = ctx
        .db
        .helpdesk_stage()
        .id()
        .find(&params.stage_id)
        .ok_or("Helpdesk stage not found")?;
    if stage.organization_id != organization_id {
        return Err("Helpdesk stage does not belong to this organization".to_string());
    }
    if let Some(stage_team) = stage.team_id {
        if stage_team != params.team_id {
            return Err("Helpdesk stage does not belong to this team".to_string());
        }
    }

    // HLP-007: the deadline is derived from the SLA policy when the caller doesn't
    // pin one explicitly; the breach flag itself is never client-settable (see
    // `run_helpdesk_sla_check`, the only place `sla_reached` ever flips to true).
    let sla_deadline = if let Some(sla_id) = params.sla_id {
        let sla = ctx
            .db
            .helpdesk_sla()
            .id()
            .find(&sla_id)
            .ok_or("Helpdesk SLA not found")?;
        if sla.organization_id != organization_id {
            return Err("Helpdesk SLA does not belong to this organization".to_string());
        }
        if sla.team_id != params.team_id {
            return Err("Helpdesk SLA does not belong to this team".to_string());
        }
        match params.sla_deadline {
            Some(deadline) => Some(deadline),
            None => {
                let seconds = u64::from(sla.time_days) * 86_400 + u64::from(sla.time_hours) * 3_600;
                Some(ctx.timestamp + std::time::Duration::from_secs(seconds))
            }
        }
    } else {
        params.sla_deadline
    };

    if let Some(partner_id) = params.partner_id {
        let partner = ctx
            .db
            .contact()
            .id()
            .find(&partner_id)
            .ok_or("Partner not found")?;
        if partner.organization_id != organization_id {
            return Err("Partner does not belong to this organization".to_string());
        }
    }

    let ticket = ctx.db.helpdesk_ticket().insert(HelpdeskTicket {
        id: 0,
        organization_id,
        name: params.name,
        description: params.description,
        partner_id: params.partner_id,
        partner_name: params.partner_name,
        partner_email: params.partner_email,
        team_id: params.team_id,
        stage_id: params.stage_id,
        user_id: None,
        priority: params.priority,
        state: HelpdeskTicketState::New,
        sla_id: params.sla_id,
        sla_deadline,
        sla_reached: false,
        closed_at: None,
        created_at: ctx.timestamp,
        deleted_at: None,
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: ticket.id,
            action: "CREATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    if let Some(deadline) = sla_deadline {
        ctx.db.helpdesk_sla_check_job().insert(HelpdeskSlaCheckJob {
            scheduled_id: 0,
            scheduled_at: ScheduleAt::Time(deadline),
            organization_id,
            ticket_id: ticket.id,
        });
    }
    let committed_ticket = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket.id)
        .ok_or("Helpdesk ticket disappeared before commit recording")?;
    let mut changes = vec![RowChange::upsert_stdb_row(
        "helpdesk_ticket",
        serde_json::json!({"id": committed_ticket.id}),
        &committed_ticket,
    )?];
    if let Some(job) = ctx
        .db
        .helpdesk_sla_check_job()
        .iter()
        .find(|job| job.organization_id == organization_id && job.ticket_id == ticket.id)
    {
        changes.push(RowChange::upsert_stdb_row(
            "helpdesk_sla_check_job",
            serde_json::json!({"scheduled_id": job.scheduled_id}),
            &job,
        )?);
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.create_ticket".to_string(),
            correlation_id: format!("helpdesk-ticket:{}", ticket.id),
            changes,
        },
    )?;
    Ok(())
}

/// HLP-007: system-only breach detector. `sla_reached` is never accepted as
/// direct user input (see `create_ticket`, `update_ticket`, and CSV import) —
/// this scheduled reducer is the sole place that flips it to true.
#[reducer]
pub fn run_helpdesk_sla_check(
    ctx: &ReducerContext,
    job: HelpdeskSlaCheckJob,
) -> Result<(), String> {
    if ctx.sender() != ctx.database_identity() {
        return Err(
            "Helpdesk SLA check can only be invoked by the database scheduler".to_string(),
        );
    }
    run_helpdesk_sla_check_inner(ctx, job)
}

pub(crate) fn run_helpdesk_sla_check_inner(
    ctx: &ReducerContext,
    job: HelpdeskSlaCheckJob,
) -> Result<(), String> {
    let Some(ticket) = ctx.db.helpdesk_ticket().id().find(&job.ticket_id) else {
        return Ok(());
    };
    if ticket.organization_id != job.organization_id || ticket.sla_reached {
        return Ok(());
    }
    if matches!(
        ticket.state,
        HelpdeskTicketState::Closed | HelpdeskTicketState::Cancelled
    ) {
        return Ok(());
    }
    let Some(deadline) = ticket.sla_deadline else {
        return Ok(());
    };
    if ctx.timestamp < deadline {
        return Ok(());
    }
    ctx.db.helpdesk_ticket().id().update(HelpdeskTicket {
        sla_reached: true,
        ..ticket
    });
    write_audit_log_v2(
        ctx,
        job.organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: job.ticket_id,
            action: "UPDATE",
            old_values: None,
            new_values: Some(serde_json::json!({ "sla_reached": true }).to_string()),
            changed_fields: vec!["sla_reached".to_string()],
            metadata: Some(r#"{"source":"system:sla_check"}"#.to_string()),
        },
    );
    Ok(())
}

#[reducer]
pub fn update_ticket(
    ctx: &ReducerContext,
    organization_id: u64,
    ticket_id: u64,
    params: UpdateTicketParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_ticket", "update")?;
    let ticket = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket_id)
        .ok_or("Ticket not found")?;
    if ticket.organization_id != organization_id {
        return Err("Ticket belongs to a different organization".to_string());
    }
    // HLP-004: validate stage FK when changing stage
    if let Some(sid) = params.stage_id {
        require_helpdesk_stage(ctx, organization_id, sid, Some(ticket.team_id))?;
    }
    ctx.db.helpdesk_ticket().id().update(HelpdeskTicket {
        name: params.name.unwrap_or(ticket.name),
        description: params.description.or(ticket.description),
        stage_id: params.stage_id.unwrap_or(ticket.stage_id),
        priority: params.priority.unwrap_or(ticket.priority),
        ..ticket
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: ticket_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn assign_ticket(
    ctx: &ReducerContext,
    organization_id: u64,
    ticket_id: u64,
    agent_id: Identity,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_ticket", "update")?;
    let ticket = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket_id)
        .ok_or("Ticket not found")?;
    if ticket.organization_id != organization_id {
        return Err("Ticket belongs to a different organization".to_string());
    }
    if matches!(
        ticket.state,
        HelpdeskTicketState::Closed | HelpdeskTicketState::Cancelled
    ) {
        return Err("Reopen the ticket before assigning an agent".to_string());
    }
    // HLP-003: validate agent_id is a known contact (user_id) in this org
    let agent_known = ctx
        .db
        .contact()
        .iter()
        .any(|c| c.organization_id == organization_id && c.user_id == Some(agent_id));
    if !agent_known {
        return Err("Agent identity not found in this organization".to_string());
    }
    // HLP-006: agent must be a member of the ticket's own team.
    require_team_member(ctx, organization_id, ticket.team_id, agent_id)?;
    if ticket.user_id == Some(agent_id) && ticket.state == HelpdeskTicketState::InProgress {
        return Err("Ticket is already assigned to this agent".to_string());
    }
    ctx.db.helpdesk_ticket().id().update(HelpdeskTicket {
        user_id: Some(agent_id),
        state: HelpdeskTicketState::InProgress,
        ..ticket
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: ticket_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["user_id".to_string(), "state".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn close_ticket(
    ctx: &ReducerContext,
    organization_id: u64,
    ticket_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_ticket", "update")?;
    let ticket = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket_id)
        .ok_or("Ticket not found")?;
    if ticket.organization_id != organization_id {
        return Err("Ticket belongs to a different organization".to_string());
    }
    if ticket.state == HelpdeskTicketState::Closed {
        return Err("Ticket is already closed".to_string());
    }
    ctx.db.helpdesk_ticket().id().update(HelpdeskTicket {
        state: HelpdeskTicketState::Closed,
        closed_at: Some(ctx.timestamp),
        ..ticket
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: ticket_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["state".to_string(), "closed_at".to_string()],
            metadata: None,
        },
    );
    Ok(())
}

#[reducer]
pub fn reopen_ticket(
    ctx: &ReducerContext,
    organization_id: u64,
    ticket_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "helpdesk_ticket", "update")?;
    let ticket = ctx
        .db
        .helpdesk_ticket()
        .id()
        .find(&ticket_id)
        .ok_or("Ticket not found")?;
    if ticket.organization_id != organization_id {
        return Err("Ticket belongs to a different organization".to_string());
    }
    if ticket.state != HelpdeskTicketState::Closed && ticket.state != HelpdeskTicketState::Cancelled
    {
        return Err("Only closed or cancelled tickets can be reopened".to_string());
    }
    ctx.db.helpdesk_ticket().id().update(HelpdeskTicket {
        state: HelpdeskTicketState::InProgress,
        closed_at: None,
        ..ticket
    });
    write_audit_log_v2(
        ctx,
        organization_id,
        AuditLogParams {
            company_id: None,
            table_name: "helpdesk_ticket",
            record_id: ticket_id,
            action: "UPDATE",
            old_values: None,
            new_values: None,
            changed_fields: vec!["state".to_string(), "closed_at".to_string()],
            metadata: None,
        },
    );
    Ok(())
}
