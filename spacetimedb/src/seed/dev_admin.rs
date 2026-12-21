//! Dev admin provisioning helpers (`ensure_minimal_dev_org`, `ensure_dev_admin_impl`).

use super::helpers::require_dev_reducers_enabled;
use crate::core::country_pack::seed_country_pack_catalog_for_organization;
use crate::core::organization::{company, new_external_id, organization, Company, Organization};
use crate::core::permissions::{
    org_permission, role, seed_insert_org_permission, user_role_assignment, PermissionAction,
    PermissionEffect, PermissionSubject, Role, UserRoleAssignment,
};
use crate::core::reference::{currency, Currency};
use crate::core::users::{
    ensure_user_profile_for_organization, find_user_profile_for_organization, user_organization,
    user_profile, UserOrganization, UserProfile,
};
use crate::hr::country_pack_hr::seed_hr_country_pack_leave_catalog_for_organization;
use spacetimedb::{ReducerContext, Table};

// ── Dev admin provisioning ────────────────────────────────────────────────────

/// When the database has no organizations, inserts USD (if missing), a **Lumiere Dev Org**,
/// default company, and `owner` role so [`ensure_dev_admin`] works without `seed_dev_data`.
fn ensure_minimal_dev_org(ctx: &ReducerContext) -> Result<(), String> {
    if ctx.db.organization().iter().next().is_some() {
        return Ok(());
    }
    log::info!("[ensure_minimal_dev_org] Seeding Lumiere Dev Org (minimal)…");

    let org = ctx.db.organization().insert(Organization {
        id: 0,
        organization_id: 0,
        external_id: new_external_id(ctx),
        name: "Lumiere Dev Org".to_string(),
        code: "DEV".to_string(),
        description: Some("Minimal local dev org (auto-seeded for alpha)".to_string()),
        logo_url: None,
        website: None,
        email: None,
        phone: None,
        currency_id: None,
        timezone: "America/New_York".to_string(),
        date_format: "%Y-%m-%d".to_string(),
        language: "en".to_string(),
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: Some("{\"seed\":\"dev_minimal\"}".to_string()),
    });
    let org_id = org.id;
    ctx.db.organization().id().update(Organization {
        organization_id: org_id,
        ..org
    });
    let usd_currency = ctx
        .db
        .currency()
        .iter()
        .find(|currency| currency.organization_id == org_id && currency.code == "USD");
    let usd_currency = usd_currency.unwrap_or_else(|| {
        ctx.db.currency().insert(Currency {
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
            metadata: Some("{\"seed\":\"dev_minimal\"}".to_string()),
        })
    });
    let usd_currency_id = usd_currency.id;
    if let Some(org) = ctx.db.organization().id().find(&org_id) {
        ctx.db.organization().id().update(Organization {
            currency_id: Some(usd_currency_id),
            ..org
        });
    }
    seed_country_pack_catalog_for_organization(ctx, org_id);
    seed_hr_country_pack_leave_catalog_for_organization(ctx, org_id);

    let company = ctx.db.company().insert(Company {
        id: 0,
        external_id: new_external_id(ctx),
        organization_id: org_id,
        name: "Dev Company".to_string(),
        code: "DEVCO".to_string(),
        is_parent: true,
        parent_id: None,
        currency_id: usd_currency_id,
        fiscal_year_end_month: 12,
        fiscal_year_end_day: 31,
        tax_id: None,
        company_registry: None,
        address_street: None,
        address_city: None,
        address_zip: None,
        address_country_code: None,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: Some("{\"seed\":\"dev_minimal\"}".to_string()),
    });

    ctx.db.role().insert(Role {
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
        metadata: Some("{\"seed\":\"dev_minimal\"}".to_string()),
    });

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
        metadata: Some("{\"seed\":\"dev_minimal\"}".to_string()),
    });

    log::info!(
        "[ensure_minimal_dev_org] org_id={} company_id={}",
        org_id,
        company.id
    );

    Ok(())
}

/// Idempotent: grants the caller full admin access to the first org.
///
/// If no organization exists yet, creates a minimal **Lumiere Dev Org** (company + owner role)
/// so you do not need to run `seed_dev_data` first during alpha.
///
/// Call once after connecting, or set NEXT_PUBLIC_DEV_ADMIN=true in the
/// frontend .env.local to have the client call it automatically on connect.
///
///   spacetime call lumiere-v1-j1uo0 ensure_dev_admin '{}'
pub(super) fn ensure_dev_admin_impl(ctx: &ReducerContext) -> Result<(), String> {
    require_dev_reducers_enabled()?;

    let caller = ctx.sender();

    ensure_minimal_dev_org(ctx)?;

    // Prefer an org that still has a live company row (skip soft-deleted companies).
    let org = ctx
        .db
        .organization()
        .iter()
        .find(|o| {
            ctx.db
                .company()
                .iter()
                .any(|c| c.organization_id == o.id && c.deleted_at.is_none())
        })
        .or_else(|| ctx.db.organization().iter().next())
        .ok_or("No organization row after ensure_minimal_dev_org")?;
    let org_id = org.id;

    let company = ctx
        .db
        .company()
        .iter()
        .find(|c| c.organization_id == org_id && c.deleted_at.is_none())
        .ok_or("No company for organization — run seed_dev_data or clear DB and retry")?;
    let company_id = company.id;

    // Find or create owner role for this org
    let owner_role = ctx
        .db
        .role()
        .iter()
        .find(|r| r.organization_id == org_id && r.name == "owner")
        .unwrap_or_else(|| {
            ctx.db.role().insert(Role {
                id: 0,
                organization_id: org_id,
                name: "owner".to_string(),
                description: Some("Full access".to_string()),
                parent_id: None,
                permissions: vec!["*:*".to_string()],
                is_system: true,
                is_active: true,
                created_at: ctx.timestamp,
                updated_at: ctx.timestamp,
                metadata: None,
            })
        });

    // Ensure UserOrganization membership
    let already_member = ctx
        .db
        .user_organization()
        .iter()
        .any(|uo| uo.user_identity == caller && uo.organization_id == org_id && uo.is_active);

    if !already_member {
        ctx.db.user_organization().insert(UserOrganization {
            id: 0,
            user_identity: caller,
            organization_id: org_id,
            company_id: Some(company_id),
            role_id: owner_role.id,
            department_id: None,
            job_title: Some("Admin".to_string()),
            employee_id: None,
            date_joined: ctx.timestamp,
            is_active: true,
            is_default: true,
            metadata: None,
        });
        log::info!("[ensure_dev_admin] Added caller to org {}", org_id);
    }

    // Ensure UserRoleAssignment
    let already_assigned = ctx
        .db
        .user_role_assignment()
        .iter()
        .any(|a| a.user_identity == caller && a.role_id == owner_role.id && a.is_active);

    if !already_assigned {
        ctx.db.user_role_assignment().insert(UserRoleAssignment {
            id: 0,
            user_identity: caller,
            role_id: owner_role.id,
            organization_id: org_id,
            assigned_by: caller,
            assigned_at: ctx.timestamp,
            expires_at: None,
            is_active: true,
            metadata: None,
        });
    }

    let already_has_org_perm = ctx.db.org_permission().iter().any(|p| {
        p.organization_id == org_id
            && matches!(&p.subject, PermissionSubject::Role(rid) if *rid == owner_role.id)
            && p.resource == "*"
            && p.action == PermissionAction::All
            && p.effect == PermissionEffect::Allow
    });

    if !already_has_org_perm {
        seed_insert_org_permission(
            ctx,
            org_id,
            PermissionSubject::Role(owner_role.id),
            "*".to_string(),
            PermissionAction::All,
            PermissionEffect::Allow,
        );
    }

    // UserOrganization + Role.permissions / OrgPermission are authoritative;
    // no Casbin grouping row is required.

    log::info!(
        "[ensure_dev_admin] Caller provisioned as owner of org {}",
        org_id
    );

    // Materialize the ERP profile only after the validated membership exists,
    // then mark it as superuser (parity with seed_dev_data).
    ensure_user_profile_for_organization(ctx, caller, org_id);
    if let Some(profile) = find_user_profile_for_organization(ctx, caller, org_id) {
        if !profile.is_superuser {
            ctx.db.user_profile().id().update(UserProfile {
                is_superuser: true,
                updated_at: ctx.timestamp,
                ..profile
            });
        }
    }

    Ok(())
}
