//! Private manual duties. All three rows and the optional Accounting projection
//! share one transaction. Only the authenticated read adapter may disclose them.
use crate::types::TaxDeadlineStatus;
use spacetimedb::{Identity, ReducerContext, Timestamp};

#[derive(Clone)]
#[spacetimedb::table(
    accessor = formal_obligation,
    index(accessor = formal_obligation_by_org, btree(columns = [organization_id])),
    index(accessor = formal_obligation_by_scope, btree(columns = [organization_id,company_id]))
)]
pub struct FormalObligation {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub kind: String,
    // Immutable migration before-image. The active reverse pointer is
    // tax_deadline.tax_obligation_id. Cancel unlinks but preserves this mapping.
    pub tax_deadline_id: Option<u64>,
    pub original_status: Option<TaxDeadlineStatus>,
    pub original_completed_at: Option<Timestamp>,
    pub original_completed_by: Option<Identity>,
    pub created_at: Timestamp,
}

#[derive(Clone)]
#[spacetimedb::table(
    accessor = formal_occurrence,
    index(accessor = formal_occurrence_by_org, btree(columns = [organization_id])),
    index(accessor = formal_occurrence_by_scope, btree(columns = [organization_id, company_id]))
)]
pub struct FormalOccurrence {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    // One occurrence per manual obligation. Recurrent rules will need a
    // unique (obligation, period) key before they can create subsequent rows.
    #[unique]
    pub obligation_id: u64,
    pub owner: Identity,
    pub reviewer: Identity,
    pub created_by: Identity,
    pub revision: u64,
    pub snapshot_json: String,
    pub updated_at: Timestamp,
}

#[spacetimedb::table(
    accessor = formal_receipt,
    index(accessor = formal_receipt_by_org, btree(columns = [organization_id])),
    index(accessor = formal_receipt_by_record, btree(columns = [organization_id,company_id,occurrence_id]))
)]
pub struct FormalReceipt {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub occurrence_id: u64,
    #[unique]
    pub request_key: String,
    pub request_hash: String,
    pub actor: Identity,
    pub revision: u64,
    // Immutable decision, outcome, and exact evidence pin at this revision.
    pub receipt_json: String,
    pub created_at: Timestamp,
}

#[spacetimedb::reducer]
pub fn change_formality(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    occurrence_id: u64,
    expected_revision: u64,
    request_id: String,
    action_json: String,
) -> Result<(), String> {
    let scope = Scope {
        organization_id,
        company_id,
    };
    if crate::core::cold_tier_identity::is_active_cold_tier_service_identity(
        ctx,
        organization_id,
        crate::core::cold_tier_identity::WORKFLOW_WORKER_SERVICE,
    ) {
        return Err(HIDDEN.into());
    }
    let actor = ctx.sender().to_be_byte_array();
    require_company_membership(ctx, organization_id, company_id)?;
    if action_json.len() > 8192 || request_id.len() > 128 {
        return Err("Invalid formality request".into());
    }
    let input: Input =
        serde_json::from_str(&action_json).map_err(|_| "Invalid formality action")?;
    let creating = matches!(input.action, Action::Create { .. });
    if creating != (occurrence_id == 0)
        || (!creating && (input.kind.is_some() || input.migration.is_some()))
    {
        return Err("Invalid formality target".into());
    }
    let permission = match input.action {
        Action::Create { .. } => "create",
        Action::Assign { .. }
        | Action::Cancel { .. }
        | Action::Waive { .. }
        | Action::Extend { .. }
        | Action::Correct { .. } => "admin",
        _ => "write",
    };
    participant(ctx, scope, actor, permission)?;
    check_permission(ctx, organization_id, "formal_occurrence", permission)?;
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
            ],
        )?;
    }
    let request_key = format!(
        "{organization_id}:{company_id}:{}:{request_id}",
        ctx.sender().to_hex()
    );
    let request_hash = hex::encode(Sha256::digest(format!(
        "{occurrence_id}:{expected_revision}:{action_json}"
    )));
    let prior = ctx.db.formal_receipt().request_key().find(&request_key);
    if prior.as_ref().is_some_and(|p| {
        p.request_hash != request_hash
            || p.actor != ctx.sender()
            || p.organization_id != organization_id
            || p.company_id != company_id
    }) {
        return Err("Conflict: request ID already used".into());
    }
    let prior: Option<Receipt> = prior
        .map(|p| serde_json::from_str(&p.receipt_json))
        .transpose()
        .map_err(|_| HIDDEN)?;
    let target = prior
        .as_ref()
        .map_or(occurrence_id, |r| r.outcome.key.occurrence_id);
    let mut changes = Vec::new();
    let (duty, mut row, current) = if target == 0 {
        let Action::Create {
            owner,
            reviewer,
            due_micros,
            ..
        } = &input.action
        else {
            return Err(HIDDEN.into());
        };
        let kind = input.kind.as_deref().ok_or("Select a duty type")?;
        if !matches!(
            kind,
            "Registration" | "Permit" | "Insurance" | "Other" | "Tax"
        ) || (kind == "Tax") != input.migration.is_some()
        {
            return Err("Invalid duty type or tax source".into());
        }
        let source = input
            .migration
            .as_ref()
            .map(|m| accounting::previewed(ctx, scope, m, *due_micros))
            .transpose()?;
        let duty = ctx.db.formal_obligation().insert(FormalObligation {
            id: 0,
            organization_id,
            company_id,
            kind: kind.to_owned(),
            tax_deadline_id: source.as_ref().map(|d| d.id),
            original_status: source.as_ref().map(|d| d.status.clone()),
            original_completed_at: source.as_ref().and_then(|d| d.completed_at),
            original_completed_by: source.as_ref().and_then(|d| d.completed_by),
            created_at: ctx.timestamp,
        });
        changes.push(RowChange::upsert_stdb_row(
            "formal_obligation",
            json!({"id":duty.id}),
            &duty,
        )?);
        // Reserve both IDs inside the transaction. An error rolls back both inserts.
        let row = ctx.db.formal_occurrence().insert(FormalOccurrence {
            id: 0,
            organization_id,
            company_id,
            obligation_id: duty.id,
            revision: 0,
            owner: Identity::from_be_byte_array(*owner),
            reviewer: Identity::from_be_byte_array(*reviewer),
            created_by: ctx.sender(),
            snapshot_json: String::new(),
            updated_at: ctx.timestamp,
        });
        (duty, row, None)
    } else {
        let row = ctx
            .db
            .formal_occurrence()
            .id()
            .find(target)
            .filter(|r| {
                r.organization_id == organization_id
                    && r.company_id == company_id
                    && [r.owner, r.reviewer, r.created_by].contains(&ctx.sender())
            })
            .ok_or(HIDDEN)?;
        let duty = ctx
            .db
            .formal_obligation()
            .id()
            .find(row.obligation_id)
            .filter(|d| d.organization_id == organization_id && d.company_id == company_id)
            .ok_or(HIDDEN)?;
        let snapshot: Occurrence = serde_json::from_str(&row.snapshot_json).map_err(|_| HIDDEN)?;
        if snapshot.key != key(scope, &row)
            || snapshot.revision != row.revision
            || snapshot.owner != row.owner.to_be_byte_array()
            || snapshot.reviewer != row.reviewer.to_be_byte_array()
            || snapshot.created_by != row.created_by.to_be_byte_array()
        {
            return Err(HIDDEN.into());
        }
        if duty.tax_deadline_id.is_some() {
            check_permission(ctx, organization_id, "tax_deadline", "read")?;
            if snapshot.state == State::Cancelled && prior.is_none() {
                return Err("This migration was reversed. Start a fresh import.".into());
            }
        }
        (duty, row, Some(snapshot))
    };
    let eligible_assignment = match &input.action {
        Action::Create {
            owner, reviewer, ..
        }
        | Action::Assign { owner, reviewer } => {
            participant(ctx, scope, *owner, "write")?;
            participant(ctx, scope, *reviewer, "write")?;
            Some((*owner, *reviewer))
        }
        _ => None,
    };
    let mut current_proof = None;
    if let Some(snapshot) = current.as_ref() {
        if let Some(pin) = snapshot.proof {
            let live = proof(ctx, scope, snapshot.owner, pin.document_id, pin.version_id)?;
            if live != pin {
                return Err(HIDDEN.into());
            }
            current_proof = Some(live);
        }
    }
    if let Action::Attach {
        document_id,
        version_id,
    } = &input.action
    {
        if ctx.sender() != row.owner {
            return Err(HIDDEN.into());
        }
        current_proof = Some(proof(ctx, scope, actor, *document_id, *version_id)?);
    }
    if let Action::Extend {
        document_id,
        version_id,
        ..
    } = &input.action
    {
        if duty.tax_deadline_id.is_some() {
            return Err("Use the linked Accounting deadline".into());
        }
        proof(ctx, scope, actor, *document_id, *version_id)?;
    }
    let auth = Authority {
        scope,
        actor,
        can_manage: matches!(permission, "admin" | "create"),
        can_prepare: permission == "write",
        can_verify: permission == "write",
        eligible_assignment,
        current_proof,
        now_micros: ctx.timestamp.to_micros_since_unix_epoch(),
    };
    let command = Command {
        key: key(scope, &row),
        action: input.action,
        request_id,
        expected_revision,
    };
    let decision =
        decide(&auth, current.as_ref(), prior.as_ref(), command).map_err(|e| match e {
            Rejection::StaleRevision | Rejection::RequestConflict => {
                "Conflict: reload the duty before retrying"
            }
            Rejection::Unavailable => HIDDEN,
            Rejection::ProofRequired => "Current proof required",
            _ => "Invalid formality transition",
        })?;
    let Decision::Append(receipt) = decision else {
        return Ok(());
    };
    let outcome = &receipt.outcome;
    row.revision = outcome.revision;
    row.owner = Identity::from_be_byte_array(outcome.owner);
    row.reviewer = Identity::from_be_byte_array(outcome.reviewer);
    row.updated_at = ctx.timestamp;
    row.snapshot_json = serde_json::to_string(outcome).map_err(|_| HIDDEN)?;
    let saved = ctx.db.formal_occurrence().id().update(row);
    changes.push(RowChange::upsert_stdb_row(
        "formal_occurrence",
        json!({"id":saved.id}),
        &saved,
    )?);
    let event = ctx.db.formal_receipt().insert(FormalReceipt {
        id: 0,
        organization_id,
        company_id,
        occurrence_id: saved.id,
        request_key,
        request_hash,
        actor: ctx.sender(),
        revision: saved.revision,
        created_at: ctx.timestamp,
        receipt_json: serde_json::to_string(&receipt).map_err(|_| HIDDEN)?,
    });
    changes.push(RowChange::upsert_stdb_row(
        "formal_receipt",
        json!({"id":event.id}),
        &event,
    )?);
    schedule::sync_case(ctx, &receipt, &mut changes)?;
    if let Some(deadline) = accounting::project(ctx, scope, &duty, outcome.state, creating)? {
        changes.push(RowChange::upsert_stdb_row(
            "tax_deadline",
            json!({"id":deadline.id}),
            &deadline,
        )?);
    }
    // Never put titles, reasons, owner identities or proof pointers on the public audit.
    let captured = capture_business_change(
        ctx,
        BusinessChangeInput {
            organization_id,
            company_id,
            resource: "formal_occurrence",
            record_id: saved.id,
            subject_resource: "formal_occurrence",
            subject_record_id: saved.id,
            operation: "change_formality",
            audit_action: if creating { "CREATE" } else { "UPDATE" },
            before: json!({
                "revision": expected_revision.to_string(),
                "state": current.map(|c| format!("{:?}", c.state))
            }),
            after: json!({
                "revision": saved.revision.to_string(),
                "state": format!("{:?}", outcome.state)
            }),
            summary_only_changed_fields: vec![],
        },
    )?
    .ok_or(HIDDEN)?;
    let evidence = captured.change.ok_or(HIDDEN)?;
    changes.push(RowChange::upsert_stdb_row(
        "business_change",
        json!({"id":evidence.id}),
        &evidence,
    )?);
    changes.push(RowChange::upsert_stdb_row(
        "audit_log",
        json!({"id":captured.audit.id}),
        &captured.audit,
    )?);
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.change_formality".into(),
            correlation_id: format!("formality:{}", event.id),
            changes,
        },
    )?;
    Ok(())
}

fn key(scope: Scope, row: &FormalOccurrence) -> OccurrenceKey {
    OccurrenceKey {
        scope,
        obligation_id: row.obligation_id,
        occurrence_id: row.id,
    }
}

mod access;
mod accounting;
use crate::{
    core::{
        business_changes::{capture_business_change, BusinessChangeInput},
        permissions::FieldPermissionAction,
        persistence::{record_organization_commit, OrganizationCommitInput, RowChange},
    },
    documents::knowledge_guides::require_company_membership,
    helpers::check_permission,
};
use access::{fields, participant, proof, HIDDEN};
use lumiere_policy_core::formalities::{
    decide, Action, Authority, Command, Decision, Occurrence, OccurrenceKey, Receipt, Rejection,
    Scope, State,
};
use serde_json::json;
use sha2::{Digest, Sha256};
use spacetimedb::Table;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    action: Action,
    kind: Option<String>,
    migration: Option<accounting::Migration>,
}
pub(crate) mod schedule;
