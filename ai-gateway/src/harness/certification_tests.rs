use super::*;
use crate::harness::{
    manifest::RiskClass,
    release_registry::{CandidateFixture, CandidateSkillVersion},
};
use std::sync::atomic::{AtomicBool, Ordering};

struct EchoInputAdapter;

#[async_trait]
impl CandidateCertificationAdapter for EchoInputAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        version.skill_key == "echo" && version.version.starts_with("1.")
    }

    async fn execute(
        &self,
        request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        Ok(CandidateExecution {
            actual_output: request.input,
            executor_run_id: Some("adapter-run-42".to_string()),
            metadata: None,
        })
    }
}

struct CancellationProbeAdapter {
    cancelled: Arc<AtomicBool>,
}

struct CancellationSignal(Arc<AtomicBool>);

impl Drop for CancellationSignal {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

#[async_trait]
impl CandidateCertificationAdapter for CancellationProbeAdapter {
    fn supports(&self, version: &CandidateSkillVersion) -> bool {
        version.skill_key == "echo"
    }

    async fn execute(
        &self,
        _request: CandidateExecutionRequest,
    ) -> Result<CandidateExecution, CertificationExecutionError> {
        let _cancellation_signal = CancellationSignal(self.cancelled.clone());
        std::future::pending().await
    }
}

fn candidate(expected_output: Value) -> CandidateCertificationInputs {
    CandidateCertificationInputs {
        version: CandidateSkillVersion {
            id: 3,
            organization_id: 7,
            skill_id: 11,
            skill_key: "echo".to_string(),
            version: "1.0.0".to_string(),
            manifest_json: serde_json::json!({"skill_key": "echo"}),
            source_hash: format!("sha256:{}", "a".repeat(64)),
            risk: RiskClass::Green,
            max_steps: 1,
            max_tool_calls: 1,
            permissions: vec![],
            resources: vec![],
            output_types: vec!["application/json".to_string()],
        },
        fixture: CandidateFixture {
            id: 5,
            organization_id: 7,
            skill_id: 11,
            fixture_key: "echo-1".to_string(),
            input: serde_json::json!({"source": "executed"}),
            expected_output,
        },
    }
}

fn environment(dataset: Value, virtual_files: Value) -> CandidateCertificationEnvironment {
    CandidateCertificationEnvironment {
        id: 13,
        organization_id: 7,
        skill_id: 11,
        fixture_id: 5,
        dataset,
        virtual_files,
        environment_fingerprint: format!("sha256:{}", "e".repeat(64)),
    }
}

fn empty_environment() -> CandidateCertificationEnvironment {
    environment(serde_json::json!({}), serde_json::json!({}))
}

fn built_in_candidate(skill_key: &str, source_hash_byte: char) -> CandidateCertificationInputs {
    let mut candidate = candidate(serde_json::json!({"items": []}));
    candidate.version.skill_key = skill_key.to_string();
    candidate.version.source_hash = format!("sha256:{}", source_hash_byte.to_string().repeat(64));
    candidate.version.manifest_json = serde_json::json!({
        "skill_key": skill_key,
        "source_hash": candidate.version.source_hash,
        "version": "1.0.0"
    });
    candidate.fixture.input = match skill_key {
        "report_composer" => serde_json::json!({
            "companyId": 8,
            "date": "2026-07-10",
            "reportKey": "daily_business_summary_v1",
            "timezone": "UTC"
        }),
        "low_stock" => serde_json::json!({
            "location_id": null,
            "threshold": 5.0
        }),
        _ => Value::Null,
    };
    candidate.version.resources = match skill_key {
        "report_composer" => vec![REPORT_COMPOSER_RESOURCE.to_string()],
        "low_stock" => vec![LOW_STOCK_RESOURCE.to_string()],
        _ => Vec::new(),
    };
    candidate.version.output_types = match skill_key {
        "report_composer" => vec![report_composer::REPORT_COMPOSER_OUTPUT_TYPE.to_string()],
        "low_stock" => vec![low_stock::LOW_STOCK_OUTPUT_TYPE.to_string()],
        _ => vec!["application/json".to_string()],
    };
    candidate
}

fn low_stock_environment() -> CandidateCertificationEnvironment {
    environment(
        serde_json::json!({
            (LOW_STOCK_RESOURCE): {
                "organizationId": 7,
                "companyId": 8,
                "data": {
                    "products": [{
                        "organizationId": 7,
                        "companyId": 8,
                        "id": 20,
                        "defaultCode": "W-20",
                        "name": "Widget",
                        "reorderingMinQty": 5.0
                    }],
                    "stockQuants": [{
                        "organizationId": 7,
                        "companyId": 8,
                        "productId": 20,
                        "locationId": 4,
                        "quantity": 2.0
                    }]
                }
            }
        }),
        serde_json::json!({}),
    )
}

fn report_environment() -> CandidateCertificationEnvironment {
    let preview = serde_json::json!({
        "organizationId": 7,
        "companyId": 8,
        "content": {
            "currency": {"currencyId": 1, "minorUnitScale": 2},
            "report": {
                "totals": {
                    "salesGross": {"minorUnits": 1000},
                    "purchasesGross": {"minorUnits": 300},
                    "receipts": {"minorUnits": 900},
                    "disbursements": {"minorUnits": 200},
                    "feesAndTax": {"minorUnits": 100},
                    "netCashFlow": {"minorUnits": 700}
                }
            }
        }
    })
    .to_string();
    environment(
        serde_json::json!({}),
        serde_json::json!({(REPORT_PREVIEW_FIXTURE_PATH): preview}),
    )
}

#[tokio::test]
async fn adapter_receives_input_but_not_expected_output() {
    let registry = CandidateAdapterRegistry::new(vec![Arc::new(EchoInputAdapter)]);
    let result = registry
        .execute(
            candidate(serde_json::json!({"source": "self-attested"})),
            empty_environment(),
            7,
            8,
        )
        .await
        .expect("supported adapter should execute");

    assert_eq!(
        result.actual_output,
        serde_json::json!({"source": "executed"})
    );
}

#[tokio::test]
async fn timed_out_adapter_is_cancelled_and_never_returns_a_pass() {
    let cancelled = Arc::new(AtomicBool::new(false));
    let registry = CandidateAdapterRegistry::new(vec![Arc::new(CancellationProbeAdapter {
        cancelled: cancelled.clone(),
    })]);

    let result = execute_with_timeout(
        &registry,
        candidate(serde_json::json!({"source": "must-not-pass"})),
        empty_environment(),
        7,
        8,
        Duration::from_millis(1),
    )
    .await;

    assert_eq!(result, Err(CertificationExecutionError::Timeout));
    assert!(
        cancelled.load(Ordering::SeqCst),
        "timeout must drop the in-flight adapter future"
    );
    let (error_code, reason) = execution_failure(&CertificationExecutionError::Timeout);
    assert_eq!(error_code, "certification_timeout");
    assert_eq!(reason, CERTIFICATION_TIMEOUT_REASON);
    assert!(
        reason.len() < 128,
        "terminal timeout reason must be bounded"
    );
}

#[test]
fn polling_filters_terminal_rows_before_applying_the_batch_limit() {
    let row = |id, status| {
        serde_json::json!({
            "id":id,"organizationId":1,"companyId":1,"skillId":1,
            "skillVersionId":1,"fixtureId":1,"status":status,
        })
    };
    let rows = vec![
        row(1, "Completed"),
        row(2, "Errored"),
        row(4, "Running"),
        row(3, "Queued"),
    ];
    let selected = select_claim_candidates(&rows, 2).expect("valid queue rows");
    assert_eq!(
        selected.iter().map(|r| r.id).collect::<Vec<_>>(),
        vec![3, 4]
    );
    assert_eq!(
        select_claim_candidates(&rows, 1).expect("valid queue rows")[0].id,
        3
    );
    assert!(select_claim_candidates(&[row(5, "Unknown")], 1).is_err());
}

#[test]
fn polling_decodes_native_sats_queue_status_before_selection() {
    let mut elements = [
        "id",
        "organization_id",
        "company_id",
        "skill_id",
        "skill_version_id",
        "fixture_id",
    ]
    .into_iter()
    .map(|name| serde_json::json!({"name":{"some":name},"algebraic_type":{"U64":[]}}))
    .collect::<Vec<_>>();
    let variants = ["queued", "running", "completed", "errored"]
        .into_iter()
        .map(|name| serde_json::json!({"name":{"some":name},"algebraic_type":{"Product":{"elements":[]}}}))
        .collect::<Vec<_>>();
    elements.push(serde_json::json!({"name":{"some":"status"},"algebraic_type":{"Sum":{"variants":variants}}}));
    let response = serde_json::json!([{
        "schema":{"elements":elements},
        "rows":[[1,1,1,1,1,1,[2,[]]],[2,1,1,1,1,1,[0,[]]],[3,1,1,1,1,1,[1,[]]]]
    }]);
    let rows =
        stdb_client::parse_sats_sql_response(&response.to_string()).expect("native SATS rows");
    let selected = select_claim_candidates(&rows, 100).expect("decoded queue rows");
    assert_eq!(
        selected.iter().map(|r| r.id).collect::<Vec<_>>(),
        vec![2, 3]
    );
}

#[test]
fn polling_advances_bounded_id_windows_and_wraps_at_the_tail() {
    let sql = claim_candidate_sql(100, 200);
    assert!(sql.contains("id > 100 AND id <= 200 LIMIT 100"));
    assert!(!sql.contains("status ="));
    assert_eq!(next_scan_cursor(200, true), 200);
    assert_eq!(next_scan_cursor(200, false), 0);
    assert_eq!(next_scan_cursor(u64::MAX, false), 0);
}

#[test]
fn invalid_adapter_run_id_falls_back_to_the_worker_run_id() {
    let worker_run_id = "certification:trusted";

    assert_eq!(
        trusted_executor_run_id(Some("adapter-run-42"), worker_run_id),
        "adapter-run-42"
    );
    assert_eq!(
        trusted_executor_run_id(
            Some(&"x".repeat(MAX_EXECUTOR_RUN_ID_LEN + 1)),
            worker_run_id
        ),
        worker_run_id
    );
    assert_eq!(
        trusted_executor_run_id(Some("adapter\nforged"), worker_run_id),
        worker_run_id
    );
    assert_eq!(
        trusted_executor_run_id(Some(" padded "), worker_run_id),
        worker_run_id
    );
}

#[test]
fn reducer_failure_fields_are_sanitized_and_byte_bounded() {
    let error_code = bounded_error_code(&format!(
        " Adapter Failed /\n{} ",
        "X".repeat(MAX_ERROR_CODE_LEN + 20)
    ));
    let reason = bounded_failure_reason(&format!(" adapter\u{0000} failure {}", "é".repeat(5_000)));

    assert!(valid_reducer_text(&error_code, MAX_ERROR_CODE_LEN));
    assert!(error_code
        .chars()
        .all(|character| character.is_ascii_lowercase()
            || character.is_ascii_digit()
            || matches!(character, '_' | '-')));
    assert!(reason.len() <= MAX_FAILURE_REASON_LEN);
    assert!(!reason.chars().any(char::is_control));
    assert!(!reason.is_empty());
}

#[test]
fn oversized_adapter_metadata_is_replaced_by_a_bounded_digest() {
    let metadata = serde_json::json!({
        "untrusted": "x".repeat(MAX_METADATA_LEN + 1),
    });
    let bounded =
        bounded_adapter_metadata(Some(&metadata)).expect("metadata should remain attributable");
    let parsed: Value = serde_json::from_str(&bounded).expect("summary should remain JSON");

    assert!(bounded.len() <= MAX_METADATA_LEN);
    assert_eq!(parsed["metadataOmitted"], true);
    assert!(parsed["metadataSha256"].as_str().is_some_and(valid_sha256));
}

#[tokio::test]
async fn unsupported_candidate_fails_closed() {
    let registry = CandidateAdapterRegistry::default();
    let candidate = candidate(serde_json::json!({"source": "executed"}));
    let error = registry
        .execute(candidate, empty_environment(), 7, 8)
        .await
        .expect_err("empty registry must deny execution");

    assert_eq!(
        error,
        CertificationExecutionError::UnsupportedSkill {
            skill_key: "echo".to_string(),
            version: "1.0.0".to_string(),
        }
    );
}

#[tokio::test]
async fn report_composer_rejects_a_source_hash_not_bound_to_the_adapter() {
    let registry = CandidateAdapterRegistry::production();
    let candidate = built_in_candidate("report_composer", 'a');
    let error = registry
        .execute(candidate, report_environment(), 7, 8)
        .await
        .expect_err("source mismatch must fail closed");

    assert!(matches!(
        error,
        CertificationExecutionError::UnsupportedSkill { ref skill_key, .. }
            if skill_key == "report_composer"
    ));
}

#[test]
fn new_skill_versions_bind_to_existing_adapters_without_a_harness_release() {
    let mut report = built_in_candidate("report_analysis", 'a').version;
    report.version = "1.4.2".into();
    report.source_hash = report_analysis_certification_bundle_hash();
    assert!(ReportAnalysisCertificationAdapter.supports(&report));
    report.version = "2.0.0".into();
    assert!(!ReportAnalysisCertificationAdapter.supports(&report));
    report.version = "1.4.2".into();
    report.source_hash = format!("sha256:{}", "f".repeat(64));
    assert!(!ReportAnalysisCertificationAdapter.supports(&report));

    let mut stock = built_in_candidate("low_stock", 'b').version;
    stock.version = "1.0.9".into();
    stock.source_hash = low_stock_certification_bundle_hash();
    assert!(LowStockCertificationAdapter.supports(&stock));
    let mut composer = built_in_candidate("report_composer", 'c').version;
    composer.version = "1.2.0".into();
    composer.source_hash = report_composer_certification_bundle_hash();
    assert!(ReportComposerCertificationAdapter.supports(&composer));
}

#[tokio::test]
async fn low_stock_rejects_a_source_hash_not_bound_to_the_adapter() {
    let registry = CandidateAdapterRegistry::production();
    let candidate = built_in_candidate("low_stock", 'b');
    let error = registry
        .execute(candidate, low_stock_environment(), 7, 8)
        .await
        .expect_err("source mismatch must fail closed");

    assert!(matches!(
        error,
        CertificationExecutionError::UnsupportedSkill { ref skill_key, .. }
            if skill_key == "low_stock"
    ));
}

#[tokio::test]
async fn low_stock_executes_only_the_pinned_scoped_dataset() {
    let registry = CandidateAdapterRegistry::production();
    let mut candidate = built_in_candidate("low_stock", '0');
    candidate.version.source_hash = low_stock_certification_bundle_hash();

    let result = registry
        .execute(candidate, low_stock_environment(), 7, 8)
        .await
        .expect("bound low-stock adapter should execute");

    assert_eq!(result.actual_output["items"][0]["product_id"], 20);
    assert_eq!(
        result
            .metadata
            .as_ref()
            .and_then(|value| value.get("certificationEnvironmentId"))
            .and_then(Value::as_u64),
        Some(13)
    );
    assert_eq!(
        result
            .metadata
            .as_ref()
            .and_then(|value| value.pointer("/policyEvidence/outcome"))
            .and_then(Value::as_str),
        Some("allow")
    );
}

#[tokio::test]
async fn report_composer_executes_only_the_pinned_virtual_preview() {
    let registry = CandidateAdapterRegistry::production();
    let mut candidate = built_in_candidate("report_composer", '0');
    candidate.version.source_hash = report_composer_certification_bundle_hash();

    let result = registry
        .execute(candidate, report_environment(), 7, 8)
        .await
        .expect("bound report adapter should execute");

    assert_eq!(result.actual_output["items"][0]["companyId"], 8);
    assert_eq!(result.actual_output["items"][0]["valueMinorUnits"], 1000);
}

#[tokio::test]
async fn built_in_execution_does_not_depend_on_expected_output() {
    let registry = CandidateAdapterRegistry::production();
    let mut left = built_in_candidate("low_stock", '0');
    left.version.source_hash = low_stock_certification_bundle_hash();
    let mut right = left.clone();
    left.fixture.expected_output = serde_json::json!({"items": []});
    right.fixture.expected_output = serde_json::json!({"items": [{"copied": "must never happen"}]});

    let left_output = registry
        .execute(left, low_stock_environment(), 7, 8)
        .await
        .expect("first execution");
    let right_output = registry
        .execute(right, low_stock_environment(), 7, 8)
        .await
        .expect("second execution");

    assert_eq!(left_output.actual_output, right_output.actual_output);
}

#[tokio::test]
async fn candidate_policy_drift_fails_closed() {
    let registry = CandidateAdapterRegistry::production();
    let mut red = built_in_candidate("low_stock", '0');
    red.version.source_hash = low_stock_certification_bundle_hash();
    red.version.risk = RiskClass::Red;
    assert!(matches!(
        registry
            .execute(red, low_stock_environment(), 7, 8)
            .await,
        Err(CertificationExecutionError::Adapter(message))
            if message.contains("canonical policy denied")
    ));

    let mut invalid_limit = built_in_candidate("low_stock", '0');
    invalid_limit.version.source_hash = low_stock_certification_bundle_hash();
    invalid_limit.version.max_tool_calls = 0;
    assert!(matches!(
        registry
            .execute(invalid_limit, low_stock_environment(), 7, 8)
            .await,
        Err(CertificationExecutionError::Adapter(message))
            if message.contains("invalid execution limits")
    ));

    let mut missing_resource = built_in_candidate("low_stock", '0');
    missing_resource.version.source_hash = low_stock_certification_bundle_hash();
    missing_resource.version.resources.clear();
    assert!(matches!(
        registry
            .execute(missing_resource, low_stock_environment(), 7, 8)
            .await,
        Err(CertificationExecutionError::Adapter(message))
            if message.contains("does not declare")
    ));
}

#[test]
fn evidence_hash_is_sha256_prefixed_and_key_order_stable() {
    let left = hash_value(&serde_json::json!({"actual": {"a": 1, "b": 2}}));
    let right = hash_value(&serde_json::json!({"actual": {"b": 2, "a": 1}}));

    assert_eq!(left, right);
    assert_eq!(left.len(), "sha256:".len() + 64);
}

#[test]
fn evidence_hash_preserves_canonical_json_golden_vector() {
    let value = serde_json::json!({"z": false, "n": -7, "a": [3, 1, {"z": "é\n\"", "a": null}]});
    assert_eq!(
        hash_value(&value),
        "sha256:a42c8067e7ddb3cd4e102f6b8ba61ef954aa74210de0fa10b1b10fc48a8c2c80"
    );
}

#[test]
fn sha256_matches_known_vector() {
    assert_eq!(
        sha256_prefixed(b"abc"),
        "sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
}

#[test]
fn parses_claimed_request_and_runtime_profile() {
    let request = parse_request(&serde_json::json!({
        "id": 1,
        "organizationId": 2,
        "companyId": 3,
        "skillId": 4,
        "skillVersionId": 5,
        "fixtureId": 6,
        "runtimeProfileId": 7,
        "certificationEnvironmentId": 8
    }))
    .expect("request should parse");
    let profile = parse_runtime_profile(&serde_json::json!({
        "id": 7,
        "organization_id": 2,
        "runtime_hash": format!("sha256:{}", "a".repeat(64))
    }))
    .expect("profile should parse");

    assert_eq!(request.runtime_profile_id, Some(profile.id));
    assert_eq!(request.certification_environment_id, Some(8));
    assert_eq!(profile.organization_id, request.organization_id);
}

#[test]
fn rejects_runtime_profile_with_unprefixed_hash() {
    let error = parse_runtime_profile(&serde_json::json!({
        "id": 7,
        "organization_id": 2,
        "runtime_hash": "a".repeat(64)
    }))
    .expect_err("unprefixed runtime hash must fail");

    assert!(error.to_string().contains("runtime profile hash"));
}

#[test]
fn claimed_profile_must_match_the_executor_build() {
    let profile = CertificationRuntimeProfile {
        id: 1,
        organization_id: 2,
        runtime_hash: format!("sha256:{}", "a".repeat(64)),
    };

    assert!(runtime_profile_matches(&profile, &profile.runtime_hash));
    assert!(!runtime_profile_matches(
        &profile,
        &format!("sha256:{}", "b".repeat(64))
    ));
}

#[test]
fn policy_hash_changes_with_company_scope() {
    let candidate = candidate(serde_json::json!({"source": "executed"}));
    let request = CertificationRequest {
        id: 1,
        organization_id: 7,
        company_id: 8,
        skill_id: 11,
        skill_version_id: 3,
        fixture_id: 5,
        runtime_profile_id: Some(9),
        certification_environment_id: Some(13),
    };
    let left = policy_snapshot_hash(&request, &candidate);
    let right = policy_snapshot_hash(
        &CertificationRequest {
            company_id: 99,
            ..request
        },
        &candidate,
    );

    assert_ne!(left, right);
}

#[test]
fn enforced_policy_hash_binds_the_actual_policy_evidence() {
    let candidate = candidate(serde_json::json!({"source": "executed"}));
    let request = CertificationRequest {
        id: 1,
        organization_id: 7,
        company_id: 8,
        skill_id: 11,
        skill_version_id: 3,
        fixture_id: 5,
        runtime_profile_id: Some(9),
        certification_environment_id: Some(13),
    };
    let execution = |result_hash: &str| CandidateExecution {
        actual_output: serde_json::json!({"items": []}),
        executor_run_id: None,
        metadata: Some(serde_json::json!({
            "policyEvidence": {
                "decisionHashes": {"request_hash": "one"},
                "outcome": "allow",
                "resultHash": result_hash,
            }
        })),
    };

    assert_ne!(
        enforced_policy_snapshot_hash(&request, &candidate, &execution("first")),
        enforced_policy_snapshot_hash(&request, &candidate, &execution("second"))
    );
}

#[test]
fn failure_evidence_uses_the_exact_pinned_environment_hash() {
    let request = CertificationRequest {
        id: 1,
        organization_id: 7,
        company_id: 8,
        skill_id: 11,
        skill_version_id: 3,
        fixture_id: 5,
        runtime_profile_id: Some(9),
        certification_environment_id: Some(13),
    };
    let pinned = format!("sha256:{}", "d".repeat(64));
    let hashes = failure_hashes(&request, &pinned, "test_failure", "denied", "run-1");

    assert_eq!(hashes.environment, pinned);
}

#[test]
fn certification_payloads_match_pinned_native_fields_and_option_encoding() {
    let request = CertificationRequest {
        id: 1,
        organization_id: 7,
        company_id: 8,
        skill_id: 11,
        skill_version_id: 3,
        fixture_id: 5,
        runtime_profile_id: Some(9),
        certification_environment_id: Some(13),
    };
    let hashes = CertificationEvidenceHashes {
        environment: format!("sha256:{}", "a".repeat(64)),
        policy_snapshot: format!("sha256:{}", "b".repeat(64)),
        execution: format!("sha256:{}", "c".repeat(64)),
    };
    let native_fields: Value =
        serde_json::from_str(lumiere_contracts::manifests::STDB_GENERATED_SQL_COLUMNS)
            .expect("pinned native type fields should decode");

    // The native schema, rather than the read-side JSON naming convention,
    // owns composite reducer fields. STDB requires SATS tags for Option.
    for metadata in [None, Some("{\"fixture\":true}")] {
        let complete = complete_reducer_args(&request, "{}", "run-1", &hashes, metadata);
        let fail = fail_reducer_args(
            &request,
            "unsupported_skill",
            "unsupported",
            "run-1",
            &hashes,
            metadata,
        );
        for (args, type_name) in [
            (&complete, "CompleteAiSkillCertificationParams"),
            (&fail, "FailAiSkillCertificationParams"),
        ] {
            assert_eq!(args[0], request.organization_id);
            let params = args[1].as_object().expect("params should be a product");
            let mut expected: Vec<&str> = native_fields[type_name]
                .as_array()
                .expect("pinned native type should exist")
                .iter()
                .map(|field| field.as_str().expect("native field should have a name"))
                .collect();
            expected.sort_unstable();
            let mut actual: Vec<&str> = params.keys().map(String::as_str).collect();
            actual.sort_unstable();
            assert_eq!(
                actual, expected,
                "{type_name} must match the pinned native type"
            );
            assert_eq!(params["request_id"], request.id);
            assert_eq!(params["environment_hash"], hashes.environment);
            assert_eq!(params["policy_snapshot_hash"], hashes.policy_snapshot);
            assert_eq!(params["execution_evidence_hash"], hashes.execution);
            assert_eq!(params["executor_run_id"], "run-1");
            match metadata {
                Some(text) => assert_eq!(params["metadata"], serde_json::json!({"some": text})),
                None => assert_eq!(params["metadata"], serde_json::json!({"none": []})),
            }
        }
        assert_eq!(complete[1]["actual_output_json"], "{}");
        assert_eq!(fail[1]["error_code"], "unsupported_skill");
        assert_eq!(fail[1]["failure_reason"], "unsupported");
    }
}
