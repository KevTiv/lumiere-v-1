use crate::core::business_changes::write_business_audit;
/// Organization & Multi-Tenancy
///
/// Tables:  Organization · OrganizationSettings · Company
/// Pattern: every table row carries `organization_id` for tenant isolation.
///          Companies are sub-units within an Organization.
use crate::core::business_changes::{native_row_snapshot, write_private_business_audit};
use lumiere_policy_core::tenant_privacy::{
    new_organization_flags, replace_policy_flag, retain_policy_flags, POLICY_FLAG_PREFIX,
};
use spacetimedb::rand::Rng;
use spacetimedb::{ReducerContext, SpacetimeType, Table, Timestamp};

use crate::ai::capability_grants::provision_owner_ai_capability_grants;
use crate::core::country_pack::{
    country_pack_definition, country_pack_tax_rule, seed_country_pack_catalog_for_organization,
};
use crate::core::permissions::{role, user_role_assignment, Role, UserRoleAssignment};
use crate::core::persistence::{record_organization_commit, OrganizationCommitInput, RowChange};
use crate::core::reference::{
    country, currency, require_active_currency_by_id, require_active_currency_for_organization,
    seed_country_catalog_for_organization, seed_currency_for_organization,
};
use crate::core::users::{
    ensure_user_profile_for_organization, find_user_profile_for_identity, user_organization,
    user_profile, UserOrganization,
};
use crate::crm::activities::{activity_type, ActivityType};
use crate::forms::migrations::run_seed_organization_form_configs;
use crate::forms::{form_config, form_config_field, form_field_label, form_role_config};
use crate::helpers::{check_permission, AuditLogParams};
use crate::hr::country_pack_hr::{
    hr_country_pack_leave_default, seed_hr_country_pack_leave_catalog_for_organization,
};

// ============================================================================
// PARAMS TYPES
// ============================================================================

/// Optional company scope for reducers that no longer take `company_id` as a flat argument.
/// When `company_id` is `None`, the default legal entity for the organization is used.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CompanyScopeParams {
    pub company_id: Option<u64>,
}

/// Params for creating an organization.
/// Scope: no scope param (server-approved alpha founders only).
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateOrganizationParams {
    pub name: String,
    pub code: String,
    pub timezone: String,
    pub date_format: String,
    pub language: String,
    pub is_active: bool,
    pub description: Option<String>,
    pub logo_url: Option<String>,
    pub website: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub currency_id: Option<u64>,
    pub metadata: Option<String>,
}

/// Params for updating an organization.
/// Scope: `organization_id` is a flat reducer param.
/// Option fields: None = keep existing value.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateOrganizationParams {
    pub name: Option<String>,
    pub description: Option<String>,
    pub logo_url: Option<String>,
    pub website: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub currency_id: Option<u64>,
    pub timezone: Option<String>,
    pub date_format: Option<String>,
    pub language: Option<String>,
}

/// Params for upserting organization settings.
/// Scope: `organization_id` is a flat reducer param.
#[derive(Default, SpacetimeType, Clone, Debug)]
pub struct UpsertOrganizationSettingsParams {
    pub module_config: Option<String>,
    pub feature_flags: Vec<String>,
    pub integration_keys: Option<String>,
    pub metadata: Option<String>,
}

/// Params for creating a company.
/// Scope: `organization_id` is a flat reducer param.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateCompanyParams {
    pub name: String,
    pub code: String,
    pub currency_id: u64,
    pub fiscal_year_end_month: u8,
    pub fiscal_year_end_day: u8,
    pub is_parent: bool,
    pub parent_id: Option<u64>,
    pub tax_id: Option<String>,
    pub company_registry: Option<String>,
    pub address_street: Option<String>,
    pub address_city: Option<String>,
    pub address_zip: Option<String>,
    pub address_country_code: Option<String>,
    pub metadata: Option<String>,
}

/// Params for updating core company fields.
/// Scope: `company_id` is a flat reducer param.
/// Option fields: None = keep existing value.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateCompanyParams {
    pub name: Option<String>,
    pub tax_id: Option<String>,
    pub address_street: Option<String>,
    pub address_city: Option<String>,
    pub address_zip: Option<String>,
    pub address_country_code: Option<String>,
}

/// Enable or disable a company-scoped vertical pack. Pack configuration is
/// deliberately separate from generic company metadata so feature lifecycle is auditable.
#[derive(SpacetimeType, Clone, Debug)]
pub struct SetCompanyVerticalPackParams {
    pub pack_key: String,
    pub enabled: bool,
    pub configuration: Option<String>,
}

/// Params for updating company address fields.
/// Scope: `company_id` is a flat reducer param.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateCompanyAddressParams {
    pub address_street: Option<String>,
    pub address_city: Option<String>,
    pub address_zip: Option<String>,
    pub address_country_code: Option<String>,
}

/// Params for updating company business identifiers.
/// Scope: `company_id` is a flat reducer param.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateCompanyBusinessParams {
    pub tax_id: Option<String>,
    pub company_registry: Option<String>,
}

/// Params for updating company hierarchy placement.
/// Scope: `company_id` is a flat reducer param.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateCompanyHierarchyParams {
    pub is_parent: bool,
    pub parent_id: Option<u64>,
}

/// Full tenant bootstrap for first admin: organization, default company, settings, optional form-config seed.
#[derive(SpacetimeType, Clone, Debug)]
pub struct BootstrapNewTenantParams {
    pub organization: CreateOrganizationParams,
    pub default_company_name: String,
    pub default_company_code: String,
    pub default_company_currency_id: u64,
    /// Currency code selected from the server-owned onboarding catalog. When
    /// present, the reducer seeds the selected row into the new organization.
    pub default_company_currency_code: Option<String>,
    pub fiscal_year_end_month: u8,
    pub fiscal_year_end_day: u8,
    pub seed_form_configs: bool,
    pub settings: UpsertOrganizationSettingsParams,
}

/// Non-guessable id for HTTP clients (`u64` ids remain internal).
pub(crate) fn new_external_id(ctx: &ReducerContext) -> String {
    let mut out = String::with_capacity(24);
    for _ in 0..12 {
        let b: u8 = ctx.rng().gen();
        out.push_str(&format!("{b:02x}"));
    }
    out
}

// ── Tables ───────────────────────────────────────────────────────────────────

#[derive(Clone)]
#[spacetimedb::table(
    accessor = organization,
    public,
    index(
        accessor = organization_by_organization_id,
        btree(columns = [organization_id])
    )
)]
pub struct Organization {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// The organization root owns itself; this is populated immediately after
    /// the auto-incremented row is inserted.
    pub organization_id: u64,
    /// Opaque token for APIs; never enumerate internal `id`.
    pub external_id: String,
    pub name: String,
    pub code: String,
    pub description: Option<String>,
    pub logo_url: Option<String>,
    pub website: Option<String>,
    pub email: Option<String>,
    pub phone: Option<String>,
    pub currency_id: Option<u64>,
    pub timezone: String,
    pub date_format: String,
    pub language: String,
    pub is_active: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = organization_settings,
    public,
    index(accessor = organization_settings_by_organization, btree(columns = [organization_id]))
)]
pub struct OrganizationSettings {
    #[primary_key]
    #[auto_inc]
    pub organization_id: u64,
    pub module_config: Option<String>, // JSON
    pub feature_flags: Vec<String>,
    /// DEPRECATED: Use the integrations module instead for managing external service connections.
    /// This field will be removed in a future version.
    /// See: integrations::GoogleDriveConnection, integrations::WhatsAppBusinessAccount
    pub integration_keys: Option<String>, // JSON (store references, not raw secrets)
    pub updated_at: Timestamp,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = company,
    public,
    index(accessor = company_by_org, btree(columns = [organization_id]))
)]
pub struct Company {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// Opaque token for APIs; never enumerate internal `id`.
    pub external_id: String,
    pub organization_id: u64,
    pub name: String,
    pub code: String,
    pub is_parent: bool,
    pub parent_id: Option<u64>,
    pub currency_id: u64,
    pub fiscal_year_end_month: u8,
    pub fiscal_year_end_day: u8,
    pub tax_id: Option<String>,
    pub company_registry: Option<String>,
    pub address_street: Option<String>,
    pub address_city: Option<String>,
    pub address_zip: Option<String>,
    pub address_country_code: Option<String>,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub deleted_at: Option<Timestamp>,
    pub metadata: Option<String>,
}

/// A company-level product-pack switch. Disabling a pack hides its workspace
/// only; it never removes operational records created while enabled.
#[spacetimedb::table(
    accessor = company_vertical_pack,
    public,
    index(accessor = company_pack_by_org, btree(columns = [organization_id])),
    index(accessor = company_pack_by_company, btree(columns = [company_id]))
)]
pub struct CompanyVerticalPack {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub pack_key: String,
    pub enabled: bool,
    pub configuration: Option<String>,
    pub updated_at: Timestamp,
    pub updated_by: spacetimedb::Identity,
}

// ── Reducers ─────────────────────────────────────────────────────────────────
/// Match the compiled exception against complete, unfiltered membership history.
fn additional_tenant_is_approved(ctx: &ReducerContext, target_code: &str) -> bool {
    use lumiere_policy_core::additional_tenant::AdditionalTenantApproval;
    let Some(approval) = option_env!("LUMIERE_ALPHA_ADDITIONAL_TENANT_APPROVAL")
        .and_then(AdditionalTenantApproval::parse)
    else {
        return false;
    };
    approval.permits_history(
        &ctx.sender().to_hex().to_string(),
        target_code,
        ctx.db
            .user_organization()
            .user_org_by_user()
            .filter(&ctx.sender())
            .map(|row| (row.organization_id, row.is_active)),
    ) && !ctx
        .db
        .organization()
        .iter()
        .any(|org| org.code == target_code)
}

/// Shared insert path for `create_organization` and `bootstrap_new_tenant`.
pub(crate) fn insert_organization_with_owner(
    ctx: &ReducerContext,
    params: CreateOrganizationParams,
    settings: UpsertOrganizationSettingsParams,
) -> Result<(Organization, Role), String> {
    let has_membership_history = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&ctx.sender())
        .next()
        .is_some();
    if !additional_tenant_is_approved(ctx, &params.code) {
        crate::core::alpha_admission::require_alpha_founder(
            &ctx.sender().to_hex().to_string(),
            has_membership_history,
        )?;
    }

    if params.name.is_empty() {
        return Err("Organization name cannot be empty".to_string());
    }
    if params.code.is_empty() {
        return Err("Organization code cannot be empty".to_string());
    }
    if params.currency_id.is_some() {
        return Err(
            "Organization currency must be selected after organization-owned currencies are seeded"
                .to_string(),
        );
    }

    let feature_flags = new_organization_flags(settings.feature_flags)?;
    let code = params.code.clone();

    let org = ctx.db.organization().insert(Organization {
        id: 0,
        // SpacetimeDB assigns the auto-incremented id on insert. The row is
        // repaired to the self-owning value immediately below.
        organization_id: 0,
        external_id: new_external_id(ctx),
        name: params.name,
        code: params.code,
        description: params.description,
        logo_url: params.logo_url,
        website: params.website,
        email: params.email,
        phone: params.phone,
        currency_id: params.currency_id,
        timezone: params.timezone,
        date_format: params.date_format,
        language: params.language,
        is_active: params.is_active,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: params.metadata,
    });

    let org = Organization {
        organization_id: org.id,
        ..org
    };
    ctx.db.organization().id().update(org.clone());

    // Reference/provider rows are tenant-owned. Seed them only after the root
    // organization exists, so no global/sentinel organization is required.
    let default_currency = seed_currency_for_organization(ctx, org.id, "USD")?;
    ctx.db.organization().id().update(Organization {
        currency_id: Some(default_currency.id),
        ..org.clone()
    });
    seed_country_pack_catalog_for_organization(ctx, org.id);
    seed_hr_country_pack_leave_catalog_for_organization(ctx, org.id);

    let owner_role = ctx.db.role().insert(Role {
        id: 0,
        organization_id: org.id,
        name: "owner".to_string(),
        description: Some("Organization owner with full permissions".to_string()),
        parent_id: None,
        permissions: vec!["*:*".to_string()],
        is_system: true,
        is_active: true,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: Some(format!("{{\"bootstrap\":true,\"org_code\":\"{}\"}}", code)),
    });

    ctx.db.user_organization().insert(UserOrganization {
        id: 0,
        user_identity: ctx.sender(),
        organization_id: org.id,
        company_id: None,
        role_id: owner_role.id,
        department_id: None,
        job_title: Some("Owner".to_string()),
        employee_id: None,
        date_joined: ctx.timestamp,
        is_active: true,
        is_default: true,
        metadata: Some("{\"bootstrap\":true}".to_string()),
    });
    ensure_user_profile_for_organization(ctx, ctx.sender(), org.id);
    provision_owner_ai_capability_grants(ctx, org.id, &owner_role)?;
    ctx.db.organization_settings().insert(OrganizationSettings {
        organization_id: org.id,
        module_config: settings.module_config,
        feature_flags,
        integration_keys: settings.integration_keys,
        updated_at: ctx.timestamp,
        metadata: settings.metadata,
    });

    Ok((org, owner_role))
}

/// Create a new top-level Organization for a server-approved alpha founder.
/// Admission and the single-organization quota are enforced at the shared insert.
#[spacetimedb::reducer]
pub fn create_organization(
    ctx: &ReducerContext,
    params: CreateOrganizationParams,
) -> Result<(), String> {
    let (org, _) = insert_organization_with_owner(ctx, params, Default::default())?;
    write_business_audit(
        ctx,
        org.id,
        "create_organization",
        AuditLogParams {
            company_id: None,
            table_name: "organization",
            record_id: org.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(r#"{"source":"create_organization"}"#.to_string()),
            changed_fields: vec!["name".to_string(), "code".to_string()],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Production tenant bootstrap: organization, default company, settings, optional form configs, role assignment.
#[spacetimedb::reducer]
pub fn bootstrap_new_tenant(
    ctx: &ReducerContext,
    params: BootstrapNewTenantParams,
) -> Result<(), String> {
    let already_member = ctx
        .db
        .user_organization()
        .iter()
        .any(|uo| uo.user_identity == ctx.sender() && uo.is_active);
    if already_member && !additional_tenant_is_approved(ctx, &params.organization.code) {
        return Err("Already a member of an organization".to_string());
    }

    let default_name = params.default_company_name.trim();
    let default_code = params.default_company_code.trim();
    if default_name.is_empty() {
        return Err("Default company name cannot be empty".to_string());
    }
    if default_code.is_empty() {
        return Err("Default company code cannot be empty".to_string());
    }
    let (org, owner_role) =
        insert_organization_with_owner(ctx, params.organization, params.settings)?;

    let company_currency = if let Some(code) = params.default_company_currency_code.as_deref() {
        // A non-zero id is accepted only as an additional integrity check; a
        // client cannot smuggle a cross-organization row through code-based
        // bootstrap.
        if params.default_company_currency_id != 0 {
            let selected = require_active_currency_by_id(ctx, params.default_company_currency_id)?;
            if selected.organization_id != org.id {
                return Err("Currency does not belong to this organization".to_string());
            }
            if selected.code != code.trim().to_uppercase() {
                return Err("Currency id and code select different currencies".to_string());
            }
        }
        seed_currency_for_organization(ctx, org.id, code)?
    } else {
        if params.default_company_currency_id == 0 {
            return Err("A default company currency code is required".to_string());
        }
        require_active_currency_for_organization(ctx, org.id, params.default_company_currency_id)?
    };
    let company_currency_id = company_currency.id;

    ctx.db.organization().id().update(Organization {
        currency_id: Some(company_currency_id),
        updated_at: ctx.timestamp,
        ..org
    });

    ctx.db.activity_type().insert(ActivityType {
        id: 0,
        organization_id: org.id,
        name: "Follow Up".to_string(),
        category: "todo".to_string(),
        summary: Some("Follow up".to_string()),
        sequence: 10,
        delay_count: None,
        delay_unit: None,
        delay_from: None,
        icon: None,
        chaining_type: "none".to_string(),
        suggested_next_type_id: None,
        triggered_next_type_id: None,
        is_active: true,
        metadata: Some(r#"{"bootstrap":true}"#.to_string()),
    });

    let company = ctx.db.company().insert(Company {
        id: 0,
        external_id: new_external_id(ctx),
        organization_id: org.id,
        name: default_name.to_string(),
        code: default_code.to_string(),
        is_parent: true,
        parent_id: None,
        currency_id: company_currency_id,
        fiscal_year_end_month: params.fiscal_year_end_month,
        fiscal_year_end_day: params.fiscal_year_end_day,
        tax_id: None,
        company_registry: None,
        address_street: None,
        address_city: None,
        address_zip: None,
        address_country_code: None,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        deleted_at: None,
        metadata: None,
    });

    ctx.db.user_role_assignment().insert(UserRoleAssignment {
        id: 0,
        user_identity: ctx.sender(),
        role_id: owner_role.id,
        organization_id: org.id,
        assigned_by: ctx.sender(),
        assigned_at: ctx.timestamp,
        expires_at: None,
        is_active: true,
        metadata: None,
    });

    if params.seed_form_configs {
        run_seed_organization_form_configs(ctx, org.id)?;
    }

    write_business_audit(
        ctx,
        org.id,
        "bootstrap_new_tenant",
        AuditLogParams {
            company_id: Some(company.id),
            table_name: "organization",
            record_id: org.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(r#"{"bootstrap":"tenant_v1"}"#.to_string()),
            changed_fields: vec![
                "organization".to_string(),
                "company".to_string(),
                "organization_settings".to_string(),
            ],
            metadata: None,
        },
    )?;

    crate::ai::platform_defaults::enroll_company_from_platform(ctx, org.id, company.id)?;
    seed_country_catalog_for_organization(ctx, org.id)?;
    record_bootstrap_organization_commit(ctx, org.id)?;

    Ok(())
}

/// Record the complete tenant graph created by [`bootstrap_new_tenant`].
///
/// Bootstrap has no client-owned organization scope, so this snapshot is
/// collected from the organization just created and its server-owned children.
/// The explicit parent-before-child order is the durable projection contract;
/// the commit helper then adds the actor, timestamp, schema version, sequence,
/// and checksum atomically with the reducer.
fn record_bootstrap_organization_commit(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Result<(), String> {
    let committed_organization = ctx
        .db
        .organization()
        .id()
        .find(&organization_id)
        .ok_or("Organization disappeared before bootstrap commit recording")?;
    let mut changes = vec![RowChange::upsert_stdb_row(
        "organization",
        serde_json::json!({"id": committed_organization.id}),
        &committed_organization,
    )?];

    let mut currencies: Vec<_> = ctx
        .db
        .currency()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    currencies.sort_by_key(|row| row.id);
    for row in currencies {
        changes.push(RowChange::upsert_stdb_row(
            "currency",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut countries: Vec<_> = ctx
        .db
        .country()
        .country_by_organization()
        .filter(&organization_id)
        .collect();
    countries.sort_by(|left, right| left.organization_code_key.cmp(&right.organization_code_key));
    for row in countries {
        changes.push(RowChange::upsert_stdb_row(
            "country",
            serde_json::json!({"organization_code_key": row.organization_code_key}),
            &row,
        )?);
    }

    let mut country_packs: Vec<_> = ctx
        .db
        .country_pack_definition()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    country_packs
        .sort_by(|left, right| left.organization_pack_key.cmp(&right.organization_pack_key));
    for row in country_packs {
        changes.push(RowChange::upsert_stdb_row(
            "country_pack_definition",
            serde_json::json!({"organization_pack_key": row.organization_pack_key}),
            &row,
        )?);
    }

    let mut country_pack_tax_rules: Vec<_> = ctx
        .db
        .country_pack_tax_rule()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    country_pack_tax_rules.sort_by_key(|row| row.id);
    for row in country_pack_tax_rules {
        changes.push(RowChange::upsert_stdb_row(
            "country_pack_tax_rule",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut leave_defaults: Vec<_> = ctx
        .db
        .hr_country_pack_leave_default()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    leave_defaults.sort_by_key(|row| row.id);
    for row in leave_defaults {
        changes.push(RowChange::upsert_stdb_row(
            "hr_country_pack_leave_default",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    if let Some(settings) = ctx
        .db
        .organization_settings()
        .organization_id()
        .find(&organization_id)
    {
        changes.push(RowChange::upsert_stdb_row(
            "organization_settings",
            serde_json::json!({"organization_id": organization_id}),
            &settings,
        )?);
    }

    let mut activities: Vec<_> = ctx
        .db
        .activity_type()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    activities.sort_by_key(|row| row.id);
    for row in activities {
        changes.push(RowChange::upsert_stdb_row(
            "activity_type",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut companies: Vec<_> = ctx
        .db
        .company()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    companies.sort_by_key(|row| row.id);
    for row in companies {
        changes.push(RowChange::upsert_stdb_row(
            "company",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut roles: Vec<_> = ctx
        .db
        .role()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    roles.sort_by_key(|row| row.id);
    for row in roles {
        changes.push(RowChange::upsert_stdb_row(
            "role",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut profiles: Vec<_> = ctx
        .db
        .user_profile()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    profiles.sort_by_key(|row| row.id);
    for row in profiles {
        changes.push(RowChange::upsert_stdb_row(
            "user_profile",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut memberships: Vec<_> = ctx
        .db
        .user_organization()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    memberships.sort_by_key(|row| row.id);
    for row in memberships {
        changes.push(RowChange::upsert_stdb_row(
            "user_organization",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut assignments: Vec<_> = ctx
        .db
        .user_role_assignment()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    assignments.sort_by_key(|row| row.id);
    for row in assignments {
        changes.push(RowChange::upsert_stdb_row(
            "user_role_assignment",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    let mut form_configs: Vec<_> = ctx
        .db
        .form_config()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    form_configs.sort_by_key(|row| row.id);
    for row in &form_configs {
        changes.push(RowChange::upsert_stdb_row(
            "form_config",
            serde_json::json!({"id": row.id}),
            row,
        )?);
    }
    let mut form_fields: Vec<_> = ctx
        .db
        .form_config_field()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    form_fields.sort_by_key(|row| row.id);
    for row in form_fields {
        changes.push(RowChange::upsert_stdb_row(
            "form_config_field",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }
    let mut form_labels: Vec<_> = ctx
        .db
        .form_field_label()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    form_labels.sort_by_key(|row| row.id);
    for row in form_labels {
        changes.push(RowChange::upsert_stdb_row(
            "form_field_label",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }
    let mut form_roles: Vec<_> = ctx
        .db
        .form_role_config()
        .iter()
        .filter(|row| row.organization_id == organization_id)
        .collect();
    form_roles.sort_by_key(|row| row.id);
    for row in form_roles {
        changes.push(RowChange::upsert_stdb_row(
            "form_role_config",
            serde_json::json!({"id": row.id}),
            &row,
        )?);
    }

    record_organization_commit(
        ctx,
        OrganizationCommitInput {
            organization_id,
            operation_id: "erp.bootstrap_new_tenant".to_string(),
            correlation_id: format!("bootstrap:organization:{organization_id}"),
            changes,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn update_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    params: UpdateOrganizationParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "organization", "write")?;

    let org = ctx
        .db
        .organization()
        .id()
        .find(&organization_id)
        .ok_or("Organization not found")?;
    if let Some(currency_id) = params.currency_id {
        require_active_currency_for_organization(ctx, organization_id, currency_id)?;
    }

    let history_before = native_row_snapshot(&org)?;
    ctx.db.organization().id().update(Organization {
        name: params.name.unwrap_or(org.name),
        description: params.description.or(org.description),
        logo_url: params.logo_url.or(org.logo_url),
        website: params.website.or(org.website),
        email: params.email.or(org.email),
        phone: params.phone.or(org.phone),
        currency_id: params.currency_id.or(org.currency_id),
        timezone: params.timezone.unwrap_or(org.timezone),
        date_format: params.date_format.unwrap_or(org.date_format),
        language: params.language.unwrap_or(org.language),
        updated_at: ctx.timestamp,
        ..org
    });

    let history_after = ctx
        .db
        .organization()
        .id()
        .find(&organization_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        organization_id,
        "update_organization",
        AuditLogParams {
            company_id: None,
            table_name: "organization",
            record_id: organization_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn upsert_organization_settings(
    ctx: &ReducerContext,
    organization_id: u64,
    params: UpsertOrganizationSettingsParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "organization", "write")?;

    let existing = ctx
        .db
        .organization_settings()
        .organization_id()
        .find(&organization_id);
    let history_before = existing.as_ref().map(native_row_snapshot).transpose()?;
    let previous_flags = existing
        .as_ref()
        .map(|row| row.feature_flags.as_slice())
        .unwrap_or_default();
    let policy_update = params
        .feature_flags
        .iter()
        .any(|flag| flag.starts_with(POLICY_FLAG_PREFIX));
    let feature_flags = if policy_update {
        if crate::core::permissions::caller_delegated_company_scope(ctx, organization_id).is_some()
            || params.module_config.is_some()
            || params.integration_keys.is_some()
            || params.metadata.is_some()
        {
            return Err(
                "Harness privacy update requires organization-wide settings authority".into(),
            );
        }
        replace_policy_flag(previous_flags, &params.feature_flags)?
    } else {
        retain_policy_flags(previous_flags, params.feature_flags)
    };
    match existing {
        Some(existing) => {
            ctx.db
                .organization_settings()
                .organization_id()
                .update(OrganizationSettings {
                    module_config: params.module_config.or(existing.module_config),
                    feature_flags,
                    integration_keys: params.integration_keys.or(existing.integration_keys),
                    updated_at: ctx.timestamp,
                    metadata: params.metadata.or(existing.metadata),
                    ..existing
                });
        }
        None => {
            ctx.db.organization_settings().insert(OrganizationSettings {
                organization_id,
                module_config: params.module_config,
                feature_flags,
                integration_keys: params.integration_keys,
                updated_at: ctx.timestamp,
                metadata: params.metadata,
            });
        }
    }

    let history_after = ctx
        .db
        .organization_settings()
        .organization_id()
        .find(&organization_id)
        .ok_or("Organization settings missing after save")?;
    let history_action = if history_before.is_some() {
        "UPDATE"
    } else {
        "CREATE"
    };
    write_private_business_audit(
        ctx,
        organization_id,
        "upsert_organization_settings",
        AuditLogParams {
            company_id: None,
            table_name: "organization_settings",
            record_id: organization_id,
            action: history_action,
            old_values: history_before,
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn create_company(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateCompanyParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "company", "create")?;

    if params.name.is_empty() {
        return Err("Company name cannot be empty".to_string());
    }
    require_active_currency_for_organization(ctx, organization_id, params.currency_id)?;

    if let Some(parent_id) = params.parent_id {
        require_company_in_organization(ctx, organization_id, parent_id)?;
    }

    let company = ctx.db.company().insert(Company {
        id: 0,
        external_id: new_external_id(ctx),
        organization_id,
        name: params.name,
        code: params.code,
        is_parent: params.is_parent,
        parent_id: params.parent_id,
        currency_id: params.currency_id,
        fiscal_year_end_month: params.fiscal_year_end_month,
        fiscal_year_end_day: params.fiscal_year_end_day,
        tax_id: params.tax_id,
        company_registry: params.company_registry,
        address_street: params.address_street,
        address_city: params.address_city,
        address_zip: params.address_zip,
        address_country_code: params.address_country_code,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        // System-managed: not yet deleted
        deleted_at: None,
        metadata: params.metadata,
    });

    crate::ai::platform_defaults::enroll_company_from_platform(ctx, organization_id, company.id)?;

    write_business_audit(
        ctx,
        organization_id,
        "create_company",
        AuditLogParams {
            company_id: Some(company.id),
            table_name: "company",
            record_id: company.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": company.name,
                    "code": company.code,
                    "parent_id": company.parent_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["name".to_string(), "code".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_company(
    ctx: &ReducerContext,
    company_id: u64,
    params: UpdateCompanyParams,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    check_permission(ctx, company.organization_id, "company", "write")?;

    let history_before = native_row_snapshot(&company)?;
    ctx.db.company().id().update(Company {
        name: params.name.unwrap_or(company.name),
        tax_id: params.tax_id.or(company.tax_id),
        address_street: params.address_street.or(company.address_street),
        address_city: params.address_city.or(company.address_city),
        address_zip: params.address_zip.or(company.address_zip),
        address_country_code: params.address_country_code.or(company.address_country_code),
        updated_at: ctx.timestamp,
        ..company
    });

    let history_after = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        company.organization_id,
        "update_company",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company",
            record_id: company_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Check the live company entitlement when persisting a farm operation or layout.
pub(crate) fn require_farm_pack(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<(), String> {
    if ctx
        .db
        .company_vertical_pack()
        .company_pack_by_company()
        .filter(&company_id)
        .any(|pack| {
            pack.organization_id == organization_id
                && pack.pack_key == "farm_operations"
                && pack.enabled
        })
    {
        Ok(())
    } else {
        Err("Farm Operations is unavailable for this company".into())
    }
}

/// Upsert a company-scoped vertical pack configuration.
#[spacetimedb::reducer]
pub fn set_company_vertical_pack(
    ctx: &ReducerContext,
    company_id: u64,
    params: SetCompanyVerticalPackParams,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;
    check_permission(ctx, company.organization_id, "company", "write")?;
    if !matches!(
        params.pack_key.as_str(),
        "distributor_wholesaler" | "farm_operations"
    ) {
        return Err("unsupported company vertical pack".to_string());
    }
    let existing = ctx
        .db
        .company_vertical_pack()
        .company_pack_by_company()
        .filter(&company_id)
        .find(|pack| pack.pack_key == params.pack_key);
    let record_id = if let Some(pack) = existing {
        let id = pack.id;
        ctx.db
            .company_vertical_pack()
            .id()
            .update(CompanyVerticalPack {
                enabled: params.enabled,
                configuration: params.configuration,
                updated_at: ctx.timestamp,
                updated_by: ctx.sender(),
                ..pack
            });
        id
    } else {
        ctx.db
            .company_vertical_pack()
            .insert(CompanyVerticalPack {
                id: 0,
                organization_id: company.organization_id,
                company_id,
                pack_key: params.pack_key,
                enabled: params.enabled,
                configuration: params.configuration,
                updated_at: ctx.timestamp,
                updated_by: ctx.sender(),
            })
            .id
    };
    write_business_audit(
        ctx,
        company.organization_id,
        "set_company_vertical_pack",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company_vertical_pack",
            record_id,
            action: if params.enabled {
                "ENABLE".into()
            } else {
                "DISABLE".into()
            },
            old_values: None,
            new_values: None,
            changed_fields: vec!["enabled".into(), "configuration".into()],
            metadata: None,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn update_company_address(
    ctx: &ReducerContext,
    company_id: u64,
    params: UpdateCompanyAddressParams,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    check_permission(ctx, company.organization_id, "company", "write")?;

    let history_before = native_row_snapshot(&company)?;
    ctx.db.company().id().update(Company {
        address_street: params.address_street,
        address_city: params.address_city,
        address_zip: params.address_zip,
        address_country_code: params.address_country_code,
        updated_at: ctx.timestamp,
        ..company
    });

    let history_after = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        company.organization_id,
        "update_company_address",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company",
            record_id: company_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn update_company_business(
    ctx: &ReducerContext,
    company_id: u64,
    params: UpdateCompanyBusinessParams,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    check_permission(ctx, company.organization_id, "company", "write")?;

    let history_before = native_row_snapshot(&company)?;
    ctx.db.company().id().update(Company {
        tax_id: params.tax_id,
        company_registry: params.company_registry,
        updated_at: ctx.timestamp,
        ..company
    });

    let history_after = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        company.organization_id,
        "update_company_business",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company",
            record_id: company_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

#[spacetimedb::reducer]
pub fn update_company_hierarchy(
    ctx: &ReducerContext,
    company_id: u64,
    params: UpdateCompanyHierarchyParams,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    check_permission(ctx, company.organization_id, "company", "write")?;

    let history_before = native_row_snapshot(&company)?;
    ctx.db.company().id().update(Company {
        is_parent: params.is_parent,
        parent_id: params.parent_id,
        updated_at: ctx.timestamp,
        ..company
    });

    let history_after = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        company.organization_id,
        "update_company_hierarchy",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company",
            record_id: company_id,
            action: "UPDATE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

/// Soft-delete: sets `deleted_at`, does not remove the row.
#[spacetimedb::reducer]
pub fn delete_company(ctx: &ReducerContext, company_id: u64) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;

    check_permission(ctx, company.organization_id, "company", "delete")?;

    let history_before = native_row_snapshot(&company)?;
    ctx.db.company().id().update(Company {
        deleted_at: Some(ctx.timestamp),
        updated_at: ctx.timestamp,
        ..company
    });

    let history_after = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("History source missing after update")?;

    write_private_business_audit(
        ctx,
        company.organization_id,
        "delete_company",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "company",
            record_id: company_id,
            action: "DELETE",
            old_values: Some(history_before),
            new_values: Some(native_row_snapshot(&history_after)?),
            changed_fields: vec![],
            metadata: None,
        },
    )?;
    Ok(())
}

// ── Company scope (tenant org → legal entity) ─────────────────────────────────

/// Pick a deterministic default company for an organization: non-deleted rows only,
/// prefer `is_parent`, then lowest `id`.
pub(crate) fn default_company_id_for_organization(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Result<u64, String> {
    let mut candidates: Vec<Company> = ctx
        .db
        .company()
        .company_by_org()
        .filter(&organization_id)
        .filter(|c| c.deleted_at.is_none())
        .collect();
    if candidates.is_empty() {
        return Err("No company found for organization".to_string());
    }
    candidates.sort_by(|a, b| b.is_parent.cmp(&a.is_parent).then_with(|| a.id.cmp(&b.id)));
    Ok(candidates[0].id)
}

pub(crate) fn require_company_in_organization(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
) -> Result<(), String> {
    let company = ctx
        .db
        .company()
        .id()
        .find(&company_id)
        .ok_or("Company not found")?;
    if company.organization_id != organization_id {
        return Err("Company does not belong to this organization".to_string());
    }
    if company.deleted_at.is_some() {
        return Err("Company is deleted".to_string());
    }
    Ok(())
}

/// Resolve `company_id` for reducers: explicit id (validated) or default company.
pub(crate) fn company_id_from_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: Option<u64>,
) -> Result<u64, String> {
    match company_id {
        Some(id) => {
            require_company_in_organization(ctx, organization_id, id)?;
            Ok(id)
        }
        None => default_company_id_for_organization(ctx, organization_id),
    }
}

/// One-time migration: set `external_id` on rows that predate the column (empty string).
#[spacetimedb::reducer]
pub fn backfill_external_ids(ctx: &ReducerContext) -> Result<(), String> {
    let me = find_user_profile_for_identity(ctx, ctx.sender()).ok_or("User not found")?;
    if !me.is_superuser {
        return Err("Only superusers may run backfill_external_ids".to_string());
    }

    let orgs: Vec<_> = ctx.db.organization().iter().collect();
    for org in orgs {
        if org.external_id.is_empty() {
            ctx.db.organization().id().update(Organization {
                external_id: new_external_id(ctx),
                ..org
            });
        }
    }

    let companies: Vec<_> = ctx.db.company().iter().collect();
    for c in companies {
        if c.external_id.is_empty() {
            ctx.db.company().id().update(Company {
                external_id: new_external_id(ctx),
                ..c
            });
        }
    }

    Ok(())
}
