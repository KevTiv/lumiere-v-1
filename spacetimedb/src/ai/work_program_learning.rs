//! Immutable procedural-memory bindings to the canonical reviewed knowledge owner.
//!
//! This is not another approval, evidence or execution engine. A recipe only
//! names an already approved procedure and multiple verified decision cases.
//! Retrieval rechecks the original reviews, dependencies and case/run state.
//! No caller supplies a review status, reviewer identity or executable content.

use std::collections::BTreeMap;

use sha2::{Digest, Sha256};
use spacetimedb::{
    procedure, reducer, Identity, ProcedureContext, ReducerContext, SpacetimeType, Table, Timestamp,
};

use crate::ai::decision_precedent::ai_decision_case;
use crate::ai::evidence_dependency::{require_dependencies_usable, DependentKind};
use crate::ai::knowledge_entry::{
    ai_knowledge_entry_version, ai_knowledge_review, load_entry, load_version,
    require_entry_scope_access, required_review_kinds, reviewer_is_independent,
    AiKnowledgeEntryVersion, AiKnowledgeReview, STATE_APPROVED,
};
use crate::ai::skills::{ai_agent_run, ai_skill};
use crate::ai::work_programs::{
    ai_work_program_version, validate_program_pins, AiWorkProgramVersion,
};
use crate::core::audit::{audit_log, AuditLog};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::helpers::check_permission;
use crate::workflow::authorization::require_workflow_company_access;

const MAX_RECIPE_HISTORY: usize = 256;

/// A version is immutable; author a new binding when procedure or pins change.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = ai_work_program_recipe,
    index(accessor = ai_work_program_recipe_by_org, btree(columns = [organization_id])),
    index(accessor = ai_work_program_recipe_by_knowledge, btree(columns = [knowledge_version_id]))
)]
pub struct AiWorkProgramRecipe {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[unique]
    pub request_key: String,
    pub organization_id: u64,
    pub company_id: u64,
    pub program_ref: String,
    pub graph_hash: String,
    pub application_contract: String,
    pub knowledge_version_id: u64,
    pub knowledge_review_epoch: u32,
    pub source_case_ids: Vec<u64>,
    pub payload_hash: String,
    pub created_by: Identity,
    pub created_at: Timestamp,
}

/// Revocation is append-only, and cannot be undone by replaying registration.
#[derive(Clone)]
#[spacetimedb::table(
    accessor = ai_work_program_recipe_revocation,
    index(accessor = ai_work_program_recipe_revocation_by_org, btree(columns = [organization_id]))
)]
pub struct AiWorkProgramRecipeRevocation {
    #[primary_key]
    pub recipe_id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub reason: String,
    pub revoked_by: Identity,
    pub revoked_at: Timestamp,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct RegisterAiWorkProgramRecipeParams {
    pub idempotency_key: String,
    pub program_ref: String,
    pub graph_hash: String,
    pub application_contract: String,
    pub knowledge_version_id: u64,
    /// Canonical ascending IDs; at least two independently observed cases.
    pub source_case_ids: Vec<u64>,
}

#[reducer]
pub fn register_ai_work_program_recipe(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: RegisterAiWorkProgramRecipeParams,
) -> Result<(), String> {
    require_scope(ctx, organization_id, company_id, "write")?;
    check_permission(ctx, organization_id, "ai_knowledge_review", "update")?;
    validate_registration(&params)?;
    let version = require_current_procedure(
        ctx,
        organization_id,
        company_id,
        params.knowledge_version_id,
        None,
        ctx.sender(),
    )?;
    require_cases(
        ctx,
        organization_id,
        company_id,
        &params.program_ref,
        &params.source_case_ids,
        None,
    )?;
    let request_key = format!(
        "{organization_id}:{company_id}:{}:{}",
        ctx.sender().to_hex(),
        params.idempotency_key
    );
    let payload_hash = format!("{:x}", Sha256::digest(serde_json::to_vec(&serde_json::json!({
        "programRef": params.program_ref, "graphHash": params.graph_hash, "applicationContract": params.application_contract,
        "knowledgeVersionId": params.knowledge_version_id,
        "knowledgeReviewEpoch": version.review_epoch, "sourceCaseIds": params.source_case_ids,
    })).map_err(|e| e.to_string())?));
    if let Some(existing) = ctx
        .db
        .ai_work_program_recipe()
        .request_key()
        .find(&request_key)
    {
        return if existing.payload_hash == payload_hash {
            Ok(())
        } else {
            Err("recipe request key conflicts with the existing payload".into())
        };
    }
    let row = ctx.db.ai_work_program_recipe().insert(AiWorkProgramRecipe {
        id: 0,
        request_key: request_key.clone(),
        organization_id,
        company_id,
        program_ref: params.program_ref,
        graph_hash: params.graph_hash,
        application_contract: params.application_contract,
        knowledge_version_id: params.knowledge_version_id,
        knowledge_review_epoch: version.review_epoch,
        source_case_ids: params.source_case_ids,
        payload_hash,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });
    let changes = audited_changes(
        ctx,
        organization_id,
        company_id,
        "ai_work_program_recipe",
        row.id,
        RowChange::upsert_stdb_row(
            "ai_work_program_recipe",
            serde_json::json!({"id": row.id}),
            &row,
        )?,
    )?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.register_ai_work_program_recipe".to_string(),
            correlation_id: request_key,
            changes,
        },
    )?;
    Ok(())
}

#[reducer]
pub fn revoke_ai_work_program_recipe(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    recipe_id: u64,
    reason: String,
) -> Result<(), String> {
    require_scope(ctx, organization_id, company_id, "write")?;
    bounded("reason", &reason, 2_000)?;
    let recipe = ctx
        .db
        .ai_work_program_recipe()
        .id()
        .find(&recipe_id)
        .ok_or("recipe not found")?;
    if recipe.organization_id != organization_id || recipe.company_id != company_id {
        return Err("recipe is outside requested scope".into());
    }
    let version = load_version(
        ctx,
        organization_id,
        company_id,
        recipe.knowledge_version_id,
    )?;
    let entry = load_entry(ctx, organization_id, company_id, version.entry_id)?;
    require_entry_scope_access(ctx, &entry, ctx.sender())?;
    if let Some(existing) = ctx
        .db
        .ai_work_program_recipe_revocation()
        .recipe_id()
        .find(&recipe_id)
    {
        return if existing.revoked_by == ctx.sender() && existing.reason == reason {
            Ok(())
        } else {
            Err("recipe is already revoked by another request".into())
        };
    }
    let row = ctx
        .db
        .ai_work_program_recipe_revocation()
        .insert(AiWorkProgramRecipeRevocation {
            recipe_id,
            organization_id,
            company_id,
            reason,
            revoked_by: ctx.sender(),
            revoked_at: ctx.timestamp,
        });
    let changes = audited_changes(
        ctx,
        organization_id,
        company_id,
        "ai_work_program_recipe_revocation",
        recipe_id,
        RowChange::upsert_stdb_row(
            "ai_work_program_recipe_revocation",
            serde_json::json!({"recipe_id": recipe_id}),
            &row,
        )?,
    )?;
    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.revoke_ai_work_program_recipe".to_string(),
            correlation_id: format!("recipe:{recipe_id}"),
            changes,
        },
    )?;
    Ok(())
}

/// Evaluate one recipe for the caller's saved draft without disclosing case or
/// procedure content. All scope, pin and review checks use the same transaction.
#[procedure]
pub fn evaluate_ai_work_program_recipe(
    ctx: &mut ProcedureContext,
    organization_id: u64,
    company_id: u64,
    recipe_id: u64,
    program_version_id: u64,
    program_ref: String,
) -> Option<u64> {
    ctx.try_with_tx(|tx| {
        retrieve_work_program_recipe(
            tx,
            organization_id,
            company_id,
            recipe_id,
            program_version_id,
            &program_ref,
        )
    })
    .ok()
}

fn retrieve_work_program_recipe(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    recipe_id: u64,
    program_version_id: u64,
    program_ref: &str,
) -> Result<u64, String> {
    require_scope(ctx, organization_id, company_id, "retrieve")?;
    // Saved versions belong to the authoring surface and can be private.
    check_permission(ctx, organization_id, "ai_work_program", "write")?;
    bounded("program_ref", program_ref, 160)?;
    let program = ctx
        .db
        .ai_work_program_version()
        .id()
        .find(&program_version_id)
        .ok_or("work program version not found")?;
    let recipe = ctx
        .db
        .ai_work_program_recipe()
        .id()
        .find(&recipe_id)
        .ok_or("recipe not found")?;
    let revoked = ctx
        .db
        .ai_work_program_recipe_revocation()
        .recipe_id()
        .find(&recipe_id)
        .is_some();
    if !matches_program(
        &recipe,
        &program,
        organization_id,
        company_id,
        ctx.sender(),
        program_ref,
        revoked,
    ) {
        return Err("recipe is unavailable for this program".into());
    }
    require_cases(
        ctx,
        organization_id,
        company_id,
        &recipe.program_ref,
        &recipe.source_case_ids,
        Some(&program.reviewed_skill_key),
    )?;
    require_current_procedure(
        ctx,
        organization_id,
        company_id,
        recipe.knowledge_version_id,
        Some(recipe.knowledge_review_epoch),
        recipe.created_by,
    )
    .map(|version| version.id)
}

fn matches_program(
    recipe: &AiWorkProgramRecipe,
    program: &AiWorkProgramVersion,
    org: u64,
    company: u64,
    caller: Identity,
    program_ref: &str,
    revoked: bool,
) -> bool {
    !revoked
        && recipe.organization_id == org
        && recipe.company_id == company
        && program.organization_id == org
        && program.company_id == company
        && program.owner_identity == caller
        && recipe.program_ref == program_ref
        && recipe.graph_hash == program.graph_hash
        && recipe.application_contract == program.application_contract
        && validate_program_pins(&recipe.graph_hash, &recipe.application_contract).is_ok()
}

fn require_scope(ctx: &ReducerContext, org: u64, company: u64, action: &str) -> Result<(), String> {
    check_permission(ctx, org, "ai_knowledge_entry", action)?;
    check_permission(ctx, org, "ai_agent_run", "read")?;
    if require_workflow_company_access(ctx, org, company, ctx.sender())? {
        return Err("recipe access requires current company membership".into());
    }
    Ok(())
}

fn require_current_procedure(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    version_id: u64,
    epoch: Option<u32>,
    recipe_reviewer: Identity,
) -> Result<AiKnowledgeEntryVersion, String> {
    let version = load_version(ctx, org, company, version_id)?;
    let entry = load_entry(ctx, org, company, version.entry_id)?;
    require_entry_scope_access(ctx, &entry, ctx.sender())?;
    if entry.kind != "procedure"
        || version.review_state != STATE_APPROVED
        || epoch.is_some_and(|e| e != version.review_epoch)
    {
        return Err("recipe requires the current approved procedure review epoch".into());
    }
    // Refuse an over-budget history instead of approving from a truncated prefix.
    let another_current_or_over_limit = ctx
        .db
        .ai_knowledge_entry_version()
        .ai_knowledge_entry_version_by_entry()
        .filter(&entry.id)
        .take(MAX_RECIPE_HISTORY + 1)
        .enumerate()
        .any(|(i, v)| {
            i == MAX_RECIPE_HISTORY || (v.id != version.id && v.version >= version.version)
        });
    if another_current_or_over_limit {
        return Err("recipe procedure is superseded, ambiguous or exceeds bounded history".into());
    }
    require_dependencies_usable(ctx, org, DependentKind::KnowledgeVersion, version.id)?;
    let reviews = ctx
        .db
        .ai_knowledge_review()
        .ai_knowledge_review_by_version()
        .filter(&version.id);
    require_current_reviews(
        reviews,
        org,
        company,
        version.review_epoch,
        entry.owner_uid,
        version.create_uid,
        recipe_reviewer,
    )?;
    Ok(version)
}

fn require_current_reviews(
    reviews: impl Iterator<Item = AiKnowledgeReview>,
    org: u64,
    company: u64,
    epoch: u32,
    owner: Identity,
    proposer: Identity,
    recipe_reviewer: Identity,
) -> Result<(), String> {
    let mut current = BTreeMap::new();
    for (i, review) in reviews.take(MAX_RECIPE_HISTORY + 1).enumerate() {
        if i == MAX_RECIPE_HISTORY {
            return Err("recipe review history exceeds bounded reader".into());
        }
        if review.review_epoch != epoch {
            continue;
        }
        if current
            .get(&review.review_kind)
            .is_none_or(|r: &AiKnowledgeReview| r.id < review.id)
        {
            current.insert(review.review_kind.clone(), review);
        }
    }
    let mut recipe_reviewer_accepted = false;
    for kind in required_review_kinds("procedure") {
        let review = current
            .get(*kind)
            .ok_or("recipe procedure has missing current review")?;
        if review.organization_id != org
            || review.company_id != company
            || review.outcome != "accepted"
            || !reviewer_is_independent(review.reviewer_uid, owner, proposer)
        {
            return Err("recipe procedure lacks independent accepted reviews".into());
        }
        recipe_reviewer_accepted |= review.reviewer_uid == recipe_reviewer;
    }
    if recipe_reviewer_accepted {
        Ok(())
    } else {
        Err(
            "the recipe binding requires one of the procedure's current independent reviewers"
                .into(),
        )
    }
}

fn require_cases(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    program_ref: &str,
    ids: &[u64],
    reviewed_skill_key: Option<&str>,
) -> Result<(), String> {
    validate_source_cases(ids)?;
    let mut runs = std::collections::BTreeSet::new();
    for id in ids {
        let case = ctx
            .db
            .ai_decision_case()
            .id()
            .find(id)
            .ok_or("recipe source case not found")?;
        if case.organization_id != org
            || case.company_id != company
            || case.program_ref != program_ref
            || case.status != "approved"
            || case.verification_status.as_deref() != Some("verified")
            || case.outcome_status != "success"
        {
            return Err(
                "recipe requires currently approved verified successful same-scope cases".into(),
            );
        }
        let run = ctx
            .db
            .ai_agent_run()
            .id()
            .find(&case.run_id)
            .ok_or("recipe source run not found")?;
        if run.organization_id != org || run.company_id != company || run.status != "completed" {
            return Err("recipe source run is not completed in scope".into());
        }
        if let Some(key) = reviewed_skill_key {
            let skill = ctx
                .db
                .ai_skill()
                .id()
                .find(&run.skill_id)
                .ok_or("source skill not found")?;
            if skill.skill_key != key
                || (skill.organization_id != 0 && skill.organization_id != org)
            {
                return Err("recipe source run uses a different reviewed skill".into());
            }
        }
        runs.insert(run.id);
    }
    if runs.len() < 2 {
        return Err(
            "recipe requires observations from at least two distinct completed runs".into(),
        );
    }
    Ok(())
}

fn validate_registration(params: &RegisterAiWorkProgramRecipeParams) -> Result<(), String> {
    bounded("idempotency_key", &params.idempotency_key, 160)?;
    bounded("program_ref", &params.program_ref, 160)?;
    validate_program_pins(&params.graph_hash, &params.application_contract)?;
    if params.knowledge_version_id == 0 {
        return Err("knowledge_version_id must be positive".into());
    }
    validate_source_cases(&params.source_case_ids)
}

fn validate_source_cases(ids: &[u64]) -> Result<(), String> {
    if !(2..=16).contains(&ids.len()) || ids[0] == 0 || ids.windows(2).any(|p| p[0] >= p[1]) {
        return Err("recipe requires two to sixteen unique ascending positive source cases".into());
    }
    Ok(())
}

fn bounded(name: &str, value: &str, max: usize) -> Result<(), String> {
    if value.is_empty()
        || value.len() > max
        || value.trim() != value
        || value.chars().any(char::is_control)
    {
        return Err(format!("{name} is empty, oversized or noncanonical"));
    }
    Ok(())
}

fn audited_changes(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    table: &str,
    id: u64,
    change: RowChange,
) -> Result<Vec<RowChange>, String> {
    let audit = ctx.db.audit_log().insert(AuditLog {
        id: 0,
        organization_id: org,
        company_id: Some(company),
        table_name: table.into(),
        record_id: id,
        action: "CREATE".into(),
        old_values: None,
        new_values: None,
        changed_fields: vec![],
        user_identity: ctx.sender(),
        session_id: ctx.connection_id().map(|c| c.to_u128() as u64),
        ip_address: None,
        user_agent: None,
        timestamp: ctx.timestamp,
        metadata: Some("non-executable procedural memory binding".into()),
    });
    Ok(vec![
        change,
        RowChange::upsert_stdb_row("audit_log", serde_json::json!({"id": audit.id}), &audit)?,
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    fn params() -> RegisterAiWorkProgramRecipeParams {
        RegisterAiWorkProgramRecipeParams {
            idempotency_key: "recipe-1".into(),
            program_ref: "skill:report_analysis@1".into(),
            graph_hash: "a".repeat(64),
            application_contract: "v0.3.163".into(),
            knowledge_version_id: 1,
            source_case_ids: vec![1, 2],
        }
    }
    #[test]
    fn recipe_cannot_graduate_from_a_single_case_or_duplicate_lineage() {
        let mut p = params();
        assert!(validate_registration(&p).is_ok());
        p.source_case_ids = vec![1];
        assert!(validate_registration(&p).is_err());
        p.source_case_ids = vec![1, 1];
        assert!(validate_registration(&p).is_err());
        p.source_case_ids = vec![0, 1];
        assert!(validate_registration(&p).is_err());
    }
    #[test]
    fn recipe_requires_exact_bounded_program_pins() {
        let mut p = params();
        p.graph_hash = "A".repeat(64);
        assert!(validate_registration(&p).is_err());
        p.graph_hash = "a".repeat(64);
        p.application_contract = "  v0.3.163".into();
        assert!(validate_registration(&p).is_err());
        p.application_contract = "x".repeat(161);
        assert!(validate_registration(&p).is_err());
        p.application_contract = "latest".into();
        assert!(validate_registration(&p).is_err());
    }

    #[test]
    fn a_binding_only_matches_the_callers_saved_version_and_current_revocation_state() {
        let p = params();
        let owner = Identity::from_byte_array([1; 32]);
        let now = Timestamp::from_micros_since_unix_epoch(1);
        let recipe = AiWorkProgramRecipe {
            id: 1,
            request_key: p.idempotency_key,
            organization_id: 8,
            company_id: 9,
            program_ref: p.program_ref.clone(),
            graph_hash: p.graph_hash.clone(),
            application_contract: p.application_contract.clone(),
            knowledge_version_id: 20,
            knowledge_review_epoch: 3,
            source_case_ids: p.source_case_ids,
            payload_hash: "e".repeat(64),
            created_by: owner,
            created_at: now,
        };
        let mut program = AiWorkProgramVersion {
            id: 2,
            request_key: "draft".into(),
            request_hash: "d".repeat(64),
            organization_id: 8,
            company_id: 9,
            owner_identity: owner,
            program_id: 11,
            revision: 1,
            manifest_json: "{}".into(),
            manifest_hash: "c".repeat(64),
            graph_hash: p.graph_hash,
            application_contract: p.application_contract,
            reviewed_skill_key: "report_analysis".into(),
            created_at: now,
        };
        let matches = |program: &AiWorkProgramVersion| {
            matches_program(&recipe, program, 8, 9, owner, &p.program_ref, false)
        };
        assert!(matches(&program));
        assert!(!matches_program(
            &recipe,
            &program,
            8,
            9,
            owner,
            &p.program_ref,
            true
        ));
        assert!(!matches_program(
            &recipe,
            &program,
            7,
            9,
            owner,
            &p.program_ref,
            false
        ));
        assert!(!matches_program(
            &recipe, &program, 8, 9, owner, "other@2", false
        ));
        assert!(!matches(&AiWorkProgramVersion {
            company_id: 4,
            ..program.clone()
        }));
        assert!(!matches(&AiWorkProgramVersion {
            owner_identity: Identity::from_byte_array([2; 32]),
            ..program.clone()
        }));
        assert!(!matches(&AiWorkProgramVersion {
            graph_hash: "b".repeat(64),
            ..program.clone()
        }));
        program.application_contract = "v0.3.164".into();
        assert!(!matches(&program));
    }

    #[test]
    fn only_latest_accepted_independent_reviews_in_the_current_epoch_qualify() {
        let owner = Identity::from_byte_array([1; 32]);
        let proposer = Identity::from_byte_array([2; 32]);
        let reviews: Vec<_> = required_review_kinds("procedure")
            .iter()
            .enumerate()
            .map(|(i, kind)| AiKnowledgeReview {
                id: i as u64 + 1,
                organization_id: 8,
                company_id: 9,
                version_id: 20,
                review_kind: (*kind).into(),
                outcome: "accepted".into(),
                review_epoch: 3,
                note: None,
                reviewer_uid: Identity::from_byte_array([3; 32]),
                create_date: Timestamp::from_micros_since_unix_epoch(1),
            })
            .collect();
        let reviewer = reviews[0].reviewer_uid;
        let accepted = |rows: Vec<AiKnowledgeReview>| {
            require_current_reviews(rows.into_iter(), 8, 9, 3, owner, proposer, reviewer).is_ok()
        };
        assert!(accepted(reviews.clone()));
        for outsider in [owner, proposer, Identity::from_byte_array([4; 32])] {
            assert!(require_current_reviews(
                reviews.iter().cloned(),
                8,
                9,
                3,
                owner,
                proposer,
                outsider
            )
            .is_err());
        }
        assert!(!accepted(reviews[1..].to_vec()));
        let mut replacement = reviews[0].clone();
        replacement.id = 41;
        // Supply the latest row first to exercise independence from index iteration order.
        let with_replacement = |row| {
            std::iter::once(row)
                .chain(reviews.iter().cloned())
                .collect()
        };
        replacement.outcome = "rejected".into();
        replacement.review_epoch = 2;
        assert!(accepted(with_replacement(replacement.clone())));
        replacement.review_epoch = 3;
        assert!(!accepted(with_replacement(replacement.clone())));
        replacement.outcome = "accepted".into();
        for author in [owner, proposer] {
            replacement.reviewer_uid = author;
            assert!(!accepted(with_replacement(replacement.clone())));
        }
        replacement.reviewer_uid = reviews[0].reviewer_uid;
        replacement.company_id = 10;
        assert!(!accepted(with_replacement(replacement)));
        assert!(!accepted(
            reviews
                .iter()
                .cloned()
                .cycle()
                .take(MAX_RECIPE_HISTORY + 1)
                .collect()
        ));
    }
}
