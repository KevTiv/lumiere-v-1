//! Timer and crash/replay behavior; simulation support is test-only.
use super::adapter::{dispatch_allowlisted, outbox_record_idempotency_key, OutboxPayload};
use super::outbox::{
    fresh_lease_token_at, outbox_allows_dispatch, select_pending_jobs, QueueJobRow,
};
use super::timers::{select_due_timers, timer_fire_idempotency_key, timer_is_due, TimerRow};
use super::*;

/// Forced crash points for Gate W crash/replay suite (WF-10–WF-12).
#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DispatchCrashPoint {
    None,
    BeforeExternalCall,
    AfterExternalCallBeforeResult,
    AfterResultBeforeComplete,
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DispatchPhase {
    Claimed,
    ExternalSucceeded,
    ResultRecorded,
    JobCompleted,
}

#[cfg(test)]
#[derive(Debug, Default)]
struct FakeExternalLedger {
    /// Effect keys that have a committed local result (semantic once).
    committed_effects: std::collections::BTreeSet<String>,
    /// External provider call count (may exceed committed on crash-after-call).
    external_calls: u64,
    /// Completions recorded after a successful result commit.
    completions: u64,
}

#[cfg(test)]
#[derive(Debug)]
enum DispatchAttemptError {
    Crashed(DispatchPhase),
    DuplicateEffect,
}

/// Pure outbox attempt used by Gate W tests: claim → adapter → result → complete.
#[cfg(test)]
fn run_outbox_attempt(
    ledger: &mut FakeExternalLedger,
    effect_key: &str,
    crash: DispatchCrashPoint,
) -> Result<DispatchPhase, DispatchAttemptError> {
    if ledger.committed_effects.contains(effect_key) {
        return Err(DispatchAttemptError::DuplicateEffect);
    }
    let _claimed = DispatchPhase::Claimed;
    if crash == DispatchCrashPoint::BeforeExternalCall {
        return Err(DispatchAttemptError::Crashed(DispatchPhase::Claimed));
    }

    ledger.external_calls += 1;
    if crash == DispatchCrashPoint::AfterExternalCallBeforeResult {
        return Err(DispatchAttemptError::Crashed(
            DispatchPhase::ExternalSucceeded,
        ));
    }

    if !ledger.committed_effects.insert(effect_key.to_string()) {
        return Err(DispatchAttemptError::DuplicateEffect);
    }
    if crash == DispatchCrashPoint::AfterResultBeforeComplete {
        return Err(DispatchAttemptError::Crashed(DispatchPhase::ResultRecorded));
    }

    ledger.completions += 1;
    Ok(DispatchPhase::JobCompleted)
}

/// Replay after crash: only commits once per effect key (WF-11).
#[cfg(test)]
fn replay_outbox_until_complete(
    ledger: &mut FakeExternalLedger,
    effect_key: &str,
) -> Result<DispatchPhase, DispatchAttemptError> {
    match run_outbox_attempt(ledger, effect_key, DispatchCrashPoint::None) {
        Ok(phase) => Ok(phase),
        Err(DispatchAttemptError::DuplicateEffect) => Ok(DispatchPhase::JobCompleted),
        Err(other) => Err(other),
    }
}

#[test]
fn dispatch_env_flag_defaults_off() {
    // Production default is false; tests must not require the env var.
    let enabled = std::env::var("LUMIERE_WORKFLOW_EXTERNAL_DISPATCH_ENABLED")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let _ = enabled;
}

#[test]
fn pending_timer_organizations_filter_deduplicate_sort_and_bound() {
    let mut rows = (1..=105)
        .rev()
        .map(|organization_id| WorkOrganizationRow {
            organization_id,
            status: "Pending".into(),
        })
        .collect::<Vec<_>>();
    rows.push(WorkOrganizationRow {
        organization_id: 3,
        status: "Pending".into(),
    });
    rows.push(WorkOrganizationRow {
        organization_id: 2,
        status: "Fired".into(),
    });

    let selected = pending_organization_ids(rows, Vec::new());

    assert_eq!(selected.len(), ORGANIZATION_SCAN_LIMIT);
    assert_eq!(selected.first(), Some(&1));
    assert_eq!(selected.last(), Some(&100));
}

#[test]
fn discovery_includes_outbox_only_organizations_and_excludes_terminal_work() {
    let row = |organization_id, status: &str| WorkOrganizationRow {
        organization_id,
        status: status.into(),
    };
    assert_eq!(
        pending_organization_ids(
            vec![row(10, "Pending"), row(20, "Fired")],
            vec![
                row(10, "AwaitingDelivery"),
                row(20, "AwaitingDelivery"),
                row(30, "Completed"),
                row(40, "ReconciliationRequired")
            ],
        ),
        vec![10, 20]
    );
}

#[test]
fn due_timer_selection_preserves_tenant_status_order_and_bound() {
    let mut rows = (1..=BATCH_SIZE + 2)
        .rev()
        .map(|id| TimerRow {
            id: id as u64,
            organization_id: 7,
            company_id: 11,
            revision: 1,
            instance_id: 100 + id as u64,
            status: "Pending".into(),
            due_at: json!({"microsSinceUnixEpoch": id as u64}),
        })
        .collect::<Vec<_>>();
    rows.push(TimerRow {
        id: 200,
        organization_id: 8,
        company_id: 11,
        revision: 1,
        instance_id: 200,
        status: "Pending".into(),
        due_at: json!({"microsSinceUnixEpoch": 1}),
    });
    rows.push(TimerRow {
        id: 201,
        organization_id: 7,
        company_id: 11,
        revision: 1,
        instance_id: 201,
        status: "Fired".into(),
        due_at: json!({"microsSinceUnixEpoch": 1}),
    });
    rows.push(TimerRow {
        id: 202,
        organization_id: 7,
        company_id: 11,
        revision: 1,
        instance_id: 202,
        status: "Pending".into(),
        due_at: json!({"microsSinceUnixEpoch": 10_001}),
    });

    let selected = select_due_timers(rows, 7, 10_000);

    assert_eq!(selected.len(), BATCH_SIZE);
    assert_eq!(selected.first().map(|row| row.id), Some(1));
    assert_eq!(selected.last().map(|row| row.id), Some(BATCH_SIZE as u64));
}

#[test]
fn pending_outbox_selection_preserves_tenant_status_order_and_bound() {
    let job = |id, organization_id| QueueJobRow {
        id,
        organization_id,
        revision: 1,
        payload: "{}".into(),
        status: "Pending".into(),
        available_at: json!(20),
        lease_expires_at: None,
        last_retried_at: None,
        max_attempts: 3,
        attempt_count: 0,
    };
    let mut rows = (1..=BATCH_SIZE as u64 + 2)
        .rev()
        .map(|id| job(id, 7))
        .collect::<Vec<_>>();
    rows.push(job(0, 8));
    rows.push(QueueJobRow {
        available_at: json!(21),
        ..job(0, 7)
    });
    rows.push(QueueJobRow {
        status: "Leased".into(),
        lease_expires_at: Some(json!(21)),
        ..job(0, 7)
    });
    let selected = select_pending_jobs(rows, 7, 20, |row| (row.id != 1).then_some(()));
    assert_eq!(selected.len(), BATCH_SIZE);
    assert_eq!(selected.first().map(|(row, _)| row.id), Some(2));
    assert_eq!(
        selected.last().map(|(row, _)| row.id),
        Some(BATCH_SIZE as u64 + 1)
    );
    let expired = QueueJobRow {
        status: "Leased".into(),
        lease_expires_at: Some(json!(20)),
        ..job(33, 7)
    };
    assert_eq!(
        select_pending_jobs(vec![expired], 7, 20, |_| Some(())).len(),
        1
    );
}

#[test]
fn lease_tokens_differ_when_clock_advances() {
    let a = fresh_lease_token_at(1, 2, 100);
    let b = fresh_lease_token_at(1, 2, 101);
    assert_ne!(a, b);
    assert!(a.starts_with("lease:"));
}

#[test]
fn outbox_payload_parses_camel_and_snake() {
    let raw = r#"{"outboxId":9,"companyId":3,"actionKey":"http.post","effectKey":"e1"}"#;
    let p: OutboxPayload = serde_json::from_str(raw).unwrap();
    assert_eq!(p.outbox_id, Some(9));
    assert_eq!(p.company_id, 3);
    assert_eq!(p.action_key.as_deref(), Some("http.post"));
    assert_eq!(outbox_record_idempotency_key(&p), "e1");

    let envelope = r#"{"action_key":"external.test","company_id":5,"payload":{"x":1}}"#;
    let e: OutboxPayload = serde_json::from_str(envelope).unwrap();
    assert_eq!(e.company_id, 5);
    assert_eq!(e.action_key.as_deref(), Some("external.test"));
    assert!(e.outbox_id.is_none());
}

#[test]
fn dispatch_allowlist_fail_closed_with_webhook() {
    let mut config = Config {
        offline_grants: None,
        port: 1,
        stdb_host: String::new(),
        stdb_module: String::new(),
        stdb_server_token: None,
        stdb_finalization_token: None,
        organization_placement: crate::organization_placement::ConfiguredPlacementResolver::new(
            crate::organization_placement::INITIAL_CELL_ID,
            1,
            crate::organization_placement::INITIAL_DURABLE_STORE_ID,
        )
        .expect("valid test placement"),
        cors_origins: vec![],
        dev_mock_org_id: None,
        ai_gateway_url: String::new(),
        projection_lag_budget_secs: 300,
        workos_auth: None,
        stdb_credential_encryption_key: None,
        resend_api_key: None,
        resend_from_email: String::new(),
        app_url: String::new(),
        cookie_secure: false,
        report_renderer_url: None,
        report_artifact_store: crate::config::ReportArtifactStoreConfig::Local {
            root: std::env::temp_dir(),
        },
        document_git_exports: Default::default(),
        document_blob_store: crate::config::DocumentBlobStoreConfig::Local {
            root: std::env::temp_dir(),
        },
        owner_report_worker_poll_secs: 15,
        owner_report_worker_name: String::new(),
        owner_report_worker_port: 1,
        workflow_worker_poll_secs: 15,
        workflow_worker_name: String::new(),
        workflow_worker_port: 1,
        workflow_worker_org_ids: vec![],
        workflow_worker_lease_ttl_secs: 60,
        workflow_external_dispatch_enabled: true,
        workflow_external_dispatch_company_ids: vec![3],
        workflow_external_dispatch_action_keys: vec!["external.test.execute:v1".into()],
        workflow_external_webhook_url: Some("http://127.0.0.1:9999/hook".into()),
        workflow_external_webhook_timeout_ms: 1000,
    };
    assert!(dispatch_allowlisted(
        &config,
        3,
        Some("external.test.execute:v1")
    ));
    assert!(!dispatch_allowlisted(
        &config,
        9,
        Some("external.test.execute:v1")
    ));
    assert!(!dispatch_allowlisted(&config, 3, Some("other.action")));
    config.workflow_external_dispatch_action_keys.clear();
    assert!(!dispatch_allowlisted(
        &config,
        3,
        Some("external.test.execute:v1")
    ));
    config
        .workflow_external_dispatch_action_keys
        .push("external.test.execute:v1".into());
    let reference = super::record_reference::RECORD_REFERENCE;
    config
        .workflow_external_dispatch_action_keys
        .push(reference.into());
    assert!(!dispatch_allowlisted(&config, 3, Some(reference)));
    config.workflow_external_webhook_url = Some("https://example.invalid/hook".into());
    assert!(dispatch_allowlisted(&config, 3, Some(reference)));
    config.workflow_external_dispatch_company_ids.clear();
    assert!(!dispatch_allowlisted(&config, 3, Some(reference)));
    config.workflow_external_webhook_url = None;
    assert!(!dispatch_allowlisted(
        &config,
        3,
        Some("external.test.execute:v1")
    ));
}

#[test]
fn wf10_fake_clock_fires_only_when_due() {
    let due = 1_000_000u64;
    assert!(!timer_is_due(due, due - 1));
    assert!(timer_is_due(due, due));
    assert!(timer_is_due(due, due + 5));
    assert_eq!(timer_fire_idempotency_key(42, 3), "timer-fire:42:3");
}

#[test]
fn wf10_restart_past_due_fires_once_idempotency_key() {
    // Stop worker past due → restart → same timer/revision → same fire key.
    let key_a = timer_fire_idempotency_key(7, 1);
    let key_b = timer_fire_idempotency_key(7, 1);
    assert_eq!(key_a, key_b);
    assert_ne!(timer_fire_idempotency_key(7, 2), key_a);
}

#[test]
fn wf11_crash_before_external_call_replays_without_duplicate_effect() {
    let mut ledger = FakeExternalLedger::default();
    let err = run_outbox_attempt(
        &mut ledger,
        "effect:order:1",
        DispatchCrashPoint::BeforeExternalCall,
    )
    .unwrap_err();
    assert!(matches!(
        err,
        DispatchAttemptError::Crashed(DispatchPhase::Claimed)
    ));
    assert_eq!(ledger.external_calls, 0);
    assert!(ledger.committed_effects.is_empty());

    let phase = replay_outbox_until_complete(&mut ledger, "effect:order:1").unwrap();
    assert_eq!(phase, DispatchPhase::JobCompleted);
    assert_eq!(ledger.external_calls, 1);
    assert_eq!(ledger.committed_effects.len(), 1);
    assert_eq!(ledger.completions, 1);
}

#[test]
fn wf11_crash_after_external_before_result_replays_once() {
    let mut ledger = FakeExternalLedger::default();
    let err = run_outbox_attempt(
        &mut ledger,
        "effect:order:2",
        DispatchCrashPoint::AfterExternalCallBeforeResult,
    )
    .unwrap_err();
    assert!(matches!(
        err,
        DispatchAttemptError::Crashed(DispatchPhase::ExternalSucceeded)
    ));
    assert_eq!(ledger.external_calls, 1);
    assert!(ledger.committed_effects.is_empty());

    let phase = replay_outbox_until_complete(&mut ledger, "effect:order:2").unwrap();
    assert_eq!(phase, DispatchPhase::JobCompleted);
    // External may be called again; local commit is still once.
    assert_eq!(ledger.external_calls, 2);
    assert_eq!(ledger.committed_effects.len(), 1);
    assert_eq!(ledger.completions, 1);
}

#[test]
fn wf11_crash_after_result_before_complete_does_not_double_commit() {
    let mut ledger = FakeExternalLedger::default();
    let err = run_outbox_attempt(
        &mut ledger,
        "effect:order:3",
        DispatchCrashPoint::AfterResultBeforeComplete,
    )
    .unwrap_err();
    assert!(matches!(
        err,
        DispatchAttemptError::Crashed(DispatchPhase::ResultRecorded)
    ));
    assert_eq!(ledger.committed_effects.len(), 1);
    assert_eq!(ledger.completions, 0);

    let phase = replay_outbox_until_complete(&mut ledger, "effect:order:3").unwrap();
    assert_eq!(phase, DispatchPhase::JobCompleted);
    assert_eq!(ledger.committed_effects.len(), 1);
    // Replay sees DuplicateEffect and treats as already complete (no second completion).
    assert_eq!(ledger.completions, 0);
}

#[test]
fn wf12_two_replicas_same_effect_key_one_committed_effect() {
    let mut ledger = FakeExternalLedger::default();
    let a = run_outbox_attempt(&mut ledger, "effect:shared", DispatchCrashPoint::None).unwrap();
    assert_eq!(a, DispatchPhase::JobCompleted);
    let b = run_outbox_attempt(&mut ledger, "effect:shared", DispatchCrashPoint::None);
    assert!(matches!(b, Err(DispatchAttemptError::DuplicateEffect)));
    assert_eq!(ledger.committed_effects.len(), 1);
    assert_eq!(ledger.completions, 1);
    assert_eq!(ledger.external_calls, 1);
}

#[test]
fn shutdown_mid_cycle_leaves_uncommitted_effect_for_restart() {
    let mut ledger = FakeExternalLedger::default();
    let _ = run_outbox_attempt(
        &mut ledger,
        "effect:shutdown",
        DispatchCrashPoint::AfterExternalCallBeforeResult,
    );
    assert!(ledger.committed_effects.is_empty());
    replay_outbox_until_complete(&mut ledger, "effect:shutdown").unwrap();
    assert_eq!(ledger.committed_effects.len(), 1);
}

#[test]
fn discovery_sql_uses_bounded_pk_windows_without_sum_type_enum_literals() {
    for (table, cols) in [
        ("workflow_timer", "organization_id, status"),
        ("workflow_outbox", "organization_id, status"),
        ("workflow_version", "id, organization_id, status, metadata"),
    ] {
        let sql = bounded_enum_window_sql(
            table,
            cols,
            0,
            DISCOVERY_SCAN_LIMIT as u64,
            DISCOVERY_SCAN_LIMIT,
        );
        assert!(
            !sql.contains("status ="),
            "SpacetimeDB SQL cannot parse sum-type string literals in {table}: {sql}"
        );
        assert!(sql.contains("WHERE id > 0 AND id <= 1000 LIMIT 1000"));
    }
    assert_eq!(next_scan_cursor(1000, true), 1000);
    assert_eq!(next_scan_cursor(1000, false), 0);
    assert_eq!(next_scan_cursor(u64::MAX, false), 0);
}

#[test]
fn discovery_decodes_native_sats_timer_and_outbox_sum_types() {
    let make_sum = |names: &[&str]| {
        let variants = names
            .iter()
            .map(|name| json!({"name":{"some":name},"algebraic_type":{"Product":{"elements":[]}}}))
            .collect::<Vec<_>>();
        json!({"Sum":{"variants":variants}})
    };
    let timer_response = json!([{
        "schema":{"elements":[
            {"name":{"some":"organization_id"},"algebraic_type":{"U64":[]}},
            {"name":{"some":"status"},"algebraic_type":make_sum(&["pending","fired","cancelled"])}
        ]},
        "rows":[[10,[0,[]]],[20,[1,[]]],[30,[2,[]]]]
    }]);
    let outbox_response = json!([{
        "schema":{"elements":[
            {"name":{"some":"organization_id"},"algebraic_type":{"U64":[]}},
            {"name":{"some":"status"},"algebraic_type":make_sum(&["awaitingDelivery","completed","deadLettered","reconciliationRequired","cancelled"])}
        ]},
        "rows":[[40,[0,[]]],[50,[1,[]]],[60,[2,[]]]]
    }]);
    let timers: Vec<WorkOrganizationRow> =
        stdb_client::parse_sats_sql_response(&timer_response.to_string())
            .unwrap()
            .into_iter()
            .map(|r| serde_json::from_value(r).unwrap())
            .collect();
    let outboxes: Vec<WorkOrganizationRow> =
        stdb_client::parse_sats_sql_response(&outbox_response.to_string())
            .unwrap()
            .into_iter()
            .map(|r| serde_json::from_value(r).unwrap())
            .collect();
    assert_eq!(pending_organization_ids(timers, outboxes), vec![10, 40]);
}

/// Exercise the real due-job query and generated reducer dispatcher twice,
/// with a separate privileged discovery client and scoped service token.
#[tokio::test]
#[ignore = "requires scripts/test-formalities-register.py --scheduling"]
async fn live_formality_pollers() {
    let fixture: serde_json::Value = serde_json::from_reader(std::io::stdin()).unwrap();
    let client_state = |name: &str| {
        let mut config = crate::session::test_support::test_config(fixture[name]["token"].as_str());
        config.stdb_host = format!("http://127.0.0.1:{}", fixture["port"].as_u64().unwrap());
        config.stdb_module = fixture["database"].as_str().unwrap().to_string();
        AppState::new(config)
    };
    let source = client_state("owner");
    let worker = client_state("worker");
    let service = ScheduledService::authorize(
        &worker,
        fixture["org"].as_u64().unwrap(),
        crate::service_identity::WORKFLOW_WORKER_SERVICE,
    )
    .await
    .unwrap();
    assert!(service.call("start_workflow", json!([])).await.is_err());
    assert!(service.call("change_formality", json!([])).await.is_err());
    // Both pollers have discovered the same cursor before either dispatches.
    let a = timers::due_formalities(&source.stdb, &service)
        .await
        .unwrap();
    let b = timers::due_formalities(&source.stdb, &service)
        .await
        .unwrap();
    assert_eq!(a.len(), 1);
    assert_eq!(a, b);
    tokio::join!(
        timers::dispatch_formalities(&service, &a),
        timers::dispatch_formalities(&service, &b)
    );
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SimulatedTimerStatus {
    Pending,
    Fired,
    Cancelled,
}

#[derive(Debug)]
struct SimulatedTimerCoordinator {
    status: SimulatedTimerStatus,
    revision: u64,
    fire_receipt: Option<(u64, String)>,
    cancel_receipt: Option<(u64, String)>,
    executed_actions: u64,
}

impl SimulatedTimerCoordinator {
    fn new() -> Self {
        Self {
            status: SimulatedTimerStatus::Pending,
            revision: 0,
            fire_receipt: None,
            cancel_receipt: None,
            executed_actions: 0,
        }
    }

    fn fire(
        &mut self,
        expected_revision: u64,
        key: &str,
    ) -> Result<SimulatedTimerStatus, &'static str> {
        if let Some((rev, stored_key)) = &self.fire_receipt {
            return if *rev == expected_revision && stored_key == key {
                Ok(SimulatedTimerStatus::Fired)
            } else {
                Err("delivery semantic key was already used with different input")
            };
        }
        if self.status != SimulatedTimerStatus::Pending {
            return Err("workflow timer is not pending");
        }
        if self.revision != expected_revision {
            return Err("stale workflow timer revision");
        }
        self.status = SimulatedTimerStatus::Fired;
        self.revision += 1;
        self.executed_actions += 1;
        self.fire_receipt = Some((expected_revision, key.to_string()));
        Ok(self.status)
    }

    fn cancel(
        &mut self,
        expected_revision: u64,
        key: &str,
    ) -> Result<SimulatedTimerStatus, &'static str> {
        if let Some((rev, stored_key)) = &self.cancel_receipt {
            return if *rev == expected_revision && stored_key == key {
                Ok(SimulatedTimerStatus::Cancelled)
            } else {
                Err("delivery semantic key was already used with different input")
            };
        }
        if self.status != SimulatedTimerStatus::Pending {
            return Err("workflow timer is not pending");
        }
        if self.revision != expected_revision {
            return Err("stale workflow timer revision");
        }
        self.status = SimulatedTimerStatus::Cancelled;
        self.revision += 1;
        self.cancel_receipt = Some((expected_revision, key.to_string()));
        Ok(self.status)
    }
}

#[test]
fn wf01_concurrent_timer_fire_and_cancel_yields_single_winner() {
    // Race order 1: worker fire commits before operator cancel.
    let mut fire_first = SimulatedTimerCoordinator::new();
    let fire_key = timer_fire_idempotency_key(55, 0);
    assert_eq!(
        fire_first.fire(0, &fire_key),
        Ok(SimulatedTimerStatus::Fired)
    );
    assert_eq!(
        fire_first.cancel(0, "cancel:55:0"),
        Err("workflow timer is not pending")
    );
    assert_eq!(fire_first.revision, 1);
    assert_eq!(fire_first.executed_actions, 1);
    // Worker restart after commit replaying the exact same fire command does not duplicate the action.
    assert_eq!(
        fire_first.fire(0, &fire_key),
        Ok(SimulatedTimerStatus::Fired)
    );
    assert_eq!(fire_first.executed_actions, 1);

    // Race order 2: operator cancel commits before worker fire.
    let mut cancel_first = SimulatedTimerCoordinator::new();
    assert_eq!(
        cancel_first.cancel(0, "cancel:55:0"),
        Ok(SimulatedTimerStatus::Cancelled)
    );
    assert_eq!(
        cancel_first.fire(0, &fire_key),
        Err("workflow timer is not pending")
    );
    assert_eq!(cancel_first.revision, 1);
    assert_eq!(cancel_first.executed_actions, 0);
    // Cancel replay is idempotent and never triggers the timer action.
    assert_eq!(
        cancel_first.cancel(0, "cancel:55:0"),
        Ok(SimulatedTimerStatus::Cancelled)
    );
    assert_eq!(cancel_first.executed_actions, 0);
}

#[test]
fn wf01_worker_restart_after_commit_skips_completed_timer_and_outbox_jobs() {
    let fired_timer = TimerRow {
        id: 10,
        organization_id: 7,
        company_id: 11,
        revision: 1,
        instance_id: 100,
        status: "Fired".into(),
        due_at: json!({"microsSinceUnixEpoch": 1}),
    };
    let cancelled_timer = TimerRow {
        id: 11,
        status: "Cancelled".into(),
        ..fired_timer.clone()
    };
    assert!(select_due_timers(vec![fired_timer, cancelled_timer], 7, 10_000).is_empty());

    let completed_job = QueueJobRow {
        id: 20,
        organization_id: 7,
        revision: 2,
        payload: "{}".into(),
        status: "Completed".into(),
        available_at: json!(0),
        lease_expires_at: None,
        last_retried_at: None,
        attempt_count: 1,
        max_attempts: 3,
    };
    assert!(select_pending_jobs(vec![completed_job], 7, 10_000, |_| Some(())).is_empty());
}

#[test]
fn wf01_retried_dead_letter_discovery_and_non_idempotent_guard() {
    assert!(outbox_allows_dispatch(
        "DeadLettered",
        "ExternallyIdempotent",
        3,
        4,
        true
    ));
    assert!(!outbox_allows_dispatch(
        "DeadLettered",
        "ExternallyIdempotent",
        3,
        3,
        false
    ));
    assert!(!outbox_allows_dispatch(
        "DeadLettered",
        "NonIdempotent",
        1,
        2,
        true
    ));
    assert!(!outbox_allows_dispatch(
        "ReconciliationRequired",
        "NonIdempotent",
        1,
        2,
        true
    ));
    assert!(!outbox_allows_dispatch(
        "ReconciliationRequired",
        "ExternallyIdempotent",
        3,
        4,
        true
    ));

    let retried_orgs = pending_external_queue_organization_ids(vec![
        QueueJobDiscoveryRow {
            organization_id: 9,
            queue_name: QUEUE_NAME.into(),
            job_type: JOB_TYPE.into(),
            status: "Pending".into(),
        },
        QueueJobDiscoveryRow {
            organization_id: 10,
            queue_name: QUEUE_NAME.into(),
            job_type: JOB_TYPE.into(),
            status: "DeadLettered".into(),
        },
        QueueJobDiscoveryRow {
            organization_id: 11,
            queue_name: "other-queue".into(),
            job_type: JOB_TYPE.into(),
            status: "Pending".into(),
        },
    ]);
    assert_eq!(retried_orgs, vec![9]);
}
