use super::*;

fn metrics() -> GraduationMetrics {
    GraduationMetrics {
        decision_type: DecisionTypeRef {
            name: "Test".into(),
            version: 1,
        },
        applicability_fingerprint: "fp".into(),
        observed_cases: 50,
        verified_cases: 40,
        reviewed_cases: 20,
        correction_rate: 0.01,
        verified_outcome_rate: 0.9,
        provider_disagreement_rate: Some(0.02),
        shadow_cases: 20,
        decision_entropy: 0.05,
        precedent_consistency: 0.98,
        policy_stability_rate: Some(1.0),
        evidence_shape_stability: 1.0,
        candidate_set_stability: Some(1.0),
        average_cost_microunits: Some(12),
        average_latency_ms: Some(50),
    }
}

#[test]
fn eligibility_fails_closed_when_required_metric_is_unavailable() {
    let mut policy = GraduationPolicy::disabled();
    policy.enabled = true;
    policy.minimum_policy_stability = Some(0.95);
    let mut actual = metrics();
    actual.policy_stability_rate = None;
    let result = policy.evaluate(&actual);
    assert!(!result.eligible);
    assert!(result
        .reasons
        .iter()
        .any(|reason| reason.contains("unavailable")));
}

#[test]
fn stable_metrics_are_candidate_eligible_but_do_not_promote_anything() {
    let mut policy = GraduationPolicy::disabled();
    policy.enabled = true;
    policy.minimum_policy_stability = Some(0.95);
    let result = policy.evaluate(&metrics());
    assert!(result.eligible, "{:?}", result.reasons);
}

struct FixtureChoiceCandidate;

#[async_trait]
impl DeterministicDecisionCandidate for FixtureChoiceCandidate {
    fn implementation_ref(&self) -> &str {
        "fixture:choice-by-state@1"
    }

    fn decision_type(&self) -> DecisionTypeRef {
        DecisionTypeRef {
            name: "FixtureChoice".into(),
            version: 1,
        }
    }

    async fn evaluate(&self, request: &DecisionRequest) -> Result<DeterministicDecisionResponse> {
        let choice = request
            .bounded_state
            .get("deterministic_choice")
            .and_then(Value::as_str)
            .context("deterministic_choice missing")?;
        Ok(DeterministicDecisionResponse {
            kind: DecisionKind::Choice,
            choice: Some(choice.to_string()),
            score: None,
            probability: None,
            rationale: None,
        })
    }
}

struct FixtureProbabilityCandidate;

#[async_trait]
impl DeterministicDecisionCandidate for FixtureProbabilityCandidate {
    fn implementation_ref(&self) -> &str {
        "fixture:probability-by-state@1"
    }

    fn decision_type(&self) -> DecisionTypeRef {
        DecisionTypeRef {
            name: "FixtureProbability".into(),
            version: 1,
        }
    }

    async fn evaluate(&self, request: &DecisionRequest) -> Result<DeterministicDecisionResponse> {
        let probability = request
            .bounded_state
            .get("deterministic_probability")
            .and_then(Value::as_f64)
            .context("deterministic_probability missing")?;
        Ok(DeterministicDecisionResponse {
            kind: DecisionKind::Probability,
            choice: None,
            score: None,
            probability: Some(probability),
            rationale: None,
        })
    }
}

#[tokio::test]
async fn deterministic_graduation_conformance_suite() {
    let registry = DeterministicCandidateRegistry::default();
    registry.register(Arc::new(FixtureChoiceCandidate)).unwrap();
    registry
        .register(Arc::new(FixtureProbabilityCandidate))
        .unwrap();
    run_reviewed_fixture_suite(&registry, REVIEWED_GRADUATION_FIXTURES)
        .await
        .unwrap();
}

#[test]
fn production_deterministic_catalog_is_process_stable_and_versioned() {
    let first = production_deterministic_candidates() as *const _;
    let second = production_deterministic_candidates() as *const _;
    assert_eq!(first, second);
    assert!(production_deterministic_candidates()
        .get("deterministic:report-attention-input-probability@1")
        .is_some());
    assert!(production_deterministic_candidates()
        .get("deterministic:payment-disposition-input@1")
        .is_some());
}

struct FixedDeterministicCandidate;

#[async_trait]
impl DeterministicDecisionCandidate for FixedDeterministicCandidate {
    fn implementation_ref(&self) -> &str {
        "deterministic:test@1"
    }

    fn decision_type(&self) -> DecisionTypeRef {
        DecisionTypeRef {
            name: "Test".into(),
            version: 1,
        }
    }

    async fn evaluate(&self, _request: &DecisionRequest) -> Result<DeterministicDecisionResponse> {
        Ok(DeterministicDecisionResponse {
            kind: DecisionKind::Choice,
            choice: Some("a".into()),
            score: None,
            probability: None,
            rationale: None,
        })
    }
}

struct RecordingShadowRecorder {
    calls: std::sync::Mutex<Vec<DeterministicShadowEvidence>>,
}

#[async_trait]
impl DeterministicShadowRecorder for RecordingShadowRecorder {
    async fn record(
        &self,
        _organization_id: u64,
        _company_id: u64,
        _run_id: u64,
        _decision_type: &DecisionTypeRef,
        _request: &DecisionRequest,
        evidence: &DeterministicShadowEvidence,
    ) -> Result<()> {
        self.calls.lock().unwrap().push(evidence.clone());
        Ok(())
    }
}

fn shadow_request() -> DecisionRequest {
    DecisionRequest {
        decision_type: DecisionTypeRef {
            name: "Test".into(),
            version: 1,
        },
        kind: DecisionKind::Choice,
        question: "pick".into(),
        bounded_state: json!({}),
        candidates: vec!["a".into(), "b".into()],
        precedent: vec![],
        evidence: vec![],
    }
}

#[tokio::test]
async fn deterministic_shadow_uses_exact_request_and_has_zero_authority() {
    let registry = DeterministicCandidateRegistry::default();
    registry
        .register(Arc::new(FixedDeterministicCandidate))
        .unwrap();
    let recorder = RecordingShadowRecorder {
        calls: std::sync::Mutex::new(Vec::new()),
    };
    let evaluator = DeterministicShadowEvaluator {
        registry: &registry,
        recorder: &recorder,
    };
    let production = DecisionResponse {
        kind: DecisionKind::Choice,
        choice: Some("a".into()),
        score: None,
        probability: None,
        confidence: Some(0.9),
        rationale: None,
        model: "m".into(),
        provider: "p".into(),
        input_tokens: 1,
        output_tokens: 1,
    };
    let evidence = evaluator
        .evaluate(
            1,
            2,
            3,
            "pattern:test@1",
            "deterministic:test@1",
            &shadow_request(),
            &production,
            &DecisionConformancePolicy {
                numeric_tolerance: NumericTolerance {
                    absolute: 0.0,
                    relative: 0.0,
                },
                threshold_gate: None,
                calibration_profile: None,
            },
        )
        .await
        .unwrap();
    assert_eq!(evidence.exact_match, Some(true));
    assert_eq!(evidence.conformant, Some(true));
    assert_eq!(recorder.calls.lock().unwrap().len(), 1);
}

#[test]
fn deterministic_registry_rejects_duplicate_implementation_refs() {
    let registry = DeterministicCandidateRegistry::default();
    registry
        .register(Arc::new(FixedDeterministicCandidate))
        .unwrap();
    assert!(registry
        .register(Arc::new(FixedDeterministicCandidate))
        .is_err());
}

#[test]
fn probability_can_be_within_tolerance_but_fail_gate_disposition() {
    let request = DecisionRequest {
        decision_type: DecisionTypeRef {
            name: "Test".into(),
            version: 1,
        },
        kind: DecisionKind::Probability,
        question: "probability".into(),
        bounded_state: json!({}),
        candidates: vec![],
        precedent: vec![],
        evidence: vec![],
    };
    let production = DecisionResponse {
        kind: DecisionKind::Probability,
        choice: None,
        score: None,
        probability: Some(0.51),
        confidence: None,
        rationale: None,
        model: "m".into(),
        provider: "p".into(),
        input_tokens: 1,
        output_tokens: 1,
    };
    let deterministic = DeterministicDecisionResponse {
        kind: DecisionKind::Probability,
        choice: None,
        score: None,
        probability: Some(0.49),
        rationale: None,
    };
    let comparison = compare_conformance(
        &request,
        &production,
        &deterministic,
        &DecisionConformancePolicy {
            numeric_tolerance: NumericTolerance {
                absolute: 0.05,
                relative: 0.0,
            },
            threshold_gate: Some(ThresholdGatePolicy {
                name: "route".into(),
                hard_stop_at_least: Some(0.5),
                continue_below: Some(0.5),
                require_calibrated: false,
            }),
            calibration_profile: None,
        },
    )
    .unwrap();
    assert_eq!(comparison.tolerance_match, Some(true));
    assert_eq!(comparison.gate_disposition_match, Some(false));
    assert!(!comparison.conformant);
}

#[test]
fn calibrated_gate_disposition_is_compared_after_calibration() {
    use super::super::probabilistic::CalibrationProfileRef;

    let request = DecisionRequest {
        decision_type: DecisionTypeRef {
            name: "Test".into(),
            version: 1,
        },
        kind: DecisionKind::Probability,
        question: "probability".into(),
        bounded_state: json!({}),
        candidates: vec![],
        precedent: vec![],
        evidence: vec![],
    };
    let production = DecisionResponse {
        kind: DecisionKind::Probability,
        choice: None,
        score: None,
        probability: Some(0.8),
        confidence: None,
        rationale: None,
        model: "m".into(),
        provider: "p".into(),
        input_tokens: 1,
        output_tokens: 1,
    };
    let deterministic = DeterministicDecisionResponse {
        kind: DecisionKind::Probability,
        choice: None,
        score: None,
        probability: Some(0.75),
        rationale: None,
    };
    let profile = CalibrationProfile {
        profile_ref: CalibrationProfileRef {
            name: "identity".into(),
            version: 1,
        },
        breakpoints: vec![(0.0, 0.0), (1.0, 1.0)],
    };
    let comparison = compare_conformance(
        &request,
        &production,
        &deterministic,
        &DecisionConformancePolicy {
            numeric_tolerance: NumericTolerance {
                absolute: 0.1,
                relative: 0.0,
            },
            threshold_gate: Some(ThresholdGatePolicy {
                name: "route".into(),
                hard_stop_at_least: Some(0.7),
                continue_below: Some(0.4),
                require_calibrated: true,
            }),
            calibration_profile: Some(profile),
        },
    )
    .unwrap();
    assert_eq!(comparison.gate_disposition_match, Some(true));
    assert!(comparison.conformant);
}

struct NoopModelShadowRecorder;

#[async_trait]
impl ModelShadowRecorder for NoopModelShadowRecorder {
    async fn record_model_shadow(
        &self,
        _organization_id: u64,
        _company_id: u64,
        _run_id: u64,
        _request: &DecisionRequest,
        _response: Result<&DecisionResponse, &str>,
    ) -> Result<()> {
        Ok(())
    }
}

struct FixedResolutionPolicy {
    resolution: Option<PromotedDeterministicResolution>,
}

#[async_trait]
impl DecisionResolutionPolicy for FixedResolutionPolicy {
    async fn resolve(
        &self,
        _context: &DecisionResolutionContext,
        _request: &DecisionRequest,
    ) -> Result<Option<PromotedDeterministicResolution>> {
        Ok(self.resolution.clone())
    }
}

struct FailingModel;

#[async_trait]
impl super::super::intelligence::DecisionProvider for FailingModel {
    async fn decide(&self, _request: DecisionRequest) -> Result<DecisionResponse> {
        bail!("model shadow failed")
    }
}

#[test]
fn authority_downgrade_is_stepwise_and_never_promotes() {
    assert_eq!(
        next_lower_authority(DecisionExecutionMode::DeterministicOnly),
        Some(DecisionExecutionMode::DeterministicPrimaryModelShadow)
    );
    assert_eq!(
        next_lower_authority(DecisionExecutionMode::DeterministicPrimaryModelShadow),
        Some(DecisionExecutionMode::ModelPrimary)
    );
    assert_eq!(
        next_lower_authority(DecisionExecutionMode::ModelPrimary),
        None
    );
}

#[test]
fn persisted_rollback_can_only_lower_authority() {
    assert_eq!(
        lower_authority(
            DecisionExecutionMode::DeterministicOnly,
            Some(DecisionExecutionMode::DeterministicPrimaryModelShadow),
        ),
        DecisionExecutionMode::DeterministicPrimaryModelShadow
    );
    assert_eq!(
        lower_authority(
            DecisionExecutionMode::DeterministicPrimaryModelShadow,
            Some(DecisionExecutionMode::ModelPrimary),
        ),
        DecisionExecutionMode::ModelPrimary
    );
    assert_eq!(
        lower_authority(
            DecisionExecutionMode::ModelPrimary,
            Some(DecisionExecutionMode::DeterministicOnly),
        ),
        DecisionExecutionMode::ModelPrimary
    );
}

#[tokio::test]
async fn deterministic_primary_remains_live_when_model_shadow_fails() {
    let registry = DeterministicCandidateRegistry::default();
    registry
        .register(Arc::new(FixedDeterministicCandidate))
        .unwrap();
    let policy = FixedResolutionPolicy {
        resolution: Some(PromotedDeterministicResolution {
            mode: DecisionExecutionMode::DeterministicPrimaryModelShadow,
            pattern_ref: "pattern:test@1".into(),
            implementation_ref: "deterministic:test@1".into(),
        }),
    };
    let resolver = GovernedDecisionResolver {
        policy: &policy,
        candidates: &registry,
        model: &FailingModel,
        model_shadow_recorder: &NoopModelShadowRecorder,
        drift_monitor: None,
        rollback_recorder: None,
    };
    let response = resolver
        .decide(
            &DecisionResolutionContext {
                organization_id: 1,
                company_id: 2,
                run_id: 3,
                program_ref: "skill:test@1".into(),
                step_id: "decision".into(),
            },
            shadow_request(),
        )
        .await
        .unwrap();
    assert_eq!(response.provider, "deterministic");
    assert_eq!(response.choice.as_deref(), Some("a"));
}

#[test]
fn pattern_proposal_requires_matching_fingerprint_and_keeps_metric_snapshot() {
    let applicability = PatternApplicabilityEvidence {
        schema_version: 1,
        applicability_fingerprint: "fp".into(),
        company_id: 2,
        program_ref: "skill:test@1".into(),
        step_id: "decision".into(),
        context_fingerprint: "context".into(),
        candidate_set_hash: "candidates".into(),
        evidence_shape: "amount:number".into(),
        graduation_policy_ref: "decision-type:Test@1/graduation".into(),
        material_policy_refs: vec![],
    };
    let candidate = GraduationCandidate {
        decision_type: metrics().decision_type.clone(),
        applicability_fingerprint: "fp".into(),
        supporting_case_ids: vec![1, 2],
        dominant_selected: serde_json::json!("a"),
        applicability: applicability.clone(),
        proposed_expression_kind: DeterministicExpressionKind::LookupPolicy,
        metrics: metrics(),
    };
    let proposal =
        DecisionPatternProposal::from_candidate("test-pattern", &candidate, applicability).unwrap();
    assert_eq!(proposal.metrics.observed_cases, 50);
    assert_eq!(proposal.metrics.correction_rate, 0.01);
}

#[test]
fn entropy_is_zero_for_identical_outputs_and_one_for_balanced_binary_outputs() {
    let a = serde_json::json!("a");
    let b = serde_json::json!("b");
    assert_eq!(normalized_entropy([&a, &a, &a].into_iter()), 0.0);
    assert!((normalized_entropy([&a, &b].into_iter()) - 1.0).abs() < 1e-9);
}

#[test]
fn evidence_shape_stability_ignores_values_but_not_types_or_keys() {
    let a = serde_json::json!({"amount": 10, "currency": "EUR"});
    let b = serde_json::json!({"amount": 20, "currency": "USD"});
    let c = serde_json::json!({"amount": "20", "currency": "USD"});
    assert_eq!(dominant_shape_ratio([&a, &b].into_iter()), 1.0);
    assert!(dominant_shape_ratio([&a, &b, &c].into_iter()) > 0.5);
}
