use anyhow::{Context, Result};
use serde_json::Value;
use std::sync::Arc;
use uuid::Uuid;

use super::super::{
    agent_loop_adapters::AuthorizedLoopTools,
    answer_gate::{
        DecisionClaimCoverageChecker, EvidenceBackedVerificationService,
        EvidenceGatedAnswerAdmission, GatePolicy, GateScope, StdbPassageCatalog,
    },
    decision_graph::DecisionNode,
    decision_type::StdbDecisionTypeRegistry,
    evidence_inspector::{ActorIdentity, Viewer},
    evidence_recorder::{RecordingAnswerAdmission, RunEvidenceScope, StdbEvidenceRecorder},
    governed_program::{
        graph_requests_generated_capabilities, BuiltinComputeService, GovernedProgramContext,
        GovernedProgramExecutor, StdbIntelligenceEventRecorder, StdbProgramCheckpointStore,
    },
    governed_programs::governed_program_for_skill,
    governed_services::{
        GovernedCapabilityService, PolicyBackedCapabilityAdmission, StdbApprovalCoordinator,
        StdbExecutionRecovery, ToolsBackedCapabilityExecutor,
    },
    graduation::{
        production_deterministic_candidates, GovernedDecisionResolver,
        StdbAuthorityRollbackRecorder, StdbDecisionResolutionPolicy, StdbDriftMonitor,
        StdbModelShadowRecorder,
    },
    intelligence::EvidenceRef,
    intelligence_router::{
        ConfiguredIntelligenceRouter, NoopShadowDecisionRecorder, RoutedDecisionProvider,
        RoutedGenerationProvider, RoutedReasoningProvider, StdbShadowDecisionRecorder,
    },
    invocation_policy::ReviewedInvocationPolicy,
    knowledge_context::{compile_knowledge_context, knowledge_entry_keys, merge_into_inputs},
    model_configuration::{
        IntelligenceRole, IntelligenceRouteResolver, StdbModelConfigurationStore,
    },
    precedent::StdbPrecedentStore,
    probabilistic::StdbCalibrationProfileStore,
    reviewed_claims::StdbReviewedClaimResolver,
    security_envelope::{ExecutionEnvelopeAuthority, ExecutionRestrictions, TrustedExecutionScope},
    skill_access::ActorSkillAccess,
    skill_loader::skill_agent_id,
    spend_admission::StdbSpendLedger,
};
use super::{
    admitted_finalize::{finalize_admitted_program, handle_admitted_execution_error},
    helpers::{
        build_web_search_query, extract_query, governed_objective, required_applicability,
        validate_governed_runtime_configuration, validate_resume_identity,
    },
    types::{
        verify_current_execution_authority, AdmittedRunRequest, EnvelopeCapabilityAdmission,
        RunSkillResponse, EXECUTION_ENVELOPE_TTL_SECONDS,
    },
};
use crate::{
    ai_agent::{ensure_allowed_action, ensure_model_allowed, ensure_within_budget, resolve_agent},
    harness::{
        data_scope_resolver::ResourceRegistry,
        policy_engine::{ExecutionMetadata, ExecutionPlan, PolicyEngine, PolicyExecutionRequest},
        release_registry::load_builtin_execution_manifest,
        skill_registry::SkillRegistry,
        ActorCredentials,
    },
    orchestrator::skill_loader::{
        create_run, intelligence_policy_ref, load_run_key, load_skill, resume_run, GovernedRunRef,
        LoadedSkill,
    },
    state::AppState,
    tools::{
        generated_read::{resolve_actor_grants_for_actor, GeneratedReadTools},
        registry::ToolRegistry,
        types::ToolContext,
    },
};

// Admission proves the interactive actor through api-server. Native run writes
// use the dedicated runtime writer, as do checkpoints, trace and settlement.
// A WorkOS access token is not the actor's native SpacetimeDB credential.
pub(super) async fn create_new_admitted_run(
    writer: &stdb_client::StdbClient,
    req: &AdmittedRunRequest,
    skill: &LoadedSkill,
    agent_id: u64,
    run_key: &str,
    inputs_json: &str,
    actor: &ActorCredentials,
) -> Result<GovernedRunRef> {
    create_run(
        writer,
        req.org_id,
        req.company_id,
        skill,
        agent_id,
        req.team_member_id,
        run_key,
        inputs_json,
        &actor.identity_hex,
    )
    .await
}

/// Execute a skill run through the full H5b admission stack.
///
/// Requires `AppState::spend_read_stdb` to be present; returns an error when
/// the state was started without spend-read support.
pub async fn run_skill_admitted(
    state: &AppState,
    req: AdmittedRunRequest,
) -> Result<RunSkillResponse> {
    if req.org_id == 0 {
        anyhow::bail!("org_id is required");
    }
    if req.company_id == 0 {
        anyhow::bail!("company_id is required");
    }
    let skill_key = req.skill_key.trim().to_string();
    if skill_key.is_empty() {
        anyhow::bail!("skill_key is required");
    }
    let correlation_id = req.correlation_id.trim().to_string();
    if correlation_id.is_empty() {
        anyhow::bail!("correlation_id is required");
    }
    let governed_catalog = governed_program_for_skill(&skill_key);
    // The admitted harness boundary is governed-only. Falling through to the
    // legacy direct-execution loop would let provider tool calls regain
    // execution authority outside the typed DecisionGraph runtime.
    if governed_catalog.is_none() {
        anyhow::bail!(
            "skill '{skill_key}' has no governed program; direct-execution admitted runs are disabled"
        );
    }
    let reviewed_calls = if req.reviewed_calls.is_empty() {
        governed_catalog
            .as_ref()
            .map(|entry| entry.reviewed_calls.clone())
            .context("governed program must declare reviewed calls")?
    } else {
        req.reviewed_calls.clone()
    };

    // H5b: a paired read ledger is required for spend admission.
    let spend_reader = state
        .spend_read_stdb
        .as_deref()
        .context("spend_read_stdb is required for admitted runs (H5b)")?;

    let actor = req
        .stdb_token
        .as_ref()
        .zip(req.triggered_by_hex.as_ref())
        .and_then(|(token, identity)| ActorCredentials::new(token.clone(), identity.clone()).ok())
        .context("admitted runs require authenticated actor credentials")?;
    let actor_skill_access = ActorSkillAccess::new(
        state,
        req.org_id,
        req.company_id,
        &actor.stdb_token,
        &actor.identity_hex,
    )?;
    actor_skill_access.require(&skill_key).await?;
    let stdb = req
        .stdb_token
        .as_ref()
        .filter(|t| !t.trim().is_empty())
        .map(|token| state.stdb.with_token(token.clone()))
        .unwrap_or_else(|| state.stdb.as_ref().clone());

    let skill = load_skill(&stdb, req.org_id, req.company_id, &skill_key).await?;
    if !skill.enabled {
        anyhow::bail!("skill '{skill_key}' is disabled for this company");
    }
    if skill.id == 0 {
        anyhow::bail!(
            "governed skill '{skill_key}' must be provisioned before execution so its run can be persisted"
        );
    }

    let agent = resolve_agent(
        &stdb,
        req.org_id,
        skill_agent_id(&skill.config_json, req.agent_id, req.team_member_id)?,
        req.team_member_id,
        state.config.ollama_supports_tool_calling,
    )
    .await?;
    ensure_allowed_action(&agent, "skill_run")?;
    ensure_model_allowed(&agent)?;
    ensure_within_budget(&agent)?;

    // Resolve every envelope prerequisite before creating or resuming a run.
    // Authorization/configuration failure must not leave a new running row.
    let envelope_key = state
        .config
        .ai_execution_envelope_key
        .as_deref()
        .context("AI_EXECUTION_ENVELOPE_KEY is required for admitted runs")?;
    let envelope_authority = ExecutionEnvelopeAuthority::new(envelope_key.as_bytes())?;
    let admission_snapshot =
        resolve_actor_grants_for_actor(state, req.org_id, req.company_id, &actor).await?;
    let execution_scope = TrustedExecutionScope::new(
        actor.identity_hex.clone(),
        req.org_id,
        req.company_id,
        reviewed_calls.iter().map(|call| call.capability),
        // Processor/residency policy is not yet canonical in the gateway.
        // Empty restrictions grant no additional target authority; later
        // processor/runtime selection must derive a non-widening child.
        ExecutionRestrictions::default(),
    )?;
    let envelope_issued_at = chrono::Utc::now().timestamp();
    let execution_envelope = envelope_authority.issue_root(
        execution_scope,
        admission_snapshot.authorization_generation,
        envelope_issued_at,
        envelope_issued_at.saturating_add(EXECUTION_ENVELOPE_TTL_SECONDS),
    )?;

    // Complete immutable manifest/policy admission before persisting a new
    // run. Invalid reviewed calls must fail without creating runtime state.
    let manifest = load_builtin_execution_manifest(
        &stdb,
        req.org_id,
        req.company_id,
        &skill_key,
        req.skill_version,
    )
    .await
    .map_err(|message| anyhow::anyhow!(message))?;
    let max_steps = req
        .max_steps
        .unwrap_or(manifest.limits.max_steps)
        .min(manifest.limits.max_steps);
    let plan = ExecutionPlan {
        named_resources: manifest.named_resources.clone(),
        tool_calls: reviewed_calls.clone(),
        steps: max_steps,
        expected_rows: 0,
        output_type: manifest.output_type.clone(),
    };
    let base = PolicyExecutionRequest {
        skill: manifest.skill.clone(),
        organization_id: req.org_id,
        company_id: req.company_id,
        correlation_id,
        metadata: ExecutionMetadata::default(),
        input: req.inputs.clone(),
        plan,
    };
    let engine = PolicyEngine::new(
        SkillRegistry::exact(manifest.clone()),
        ResourceRegistry::built_in(),
    );
    let policy = ReviewedInvocationPolicy::new(engine, base, reviewed_calls.clone())?;

    let inputs_json = serde_json::to_string(&req.inputs).context("serialize inputs")?;
    let is_resume = req.resume_run_id.is_some();
    let (run_id, run_key) = if let Some(resume_run_id) = req.resume_run_id {
        validate_resume_identity(
            &stdb,
            req.org_id,
            req.company_id,
            resume_run_id,
            skill.id,
            agent.agent_id,
            &inputs_json,
        )
        .await?;
        let run_key = load_run_key(&stdb, req.org_id, req.company_id, resume_run_id).await?;
        (resume_run_id, run_key)
    } else {
        let run_key = Uuid::new_v4().to_string();
        if skill.id > 0 {
            let run = create_new_admitted_run(
                state.stdb.as_ref(),
                &req,
                &skill,
                agent.agent_id,
                &run_key,
                &inputs_json,
                &actor,
            )
            .await?;
            (run.run_id, run.run_key)
        } else {
            (0, run_key)
        }
    };

    let ledger = StdbSpendLedger {
        writer: &state.stdb,
        reader: spend_reader,
    };
    let registry = ToolRegistry::new();
    let view = registry.authorized_view(&agent, &manifest.allowed_tools);

    let tool_ctx = ToolContext {
        state: state.clone(),
        stdb: Arc::new(stdb.clone()),
        org_id: req.org_id,
        company_id: req.company_id,
        run_id,
        skill_key: skill.skill_key.clone(),
        config_json: skill.config_json.clone(),
        inputs: req.inputs.clone(),
        allowed_action_drafts: skill.allowed_action_drafts.clone(),
        actor: Some(actor),
    };

    let transport = crate::providers::privacy::PrivacyCheckedLlm::for_scope(
        state,
        req.org_id,
        req.company_id,
        tool_ctx.actor.as_ref(),
    );
    if let Some(catalog) = governed_catalog {
        let model_config_store = StdbModelConfigurationStore {
            reader: tool_ctx.stdb.as_ref(),
        };
        let intelligence_policy_ref = intelligence_policy_ref(&skill.config_json)?;
        let route_resolver = IntelligenceRouteResolver::new_governed(
            &model_config_store,
            req.org_id,
            &agent,
            intelligence_policy_ref.as_deref(),
        )?;
        route_resolver
            .validate_review_independence(catalog.review_independence_key)
            .await?;
        let intelligence_router = ConfiguredIntelligenceRouter::new(route_resolver);
        let shadow_recorder = StdbShadowDecisionRecorder {
            writer: state.stdb.as_ref(),
        };
        let decision_provider = RoutedDecisionProvider::new(
            &intelligence_router,
            &transport,
            &ledger,
            &agent,
            req.org_id,
            req.company_id,
            run_id,
            IntelligenceRole::Decision,
            &shadow_recorder,
        )?
        .with_actor_skill_access(&actor_skill_access, &skill_key);
        let review_provider = RoutedDecisionProvider::new(
            &intelligence_router,
            &transport,
            &ledger,
            &agent,
            req.org_id,
            req.company_id,
            run_id,
            IntelligenceRole::Review,
            &NoopShadowDecisionRecorder,
        )?
        .with_actor_skill_access(&actor_skill_access, &skill_key);
        let generation_provider = RoutedGenerationProvider::new(
            &intelligence_router,
            &transport,
            &ledger,
            &agent,
            req.org_id,
            req.company_id,
            run_id,
        )
        .with_actor_skill_access(&actor_skill_access, &skill_key);
        let reasoning_provider = RoutedReasoningProvider::new(
            &intelligence_router,
            &transport,
            &ledger,
            &agent,
            req.org_id,
            req.company_id,
            run_id,
        )
        .with_actor_skill_access(&actor_skill_access, &skill_key);

        let decision_types = StdbDecisionTypeRegistry {
            writer: state.stdb.as_ref(),
            reader: tool_ctx.stdb.as_ref(),
            organization_id: req.org_id,
        };

        let precedent = StdbPrecedentStore {
            writer: state.stdb.as_ref(),
            reader: tool_ctx.stdb.as_ref(),
        };
        let recorder = StdbIntelligenceEventRecorder {
            writer: state.stdb.as_ref(),
            reader: tool_ctx.stdb.as_ref(),
        };

        let graph = catalog.graph;
        // These names are deterministic graph instructions, not provider tool
        // advertisements. The execution adapter intersects them with the
        // reviewed catalog and freshly fetched actor grants on every call.
        let generated_tool_names = if graph_requests_generated_capabilities(&graph)? {
            let catalog = crate::tools::generated::embedded_catalog()?;
            graph
                .nodes
                .iter()
                .filter_map(|node| match &node.kind {
                    DecisionNode::Capability(capability) => Some(capability.capability.clone()),
                    DecisionNode::AcquireEvidence(acquire) => Some(acquire.capability.clone()),
                    _ => None,
                })
                .filter(|name| catalog.advertises(name))
                .collect::<Vec<_>>()
        } else {
            Vec::new()
        };
        let loop_tools = AuthorizedLoopTools {
            view: &view,
            generated: GeneratedReadTools::new(&generated_tool_names),
            context: &tool_ctx,
        };
        let policy_capability_admission = PolicyBackedCapabilityAdmission::new(&policy);
        let capability_admission = EnvelopeCapabilityAdmission {
            inner: &policy_capability_admission,
            authority: &envelope_authority,
            envelope: &execution_envelope,
            context: &tool_ctx,
        };
        let capability_executor = ToolsBackedCapabilityExecutor::new(&loop_tools);
        let recovery = StdbExecutionRecovery {
            writer: state.stdb.as_ref(),
            reader: spend_reader,
            organization_id: req.org_id,
            company_id: req.company_id,
        };
        let approvals = StdbApprovalCoordinator {
            writer: state.stdb.as_ref(),
            reader: spend_reader,
            organization_id: req.org_id,
            company_id: req.company_id,
        };
        let capabilities = GovernedCapabilityService::new(
            &capability_admission,
            &capability_executor,
            &recovery,
            &approvals,
        );
        // AIH-15: the §7.3 answer gate. Passages resolve against the
        // server-side catalog; claim coverage is judged by the review-role
        // provider (model-assisted, recorded as such, never approval).
        let verification = EvidenceBackedVerificationService;
        let passage_catalog = StdbPassageCatalog {
            reader: spend_reader,
        };
        let claim_checker = DecisionClaimCoverageChecker {
            reviewer: &review_provider,
        };
        // An exact, current, human-reviewed claim may stand in for the
        // model-assisted check; the server resolves it, never the model.
        let reviewed_claims = StdbReviewedClaimResolver { rows: spend_reader };
        let answer_admission = EvidenceGatedAnswerAdmission {
            scope: GateScope {
                organization_id: req.org_id,
                company_id: req.company_id,
                as_of_micros: chrono::Utc::now().timestamp_micros(),
                required_applicability: required_applicability(&skill.config_json)?,
            },
            policy: GatePolicy::default(),
            catalog: &passage_catalog,
            claim_checker: Some(&claim_checker),
            reviewed_claims: Some(&reviewed_claims),
        };
        // AIH-14: persist the provenance of every answer the gate judges, so
        // it can be inspected claim by claim and invalidated with its sources.
        let evidence_recorder = StdbEvidenceRecorder {
            writer: state.stdb.as_ref(),
            reader: spend_reader,
        };
        let recording_admission = RecordingAnswerAdmission {
            gate: &answer_admission,
            recorder: &evidence_recorder,
            scope: RunEvidenceScope {
                organization_id: req.org_id,
                company_id: req.company_id,
                run_id,
            },
            recorded: std::sync::Mutex::new(Vec::new()),
        };
        let compute = BuiltinComputeService;
        let calibration = StdbCalibrationProfileStore {
            reader: tool_ctx.stdb.as_ref(),
        };
        validate_governed_runtime_configuration(req.org_id, &graph, &decision_types, &calibration)
            .await?;
        let deterministic_candidates = production_deterministic_candidates();
        let decision_resolution_policy = StdbDecisionResolutionPolicy {
            reader: tool_ctx.stdb.as_ref(),
        };
        let model_shadow_recorder = StdbModelShadowRecorder {
            writer: state.stdb.as_ref(),
        };
        let drift_monitor = StdbDriftMonitor {
            reader: tool_ctx.stdb.as_ref(),
        };
        let rollback_recorder = StdbAuthorityRollbackRecorder {
            writer: state.stdb.as_ref(),
        };
        let decision_resolver = GovernedDecisionResolver {
            policy: &decision_resolution_policy,
            candidates: deterministic_candidates,
            model: &decision_provider,
            model_shadow_recorder: &model_shadow_recorder,
            drift_monitor: Some(&drift_monitor),
            rollback_recorder: Some(&rollback_recorder),
        };
        let checkpoint_store = StdbProgramCheckpointStore {
            writer: state.stdb.as_ref(),
            reader: tool_ctx.stdb.as_ref(),
        };
        let executor = GovernedProgramExecutor {
            decision_provider: &decision_provider,
            checkpoint_store: Some(&checkpoint_store),
            decision_resolver: Some(&decision_resolver),
            generation_provider: &generation_provider,
            reasoning_provider: &reasoning_provider,
            decision_types: &decision_types,
            precedent: &precedent,
            capabilities: &capabilities,
            verification: &verification,
            answer_admission: &recording_admission,
            compute: &compute,
            recorder: &recorder,
            calibration: &calibration,
        };
        let mut governed_inputs = req.inputs.clone();
        if let Some(object) = governed_inputs.as_object_mut() {
            if object
                .get("query")
                .and_then(Value::as_str)
                .is_none_or(|value| value.trim().is_empty())
            {
                let extracted = extract_query(&req.inputs);
                let query = build_web_search_query(&skill_key, &req.inputs, &extracted)
                    .or_else(|| (!extracted.trim().is_empty()).then_some(extracted));
                if let Some(query) = query {
                    object.insert("query".to_string(), Value::String(query));
                }
            }
        }
        // AIH-17: compile the approved knowledge the skill asks for. Entries
        // are re-authorized and re-validated now, not trusted from when they
        // were approved, and request inputs can never forge them.
        let knowledge = compile_knowledge_context(
            spend_reader,
            Viewer {
                organization_id: req.org_id,
                company_id: req.company_id,
                actor_identity: req
                    .triggered_by_hex
                    .as_deref()
                    .and_then(ActorIdentity::parse),
            },
            &knowledge_entry_keys(&skill.config_json)?,
        )
        .await?;
        merge_into_inputs(&mut governed_inputs, &knowledge);
        let mut run_evidence = vec![EvidenceRef {
            kind: "governed_run_step".to_string(),
            id: format!("run:{run_id}:analytics"),
        }];
        run_evidence.extend(knowledge.evidence.iter().cloned());
        let program_context = GovernedProgramContext {
            organization_id: req.org_id,
            company_id: req.company_id,
            run_id,
            program_ref: catalog.program_ref.to_string(),
            objective: governed_objective(&skill_key, &skill.prompt_template, &req.inputs),
            bounded_state: governed_inputs,
            evidence: run_evidence,
            generation_instructions: None,
            generation_max_tokens: None,
        };
        if is_resume {
            checkpoint_store
                .validate_resume(&program_context, &graph)
                .await?;
            verify_current_execution_authority(&envelope_authority, &execution_envelope, &tool_ctx)
                .await?;
            // This mutation happens only after the current actor, skill,
            // bounded inputs, graph and knowledge/source dependencies have
            // all been re-authorized and matched to the immutable checkpoint.
            actor_skill_access.require(&skill_key).await?;
            resume_run(&stdb, spend_reader, req.org_id, req.company_id, run_id).await?;
        }
        let program = match executor.run(&graph, &program_context).await {
            Ok(program) => program,
            Err(error) => {
                return handle_admitted_execution_error(
                    state,
                    spend_reader,
                    req.org_id,
                    req.company_id,
                    run_id,
                    run_key,
                    agent.agent_id,
                    skill.skill_key,
                    &envelope_authority,
                    &execution_envelope,
                    &tool_ctx,
                    error,
                )
                .await;
            }
        };
        let evidence_claim_ids = recording_admission
            .recorded
            .lock()
            .map(|ids| ids.clone())
            .unwrap_or_default();
        return finalize_admitted_program(
            state,
            spend_reader,
            req.org_id,
            req.company_id,
            run_id,
            run_key,
            agent.agent_id,
            &skill_key,
            skill.skill_key,
            catalog.program_ref,
            &program_context.objective,
            &actor_skill_access,
            &envelope_authority,
            &execution_envelope,
            &tool_ctx,
            &review_provider,
            evidence_claim_ids,
            program,
        )
        .await;
    }

    anyhow::bail!("governed program catalog invariant violated for skill '{skill_key}'")
}
