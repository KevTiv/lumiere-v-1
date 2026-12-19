//! ANL-004/ANL-005: dashboard company-scope validation on create, and
//! cross-company widget-add rejection.
use spacetimedb::{ReducerContext, Table, Timestamp};

use crate::analytics::dashboards::{
    add_widget_to_dashboard, create_dashboard, create_dashboard_widget, dashboard,
    dashboard_widget, CreateDashboardParams, CreateDashboardWidgetParams,
};
use crate::analytics::reports::{
    create_report_template, create_scheduled_report, record_generated_owner_report,
    record_report_run, report_template, scheduled_report, CreateReportTemplateParams,
    CreateScheduledReportParams, RecordGeneratedOwnerReportParams,
};
use crate::core::audit::audit_log;
use crate::core::business_changes::business_change;
use crate::core::organization::{company, create_company, CreateCompanyParams};
use crate::core::persistence::{organization_commit, organization_row_change};
use crate::test_harness::{ensure_test_superuser, OrgFixture};
use crate::types::WidgetType;

fn seed_sibling_company(ctx: &ReducerContext, fixture: &OrgFixture) -> Result<u64, String> {
    create_company(
        ctx,
        fixture.organization_id,
        CreateCompanyParams {
            name: "Analytics Iso Company B".to_string(),
            code: format!("ANL-CB-{}", fixture.company_id),
            currency_id: fixture.currency_id,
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
            metadata: Some(r#"{"harness":"analytics-iso-b"}"#.to_string()),
        },
    )?;
    ctx.db
        .company()
        .company_by_org()
        .filter(&fixture.organization_id)
        .map(|c| c.id)
        .filter(|id| *id != fixture.company_id)
        .max()
        .ok_or_else(|| "sibling company B missing".to_string())
}

fn create_widget(
    ctx: &ReducerContext,
    fixture: &OrgFixture,
    company_id: Option<u64>,
    name: &str,
) -> Result<u64, String> {
    create_dashboard_widget(
        ctx,
        fixture.organization_id,
        company_id,
        CreateDashboardWidgetParams {
            name: name.to_string(),
            widget_type: WidgetType::Kpi,
            model: "sale_order".to_string(),
            fields: vec![],
            position_x: 0,
            position_y: 0,
            width: 4,
            height: 4,
            is_active: true,
            domain: None,
            group_by: None,
            aggregation: None,
            chart_type: None,
            sort_order: None,
            limit: None,
            refresh_interval: None,
            configuration: None,
            metadata: None,
        },
    )?;
    ctx.db
        .dashboard_widget()
        .iter()
        .find(|w| w.organization_id == fixture.organization_id && w.name == name)
        .map(|w| w.id)
        .ok_or_else(|| format!("widget {name} not found after create"))
}

/// ANL-004: dashboard create rejects a company_id from a different organization.
pub fn test_dashboard_company_scope(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let local = OrgFixture::seed_minimal(ctx)?;
    let foreign = OrgFixture::seed_minimal(ctx)?;

    let rejected = create_dashboard(
        ctx,
        local.organization_id,
        Some(foreign.company_id),
        CreateDashboardParams {
            name: "ANL-004 Rejected".to_string(),
            is_default: false,
            is_system: false,
            description: None,
            share_with: vec![],
            share_with_groups: vec![],
            metadata: None,
        },
    );
    match rejected {
        Err(ref e) if e.contains("organization") => {}
        other => {
            return Err(format!(
                "cross-org dashboard create: expected organization error, got {other:?}"
            ))
        }
    }
    if ctx
        .db
        .dashboard()
        .iter()
        .any(|d| d.organization_id == local.organization_id && d.name == "ANL-004 Rejected")
    {
        return Err("rejected cross-org dashboard create was persisted".to_string());
    }

    create_dashboard(
        ctx,
        local.organization_id,
        Some(local.company_id),
        CreateDashboardParams {
            name: "ANL-004 Valid".to_string(),
            is_default: false,
            is_system: false,
            description: None,
            share_with: vec![],
            share_with_groups: vec![],
            metadata: None,
        },
    )?;
    if !ctx
        .db
        .dashboard()
        .iter()
        .any(|d| d.organization_id == local.organization_id && d.name == "ANL-004 Valid")
    {
        return Err("valid dashboard create was not persisted".to_string());
    }

    Ok(())
}

/// ANL-005: add_widget_to_dashboard rejects placing a widget from a different
/// company onto a company-scoped dashboard.
pub fn test_cross_company_widget_add_rejected(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let company_b = seed_sibling_company(ctx, &fixture)?;

    create_dashboard(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        CreateDashboardParams {
            name: "ANL-005 Dashboard A".to_string(),
            is_default: false,
            is_system: false,
            description: None,
            share_with: vec![],
            share_with_groups: vec![],
            metadata: None,
        },
    )?;
    let dashboard_a_id = ctx
        .db
        .dashboard()
        .iter()
        .find(|d| d.organization_id == fixture.organization_id && d.name == "ANL-005 Dashboard A")
        .map(|d| d.id)
        .ok_or("dashboard A not found after create")?;

    let widget_b_id = create_widget(ctx, &fixture, Some(company_b), "ANL-005 Widget B")?;

    let rejected =
        add_widget_to_dashboard(ctx, fixture.organization_id, dashboard_a_id, widget_b_id);
    match rejected {
        Err(ref e) if e.to_lowercase().contains("company") => {}
        other => {
            return Err(format!(
                "cross-company widget add: expected company error, got {other:?}"
            ))
        }
    }
    let dash_after = ctx
        .db
        .dashboard()
        .id()
        .find(&dashboard_a_id)
        .ok_or("dashboard A disappeared")?;
    if dash_after.widget_ids.contains(&widget_b_id) {
        return Err("rejected cross-company widget was added to dashboard".to_string());
    }

    let widget_a_id = create_widget(ctx, &fixture, Some(fixture.company_id), "ANL-005 Widget A")?;
    add_widget_to_dashboard(ctx, fixture.organization_id, dashboard_a_id, widget_a_id)?;
    let dash_final = ctx
        .db
        .dashboard()
        .id()
        .find(&dashboard_a_id)
        .ok_or("dashboard A disappeared after valid add")?;
    if !dash_final.widget_ids.contains(&widget_a_id) {
        return Err("same-company widget add was not persisted".to_string());
    }

    Ok(())
}

/// COV-26: a producer-owned creation request key creates at most one widget.
pub fn test_dashboard_widget_create_request_is_idempotent(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let metadata = Some(format!(
        "lumiere.dashboard-widget.create/v1:analytics-test-{}",
        fixture.organization_id
    ));
    let params = CreateDashboardWidgetParams {
        name: "COV-26 Idempotent Widget".to_string(),
        widget_type: WidgetType::Kpi,
        model: "sale_order".to_string(),
        fields: vec![],
        position_x: 0,
        position_y: 0,
        width: 4,
        height: 4,
        is_active: true,
        domain: None,
        group_by: None,
        aggregation: Some("Count".to_string()),
        chart_type: None,
        sort_order: None,
        limit: Some(10),
        refresh_interval: None,
        configuration: None,
        metadata: metadata.clone(),
    };

    create_dashboard_widget(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        params.clone(),
    )?;
    create_dashboard_widget(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        params.clone(),
    )?;

    let rows: Vec<_> = ctx
        .db
        .dashboard_widget()
        .widget_by_org()
        .filter(&fixture.organization_id)
        .filter(|widget| widget.metadata == metadata)
        .collect();
    if rows.len() != 1 {
        return Err(format!(
            "creation request should resolve to one widget, found {}",
            rows.len()
        ));
    }

    let mut conflicting = params;
    conflicting.name = "COV-26 Conflicting Widget".to_string();
    let rejected = create_dashboard_widget(
        ctx,
        fixture.organization_id,
        Some(fixture.company_id),
        conflicting,
    );
    match rejected {
        Err(ref error) if error.contains("reused with different input") => {}
        other => {
            return Err(format!(
                "request-key conflict should be rejected, got {other:?}"
            ))
        }
    }

    let row = ctx
        .db
        .dashboard_widget()
        .id()
        .find(&rows[0].id)
        .ok_or("idempotent dashboard widget disappeared")?;
    if row.name != "COV-26 Idempotent Widget" {
        return Err("rejected request-key conflict changed the widget".to_string());
    }

    Ok(())
}

pub fn test_generated_owner_report_records_ordered_commit(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let correlation_id = format!("anl-c2-report:{}", fixture.organization_id);
    record_generated_owner_report(
        ctx,
        fixture.organization_id,
        fixture.company_id,
        RecordGeneratedOwnerReportParams {
            report_key: "owner.c2".to_string(),
            schema_version: 1,
            parameters_json: "{}".to_string(),
            source_watermark_json: "{}".to_string(),
            output_hash: "a".repeat(64),
            renderer_version: "c2-test".to_string(),
            artifact_key: format!("c2/{}", fixture.organization_id),
            artifact_size: 12,
            correlation_id: correlation_id.clone(),
            metadata: None,
        },
    )?;
    let commits: Vec<_> = ctx
        .db
        .organization_commit()
        .iter()
        .filter(|commit| {
            commit.organization_id == fixture.organization_id
                && commit.operation_id == "erp.record_generated_owner_report"
                && commit.correlation_id == correlation_id
        })
        .collect();
    if commits.len() != 1 || commits[0].row_change_count != 5 {
        return Err(format!(
            "owner report should emit one five-row organization commit, got {} / {:?}",
            commits.len(),
            commits.first().map(|commit| commit.row_change_count)
        ));
    }
    let commit = &commits[0];
    let mut changes: Vec<_> = ctx
        .db
        .organization_row_change()
        .iter()
        .filter(|change| {
            change.organization_id == fixture.organization_id
                && change.commit_sequence == commit.sequence
        })
        .collect();
    changes.sort_by_key(|change| change.ordinal);
    let tables: Vec<_> = changes
        .iter()
        .map(|change| change.table_name.as_str())
        .collect();
    if tables
        != [
            "document",
            "document_version",
            "generated_owner_report",
            "audit_log",
            "business_change",
        ]
    {
        return Err(format!(
            "owner report commit row order mismatch: {tables:?}"
        ));
    }
    let report_record_id = serde_json::from_str::<serde_json::Value>(&changes[2].row_identity_json)
        .map_err(|error| format!("owner report source identity invalid: {error}"))?
        .get("id")
        .and_then(serde_json::Value::as_u64)
        .ok_or("owner report source identity missing")?;
    let audit_id = serde_json::from_str::<serde_json::Value>(&changes[3].row_identity_json)
        .map_err(|error| format!("owner report audit identity invalid: {error}"))?
        .get("id")
        .and_then(serde_json::Value::as_u64)
        .ok_or("owner report audit identity missing")?;
    let history_id = serde_json::from_str::<serde_json::Value>(&changes[4].row_identity_json)
        .map_err(|error| format!("owner report private history identity invalid: {error}"))?
        .get("id")
        .and_then(serde_json::Value::as_u64)
        .ok_or("owner report private history identity missing")?;
    let audit = ctx
        .db
        .audit_log()
        .id()
        .find(&audit_id)
        .ok_or("owner report audit row missing")?;
    let history = ctx
        .db
        .business_change()
        .id()
        .find(&history_id)
        .ok_or("owner report private history row missing")?;
    if history.audit_log_id != audit.id
        || history.organization_id != fixture.organization_id
        || audit.organization_id != fixture.organization_id
        || history.record_id != report_record_id
        || history.resource != "generated_owner_report"
        || history.subject_resource != "generated_owner_report"
        || history.subject_record_id != report_record_id
        || audit.table_name != "generated_owner_report"
        || audit.record_id != report_record_id
        || history.operation != "record_generated_owner_report"
        || history.company_id != fixture.company_id
        || audit.company_id != Some(fixture.company_id)
    {
        return Err("owner report owner commit did not preserve exact audit/private history linkage and scope".into());
    }

    Ok(())
}

/// COV-20: recording a run advances the schedule exactly once; a replay, an
/// inactive schedule and an owner-report schedule are rejected unchanged.
pub fn test_record_report_run_is_exact_and_replay_safe(ctx: &ReducerContext) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org_id = fixture.organization_id;

    create_report_template(
        ctx,
        org_id,
        Some(fixture.company_id),
        CreateReportTemplateParams {
            name: "COV-20 template".to_string(),
            model: "sale_order".to_string(),
            report_type: "qweb-pdf".to_string(),
            orientation: "portrait".to_string(),
            margin_top: 10.0,
            margin_bottom: 10.0,
            margin_left: 10.0,
            margin_right: 10.0,
            header_line: false,
            footer_line: false,
            attachment_use: false,
            multi_company: false,
            is_active: true,
            description: None,
            template_content: None,
            paper_format: None,
            print_report_name: None,
            attachment: None,
            metadata: None,
        },
    )?;
    let template = ctx
        .db
        .report_template()
        .iter()
        .find(|t| t.organization_id == org_id && t.name == "COV-20 template")
        .ok_or("template missing")?;

    let first_next = Timestamp::from_micros_since_unix_epoch(1_800_000_000_000_000);
    let params = |name: &str, is_active: bool| CreateScheduledReportParams {
        name: name.to_string(),
        report_template_id: Some(template.id),
        owner_report_key: None,
        timezone: None,
        model: "sale_order".to_string(),
        frequency: "daily".to_string(),
        hour: 6,
        minute: 0,
        attachment_format: "pdf".to_string(),
        next_run: first_next,
        is_active,
        recipients: vec!["ops@example.test".to_string()],
        recipient_identities: vec![],
        description: None,
        domain: None,
        day_of_week: None,
        day_of_month: None,
        subject: None,
        body: None,
        metadata: None,
    };
    create_scheduled_report(
        ctx,
        org_id,
        Some(fixture.company_id),
        params("COV-20 daily", true),
    )?;
    create_scheduled_report(
        ctx,
        org_id,
        Some(fixture.company_id),
        params("COV-20 paused", false),
    )?;
    let find = |name: &str| {
        ctx.db
            .scheduled_report()
            .iter()
            .find(|r| r.organization_id == org_id && r.name == name)
            .ok_or_else(|| format!("{name} missing"))
    };
    let daily = find("COV-20 daily")?;
    if daily.run_count != 0 || daily.last_run.is_some() {
        return Err("new schedule must start with no runs".to_string());
    }

    let second_next = Timestamp::from_micros_since_unix_epoch(1_800_086_400_000_000);
    record_report_run(ctx, org_id, daily.id, second_next)?;
    let ran = find("COV-20 daily")?;
    if ran.run_count != 1 || ran.last_run.is_none() || ran.next_run != second_next {
        return Err(
            "run must bump run_count once, stamp last_run and advance next_run".to_string(),
        );
    }

    for stale in [second_next, first_next] {
        let err = record_report_run(ctx, org_id, daily.id, stale)
            .err()
            .ok_or("expected stale/replayed next_run to be rejected")?;
        if !err.contains("later than the current next_run") {
            return Err(format!("unexpected stale-run error: {err}"));
        }
    }
    let after_replay = find("COV-20 daily")?;
    if after_replay.run_count != 1 || after_replay.write_date != ran.write_date {
        return Err("rejected replay changed the schedule".to_string());
    }

    let runs = ctx
        .db
        .business_change()
        .business_change_by_record()
        .filter((&org_id, &"scheduled_report".to_owned(), &daily.id))
        .filter(|row| row.operation == "record_report_run")
        .collect::<Vec<_>>();
    let [event] = runs.as_slice() else {
        return Err("stale retries must not append another report history row".into());
    };
    let changes: serde_json::Value =
        serde_json::from_str(&event.changes_json).map_err(|e| e.to_string())?;
    let old_date = first_next.to_rfc3339().map_err(|e| e.to_string())?;
    let new_date = second_next.to_rfc3339().map_err(|e| e.to_string())?;
    if event.company_id != fixture.company_id
        || !changes.as_array().is_some_and(|values| {
            values.iter().any(|delta| {
                delta == &serde_json::json!({"field":"next_run","before":old_date,"after":new_date})
            })
        })
        || event.changes_json.contains("ops@example.test")
    {
        return Err(
            "report schedule history lost its company, next run, or recipient privacy".into(),
        );
    }

    let paused = find("COV-20 paused")?;
    let err = record_report_run(ctx, org_id, paused.id, second_next)
        .err()
        .ok_or("expected inactive schedule run to be rejected")?;
    if !err.contains("inactive") || find("COV-20 paused")?.run_count != 0 {
        return Err(format!("inactive schedule must reject unchanged: {err}"));
    }
    Ok(())
}

/// COV-20: stored widget definitions are validated at write time and a
/// rejected definition is never persisted.
pub fn test_dashboard_widget_definition_validated_at_write(
    ctx: &ReducerContext,
) -> Result<(), String> {
    ensure_test_superuser(ctx)?;
    let fixture = OrgFixture::seed_minimal(ctx)?;
    let base = |name: &str| CreateDashboardWidgetParams {
        name: name.to_string(),
        widget_type: WidgetType::Kpi,
        model: "sale_order".to_string(),
        fields: vec![],
        position_x: 0,
        position_y: 0,
        width: 4,
        height: 4,
        is_active: true,
        domain: None,
        group_by: None,
        aggregation: None,
        chart_type: None,
        sort_order: None,
        limit: None,
        refresh_interval: None,
        configuration: None,
        metadata: None,
    };
    let count = |ctx: &ReducerContext| {
        ctx.db
            .dashboard_widget()
            .iter()
            .filter(|w| w.organization_id == fixture.organization_id)
            .count()
    };

    let bad: Vec<(&str, CreateDashboardWidgetParams, &str)> = vec![
        (
            "not-json",
            CreateDashboardWidgetParams {
                domain: Some("{oops".into()),
                ..base("COV20 bad json")
            },
            "not valid JSON",
        ),
        (
            "array",
            CreateDashboardWidgetParams {
                domain: Some("[1]".into()),
                ..base("COV20 bad array")
            },
            "JSON object",
        ),
        (
            "empty-op",
            CreateDashboardWidgetParams {
                domain: Some(r#"{"state":{}}"#.into()),
                ..base("COV20 empty op")
            },
            "no operator",
        ),
        (
            "bad-op",
            CreateDashboardWidgetParams {
                domain: Some(r#"{"state":{"$regex":"x"}}"#.into()),
                ..base("COV20 bad op")
            },
            "Unsupported",
        ),
        (
            "in-scalar",
            CreateDashboardWidgetParams {
                domain: Some(r#"{"state":{"$in":"a"}}"#.into()),
                ..base("COV20 in scalar")
            },
            "array",
        ),
        (
            "gt-text",
            CreateDashboardWidgetParams {
                domain: Some(r#"{"amount":{"$gt":"abc"}}"#.into()),
                ..base("COV20 gt text")
            },
            "numeric",
        ),
        (
            "sort-dir",
            CreateDashboardWidgetParams {
                sort_order: Some(r#"{"amount":"sideways"}"#.into()),
                ..base("COV20 sort dir")
            },
            "asc or desc",
        ),
        (
            "sort-multi",
            CreateDashboardWidgetParams {
                sort_order: Some(r#"{"a":"asc","b":"desc"}"#.into()),
                ..base("COV20 sort multi")
            },
            "exactly one",
        ),
        (
            "binding",
            CreateDashboardWidgetParams {
                configuration: Some(r#"{"version":2,"timeField":"date"}"#.into()),
                ..base("COV20 binding")
            },
            "binding",
        ),
        (
            "freeform-config",
            CreateDashboardWidgetParams {
                configuration: Some(r#"{"stacked":true}"#.into()),
                ..base("COV20 freeform config")
            },
            "binding",
        ),
        (
            "config-not-json",
            CreateDashboardWidgetParams {
                configuration: Some("nope".into()),
                ..base("COV20 config junk")
            },
            "binding",
        ),
    ];
    for (label, params, expect) in bad {
        let before = count(ctx);
        let err = create_dashboard_widget(ctx, fixture.organization_id, None, params)
            .err()
            .ok_or_else(|| format!("{label}: malformed definition was accepted"))?;
        if !err.contains(expect) {
            return Err(format!("{label}: unexpected rejection: {err}"));
        }
        if count(ctx) != before {
            return Err(format!("{label}: rejected definition was persisted"));
        }
    }

    create_dashboard_widget(
        ctx,
        fixture.organization_id,
        None,
        CreateDashboardWidgetParams {
            domain: Some(r#"{"state":{"$in":["sale","done"]},"amount":{"$gte":10}}"#.into()),
            sort_order: Some(r#"{"amount":"desc"}"#.into()),
            configuration: Some(
                r#"{"version":1,"timeField":"date_order","measureField":"amount_total","missingTimestampPolicy":"reject","missingMeasurePolicy":"reject"}"#.into(),
            ),
            ..base("COV20 valid")
        },
    )?;
    if count(ctx) != 1 {
        return Err("the valid definition must persist".to_string());
    }
    Ok(())
}

pub fn test_owner_schedule_company_scope(ctx: &ReducerContext) -> Result<(), String> {
    use crate::analytics::reports::{
        dispatch_due_owner_reports, run_owner_report_schedule, scheduled_report_run,
        update_owner_report_schedule, UpdateOwnerReportScheduleParams,
    };
    use crate::core::permissions::{role, Role};
    use crate::core::queue::queue_job;
    use crate::core::users::{
        find_user_profile_for_organization, user_organization, user_profile, UserOrganization,
        UserProfile,
    };

    let fixture = OrgFixture::seed_minimal(ctx)?;
    let org = fixture.organization_id;
    let branch = seed_sibling_company(ctx, &fixture)?;
    let seed_schedule = |name: &str, company_id| {
        create_scheduled_report(
            ctx,
            org,
            Some(company_id),
            CreateScheduledReportParams {
                name: name.into(),
                report_template_id: None,
                owner_report_key: Some("daily_business_summary_v1".into()),
                timezone: Some("UTC".into()),
                model: "owner_report".into(),
                frequency: "daily".into(),
                hour: 8,
                minute: 0,
                attachment_format: "pdf".into(),
                next_run: ctx.timestamp,
                is_active: true,
                recipients: vec![],
                recipient_identities: vec![ctx.sender().to_hex().to_string()],
                description: None,
                domain: None,
                day_of_week: None,
                day_of_month: None,
                subject: None,
                body: None,
                metadata: None,
            },
        )?;
        ctx.db
            .scheduled_report()
            .sched_report_by_org()
            .filter(&org)
            .find(|schedule| schedule.name == name)
            .ok_or_else(|| format!("schedule fixture {name} missing"))
    };
    let own = seed_schedule("Company A manual report", fixture.company_id)?;
    let other = seed_schedule("Company B automatic report", branch)?;
    let member = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .find(|member| member.organization_id == org && member.is_active)
        .ok_or("schedule member fixture missing")?;
    let original_role = ctx
        .db
        .role()
        .id()
        .find(&member.role_id)
        .ok_or("schedule role fixture missing")?;
    let profile = find_user_profile_for_organization(ctx, ctx.sender(), org)
        .ok_or("schedule profile fixture missing")?;
    let was_superuser = profile.is_superuser;
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: false,
        ..profile
    });
    ctx.db.user_organization().id().update(UserOrganization {
        company_id: Some(fixture.company_id),
        ..member.clone()
    });
    ctx.db.role().id().update(Role {
        permissions: vec!["scheduled_report:write".into()],
        ..original_role.clone()
    });

    let rename = || UpdateOwnerReportScheduleParams {
        name: Some("Company A updated report".into()),
        frequency: None,
        hour: None,
        minute: None,
        timezone: None,
        recipient_identities: None,
        is_active: None,
        next_run: None,
    };
    update_owner_report_schedule(ctx, org, own.id, rename())?;
    if ctx
        .db
        .scheduled_report()
        .id()
        .find(&own.id)
        .map(|row| row.name)
        != Some("Company A updated report".into())
    {
        return Err("same-company schedule update did not persist".into());
    }
    run_owner_report_schedule(ctx, org, own.id)?;
    let runs = |id| {
        ctx.db
            .scheduled_report_run()
            .iter()
            .filter(|run| run.scheduled_report_id == id)
            .collect::<Vec<_>>()
    };
    let own_runs = runs(own.id);
    let [run] = own_runs.as_slice() else {
        return Err("same-company schedule must produce exactly one run".into());
    };
    if run.trigger != "manual"
        || run
            .queue_job_id
            .and_then(|id| ctx.db.queue_job().id().find(&id))
            .is_none_or(|job| job.company_id != Some(fixture.company_id))
    {
        return Err("manual run must reference exactly its own company job".into());
    }

    let job_count = || {
        ctx.db
            .queue_job()
            .iter()
            .filter(|job| job.organization_id == org)
            .count()
    };
    let audit_count = || {
        ctx.db
            .business_change()
            .business_change_by_record()
            .filter((&org, &"scheduled_report".to_owned(), &other.id))
            .count()
    };
    let jobs_before = job_count();
    let audits_before = audit_count();
    let denied = Err("Owner-report schedule not found".to_owned());
    if update_owner_report_schedule(ctx, org, other.id, rename()) != denied
        || run_owner_report_schedule(ctx, org, other.id) != denied
        || ctx
            .db
            .scheduled_report()
            .id()
            .find(&other.id)
            .map(|row| row.name)
            != Some(other.name.clone())
        || !runs(other.id).is_empty()
        || job_count() != jobs_before
        || audit_count() != audits_before
    {
        return Err("company-scoped interactive actions changed a sibling-company schedule".into());
    }

    // The automatic runner still dispatches a due schedule independently of the
    // interactive caller's company binding. A second tick must not repeat it.
    ctx.db
        .scheduled_report()
        .id()
        .update(crate::analytics::reports::ScheduledReport {
            next_run: ctx.timestamp,
            ..other.clone()
        });
    dispatch_due_owner_reports(ctx, org)?;
    dispatch_due_owner_reports(ctx, org)?;
    let dispatched = runs(other.id);
    let [scheduled] = dispatched.as_slice() else {
        return Err("expected exactly one automatically scheduled run".into());
    };
    if scheduled.trigger != "scheduled"
        || scheduled
            .queue_job_id
            .and_then(|id| ctx.db.queue_job().id().find(&id))
            .is_none_or(|job| job.company_id != Some(branch))
        || job_count() != jobs_before + 1
    {
        return Err("scheduled dispatch did not preserve the saved company".into());
    }

    ctx.db.role().id().update(original_role);
    ctx.db.user_organization().id().update(member);
    let profile = find_user_profile_for_organization(ctx, ctx.sender(), org)
        .ok_or("schedule profile fixture missing after test")?;
    ctx.db.user_profile().id().update(UserProfile {
        is_superuser: was_superuser,
        ..profile
    });
    Ok(())
}
