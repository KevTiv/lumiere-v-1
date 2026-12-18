use spacetimedb::{Identity, ReducerContext, Timestamp};

/// Immutable draft, approval and activation log. Pack names are company-local.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = formal_rule_revision,
    index(accessor = formal_rule_revision_by_org, btree(columns = [organization_id])),
    index(accessor = formal_rule_revision_by_scope, btree(columns = [organization_id, company_id, pack]))
)]
pub struct FormalRuleRevision {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub pack: String,
    #[unique]
    pub request_key: String,
    pub request_hash: String,
    pub revision: u64,
    pub actor: Identity,
    pub reviewer: Identity,
    pub proposal_hash: String,
    pub stage: String,
    pub proposal_json: String,
    pub created_at: Timestamp,
}

/// Private, durable schedule cursors, singleton starts and in-app reminder outbox.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = formal_job,
    index(accessor = formal_job_by_org, btree(columns = [organization_id])),
    index(accessor = formal_job_due, btree(columns = [organization_id, next_micros])),
    index(accessor = formal_job_by_rule, btree(columns = [organization_id, company_id, rule_key])),
    index(accessor = formal_job_by_case, btree(columns = [organization_id, company_id, occurrence_id]))
)]
pub struct FormalJob {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    #[unique]
    pub job_key: String,
    pub rule_key: String,
    pub rule_revision_id: u64,
    pub occurrence_id: u64,
    pub kind: String,
    pub status: String,
    pub revision: u64,
    pub next_micros: i64,
    pub lease_owner: Option<Identity>,
    pub attempts: u32,
    pub recipient: Identity,
    pub payload_json: String,
    pub updated_at: Timestamp,
}

use super::*;
use crate::core::cold_tier_identity::{require_active_service_identity, WORKFLOW_WORKER_SERVICE};
use lumiere_policy_core::{
    formalities::{Actor, Proof},
    formality_rules::*,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
enum Edit {
    Draft {
        configuration: String,
        bindings: String,
        reviewer: String,
        revert: Option<u64>,
    },
    Approve {
        hash: String,
    },
    Activate {
        hash: String,
    },
    Suspend {
        reason: String,
    },
}
#[derive(Clone, Deserialize, Serialize)]
struct Proposal {
    pack: Pack,
    bindings: Bindings,
    plans: Vec<Plan>,
    proposer: Actor,
    pins: BTreeMap<String, Proof>,
    revert: Option<u64>,
    reason: Option<String>,
}
fn identity(raw: &str) -> Result<Identity, String> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(raw, &mut bytes).map_err(|_| HIDDEN)?;
    Ok(Identity::from_be_byte_array(bytes))
}
impl Proposal {
    fn role(&self, key: &str) -> Result<Identity, String> {
        identity(self.bindings.roles.get(key).ok_or("Bind local roles")?)
    }
    fn check(
        &self,
        ctx: &ReducerContext,
        s: Scope,
        reviewer: Identity,
    ) -> Result<BTreeMap<String, Proof>, String> {
        if self.proposer == reviewer.to_be_byte_array() {
            return Err(HIDDEN.into());
        }
        participant(ctx, s, self.proposer, "admin")?;
        participant(ctx, s, reviewer.to_be_byte_array(), "write")?;
        let mut pins = BTreeMap::new();
        for r in &self.pack.rules {
            let owner = self.role(&r.owner)?;
            if self.role(&r.reviewer)? != reviewer || owner == reviewer {
                return Err("Independent reviewer required".into());
            }
            participant(ctx, s, owner.to_be_byte_array(), "write")?;
            if let Some(key) = &r.backup {
                let backup = self.role(key)?;
                if backup == reviewer || backup == owner {
                    return Err(HIDDEN.into());
                }
                participant(ctx, s, backup.to_be_byte_array(), "write")?;
            }
            let source = self
                .bindings
                .sources
                .get(&r.source)
                .ok_or("Bind local source version")?;
            pins.insert(
                r.source.clone(),
                proof(ctx, s, self.proposer, source.document_id, source.version_id)?,
            );
            if let Some(id) = self.bindings.workflows.get(&r.key) {
                crate::workflow::simulation::formality_definition(ctx, s, *id, &r.workflow)?;
            }
        }
        Ok(pins)
    }
}
const NEVER: i64 = i64::MAX;

fn parse<T: serde::de::DeserializeOwned>(s: &str) -> Result<T, String> {
    serde_json::from_str(s).map_err(|_| HIDDEN.into())
}
fn encode(v: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(v).map_err(|_| HIDDEN.into())
}

#[spacetimedb::reducer]
pub fn change_formality_rule(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    pack: String,
    expected_revision: u64,
    request_id: String,
    action_json: String,
) -> Result<(), String> {
    let s = Scope {
        organization_id,
        company_id,
    };
    require_company_membership(ctx, organization_id, company_id)?;
    if crate::core::cold_tier_identity::is_active_cold_tier_service_identity(
        ctx,
        organization_id,
        WORKFLOW_WORKER_SERVICE,
    ) {
        return Err(HIDDEN.into());
    }
    if !identifier(&pack) || !identifier(&request_id) || action_json.len() > 150_000 {
        return Err(HIDDEN.into());
    }
    let edit: Edit = parse(&action_json)?;
    let op = if matches!(edit, Edit::Approve { .. }) {
        "write"
    } else {
        "admin"
    };
    participant(ctx, s, ctx.sender().to_be_byte_array(), op)?;
    check_permission(ctx, organization_id, "formal_occurrence", op)?;
    for mode in [FieldPermissionAction::Read, FieldPermissionAction::Write] {
        fields(
            ctx,
            organization_id,
            "formal_occurrence",
            mode,
            &[
                "snapshot_json",
                "revision",
                "owner",
                "reviewer",
                "created_by",
                "proposal_json",
            ],
        )?;
    }
    let request_key = format!(
        "{organization_id}:{company_id}:{}:{request_id}",
        ctx.sender().to_hex()
    );
    let request_hash = digest(&(&pack, expected_revision, &action_json))?;
    if let Some(prior) = ctx
        .db
        .formal_rule_revision()
        .request_key()
        .find(&request_key)
    {
        return if prior.request_hash == request_hash {
            Ok(())
        } else {
            Err("Conflict: request ID already used".into())
        };
    }
    let revisions = || {
        ctx.db
            .formal_rule_revision()
            .formal_rule_revision_by_scope()
            .filter((organization_id, company_id, &pack))
    };
    let head = revisions().max_by_key(|r| r.revision);
    if head.as_ref().map_or(0, |r| r.revision) != expected_revision {
        return Err("Conflict: rule changed".into());
    }
    let active = revisions()
        .filter(|r| r.stage == "active")
        .max_by_key(|r| r.revision);
    let previous: Option<Proposal> = active
        .as_ref()
        .map(|r| parse(&r.proposal_json))
        .transpose()?;
    let (proposal, reviewer, stage) = match edit {
        Edit::Draft {
            configuration,
            bindings,
            reviewer,
            revert,
        } => {
            let reviewer = identity(&reviewer)?;
            let mut p = Proposal {
                pack: decode(&configuration)?,
                bindings: strict(&bindings)?,
                plans: vec![],
                proposer: ctx.sender().to_be_byte_array(),
                pins: BTreeMap::new(),
                revert,
                reason: None,
            };
            if let Some(id) = revert {
                let old = revisions()
                    .find(|r| r.revision == id && r.stage == "active")
                    .ok_or(HIDDEN)?;
                let old: Proposal = parse(&old.proposal_json)?;
                if p.pack != old.pack {
                    return Err("Revert must match the prior template".into());
                }
            }
            p.pins = p.check(ctx, s, reviewer)?;
            for r in &p.pack.rules {
                let mut plan = window(&p.pack, &p.bindings, r, 0, None)?.plan;
                if let Some(before) = &previous {
                    if let Some(old) = before.plans.iter().find(|old| old.effective.key == r.key) {
                        plan.compare(old, p.role(&r.owner)? != before.role(&old.effective.owner)?);
                        if r.effective_from < old.effective.effective_from {
                            plan.blockers
                                .insert("Overlapping effective interval".into());
                        }
                        if let Some(locked) =
                            before.bindings.country.get(&r.key).filter(|c| c.binding)
                        {
                            if p.bindings.country.get(&r.key) != Some(locked) {
                                plan.blockers
                                    .insert("Binding country restriction changed".into());
                            }
                        }
                    }
                }
                if let Some(current) = ctx.db.formal_job().job_key().find(schedule_key(s, &r.key)) {
                    let pin = ctx
                        .db
                        .formal_rule_revision()
                        .id()
                        .find(current.rule_revision_id)
                        .ok_or(HIDDEN)?;
                    if pin.pack != pack {
                        plan.blockers
                            .insert("Rule belongs to another active pack".into());
                    }
                }
                p.plans.push(plan);
            }
            (p, reviewer, "draft")
        }
        Edit::Suspend { reason } => {
            if reason.trim().is_empty() || reason.len() > 500 {
                return Err("Suspension reason required".into());
            }
            let mut p = previous.clone().ok_or(HIDDEN)?;
            p.reason = Some(reason);
            (p, active.as_ref().ok_or(HIDDEN)?.reviewer, "suspended")
        }
        edit => {
            let head = head.ok_or(HIDDEN)?;
            let p: Proposal = parse(&head.proposal_json)?;
            let (hash, stage) = match edit {
                Edit::Approve { hash }
                    if head.stage == "draft" && ctx.sender() == head.reviewer =>
                {
                    (hash, "approved")
                }
                Edit::Activate { hash }
                    if head.stage == "approved"
                        && p.proposer == ctx.sender().to_be_byte_array()
                        && head.actor == head.reviewer =>
                {
                    (hash, "active")
                }
                _ => return Err(HIDDEN.into()),
            };
            if p.plans.iter().any(|plan| !plan.blockers.is_empty())
                || p.check(ctx, s, head.reviewer)? != p.pins
                || hash != head.proposal_hash
                || hash != digest(&(s, &pack, head.reviewer.to_be_byte_array(), &p))?
            {
                return Err("Conflict: review current proposal".into());
            }
            (p, head.reviewer, stage)
        }
    };
    let row = ctx.db.formal_rule_revision().insert(FormalRuleRevision {
        id: 0,
        organization_id,
        company_id,
        pack: pack.clone(),
        request_key,
        request_hash,
        revision: expected_revision + 1,
        actor: ctx.sender(),
        reviewer,
        proposal_hash: digest(&(s, &pack, reviewer.to_be_byte_array(), &proposal))?,
        stage: stage.into(),
        proposal_json: encode(&proposal)?,
        created_at: ctx.timestamp,
    });
    let mut changes = vec![RowChange::upsert_stdb_row(
        "formal_rule_revision",
        json!({"id":row.id}),
        &row,
    )?];
    if matches!(stage, "active" | "suspended") {
        if let Some(old) = previous {
            for r in old.pack.rules {
                if let Some(mut job) = ctx.db.formal_job().job_key().find(schedule_key(s, &r.key)) {
                    if Some(job.rule_revision_id) != active.as_ref().map(|a| a.id) {
                        return Err("Conflict: rule changed".into());
                    }
                    job.finish("Suspended");
                    job.save(ctx, &mut changes)?;
                }
            }
        }
        if stage == "active" {
            for r in &proposal.pack.rules {
                let name = schedule_key(s, &r.key);
                let mut job = FormalJob::new(
                    s,
                    &row,
                    &r.key,
                    name.clone(),
                    "Schedule",
                    0,
                    proposal.role(&r.owner)?,
                );
                if let Some(old) = ctx.db.formal_job().job_key().find(name) {
                    if Some(old.rule_revision_id) != active.as_ref().map(|a| a.id) {
                        return Err("Conflict: overlapping rule versions".into());
                    }
                    job.id = old.id;
                    job.revision = old.revision;
                }
                let version = match proposal.bindings.workflows.get(&r.key) {
                    Some(id) => *id,
                    None => {
                        crate::workflow::approval_gate::formality_template(ctx, s, &r.workflow)?
                    }
                };
                job.payload_json = encode(&Cursor { index: 0, version })?;
                job.save(ctx, &mut changes)?;
            }
        }
    }
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.change_formality_rule".into(),
            correlation_id: format!("formal-rule:{}", row.id),
            changes,
        },
    )?;
    Ok(())
}

fn schedule_key(s: Scope, rule: &str) -> String {
    format!("{}:{}:schedule:{rule}", s.organization_id, s.company_id)
}
#[derive(Deserialize, Serialize)]
struct Cursor {
    index: u32,
    version: u64,
}
#[derive(Deserialize, Serialize)]
struct Start {
    slot: Slot,
    version: u64,
    instance: Option<u64>,
    generation: u64,
    consent: bool,
}
impl FormalJob {
    fn new(
        s: Scope,
        pin: &FormalRuleRevision,
        rule: &str,
        key: String,
        kind: &str,
        id: u64,
        recipient: Identity,
    ) -> Self {
        Self {
            id: 0,
            organization_id: s.organization_id,
            company_id: s.company_id,
            job_key: key,
            rule_key: rule.to_string(),
            rule_revision_id: pin.id,
            occurrence_id: id,
            kind: kind.into(),
            status: "Pending".into(),
            revision: 0,
            next_micros: 0,
            lease_owner: None,
            attempts: 0,
            recipient,
            payload_json: String::new(),
            updated_at: pin.created_at,
        }
    }
    fn finish(&mut self, status: &str) {
        self.status = status.into();
        self.next_micros = NEVER;
        self.lease_owner = None
    }
    fn save(mut self, ctx: &ReducerContext, changes: &mut Vec<RowChange>) -> Result<(), String> {
        self.revision += 1;
        self.updated_at = ctx.timestamp;
        let row = if self.id == 0 {
            ctx.db.formal_job().insert(self)
        } else {
            ctx.db.formal_job().id().update(self)
        };
        changes.push(RowChange::upsert_stdb_row(
            "formal_job",
            json!({"id":row.id}),
            &row,
        )?);
        Ok(())
    }
}

#[spacetimedb::reducer]
pub fn run_formality_job(
    ctx: &ReducerContext,
    organization_id: u64,
    job_id: u64,
    expected_revision: u64,
    claim: bool,
) -> Result<(), String> {
    require_active_service_identity(ctx, organization_id, WORKFLOW_WORKER_SERVICE)?;
    let mut job = ctx
        .db
        .formal_job()
        .id()
        .find(job_id)
        .filter(|j| j.organization_id == organization_id)
        .ok_or(HIDDEN)?;
    let now = ctx.timestamp.to_micros_since_unix_epoch();
    if job.revision != expected_revision {
        return Ok(());
    }
    let s = Scope {
        organization_id,
        company_id: job.company_id,
    };
    let mut changes = vec![];
    if claim {
        if job.next_micros > now || !matches!(job.status.as_str(), "Pending" | "Leased") {
            return Ok(());
        }
        if job.attempts >= 3 {
            job.finish(if job.kind == "Schedule" {
                "Quarantined"
            } else {
                "DeadLetter"
            });
            if let Some(backup) = backup(ctx, s, &job) {
                job.recipient = backup;
            }
        } else {
            job.status = "Leased".into();
            job.attempts += 1;
            job.lease_owner = Some(ctx.sender());
            job.next_micros = now + 60_000_000;
        }
    } else {
        if job.lease_owner != Some(ctx.sender()) || job.status != "Leased" || job.next_micros <= now
        {
            return Err(HIDDEN.into());
        }
        let (pin, p, r) = binding(ctx, s, &job)?;
        job.lease_owner = None;
        match job.kind.as_str() {
            "Schedule" => {
                let mut cursor: Cursor = parse(&job.payload_json)?;
                let w = window(&p.pack, &p.bindings, &r, cursor.index, Some(now))?;
                if !w.plan.blockers.is_empty() || !source_current(ctx, s, &p, &r) {
                    job.finish("Quarantined");
                } else {
                    for slot in w.plan.dates {
                        materialize(
                            ctx,
                            s,
                            &pin,
                            &p,
                            &w.plan.effective,
                            slot,
                            cursor.version,
                            &mut changes,
                        )?;
                    }
                    cursor.index = w.cursor;
                    job.payload_json = encode(&cursor)?;
                    if let Some(next) = w.next_micros {
                        job.next_micros = next;
                        job.status = "Pending".into();
                        job.attempts = 0;
                    } else {
                        job.finish("Current")
                    }
                }
            }
            "Start" => {
                let mut start: Start = parse(&job.payload_json)?;
                let case = load_case(ctx, s, job.occurrence_id)?;
                if !source_current(ctx, s, &p, &r) {
                    return Err(HIDDEN.into());
                }
                let instance = crate::workflow::runtime::start_formality(
                    ctx,
                    s,
                    job.occurrence_id,
                    start.version,
                    &r.workflow,
                )?;
                start.instance = Some(instance);
                job.payload_json = encode(&start)?;
                job.finish("Started");
                if terminal(&case) {
                    crate::workflow::runtime::finish_formality(ctx, &case, instance, &mut changes)?
                }
            }
            "Reminder" => {
                let case = load_case(ctx, s, job.occurrence_id)?;
                let start = start_for(ctx, s, job.occurrence_id).ok_or(HIDDEN)?;
                let current: Start = parse(&start.payload_json)?;
                if terminal(&case)
                    || !current.consent
                    || job.recipient.to_be_byte_array() != case.owner
                    || job.rule_revision_id != start.rule_revision_id
                {
                    job.finish("Cancelled")
                } else if participant(ctx, s, case.owner, "write").is_err() {
                    if let Some(replacement) = backup(ctx, s, &job)
                        .filter(|id| *id != Identity::from_be_byte_array(case.reviewer))
                    {
                        let mut updated = case.clone();
                        updated.owner = replacement.to_be_byte_array();
                        updated.proof = None;
                        updated.state = State::Open;
                        update_case(ctx, &case, updated, &mut changes)?;
                        job.recipient = replacement;
                        job.finish("Escalated");
                    } else {
                        job.finish("DeadLetter")
                    }
                } else {
                    if !source_current(ctx, s, &p, &r) {
                        return Err(HIDDEN.into());
                    }
                    crate::workflow::delivery::deliver_formality_reminder(
                        ctx, &mut job, &case, now,
                    )?;
                }
            }
            _ => return Err(HIDDEN.into()),
        }
    }
    job.revision += 1;
    job.updated_at = ctx.timestamp;
    let saved = ctx.db.formal_job().id().update(job);
    changes.push(RowChange::upsert_stdb_row(
        "formal_job",
        json!({"id":saved.id}),
        &saved,
    )?);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.run_formality_job".into(),
            correlation_id: format!("formal-job:{job_id}:{expected_revision}"),
            changes,
        },
    )?;
    Ok(())
}

fn source_current(ctx: &ReducerContext, s: Scope, p: &Proposal, r: &Rule) -> bool {
    let Some(pin) = p.pins.get(&r.source) else {
        return false;
    };
    participant(ctx, s, p.proposer, "admin").is_ok()
        && crate::documents::payment_evidence::current_rule_source(ctx, p.proposer, *pin)
}
fn binding(
    ctx: &ReducerContext,
    s: Scope,
    job: &FormalJob,
) -> Result<(FormalRuleRevision, Proposal, Rule), String> {
    let pin = ctx
        .db
        .formal_rule_revision()
        .id()
        .find(job.rule_revision_id)
        .filter(|r| {
            r.stage == "active"
                && r.organization_id == s.organization_id
                && r.company_id == s.company_id
        })
        .ok_or(HIDDEN)?;
    let p: Proposal = parse(&pin.proposal_json)?;
    let rule = p
        .pack
        .rules
        .iter()
        .find(|r| r.key == job.rule_key)
        .ok_or(HIDDEN)?
        .clone();
    Ok((pin, p, rule))
}
fn backup(ctx: &ReducerContext, s: Scope, job: &FormalJob) -> Option<Identity> {
    let (_, p, r) = binding(ctx, s, job).ok()?;
    let id = p.role(r.backup.as_ref()?).ok()?;
    participant(ctx, s, id.to_be_byte_array(), "write").ok()?;
    Some(id)
}
fn load_case(ctx: &ReducerContext, s: Scope, id: u64) -> Result<Occurrence, String> {
    let row = ctx
        .db
        .formal_occurrence()
        .id()
        .find(id)
        .filter(|r| r.organization_id == s.organization_id && r.company_id == s.company_id)
        .ok_or(HIDDEN)?;
    let case: Occurrence = parse(&row.snapshot_json)?;
    if case.key != key(s, &row)
        || case.revision != row.revision
        || case.owner != row.owner.to_be_byte_array()
        || case.reviewer != row.reviewer.to_be_byte_array()
    {
        return Err(HIDDEN.into());
    }
    Ok(case)
}
fn start_for(ctx: &ReducerContext, s: Scope, id: u64) -> Option<FormalJob> {
    ctx.db
        .formal_job()
        .formal_job_by_case()
        .filter((s.organization_id, s.company_id, id))
        .find(|j| j.kind == "Start")
}
fn terminal(c: &Occurrence) -> bool {
    !matches!(c.state, State::Open | State::InReview)
}

fn materialize(
    ctx: &ReducerContext,
    s: Scope,
    pin: &FormalRuleRevision,
    p: &Proposal,
    r: &Rule,
    slot: Slot,
    version: u64,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let name = format!("{}:{}:start:{}", s.organization_id, s.company_id, slot.key);
    let mut owner = p.role(&r.owner)?;
    let reviewer = p.role(&r.reviewer)?;
    if participant(ctx, s, owner.to_be_byte_array(), "write").is_err() {
        owner = p.role(r.backup.as_ref().ok_or("Owner unavailable")?)?;
        participant(ctx, s, owner.to_be_byte_array(), "write")?;
    }
    participant(ctx, s, reviewer.to_be_byte_array(), "write")?;
    if let Some(mut job) = ctx.db.formal_job().job_key().find(&name) {
        let mut start: Start = parse(&job.payload_json)?;
        let case = load_case(ctx, s, job.occurrence_id)?;
        if terminal(&case) || job.rule_revision_id == pin.id {
            return Ok(());
        }
        if start.slot.end != slot.end
            || case.state == State::InReview
            || case.proof.is_some()
            || start.slot.due_micros != case.due_micros
            || start.version != version
        {
            job.finish("NeedsReview");
            job.save(ctx, changes)?;
            return Ok(());
        }
        let mut next = case.clone();
        next.due_micros = slot.due_micros;
        next.owner = owner.to_be_byte_array();
        next.reviewer = reviewer.to_be_byte_array();
        let next = update_case(ctx, &case, next, changes)?;
        job.rule_revision_id = pin.id;
        job.recipient = owner;
        start.slot = slot;
        start.generation += 1;
        job.payload_json = encode(&start)?;
        job.save(ctx, changes)?;
        cancel_reminders(ctx, &next, changes)?;
        return reminders(ctx, pin, r, &next, &start, changes);
    }
    let organization_id = s.organization_id;
    let company_id = s.company_id;
    let duty = ctx.db.formal_obligation().insert(FormalObligation {
        id: 0,
        organization_id,
        company_id,
        kind: "Scheduled".into(),
        tax_deadline_id: None,
        original_status: None,
        original_completed_at: None,
        original_completed_by: None,
        created_at: ctx.timestamp,
    });
    changes.push(RowChange::upsert_stdb_row(
        "formal_obligation",
        json!({"id":duty.id}),
        &duty,
    )?);
    let row = ctx.db.formal_occurrence().insert(FormalOccurrence {
        id: 0,
        organization_id,
        company_id,
        obligation_id: duty.id,
        owner,
        reviewer,
        created_by: ctx.sender(),
        revision: 0,
        snapshot_json: String::new(),
        updated_at: ctx.timestamp,
    });
    let title = format!("{} · {}", r.labels.get("en").unwrap_or(&r.key), slot.end);
    let c = Occurrence {
        key: key(s, &row),
        revision: 1,
        title,
        owner: owner.to_be_byte_array(),
        reviewer: reviewer.to_be_byte_array(),
        created_by: ctx.sender().to_be_byte_array(),
        due_micros: slot.due_micros,
        state: State::Open,
        proof: None,
    };
    persist(
        ctx,
        &c,
        Action::Create {
            title: c.title.clone(),
            owner: c.owner,
            reviewer: c.reviewer,
            due_micros: c.due_micros,
        },
        changes,
    )?;
    let start = Start {
        slot,
        version,
        instance: None,
        generation: 1,
        consent: true,
    };
    let mut job = FormalJob::new(s, pin, &r.key, name, "Start", row.id, owner);
    job.payload_json = encode(&start)?;
    job.save(ctx, changes)?;
    reminders(ctx, pin, r, &c, &start, changes)
}
fn update_case(
    ctx: &ReducerContext,
    before: &Occurrence,
    mut next: Occurrence,
    changes: &mut Vec<RowChange>,
) -> Result<Occurrence, String> {
    next.revision = before.revision + 1;
    if next.owner == next.reviewer || next.created_by == next.reviewer {
        return Err(HIDDEN.into());
    }
    persist(ctx, &next, Action::Rescheduled, changes)?;
    Ok(next)
}
fn persist(
    ctx: &ReducerContext,
    c: &Occurrence,
    action: Action,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let id = c.key.occurrence_id;
    let mut row = ctx.db.formal_occurrence().id().find(id).ok_or(HIDDEN)?;
    row.owner = Identity::from_be_byte_array(c.owner);
    row.reviewer = Identity::from_be_byte_array(c.reviewer);
    row.snapshot_json = encode(c)?;
    row.revision = c.revision;
    row.updated_at = ctx.timestamp;
    let saved = ctx.db.formal_occurrence().id().update(row);
    changes.push(RowChange::upsert_stdb_row(
        "formal_occurrence",
        json!({"id":id}),
        &saved,
    )?);
    let request_id = format!("scheduled:{id}:{}", c.revision);
    let receipt = Receipt {
        actor: ctx.sender().to_be_byte_array(),
        outcome: c.clone(),
        at_micros: ctx.timestamp.to_micros_since_unix_epoch(),
        command: Command {
            action,
            key: c.key,
            request_id: request_id.clone(),
            expected_revision: c.revision - 1,
        },
    };
    let event = ctx.db.formal_receipt().insert(FormalReceipt {
        id: 0,
        organization_id: c.key.scope.organization_id,
        company_id: c.key.scope.company_id,
        occurrence_id: id,
        request_key: request_id,
        request_hash: digest(&receipt)?,
        actor: ctx.sender(),
        revision: c.revision,
        receipt_json: encode(&receipt)?,
        created_at: ctx.timestamp,
    });
    changes.push(RowChange::upsert_stdb_row(
        "formal_receipt",
        json!({"id":event.id}),
        &event,
    )?);
    Ok(())
}

fn reminders(
    ctx: &ReducerContext,
    pin: &FormalRuleRevision,
    r: &Rule,
    c: &Occurrence,
    start: &Start,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    if terminal(c) || !start.consent {
        return Ok(());
    }
    for reminder in &r.reminders {
        let offset = reminder.days_before;
        let name = format!(
            "reminder:{}:{}:{offset}:inbox:{}",
            c.key.occurrence_id,
            start.generation,
            hex::encode(c.owner)
        );
        if ctx.db.formal_job().job_key().find(&name).is_some() {
            continue;
        }
        let mut job = FormalJob::new(
            c.key.scope,
            pin,
            &r.key,
            name,
            "Reminder",
            c.key.occurrence_id,
            Identity::from_be_byte_array(c.owner),
        );
        job.next_micros = c.due_micros.saturating_sub(offset as i64 * 86_400_000_000);
        job.payload_json = encode(&json!({"daysBefore":offset,"channel":"inbox"}))?;
        job.save(ctx, changes)?;
    }
    Ok(())
}
fn cancel_reminders(
    ctx: &ReducerContext,
    c: &Occurrence,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let s = c.key.scope;
    for mut job in ctx
        .db
        .formal_job()
        .formal_job_by_case()
        .filter((s.organization_id, s.company_id, c.key.occurrence_id))
        .filter(|j| j.kind == "Reminder" && matches!(j.status.as_str(), "Leased" | "Pending"))
        .collect::<Vec<_>>()
    {
        job.finish("Cancelled");
        job.save(ctx, changes)?;
    }
    Ok(())
}
pub(super) fn sync_case(
    ctx: &ReducerContext,
    receipt: &Receipt,
    changes: &mut Vec<RowChange>,
) -> Result<(), String> {
    let c = &receipt.outcome;
    let s = c.key.scope;
    let Some(mut job) = start_for(ctx, s, c.key.occurrence_id) else {
        return if matches!(
            receipt.command.action,
            Action::Snooze { .. } | Action::ReminderConsent { .. } | Action::Escalate { .. }
        ) {
            Err("No schedule for manual duty".into())
        } else {
            Ok(())
        };
    };
    let mut start: Start = parse(&job.payload_json)?;
    if terminal(c) {
        cancel_reminders(ctx, c, changes)?;
        if let Some(id) = start.instance {
            crate::workflow::runtime::finish_formality(ctx, c, id, changes)?
        }
    } else {
        match &receipt.command.action {
            Action::Snooze { .. } | Action::Escalate { reason: _ } => {
                let escalation = matches!(receipt.command.action, Action::Escalate { .. });
                for mut pending in ctx
                    .db
                    .formal_job()
                    .formal_job_by_case()
                    .filter((s.organization_id, s.company_id, c.key.occurrence_id))
                    .filter(|j| {
                        j.kind == "Reminder" && matches!(j.status.as_str(), "Leased" | "Pending")
                    })
                    .collect::<Vec<_>>()
                {
                    if let Action::Snooze { until_micros } = receipt.command.action {
                        pending.next_micros = pending.next_micros.max(until_micros);
                        pending.status = "Pending".into();
                        pending.lease_owner = None;
                    }
                    if escalation {
                        pending.recipient = backup(ctx, s, &job).ok_or("Bind a backup first")?;
                        pending.finish("Escalated")
                    }
                    pending.save(ctx, changes)?;
                }
                if escalation {
                    if start.instance.is_some() {
                        job.status = "Escalated".into();
                    }
                    job.recipient = backup(ctx, s, &job).ok_or("Bind a backup first")?;
                    job.save(ctx, changes)?
                }
            }
            Action::Assign { .. }
            | Action::Extend { .. }
            | Action::ReminderConsent { .. }
            | Action::Correct { .. } => {
                let (pin, _, r) = binding(ctx, s, &job)?;
                cancel_reminders(ctx, c, changes)?;
                if let Action::ReminderConsent { enabled } = receipt.command.action {
                    start.consent = enabled
                }
                if let Action::Extend { due_micros, .. } = receipt.command.action {
                    start.slot.trace.push(format!(
                        "Evidence-backed extension to {due_micros} UTC microseconds"
                    ));
                }
                start.generation += 1;
                job.payload_json = encode(&start)?;
                job.recipient = Identity::from_be_byte_array(c.owner);
                job.save(ctx, changes)?;
                reminders(ctx, &pin, &r, c, &start, changes)?;
            }
            _ => (),
        }
    }
    Ok(())
}
