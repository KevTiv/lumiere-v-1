use super::*;
use crate::analytics::reports::GeneratedOwnerReport;
use lumiere_policy_core::symbolic::{OPERATION, RENDERER};
use report::verify_metadata;
use Transition::*;

fn params() -> ReserveAiSymbolicRunParams {
    ReserveAiSymbolicRunParams {
        company_id: 27,
        program_version_id: 51,
        proposal_id: Some(9),
        request_id: "44445555-a123-4512-91fa-abcdef012345".into(),
        month: "2026-03".into(),
        timezone: "Europe/Paris".into(),
        parent_run_id: None,
        placement_generation: 6,
        observation: "bae12c5c-ceca-47a2-81e4-9802cf1c7d54".into(),
        nonce: "a1b2c3d4-1111-4477-a12f-9876543210ab".into(),
    }
}

fn reserved() -> AiSymbolicRun {
    let params = params();
    let owner = Identity::from_byte_array([0x11; 32]);
    let key = request_key(13, 27, owner, &params.request_id).unwrap();
    let manifest = "d".repeat(64);
    let mut row = AiSymbolicRun {
        id: 8,
        organization_id: 13,
        company_id: 27,
        owner_identity: owner,
        request_sha_256: String::new(),
        request_key: key,
        run_id: 91,
        program_version_id: params.program_version_id,
        proposal_id: params.proposal_id,
        parent_run_id: None,
        manifest_sha_256: manifest,
        design_sha_256: "f".repeat(64),
        month: params.month,
        timezone: params.timezone,
        nonce: params.nonce,
        observation: params.observation,
        placement_generation: params.placement_generation,
        authorization_revision: 3,
        privacy_revision: 2,
        expires_at_unix: 901,
        state: "reserved".into(),
        pending: true,
        observation_sha_256: None,
        report_id: None,
        artifact_sha_256: None,
        created_at: Timestamp::from_micros_since_unix_epoch(1_000_000),
        updated_at: Timestamp::from_micros_since_unix_epoch(1_000_000),
    };
    row.request_sha_256 = row.fingerprint();
    row
}

#[test]
fn intent_digest_is_scoped_and_changes_with_private_inputs() {
    let row = reserved();
    let mut args = params();
    assert_eq!(
        row.request_key,
        "601b27aa5d0e7f14916c9327c87c1f06856e1731b809397ce0c47ba05466a781"
    );
    assert_eq!(
        row.request_sha_256,
        "398f99e0ddc9851aa33263c03210b613ed7a0b1f8facf37b49f5f89c8db69fc1"
    );
    let other = Identity::from_byte_array([7; 32]);
    for (org, company, actor) in [
        (12, 27, row.owner_identity),
        (13, 26, row.owner_identity),
        (13, 27, other),
    ] {
        assert_ne!(
            request_key(org, company, actor, &args.request_id).unwrap(),
            row.request_key
        );
    }
    assert!(args.matches(&row));
    args.month = "2026-04".into();
    assert!(!args.matches(&row));
    assert!(!ReserveAiSymbolicRunParams {
        parent_run_id: Some(91),
        ..params()
    }
    .matches(&row));
    assert!(!row.run_key().contains(&row.nonce));
    assert!(!row.run_key().contains(&row.request_key));
}

#[test]
fn no_free_form_private_inputs_or_weak_handles() {
    assert!(params().validate().is_ok());
    for invalid in [
        ReserveAiSymbolicRunParams {
            timezone: "file:///etc".into(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            month: "2026-13".into(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            month: "+026-01".into(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            month: "0000-01".into(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            nonce: params().request_id,
            ..params()
        },
        ReserveAiSymbolicRunParams {
            observation: params().nonce.to_uppercase(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            request_id: "44445555-a123-3512-91fa-abcdef012345".into(),
            ..params()
        },
        ReserveAiSymbolicRunParams {
            program_version_id: 0,
            ..params()
        },
        ReserveAiSymbolicRunParams {
            placement_generation: 0,
            ..params()
        },
    ] {
        assert!(invalid.validate().is_err());
    }
}

#[test]
fn simultaneous_confirms_grant_only_one_claim_and_one_immutable_receipt() {
    let mut row = reserved();
    let source = "a".repeat(64);
    let artifact = "b".repeat(64);
    assert!(row.transition(Claim).is_err());
    assert_eq!(row.transition(Confirm), Ok(true));
    assert_eq!(row.transition(Confirm), Ok(false));
    assert_eq!(row.status().unwrap(), "pending");
    assert_eq!(row.transition(Claim), Ok(true));
    assert!(row.transition(Claim).is_err());
    assert_eq!(row.status().unwrap(), "running");
    assert!(row.transition(Register(13, &source, &artifact)).is_err());
    assert!(row.transition(Pin(&source.to_uppercase())).is_err());
    assert_eq!(row.transition(Pin(&source)), Ok(true));
    assert_eq!(row.transition(Pin(&source)), Ok(false));
    assert!(row.transition(Pin(&artifact)).is_err());
    assert!(row.transition(Register(13, &artifact, &artifact)).is_err());
    assert_eq!(row.transition(Register(13, &source, &artifact)), Ok(true));
    assert_eq!(row.transition(Register(13, &source, &artifact)), Ok(false));
    assert!(row.transition(Register(14, &source, &artifact)).is_err());
    assert!(row.transition(Register(13, &source, &source)).is_err());
    assert!(row.transition(Cancel).is_err());
    assert!(row.transition(Claim).is_err());
    assert!(!row.live());
    assert_eq!(row.status().unwrap(), "completed");
    assert_eq!(row.report_id, Some(13));
    assert_eq!(row.observation_sha_256, Some(source));
    assert_eq!(row.artifact_sha_256, Some(artifact));
}

#[test]
fn cancellation_and_expiry_do_not_enable_dispatch_or_replacement_data() {
    let mut row = reserved();
    let mut expired = row.clone();
    expired.transition(Expire).unwrap();
    assert_eq!(expired.status().unwrap(), "cancelled");
    assert!(expired.transition(Confirm).is_err());
    row.transition(Confirm).unwrap();
    row.transition(Claim).unwrap();
    let mut unknown = row.clone();
    unknown.transition(Expire).unwrap();
    assert_eq!(unknown.state, "uncertain");
    assert!(unknown.transition(Claim).is_err());
    assert!(unknown.transition(Pin(&"f".repeat(64))).is_err());
    let mut failed = row.clone();
    failed.transition(Stop { uncertain: false }).unwrap();
    assert_eq!(failed.state, "failed");
    assert!(failed.transition(Claim).is_err());
    row.transition(Cancel).unwrap();
    assert_eq!(row.transition(Cancel), Ok(false));
    assert!(row.transition(Claim).is_err());
    assert!(row.transition(Pin(&"f".repeat(64))).is_err());
}

#[test]
fn uncertain_upload_recovers_only_the_original_observation() {
    let mut row = reserved();
    let source = "a".repeat(64);
    let artifact = "b".repeat(64);
    for command in [Confirm, Claim, Pin(&source), Stop { uncertain: true }] {
        assert_eq!(row.transition(command), Ok(true));
    }
    assert!(row.transition(Claim).is_err());
    assert!(row.transition(Register(82, &artifact, &artifact)).is_err());
    assert_eq!(row.transition(Register(82, &source, &artifact)), Ok(true));
    assert_eq!(row.report_id, Some(82));
}

#[test]
fn metadata_links_the_actor_and_exact_protected_artifact_to_one_observation() {
    // Independent SHA-256 vectors for the Reports owner's private key and
    // correlation suffix. Neither the public layout nor dates identify a run.
    let row = reserved();
    let scope = "39f6ad23d2f9c50b37e3c77861303bab0e6671bf1088cf1385f53fb1d2d62342";
    let suffix = "f886cb8d76cbbe3907b125b80a54ffdcc46272f73b218396930453d49faa3f67";
    let artifact = "b".repeat(64);
    let report = GeneratedOwnerReport {
        id: 12,
        organization_id: row.organization_id,
        company_id: row.company_id,
        report_key: OPERATION.into(),
        schema_version: 1,
        parameters_json:
            json!({"symbolic":{"kind":"work_program_v2","privateDigest":"c".repeat(64)}})
                .to_string(),
        source_watermark_json: r#"{"sourceRows":[]}"#.into(),
        output_hash: format!("sha256:{artifact}"),
        renderer_version: RENDERER.into(),
        artifact_key: format!("expense-review-{scope}-{artifact}.pdf"),
        document_id: 44,
        correlation_id: format!("owner-report:{OPERATION}:{scope}:{suffix}"),
        generated_by: row.owner_identity,
        generated_at: row.created_at,
        metadata: None,
    };
    assert_eq!(verify_metadata(&row, &report, &artifact), Ok(()));
    for forged in [
        GeneratedOwnerReport {
            organization_id: 3,
            ..report.clone()
        },
        GeneratedOwnerReport {
            company_id: 3,
            ..report.clone()
        },
        GeneratedOwnerReport {
            generated_by: Identity::from_byte_array([7; 32]),
            ..report.clone()
        },
        GeneratedOwnerReport {
            renderer_version: "chromium-worker-v1".into(),
            ..report.clone()
        },
        GeneratedOwnerReport {
            parameters_json: "{}".into(),
            ..report.clone()
        },
        GeneratedOwnerReport {
            artifact_key: format!("{artifact}.pdf"),
            ..report.clone()
        },
        GeneratedOwnerReport {
            correlation_id: format!("owner-report:{OPERATION}:{scope}:other"),
            ..report.clone()
        },
    ] {
        assert!(verify_metadata(&row, &forged, &artifact).is_err());
    }
    let rerun = AiSymbolicRun { run_id: 92, ..row };
    assert!(verify_metadata(&rerun, &report, &artifact).is_err());
}

#[test]
fn restored_binding_rejects_mutated_intents_and_stale_authority() {
    let row = reserved();
    assert_eq!(row.verify_pins((3, 2), 900), Ok(()));
    assert!(row.verify_pins((3, 2), 901).is_err());
    assert!(row.verify_pins((4, 2), 900).is_err());
    assert!(row.verify_pins((3, 3), 900).is_err());
    for corrupt in [
        AiSymbolicRun {
            month: "2026-04".into(),
            ..row.clone()
        },
        AiSymbolicRun {
            timezone: "UTC".into(),
            ..row.clone()
        },
        AiSymbolicRun {
            nonce: params().request_id,
            ..row.clone()
        },
        AiSymbolicRun {
            observation: params().request_id,
            ..row.clone()
        },
        AiSymbolicRun {
            expires_at_unix: 902,
            ..row.clone()
        },
        AiSymbolicRun {
            placement_generation: 3,
            ..row.clone()
        },
        AiSymbolicRun {
            program_version_id: 8,
            ..row.clone()
        },
        AiSymbolicRun {
            parent_run_id: Some(23),
            ..row.clone()
        },
        AiSymbolicRun {
            owner_identity: Identity::from_byte_array([10; 32]),
            ..row.clone()
        },
        AiSymbolicRun {
            company_id: 1,
            ..row.clone()
        },
        AiSymbolicRun {
            organization_id: 1,
            ..row.clone()
        },
        AiSymbolicRun {
            run_id: 1,
            ..row.clone()
        },
        AiSymbolicRun {
            proposal_id: None,
            ..row.clone()
        },
        AiSymbolicRun {
            report_id: Some(5),
            ..row.clone()
        },
    ] {
        assert!(corrupt.verify_pins((3, 2), 900).is_err());
    }
}

#[test]
fn gateway_checkpoint_and_recovery_key_match_the_confirmed_binding() {
    // Captured from the gateway's provider-free checkpoint store. Validate
    // both the serialized bytes and their independently recomputed contents.
    let row = AiSymbolicRun {
        organization_id: 7,
        company_id: 42,
        owner_identity: Identity::from_byte_array([0xaa; 32]),
        run_id: 101,
        manifest_sha_256: "1373ed95f7aa0bf766a6729b33f233f83e7b081c853f1d2f192e7266b3c5ce0e".into(),
        request_sha_256: "c".repeat(64),
        observation: "2ee28f8f-e533-46f8-b2f6-ceeedb218c86".into(),
        placement_generation: 2,
        authorization_revision: 6,
        privacy_revision: 3,
        expires_at_unix: 4102444800,
        ..reserved()
    };
    let bytes = include_str!("gateway-checkpoint-v2.json").trim_end();
    let mut checkpoint: serde_json::Value = serde_json::from_str(bytes).unwrap();
    assert_eq!(
        state::digest(bytes),
        "f2bf9ae55bcea8fab5179f11088ad0446a54d158dbf02a573bfadc3f8095f942"
    );
    assert_eq!(
        runtime::recovery_key(&row),
        "gp03:capability:7352edbc565d16213f6125866d7a7896f7ea2eafbcffd13274b81d961394a202"
    );
    assert!(runtime::matches_checkpoint(&row, &checkpoint, bytes.len()));
    assert!(!runtime::matches_checkpoint(
        &row,
        &checkpoint,
        bytes.len() + 1
    ));
    let other = AiSymbolicRun {
        company_id: 43,
        ..row.clone()
    };
    assert!(!runtime::matches_checkpoint(
        &other,
        &checkpoint,
        bytes.len()
    ));
    assert_ne!(runtime::recovery_key(&other), runtime::recovery_key(&row));
    checkpoint["values"] = json!({"attachment": "must stay private"});
    assert!(!runtime::matches_checkpoint(
        &row,
        &checkpoint,
        checkpoint.to_string().len()
    ));
}

#[test]
fn successful_runtime_acknowledgement_cannot_contain_a_result() {
    use crate::ai::capability_execution::RecordAiCapabilityExecutionResultParams;
    let mut ack = RecordAiCapabilityExecutionResultParams {
        recovery_key: runtime::recovery_key(&reserved()),
        status: "succeeded".into(),
        output_json: Some(r#"{"summary":"","data":null,"citations":[],"row_count":null}"#.into()),
        output_hash: Some(
            "1291ca002651f68c4f6d92b246dcd394f320870bc1d44e08dddd13df0e3f225d".into(),
        ),
        failure_reason: None,
    };
    assert!(runtime::valid_ack(&ack));
    ack.failure_reason = Some("private detail".into());
    assert!(!runtime::valid_ack(&ack));
    ack.failure_reason = None;
    let body = r#"{"summary":"","data":null,"citations":[],"row_count":2}"#;
    ack.output_json = Some(body.into());
    ack.output_hash = Some(state::digest(body));
    assert!(!runtime::valid_ack(&ack));
}

#[test]
fn generic_runs_cannot_spoof_reserved_symbolic_checkpoint_or_capability() {
    assert!(runtime::is_reserved_checkpoint(
        "skill:symbolic_expense_review@1",
        "0".repeat(64).as_str()
    ));
    assert!(runtime::is_reserved_checkpoint(
        "skill:other@1",
        lumiere_policy_core::symbolic::GRAPH_HASH
    ));
    assert!(!runtime::is_reserved_checkpoint(
        "skill:expense_evidence_review@1",
        "1".repeat(64).as_str()
    ));
    assert!(runtime::is_reserved_capability("symbolic_expense_read"));
    assert!(!runtime::is_reserved_capability("expense_read"));
}

#[test]
fn uncertain_run_without_pinned_observation_cannot_register_report() {
    let mut row = reserved();
    let source = "a".repeat(64);
    let artifact = "b".repeat(64);
    assert_eq!(row.transition(Confirm), Ok(true));
    assert_eq!(row.transition(Claim), Ok(true));
    assert_eq!(row.transition(Stop { uncertain: true }), Ok(true));
    assert_eq!(row.state, "uncertain");
    assert!(row.observation_sha_256.is_none());
    assert!(row.transition(Register(82, &source, &artifact)).is_err());
    assert!(row.transition(Pin(&source)).is_err());
    assert!(row.transition(Claim).is_err());
    assert!(row.transition(Confirm).is_err());
}

#[test]
fn reservation_expires_at_exact_fifteen_minute_boundary() {
    let mut row = reserved();
    assert_eq!(LIFETIME_SECS, 900);
    assert_eq!(row.verify_pins((3, 2), 900), Ok(()));
    assert!(row.verify_pins((3, 2), 901).is_err());
    assert_eq!(row.transition(Confirm), Ok(true));
    assert_eq!(row.verify_pins((3, 2), 900), Ok(()));
    assert!(row.verify_pins((3, 2), 901).is_err());
    // Completed runs remain readable after the reservation window expires.
    let source = "a".repeat(64);
    let artifact = "b".repeat(64);
    assert_eq!(row.transition(Claim), Ok(true));
    assert_eq!(row.transition(Pin(&source)), Ok(true));
    assert_eq!(row.transition(Register(42, &source, &artifact)), Ok(true));
    assert_eq!(row.verify_pins((3, 2), 10_000), Ok(()));
}
