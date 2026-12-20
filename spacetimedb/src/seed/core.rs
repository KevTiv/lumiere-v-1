//! Dev seed section: `core`.

use super::state::{SeedRef, SeedState};
use crate::ai::reducer_allowlist::{ai_reducer_allowlist, AiReducerAllowlist};
use crate::core::country_pack::seed_country_pack_catalog_for_organization;
use crate::core::organization::{company, new_external_id, organization, Company, Organization};
use crate::core::permissions::{role, user_role_assignment, Role, UserRoleAssignment};
use crate::core::reference::{currency, uom, uom_cat, Currency, UOMCategory, UOM};
use crate::core::users::{
    ensure_user_profile_for_organization, find_user_profile_for_organization, user_organization,
    user_profile, UserOrganization, UserProfile,
};
use crate::hr::country_pack_hr::seed_hr_country_pack_leave_catalog_for_organization;
use spacetimedb::{ReducerContext, Table};

pub(super) fn seed_core(ctx: &ReducerContext, state: &mut SeedState) -> Result<(), String> {
    let seeder = state.seeder;

    // =========================================================================
    // TIER 1 — FOUNDATION
    // =========================================================================

    // UserProfile is materialized after the organization and owner membership
    // exist below; no shared/sentinel profile is created during bootstrap.

    // ── 1.2 Currencies (bootstrap catalog; tenant ownership is assigned below) ─
    // ── 1.3 Organization ──────────────────────────────────────────────────────
    let org = ctx.db.organization().insert(Organization {
        id: 0,
        organization_id: 0,
        external_id: new_external_id(ctx),
        name: "Lumiere Demo Corp".to_string(),
        code: "DEMO".to_string(),
        description: Some("Demo organization for development".to_string()),
        logo_url: None,
        website: Some("https://lumiere.demo".to_string()),
        email: Some("info@lumiere.demo".to_string()),
        phone: Some("+1-555-0100".to_string()),
        currency_id: None,
        timezone: "America/New_York".to_string(),
        date_format: "%Y-%m-%d".to_string(),
        language: "en".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    let org_id = org.id;
    ctx.db.organization().id().update(Organization {
        organization_id: org_id,
        ..org
    });
    let usd_currency = ctx.db.currency().insert(Currency {
        id: 0,
        organization_code_key: format!("{org_id}:USD"),
        organization_id: org_id,
        code: "USD".to_string(),
        name: "US Dollar".to_string(),
        symbol: "$".to_string(),
        decimal_places: 2,
        rounding_factor: 0.01,
        active: true,
        position: "before".to_string(),
        created_at: ctx.timestamp,
        metadata: None,
    });
    let eur_currency = ctx.db.currency().insert(Currency {
        id: 0,
        organization_code_key: format!("{org_id}:EUR"),
        organization_id: org_id,
        code: "EUR".to_string(),
        name: "Euro".to_string(),
        symbol: "€".to_string(),
        decimal_places: 2,
        rounding_factor: 0.01,
        active: true,
        position: "before".to_string(),
        created_at: ctx.timestamp,
        metadata: None,
    });
    let usd_currency_id = usd_currency.id;
    let eur_currency_id = eur_currency.id;
    if let Some(org) = ctx.db.organization().id().find(&org_id) {
        ctx.db.organization().id().update(Organization {
            currency_id: Some(usd_currency_id),
            ..org
        });
    }
    seed_country_pack_catalog_for_organization(ctx, org_id);
    seed_hr_country_pack_leave_catalog_for_organization(ctx, org_id);
    log::info!("[seed] org_id={}", org_id);

    // ── 1.4 Role (owner) ──────────────────────────────────────────────────────
    let owner_role = ctx.db.role().insert(Role {
        id: 0,
        organization_id: org_id,
        name: "owner".to_string(),
        description: Some("Organization owner with full permissions".to_string()),
        parent_id: None,
        permissions: vec!["*:*".to_string()],
        is_system: true,
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 1.4b Role (admin) — same scope as owner; used by dev test-user script ──
    ctx.db.role().insert(Role {
        id: 0,
        organization_id: org_id,
        name: "admin".to_string(),
        description: Some("Organization administrator with full permissions".to_string()),
        parent_id: None,
        permissions: vec!["*:*".to_string()],
        is_system: true,
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: Some("{\"seed\":true}".to_string()),
    });

    // ── 1.5 UserOrganization ──────────────────────────────────────────────────
    ctx.db.user_organization().insert(UserOrganization {
        id: 0,
        user_identity: seeder,
        organization_id: org_id,
        company_id: None, // updated below
        role_id: owner_role.id,
        department_id: None,
        job_title: Some("Owner".to_string()),
        employee_id: None,
        date_joined: ctx.timestamp,
        is_active: true,
        is_default: true,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    ensure_user_profile_for_organization(ctx, seeder, org_id);
    if let Some(profile) = find_user_profile_for_organization(ctx, seeder, org_id) {
        ctx.db.user_profile().id().update(UserProfile {
            email: "seed@lumiere.demo".to_string(),
            name: "Seed Admin".to_string(),
            first_name: Some("Seed".to_string()),
            last_name: Some("Admin".to_string()),
            is_superuser: true,
            updated_at: ctx.timestamp,
            ..profile
        });
    }

    // ── 1.6 UserRoleAssignment ────────────────────────────────────────────────
    ctx.db.user_role_assignment().insert(UserRoleAssignment {
        id: 0,
        user_identity: seeder,
        role_id: owner_role.id,
        organization_id: org_id,
        assigned_by: seeder,
        assigned_at: ctx.timestamp,
        expires_at: None,
        is_active: true,
        metadata: None,
    });

    // ── 1.7 Company ───────────────────────────────────────────────────────────
    let company = ctx.db.company().insert(Company {
        id: 0,
        external_id: new_external_id(ctx),
        organization_id: org_id,
        name: "Lumiere Technologies Inc.".to_string(),
        code: "LTI".to_string(),
        is_parent: true,
        parent_id: None,
        currency_id: usd_currency_id,
        fiscal_year_end_month: 12,
        fiscal_year_end_day: 31,
        tax_id: Some("12-3456789".to_string()),
        company_registry: None,
        address_street: Some("123 Demo Street".to_string()),
        address_city: Some("San Francisco".to_string()),
        address_zip: Some("94105".to_string()),
        address_country_code: Some("US".to_string()),
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: Some("{\"seed\":true}".to_string()),
    });
    let company_id = company.id;
    log::info!("[seed] company_id={}", company_id);

    // The AI draft gate intentionally fails closed when an organization has no
    // allowlist rows. Seed the low-risk task draft capability explicitly so the
    // MVP approval workflow is usable in the dev fixture without weakening the
    // production policy for organizations that have not opted in.
    ctx.db.ai_reducer_allowlist().insert(AiReducerAllowlist {
        id: 0,
        organization_id: org_id,
        reducer_name: "create_task".to_string(),
        permission_resource: "project_task".to_string(),
        permission_action: "create".to_string(),
        enabled: true,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some(r#"{"seed":true,"risk":"low"}"#.to_string()),
    });

    // Development only. Sales proposals require independent review, and
    // both users need the native Sales grant. Production remains opt-in.
    ctx.db.ai_reducer_allowlist().insert(AiReducerAllowlist {
        id: 0,
        organization_id: org_id,
        reducer_name: "create_sale_order".to_string(),
        permission_resource: "sale_order".to_string(),
        permission_action: "create".to_string(),
        enabled: true,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some(r#"{"seed":true,"risk":"elevated"}"#.to_string()),
    });

    // The dev fixture also opts into the elevated payment-reversal draft path
    // so the ordinary-user, two-session certification can exercise it. The
    // production default remains fail-closed for every organization.
    ctx.db.ai_reducer_allowlist().insert(AiReducerAllowlist {
        id: 0,
        organization_id: org_id,
        reducer_name: "reverse_payment_transaction".to_string(),
        permission_resource: "payment_transaction".to_string(),
        permission_action: "reverse".to_string(),
        enabled: true,
        create_date: ctx.timestamp,
        write_date: ctx.timestamp,
        metadata: Some(r#"{"seed":true,"risk":"elevated"}"#.to_string()),
    });

    // ── 1.8 UOM Categories & Units ────────────────────────────────────────────
    let uom_cat_unit = ctx.db.uom_cat().insert(UOMCategory {
        id: 0,
        organization_id: org_id,
        name: "Unit".to_string(),
        description: None,
        sequence: 1,
        created_at: ctx.timestamp,
        metadata: None,
    });
    let uom_cat_time = ctx.db.uom_cat().insert(UOMCategory {
        id: 0,
        organization_id: org_id,
        name: "Time".to_string(),
        description: None,
        sequence: 2,
        created_at: ctx.timestamp,
        metadata: None,
    });

    let uom_units = ctx.db.uom().insert(UOM {
        id: 0,
        organization_id: org_id,
        category_id: uom_cat_unit.id,
        name: "Units".to_string(),
        symbol: "u".to_string(),
        factor: 1.0,
        rounding: 1.0,
        times_bigger: 1.0,
        is_reference_unit: true,
        is_active: true,
        created_at: ctx.timestamp,
        metadata: None,
    });
    let uom_hours = ctx.db.uom().insert(UOM {
        id: 0,
        organization_id: org_id,
        category_id: uom_cat_time.id,
        name: "Hours".to_string(),
        symbol: "h".to_string(),
        factor: 1.0,
        rounding: 0.25,
        times_bigger: 1.0,
        is_reference_unit: true,
        is_active: true,
        created_at: ctx.timestamp,
        metadata: None,
    });

    state.org_id = org_id;
    state.usd_currency_id = usd_currency_id;
    state.eur_currency_id = eur_currency_id;
    state.owner_role = SeedRef { id: owner_role.id };
    state.company_id = company_id;
    state.uom_cat_unit = SeedRef {
        id: uom_cat_unit.id,
    };
    state.uom_units = SeedRef { id: uom_units.id };
    state.uom_hours = SeedRef { id: uom_hours.id };

    Ok(())
}
