//! HR Wave A — isolation, leave balance, payslip artifact, offboarding gate.
use std::time::Duration;

use spacetimedb::{Identity, ReducerContext, Table};

use crate::core::audit::audit_log;
use crate::core::organization::{company, create_company, CreateCompanyParams};
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::hr::contracts::{create_contract, hr_contract, CreateContractParams};
use crate::hr::employees::{
    archive_employee, create_employee, hr_employee, update_employee, CreateEmployeeParams,
    HrEmployee, UpdateEmployeeParams,
};
use crate::hr::integrations::{
    apply_hr_integration_intent, create_hr_integration_intent, hr_integration_intent,
    record_hr_integration_result, CreateHrIntegrationIntentParams, RecordHrIntegrationResultParams,
};
use crate::hr::leaves::{
    approve_leave, create_leave_request, create_leave_type, hr_leave, hr_leave_allocation,
    hr_leave_type, refuse_leave, submit_leave, CreateLeaveRequestParams, CreateLeaveTypeParams,
    HrLeave,
};
use crate::hr::offboarding::{
    complete_offboarding_item, start_offboarding, ArchiveEmployeeParams,
    CompleteOffboardingItemParams,
};
use crate::hr::payroll::{
    confirm_payslip, create_payroll_export_intent, create_payroll_structure, create_payslip,
    hr_payroll_export_intent, hr_payroll_structure, hr_payslip, record_payroll_export_result,
    ConfirmPayslipParams, CreatePayrollExportIntentParams, CreatePayrollStructureParams,
    CreatePayslipParams, HrPayslip, RecordPayrollExportResultParams,
};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::{EmploymentType, HrLeaveState, PayslipState};

fn seed_employee(ctx: &ReducerContext, fixture: &OrgFixture, name: &str) -> Result<u64, String> {
    create_employee(
        ctx,
        fixture.organization_id,
        CreateEmployeeParams {
            company_id: Some(fixture.company_id),
            name: name.to_string(),
            job_id: None,
            department_id: None,
            employment_type: EmploymentType::FullTime,
            work_email: None,
            employee_number: None,
            job_title: None,
            parent_id: None,
            coach_id: None,
            work_phone: None,
            mobile_phone: None,
            work_location: None,
            work_contact_partner_id: None,
            date_hired: Some(ctx.timestamp),
            gender: None,
            birthday: None,
            marital: None,
            emergency_contact: None,
            emergency_phone: None,
            barcode: None,
            pin: None,
            image_url: None,
            color: None,
            is_active: true,
            metadata: None,
        },
    )?;
    ctx.db
        .hr_employee()
        .employee_by_company()
        .filter(&fixture.company_id)
        .find(|e| e.name == name)
        .map(|e| e.id)
        .ok_or_else(|| format!("employee {name} missing after create"))
}

fn seed_leave_type(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    name: &str,
    max_leaves: f64,
) -> Result<u64, String> {
    create_leave_type(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreateLeaveTypeParams {
            name: name.to_string(),
            allocation_type: "fixed".to_string(),
            max_leaves,
            code: None,
            color: None,
            validity_start: None,
            validity_stop: None,
            is_active: true,
        },
    )?;
    ctx.db
        .hr_leave_type()
        .leave_type_by_org()
        .filter(&fixture.organization_id)
        .find(|lt| lt.name == name && lt.company_id == fixture.company_id)
        .map(|lt| lt.id)
        .ok_or_else(|| format!("leave type {name} missing"))
}

fn seed_payroll_structure(ctx: &ReducerContext, fixture: &OrgFixture) -> Result<u64, String> {
    let name = format!("Test Structure {}", fixture.company_id);
    create_payroll_structure(
        ctx,
        fixture.organization_id,
        CreatePayrollStructureParams {
            name: name.clone(),
            type_: "employee".to_string(),
            is_active: true,
        },
    )?;
    ctx.db
        .hr_payroll_structure()
        .payroll_structure_by_org()
        .filter(&fixture.organization_id)
        .find(|s| s.name == name)
        .map(|s| s.id)
        .ok_or_else(|| "payroll structure missing".to_string())
}

fn create_draft_leave(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    employee_id: u64,
    leave_type_id: u64,
    days: f64,
    tag: &str,
) -> Result<u64, String> {
    let date_from = ctx.timestamp;
    let date_to = ctx.timestamp + Duration::from_secs((days as u64).saturating_mul(86400));
    create_leave_request(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreateLeaveRequestParams {
            employee_id,
            leave_type_id,
            date_from,
            date_to,
            number_of_days: days,
            notes: Some(tag.to_string()),
            name: Some(tag.to_string()),
            manager_id: None,
        },
    )?;
    ctx.db
        .hr_leave()
        .leave_by_org()
        .filter(&fixture.organization_id)
        .find(|l| {
            l.company_id == fixture.company_id
                && l.employee_id == employee_id
                && l.notes.as_deref() == Some(tag)
        })
        .map(|l| l.id)
        .ok_or_else(|| format!("leave {tag} missing"))
}

fn latest_payslip_for_employee(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    employee_id: u64,
) -> Result<u64, String> {
    ctx.db
        .hr_payslip()
        .payslip_by_employee()
        .filter(&employee_id)
        .filter(|p| {
            p.organization_id == fixture.organization_id && p.company_id == fixture.company_id
        })
        .max_by_key(|p| p.id)
        .map(|p| p.id)
        .ok_or_else(|| "payslip missing".to_string())
}

pub fn test_statutory_integration_requires_canonical_provider_result(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let idempotency_key = format!("stp-unavailable-{}", fixture.company_id);
    create_hr_integration_intent(
        ctx,
        fixture.organization_id,
        CreateHrIntegrationIntentParams {
            company_id: Some(fixture.company_id),
            intent_kind: "stp".to_string(),
            idempotency_key: idempotency_key.clone(),
            payslip_id: None,
            export_intent_id: None,
            payload: r#"{"requested_action":"submit"}"#.to_string(),
            metadata: None,
        },
    )?;
    let intent = ctx
        .db
        .hr_integration_intent()
        .hr_intent_by_key()
        .filter(&idempotency_key)
        .find(|row| row.organization_id == fixture.organization_id)
        .ok_or("STP integration intent missing")?;

    {
        use crate::core::cold_tier_identity::{
            cold_tier_service_identity, ColdTierServiceIdentity, HR_INTEGRATION_WORKER_SERVICE,
        };
        let platform_id = format!("test-hr-integration-worker-{}", fixture.organization_id);
        if ctx
            .db
            .cold_tier_service_identity()
            .platform_id()
            .find(&platform_id)
            .is_none()
        {
            ctx.db
                .cold_tier_service_identity()
                .insert(ColdTierServiceIdentity {
                    platform_id,
                    organization_id: fixture.organization_id,
                    service_name: HR_INTEGRATION_WORKER_SERVICE.into(),
                    identity: ctx.sender(),
                    is_active: true,
                    registered_by: ctx.sender(),
                    registered_at: ctx.timestamp,
                    retired_at: None,
                });
        }
    }
    apply_hr_integration_intent(ctx, fixture.organization_id, intent.id)?;
    let unavailable = ctx
        .db
        .hr_integration_intent()
        .id()
        .find(&intent.id)
        .ok_or("STP integration intent missing after apply")?;
    if unavailable.status != "failed"
        || unavailable.result_ref.is_some()
        || unavailable.external_ref.is_some()
        || unavailable.applied_at.is_some()
        || unavailable.attempt_count != 1
        || !unavailable
            .last_error
            .as_deref()
            .unwrap_or_default()
            .contains("provider adapter is unavailable")
    {
        return Err("unconfigured STP must persist a canonical failed outcome".into());
    }

    let missing_reference = record_hr_integration_result(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        intent.id,
        RecordHrIntegrationResultParams {
            status: "applied".to_string(),
            external_ref: None,
            payload_hash: None,
            result_ref: None,
            last_error: None,
            metadata: None,
            gross_wage: None,
            net_wage: None,
            calculation_metadata: None,
        },
    );
    if missing_reference.is_ok() {
        return Err("STP applied status must require a real provider reference".into());
    }
    let after_rejection = ctx
        .db
        .hr_integration_intent()
        .id()
        .find(&intent.id)
        .ok_or("STP integration intent missing after rejected result")?;
    if after_rejection.status != "failed" || after_rejection.attempt_count != 1 {
        return Err("rejected provider result must leave the failed row unchanged".into());
    }

    record_hr_integration_result(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        intent.id,
        RecordHrIntegrationResultParams {
            status: "applied".to_string(),
            external_ref: None,
            payload_hash: Some("sha256:provider-payload".to_string()),
            result_ref: Some("provider-receipt-001".to_string()),
            last_error: None,
            metadata: None,
            gross_wage: None,
            net_wage: None,
            calculation_metadata: None,
        },
    )?;
    let applied = ctx
        .db
        .hr_integration_intent()
        .id()
        .find(&intent.id)
        .ok_or("STP integration intent missing after canonical result")?;
    if applied.status != "applied"
        || applied.result_ref.as_deref() != Some("provider-receipt-001")
        || applied.applied_at.is_none()
        || applied.attempt_count != 2
    {
        return Err("canonical provider result was not persisted exactly".into());
    }
    Ok(())
}

pub fn test_company_isolation_on_leave_and_payslip(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;
    let employee_a = seed_employee(ctx, &fixture_a, "Iso Leave Emp")?;
    let leave_type_a = seed_leave_type(ctx, &fixture_a, "Iso Leave Type", 10.0)?;
    let leave_id = create_draft_leave(ctx, &fixture_a, employee_a, leave_type_a, 2.0, "iso-leave")?;
    submit_leave(
        ctx,
        fixture_a.organization_id,
        fixture_a.company_id,
        leave_id,
    )?;

    let cross_leave = approve_leave(
        ctx,
        fixture_b.organization_id,
        fixture_b.company_id,
        leave_id,
    );
    if cross_leave.is_ok() {
        return Err("company B must not approve company A leave".into());
    }

    let structure_a = seed_payroll_structure(ctx, &fixture_a)?;
    create_payslip(
        ctx,
        fixture_a.organization_id,
        CreatePayslipParams {
            company_id: Some(fixture_a.company_id),
            employee_id: employee_a,
            struct_id: structure_a,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400 * 30),
            basic_wage: 5000.0,
            contract_id: None,
            notes: None,
        },
    )?;
    let payslip_id = latest_payslip_for_employee(ctx, &fixture_a, employee_a)?;

    let cross_payslip = confirm_payslip(
        ctx,
        fixture_b.organization_id,
        payslip_id,
        ConfirmPayslipParams {
            company_id: Some(fixture_b.company_id),
            gross_wage: 5000.0,
            net_wage: 4000.0,
            calculation_source: "manual".to_string(),
        },
    );
    if cross_payslip.is_ok() {
        return Err("company B must not confirm company A payslip".into());
    }
    Ok(())
}

pub fn test_payslip_approval_rejects_self_approval(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Payroll Self Approval Emp")?;
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .ok_or("employee missing")?;
    ctx.db.hr_employee().id().update(HrEmployee {
        user_id: Some(ctx.sender()),
        ..employee
    });
    let structure_id = seed_payroll_structure(ctx, &fixture)?;
    create_payslip(
        ctx,
        fixture.organization_id,
        CreatePayslipParams {
            company_id: Some(fixture.company_id),
            employee_id,
            struct_id: structure_id,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400 * 30),
            basic_wage: 5000.0,
            contract_id: None,
            notes: Some("self-approval-proof".to_string()),
        },
    )?;
    let payslip_id = latest_payslip_for_employee(ctx, &fixture, employee_id)?;
    let result = confirm_payslip(
        ctx,
        fixture.organization_id,
        payslip_id,
        ConfirmPayslipParams {
            company_id: Some(fixture.company_id),
            gross_wage: 5000.0,
            net_wage: 4000.0,
            calculation_source: "manual".to_string(),
        },
    );
    let error = result.expect_err("employee must not approve own payslip");
    if !error.contains("own payslip") {
        return Err(format!("unexpected self-approval error: {error}"));
    }
    let unchanged = ctx
        .db
        .hr_payslip()
        .id()
        .find(&payslip_id)
        .ok_or("payslip missing after denied approval")?;
    if unchanged.state != PayslipState::Draft {
        return Err("denied self-approval changed payslip state".to_string());
    }
    Ok(())
}

pub fn test_leave_approve_consumes_balance(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Balance Emp")?;
    let leave_type_id = seed_leave_type(ctx, &fixture, "Balance Type", 5.0)?;
    let leave_a = create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 3.0, "bal-a")?;
    submit_leave(ctx, fixture.organization_id, fixture.company_id, leave_a)?;

    // Reservation happens at submit (before approval).
    let alloc_after_submit = ctx
        .db
        .hr_leave_allocation()
        .leave_allocation_by_employee()
        .filter(&employee_id)
        .find(|a| a.leave_type_id == leave_type_id)
        .ok_or_else(|| "allocation missing after submit".to_string())?;
    if (alloc_after_submit.used_days - 3.0).abs() > f64::EPSILON {
        return Err(format!(
            "expected 3 reserved days after submit, got {}",
            alloc_after_submit.used_days
        ));
    }

    approve_leave(ctx, fixture.organization_id, fixture.company_id, leave_a)?;

    let alloc = ctx
        .db
        .hr_leave_allocation()
        .leave_allocation_by_employee()
        .filter(&employee_id)
        .find(|a| a.leave_type_id == leave_type_id)
        .ok_or_else(|| "allocation missing".to_string())?;
    if (alloc.used_days - 3.0).abs() > f64::EPSILON {
        return Err(format!(
            "expected 3 used days after approve, got {}",
            alloc.used_days
        ));
    }

    let leave_b = create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 3.0, "bal-b")?;
    let over = submit_leave(ctx, fixture.organization_id, fixture.company_id, leave_b);
    if over.is_ok() {
        return Err("over-balance submit should fail".into());
    }
    Ok(())
}

pub fn test_payslip_done_requires_artifact(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Payslip Artifact Emp")?;
    let structure_id = seed_payroll_structure(ctx, &fixture)?;
    create_payslip(
        ctx,
        fixture.organization_id,
        CreatePayslipParams {
            company_id: Some(fixture.company_id),
            employee_id,
            struct_id: structure_id,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400 * 30),
            basic_wage: 3000.0,
            contract_id: None,
            notes: None,
        },
    )?;
    let payslip_id = latest_payslip_for_employee(ctx, &fixture, employee_id)?;
    confirm_payslip(
        ctx,
        fixture.organization_id,
        payslip_id,
        ConfirmPayslipParams {
            company_id: Some(fixture.company_id),
            gross_wage: 3000.0,
            net_wage: 2500.0,
            calculation_source: "manual".to_string(),
        },
    )?;
    let payslip = ctx
        .db
        .hr_payslip()
        .id()
        .find(&payslip_id)
        .ok_or_else(|| "payslip missing".to_string())?;
    if payslip.state == PayslipState::Done {
        return Err("Verify payslip must not be Done without artifact".into());
    }

    create_payroll_export_intent(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        payslip_id,
        CreatePayrollExportIntentParams {
            pack_key: Some("au".to_string()),
            idempotency_key: format!("test-intent-{payslip_id}"),
            payload: r#"{"employee":"test"}"#.to_string(),
            metadata: None,
        },
    )?;
    let intent_id = ctx
        .db
        .hr_payroll_export_intent()
        .payroll_export_intent_by_payslip()
        .filter(&payslip_id)
        .map(|i| i.id)
        .max()
        .ok_or_else(|| "export intent missing".to_string())?;

    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == fixture.organization_id
                && commit.operation_id == "erp.create_payroll_export_intent"
                && commit.correlation_id
                    == format!("payslip:{payslip_id}:export-intent:{intent_id}")
        })
        .collect();
    if commits.len() != 1 || commits[0].row_change_count != 2 {
        return Err(format!("payroll intent commit mismatch: {}", commits.len()));
    }
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == fixture.organization_id
                && change.commit_sequence == commits[0].sequence
        })
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let tables: Vec<_> = changes
        .iter()
        .map(|change| change.table_name.as_str())
        .collect();
    if tables != ["hr_payslip", "hr_payroll_export_intent"]
        || changes
            .iter()
            .any(|change| change.organization_id != fixture.organization_id)
        || changes[0].row_identity_json != format!(r#"{{"id":{payslip_id}}}"#)
        || changes[1].row_identity_json != format!(r#"{{"id":{intent_id}}}"#)
        || changes
            .iter()
            .enumerate()
            .any(|(ordinal, change)| change.ordinal as usize != ordinal)
    {
        return Err(format!(
            "payroll intent row order/scope mismatch: {tables:?}"
        ));
    }

    // Exercise the repair path: an existing idempotency key must emit the
    // repaired payslip plus intent in one complete commit, then become a no-op.
    let repair_payslip = ctx
        .db
        .hr_payslip()
        .id()
        .find(&payslip_id)
        .ok_or_else(|| "payslip missing before repair retry".to_string())?;
    ctx.db.hr_payslip().id().update(HrPayslip {
        export_intent_id: None,
        ..repair_payslip
    });
    create_payroll_export_intent(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        payslip_id,
        CreatePayrollExportIntentParams {
            pack_key: Some("au".to_string()),
            idempotency_key: format!("test-intent-{payslip_id}"),
            payload: r#"{"employee":"test"}"#.to_string(),
            metadata: None,
        },
    )?;
    let repaired_commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == fixture.organization_id
                && commit.operation_id == "erp.create_payroll_export_intent"
                && commit.correlation_id
                    == format!("payslip:{payslip_id}:export-intent:{intent_id}")
        })
        .collect();
    if repaired_commits.len() != 2 {
        return Err(format!(
            "repair retry should emit exactly one additional commit, got {}",
            repaired_commits.len()
        ));
    }
    let repair_commit = repaired_commits
        .iter()
        .max_by_key(|commit| commit.sequence)
        .ok_or_else(|| "repair commit missing".to_string())?;
    let mut repair_changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == fixture.organization_id
                && change.commit_sequence == repair_commit.sequence
        })
        .collect();
    repair_changes.sort_by_key(|change| change.ordinal);
    if repair_changes.len() != 2
        || repair_changes[0].table_name != "hr_payslip"
        || repair_changes[1].table_name != "hr_payroll_export_intent"
        || repair_changes[0].row_identity_json != format!(r#"{{"id":{payslip_id}}}"#)
        || repair_changes[1].row_identity_json != format!(r#"{{"id":{intent_id}}}"#)
        || repair_changes.iter().enumerate().any(|(ordinal, change)| {
            change.ordinal as usize != ordinal
                || change.change_kind != "upsert"
                || change.organization_id != fixture.organization_id
        })
    {
        return Err("repair commit row order, identities, or scope mismatch".to_string());
    }
    create_payroll_export_intent(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        payslip_id,
        CreatePayrollExportIntentParams {
            pack_key: Some("au".to_string()),
            idempotency_key: format!("test-intent-{payslip_id}"),
            payload: r#"{"employee":"test"}"#.to_string(),
            metadata: None,
        },
    )?;
    let commits_after_noop: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == fixture.organization_id
                && commit.operation_id == "erp.create_payroll_export_intent"
                && commit.correlation_id
                    == format!("payslip:{payslip_id}:export-intent:{intent_id}")
        })
        .collect();
    if commits_after_noop.len() != 2 {
        return Err("exact idempotent retry should not emit another commit".to_string());
    }

    let bad_applied = record_payroll_export_result(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        intent_id,
        RecordPayrollExportResultParams {
            status: "applied".to_string(),
            external_ref: None,
            payload_hash: None,
            last_error: None,
            metadata: None,
        },
    );
    if bad_applied.is_ok() {
        return Err("applied without artifact ref should fail".into());
    }

    record_payroll_export_result(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        intent_id,
        RecordPayrollExportResultParams {
            status: "applied".to_string(),
            external_ref: Some("STP-REF-001".to_string()),
            payload_hash: Some("sha256:test".to_string()),
            last_error: None,
            metadata: None,
        },
    )?;
    let done = ctx
        .db
        .hr_payslip()
        .id()
        .find(&payslip_id)
        .ok_or_else(|| "payslip missing".to_string())?;
    if done.state != PayslipState::Done {
        return Err(format!("expected Done, got {:?}", done.state));
    }
    Ok(())
}

/// HR-006: `create_payslip` (the payslip-generation reducer) must persist a
/// payslip that correctly references the supplied contract, and the derived
/// pay-period / wage figures must match what was requested against that
/// contract.
pub fn test_payslip_generation_references_contract(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Payslip Contract Emp")?;
    let structure_id = seed_payroll_structure(ctx, &fixture)?;

    let currency_id = ctx
        .db
        .company()
        .id()
        .find(&fixture.company_id)
        .ok_or("fixture company missing while seeding payslip contract test")?
        .currency_id;

    let contract_wage = 6200.0;
    let contract_name = format!("Payslip Contract {}", fixture.company_id);
    create_contract(
        ctx,
        fixture.organization_id,
        CreateContractParams {
            company_id: Some(fixture.company_id),
            employee_id,
            name: contract_name.clone(),
            date_start: ctx.timestamp,
            wage: contract_wage,
            currency_id,
            job_id: None,
            department_id: None,
            date_end: None,
            notes: None,
        },
    )?;
    let contract_id = ctx
        .db
        .hr_contract()
        .contract_by_employee()
        .filter(&employee_id)
        .find(|c| {
            c.organization_id == fixture.organization_id
                && c.company_id == fixture.company_id
                && c.name == contract_name
        })
        .map(|c| c.id)
        .ok_or_else(|| "contract missing after create".to_string())?;

    let date_from = ctx.timestamp;
    let date_to = ctx.timestamp + Duration::from_secs(86400 * 30);
    create_payslip(
        ctx,
        fixture.organization_id,
        CreatePayslipParams {
            company_id: Some(fixture.company_id),
            employee_id,
            struct_id: structure_id,
            date_from,
            date_to,
            basic_wage: contract_wage,
            contract_id: Some(contract_id),
            notes: None,
        },
    )?;

    let payslip_id = latest_payslip_for_employee(ctx, &fixture, employee_id)?;
    let payslip = ctx
        .db
        .hr_payslip()
        .id()
        .find(&payslip_id)
        .ok_or_else(|| "payslip missing after create".to_string())?;

    if payslip.contract_id != Some(contract_id) {
        return Err(format!(
            "expected payslip.contract_id == Some({contract_id}), got {:?}",
            payslip.contract_id
        ));
    }
    if payslip.employee_id != employee_id {
        return Err(format!(
            "expected payslip.employee_id == {employee_id}, got {}",
            payslip.employee_id
        ));
    }
    if (payslip.basic_wage - contract_wage).abs() > f64::EPSILON {
        return Err(format!(
            "expected payslip.basic_wage {contract_wage} to match contract wage, got {}",
            payslip.basic_wage
        ));
    }
    if payslip.date_from != date_from || payslip.date_to != date_to {
        return Err(
            "payslip pay period does not match the requested date_from/date_to".to_string(),
        );
    }
    if payslip.state != PayslipState::Draft {
        return Err(format!(
            "expected a freshly generated payslip to be Draft, got {:?}",
            payslip.state
        ));
    }

    Ok(())
}

pub fn test_offboarding_gates_archive(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Offboard Emp")?;

    let blocked = archive_employee(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
        ArchiveEmployeeParams {
            termination_date: None,
            override_incomplete_checklist: false,
            override_reason: None,
        },
    );
    if blocked.is_ok() {
        return Err("archive without checklist should fail".into());
    }

    start_offboarding(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
    )?;
    for item in ["assets_returned", "access_revoked", "docs_collected"] {
        complete_offboarding_item(
            ctx,
            fixture.organization_id,
            fixture.company_id,
            employee_id,
            CompleteOffboardingItemParams {
                item: item.to_string(),
                notes: None,
            },
        )?;
    }

    archive_employee(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
        ArchiveEmployeeParams {
            termination_date: None,
            override_incomplete_checklist: false,
            override_reason: None,
        },
    )?;
    let archived = ctx
        .db
        .hr_employee()
        .id()
        .find(&employee_id)
        .ok_or_else(|| "employee missing".to_string())?;
    if archived.is_active {
        return Err("employee should be inactive after archive".into());
    }
    Ok(())
}

pub fn test_offboarding_override_audit(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Override Emp")?;
    start_offboarding(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
    )?;
    complete_offboarding_item(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
        CompleteOffboardingItemParams {
            item: "assets_returned".to_string(),
            notes: None,
        },
    )?;

    archive_employee(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        employee_id,
        ArchiveEmployeeParams {
            termination_date: None,
            override_incomplete_checklist: true,
            override_reason: Some("HR director waiver".to_string()),
        },
    )?;
    Ok(())
}

pub fn test_leave_must_be_submitted_before_approve(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let employee_id = seed_employee(ctx, &fixture, "Draft Leave Emp")?;
    let leave_type_id = seed_leave_type(ctx, &fixture, "Draft Type", 5.0)?;
    let leave_id =
        create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 1.0, "draft-only")?;
    let leave = ctx
        .db
        .hr_leave()
        .id()
        .find(&leave_id)
        .ok_or_else(|| "leave missing".to_string())?;
    if leave.state != HrLeaveState::Draft {
        return Err("leave should start in Draft".into());
    }
    let early = approve_leave(ctx, fixture.organization_id, fixture.company_id, leave_id);
    if early.is_ok() {
        return Err("draft leave approve should fail".into());
    }
    Ok(())
}

/// Soft-FK: leave create must reject a leave_type from another organization.
pub fn test_leave_rejects_foreign_leave_type(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture_a = OrgFixture::seed_minimal(ctx)?;
    let fixture_b = OrgFixture::seed_minimal(ctx)?;
    let employee_a = seed_employee(ctx, &fixture_a, "Foreign LT Emp")?;
    let leave_type_b = seed_leave_type(ctx, &fixture_b, "Foreign Leave Type", 10.0)?;

    let err = create_leave_request(
        ctx,
        fixture_a.organization_id,
        fixture_a.company_id,
        CreateLeaveRequestParams {
            employee_id: employee_a,
            leave_type_id: leave_type_b,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400),
            number_of_days: 1.0,
            notes: Some("foreign-lt".to_string()),
            name: Some("foreign-lt".to_string()),
            manager_id: None,
        },
    )
    .expect_err("foreign leave_type must be rejected");

    if !err.contains("different organization") && !err.contains("does not belong") {
        return Err(format!("unexpected foreign leave_type error: {err}"));
    }
    Ok(())
}

/// Soft-FK: same-org cross-company leave_type must be rejected.
pub fn test_leave_rejects_cross_company_leave_type(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;

    let fixture = OrgFixture::seed_minimal(ctx)?;
    let currency_id = ctx
        .db
        .company()
        .id()
        .find(&fixture.company_id)
        .ok_or("Harness company not found")?
        .currency_id;
    create_company(
        ctx,
        fixture.organization_id,
        CreateCompanyParams {
            name: "HR SoftFK Company B".to_string(),
            code: format!("HRB-{}", fixture.company_id),
            currency_id,
            fiscal_year_end_month: 12,
            fiscal_year_end_day: 31,
            is_parent: false,
            parent_id: None,
            tax_id: None,
            company_registry: None,
            address_street: None,
            address_city: None,
            address_zip: None,
            address_country_code: None,
            metadata: Some(r#"{"harness":"hr-soft-fk-b"}"#.to_string()),
        },
    )?;
    let company_b = ctx
        .db
        .company()
        .company_by_org()
        .filter(&fixture.organization_id)
        .map(|c| c.id)
        .filter(|id| *id != fixture.company_id)
        .max()
        .ok_or_else(|| "sibling company B missing".to_string())?;

    let employee_a = seed_employee(ctx, &fixture, "Cross Co Leave Emp")?;
    create_leave_type(
        ctx,
        fixture.organization_id,
        company_b,
        CreateLeaveTypeParams {
            name: "Sibling Co Leave Type".to_string(),
            allocation_type: "fixed".to_string(),
            max_leaves: 10.0,
            code: None,
            color: None,
            validity_start: None,
            validity_stop: None,
            is_active: true,
        },
    )?;
    let leave_type_b = ctx
        .db
        .hr_leave_type()
        .leave_type_by_org()
        .filter(&fixture.organization_id)
        .find(|lt| lt.name == "Sibling Co Leave Type" && lt.company_id == company_b)
        .map(|lt| lt.id)
        .ok_or_else(|| "sibling leave type missing".to_string())?;

    let err = create_leave_request(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        CreateLeaveRequestParams {
            employee_id: employee_a,
            leave_type_id: leave_type_b,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400),
            number_of_days: 1.0,
            notes: Some("cross-co-lt".to_string()),
            name: Some("cross-co-lt".to_string()),
            manager_id: None,
        },
    )
    .expect_err("cross-company leave_type must be rejected");

    if !err.contains("does not belong to this company") {
        return Err(format!("unexpected cross-company leave_type error: {err}"));
    }
    Ok(())
}

fn leave_row(ctx: &ReducerContext, leave_id: u64) -> Result<HrLeave, String> {
    ctx.db
        .hr_leave()
        .id()
        .find(&leave_id)
        .ok_or_else(|| format!("leave {leave_id} missing"))
}

/// Run `op`, require it to fail with `expected` in the message, and require
/// the leave row to be unchanged afterwards.
fn expect_rejected_unchanged(
    ctx: &ReducerContext,
    leave_id: u64,
    label: &str,
    expected: &str,
    op: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let before = leave_row(ctx, leave_id)?;
    let effects = || {
        let mut allocations: Vec<_> = ctx
            .db
            .hr_leave_allocation()
            .iter()
            .filter(|row| {
                row.employee_id == before.employee_id && row.leave_type_id == before.leave_type_id
            })
            .map(|row| (row.id, row.allocated_days, row.used_days))
            .collect();
        allocations.sort_by_key(|row| row.0);
        let mut audits: Vec<_> = ctx
            .db
            .audit_log()
            .iter()
            .filter(|row| {
                row.organization_id == before.organization_id
                    && row.table_name == "hr_leave"
                    && row.record_id == leave_id
            })
            .map(|row| row.id)
            .collect();
        audits.sort_unstable();
        let mut commits: Vec<_> = ctx
            .db
            .organization_commit()
            .iter()
            .filter(|row| row.organization_id == before.organization_id)
            .map(|row| row.id)
            .collect();
        commits.sort();
        (allocations, audits, commits)
    };
    let before_effects = effects();
    match op() {
        Ok(()) => return Err(format!("{label}: must be rejected")),
        Err(message) if message.contains(expected) => {}
        Err(message) => return Err(format!("{label}: unexpected rejection: {message}")),
    }
    if leave_row(ctx, leave_id)? != before {
        return Err(format!("{label}: rejected call mutated the leave"));
    }
    if effects() != before_effects {
        return Err(format!(
            "{label}: rejected call changed balance, audit or durable effects"
        ));
    }
    Ok(())
}

/// COV-09: submit → approve / refuse are exact one-way transitions. Replays,
/// wrong-state transitions, self-approval and a same-person second approval
/// are all rejected and leave the row unchanged.
pub fn test_leave_approval_rejects_replay_and_self_approval(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let employee_id = seed_employee(ctx, &fixture, "Cov09 Emp")?;
    // A linked, distinct requester makes the successful SoD case explicit.
    if ctx.sender() == Identity::__dummy() {
        return Err("COV-09 requires a non-dummy test caller".into());
    }
    let employee = ctx
        .db
        .hr_employee()
        .id()
        .find(employee_id)
        .ok_or("employee missing")?;
    ctx.db.hr_employee().id().update(HrEmployee {
        user_id: Some(Identity::__dummy()),
        ..employee
    });
    let leave_type_id = seed_leave_type(ctx, &fixture, "Cov09 Type", 30.0)?;

    // Submit → approve, with replays of both.
    let approved = create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 2.0, "cov09-a")?;
    // An imported draft may not have passed the create form's validation.
    let original = leave_row(ctx, approved)?;
    ctx.db.hr_leave().id().update(HrLeave {
        number_of_days: -1.0,
        ..leave_row(ctx, approved)?
    });
    expect_rejected_unchanged(
        ctx,
        approved,
        "invalid draft",
        "Invalid leave duration",
        || submit_leave(ctx, org, company, approved),
    )?;
    if crate::submissions::latest(ctx, "leave", approved).is_some() {
        return Err("invalid leave produced a submission".into());
    }
    ctx.db.hr_leave().id().update(original);
    submit_leave(ctx, org, company, approved)?;
    if leave_row(ctx, approved)?.state != HrLeaveState::Confirm {
        return Err("submit did not reach Confirm".into());
    }
    expect_rejected_unchanged(ctx, approved, "submit replay", "from Draft state", || {
        submit_leave(ctx, org, company, approved)
    })?;
    approve_leave(ctx, org, company, approved)?;
    let row = leave_row(ctx, approved)?;
    if row.state != HrLeaveState::Validated || row.first_approver_id != Some(ctx.sender()) {
        return Err("approve did not reach Validated with the approver recorded".into());
    }
    expect_rejected_unchanged(ctx, approved, "approve replay", "already approved", || {
        approve_leave(ctx, org, company, approved)
    })?;
    expect_rejected_unchanged(
        ctx,
        approved,
        "refuse validated",
        "cannot be refused",
        || refuse_leave(ctx, org, company, approved),
    )?;

    // Submit → refuse, with a replay and a late approval.
    let refused = create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 1.0, "cov09-r")?;
    submit_leave(ctx, org, company, refused)?;
    refuse_leave(ctx, org, company, refused)?;
    if leave_row(ctx, refused)?.state != HrLeaveState::Refused {
        return Err("refuse did not reach Refused".into());
    }
    expect_rejected_unchanged(ctx, refused, "refuse replay", "already refused", || {
        refuse_leave(ctx, org, company, refused)
    })?;
    expect_rejected_unchanged(
        ctx,
        refused,
        "approve refused",
        "cannot be approved",
        || approve_leave(ctx, org, company, refused),
    )?;

    // Dual approval (> 5 days): the same person cannot give both approvals.
    let dual = create_draft_leave(ctx, &fixture, employee_id, leave_type_id, 6.0, "cov09-d")?;
    submit_leave(ctx, org, company, dual)?;
    approve_leave(ctx, org, company, dual)?;
    if leave_row(ctx, dual)?.state != HrLeaveState::ValidatedOne {
        return Err("first of two approvals did not reach ValidatedOne".into());
    }
    expect_rejected_unchanged(
        ctx,
        dual,
        "same-person second approval",
        "different approver",
        || approve_leave(ctx, org, company, dual),
    )?;

    // Self-approval: the requester's linked user cannot approve.
    let self_employee = seed_employee(ctx, &fixture, "Cov09 Self Emp")?;
    update_employee(
        ctx,
        org,
        company,
        self_employee,
        UpdateEmployeeParams {
            name: None,
            job_title: None,
            job_id: None,
            department_id: None,
            parent_id: None,
            work_email: None,
            work_phone: None,
            mobile_phone: None,
            work_location: None,
            work_contact_partner_id: None,
            employment_type: None,
            user_id: Some(ctx.sender()),
        },
    )?;
    let own = create_draft_leave(ctx, &fixture, self_employee, leave_type_id, 1.0, "cov09-s")?;
    submit_leave(ctx, org, company, own)?;
    expect_rejected_unchanged(ctx, own, "self approval", "your own leave", || {
        approve_leave(ctx, org, company, own)
    })?;
    check_leave_resubmissions(ctx, org, company, own, dual)
}

fn check_leave_resubmissions(
    ctx: &ReducerContext,
    org: u64,
    company: u64,
    own: u64,
    dual: u64,
) -> Result<(), String> {
    use crate::hr::leaves::{decide_leave_submission, reset_leave_to_draft, resubmit_leave};
    use crate::submissions::{latest, review_submission};
    use crate::workflow::action_registry::{
        snapshot_guarded_action, GuardedActionInput, GuardedActionKey,
        GUARDED_ACTION_SCHEMA_VERSION,
    };
    use serde_json::json;

    let revision = |id| latest(ctx, "leave", id).ok_or("missing leave submission");
    let first = revision(own)?;
    let own_row = leave_row(ctx, own)?;
    let reserved = || {
        ctx.db
            .hr_leave_allocation()
            .leave_allocation_by_employee()
            .filter(&own_row.employee_id)
            .map(|row| row.used_days)
            .sum::<f64>()
    };
    let correct = |id: u64, previous: u64, days: f64| {
        resubmit_leave(
            ctx,
            org,
            company,
            json!({
                "leaveId": id.to_string(), "expectedRevision": previous.to_string(),
                "correction": {
                    "leaveTypeId": own_row.leave_type_id.to_string(),
                    "dateFrom": own_row.date_from.to_micros_since_unix_epoch().to_string(),
                    "dateTo": own_row.date_to.to_micros_since_unix_epoch().to_string(),
                    "numberOfDays": days
                }
            })
            .to_string(),
        )
    };
    let decide = |id: u64, version: u64, stage: &str, action: &str| {
        decide_leave_submission(
            ctx,
            org,
            company,
            json!({
                "leaveId": id.to_string(), "expectedRevision": version.to_string(),
                "expectedState": stage, "decision": action
            })
            .to_string(),
        )
    };
    expect_rejected_unchanged(ctx, own, "edit pending", "returned draft", || {
        correct(own, first.id, 0.5)
    })?;
    reset_leave_to_draft(ctx, org, company, own)?;
    expect_rejected_unchanged(ctx, own, "over balance", "insufficient leave", || {
        correct(own, first.id, 31.0)
    })?;
    if reserved() != 0.0 || revision(own)?.id != first.id {
        return Err("failed correction reserved leave or changed history".into());
    }
    correct(own, first.id, 0.5)?;
    let second = revision(own)?;
    let original = ctx
        .db
        .review_submission()
        .id()
        .find(first.id)
        .ok_or("original submission lost")?;
    let fields = serde_json::from_str::<serde_json::Value>(&second.fields_json)
        .map_err(|e| e.to_string())?;
    if second.previous_id != Some(first.id)
        || second.revision != 2
        || original.fields_json != first.fields_json
        || second.fields_json == first.fields_json
        || fields
            != json!({
                "leave_type_id": own_row.leave_type_id.to_string(),
                "date_from": own_row.date_from.to_micros_since_unix_epoch().to_string(),
                "date_to": own_row.date_to.to_micros_since_unix_epoch().to_string(),
                "number_of_days": 0.5
            })
        || reserved() != 0.5
    {
        return Err("leave versions or corrected balance do not match".into());
    }
    expect_rejected_unchanged(
        ctx,
        own,
        "self approval after correction",
        "your own leave",
        || decide(own, second.id, "Confirm", "approve"),
    )?;
    expect_rejected_unchanged(ctx, own, "unversioned refusal", "resubmission", || {
        refuse_leave(ctx, org, company, own)
    })?;
    expect_rejected_unchanged(ctx, own, "stale refusal", "submission changed", || {
        decide(own, first.id, "Confirm", "refuse")
    })?;
    decide(own, second.id, "Confirm", "refuse")?;
    decide(own, second.id, "Refused", "reset")?;
    expect_rejected_unchanged(ctx, own, "stale correction", "submission changed", || {
        correct(own, first.id, 1.0)
    })?;
    if reserved() != 0.0 {
        return Err("corrected reservation was not released".into());
    }

    // Same employee, dates, duration and stage as the original request.
    // The guard must still invalidate decisions for the old submission.
    let guard = || {
        snapshot_guarded_action(
            ctx,
            org,
            company,
            GuardedActionKey::ApproveLeave,
            GUARDED_ACTION_SCHEMA_VERSION,
            GuardedActionInput::ApproveLeave { leave_id: dual },
        )
        .map(|guard| guard.subject_revision_hash)
    };
    let old_guard = guard()?;
    let initial = revision(dual)?;
    reset_leave_to_draft(ctx, org, company, dual)?;
    expect_rejected_unchanged(ctx, dual, "employee ownership", "Only the employee", || {
        correct(dual, initial.id, 3.0)
    })?;
    expect_rejected_unchanged(ctx, dual, "legacy submit", "previous submission", || {
        submit_leave(ctx, org, company, dual)
    })?;
    resubmit_leave(
        ctx,
        org,
        company,
        json!({
            "leaveId": dual.to_string(), "expectedRevision": initial.id.to_string()
        })
        .to_string(),
    )?;
    let current = revision(dual)?;
    expect_rejected_unchanged(ctx, dual, "wrong stage", "stage changed", || {
        decide(dual, current.id, "ValidatedOne", "approve")
    })?;
    expect_rejected_unchanged(ctx, dual, "stale vote", "submission changed", || {
        decide(dual, initial.id, "Confirm", "approve")
    })?;
    decide(dual, current.id, "Confirm", "approve")?;
    if old_guard == guard()? || leave_row(ctx, dual)?.state != HrLeaveState::ValidatedOne {
        return Err("a resubmission must require two fresh approvals".into());
    }
    expect_rejected_unchanged(
        ctx,
        dual,
        "same second approver",
        "different approver",
        || decide(dual, current.id, "ValidatedOne", "approve"),
    )?;
    Ok(())
}

pub fn test_approved_leave_cancellation(ctx: &ReducerContext) -> Result<(), String> {
    use crate::core::business_changes::business_change;
    use crate::hr::leaves::{cancel_approved_leave, reset_leave_to_draft};

    let fixture = OrgFixture::seed_minimal(ctx)?;
    let (org, company) = (fixture.organization_id, fixture.company_id);
    let employee_id = seed_employee(ctx, &fixture, "Cancellation employee")?;
    let kind = seed_leave_type(ctx, &fixture, "Cancellation type", 15.0)?;
    let id = create_draft_leave(ctx, &fixture, employee_id, kind, 2.5, "original notes")?;
    let other = create_draft_leave(ctx, &fixture, employee_id, kind, 1.0, "another request")?;
    let cancel = |reason: &str| cancel_approved_leave(ctx, org, company, id, reason.into());
    let reason = "Changed travel dates";
    submit_leave(ctx, org, company, id)?;
    submit_leave(ctx, org, company, other)?;
    approve_leave(ctx, org, company, id)?;
    let approved = leave_row(ctx, id)?;
    for invalid in ["   ".to_string(), "a".repeat(501)] {
        expect_rejected_unchanged(ctx, id, "bad reason", "reason", || cancel(&invalid))?;
    }
    let foreign = OrgFixture::seed_minimal(ctx)?;
    expect_rejected_unchanged(ctx, id, "foreign scope", "not found", || {
        cancel_approved_leave(
            ctx,
            foreign.organization_id,
            foreign.company_id,
            id,
            reason.into(),
        )
    })?;
    let employee = || {
        ctx.db
            .hr_employee()
            .id()
            .find(&employee_id)
            .ok_or("missing employee")
    };
    ctx.db.hr_employee().id().update(HrEmployee {
        user_id: Some(ctx.sender()),
        ..employee()?
    });
    expect_rejected_unchanged(ctx, id, "self cancellation", "own approved", || {
        cancel(reason)
    })?;
    let manager = seed_employee(ctx, &fixture, "Different reporting manager")?;
    ctx.db.hr_employee().id().update(HrEmployee {
        user_id: None,
        parent_id: Some(manager),
        ..employee()?
    });
    expect_rejected_unchanged(ctx, id, "wrong manager", "manager", || cancel(reason))?;
    ctx.db.hr_employee().id().update(HrEmployee {
        parent_id: None,
        ..employee()?
    });

    ctx.db.hr_leave().id().update(HrLeave {
        second_approver_id: Some(Identity::__dummy()),
        ..leave_row(ctx, id)?
    });
    expect_rejected_unchanged(ctx, id, "dual approval", "additional approval", || {
        cancel(reason)
    })?;
    ctx.db.hr_leave().id().update(HrLeave {
        second_approver_id: None,
        ..leave_row(ctx, id)?
    });

    cancel("  Changed travel dates  ")?;
    cancel(reason)?;
    let saved = leave_row(ctx, id)?;
    if saved
        != (HrLeave {
            state: HrLeaveState::Cancelled,
            ..approved
        })
    {
        return Err("Cancellation changed the original request or approval evidence".into());
    }
    let allocation = ctx
        .db
        .hr_leave_allocation()
        .leave_allocation_by_employee()
        .filter(&employee_id)
        .find(|a| a.leave_type_id == kind)
        .ok_or("missing leave allocation")?;
    if allocation.used_days != 1.0 {
        return Err("Cancellation did not preserve the other reservation".into());
    }
    let receipts: Vec<_> = ctx
        .db
        .business_change()
        .business_change_by_record()
        .filter((&org, &"hr_leave".to_string(), &id))
        .filter(|r| r.operation == "cancel_approved_leave")
        .collect();
    let [receipt] = receipts.as_slice() else {
        return Err("Expected one cancellation receipt".into());
    };
    let audit = ctx
        .db
        .audit_log()
        .id()
        .find(&receipt.audit_log_id)
        .ok_or("missing cancellation audit")?;
    if !receipt.changes_json.contains(reason)
        || receipt.actor_identity != ctx.sender()
        || audit.new_values.is_some()
        || audit.old_values.is_some()
        || audit
            .metadata
            .as_deref()
            .is_some_and(|s| s.contains(reason))
    {
        return Err("Cancellation reason must be captured privately".into());
    }
    expect_rejected_unchanged(ctx, id, "replay conflict", "different reason", || {
        cancel("Changed reason")
    })?;
    expect_rejected_unchanged(ctx, id, "reset cancelled", "Cancelled", || {
        reset_leave_to_draft(ctx, org, company, id)
    })?;
    expect_rejected_unchanged(ctx, id, "refuse cancelled", "Cancelled", || {
        refuse_leave(ctx, org, company, id)
    })?;
    expect_rejected_unchanged(ctx, id, "resubmit cancelled", "Draft", || {
        submit_leave(ctx, org, company, id)
    })?;
    expect_rejected_unchanged(ctx, id, "approve cancelled", "Cancelled", || {
        approve_leave(ctx, org, company, id)
    })?;

    approve_leave(ctx, org, company, other)?;
    create_payslip(
        ctx,
        org,
        CreatePayslipParams {
            company_id: Some(company),
            employee_id,
            struct_id: seed_payroll_structure(ctx, &fixture)?,
            date_from: ctx.timestamp,
            date_to: ctx.timestamp + Duration::from_secs(86400),
            basic_wage: 5000.0,
            contract_id: None,
            notes: None,
        },
    )?;
    confirm_payslip(
        ctx,
        org,
        latest_payslip_for_employee(ctx, &fixture, employee_id)?,
        ConfirmPayslipParams {
            company_id: Some(company),
            gross_wage: 5000.0,
            net_wage: 4000.0,
            calculation_source: "manual".into(),
        },
    )?;
    expect_rejected_unchanged(ctx, other, "payroll lock", "locked payroll", || {
        cancel_approved_leave(ctx, org, company, other, reason.into())
    })?;
    // An identical retry is still a no-op after payroll closes.
    cancel(reason)
}
