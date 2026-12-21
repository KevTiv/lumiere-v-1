//! Dev seed section: `meta_infra`.

use super::helpers::ensure_document_sequence;
use super::state::{SeedRef, SeedState};
use crate::core::audit::{audit_log, audit_rule, AuditLog, AuditRule};
use crate::core::messaging::{mail_follower, mail_message, MailFollower, MailMessage};
use crate::core::organization::{organization_settings, OrganizationSettings};
use crate::core::privacy::{
    data_classification, data_classification_rule, privacy_consent, DataClassification,
    DataClassificationRule, PrivacyConsent,
};
use crate::core::queue::{enqueue_job_internal, queue_worker, EnqueueJobParams, QueueWorker};
use crate::core::reference::{
    country, currency_rate, uom, uom_conversion, Country, CurrencyRate, UOMConversion, UOM,
};
use crate::core::users::{user_session, UserSession};
use crate::core::utm::{utm_campaign, utm_medium, utm_source, UtmCampaign, UtmMedium, UtmSource};
use crate::crm::activities::{
    activity, activity_type, calendar_event, Activity, ActivityType, CalendarEvent,
};
use crate::crm::leads::{lead_lost_reason, lead_source, LeadLostReason, LeadSource};
use crate::crm::segments::{
    assignment_rule, contact_segment, segment_member, AssignmentRule, ContactSegment, SegmentMember,
};
use crate::types::MailMessageType;
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_meta_infra(ctx: &ReducerContext, state: &mut SeedState) -> Result<(), String> {
    let seeder = state.seeder;
    let org_id = state.org_id;
    let usd_currency_id = state.usd_currency_id;
    let eur_currency_id = state.eur_currency_id;
    let company_id = state.company_id;
    let uom_cat_unit = state.uom_cat_unit;
    let uom_units = state.uom_units;
    let contact_acme = state.contact_acme;
    let product_laptop = &state.product_laptop;
    let so1 = state.so1;

    // =========================================================================
    // TIER 15 — COVERAGE ROWS FOR REMAINING PUBLIC TABLES
    // =========================================================================

    // ── 15.1 Core metadata / infra ────────────────────────────────────────────
    ctx.db.organization_settings().insert(OrganizationSettings {
        organization_id: org_id,
        module_config: Some("{\"seedCoverage\":true}".to_string()),
        feature_flags: vec!["demo_mode".to_string(), "seed_coverage".to_string()],
        integration_keys: Some("{\"mode\":\"reference-only\"}".to_string()),
        updated_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    if ctx
        .db
        .country()
        .iter()
        .all(|country| country.code != "US" || country.organization_id != org_id)
    {
        ctx.db.country().insert(Country {
            organization_code_key: format!("{org_id}:US"),
            code: "US".to_string(),
            organization_id: org_id,
            name: "United States".to_string(),
            official_name: Some("United States of America".to_string()),
            iso3: "USA".to_string(),
            numcode: 840,
            phone_code: "+1".to_string(),
            currency_id: Some(usd_currency_id),
            language_codes: vec!["en".to_string()],
            is_active: true,
            metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
        });
    }

    ctx.db.currency_rate().insert(CurrencyRate {
        id: 0,
        organization_id: org_id,
        from_currency_id: usd_currency_id,
        to_currency_id: eur_currency_id,
        rate: 0.92,
        inverse_rate: 1.0 / 0.92,
        date: ctx.timestamp,
        company_id: Some(company_id),
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    ctx.db.currency_rate().insert(CurrencyRate {
        id: 0,
        organization_id: org_id,
        from_currency_id: usd_currency_id,
        to_currency_id: usd_currency_id,
        rate: 1.0,
        inverse_rate: 1.0,
        date: ctx.timestamp,
        company_id: Some(company_id),
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    ensure_document_sequence(ctx, org_id, "SO", 1001);
    ensure_document_sequence(ctx, org_id, "PO", 1001);
    ensure_document_sequence(ctx, org_id, "INV", 1001);
    ensure_document_sequence(ctx, org_id, "BILL", 1001);
    ensure_document_sequence(ctx, org_id, "JRNL", 1001);
    ensure_document_sequence(ctx, org_id, "PAY", 1001);

    let uom_box = ctx.db.uom().insert(UOM {
        id: 0,
        organization_id: org_id,
        category_id: uom_cat_unit.id,
        name: "Box".to_string(),
        symbol: "box".to_string(),
        factor: 10.0,
        rounding: 1.0,
        times_bigger: 10.0,
        is_reference_unit: false,
        is_active: true,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.uom_conversion().insert(UOMConversion {
        id: 0,
        organization_id: org_id,
        category_id: uom_cat_unit.id,
        from_uom_id: uom_box.id,
        to_uom_id: uom_units.id,
        factor: 10.0,
        product_id: Some(product_laptop.id),
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    let session = ctx.db.user_session().insert(UserSession {
        id: 0,
        user_identity: seeder,
        organization_id: org_id,
        session_token: "seed-session-token".to_string(),
        ip_address: Some("127.0.0.1".to_string()),
        user_agent: Some("seed_dev_data".to_string()),
        device_info: Some("{\"device\":\"local-dev\"}".to_string()),
        started_at: ctx.timestamp,
        last_activity: ctx.timestamp,
        expires_at: ctx.timestamp,
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    let _ = ctx.db.utm_campaign().insert(UtmCampaign {
        id: 0,
        organization_id: org_id,
        name: "Spring Launch".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
    });
    let _ = ctx.db.utm_medium().insert(UtmMedium {
        id: 0,
        organization_id: org_id,
        name: "Email".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
    });
    let _ = ctx.db.utm_source().insert(UtmSource {
        id: 0,
        organization_id: org_id,
        name: "Website".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
    });

    let activity_type_call = ctx.db.activity_type().insert(ActivityType {
        id: 0,
        organization_id: org_id,
        name: "Follow Up Call".to_string(),
        category: "call".to_string(),
        summary: Some("Call the customer".to_string()),
        sequence: 1,
        delay_count: Some(1),
        delay_unit: Some("days".to_string()),
        delay_from: Some("now".to_string()),
        icon: Some("phone".to_string()),
        chaining_type: "suggest".to_string(),
        suggested_next_type_id: None,
        triggered_next_type_id: None,
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.activity().insert(Activity {
        id: 0,
        organization_id: org_id,
        activity_type_id: activity_type_call.id,
        activity_type: activity_type_call.name.clone(),
        summary: "Follow up with Acme on pricing".to_string(),
        note: Some("Coverage seed activity".to_string()),
        date_deadline: Some(ctx.timestamp),
        date_done: None,
        auto: false,
        user_id: Some(seeder),
        assigned_to: Some(seeder),
        res_model: Some("sale_order".to_string()),
        res_id: Some(so1.id),
        is_done: false,
        is_system: false,
        priority: "high".to_string(),
        state: "planned".to_string(),
        duration: Some(30),
        location: Some("Remote".to_string()),
        video_url: None,
        created_by: seeder,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.calendar_event().insert(CalendarEvent {
        id: 0,
        organization_id: org_id,
        name: "Seed Demo Review".to_string(),
        description: Some("Calendar coverage row".to_string()),
        start: ctx.timestamp,
        stop: ctx.timestamp,
        duration: Some(1.0),
        allday: false,
        location: Some("HQ".to_string()),
        videocall_location: None,
        privacy: "public".to_string(),
        show_as: "busy".to_string(),
        color: Some("blue".to_string()),
        user_id: Some(seeder),
        partner_ids: vec![contact_acme.id],
        alarm_ids: vec![],
        recurrency: false,
        recurrence_id: None,
        final_date: None,
        rrule: None,
        rrule_type: None,
        state: "open".to_string(),
        created_by: seeder,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    let _ = ctx.db.lead_source().insert(LeadSource {
        id: 0,
        organization_id: org_id,
        name: "Website Form".to_string(),
        description: Some("Coverage lead source".to_string()),
        sequence: 1,
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    let _ = ctx.db.lead_lost_reason().insert(LeadLostReason {
        id: 0,
        organization_id: org_id,
        name: "Budget frozen".to_string(),
        description: Some("Coverage lost reason".to_string()),
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    let segment = ctx.db.contact_segment().insert(ContactSegment {
        id: 0,
        organization_id: org_id,
        name: "VIP Accounts".to_string(),
        description: Some("Coverage CRM segment".to_string()),
        domain: Some("{\"customer_rank\":{\">\":0}}".to_string()),
        is_dynamic: false,
        member_count: 1,
        color: Some("gold".to_string()),
        parent_id: None,
        is_active: true,
        created_by: seeder,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.segment_member().insert(SegmentMember {
        id: 0,
        organization_id: org_id,
        company_id,
        segment_id: segment.id,
        contact_id: contact_acme.id,
        added_at: ctx.timestamp,
        added_by: seeder,
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.assignment_rule().insert(AssignmentRule {
        id: 0,
        organization_id: org_id,
        name: "Assign CRM to seed admin".to_string(),
        model: "lead".to_string(),
        domain: Some("{\"priority\":\"high\"}".to_string()),
        assign_type: "round_robin".to_string(),
        user_ids: vec![seeder],
        team_id: None,
        priority: 10,
        is_active: true,
        created_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    let message = ctx.db.mail_message().insert(MailMessage {
        id: 0,
        organization_id: org_id,
        model: "sale_order".to_string(),
        res_id: so1.id,
        author_id: seeder,
        body: "Seeded chatter message for demo coverage.".to_string(),
        message_type: MailMessageType::Comment,
        subtype: Some("mail.mt_comment".to_string()),
        date: ctx.timestamp,
        parent_id: None,
        attachment_ids: vec![],
        metadata: None,
    });
    ctx.db.mail_follower().insert(MailFollower {
        id: 0,
        organization_id: org_id,
        res_model: "sale_order".to_string(),
        res_id: so1.id,
        partner_id: seeder,
        subtypes: vec!["comment".to_string(), "note".to_string()],
    });

    let queue_worker = ctx.db.queue_worker().insert(QueueWorker {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        name: "seed-worker".to_string(),
        queues: vec!["default".to_string(), "sync".to_string()],
        is_active: true,
        last_heartbeat: ctx.timestamp,
        started_at: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    let queue_job = enqueue_job_internal(
        ctx,
        org_id,
        EnqueueJobParams {
            company_id: Some(company_id),
            queue_name: "default".to_string(),
            job_type: "seed-demo".to_string(),
            payload: "{\"kind\":\"coverage\"}".to_string(),
            semantic_key: "seed:coverage:default".to_string(),
            priority: 5,
            max_attempts: 3,
            available_at_micros: None,
            correlation_id: "seed:coverage".to_string(),
            causation_id: None,
            metadata: Some(format!(
                "{{\"seed\":true,\"coverage\":true,\"worker_id\":{}}}",
                queue_worker.id
            )),
        },
    )?;

    let classification = ctx.db.data_classification().insert(DataClassification {
        id: 0,
        organization_id: org_id,
        name: "Restricted Customer Data".to_string(),
        level: 4,
        description: Some("Coverage-only privacy classification".to_string()),
        retention_days: Some(365),
        encryption_required: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db
        .data_classification_rule()
        .insert(DataClassificationRule {
            id: 0,
            organization_id: org_id,
            table_name: "contact".to_string(),
            column_name: Some("email".to_string()),
            classification_id: classification.id,
            applies_to: "all".to_string(),
            created_at: ctx.timestamp,
            metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
        });
    ctx.db.privacy_consent().insert(PrivacyConsent {
        id: 0,
        organization_id: org_id,
        company_id,
        contact_id: contact_acme.id,
        consent_type: "marketing_email".to_string(),
        granted: true,
        granted_at: Some(ctx.timestamp),
        revoked_at: None,
        ip_address: Some("127.0.0.1".to_string()),
        user_agent: Some("seed_dev_data".to_string()),
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    ctx.db.audit_rule().insert(AuditRule {
        id: 0,
        organization_id: org_id,
        table_name: "proposal".to_string(),
        log_reads: true,
        log_writes: true,
        log_deletes: true,
        log_logins: false,
        is_active: true,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });
    ctx.db.audit_log().insert(AuditLog {
        id: 0,
        organization_id: org_id,
        company_id: Some(company_id),
        table_name: "queue_job".to_string(),
        record_id: queue_job.id,
        action: "CREATE".to_string(),
        old_values: None,
        new_values: Some("{\"queue\":\"default\"}".to_string()),
        changed_fields: vec!["queue_name".to_string()],
        user_identity: seeder,
        session_id: Some(session.id),
        ip_address: Some("127.0.0.1".to_string()),
        user_agent: Some("seed_dev_data".to_string()),
        timestamp: ctx.timestamp,
        metadata: Some("{\"seed\":true,\"coverage\":true}".to_string()),
    });

    state.message = SeedRef { id: message.id };

    Ok(())
}
