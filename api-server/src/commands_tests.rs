use super::*;
use serde_json::json;

#[test]
fn identity_first_reducer_uses_manifest_organization_position() {
    let contract = stdb_client::reducer_contract("assign_role").expect("assign_role");
    assert!(
        validate_reducer_scope(contract, &[json!({}), json!(9), json!(7), json!({})], 7).is_ok()
    );
    assert!(matches!(
        validate_reducer_scope(contract, &[json!({}), json!(9), json!(8), json!({})], 7),
        Err(ApiError::Forbidden(_))
    ));
}

#[test]
fn company_first_reducer_is_not_compared_directly_to_organization() {
    let contract = stdb_client::reducer_contract("delete_company").expect("delete_company");
    assert_eq!(
        validate_reducer_scope(contract, &[json!(42)], 7).unwrap(),
        vec![42]
    );
}

#[test]
fn nested_optional_company_scope_decodes_stdb_option_json() {
    let contract = stdb_client::reducer_contract("create_contact").expect("create_contact");
    assert_eq!(
        validate_reducer_scope(
            contract,
            &[json!(7), json!({ "company_id": { "some": 42 } })],
            7,
        )
        .unwrap(),
        vec![42]
    );
    assert_eq!(
        validate_reducer_scope(
            contract,
            &[json!(7), json!({ "company_id": { "none": [] } })],
            7,
        )
        .unwrap(),
        Vec::<u64>::new()
    );
    assert!(matches!(
        validate_reducer_scope(contract, &[json!(7), json!({ "company_id": "wrong" })], 7,),
        Err(ApiError::Unprocessable(_))
    ));
}

#[test]
fn certification_enqueue_has_one_private_actor_scoped_boundary() {
    let contract = skill_certification_request_contract().expect("certification request contract");
    assert_eq!(contract.exposure, Exposure::Denied);
    assert!(session_reducer_contract(contract.name).is_err());
    assert!(session_operation_contract(contract.contract_operation_id).is_err());

    let args = ai_skill_certification_request_args(7, 42, 11, 3, "retry-key");
    assert_eq!(args[0], json!(7));
    assert_eq!(
        args[1],
        json!({
            "company_id": 42,
            "skill_version_id": 11,
            "fixture_id": 3,
            "idempotency_key": "retry-key",
        })
    );
    assert!(validate_reducer_scope(contract, &args, 7).is_ok());
    assert!(matches!(
        validate_reducer_scope(contract, &args, 8),
        Err(ApiError::Forbidden(_))
    ));
    assert!(ReducerCall::from_name(contract.name, Value::Array(args)).is_ok());

    for reducer in [
        "claim_ai_skill_certification",
        "complete_ai_skill_certification",
        "fail_ai_skill_certification",
    ] {
        assert!(session_reducer_contract(reducer).is_err(), "{reducer}");
    }
}

#[tokio::test]
async fn certification_enqueue_rechecks_company_and_uses_only_the_actor_credential() {
    use axum::{http::HeaderMap, routing::post, Router};
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    let calls = Arc::new(AtomicUsize::new(0));
    let observed_calls = Arc::clone(&calls);
    let app = Router::new()
        .route(
            "/v1/database/test-module/sql",
            post(|headers: HeaderMap, sql: String| async move {
                assert_eq!(headers["authorization"], "Bearer certification-session");
                assert!(sql.contains("organization_id = 7"), "{sql}");
                let (names, rows) = if sql.contains("FROM user_organization") {
                    if sql.starts_with("SELECT role_id ") {
                        (vec!["role_id"], vec![vec![json!(1)]])
                    } else {
                        (
                            vec!["id", "organization_id", "company_id", "is_active"],
                            vec![vec![json!(1), json!(7), json!(42), json!(true)]],
                        )
                    }
                } else {
                    (vec!["id"], vec![])
                };
                Json(json!([{
                    "schema": {"elements": names.into_iter().map(|name|
                        json!({"name": {"some": name}})
                    ).collect::<Vec<_>>()},
                    "rows": rows,
                }]))
            }),
        )
        .route(
            "/v1/database/test-module/call/request_ai_skill_certification",
            post(move |headers: HeaderMap, Json(args): Json<Value>| {
                let calls = Arc::clone(&observed_calls);
                async move {
                    assert_eq!(headers["authorization"], "Bearer certification-session");
                    assert_eq!(
                        args,
                        Value::Array(ai_skill_certification_request_args(
                            7,
                            42,
                            11,
                            3,
                            "retry-key",
                        ))
                    );
                    calls.fetch_add(1, Ordering::SeqCst);
                    ""
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let mut config =
        crate::session::test_support::test_config(Some("server-token-must-not-be-used"));
    config.stdb_host = format!("http://{}", listener.local_addr().expect("address"));
    let state = AppState::new(config);
    let identity = "a".repeat(64);
    let session = ApiSession {
        stdb_token: "certification-session".into(),
        identity_hex: identity.clone(),
        organization_id: Some(7),
        field_access: Some(stdb_auth::FieldAccessContext {
            organization_id: 7,
            role_id: 1,
            role_name: "skill-admin".into(),
            is_superuser: false,
            role_permissions: vec!["ai_skill:write".into()],
            identity_hex: identity,
            field_permissions: vec![],
            role_ids: vec![],
            org_permissions: vec![],
        }),
    };
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.expect("test server");
    });
    let accepted =
        dispatch_ai_skill_certification_request(&state, &session, 42, 11, 3, "retry-key")
            .await
            .expect("authorized enqueue");
    assert_eq!(accepted.actor_identity(), session.identity_hex);
    assert_eq!(accepted.company_scope().ids(), &[42]);
    assert_eq!(calls.load(Ordering::SeqCst), 1);

    assert!(matches!(
        dispatch_ai_skill_certification_request(&state, &session, 43, 11, 3, "other-key").await,
        Err(ApiError::Forbidden(_))
    ));
    let mut unaffiliated = session;
    unaffiliated.organization_id = None;
    assert!(
        dispatch_ai_skill_certification_request(&state, &unaffiliated, 42, 11, 3, "no-org",)
            .await
            .is_err()
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    server.abort();
}

const PAYMENT_PROVIDER_COMMANDS: [&str; 4] = [
    "upsert_payment_provider_connection",
    "register_payment_provider_principal",
    "create_payment_collection_intent",
    "materialize_payment_collection_intent",
];

#[test]
fn payment_provider_commands_stay_off_the_generic_session_surface() {
    for reducer in PAYMENT_PROVIDER_COMMANDS {
        let contract = payment_provider_session_contract(reducer).expect(reducer);
        assert_eq!(contract.exposure, Exposure::Denied, "{reducer}");
        assert!(session_reducer_contract(reducer).is_err(), "{reducer}");
        assert!(
            session_operation_contract(contract.contract_operation_id).is_err(),
            "{reducer}"
        );
    }
    for reducer in [
        "record_payment_provider_verification",
        "retire_payment_provider_principal",
        "create_payment_account",
        "not_a_reducer",
    ] {
        assert!(
            payment_provider_session_contract(reducer).is_err(),
            "{reducer}"
        );
    }
}

#[test]
fn whatsapp_principal_registration_stays_off_the_generic_session_surface() {
    let reducer = "register_crm_provider_principal";
    let contract =
        fixed_denied_params_contract(reducer, "RegisterCrmProviderPrincipalParams").unwrap();
    assert!(session_reducer_contract(reducer).is_err());
    assert!(session_operation_contract(contract.contract_operation_id).is_err());
    assert!(payment_provider_session_contract(reducer).is_err());
    assert!(fixed_denied_params_contract(reducer, "OtherParams").is_err());
}

#[tokio::test]
async fn payment_provider_commands_recheck_company_and_use_only_the_actor_credential() {
    use axum::{extract::Path, http::HeaderMap, routing::post, Router};
    use std::sync::{Arc, Mutex};

    let calls: Arc<Mutex<Vec<(String, Value)>>> = Arc::default();
    let observed = Arc::clone(&calls);
    let app = Router::new()
        .route(
            "/v1/database/test-module/sql",
            post(|headers: HeaderMap, sql: String| async move {
                assert_eq!(headers["authorization"], "Bearer payment-session");
                let rows = if sql.contains("FROM user_organization") {
                    vec![vec![json!(1), json!(7), json!(42), json!(true)]]
                } else {
                    vec![]
                };
                Json(json!([{
                    "schema": {"elements": [
                        {"name": {"some": "id"}},
                        {"name": {"some": "organization_id"}},
                        {"name": {"some": "company_id"}},
                        {"name": {"some": "is_active"}},
                    ]},
                    "rows": rows,
                }]))
            }),
        )
        .route(
            "/v1/database/test-module/call/:reducer",
            post(
                move |Path(reducer): Path<String>, headers: HeaderMap, Json(args): Json<Value>| {
                    let observed = Arc::clone(&observed);
                    async move {
                        assert_eq!(headers["authorization"], "Bearer payment-session");
                        observed.lock().expect("calls").push((reducer, args));
                        ""
                    }
                },
            ),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("listener");
    let mut config =
        crate::session::test_support::test_config(Some("server-token-must-not-be-used"));
    config.stdb_host = format!("http://{}", listener.local_addr().expect("address"));
    let state = AppState::new(config);
    let identity = "a".repeat(64);
    let session = ApiSession {
        stdb_token: "payment-session".into(),
        identity_hex: identity.clone(),
        organization_id: Some(7),
        field_access: Some(stdb_auth::FieldAccessContext {
            organization_id: 7,
            role_id: 1,
            role_name: "accountant".into(),
            is_superuser: false,
            role_permissions: vec![],
            identity_hex: identity,
            field_permissions: vec![],
            role_ids: vec![],
            org_permissions: vec![],
        }),
    };
    let server = tokio::spawn(async move {
        axum::serve(listener, app).await.expect("test server");
    });

    for reducer in PAYMENT_PROVIDER_COMMANDS {
        dispatch_payment_provider_command(&state, &session, 42, reducer, json!({"probe": 1}))
            .await
            .expect(reducer);
        assert!(matches!(
            dispatch_payment_provider_command(&state, &session, 43, reducer, json!({})).await,
            Err(ApiError::Forbidden(_))
        ));
    }
    dispatch_crm_provider_principal_registration(&state, &session, 42, 9, "0xabc")
        .await
        .expect("whatsapp principal");
    assert!(matches!(
        dispatch_crm_provider_principal_registration(&state, &session, 43, 9, "abc").await,
        Err(ApiError::Forbidden(_))
    ));
    assert!(dispatch_payment_provider_command(
        &state,
        &session,
        42,
        "record_payment_provider_verification",
        json!({}),
    )
    .await
    .is_err());
    let mut expected: Vec<_> = PAYMENT_PROVIDER_COMMANDS
        .iter()
        .map(|reducer| (reducer.to_string(), json!([7, {"probe": 1}])))
        .collect();
    expected.push((
        "register_crm_provider_principal".into(),
        json!([7, {"provider_account_id": 9, "executor_identity": {"__identity__": "0xabc"}}]),
    ));
    assert_eq!(*calls.lock().expect("calls"), expected);
    server.abort();
}

#[test]
fn zero_arg_and_unknown_reducers_are_not_session_exposed() {
    let zero_arg =
        stdb_client::reducer_contract("apply_global_migrations").expect("apply_global_migrations");
    assert!(zero_arg.params.is_empty());
    assert_eq!(zero_arg.exposure, Exposure::Denied);
    assert!(stdb_client::reducer_contract("not_a_reducer").is_none());
}

#[test]
fn typed_operation_resolves_locked_identity_and_not_reducer_name() {
    let contract = session_operation_contract("erp.create_account_account")
        .expect("session operation identity");
    assert_eq!(contract.name, "create_account_account");
    assert!(session_operation_contract("create_account_account").is_err());
    assert!(session_operation_contract("erp.apply_global_migrations").is_err());
}

#[test]
fn workflow_design_uses_session_scope_while_schedule_ticks_stay_private() {
    let contract =
        session_operation_contract("erp.save_workflow_design").expect("designer session operation");
    let params = json!({
        "workflow_key": "review",
        "model": "purchase_order",
        "name": "Review",
        "design": {
            "steps": [{
                "key": "inspect", "name": "Inspect", "kind": {"task": []},
                "role_id": 9, "delay_minutes": 0, "reject_to": "",
                "parallel_role_ids": [11], "escalate_after_minutes": 60,
                "escalation_role_id": 12, "condition_field": "", "condition_op": "",
                "condition_value": "", "condition_currency": "", "mapped_fields": []
            }],
            "layout": [],
            "sales_shortage": false, "record_event": false,
            "purchase_gate": {"none": []},
            "schedule": {"some": {"cron": "0 9 * * 1-5", "timezone": "UTC", "subject_id": 23}}
        }
    });
    let mut body = json!({
        "companyId": 42, "workflowVersionId": null,
        "expectedRevision": 0, "params": params
    });
    let args = named_command_args(contract, body.clone(), 7).expect("named design arguments");
    assert_eq!(
        validate_reducer_scope(contract, &args, 7).unwrap(),
        vec![42]
    );
    assert!(validate_reducer_scope(contract, &args, 8).is_err());
    let call = ReducerCall::from_name(contract.name, Value::Array(args)).unwrap();
    assert_eq!(
        call.args(),
        &[json!(7), json!(42), Value::Null, json!(0), params]
    );
    body["organizationId"] = json!(8);
    assert!(named_command_args(contract, body, 7).is_err());

    let control = session_operation_contract("erp.control_workflow_schedule")
        .expect("schedule control session operation");
    let body = json!({
        "companyId": 42, "workflowVersionId": 11,
        "expectedRevision": 3, "action": "pause"
    });
    let args = named_command_args(control, body, 7).expect("named schedule arguments");
    assert_eq!(validate_reducer_scope(control, &args, 7).unwrap(), vec![42]);
    assert_eq!(
        args,
        vec![json!(7), json!(42), json!(11), json!(3), json!("pause")]
    );
    assert!(session_operation_contract("erp.run_workflow_schedule").is_err());
    assert!(session_reducer_contract("run_workflow_schedule").is_err());
    assert!(ReducerCall::from_name("run_workflow_schedule", json!([7, 42])).is_ok());
}

#[test]
fn platform_profile_operations_require_superuser_before_dispatch() {
    for name in [
        "register_ai_platform_template",
        "set_ai_platform_default",
        "publish_ai_platform_skill",
    ] {
        assert!(matches!(
            require_platform_configuration_authority(name, false),
            Err(ApiError::Forbidden(_))
        ));
        assert!(require_platform_configuration_authority(name, true).is_ok());
        let contract = session_operation_contract(&format!("erp.{name}")).unwrap();
        assert!(contract.organization_position.is_none());
        assert!(contract.unscoped_reason.is_some());
    }
    let enrollment = session_operation_contract("erp.enroll_ai_company_defaults").unwrap();
    assert_eq!(enrollment.organization_position, Some(0));
    assert_eq!(enrollment.company_position, Some(1));
}

#[test]
fn company_ai_defaults_use_session_scope_and_reject_scope_injection() {
    let contract = session_operation_contract("erp.provision_ai_company_defaults")
        .expect("managed AI setup operation");
    assert_eq!(contract.organization_position, Some(0));
    assert_eq!(contract.company_position, Some(1));
    let body = json!({"companyId": 42, "agentId": 9, "intelligencePolicyRef": "alpha@1"});
    let args = named_command_args(contract, body.clone(), 7).expect("named setup arguments");
    assert_eq!(args, vec![json!(7), json!(42), json!(9), json!("alpha@1")]);
    assert_eq!(
        validate_reducer_scope(contract, &args, 7).unwrap(),
        vec![42]
    );
    assert!(validate_reducer_scope(contract, &args, 8).is_err());
    let mut injected = body.clone();
    injected["organizationId"] = json!(8);
    assert!(named_command_args(contract, injected, 7).is_err());
    let mut missing = body.clone();
    missing.as_object_mut().unwrap().remove("companyId");
    assert!(named_command_args(contract, missing, 7).is_err());
    let mut duplicate = body;
    duplicate["company_id"] = json!(43);
    assert!(named_command_args(contract, duplicate, 7).is_err());
    assert!(session_operation_contract("provision_ai_company_defaults").is_err());
}

#[test]
fn historical_payment_replay_has_one_signature_pinned_bff_boundary() {
    let contract = historical_payment_allocations_contract().expect("historical payment");
    assert_eq!(contract.exposure, Exposure::Denied);
    assert!(session_reducer_contract(contract.name).is_err());
    assert!(session_operation_contract(contract.contract_operation_id).is_err());

    let [company_scope] = stdb_client::company_scope_paths(contract.name) else {
        panic!("historical payment requires exactly one company scope path");
    };
    assert_eq!(company_scope.parameter_position, 1);
    assert_eq!(company_scope.path, ["company_id"]);
    assert!(company_scope.required);
    assert!(!company_scope.nullable);

    let args = [
        json!(7),
        json!({
            "company_id": 42,
            "payment_transaction_id": 11,
            "currency_id": 3,
            "allocations": [],
            "idempotency_key": "history-1",
            "metadata": { "none": [] }
        }),
    ];
    assert_eq!(
        validate_reducer_scope(contract, &args, 7).expect("valid nested company scope"),
        vec![42]
    );
    assert!(matches!(
        validate_reducer_scope(contract, &args, 8),
        Err(ApiError::Forbidden(_))
    ));
}

#[test]
fn account_create_requires_and_validates_the_selected_company() {
    let contract =
        session_operation_contract("erp.create_account_account").expect("account create operation");
    let args = named_command_args(
        contract,
        json!({ "params": { "company_id": { "some": 42 } } }),
        7,
    )
    .expect("named account create input");
    assert_eq!(args[0], json!(7));
    assert_eq!(
        validate_reducer_scope(contract, &args, 7).unwrap(),
        vec![42]
    );
    assert!(matches!(
        validate_reducer_scope(
            contract,
            &[json!(7), json!({ "company_id": { "none": [] } })],
            7,
        ),
        Err(ApiError::Unprocessable(_))
    ));
}

#[test]
fn manual_invoice_scope_accepts_generated_camel_case_and_rejects_ambiguity() {
    let contract = session_operation_contract("erp.create_manual_account_invoice")
        .expect("manual invoice operation");
    assert_eq!(
        validate_reducer_scope(contract, &[json!(7), json!({ "companyId": 42 })], 7).unwrap(),
        vec![42]
    );
    assert!(matches!(
        validate_reducer_scope(
            contract,
            &[json!(7), json!({ "company_id": 42, "companyId": 42 })],
            7,
        ),
        Err(ApiError::Unprocessable(_))
    ));
}

#[test]
fn form_configuration_mutators_are_session_exposed_and_org_scoped() {
    for reducer in [
        "add_user_custom_field",
        "add_form_field",
        "delete_user_custom_field",
        "delete_form_field",
        "initialize_default_form_configs",
        "publish_form_configuration",
        "set_form_role_config",
        "update_form_field",
    ] {
        let contract = stdb_client::reducer_contract(reducer).expect(reducer);
        assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
        assert_eq!(contract.organization_position, Some(0), "{reducer}");
        assert_eq!(contract.company_position, None, "{reducer}");
    }

    let seed = stdb_client::reducer_contract("seed_organization_form_configs")
        .expect("seed_organization_form_configs");
    assert_eq!(seed.exposure, Exposure::Denied);
    assert_eq!(seed.organization_position, Some(0));
    assert_eq!(seed.company_position, None);

    for reducer in [
        "delete_record_custom_field_values",
        "set_record_custom_field_values",
    ] {
        let contract = stdb_client::reducer_contract(reducer).expect(reducer);
        assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
        assert_eq!(contract.organization_position, Some(0), "{reducer}");
        assert_eq!(contract.company_position, Some(1), "{reducer}");
    }
}

#[test]
fn interactive_integration_operations_are_exposed_but_machine_callbacks_are_denied() {
    for reducer in [
        "create_whatsapp_business_account",
        "delete_integration",
        "delete_whatsapp_business_account",
        "set_whatsapp_primary_account",
        "update_whatsapp_business_account",
    ] {
        let contract = stdb_client::reducer_contract(reducer).expect(reducer);
        assert_eq!(contract.exposure, Exposure::Session, "{reducer}");
        assert_eq!(contract.organization_position, Some(0), "{reducer}");
        assert_eq!(contract.company_position, None, "{reducer}");
    }

    let create_drive = stdb_client::reducer_contract("create_google_drive_connection")
        .expect("create_google_drive_connection");
    assert_eq!(create_drive.exposure, Exposure::Session);
    assert_eq!(create_drive.organization_position, Some(0));
    assert_eq!(create_drive.company_position, Some(1));

    let update_drive = stdb_client::reducer_contract("update_google_drive_connection")
        .expect("update_google_drive_connection");
    assert_eq!(update_drive.exposure, Exposure::Session);
    assert_eq!(update_drive.organization_position, Some(1));
    assert_eq!(update_drive.company_position, None);

    let archive =
        stdb_client::reducer_contract("archive_ai_chat_session").expect("archive_ai_chat_session");
    assert_eq!(archive.exposure, Exposure::Session);
    assert_eq!(archive.organization_position, Some(0));
    assert_eq!(archive.company_position, Some(1));

    assert_eq!(
        stdb_client::company_scope_paths("create_whatsapp_business_account").len(),
        1
    );

    for reducer in [
        "record_google_drive_sync",
        "record_google_drive_sync_error",
        "record_whatsapp_health_check",
        "record_whatsapp_message_sent",
        "update_integration_status",
        "update_whatsapp_verification_status",
    ] {
        let contract = stdb_client::reducer_contract(reducer).expect(reducer);
        assert_eq!(contract.exposure, Exposure::Denied, "{reducer}");
    }
}

#[test]
fn internal_route_authorities_are_narrow_and_non_interchangeable() {
    assert!(InternalRouteAuthority::InvitationCreation.permits("create_user_invite"));
    assert!(!InternalRouteAuthority::InvitationCreation.permits("add_org_member"));
    assert!(!InternalRouteAuthority::InvitationAcceptance.permits("create_user_invite"));
    assert!(InternalRouteAuthority::PasswordRecovery.permits("bind_password_reset_token"));
    assert!(!InternalRouteAuthority::PasswordRecovery.permits("project_user_profile"));
    assert!(InternalRouteAuthority::ProviderWebhook.permits("receive_crm_provider_message"));
    assert!(!InternalRouteAuthority::ProviderWebhook.permits("add_org_member"));
    assert!(InternalRouteAuthority::InvitationAcceptance.permits("bind_user_profile"));
    assert!(!InternalRouteAuthority::InvitationAcceptance.permits("set_billing_status"));
}

#[test]
fn internal_route_scope_rejects_missing_or_foreign_organization() {
    let contract = stdb_client::reducer_contract("record_crm_provider_delivery")
        .expect("provider delivery contract");
    let args = [json!(42), json!({})];
    assert!(validate_internal_organization_scope(contract, &args, Some(42)).is_ok());
    assert!(matches!(
        validate_internal_organization_scope(contract, &args, Some(43)),
        Err(ApiError::Forbidden(_))
    ));
    assert!(matches!(
        validate_internal_organization_scope(contract, &args, None),
        Err(ApiError::Forbidden(_))
    ));
}

#[test]
fn organization_seeded_reference_reducer_is_session_scoped() {
    let contract = stdb_client::reducer_contract("create_country").expect("create_country");
    assert_eq!(contract.exposure, Exposure::Session);
    assert_eq!(contract.organization_position, Some(0));
    assert!(contract.company_position.is_none());
    assert!(contract.unscoped_reason.is_none());
    assert!(validate_reducer_scope(contract, &[json!(7)], 7).is_ok());
    assert!(matches!(
        validate_reducer_scope(contract, &[json!(8)], 7),
        Err(ApiError::Forbidden(_))
    ));
}

#[test]
fn named_command_injects_organization_at_the_contract_position() {
    let contract = stdb_client::reducer_contract("assign_role").expect("assign_role");
    let args = named_command_args(
        contract,
        json!({
            "user_identity": {},
            "role_id": 9,
            "params": {}
        }),
        7,
    )
    .expect("valid named command");

    assert_eq!(args, vec![json!({}), json!(9), json!(7), json!({})]);
}

#[test]
fn reducer_permission_denial_maps_upstream_530_to_forbidden() {
    let error = anyhow::Error::new(StdbClientError::Http(
        "530 <unknown status code>".into(),
        "Permission denied: write on account_move".into(),
    ));
    assert!(matches!(
        map_reducer_error(error),
        ApiError::Forbidden(message) if message == "Permission denied: write on account_move"
    ));
}

#[test]
fn reducer_validation_maps_upstream_530_to_unprocessable() {
    let error = anyhow::Error::new(StdbClientError::Http(
        "530 <unknown status code>".into(),
        "currency_id is required".into(),
    ));
    assert!(matches!(
        map_reducer_error(error),
        ApiError::Unprocessable(message) if message == "currency_id is required"
    ));
}

#[test]
fn named_command_rejects_client_supplied_tenant_and_missing_fields() {
    let contract = stdb_client::reducer_contract("create_lead").expect("create_lead");
    assert!(matches!(
        named_command_args(contract, json!({ "organization_id": 99, "params": {} }), 7,),
        Err(ApiError::Unprocessable(_))
    ));
    assert!(matches!(
        named_command_args(contract, json!({}), 7),
        Err(ApiError::Unprocessable(_))
    ));
}

#[test]
fn named_command_rejects_camel_case_forged_organization_field() {
    let contract = stdb_client::reducer_contract("create_lead").expect("create_lead");
    assert!(matches!(
        named_command_args(
            contract,
            json!({ "organizationId": 99, "params": {} }),
            7,
        ),
        Err(ApiError::Unprocessable(message))
            if message.contains("server-owned fields")
    ));
}

#[test]
fn named_command_accepts_camel_case_without_allowing_alias_duplicates() {
    let contract =
        stdb_client::reducer_contract("confirm_sales_order").expect("confirm_sales_order");
    let args = named_command_args(contract, json!({ "companyId": 9, "orderId": 12 }), 7)
        .expect("camel-case input");
    assert_eq!(args, vec![json!(7), json!(9), json!(12)]);
    assert!(matches!(
        named_command_args(
            contract,
            json!({ "companyId": 9, "company_id": 9, "orderId": 12 }),
            7,
        ),
        Err(ApiError::Unprocessable(_))
    ));
}

#[test]
fn named_command_preserves_sats_options_for_central_contract_normalization() {
    let contract = stdb_client::reducer_contract("create_workflow").expect("create_workflow");
    let args = named_command_args(
        contract,
        json!({
            "companyId": { "some": 42 },
            "params": { "metadata": { "none": [] } }
        }),
        7,
    )
    .expect("valid named command");
    assert_eq!(args[0], json!(7));
    assert_eq!(args[1], json!({ "some": 42 }));
    // Composite fields must retain SATS option encoding for SpacetimeDB.
    assert_eq!(args[2]["metadata"], json!({ "none": [] }));

    let args = named_command_args(
        contract,
        json!({
            "companyId": { "none": [] },
            "params": { "metadata": null }
        }),
        7,
    )
    .expect("nullable named command");
    assert_eq!(args[1], json!({ "none": [] }));
}
