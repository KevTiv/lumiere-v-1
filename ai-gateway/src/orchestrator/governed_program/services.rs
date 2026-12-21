use std::collections::HashMap;

use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use serde_json::{json, Value};
use stdb_client::{ReducerCall, StdbClient};

use super::super::{
    decision_graph::DecisionGraph,
    decision_type::InMemoryDecisionTypeRegistry,
    governed_services::{
        AnswerAdmissionOutcome, CapabilityAdmission, CapabilityExecutor, FinalAnswerAdmission,
        GovernedCapabilityService, InMemoryExecutionRecovery, RecordingApprovalCoordinator,
        ShapeOnlyVerificationService,
    },
    intelligence::{
        CapabilityProposal, DecisionProvider, DecisionRequest, DecisionResponse, EvidenceRef,
        FinalDraft, GenerationProvider, ReasoningOutcome, ReasoningProvider, ReasoningRequest,
    },
    precedent::InMemoryPrecedentStore,
    probabilistic::InMemoryCalibrationProfileStore,
    skill_loader::sats_option,
};
use super::{
    executor::GovernedProgramExecutor,
    persistence::ProgramCheckpointStore,
    types::{GovernedProgramContext, GovernedProgramOutcome},
};
use crate::{harness::audit::PolicyDecision, tools::types::ToolOutput};

#[async_trait]
pub(in crate::orchestrator) trait ComputeService: Send + Sync {
    async fn compute(
        &self,
        function_ref: &str,
        program_state: &Value,
        dependencies: &HashMap<String, Value>,
    ) -> Result<Value>;
}

/// Small provider-free deterministic compute registry shared by governed
/// programs. Keep generic structural functions here; domain business rules
/// remain in STDB/native ERP services and should be referenced, not copied.
pub(in crate::orchestrator) struct BuiltinComputeService;

#[async_trait]
impl ComputeService for BuiltinComputeService {
    async fn compute(
        &self,
        function_ref: &str,
        program_state: &Value,
        dependencies: &HashMap<String, Value>,
    ) -> Result<Value> {
        match function_ref {
            "program_input" => Ok(program_state.clone()),
            "dependency_object" => Ok(serde_json::to_value(dependencies)?),
            "dependency_count" => Ok(Value::from(dependencies.len() as u64)),
            "dependency_keys" => {
                let mut keys = dependencies.keys().cloned().collect::<Vec<_>>();
                keys.sort();
                Ok(serde_json::to_value(keys)?)
            }
            "merge_object_dependencies" => {
                let mut keys = dependencies.keys().cloned().collect::<Vec<_>>();
                keys.sort();
                let mut merged = serde_json::Map::new();
                for key in keys {
                    let value = dependencies
                        .get(&key)
                        .context("dependency disappeared during deterministic merge")?;
                    let object = value.as_object().with_context(|| {
                        format!(
                            "dependency '{key}' must be an object for merge_object_dependencies"
                        )
                    })?;
                    for (field, value) in object {
                        if let Some(existing) = merged.get(field) {
                            if existing != value {
                                bail!("merge_object_dependencies conflict for field '{field}'");
                            }
                        } else {
                            merged.insert(field.clone(), value.clone());
                        }
                    }
                }
                Ok(Value::Object(merged))
            }
            other => bail!("unknown deterministic compute function '{other}'"),
        }
    }
}

/// Durable evidence for one `decide()`/`reason()` call and, once known,
/// what the governed program did with it (GP-05). `record_decision`/
/// `record_reasoning` return the durable event id so a caller can later
/// settle `verification`/`escalation`/`acceptance` on that exact row —
/// three independently-settable fields (decision_events.rs's module
/// docs): verification is whether the decision type's required check
/// happened, escalation is whether the outcome required review, and
/// acceptance is whether the governed program ultimately acted on the
/// judgment. None of the three implies the others, so none of the three
/// setters implies the other two either.
#[async_trait]
pub(crate) trait IntelligenceEventRecorder: Send + Sync {
    async fn record_decision(
        &self,
        context: &GovernedProgramContext,
        step_no: u32,
        request_hash: &str,
        request: &DecisionRequest,
        response: &DecisionResponse,
    ) -> Result<u64>;

    async fn record_reasoning(
        &self,
        context: &GovernedProgramContext,
        step_no: u32,
        request_hash: &str,
        request: &ReasoningRequest,
        outcome: &ReasoningOutcome,
    ) -> Result<u64>;

    async fn set_verification(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()>;

    async fn set_escalation(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()>;

    async fn set_acceptance(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()>;
}

pub(in crate::orchestrator) struct NoopIntelligenceEventRecorder;

#[async_trait]
impl IntelligenceEventRecorder for NoopIntelligenceEventRecorder {
    async fn record_decision(
        &self,
        _context: &GovernedProgramContext,
        _step_no: u32,
        _request_hash: &str,
        _request: &DecisionRequest,
        _response: &DecisionResponse,
    ) -> Result<u64> {
        Ok(0)
    }

    async fn record_reasoning(
        &self,
        _context: &GovernedProgramContext,
        _step_no: u32,
        _request_hash: &str,
        _request: &ReasoningRequest,
        _outcome: &ReasoningOutcome,
    ) -> Result<u64> {
        Ok(0)
    }

    async fn set_verification(
        &self,
        _context: &GovernedProgramContext,
        _event_id: u64,
        _status: &str,
        _reason: Option<String>,
    ) -> Result<()> {
        Ok(())
    }

    async fn set_escalation(
        &self,
        _context: &GovernedProgramContext,
        _event_id: u64,
        _status: &str,
        _reason: Option<String>,
    ) -> Result<()> {
        Ok(())
    }

    async fn set_acceptance(
        &self,
        _context: &GovernedProgramContext,
        _event_id: u64,
        _status: &str,
        _reason: Option<String>,
    ) -> Result<()> {
        Ok(())
    }
}

/// Production implementation. `reader` resolves the durable event id a
/// `record_*` reducer cannot return directly (reducers return no data) —
/// the table is public, so, like `StdbCalibrationProfileStore`, no
/// dedicated read principal is needed; `writer` and `reader` may be the
/// same client.
pub(crate) struct StdbIntelligenceEventRecorder<'a> {
    pub writer: &'a StdbClient,
    pub reader: &'a StdbClient,
}

impl StdbIntelligenceEventRecorder<'_> {
    async fn resolve_event_id(
        &self,
        context: &GovernedProgramContext,
        step_no: u32,
        event_kind: &str,
    ) -> Result<u64> {
        let rows = self
            .reader
            .query_sql(&format!(
                "SELECT id FROM ai_intelligence_event WHERE organization_id = {} \
                 AND run_id = {} AND step_no = {step_no} AND event_kind = '{event_kind}' LIMIT 1",
                context.organization_id, context.run_id
            ))
            .await
            .context("resolve durable intelligence event id")?;
        rows.first()
            .and_then(|row| row.get("id").and_then(Value::as_u64))
            .context("intelligence event not found immediately after recording it")
    }

    async fn set_status(
        &self,
        reducer_name: &'static str,
        organization_id: u64,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()> {
        self.writer
            .call_reducer(ReducerCall::from_name(
                reducer_name,
                json!([organization_id, event_id, status, reason]),
            ))
            .await
            .with_context(|| format!("{reducer_name} for durable intelligence event"))
    }
}

#[async_trait]
impl IntelligenceEventRecorder for StdbIntelligenceEventRecorder<'_> {
    async fn record_decision(
        &self,
        context: &GovernedProgramContext,
        step_no: u32,
        request_hash: &str,
        request: &DecisionRequest,
        response: &DecisionResponse,
    ) -> Result<u64> {
        let (confidence, provider_attempt_id) = durable_decision_sats_options(response.confidence);
        self.writer
            .call_reducer(ReducerCall::from_name(
                "record_ai_decision_event",
                json!([
                    context.organization_id,
                    context.company_id,
                    context.run_id,
                    {
                        "step_no": step_no,
                        "decision_type_name": request.decision_type.name.clone(),
                        "decision_type_version": request.decision_type.version,
                        "request_hash": request_hash,
                        "request_json": serde_json::to_string(request)?,
                        "outcome_kind": response.kind.wire_label(),
                        "output_json": serde_json::to_string(response)?,
                        "confidence": confidence,
                        "provider": response.provider.clone(),
                        "model": response.model.clone(),
                        "provider_attempt_id": provider_attempt_id,
                        "input_tokens": response.input_tokens,
                        "output_tokens": response.output_tokens,
                    }
                ]),
            ))
            .await
            .context("record durable decision event")?;
        self.resolve_event_id(context, step_no, "decision").await
    }

    async fn record_reasoning(
        &self,
        context: &GovernedProgramContext,
        step_no: u32,
        request_hash: &str,
        request: &ReasoningRequest,
        outcome: &ReasoningOutcome,
    ) -> Result<u64> {
        self.writer
            .call_reducer(ReducerCall::from_name(
                "record_ai_reasoning_event",
                json!([
                    context.organization_id,
                    context.company_id,
                    context.run_id,
                    {
                        "step_no": step_no,
                        "request_hash": request_hash,
                        "request_json": serde_json::to_string(request)?,
                        "outcome_kind": reasoning_outcome_kind_label(outcome),
                        "output_json": serde_json::to_string(outcome)?,
                        "provider": reasoning_outcome_provider(outcome),
                        "model": reasoning_outcome_model(outcome),
                        "provider_attempt_id": durable_reasoning_provider_attempt_id(),
                        "input_tokens": 0,
                        "output_tokens": 0,
                    }
                ]),
            ))
            .await
            .context("record durable reasoning event")?;
        self.resolve_event_id(context, step_no, "reasoning").await
    }

    async fn set_verification(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()> {
        self.set_status(
            "set_ai_intelligence_event_verification",
            context.organization_id,
            event_id,
            status,
            reason,
        )
        .await
    }

    async fn set_escalation(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()> {
        self.set_status(
            "set_ai_intelligence_event_escalation",
            context.organization_id,
            event_id,
            status,
            reason,
        )
        .await
    }

    async fn set_acceptance(
        &self,
        context: &GovernedProgramContext,
        event_id: u64,
        status: &str,
        reason: Option<String>,
    ) -> Result<()> {
        self.set_status(
            "set_ai_intelligence_event_acceptance",
            context.organization_id,
            event_id,
            status,
            reason,
        )
        .await
    }
}

pub(super) fn durable_decision_sats_options(confidence: Option<f64>) -> (Value, Value) {
    (sats_option(confidence.map(Value::from)), sats_option(None))
}

pub(super) fn durable_reasoning_provider_attempt_id() -> Value {
    sats_option(None)
}

/// `ReasoningOutcome`'s own `kind_label()` returns the GP-01 proposal-kind
/// vocabulary (`"decision"`, `"capability"`, ...) used for
/// `allowed_proposal_kinds` matching; durable recording uses
/// decision_events.rs's distinct `REASONING_KINDS` vocabulary
/// (`"decision_proposal"`, `"capability_proposal"`, ...) instead, so the
/// two are not interchangeable despite describing the same outcome.
pub(super) fn reasoning_outcome_kind_label(outcome: &ReasoningOutcome) -> &'static str {
    match outcome {
        ReasoningOutcome::DecisionProposal(_) => "decision_proposal",
        ReasoningOutcome::CapabilityProposal(_) => "capability_proposal",
        ReasoningOutcome::ProgramPatchProposal(_) => "program_patch_proposal",
        ReasoningOutcome::ClarificationRequest(_) => "clarification_request",
        ReasoningOutcome::FinalDraft(_) => "final_draft",
        ReasoningOutcome::UnableToProgress(_) => "unable_to_progress",
    }
}

/// A `ReasoningOutcome` is a runtime-produced proposal, not itself a
/// provider/model attribution — none of its variants carry one. Durable
/// recording still requires nonempty `provider`/`model` strings
/// (`decision_events.rs`'s `validate_common`), so these name the
/// governed-program runtime itself as the origin of the *outcome record*,
/// distinct from whichever `ReasoningProvider` produced it (that
/// attribution lives in the provider-attempt/spend trail instead).
const REASONING_OUTCOME_PROVIDER: &str = "governed_program";
const REASONING_OUTCOME_MODEL: &str = "n/a";

fn reasoning_outcome_provider(_outcome: &ReasoningOutcome) -> &'static str {
    REASONING_OUTCOME_PROVIDER
}

fn reasoning_outcome_model(_outcome: &ReasoningOutcome) -> &'static str {
    REASONING_OUTCOME_MODEL
}

struct UnreachableDecisionProvider;

#[async_trait]
impl DecisionProvider for UnreachableDecisionProvider {
    async fn decide(&self, _request: DecisionRequest) -> Result<DecisionResponse> {
        bail!("generation-only governed program cannot execute decision nodes")
    }
}

struct UnreachableReasoningProvider;

#[async_trait]
impl ReasoningProvider for UnreachableReasoningProvider {
    async fn reason(&self, _request: ReasoningRequest) -> Result<ReasoningOutcome> {
        bail!("generation-only governed program cannot execute reasoning nodes")
    }
}

struct UnreachableCapabilityAdmission;

#[async_trait]
impl CapabilityAdmission for UnreachableCapabilityAdmission {
    async fn admit(
        &self,
        _proposal: &CapabilityProposal,
        _completed_calls: u32,
    ) -> Result<PolicyDecision> {
        bail!("generation-only governed program cannot admit capabilities")
    }

    async fn protect_output(
        &self,
        _proposal: &CapabilityProposal,
        _completed_calls: u32,
        _output: ToolOutput,
    ) -> Result<ToolOutput> {
        bail!("generation-only governed program cannot protect capability output")
    }
}

struct UnreachableCapabilityExecutor;

#[async_trait]
impl CapabilityExecutor for UnreachableCapabilityExecutor {
    async fn execute(&self, _proposal: &CapabilityProposal) -> Result<ToolOutput> {
        bail!("generation-only governed program cannot execute capabilities")
    }
}

/// Transitional admission for catalogued generation surfaces. It validates
/// generated draft shape and allows the route's existing surface-specific
/// parser/evidence gate to make the publication decision. Point 5 replaces
/// this with the common durable evidence/publication admission path.
struct GenerationSurfaceDraftAdmission;

#[async_trait]
impl FinalAnswerAdmission for GenerationSurfaceDraftAdmission {
    async fn admit(
        &self,
        draft: &FinalDraft,
        _known_evidence: &std::collections::HashSet<EvidenceRef>,
    ) -> Result<AnswerAdmissionOutcome> {
        match draft.validate() {
            Ok(()) => Ok(AnswerAdmissionOutcome::Admitted),
            Err(error) => Ok(AnswerAdmissionOutcome::Blocked {
                reason: error.to_string(),
            }),
        }
    }
}

/// Execute a catalogued compute/generate-only graph through the common
/// GovernedProgramExecutor. Any accidental decision, reasoning, capability,
/// or approval node fails closed through unreachable services.
pub(crate) async fn run_generation_only_program(
    graph: &DecisionGraph,
    context: &GovernedProgramContext,
    generation_provider: &dyn GenerationProvider,
    checkpoint_store: Option<&dyn ProgramCheckpointStore>,
    recorder: &dyn IntelligenceEventRecorder,
) -> Result<GovernedProgramOutcome> {
    let decision_provider = UnreachableDecisionProvider;
    let reasoning_provider = UnreachableReasoningProvider;
    let decision_types = InMemoryDecisionTypeRegistry::new();
    let precedent = InMemoryPrecedentStore::new();
    let admission = UnreachableCapabilityAdmission;
    let capability_executor = UnreachableCapabilityExecutor;
    let recovery = InMemoryExecutionRecovery::new();
    let approvals = RecordingApprovalCoordinator;
    let capabilities =
        GovernedCapabilityService::new(&admission, &capability_executor, &recovery, &approvals);
    let verification = ShapeOnlyVerificationService;
    let answer_admission = GenerationSurfaceDraftAdmission;
    let compute = BuiltinComputeService;
    let calibration = InMemoryCalibrationProfileStore::new();

    GovernedProgramExecutor {
        decision_provider: &decision_provider,
        checkpoint_store,
        decision_resolver: None,
        generation_provider,
        reasoning_provider: &reasoning_provider,
        decision_types: &decision_types,
        precedent: &precedent,
        capabilities: &capabilities,
        verification: &verification,
        answer_admission: &answer_admission,
        compute: &compute,
        recorder,
        calibration: &calibration,
    }
    .run(graph, context)
    .await
}
