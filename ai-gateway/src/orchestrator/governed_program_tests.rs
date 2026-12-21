use std::collections::HashMap;

use anyhow::{bail, Result};
use async_trait::async_trait;
use serde_json::json;
use stdb_client::StdbClient;

use crate::{
    harness::{
        action_draft_bridge::{ActionDraftRequestIdentity, ActionDraftWait},
        audit::PolicyDecision,
    },
    orchestrator::{
        answer_gate::{answer_reason_is_repairable, answer_reason_needs_retrieval},
        decision_graph::{DecisionGraph, DecisionNode, GateCondition, GraphNode, StopReason},
        governed_services::GovernedCapabilityService,
        intelligence::{
            CapabilityProposal, DecisionKind, DecisionProvider, DecisionTypeRef, EvidenceRef,
            FinalDraft, GenerationProvider, ReasoningProvider,
        },
    },
    tools::types::ToolOutput,
};

use super::persistence::{compaction_summary, continuation_manifest, latest_checkpoint_row};
use super::services::{
    durable_decision_sats_options, durable_reasoning_provider_attempt_id,
    reasoning_outcome_kind_label,
};
use super::support::{
    affected_closure, known_evidence_for_run, poll_backoff_ms, reserve_recovery_attempt,
    state_for_node_with_evidence,
};
use super::types::{
    evidence_acquisition_budget_exhausted, evidence_reretrievals_used,
    legacy_approval_migration_error, legacy_approval_migration_stop, CompactionSummary, NodeValue,
    PendingApprovalCheckpoint, MAX_POLL_ATTEMPTS, POLL_MAX_BACKOFF_MS,
};
use super::*;

mod evidence_reretrieval_budget_tests {
    use super::*;

    #[test]
    fn initial_acquisition_does_not_consume_a_reretrieval() {
        assert_eq!(evidence_reretrievals_used(0), 0);
        assert_eq!(evidence_reretrievals_used(1), 0);
        assert_eq!(evidence_reretrievals_used(2), 1);
        assert_eq!(evidence_reretrievals_used(3), 2);
        assert!(!evidence_acquisition_budget_exhausted(2));
        assert!(evidence_acquisition_budget_exhausted(3));
    }
}

mod approval_checkpoint_tests {
    use super::*;

    #[test]
    fn exact_wait_identity_survives_checkpoint_restart() {
        let identity = ActionDraftRequestIdentity::new(7, 8, 41, "request-9").expect("identity");
        let wait = ActionDraftWait::for_payload(
            identity,
            &json!({"capability": "create_sale_order", "arguments": {"company_id": 8}}),
            73,
        )
        .expect("wait");
        let checkpoint = PendingApprovalCheckpoint {
            node_id: "approval".to_string(),
            capability: "create_sale_order".to_string(),
            reason: "human approval required".to_string(),
            wait: Some(wait.clone()),
            draft_id: Some(wait.draft_id),
            next_node: "complete".to_string(),
        };

        let encoded = serde_json::to_string(&checkpoint).expect("serialize checkpoint");
        let restored: PendingApprovalCheckpoint =
            serde_json::from_str(&encoded).expect("restore checkpoint");

        assert_eq!(restored.wait, Some(wait));
        assert_eq!(restored.draft_id, Some(73));
    }

    #[test]
    fn legacy_draft_id_checkpoint_requires_terminal_cancel_and_recreate() {
        let restored: PendingApprovalCheckpoint = serde_json::from_value(json!({
            "node_id": "approval",
            "capability": "create_sale_order",
            "reason": "human approval required",
            "draft_id": 73,
            "next_node": "complete"
        }))
        .expect("decode legacy checkpoint");

        assert!(restored.wait.is_none());
        assert_eq!(restored.draft_id, Some(73));
        assert_eq!(
            legacy_approval_migration_error(&restored),
            "legacy awaiting-approval checkpoint for draft #73 lacks exact request correlation; cancel this run and recreate the request"
        );
        assert!(matches!(
            legacy_approval_migration_stop(&restored),
            GovernedProgramStop::Denied(reason)
                if reason.contains("cancel this run and recreate")
        ));
    }
}

mod checkpoint_row_tests {
    use super::*;

    #[test]
    fn latest_checkpoint_is_selected_without_server_side_ordering() {
        let latest = latest_checkpoint_row(
            vec![
                json!({"id": 4, "shadowProfileRef": "skill:test@1", "outputJson": "older"}),
                json!({"id": "9", "shadowProfileRef": "skill:test@1", "outputJson": "latest"}),
                json!({"id": 12, "shadowProfileRef": "skill:other@1", "outputJson": "other"}),
                json!({"id": 7, "shadowProfileRef": "skill:test@1", "outputJson": "middle"}),
            ],
            "skill:test@1",
        )
        .unwrap();

        assert_eq!(latest["outputJson"], "latest");
    }
}

mod intelligence_event_sats_option_tests {
    use super::*;

    #[test]
    fn decision_event_composite_options_use_sats_encoding() {
        let (confidence, provider_attempt_id) = durable_decision_sats_options(Some(0.87));

        assert_eq!(confidence, json!({ "some": 0.87 }));
        assert_eq!(provider_attempt_id, json!({ "none": [] }));

        let (confidence, _) = durable_decision_sats_options(None);
        assert_eq!(confidence, json!({ "none": [] }));
    }

    #[test]
    fn reasoning_event_composite_provider_attempt_uses_sats_encoding() {
        assert_eq!(
            durable_reasoning_provider_attempt_id(),
            json!({ "none": [] })
        );
    }
}

mod generated_capability_detection_tests {
    use super::*;
    use crate::orchestrator::decision_graph::{AcquireEvidenceNode, CapabilityNode};

    fn graph_with(node: GraphNode) -> DecisionGraph {
        DecisionGraph {
            entry: node.id.clone(),
            nodes: vec![node],
        }
    }

    #[test]
    fn a_built_in_tool_name_does_not_request_generated_capabilities() {
        // The catalog's real "analytics_summary" node — a
        // ToolRegistry built-in, not a catalog entry.
        let graph = graph_with(GraphNode {
            id: "analytics".to_string(),
            depends_on: Vec::new(),
            next: None,
            kind: DecisionNode::Capability(CapabilityNode {
                capability: "analytics_summary".to_string(),
            }),
        });
        assert!(!graph_requests_generated_capabilities(&graph).unwrap());
    }

    #[test]
    fn a_catalog_advertised_capability_key_requests_generated_capabilities() {
        // A real entry's tool.name from the embedded generated-capability
        // catalog — `advertises` checks the reviewed tool name (what a
        // CapabilityProposal/ToolCallRequest actually carries), not the
        // dotted capability_key.
        let graph = graph_with(GraphNode {
            id: "products".to_string(),
            depends_on: Vec::new(),
            next: None,
            kind: DecisionNode::Capability(CapabilityNode {
                capability: "inventory_products_read".to_string(),
            }),
        });
        assert!(graph_requests_generated_capabilities(&graph).unwrap());
    }

    #[test]
    fn an_acquire_evidence_node_is_also_checked() {
        let graph = graph_with(GraphNode {
            id: "evidence".to_string(),
            depends_on: Vec::new(),
            next: None,
            kind: DecisionNode::AcquireEvidence(AcquireEvidenceNode {
                capability: "inventory_stock_quants_read".to_string(),
                max_rows: 10,
                affects: Vec::new(),
            }),
        });
        assert!(graph_requests_generated_capabilities(&graph).unwrap());
    }
}

mod continuation_lineage_tests {
    use super::*;

    fn context(evidence_id: &str) -> GovernedProgramContext {
        GovernedProgramContext {
            organization_id: 7,
            company_id: 11,
            run_id: 13,
            program_ref: "lineage-test".to_string(),
            objective: "test checked continuation".to_string(),
            bounded_state: json!({"question": "what changed?"}),
            evidence: vec![EvidenceRef {
                kind: "knowledge_version".to_string(),
                id: evidence_id.to_string(),
            }],
            generation_instructions: None,
            generation_max_tokens: None,
        }
    }

    #[test]
    fn report_snapshot_refs_require_this_runs_actual_analytics_output() {
        let mut context = context("baseline");
        context.program_ref =
            crate::orchestrator::governed_programs::REPORT_ANALYSIS_PROGRAM_REF.into();
        let valid = EvidenceRef {
            kind: "analytics_snapshot".into(),
            id: "run:13:stock_movement_by_state".into(),
        };
        let foreign = EvidenceRef {
            id: "run:12:stock_movement_by_state".into(),
            ..valid.clone()
        };
        let absent = EvidenceRef {
            id: "run:13:missing_operation".into(),
            ..valid.clone()
        };
        let output = ToolOutput {
            summary: "recorded observations".into(),
            data: json!({"artifacts": [
                {"artifacts": {"evidencePassage": {"kind": valid.kind, "id": valid.id}}},
                {"artifacts": {"evidencePassage": {"kind": foreign.kind, "id": foreign.id}}}
            ]}),
            citations: Vec::new(),
            row_count: Some(0),
        };
        let values = HashMap::from([("analytics".into(), NodeValue::Tool(output.clone()))]);
        let known = known_evidence_for_run(&context, &values);
        assert!(known.contains(&valid));
        assert!(!known.contains(&foreign));
        assert!(!known.contains(&absent));
        let wrong_node = HashMap::from([("unrelated".into(), NodeValue::Tool(output))]);
        assert!(!known_evidence_for_run(&context, &wrong_node).contains(&valid));
        context.program_ref = "other-program".into();
        assert!(!known_evidence_for_run(&context, &values).contains(&valid));
    }

    #[test]
    fn finance_snapshot_refs_require_each_programs_actual_source_output() {
        for skill in lumiere_finance_review_core::SKILLS {
            let mut context = context("baseline");
            context.program_ref = skill.program.into();
            let valid = EvidenceRef {
                kind: "finance_review_snapshot".into(),
                id: format!("run:13:finance_review:{}", skill.key),
            };
            let foreign = EvidenceRef {
                id: format!("run:12:finance_review:{}", skill.key),
                ..valid.clone()
            };
            let wrong_kind = EvidenceRef {
                kind: "analytics_snapshot".into(),
                ..valid.clone()
            };
            let output = ToolOutput {
                summary: "recorded finance observations".into(),
                data: json!({"artifacts": [
                    {"artifacts": {"evidencePassage": {"kind": valid.kind, "id": valid.id}}},
                    {"artifacts": {"evidencePassage": {"kind": foreign.kind, "id": foreign.id}}},
                    {"artifacts": {"evidencePassage": {"kind": wrong_kind.kind, "id": wrong_kind.id}}}
                ]}),
                citations: Vec::new(),
                row_count: Some(1),
            };
            let values = HashMap::from([("finance_read".into(), NodeValue::Tool(output.clone()))]);
            let known = known_evidence_for_run(&context, &values);
            assert!(known.contains(&valid), "{}", skill.key);
            assert!(!known.contains(&foreign));
            assert!(!known.contains(&wrong_kind));
            let wrong_node = HashMap::from([("analytics".into(), NodeValue::Tool(output))]);
            assert!(!known_evidence_for_run(&context, &wrong_node).contains(&valid));
            assert!(!known_evidence_for_run(&context, &HashMap::new()).contains(&valid));
            context.program_ref = "other-program".into();
            assert!(!known_evidence_for_run(&context, &values).contains(&valid));
        }
    }

    fn checkpoint(context: &GovernedProgramContext) -> GovernedProgramCheckpoint {
        let mut checkpoint = GovernedProgramCheckpoint {
            schema_version: 2,
            program_ref: context.program_ref.clone(),
            graph_hash: "graph-hash".to_string(),
            checkpoint_sequence: 2,
            concurrency_version: 2,
            parent_checkpoint_hash: Some("b".repeat(64)),
            continuation_manifest: continuation_manifest(
                context,
                3,
                &HashMap::new(),
                &HashMap::new(),
            )
            .unwrap(),
            continuation_manifest_hash: String::new(),
            compaction_summary: CompactionSummary {
                current_node: String::new(),
                completed_nodes: Vec::new(),
                event_step: 0,
            },
            compaction_summary_hash: String::new(),
            persisted_hash: None,
            current_node: "review".to_string(),
            values: HashMap::from([("collect".to_string(), NodeValue::Json(json!({"ok": true})))]),
            trace: vec![GovernedProgramTraceStep {
                node_id: "collect".to_string(),
                kind: "compute".to_string(),
                summary: "collected".to_string(),
            }],
            event_step: 3,
            decision_calls: 1,
            capability_calls: 0,
            reason_iterations: HashMap::new(),
            evidence_overlays: HashMap::new(),
            evidence_acquisitions: HashMap::new(),
            pending_approval: None,
        };
        checkpoint.continuation_manifest = continuation_manifest(
            context,
            checkpoint.event_step,
            &checkpoint.values,
            &checkpoint.evidence_overlays,
        )
        .unwrap();
        checkpoint.continuation_manifest_hash =
            hash_json(&checkpoint.continuation_manifest).unwrap();
        checkpoint.compaction_summary = compaction_summary(&checkpoint);
        checkpoint.compaction_summary_hash = hash_json(&checkpoint.compaction_summary).unwrap();
        checkpoint
    }

    #[test]
    fn continuation_rejects_revoked_or_replaced_dependency_snapshot() {
        let original = context("knowledge:42:version:3");
        let checkpoint = checkpoint(&original);
        checkpoint.validate_continuation(&original).unwrap();

        let replacement = context("knowledge:42:version:4");
        let error = checkpoint.validate_continuation(&replacement).unwrap_err();
        assert!(error
            .to_string()
            .contains("dependencies changed or were revoked"));
    }

    #[test]
    fn continuation_rejects_forged_compaction_summary_and_cursor() {
        let context = context("knowledge:42:version:3");
        let mut forged_summary = checkpoint(&context);
        forged_summary.compaction_summary.current_node = "publish".to_string();
        assert!(forged_summary.validate_continuation(&context).is_err());

        let mut forged_cursor = checkpoint(&context);
        forged_cursor.concurrency_version = 9;
        assert!(forged_cursor.validate_continuation(&context).is_err());
    }
}

mod threshold_gate_tests {
    //! End-to-end coverage for GP-09's raw-vs-calibrated confidence
    //! invariant actually reaching `GovernedProgramExecutor::run` — the
    //! gap this module's docs used to describe as "GP-08's
    //! `GateCondition::ProbabilityAtLeast(f64)` still does that [hardcodes
    //! a literal] today" (`probabilistic.rs`). A `Gate` node with a
    //! `GateCondition::ThresholdPolicy` branch must read `confidence`
    //! (never `probability`), and `require_calibrated` must actually
    //! block an uncalibrated value from reaching a consequential branch,
    //! not just type-check in isolation the way `probabilistic.rs`'s own
    //! unit tests already proved before this module wired it in.

    use super::*;
    use crate::orchestrator::decision_graph::{
        DecisionGraph, GateBranch, GateNode, ProbabilityDecisionNode,
    };
    use crate::orchestrator::decision_type::InMemoryDecisionTypeRegistry;
    use crate::orchestrator::governed_services::{
        CapabilityAdmission, CapabilityExecutor, InMemoryExecutionRecovery,
        RecordingApprovalCoordinator, ShapeOnlyFinalAnswerAdmission, ShapeOnlyVerificationService,
    };
    use crate::orchestrator::intelligence::{
        DecisionRequest, DecisionResponse, GenerationRequest, GenerationResponse, ReasoningOutcome,
        ReasoningRequest,
    };
    use crate::orchestrator::precedent::InMemoryPrecedentStore;
    use crate::orchestrator::probabilistic::{
        CalibrationProfile, CalibrationProfileRef, GateDecision, InMemoryCalibrationProfileStore,
        ThresholdGatePolicy,
    };
    use crate::tools::types::ToolOutput;

    struct FixedDecisionProvider(DecisionResponse);

    #[async_trait]
    impl DecisionProvider for FixedDecisionProvider {
        async fn decide(&self, _request: DecisionRequest) -> Result<DecisionResponse> {
            Ok(self.0.clone())
        }
    }

    struct UnreachableGenerationProvider;

    #[async_trait]
    impl GenerationProvider for UnreachableGenerationProvider {
        async fn generate(&self, _request: GenerationRequest) -> Result<GenerationResponse> {
            bail!("generation provider must not be called by a gate-only test graph")
        }
    }

    struct UnreachableReasoningProvider;

    #[async_trait]
    impl ReasoningProvider for UnreachableReasoningProvider {
        async fn reason(&self, _request: ReasoningRequest) -> Result<ReasoningOutcome> {
            bail!("reasoning provider must not be called by a gate-only test graph")
        }
    }

    struct UnreachableCapabilityAdmission;

    #[async_trait]
    impl CapabilityAdmission for UnreachableCapabilityAdmission {
        async fn admit(
            &self,
            _proposal: &CapabilityProposal,
            _completed_calls: u32,
        ) -> Result<crate::harness::audit::PolicyDecision> {
            bail!("capability admission must not be called by a gate-only test graph")
        }

        async fn protect_output(
            &self,
            _proposal: &CapabilityProposal,
            _completed_calls: u32,
            _output: ToolOutput,
        ) -> Result<ToolOutput> {
            bail!("capability admission must not be called by a gate-only test graph")
        }
    }

    struct UnreachableCapabilityExecutor;

    #[async_trait]
    impl CapabilityExecutor for UnreachableCapabilityExecutor {
        async fn execute(&self, _proposal: &CapabilityProposal) -> Result<ToolOutput> {
            bail!("capability executor must not be called by a gate-only test graph")
        }
    }

    /// `risk` (Probability, StockReorderPriority builtin) -> `gate` (the
    /// `ThresholdPolicy` branch under test, escalate vs default) ->
    /// `stop_escalate` | `stop_continue` (distinguishable `EarlyStop`
    /// reasons standing in for whatever real downstream nodes would do).
    fn graph(condition: crate::orchestrator::decision_graph::GateCondition) -> DecisionGraph {
        DecisionGraph {
            entry: "risk".to_string(),
            nodes: vec![
                GraphNode {
                    id: "risk".to_string(),
                    depends_on: Vec::new(),
                    next: Some("gate".to_string()),
                    kind: DecisionNode::Probability(ProbabilityDecisionNode {
                        decision_type: crate::orchestrator::intelligence::DecisionTypeRef {
                            name: "StockReorderPriority".to_string(),
                            version: 1,
                        },
                        question: "how urgent is this reorder?".to_string(),
                    }),
                },
                GraphNode {
                    id: "gate".to_string(),
                    depends_on: vec!["risk".to_string()],
                    next: None,
                    kind: DecisionNode::Gate(GateNode {
                        source: "risk".to_string(),
                        branches: vec![
                            GateBranch {
                                condition,
                                target: "stop_escalate".to_string(),
                            },
                            GateBranch {
                                condition:
                                    crate::orchestrator::decision_graph::GateCondition::Default,
                                target: "stop_continue".to_string(),
                            },
                        ],
                    }),
                },
                GraphNode {
                    id: "stop_escalate".to_string(),
                    depends_on: Vec::new(),
                    next: None,
                    kind: DecisionNode::EarlyStop(
                        crate::orchestrator::decision_graph::EarlyStopNode {
                            source: "gate".to_string(),
                            reason: StopReason::PolicyViolation,
                        },
                    ),
                },
                GraphNode {
                    id: "stop_continue".to_string(),
                    depends_on: Vec::new(),
                    next: None,
                    kind: DecisionNode::EarlyStop(
                        crate::orchestrator::decision_graph::EarlyStopNode {
                            source: "gate".to_string(),
                            reason: StopReason::AlreadySettled,
                        },
                    ),
                },
            ],
        }
    }

    fn context() -> GovernedProgramContext {
        GovernedProgramContext {
            organization_id: 9,
            company_id: 3,
            run_id: 42,
            program_ref: "test-threshold-gate".to_string(),
            objective: "decide reorder urgency".to_string(),
            bounded_state: json!({"sku": "SKU-1"}),
            evidence: Vec::new(),
            generation_instructions: None,
            generation_max_tokens: None,
        }
    }

    fn probability_response(confidence: f64) -> DecisionResponse {
        DecisionResponse {
            kind: DecisionKind::Probability,
            choice: None,
            score: None,
            probability: Some(0.5),
            confidence: Some(confidence),
            rationale: None,
            model: "test-model".to_string(),
            provider: "test-provider".to_string(),
            input_tokens: 1,
            output_tokens: 1,
        }
    }

    async fn run_graph(
        condition: crate::orchestrator::decision_graph::GateCondition,
        confidence: f64,
        calibration: &dyn crate::orchestrator::probabilistic::CalibrationProfileStore,
    ) -> Result<GovernedProgramOutcome> {
        let decision_provider = FixedDecisionProvider(probability_response(confidence));
        let generation_provider = UnreachableGenerationProvider;
        let reasoning_provider = UnreachableReasoningProvider;
        let decision_types = InMemoryDecisionTypeRegistry::with_builtins();
        let precedent = InMemoryPrecedentStore::new();
        let admission = UnreachableCapabilityAdmission;
        let executor_svc = UnreachableCapabilityExecutor;
        let recovery = InMemoryExecutionRecovery::new();
        let approvals = RecordingApprovalCoordinator;
        let capabilities =
            GovernedCapabilityService::new(&admission, &executor_svc, &recovery, &approvals);
        let verification = ShapeOnlyVerificationService;
        let answer_admission = ShapeOnlyFinalAnswerAdmission;
        let compute = BuiltinComputeService;
        let recorder = NoopIntelligenceEventRecorder;
        let executor = GovernedProgramExecutor {
            decision_provider: &decision_provider,
            checkpoint_store: None,
            decision_resolver: None,
            generation_provider: &generation_provider,
            reasoning_provider: &reasoning_provider,
            decision_types: &decision_types,
            precedent: &precedent,
            capabilities: &capabilities,
            verification: &verification,
            answer_admission: &answer_admission,
            compute: &compute,
            recorder: &recorder,
            calibration,
        };
        executor.run(&graph(condition), &context()).await
    }

    #[test]
    fn affected_closure_invalidates_only_declared_downstream_dependents() {
        let graph = DecisionGraph {
            entry: "a".into(),
            nodes: vec![
                GraphNode {
                    id: "a".into(),
                    depends_on: vec![],
                    next: Some("b".into()),
                    kind: DecisionNode::Compute(crate::orchestrator::decision_graph::ComputeNode {
                        function_ref: "program_input".into(),
                    }),
                },
                GraphNode {
                    id: "b".into(),
                    depends_on: vec!["a".into()],
                    next: Some("c".into()),
                    kind: DecisionNode::Compute(crate::orchestrator::decision_graph::ComputeNode {
                        function_ref: "dependency_object".into(),
                    }),
                },
                GraphNode {
                    id: "c".into(),
                    depends_on: vec!["b".into()],
                    next: None,
                    kind: DecisionNode::Generate(
                        crate::orchestrator::decision_graph::GenerateNode { format: "x".into() },
                    ),
                },
                GraphNode {
                    id: "unrelated".into(),
                    depends_on: vec![],
                    next: None,
                    kind: DecisionNode::Compute(crate::orchestrator::decision_graph::ComputeNode {
                        function_ref: "program_input".into(),
                    }),
                },
            ],
        };
        let affected = affected_closure(&graph, &["a".to_string()]);
        assert!(affected.contains("a"));
        assert!(affected.contains("b"));
        assert!(affected.contains("c"));
        assert!(!affected.contains("unrelated"));
    }

    #[test]
    fn evidence_overlay_preserves_original_object_shape() {
        let node = GraphNode {
            id: "decision".into(),
            depends_on: vec![],
            next: None,
            kind: DecisionNode::Probability(ProbabilityDecisionNode {
                decision_type: crate::orchestrator::intelligence::DecisionTypeRef {
                    name: "StockReorderPriority".into(),
                    version: 1,
                },
                question: "q".into(),
            }),
        };
        let overlays = HashMap::from([(
            "decision".to_string(),
            vec![json!({"summary":"new evidence"})],
        )]);
        let state = state_for_node_with_evidence(
            &node,
            &HashMap::new(),
            &json!({"sku":"SKU-1"}),
            &overlays,
        );
        assert_eq!(state["sku"], "SKU-1");
        assert_eq!(state["acquired_evidence"][0]["summary"], "new evidence");
    }

    #[test]
    fn graph_hash_changes_when_graph_semantics_change() {
        let first =
            graph(crate::orchestrator::decision_graph::GateCondition::ProbabilityAtLeast(0.5));
        let second =
            graph(crate::orchestrator::decision_graph::GateCondition::ProbabilityAtLeast(0.6));
        assert_ne!(graph_hash(&first), graph_hash(&second));
    }

    #[tokio::test]
    async fn raw_confidence_above_hard_stop_escalates() {
        let calibration = InMemoryCalibrationProfileStore::new();
        let condition = crate::orchestrator::decision_graph::GateCondition::ThresholdPolicy {
            policy: ThresholdGatePolicy {
                name: "reorder-urgency".to_string(),
                hard_stop_at_least: Some(0.8),
                continue_below: Some(0.2),
                require_calibrated: false,
            },
            calibration_profile: None,
            on: GateDecision::Escalate,
        };
        let outcome = run_graph(condition, 0.9, &calibration).await.unwrap();
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::EarlyStop(StopReason::PolicyViolation)
        ));
    }

    #[tokio::test]
    async fn require_calibrated_blocks_a_qualifying_raw_confidence() {
        // Same 0.9 raw confidence, same 0.8 hard-stop threshold as the
        // test above — the only difference is require_calibrated: true
        // with no calibration profile. If this escalated, GP-09's core
        // invariant ("raw confidence never gates a consequential
        // decision") would be violated by the actual executor, not just
        // unenforced in probabilistic.rs's orphaned types.
        let calibration = InMemoryCalibrationProfileStore::new();
        let condition = crate::orchestrator::decision_graph::GateCondition::ThresholdPolicy {
            policy: ThresholdGatePolicy {
                name: "reorder-urgency".to_string(),
                hard_stop_at_least: Some(0.8),
                continue_below: Some(0.2),
                require_calibrated: true,
            },
            calibration_profile: None,
            on: GateDecision::Escalate,
        };
        let outcome = run_graph(condition, 0.9, &calibration).await.unwrap();
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::EarlyStop(StopReason::AlreadySettled)
        ));
    }

    #[tokio::test]
    async fn calibrated_confidence_from_a_registered_profile_can_escalate() {
        let calibration = InMemoryCalibrationProfileStore::new();
        let profile_ref = CalibrationProfileRef {
            name: "reorder-identity".to_string(),
            version: 1,
        };
        calibration
            .register(CalibrationProfile {
                profile_ref: profile_ref.clone(),
                breakpoints: vec![(0.0, 0.0), (1.0, 1.0)],
            })
            .unwrap();
        let condition = crate::orchestrator::decision_graph::GateCondition::ThresholdPolicy {
            policy: ThresholdGatePolicy {
                name: "reorder-urgency".to_string(),
                hard_stop_at_least: Some(0.8),
                continue_below: Some(0.2),
                require_calibrated: true,
            },
            calibration_profile: Some(profile_ref),
            on: GateDecision::Escalate,
        };
        let outcome = run_graph(condition, 0.9, &calibration).await.unwrap();
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::EarlyStop(StopReason::PolicyViolation)
        ));
    }

    #[tokio::test]
    async fn unresolvable_calibration_profile_fails_closed_rather_than_silently_proceeding() {
        let calibration = InMemoryCalibrationProfileStore::new();
        let condition = crate::orchestrator::decision_graph::GateCondition::ThresholdPolicy {
            policy: ThresholdGatePolicy {
                name: "reorder-urgency".to_string(),
                hard_stop_at_least: Some(0.8),
                continue_below: Some(0.2),
                require_calibrated: true,
            },
            calibration_profile: Some(CalibrationProfileRef {
                name: "does-not-exist".to_string(),
                version: 1,
            }),
            on: GateDecision::Escalate,
        };
        let error = run_graph(condition, 0.9, &calibration).await.unwrap_err();
        assert!(error.to_string().contains("not found"));
    }

    /// GP-05: durable evidence for the *lifecycle* around a recorded
    /// decision event — verification/escalation/acceptance — not just the
    /// initial `record_decision` call. Captures every `IntelligenceEventRecorder`
    /// call instead of a real `StdbClient`, since none of these tests need
    /// the SQL round-trip `StdbIntelligenceEventRecorder::resolve_event_id`
    /// performs against a live server.
    #[derive(Default)]
    struct RecordingIntelligenceRecorder {
        next_id: std::sync::atomic::AtomicU64,
        decisions: std::sync::Mutex<Vec<DecisionResponse>>,
        reasonings: std::sync::Mutex<Vec<String>>,
        verifications: std::sync::Mutex<Vec<(u64, String, Option<String>)>>,
        escalations: std::sync::Mutex<Vec<(u64, String, Option<String>)>>,
        acceptances: std::sync::Mutex<Vec<(u64, String, Option<String>)>>,
    }

    #[async_trait]
    impl IntelligenceEventRecorder for RecordingIntelligenceRecorder {
        async fn record_decision(
            &self,
            _context: &GovernedProgramContext,
            _step_no: u32,
            _request_hash: &str,
            _request: &DecisionRequest,
            response: &DecisionResponse,
        ) -> Result<u64> {
            self.decisions.lock().unwrap().push(response.clone());
            Ok(self
                .next_id
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1)
        }

        async fn record_reasoning(
            &self,
            _context: &GovernedProgramContext,
            _step_no: u32,
            _request_hash: &str,
            _request: &ReasoningRequest,
            outcome: &ReasoningOutcome,
        ) -> Result<u64> {
            self.reasonings
                .lock()
                .unwrap()
                .push(reasoning_outcome_kind_label(outcome).to_string());
            Ok(self
                .next_id
                .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
                + 1)
        }

        async fn set_verification(
            &self,
            _context: &GovernedProgramContext,
            event_id: u64,
            status: &str,
            reason: Option<String>,
        ) -> Result<()> {
            self.verifications
                .lock()
                .unwrap()
                .push((event_id, status.to_string(), reason));
            Ok(())
        }

        async fn set_escalation(
            &self,
            _context: &GovernedProgramContext,
            event_id: u64,
            status: &str,
            reason: Option<String>,
        ) -> Result<()> {
            self.escalations
                .lock()
                .unwrap()
                .push((event_id, status.to_string(), reason));
            Ok(())
        }

        async fn set_acceptance(
            &self,
            _context: &GovernedProgramContext,
            event_id: u64,
            status: &str,
            reason: Option<String>,
        ) -> Result<()> {
            self.acceptances
                .lock()
                .unwrap()
                .push((event_id, status.to_string(), reason));
            Ok(())
        }
    }

    /// A single Probability decision node followed by an EarlyStop — just
    /// enough graph to exercise `execute_decision`'s recorder lifecycle
    /// without a Gate in the way.
    fn single_decision_graph() -> DecisionGraph {
        DecisionGraph {
            entry: "risk".to_string(),
            nodes: vec![
                GraphNode {
                    id: "risk".to_string(),
                    depends_on: Vec::new(),
                    next: Some("stop".to_string()),
                    kind: DecisionNode::Probability(ProbabilityDecisionNode {
                        decision_type: crate::orchestrator::intelligence::DecisionTypeRef {
                            name: "StockReorderPriority".to_string(),
                            version: 1,
                        },
                        question: "how urgent is this reorder?".to_string(),
                    }),
                },
                GraphNode {
                    id: "stop".to_string(),
                    depends_on: Vec::new(),
                    next: None,
                    kind: DecisionNode::EarlyStop(
                        crate::orchestrator::decision_graph::EarlyStopNode {
                            source: "risk".to_string(),
                            reason: StopReason::AlreadySettled,
                        },
                    ),
                },
            ],
        }
    }

    async fn run_single_decision(
        confidence: f64,
        recorder: &RecordingIntelligenceRecorder,
    ) -> GovernedProgramOutcome {
        let decision_provider = FixedDecisionProvider(probability_response(confidence));
        let generation_provider = UnreachableGenerationProvider;
        let reasoning_provider = UnreachableReasoningProvider;
        let decision_types = InMemoryDecisionTypeRegistry::with_builtins();
        let precedent = InMemoryPrecedentStore::new();
        let admission = UnreachableCapabilityAdmission;
        let executor_svc = UnreachableCapabilityExecutor;
        let recovery = InMemoryExecutionRecovery::new();
        let approvals = RecordingApprovalCoordinator;
        let capabilities =
            GovernedCapabilityService::new(&admission, &executor_svc, &recovery, &approvals);
        let verification = ShapeOnlyVerificationService;
        let answer_admission = ShapeOnlyFinalAnswerAdmission;
        let compute = BuiltinComputeService;
        let calibration = InMemoryCalibrationProfileStore::new();
        let executor = GovernedProgramExecutor {
            decision_provider: &decision_provider,
            checkpoint_store: None,
            decision_resolver: None,
            generation_provider: &generation_provider,
            reasoning_provider: &reasoning_provider,
            decision_types: &decision_types,
            precedent: &precedent,
            capabilities: &capabilities,
            verification: &verification,
            answer_admission: &answer_admission,
            compute: &compute,
            recorder,
            calibration: &calibration,
        };
        executor
            .run(&single_decision_graph(), &context())
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn a_decision_the_program_proceeds_on_is_marked_accepted() {
        // StockReorderPriority's escalation_policy.min_confidence is 0.4;
        // 0.9 clears it, so admit_decision never sets escalation_required
        // and the graph proceeds straight to the EarlyStop.
        let recorder = RecordingIntelligenceRecorder::default();
        let outcome = run_single_decision(0.9, &recorder).await;
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::EarlyStop(StopReason::AlreadySettled)
        ));
        assert_eq!(recorder.decisions.lock().unwrap().len(), 1);
        let acceptances = recorder.acceptances.lock().unwrap();
        assert_eq!(acceptances.len(), 1);
        assert_eq!(acceptances[0].1, "accepted");
        assert!(recorder.escalations.lock().unwrap().is_empty());
        assert!(recorder.verifications.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_decision_below_the_confidence_floor_is_escalated_not_accepted() {
        // 0.1 < StockReorderPriority's 0.4 floor: admit_decision sets
        // escalation_required, so the run stops for review before ever
        // reaching the EarlyStop node.
        let recorder = RecordingIntelligenceRecorder::default();
        let outcome = run_single_decision(0.1, &recorder).await;
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::ReviewRequired(_)
        ));
        let escalations = recorder.escalations.lock().unwrap();
        assert_eq!(escalations.len(), 1);
        assert_eq!(escalations[0].1, "review_required");
        assert!(escalations[0].2.is_some());
        assert!(
            recorder.acceptances.lock().unwrap().is_empty(),
            "a decision requiring escalation must not also be marked accepted"
        );
    }

    // ── AIH-15: the real answer gate, through the program runtime ──────────

    struct ScriptedGeneration(&'static str);

    #[async_trait]
    impl GenerationProvider for ScriptedGeneration {
        async fn generate(&self, _request: GenerationRequest) -> Result<GenerationResponse> {
            Ok(GenerationResponse {
                content: self.0.to_string(),
                model: "m".to_string(),
                provider: "p".to_string(),
                input_tokens: 1,
                output_tokens: 1,
            })
        }
    }

    struct ScriptedReasoning(std::sync::Mutex<Option<ReasoningOutcome>>);

    #[async_trait]
    impl ReasoningProvider for ScriptedReasoning {
        async fn reason(&self, _request: ReasoningRequest) -> Result<ReasoningOutcome> {
            Ok(self.0.lock().unwrap().take().expect("one scripted outcome"))
        }
    }

    struct EmptyCatalog;

    #[async_trait]
    impl crate::orchestrator::answer_gate::PassageCatalog for EmptyCatalog {
        async fn source_passages(
            &self,
            _organization_id: u64,
            _company_id: u64,
            _kind: &str,
            _source_key: &str,
        ) -> Result<Vec<crate::orchestrator::answer_gate::SourcePassage>> {
            Ok(Vec::new())
        }
    }

    fn gate_context() -> GovernedProgramContext {
        GovernedProgramContext {
            evidence: vec![EvidenceRef {
                kind: "governed_run_step".to_string(),
                id: "run:42:analytics".to_string(),
            }],
            ..context()
        }
    }

    fn generate_graph() -> DecisionGraph {
        DecisionGraph {
            entry: "input".to_string(),
            nodes: vec![
                GraphNode {
                    id: "input".to_string(),
                    depends_on: Vec::new(),
                    next: Some("answer".to_string()),
                    kind: DecisionNode::Compute(crate::orchestrator::decision_graph::ComputeNode {
                        function_ref: "program_input".to_string(),
                    }),
                },
                GraphNode {
                    id: "answer".to_string(),
                    depends_on: vec!["input".to_string()],
                    next: None,
                    kind: DecisionNode::Generate(
                        crate::orchestrator::decision_graph::GenerateNode {
                            format: "summary".to_string(),
                        },
                    ),
                },
            ],
        }
    }

    fn reason_graph() -> DecisionGraph {
        DecisionGraph {
            entry: "think".to_string(),
            nodes: vec![GraphNode {
                id: "think".to_string(),
                depends_on: Vec::new(),
                next: None,
                kind: DecisionNode::Reason(crate::orchestrator::decision_graph::ReasonNode {
                    allowed_proposal_kinds: vec![
                        crate::orchestrator::intelligence::PROPOSAL_KIND_FINAL_DRAFT.to_string(),
                    ],
                    max_iterations: 1,
                    loop_back_to: None,
                }),
            }],
        }
    }

    async fn run_with_real_gate(
        graph: &DecisionGraph,
        generation: &dyn GenerationProvider,
        reasoning: &dyn ReasoningProvider,
        recorder: &RecordingIntelligenceRecorder,
    ) -> GovernedProgramOutcome {
        use crate::orchestrator::answer_gate::{
            EvidenceBackedVerificationService, EvidenceGatedAnswerAdmission, GatePolicy, GateScope,
        };
        let decision_provider = FixedDecisionProvider(probability_response(0.9));
        let decision_types = InMemoryDecisionTypeRegistry::with_builtins();
        let precedent = InMemoryPrecedentStore::new();
        let admission = UnreachableCapabilityAdmission;
        let executor_svc = UnreachableCapabilityExecutor;
        let recovery = InMemoryExecutionRecovery::new();
        let approvals = RecordingApprovalCoordinator;
        let capabilities =
            GovernedCapabilityService::new(&admission, &executor_svc, &recovery, &approvals);
        let verification = EvidenceBackedVerificationService;
        let catalog = EmptyCatalog;
        let answer_admission = EvidenceGatedAnswerAdmission {
            scope: GateScope {
                organization_id: 9,
                company_id: 3,
                as_of_micros: 1_700_000_000_000_000,
                required_applicability: Vec::new(),
            },
            policy: GatePolicy::default(),
            catalog: &catalog,
            claim_checker: None,
            reviewed_claims: None,
        };
        let compute = BuiltinComputeService;
        let calibration = InMemoryCalibrationProfileStore::new();
        let executor = GovernedProgramExecutor {
            decision_provider: &decision_provider,
            checkpoint_store: None,
            decision_resolver: None,
            generation_provider: generation,
            reasoning_provider: reasoning,
            decision_types: &decision_types,
            precedent: &precedent,
            capabilities: &capabilities,
            verification: &verification,
            answer_admission: &answer_admission,
            compute: &compute,
            recorder,
            calibration: &calibration,
        };
        executor.run(graph, &gate_context()).await.unwrap()
    }

    #[tokio::test]
    async fn a_generated_answer_with_ungrounded_figures_requires_review() {
        let recorder = RecordingIntelligenceRecorder::default();
        let outcome = run_with_real_gate(
            &generate_graph(),
            &ScriptedGeneration("Revenue was $9,999.99 this quarter."),
            &UnreachableReasoningProvider,
            &recorder,
        )
        .await;
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::ReviewRequired(_)
        ));
        // The candidate remains available to the protected reviewer workflow,
        // but the stop state prevents it from being released as a completed answer.
        assert_eq!(
            outcome.final_content.as_deref(),
            Some("Revenue was $9,999.99 this quarter.")
        );
    }

    #[tokio::test]
    async fn a_claimless_generated_answer_requires_review() {
        let recorder = RecordingIntelligenceRecorder::default();
        let outcome = run_with_real_gate(
            &generate_graph(),
            &ScriptedGeneration("3 orders shipped in 2024."),
            &UnreachableReasoningProvider,
            &recorder,
        )
        .await;
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::ReviewRequired(_)
        ));
        assert_eq!(
            outcome.final_content.as_deref(),
            Some("3 orders shipped in 2024.")
        );
    }

    #[tokio::test]
    async fn a_reasoned_draft_citing_a_fabricated_passage_is_held_and_recorded_as_failed() {
        use crate::orchestrator::intelligence::{FinalDraft, MaterialClaim, PassageCitation};
        let draft = FinalDraft {
            content: "The standard rate applies.".to_string(),
            citations: vec![EvidenceRef {
                kind: "governed_run_step".to_string(),
                id: "run:42:analytics".to_string(),
            }],
            claims: vec![MaterialClaim {
                text: "standard rate applies".to_string(),
                support_refs: Vec::new(),
                supports: vec![PassageCitation {
                    kind: "policy".to_string(),
                    id: "vat-guide".to_string(),
                    source_version: "9".to_string(),
                    passage_key: "s1".to_string(),
                }],
            }],
            ..Default::default()
        };
        let reasoning = ScriptedReasoning(std::sync::Mutex::new(Some(
            ReasoningOutcome::FinalDraft(draft),
        )));
        let recorder = RecordingIntelligenceRecorder::default();
        let outcome = run_with_real_gate(
            &reason_graph(),
            &UnreachableGenerationProvider,
            &reasoning,
            &recorder,
        )
        .await;
        assert!(matches!(
            outcome.stop,
            GovernedProgramStop::ReviewRequired(_)
        ));
        // The draft is preserved for inspection but not released as complete.
        assert_eq!(
            outcome.final_content.as_deref(),
            Some("The standard rate applies.")
        );
        let verifications = recorder.verifications.lock().unwrap();
        assert_eq!(verifications.len(), 1);
        assert_eq!(verifications[0].1, "failed");
        let reason = verifications[0].2.as_deref().unwrap();
        assert!(reason.starts_with("[deterministic]"), "{reason}");
        assert!(
            reason.contains("does not resolve to a recorded passage"),
            "{reason}"
        );
    }

    #[test]
    fn recovery_attempts_are_strictly_bounded() {
        let mut counters = HashMap::new();
        assert_eq!(
            reserve_recovery_attempt(&mut counters, "repair".to_string(), 2),
            Some(1)
        );
        assert_eq!(
            reserve_recovery_attempt(&mut counters, "repair".to_string(), 2),
            Some(2)
        );
        assert_eq!(
            reserve_recovery_attempt(&mut counters, "repair".to_string(), 2),
            None
        );
        assert_eq!(counters.get("repair"), Some(&2));
    }

    #[test]
    fn polling_backoff_is_capped_and_attempt_bounded() {
        let backoffs = (1..=MAX_POLL_ATTEMPTS)
            .map(poll_backoff_ms)
            .collect::<Vec<_>>();
        assert_eq!(backoffs, vec![0, 50, 100, 200]);
        assert!(backoffs.iter().all(|delay| *delay <= POLL_MAX_BACKOFF_MS));
        assert_eq!(backoffs.iter().sum::<u64>(), 350);
    }

    #[test]
    fn recovery_classification_never_repairs_authorization_failures() {
        assert!(answer_reason_needs_retrieval(
            "claim is missing supporting evidence"
        ));
        assert!(answer_reason_is_repairable(
            "citation does not resolve to a recorded passage"
        ));
        for denied in [
            "source access denied",
            "evidence was revoked",
            "source is out of scope",
            "unauthorized",
        ] {
            assert!(!answer_reason_is_repairable(denied), "{denied}");
        }
    }
}
