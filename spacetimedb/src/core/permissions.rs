/// Permission System
///
/// Tables:  Role · OrgPermission · FieldPermission · UserRoleAssignment
/// Pattern: Roles carry a `permissions` string list (`"resource:action"`).
///          OrgPermission provides typed fine-grained allow/deny rules.
///          FieldPermission provides column allowlists for read/write.
///          PolicySnapshot is a client projection rebuilt on policy mutations.
///          UserRoleAssignment links identities to roles within an organization.
use crate::core::business_changes::write_business_audit;
use lumiere_policy_core::ai_skills::{is_builtin_skill, USER_SKILL_PERMISSION_PREFIX};
use spacetimedb::{Identity, ReducerContext, SpacetimeType, Table, Timestamp};

use crate::core::users::{find_user_profile_for_organization, user_organization};
use crate::helpers::{check_permission, AuditLogParams};

// ============================================================================
// PARAMS TYPES
// ============================================================================

/// Params for creating a role.
/// Scope: `organization_id` is a flat reducer param.
#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateRoleParams {
    pub name: String,
    pub description: Option<String>,
    pub parent_id: Option<u64>,
    pub permissions: Vec<String>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

/// Params for updating a role.
/// Scope: `role_id` is a flat reducer param.
/// Option fields: None = keep existing value.
#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateRoleParams {
    pub name: Option<String>,
    pub description: Option<String>,
    pub permissions: Option<Vec<String>>,
    pub is_active: Option<bool>,
    pub metadata: Option<String>,
}

/// Params for assigning a role to a user.
/// Scope: `user_identity` + `role_id` + `organization_id` are flat reducer params.
#[derive(SpacetimeType, Clone, Debug)]
pub struct AssignRoleParams {
    pub expires_at_micros: Option<u64>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct CreateSodConflictRuleParams {
    pub permission_a: String,
    pub permission_b: String,
    pub description: Option<String>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct UpdateSodConflictRuleParams {
    pub permission_a: Option<String>,
    pub permission_b: Option<String>,
    pub description: Option<String>,
    pub is_active: Option<bool>,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct GrantDelegatedAdminScopeParams {
    pub user_identity: Identity,
    pub metadata: Option<String>,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq, Eq)]
pub enum PermissionSubject {
    Role(u64),
    User(Identity),
}

#[derive(SpacetimeType, Clone, Debug, PartialEq, Eq)]
pub enum PermissionAction {
    Read,
    Write,
    Create,
    Delete,
    All,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq, Eq)]
pub enum PermissionEffect {
    Allow,
    Deny,
}

/// Params for `grant_permission`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct GrantOrgPermissionParams {
    pub subject: PermissionSubject,
    pub resource: String,
    pub action: PermissionAction,
    pub effect: PermissionEffect,
}

#[derive(SpacetimeType, Clone, Debug, PartialEq, Eq)]
pub enum FieldPermissionAction {
    Read,
    Write,
}

/// Params for `grant_field_permission`.
#[derive(SpacetimeType, Clone, Debug)]
pub struct GrantFieldPermissionParams {
    pub subject: PermissionSubject,
    pub resource: String,
    pub action: FieldPermissionAction,
    pub allowed_fields: Vec<String>,
}

// ── Tables ───────────────────────────────────────────────────────────────────

#[spacetimedb::table(
    accessor = role,
    public,
    index(accessor = role_by_org, btree(columns = [organization_id]))
)]
#[derive(Clone)]
pub struct Role {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub name: String,
    pub description: Option<String>,
    pub parent_id: Option<u64>,
    /// Permission strings in the form `"resource:action"` or `"resource:*"`.
    pub permissions: Vec<String>,
    pub is_system: bool,
    pub is_active: bool,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    pub metadata: Option<String>,
}

#[spacetimedb::table(
    accessor = org_permission,
    public,
    index(accessor = perm_by_org, btree(columns = [organization_id])),
    index(accessor = perm_by_role, btree(columns = [role_id]))
)]
pub struct OrgPermission {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub subject: PermissionSubject,
    /// Denormalized `Some(role_id)` when `subject` is [`PermissionSubject::Role`]; else `None`.
    pub role_id: Option<u64>,
    pub resource: String,
    pub action: PermissionAction,
    pub effect: PermissionEffect,
    pub created_by: Identity,
    pub created_at: Timestamp,
}

/// Column allowlist for a subject on a resource (read or write).
#[spacetimedb::table(
    accessor = field_permission,
    public,
    index(accessor = field_perm_by_org, btree(columns = [organization_id])),
    index(accessor = field_perm_by_role, btree(columns = [role_id]))
)]
pub struct FieldPermission {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub subject: PermissionSubject,
    /// Denormalized `Some(role_id)` when `subject` is [`PermissionSubject::Role`]; else `None`.
    pub role_id: Option<u64>,
    pub resource: String,
    pub action: FieldPermissionAction,
    pub allowed_fields: Vec<String>,
    pub created_by: Identity,
    pub created_at: Timestamp,
}

#[spacetimedb::table(
    accessor = user_role_assignment,
    public,
    index(accessor = role_assign_by_user, btree(columns = [user_identity])),
    index(accessor = role_assign_by_org,  btree(columns = [organization_id]))
)]
#[derive(Clone, PartialEq)]
pub struct UserRoleAssignment {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub user_identity: Identity,
    pub role_id: u64,
    pub organization_id: u64,
    pub assigned_by: Identity,
    pub assigned_at: Timestamp,
    pub expires_at: Option<Timestamp>,
    pub is_active: bool,
    pub metadata: Option<String>,
}

/// Segregation-of-duties conflict: a user must not hold both permissions concurrently.
#[spacetimedb::table(
    accessor = sod_conflict_rule,
    public,
    index(accessor = sod_by_org, btree(columns = [organization_id]))
)]
pub struct SodConflictRule {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub permission_a: String,
    pub permission_b: String,
    pub description: Option<String>,
    pub is_active: bool,
    pub created_at: Timestamp,
    pub metadata: Option<String>,
}

/// Company-scoped delegated administrator — may manage users/roles for one company only.
#[spacetimedb::table(
    accessor = delegated_admin_scope,
    public,
    index(accessor = delegated_admin_by_org, btree(columns = [organization_id])),
    index(accessor = delegated_admin_by_user, btree(columns = [user_identity]))
)]
pub struct DelegatedAdminScope {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    pub organization_id: u64,
    pub company_id: u64,
    pub user_identity: spacetimedb::Identity,
    pub granted_by: spacetimedb::Identity,
    pub granted_at: Timestamp,
    pub is_active: bool,
    pub metadata: Option<String>,
}

// ── Policy snapshot (unified permission cache per user/org) ───────────────────

#[derive(SpacetimeType, Clone, Debug)]
pub struct PolicyActionGrant {
    pub resource: String,
    pub action: String,
    pub effect: String,
}

#[derive(SpacetimeType, Clone, Debug)]
pub struct PolicyFieldPermission {
    pub resource: String,
    pub fields: Vec<String>,
}

#[spacetimedb::table(
    accessor = policy_snapshot,
    public,
    index(accessor = policy_snapshot_by_user, btree(columns = [organization_id, user_identity]))
)]
pub struct PolicySnapshot {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub organization_id: u64,
    pub user_identity: Identity,
    pub role_id: u64,
    pub role_name: String,
    pub role_permissions: Vec<String>,
    pub org_permission_grants: Vec<PolicyActionGrant>,
    pub field_permissions: Vec<PolicyFieldPermission>,
    pub is_superuser: bool,
    pub version_hash: String,
    pub refreshed_at: Timestamp,
}

fn permission_action_label(action: &PermissionAction) -> &'static str {
    match action {
        PermissionAction::Read => "read",
        PermissionAction::Write => "write",
        PermissionAction::Create => "create",
        PermissionAction::Delete => "delete",
        PermissionAction::All => "*",
    }
}

fn permission_effect_label(effect: &PermissionEffect) -> &'static str {
    match effect {
        PermissionEffect::Allow => "allow",
        PermissionEffect::Deny => "deny",
    }
}

/// Normalize only aliases declared in the canonical resource registry.
pub(crate) fn canonical_policy_resource(resource: &str) -> String {
    static ALIASES: std::sync::OnceLock<std::collections::HashMap<String, String>> =
        std::sync::OnceLock::new();
    let aliases = ALIASES.get_or_init(|| {
        let document: serde_json::Value = serde_json::from_str(include_str!(
            "../../../crates/stdb-auth/assets/resource_registry.json"
        ))
        .expect("checked resource registry");
        let mut aliases = std::collections::HashMap::new();
        for (key, entry) in document.as_object().expect("registry object") {
            let table = entry["table"].as_str().expect("registry table");
            aliases.insert(key.replace('-', "_"), table.to_owned());
            aliases.insert(table.replace('-', "_"), table.to_owned());
            for alias in entry["aliases"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|a| a.as_str())
            {
                aliases.insert(alias.replace('-', "_"), table.to_owned());
            }
        }
        aliases
    });
    aliases
        .get(&resource.replace('-', "_"))
        .cloned()
        .unwrap_or_else(|| resource.to_owned())
}

/// Use the same declared aliases for policy checks and configured duty conflicts.
pub(crate) fn canonical_permission_strings(permissions: &[String]) -> Vec<String> {
    permissions
        .iter()
        .map(|permission| {
            permission
                .rsplit_once(':')
                .map(|(resource, action)| {
                    format!("{}:{action}", canonical_policy_resource(resource))
                })
                .unwrap_or_else(|| permission.clone())
        })
        .collect()
}

/// The single membership role plus current additive roles, always tenant scoped.
pub(crate) fn effective_roles(
    ctx: &ReducerContext,
    organization_id: u64,
    identity: Identity,
) -> Result<Vec<Role>, String> {
    let memberships: Vec<_> = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&identity)
        .filter(|m| m.organization_id == organization_id && m.is_active)
        .collect();
    let [membership] = memberships.as_slice() else {
        return Err("Exactly one active organization membership is required".into());
    };
    let base = ctx
        .db
        .role()
        .id()
        .find(membership.role_id)
        .filter(|r| r.organization_id == organization_id && r.is_active)
        .ok_or("Primary role is inactive or outside the organization")?;
    let mut roles = vec![base];
    for assignment in ctx
        .db
        .user_role_assignment()
        .role_assign_by_user()
        .filter(&identity)
    {
        if assignment.organization_id != organization_id
            || !assignment.is_active
            || assignment
                .expires_at
                .is_some_and(|expiry| expiry <= ctx.timestamp)
        {
            continue;
        }
        if let Some(role) = ctx
            .db
            .role()
            .id()
            .find(assignment.role_id)
            .filter(|r| r.organization_id == organization_id && r.is_active)
        {
            if !roles.iter().any(|r| r.id == role.id) {
                roles.push(role);
            }
        }
    }
    Ok(roles)
}

pub(crate) fn effective_permission_strings(roles: &[Role]) -> Vec<String> {
    let mut permissions: Vec<_> = roles.iter().flat_map(|r| r.permissions.clone()).collect();
    permissions.sort();
    permissions.dedup();
    permissions
}

fn org_permission_applies_to_user(
    p: &OrgPermission,
    user_identity: Identity,
    role_id: u64,
) -> bool {
    match &p.subject {
        PermissionSubject::Role(r) => *r == role_id,
        PermissionSubject::User(id) => *id == user_identity,
    }
}

fn field_permission_applies_to_user(
    p: &FieldPermission,
    user_identity: Identity,
    role_id: u64,
) -> bool {
    match &p.subject {
        PermissionSubject::Role(r) => *r == role_id,
        PermissionSubject::User(id) => *id == user_identity,
    }
}

fn field_resource_matches(configured: &str, requested: &str) -> bool {
    if configured == "*" || configured == requested {
        return true;
    }
    let configured_norm = configured.replace('-', "_");
    let requested_norm = requested.replace('-', "_");
    configured_norm == requested_norm
}

fn field_permission_action_label(action: &FieldPermissionAction) -> &'static str {
    match action {
        FieldPermissionAction::Read => "read",
        FieldPermissionAction::Write => "write",
    }
}

fn fnv1a_hash(parts: &[&str]) -> String {
    let mut hash: u64 = 14695981039346656037;
    for part in parts {
        for byte in part.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(1099511628211);
        }
        hash ^= u64::from(b'|');
        hash = hash.wrapping_mul(1099511628211);
    }
    format!("{:016x}", hash)
}

pub(crate) fn build_policy_snapshot_row(
    ctx: &ReducerContext,
    organization_id: u64,
    user_identity: Identity,
) -> Result<PolicySnapshot, String> {
    let user = find_user_profile_for_organization(ctx, user_identity, organization_id)
        .ok_or("User not found")?;

    if !user.is_active {
        return Err("User account is inactive".into());
    }
    let roles = effective_roles(ctx, organization_id, user_identity)?;
    let role = &roles[0];
    let role_permissions = effective_permission_strings(&roles);

    let mut org_permission_grants = Vec::new();
    let mut hash_parts: Vec<String> = Vec::new();

    hash_parts.push(format!("role:{}", role.id));
    hash_parts.push(format!("perms:{}", role_permissions.join(",")));
    hash_parts.push(format!("superuser:{}", user.is_superuser));
    for role in &roles {
        hash_parts.push(format!("effective_role:{}", role.id));
    }
    for assignment in ctx
        .db
        .user_role_assignment()
        .role_assign_by_user()
        .filter(&user_identity)
        .filter(|a| a.organization_id == organization_id && a.is_active)
    {
        hash_parts.push(format!(
            "assignment:{}:{:?}",
            assignment.id, assignment.expires_at
        ));
    }

    for p in ctx
        .db
        .org_permission()
        .perm_by_org()
        .filter(&organization_id)
    {
        if !roles
            .iter()
            .any(|r| org_permission_applies_to_user(&p, user_identity, r.id))
        {
            continue;
        }
        let action = permission_action_label(&p.action).to_string();
        let effect = permission_effect_label(&p.effect).to_string();
        org_permission_grants.push(PolicyActionGrant {
            resource: p.resource.clone(),
            action: action.clone(),
            effect: effect.clone(),
        });
        hash_parts.push(format!("op:{}:{}:{}:{}", p.id, p.resource, action, effect));
    }

    let mut field_permissions = Vec::new();
    for p in ctx
        .db
        .field_permission()
        .field_perm_by_org()
        .filter(&organization_id)
    {
        if !roles
            .iter()
            .any(|r| field_permission_applies_to_user(&p, user_identity, r.id))
        {
            continue;
        }
        // Snapshot surfaces read allowlists for UI/API column projection.
        if p.action != FieldPermissionAction::Read {
            hash_parts.push(format!(
                "fpw:{}:{}:{}",
                p.id,
                p.resource,
                p.allowed_fields.join(",")
            ));
            continue;
        }
        hash_parts.push(format!(
            "fp:{}:{}:{}",
            p.id,
            p.resource,
            p.allowed_fields.join(",")
        ));
        field_permissions.push(PolicyFieldPermission {
            resource: p.resource.clone(),
            fields: p.allowed_fields.clone(),
        });
    }

    let version_hash = fnv1a_hash(&hash_parts.iter().map(String::as_str).collect::<Vec<_>>());

    Ok(PolicySnapshot {
        id: 0,
        organization_id,
        user_identity,
        role_id: role.id,
        role_name: role.name.clone(),
        role_permissions,
        org_permission_grants,
        field_permissions,
        is_superuser: user.is_superuser,
        version_hash,
        refreshed_at: ctx.timestamp,
    })
}

pub(crate) fn upsert_policy_snapshot(
    ctx: &ReducerContext,
    snapshot: PolicySnapshot,
) -> Result<u64, String> {
    let organization_id = snapshot.organization_id;
    let user_identity = snapshot.user_identity;

    if let Some(existing) =
        ctx.db.policy_snapshot().iter().find(|row| {
            row.organization_id == organization_id && row.user_identity == user_identity
        })
    {
        let record_id = existing.id;
        ctx.db.policy_snapshot().id().update(PolicySnapshot {
            id: record_id,
            ..snapshot
        });
        Ok(record_id)
    } else {
        let row = ctx.db.policy_snapshot().insert(snapshot);
        Ok(row.id)
    }
}

fn collect_identities_for_role(
    ctx: &ReducerContext,
    organization_id: u64,
    role_id: u64,
) -> Vec<Identity> {
    let mut identities = Vec::new();
    for uo in
        ctx.db.user_organization().iter().filter(|uo| {
            uo.organization_id == organization_id && uo.role_id == role_id && uo.is_active
        })
    {
        identities.push(uo.user_identity);
    }
    for assignment in ctx
        .db
        .user_role_assignment()
        .role_assign_by_org()
        .filter(&organization_id)
        .filter(|a| a.role_id == role_id && a.is_active)
    {
        identities.push(assignment.user_identity);
    }
    identities.sort_by_key(|id| id.to_hex().to_string());
    identities.dedup();
    identities
}

pub(crate) fn touch_policy_snapshot_for_user(
    ctx: &ReducerContext,
    organization_id: u64,
    user_identity: Identity,
) {
    match build_policy_snapshot_row(ctx, organization_id, user_identity) {
        Ok(snapshot) => {
            let _ = upsert_policy_snapshot(ctx, snapshot);
        }
        Err(_) => {
            let ids: Vec<_> = ctx
                .db
                .policy_snapshot()
                .iter()
                .filter(|s| {
                    s.organization_id == organization_id && s.user_identity == user_identity
                })
                .map(|s| s.id)
                .collect();
            for id in ids {
                ctx.db.policy_snapshot().id().delete(id);
            }
        }
    }
}

pub(crate) fn touch_policy_snapshots_for_role(
    ctx: &ReducerContext,
    organization_id: u64,
    role_id: u64,
) {
    for identity in collect_identities_for_role(ctx, organization_id, role_id) {
        touch_policy_snapshot_for_user(ctx, organization_id, identity);
    }
}

pub(crate) fn touch_policy_snapshots_for_subject(
    ctx: &ReducerContext,
    organization_id: u64,
    subject: &PermissionSubject,
) {
    match subject {
        PermissionSubject::Role(role_id) => {
            touch_policy_snapshots_for_role(ctx, organization_id, *role_id);
        }
        PermissionSubject::User(user_identity) => {
            touch_policy_snapshot_for_user(ctx, organization_id, *user_identity);
        }
    }
}

fn permission_set_has(permissions: &[String], needle: &str) -> bool {
    let Some((resource, action)) = needle.rsplit_once(':') else {
        return false;
    };
    let resource = canonical_policy_resource(resource);
    lumiere_policy_core::allows_in_module(
        false,
        &canonical_permission_strings(permissions),
        &[],
        &resource,
        action,
        crate::helpers::permission_resource_module(&resource),
    )
}

pub(crate) fn validate_sod_for_permissions(
    ctx: &ReducerContext,
    organization_id: u64,
    permissions: &[String],
) -> Result<(), String> {
    validate_sod_with(
        ctx,
        organization_id,
        permissions.iter().any(|permission| permission == "*:*"),
        |needle| permission_set_has(permissions, needle),
    )
}

/// Validate the target member's proposed authority, including their scoped policy denies.
/// The administrator dispatching the edit never supplies the target's permission context.
pub(crate) fn validate_sod_for_effective_roles(
    ctx: &ReducerContext,
    organization_id: u64,
    user_identity: Identity,
    roles: &[Role],
) -> Result<(), String> {
    if roles
        .iter()
        .any(|role| role.organization_id != organization_id || !role.is_active)
    {
        return Err("Duty validation roles are inactive or outside the organization".into());
    }
    validate_sod_with(
        ctx,
        organization_id,
        roles.iter().any(|role| {
            role.permissions
                .iter()
                .any(|permission| permission == "*:*")
        }),
        |needle| {
            let Some((resource, action)) = needle.rsplit_once(':') else {
                return false;
            };
            crate::helpers::roles_allow_permission(
                ctx,
                organization_id,
                user_identity,
                roles,
                false,
                resource,
                action,
            )
        },
    )
}

fn validate_sod_with(
    ctx: &ReducerContext,
    organization_id: u64,
    explicit_global_admin: bool,
    mut holds_permission: impl FnMut(&str) -> bool,
) -> Result<(), String> {
    // Preserve the existing explicit global administrator exemption. A module
    // or resource wildcard does not grant that exemption.
    if explicit_global_admin {
        return Ok(());
    }
    for rule in ctx
        .db
        .sod_conflict_rule()
        .sod_by_org()
        .filter(&organization_id)
        .filter(|rule| rule.is_active)
    {
        if holds_permission(&rule.permission_a) && holds_permission(&rule.permission_b) {
            return Err(format!(
                "segregation of duties conflict: {} and {} cannot be held together",
                rule.permission_a, rule.permission_b
            ));
        }
    }
    Ok(())
}

pub(crate) fn caller_delegated_company_scope(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Option<u64> {
    ctx.db
        .delegated_admin_scope()
        .delegated_admin_by_user()
        .filter(&ctx.sender())
        .find(|s| s.organization_id == organization_id && s.is_active)
        .map(|s| s.company_id)
}

pub(crate) fn ensure_member_in_delegated_scope(
    ctx: &ReducerContext,
    org: u64,
    identity: Identity,
) -> Result<(), String> {
    if let Some(company) = caller_delegated_company_scope(ctx, org) {
        if !ctx
            .db
            .user_organization()
            .user_org_by_user()
            .filter(&identity)
            .any(|m| m.organization_id == org && m.company_id == Some(company))
        {
            return Err("Member is outside the delegated company scope".into());
        }
    }
    Ok(())
}

pub(crate) fn ensure_delegated_admin_may_assign_role(
    ctx: &ReducerContext,
    organization_id: u64,
    role: &Role,
) -> Result<(), String> {
    ensure_identity_may_assign_role(ctx, organization_id, ctx.sender(), role)?;
    let Some(scope_company_id) = caller_delegated_company_scope(ctx, organization_id) else {
        return Ok(());
    };

    if role.permissions.iter().any(|p| p == "*:*") {
        return Err("delegated administrators cannot assign organization owner roles".to_string());
    }

    if role.name == "owner" || role.is_system {
        return Err("delegated administrators cannot assign system or owner roles".to_string());
    }

    let _ = scope_company_id;
    Ok(())
}

fn policy_action(action: &PermissionAction) -> &'static str {
    match action {
        PermissionAction::Read => "read",
        PermissionAction::Write => "write",
        PermissionAction::Create => "create",
        PermissionAction::Delete => "delete",
        PermissionAction::All => "*",
    }
}

fn organization_has_admin(ctx: &ReducerContext, org: u64) -> bool {
    ctx.db
        .user_organization()
        .iter()
        .filter(|m| m.organization_id == org && m.is_active)
        .any(|m| {
            effective_roles(ctx, org, m.user_identity).is_ok_and(|roles| {
                crate::core::access_lifecycle::member_is_admin(ctx, org, m.user_identity, &roles)
            })
        })
}

pub(crate) fn ensure_identity_may_assign_role(
    ctx: &ReducerContext,
    organization_id: u64,
    actor: Identity,
    selected: &Role,
) -> Result<(), String> {
    let policies: Vec<_> = ctx
        .db
        .org_permission()
        .perm_by_org()
        .filter(&organization_id)
        .collect();
    let mut permissions = selected.permissions.clone();
    permissions.extend(policies.iter().filter_map(|p| {
        (p.subject == PermissionSubject::Role(selected.id) && p.effect == PermissionEffect::Allow)
            .then(|| format!("{}:{}", p.resource, policy_action(&p.action)))
    }));
    ensure_identity_may_grant_permissions(ctx, organization_id, actor, &permissions)
}

fn ensure_identity_may_grant_permissions(
    ctx: &ReducerContext,
    organization_id: u64,
    actor: Identity,
    permissions: &[String],
) -> Result<(), String> {
    if actor == ctx.sender() && crate::core::platform_operator::is_persistent_platform_operator(ctx)
    {
        return crate::helpers::check_global_operator_target(ctx, organization_id, "write");
    }
    let profile = find_user_profile_for_organization(ctx, actor, organization_id)
        .filter(|p| p.is_active)
        .ok_or("Administrator profile is inactive")?;
    if profile.is_superuser {
        return Ok(());
    }
    let roles = effective_roles(ctx, organization_id, actor)?;
    let base = &roles[0];
    let policies: Vec<_> = ctx
        .db
        .org_permission()
        .perm_by_org()
        .filter(&organization_id)
        .collect();

    for permission in permissions {
        let (resource, action) = permission
            .rsplit_once(':')
            .ok_or("Invalid role permission")?;
        if crate::helpers::resolve_permission(
            ctx,
            organization_id,
            actor,
            base.id,
            &base.name,
            &base.permissions,
            false,
            resource,
            action,
        ) != crate::helpers::PermissionResolution::Allow
        {
            return Err("Cannot grant permissions the administrator does not hold".into());
        }
    }
    // A wildcard must not hide narrower denies held by the assigning administrator.
    let canonical_permissions: Vec<_> = permissions
        .iter()
        .map(|p| {
            let (r, a) = p.rsplit_once(':').expect("validated permission");
            format!("{}:{a}", canonical_policy_resource(r))
        })
        .collect();
    for policy in policies.iter().filter(|p| {
        p.effect == PermissionEffect::Deny
            && match p.subject {
                PermissionSubject::Role(id) => roles.iter().any(|r| r.id == id),
                PermissionSubject::User(id) => id == actor,
            }
    }) {
        let resource = canonical_policy_resource(&policy.resource);
        let actions: Vec<_> = if policy.action == PermissionAction::All {
            permissions
                .iter()
                .filter_map(|p| p.rsplit_once(':').map(|(_, a)| a))
                .filter(|a| *a != "*")
                .chain(["read", "write", "create", "delete"])
                .collect()
        } else {
            vec![policy_action(&policy.action)]
        };
        if actions.iter().any(|action| {
            lumiere_policy_core::allows_in_module(
                false,
                &canonical_permissions,
                &[],
                &resource,
                action,
                crate::helpers::permission_resource_module(&resource),
            )
        }) {
            return Err("Cannot grant permissions denied to the administrator".into());
        }
    }
    Ok(())
}

pub(crate) fn ensure_delegated_admin_may_grant_permission(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Result<(), String> {
    if caller_delegated_company_scope(ctx, organization_id).is_some() {
        return Err("delegated administrators cannot grant org permissions".to_string());
    }
    Ok(())
}

/// Field-permission resources must exist in the canonical query resource registry
/// (`crates/stdb-auth/assets/resource_registry.json`), including aliases.
fn ensure_field_permission_resource_registered(resource: &str) -> Result<(), String> {
    if resource == "*" {
        return Ok(());
    }
    let registry: serde_json::Value = serde_json::from_str(include_str!(
        "../../../crates/stdb-auth/assets/resource_registry.json"
    ))
    .map_err(|e| format!("resource registry parse error: {e}"))?;
    let obj = registry
        .as_object()
        .ok_or_else(|| "resource registry must be a JSON object".to_string())?;
    if obj.contains_key(resource) {
        return Ok(());
    }
    for entry in obj.values() {
        if let Some(aliases) = entry.get("aliases").and_then(|a| a.as_array()) {
            if aliases.iter().any(|alias| alias.as_str() == Some(resource)) {
                return Ok(());
            }
        }
    }
    Err(format!(
        "Unknown field-permission resource '{resource}' — must be a registry key or alias"
    ))
}

/// When field write allowlists exist for the caller, changed fields must stay in the allow-list.
pub(crate) fn ensure_resource_fields_writable(
    ctx: &ReducerContext,
    organization_id: u64,
    user_identity: Identity,
    _role_id: u64,
    _role_name: &str,
    is_superuser: bool,
    resource: &str,
    changed_fields: &[String],
) -> Result<(), String> {
    if is_superuser || changed_fields.is_empty() {
        return Ok(());
    }

    let roles = effective_roles(ctx, organization_id, user_identity)?;
    let mut allowed: Option<Vec<String>> = None;
    for rule in ctx
        .db
        .field_permission()
        .field_perm_by_org()
        .filter(&organization_id)
    {
        if rule.action != FieldPermissionAction::Write {
            continue;
        }
        if !roles
            .iter()
            .any(|r| field_permission_applies_to_user(&rule, user_identity, r.id))
        {
            continue;
        }
        if !field_resource_matches(&rule.resource, resource) {
            continue;
        }
        allowed = Some(match allowed {
            None => rule.allowed_fields.clone(),
            Some(mut intersection) => {
                intersection.retain(|field| rule.allowed_fields.contains(field));
                intersection
            }
        });
    }

    let Some(allowed_fields) = allowed else {
        return Ok(());
    };

    for field in changed_fields {
        if !allowed_fields.iter().any(|f| f == field) {
            return Err(format!(
                "field '{field}' is not writable under column-level write policy"
            ));
        }
    }
    Ok(())
}

// ── Reducers ─────────────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn create_role(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateRoleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "role", "create")?;
    ensure_delegated_admin_may_grant_permission(ctx, organization_id)?;

    if params.parent_id.is_some() {
        return Err("Role inheritance (parent_id) is not yet implemented".to_string());
    }
    if params.name.trim().is_empty() {
        return Err("Role name cannot be empty".to_string());
    }
    if ctx
        .db
        .role()
        .role_by_org()
        .filter(&organization_id)
        .any(|r| r.name.trim().eq_ignore_ascii_case(params.name.trim()))
    {
        return Err("A role with this name already exists in the organization".into());
    }

    let row = ctx.db.role().insert(Role {
        id: 0,
        organization_id,
        name: params.name,
        description: params.description,
        parent_id: params.parent_id,
        permissions: params.permissions,
        // System-managed: user-created roles are never system roles
        is_system: false,
        is_active: params.is_active,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        metadata: params.metadata,
    });

    ensure_identity_may_assign_role(ctx, organization_id, ctx.sender(), &row)?;

    write_business_audit(
        ctx,
        organization_id,
        "create_role",
        AuditLogParams {
            company_id: None,
            table_name: "role",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "name": row.name,
                    "permissions": row.permissions,
                    "is_active": row.is_active,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "name".to_string(),
                "permissions".to_string(),
                "is_active".to_string(),
            ],
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_role(ctx, organization_id, row.id);

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_role(
    ctx: &ReducerContext,
    role_id: u64,
    params: UpdateRoleParams,
) -> Result<(), String> {
    let role = ctx.db.role().id().find(&role_id).ok_or("Role not found")?;

    if role.is_system {
        return Err("Cannot modify system roles".to_string());
    }

    let retiring = params.is_active == Some(false);
    check_permission(
        ctx,
        role.organization_id,
        "role",
        if retiring { "delete" } else { "write" },
    )?;
    if retiring
        && (params.name.is_some() || params.description.is_some() || params.permissions.is_some())
    {
        check_permission(ctx, role.organization_id, "role", "write")?;
    }

    let old_values = serde_json::json!({
        "name": &role.name,
        "description": &role.description,
        "permissions": &role.permissions,
        "is_active": role.is_active,
    })
    .to_string();
    let organization_id = role.organization_id;
    ensure_delegated_admin_may_grant_permission(ctx, organization_id)?;
    let changes_permissions =
        params.permissions.is_some() || (params.is_active == Some(true) && !role.is_active);

    let updated_name = params.name.unwrap_or_else(|| role.name.clone());
    if updated_name.trim().is_empty()
        || ctx
            .db
            .role()
            .role_by_org()
            .filter(&organization_id)
            .any(|r| r.id != role_id && r.name.trim().eq_ignore_ascii_case(updated_name.trim()))
    {
        return Err("Role name is empty or already in use".into());
    }
    let updated_description = params.description.or_else(|| role.description.clone());
    let updated_permissions = params
        .permissions
        .unwrap_or_else(|| role.permissions.clone());
    let updated_is_active = params.is_active.unwrap_or(role.is_active);
    let updated_metadata = params.metadata.or_else(|| role.metadata.clone());
    let candidate = Role {
        name: updated_name.clone(),
        description: updated_description.clone(),
        permissions: updated_permissions.clone(),
        is_active: updated_is_active,
        ..role.clone()
    };
    if changes_permissions {
        ensure_identity_may_assign_role(ctx, organization_id, ctx.sender(), &candidate)?;
    }
    let mut had_admin = false;
    let mut retains_admin = false;
    for membership in ctx
        .db
        .user_organization()
        .iter()
        .filter(|m| m.organization_id == organization_id && m.is_active)
    {
        let Ok(mut roles) = effective_roles(ctx, organization_id, membership.user_identity) else {
            continue;
        };
        had_admin |= crate::core::access_lifecycle::member_is_admin(
            ctx,
            organization_id,
            membership.user_identity,
            &roles,
        );
        for r in &mut roles {
            if r.id == role_id {
                *r = candidate.clone();
            }
        }
        roles.retain(|r| r.is_active);
        validate_sod_for_effective_roles(ctx, organization_id, membership.user_identity, &roles)?;
        retains_admin |= crate::core::access_lifecycle::member_is_admin(
            ctx,
            organization_id,
            membership.user_identity,
            &roles,
        );
    }
    if had_admin && !retains_admin {
        return Err("Cannot remove the last organization administrator".into());
    }
    if !updated_is_active && role.is_active {
        check_permission(ctx, organization_id, "role", "delete")?;
        if ctx
            .db
            .user_organization()
            .iter()
            .any(|m| m.organization_id == organization_id && m.is_active && m.role_id == role_id)
            || ctx.db.user_role_assignment().iter().any(|a| {
                a.organization_id == organization_id
                    && a.role_id == role_id
                    && a.is_active
                    && a.expires_at.is_none_or(|e| e > ctx.timestamp)
            })
        {
            return Err("Role is assigned; reassign its members before retiring it".into());
        }
    }
    let mut changed_fields = Vec::new();
    if updated_name != role.name {
        changed_fields.push("name".to_string());
    }
    if updated_description != role.description {
        changed_fields.push("description".to_string());
    }
    if updated_permissions != role.permissions {
        changed_fields.push("permissions".to_string());
    }
    if updated_is_active != role.is_active {
        changed_fields.push("is_active".to_string());
    }

    ctx.db.role().id().update(Role {
        name: updated_name.clone(),
        description: updated_description.clone(),
        permissions: updated_permissions.clone(),
        is_active: updated_is_active,
        updated_at: ctx.timestamp,
        metadata: updated_metadata,
        ..role
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_role",
        AuditLogParams {
            company_id: None,
            table_name: "role",
            record_id: role_id,
            action: "UPDATE",
            old_values: Some(old_values),
            new_values: Some(
                serde_json::json!({
                    "name": updated_name,
                    "description": updated_description,
                    "permissions": updated_permissions,
                    "is_active": updated_is_active,
                })
                .to_string(),
            ),
            changed_fields,
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_role(ctx, organization_id, role_id);

    Ok(())
}

#[spacetimedb::reducer]
pub fn grant_field_permission(
    ctx: &ReducerContext,
    organization_id: u64,
    params: GrantFieldPermissionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "field_permission", "create")?;
    ensure_delegated_admin_may_grant_permission(ctx, organization_id)?;

    if params.resource.is_empty() {
        return Err("resource cannot be empty".to_string());
    }
    ensure_field_permission_resource_registered(&params.resource)?;
    if params.allowed_fields.is_empty() {
        return Err("allowed_fields cannot be empty".to_string());
    }

    let role_id = match &params.subject {
        PermissionSubject::Role(rid) => Some(*rid),
        PermissionSubject::User(_) => None,
    };

    // Replace existing allowlist for the same subject/resource/action.
    let existing: Vec<u64> = ctx
        .db
        .field_permission()
        .field_perm_by_org()
        .filter(&organization_id)
        .filter(|row| {
            row.subject == params.subject
                && row.resource == params.resource
                && row.action == params.action
        })
        .map(|row| row.id)
        .collect();
    for id in existing {
        ctx.db.field_permission().id().delete(&id);
    }

    let row = ctx.db.field_permission().insert(FieldPermission {
        id: 0,
        organization_id,
        subject: params.subject.clone(),
        role_id,
        resource: params.resource.clone(),
        action: params.action.clone(),
        allowed_fields: params.allowed_fields.clone(),
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });

    write_business_audit(
        ctx,
        organization_id,
        "grant_field_permission",
        AuditLogParams {
            company_id: None,
            table_name: "field_permission",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "resource": params.resource,
                    "action": field_permission_action_label(&params.action),
                    "allowed_fields": params.allowed_fields,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "resource".to_string(),
                "action".to_string(),
                "allowed_fields".to_string(),
            ],
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_subject(ctx, organization_id, &params.subject);

    Ok(())
}

#[spacetimedb::reducer]
pub fn revoke_field_permission(
    ctx: &ReducerContext,
    organization_id: u64,
    permission_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "field_permission", "delete")?;

    let row = ctx
        .db
        .field_permission()
        .id()
        .find(&permission_id)
        .ok_or("Field permission not found")?;

    if row.organization_id != organization_id {
        return Err("Field permission does not belong to this organization".to_string());
    }

    let subject = row.subject.clone();
    let old_values = serde_json::json!({
        "resource": row.resource,
        "action": field_permission_action_label(&row.action),
        "allowed_fields": row.allowed_fields,
    })
    .to_string();

    ctx.db.field_permission().id().delete(&permission_id);

    write_business_audit(
        ctx,
        organization_id,
        "revoke_field_permission",
        AuditLogParams {
            company_id: None,
            table_name: "field_permission",
            record_id: permission_id,
            action: "DELETE",
            old_values: Some(old_values),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_subject(ctx, organization_id, &subject);

    Ok(())
}

fn require_skill_access_administrator(
    ctx: &ReducerContext,
    organization_id: u64,
) -> Result<(), String> {
    let caller = ctx.sender();
    let roles = effective_roles(ctx, organization_id, caller)?;
    if !crate::core::access_lifecycle::member_is_admin(ctx, organization_id, caller, &roles)
        || find_user_profile_for_organization(ctx, caller, organization_id)
            .is_none_or(|profile| !is_interactive_member_profile(&profile))
    {
        return Err("Organization administrator required to manage skill access".into());
    }
    check_permission(ctx, organization_id, "org_permission", "create")?;
    check_permission(ctx, organization_id, "org_permission", "delete")
}

fn is_interactive_member_profile(profile: &crate::core::users::UserProfile) -> bool {
    profile.is_active
        && !profile.metadata.as_deref().is_some_and(|metadata| {
            metadata.contains(lumiere_policy_core::PERSISTENT_PLATFORM_OPERATOR_METADATA_PREFIX)
        })
}

fn skill_access_denial_target(
    params: &GrantOrgPermissionParams,
) -> Result<Option<Identity>, String> {
    let Some(skill_key) = params.resource.strip_prefix(USER_SKILL_PERMISSION_PREFIX) else {
        return Ok(None);
    };
    match params.subject {
        PermissionSubject::User(identity)
            if is_builtin_skill(skill_key)
                && params.action == PermissionAction::All
                && params.effect == PermissionEffect::Deny =>
        {
            Ok(Some(identity))
        }
        _ => Err("Built-in skill access supports only per-user revocations".into()),
    }
}

#[spacetimedb::reducer]
pub fn grant_permission(
    ctx: &ReducerContext,
    organization_id: u64,
    params: GrantOrgPermissionParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "org_permission", "create")?;
    ensure_delegated_admin_may_grant_permission(ctx, organization_id)?;

    if params.resource.is_empty() {
        return Err("resource cannot be empty".to_string());
    }

    let skill_access_user = skill_access_denial_target(&params)?;
    if let Some(target) = skill_access_user {
        require_skill_access_administrator(ctx, organization_id)?;
        let active_memberships = ctx
            .db
            .user_organization()
            .user_org_by_user()
            .filter(&target)
            .filter(|row| row.organization_id == organization_id && row.is_active)
            .take(2)
            .count();
        if active_memberships != 1
            || find_user_profile_for_organization(ctx, target, organization_id)
                .is_none_or(|profile| !is_interactive_member_profile(&profile))
        {
            return Err("Skill access target must be an active organization user".into());
        }
        if ctx
            .db
            .org_permission()
            .perm_by_org()
            .filter(&organization_id)
            .any(|row| {
                row.resource == params.resource
                    && row.subject == params.subject
                    && row.action == params.action
                    && row.effect == params.effect
            })
        {
            return Ok(());
        }
    }

    match params.subject {
        PermissionSubject::Role(id) => {
            if !ctx
                .db
                .role()
                .id()
                .find(id)
                .is_some_and(|r| r.organization_id == organization_id && r.is_active)
            {
                return Err("Permission role is inactive or outside the organization".into());
            }
        }
        PermissionSubject::User(id) => {
            if !ctx
                .db
                .user_organization()
                .user_org_by_user()
                .filter(&id)
                .any(|m| m.organization_id == organization_id)
            {
                return Err("Permission user is outside the organization".into());
            }
        }
    }
    if params.effect == PermissionEffect::Allow {
        ensure_identity_may_grant_permissions(
            ctx,
            organization_id,
            ctx.sender(),
            &[format!(
                "{}:{}",
                params.resource,
                policy_action(&params.action)
            )],
        )?;
    }
    let had_admin = organization_has_admin(ctx, organization_id);

    let role_id = match &params.subject {
        PermissionSubject::Role(rid) => Some(*rid),
        PermissionSubject::User(_) => None,
    };

    let row = ctx.db.org_permission().insert(OrgPermission {
        id: 0,
        organization_id,
        subject: params.subject.clone(),
        role_id,
        resource: params.resource.clone(),
        action: params.action.clone(),
        effect: params.effect.clone(),
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });

    if had_admin && !organization_has_admin(ctx, organization_id) {
        return Err("Cannot remove the last organization administrator".into());
    }

    let mut new_values = serde_json::json!({
        "resource": params.resource,
        "action": format!("{:?}", params.action),
        "effect": format!("{:?}", params.effect),
    });
    if let Some(identity) = skill_access_user {
        new_values["skill_access_user"] = identity.to_hex().to_string().into();
    }
    write_business_audit(
        ctx,
        organization_id,
        "grant_permission",
        AuditLogParams {
            company_id: None,
            table_name: "org_permission",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(new_values.to_string()),
            changed_fields: vec![
                "resource".to_string(),
                "action".to_string(),
                "effect".to_string(),
            ],
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_subject(ctx, organization_id, &params.subject);

    Ok(())
}

#[spacetimedb::reducer]
pub fn revoke_permission(
    ctx: &ReducerContext,
    organization_id: u64,
    permission_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "org_permission", "delete")?;

    let row = ctx
        .db
        .org_permission()
        .id()
        .find(&permission_id)
        .ok_or("Permission not found")?;

    if row.organization_id != organization_id {
        return Err("Permission does not belong to this organization".to_string());
    }

    let subject = row.subject.clone();
    let mut old_values = serde_json::json!({
        "resource": row.resource,
        "action": format!("{:?}", row.action),
        "effect": format!("{:?}", row.effect),
    });

    ensure_delegated_admin_may_grant_permission(ctx, organization_id)?;
    if row.resource.starts_with(USER_SKILL_PERMISSION_PREFIX) {
        require_skill_access_administrator(ctx, organization_id)?;
        if let PermissionSubject::User(identity) = &subject {
            old_values["skill_access_user"] = identity.to_hex().to_string().into();
        }
    }
    let had_admin = organization_has_admin(ctx, organization_id);
    ctx.db.org_permission().id().delete(&permission_id);

    if had_admin && !organization_has_admin(ctx, organization_id) {
        return Err("Cannot remove the last organization administrator".into());
    }

    write_business_audit(
        ctx,
        organization_id,
        "revoke_permission",
        AuditLogParams {
            company_id: None,
            table_name: "org_permission",
            record_id: permission_id,
            action: "DELETE",
            old_values: Some(old_values.to_string()),
            new_values: None,
            changed_fields: vec![],
            metadata: None,
        },
    )?;

    touch_policy_snapshots_for_subject(ctx, organization_id, &subject);

    Ok(())
}

#[spacetimedb::reducer]
pub fn create_sod_conflict_rule(
    ctx: &ReducerContext,
    organization_id: u64,
    params: CreateSodConflictRuleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "role", "create")?;

    if params.permission_a.is_empty() || params.permission_b.is_empty() {
        return Err("Both permission_a and permission_b are required".to_string());
    }
    if params.permission_a == params.permission_b {
        return Err("SoD rule permissions must differ".to_string());
    }

    let row = ctx.db.sod_conflict_rule().insert(SodConflictRule {
        id: 0,
        organization_id,
        permission_a: params.permission_a.clone(),
        permission_b: params.permission_b.clone(),
        description: params.description.clone(),
        is_active: params.is_active,
        created_at: ctx.timestamp,
        metadata: params.metadata.clone(),
    });

    write_business_audit(
        ctx,
        organization_id,
        "create_sod_conflict_rule",
        AuditLogParams {
            company_id: None,
            table_name: "sod_conflict_rule",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "permission_a": params.permission_a,
                    "permission_b": params.permission_b,
                    "is_active": params.is_active,
                })
                .to_string(),
            ),
            changed_fields: vec!["permission_a".to_string(), "permission_b".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn update_sod_conflict_rule(
    ctx: &ReducerContext,
    organization_id: u64,
    rule_id: u64,
    params: UpdateSodConflictRuleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "role", "update")?;

    let rule = ctx
        .db
        .sod_conflict_rule()
        .id()
        .find(&rule_id)
        .ok_or("SoD conflict rule not found")?;

    if rule.organization_id != organization_id {
        return Err("SoD conflict rule does not belong to this organization".to_string());
    }

    let permission_a = params
        .permission_a
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(rule.permission_a.clone());
    let permission_b = params
        .permission_b
        .as_ref()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(rule.permission_b.clone());

    if permission_a == permission_b {
        return Err("SoD rule permissions must differ".to_string());
    }

    let old_values = serde_json::json!({
        "permission_a": rule.permission_a,
        "permission_b": rule.permission_b,
        "is_active": rule.is_active,
    })
    .to_string();

    let mut changed_fields = Vec::new();
    if params.permission_a.is_some() {
        changed_fields.push("permission_a".to_string());
    }
    if params.permission_b.is_some() {
        changed_fields.push("permission_b".to_string());
    }
    if params.description.is_some() {
        changed_fields.push("description".to_string());
    }
    if params.is_active.is_some() {
        changed_fields.push("is_active".to_string());
    }
    if params.metadata.is_some() {
        changed_fields.push("metadata".to_string());
    }

    ctx.db.sod_conflict_rule().id().update(SodConflictRule {
        permission_a: permission_a.clone(),
        permission_b: permission_b.clone(),
        description: params.description.or(rule.description),
        is_active: params.is_active.unwrap_or(rule.is_active),
        metadata: params.metadata.or(rule.metadata),
        ..rule
    });

    write_business_audit(
        ctx,
        organization_id,
        "update_sod_conflict_rule",
        AuditLogParams {
            company_id: None,
            table_name: "sod_conflict_rule",
            record_id: rule_id,
            action: if params.is_active == Some(false) {
                "SET_ACTIVE"
            } else {
                "UPDATE"
            },
            old_values: Some(old_values),
            new_values: Some(
                serde_json::json!({
                    "permission_a": permission_a,
                    "permission_b": permission_b,
                    "is_active": params.is_active.unwrap_or(rule.is_active),
                })
                .to_string(),
            ),
            changed_fields,
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn grant_delegated_admin_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    company_id: u64,
    params: GrantDelegatedAdminScopeParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "user_role_assignment", "create")?;
    crate::core::organization::require_company_in_organization(ctx, organization_id, company_id)?;

    if caller_delegated_company_scope(ctx, organization_id).is_some() {
        return Err("delegated administrators cannot grant delegated admin scope".to_string());
    }

    let existing = ctx
        .db
        .delegated_admin_scope()
        .delegated_admin_by_user()
        .filter(&params.user_identity)
        .find(|s| {
            s.organization_id == organization_id && s.company_id == company_id && s.is_active
        });

    if existing.is_some() {
        return Err("User already has delegated admin scope for this company".to_string());
    }

    let row = ctx.db.delegated_admin_scope().insert(DelegatedAdminScope {
        id: 0,
        organization_id,
        company_id,
        user_identity: params.user_identity,
        granted_by: ctx.sender(),
        granted_at: ctx.timestamp,
        is_active: true,
        metadata: params.metadata.clone(),
    });

    write_business_audit(
        ctx,
        organization_id,
        "grant_delegated_admin_scope",
        AuditLogParams {
            company_id: Some(company_id),
            table_name: "delegated_admin_scope",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "user_identity": params.user_identity.to_hex().to_string(),
                    "company_id": company_id,
                })
                .to_string(),
            ),
            changed_fields: vec!["user_identity".to_string(), "company_id".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn revoke_delegated_admin_scope(
    ctx: &ReducerContext,
    organization_id: u64,
    scope_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "user_role_assignment", "delete")?;

    let scope = ctx
        .db
        .delegated_admin_scope()
        .id()
        .find(&scope_id)
        .ok_or("Delegated admin scope not found")?;

    if scope.organization_id != organization_id {
        return Err("Delegated admin scope does not belong to this organization".to_string());
    }

    if !scope.is_active {
        return Err("Delegated admin scope is already inactive".to_string());
    }

    let old_values = serde_json::json!({
        "user_identity": scope.user_identity.to_hex().to_string(),
        "company_id": scope.company_id,
        "is_active": scope.is_active,
    })
    .to_string();

    ctx.db
        .delegated_admin_scope()
        .id()
        .update(DelegatedAdminScope {
            is_active: false,
            ..scope
        });

    write_business_audit(
        ctx,
        organization_id,
        "revoke_delegated_admin_scope",
        AuditLogParams {
            company_id: Some(scope.company_id),
            table_name: "delegated_admin_scope",
            record_id: scope_id,
            action: "UPDATE",
            old_values: Some(old_values),
            new_values: Some(
                serde_json::json!({
                    "user_identity": scope.user_identity.to_hex().to_string(),
                    "company_id": scope.company_id,
                    "is_active": false,
                })
                .to_string(),
            ),
            changed_fields: vec!["is_active".to_string()],
            metadata: None,
        },
    )?;

    Ok(())
}

#[spacetimedb::reducer]
pub fn assign_role(
    ctx: &ReducerContext,
    user_identity: Identity,
    role_id: u64,
    organization_id: u64,
    params: AssignRoleParams,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "user_role_assignment", "create")?;
    ensure_member_in_delegated_scope(ctx, organization_id, user_identity)?;

    let role = ctx.db.role().id().find(&role_id).ok_or("Role not found")?;

    if role.organization_id != organization_id || !role.is_active {
        return Err("Role does not belong to this organization".to_string());
    }

    ensure_delegated_admin_may_assign_role(ctx, organization_id, &role)?;

    if params.expires_at_micros.is_some_and(|expiry| {
        expiry > i64::MAX as u64 || expiry <= ctx.timestamp.to_micros_since_unix_epoch() as u64
    }) {
        return Err("Role expiry must be in the future".into());
    }

    let mut proposed_roles = effective_roles(ctx, organization_id, user_identity)?;
    if !proposed_roles.iter().any(|assigned| assigned.id == role_id) {
        proposed_roles.push(role.clone());
    }
    validate_sod_for_effective_roles(ctx, organization_id, user_identity, &proposed_roles)?;

    let already_assigned = ctx.db.user_role_assignment().iter().any(|a| {
        a.user_identity == user_identity
            && a.role_id == role_id
            && a.organization_id == organization_id
            && a.is_active
            && a.expires_at.is_none_or(|expiry| expiry > ctx.timestamp)
    });

    if already_assigned {
        return Err("User already has this role in this organization".to_string());
    }

    let expires_at = params
        .expires_at_micros
        .map(|m| Timestamp::from_micros_since_unix_epoch(m as i64));

    let row = ctx.db.user_role_assignment().insert(UserRoleAssignment {
        id: 0,
        user_identity,
        role_id,
        organization_id,
        assigned_by: ctx.sender(),
        assigned_at: ctx.timestamp,
        expires_at,
        // System-managed: always active when assigned
        is_active: true,
        metadata: params.metadata,
    });

    write_business_audit(
        ctx,
        organization_id,
        "assign_role",
        AuditLogParams {
            company_id: None,
            table_name: "user_role_assignment",
            record_id: row.id,
            action: "CREATE",
            old_values: None,
            new_values: Some(
                serde_json::json!({
                    "user_identity": user_identity.to_hex().to_string(),
                    "role_id": role_id,
                    "is_active": row.is_active,
                })
                .to_string(),
            ),
            changed_fields: vec![
                "user_identity".to_string(),
                "role_id".to_string(),
                "is_active".to_string(),
            ],
            metadata: None,
        },
    )?;

    touch_policy_snapshot_for_user(ctx, organization_id, user_identity);

    Ok(())
}

#[spacetimedb::reducer]
pub fn revoke_role(
    ctx: &ReducerContext,
    organization_id: u64,
    assignment_id: u64,
) -> Result<(), String> {
    check_permission(ctx, organization_id, "user_role_assignment", "delete")?;

    let assignment = ctx
        .db
        .user_role_assignment()
        .id()
        .find(&assignment_id)
        .ok_or("Role assignment not found")?;

    if assignment.organization_id != organization_id {
        return Err("Role assignment does not belong to this organization".to_string());
    }
    ensure_member_in_delegated_scope(ctx, organization_id, assignment.user_identity)?;
    if !assignment.is_active {
        return Err("Role assignment is already revoked".to_string());
    }

    let before = effective_roles(ctx, organization_id, assignment.user_identity)?;
    let membership = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(&assignment.user_identity)
        .find(|m| m.organization_id == organization_id && m.is_active)
        .ok_or("Membership missing")?;
    let after: Vec<_> = before
        .iter()
        .filter(|r| r.id != assignment.role_id || r.id == membership.role_id)
        .cloned()
        .collect();
    if crate::core::access_lifecycle::member_is_admin(
        ctx,
        organization_id,
        assignment.user_identity,
        &before,
    ) && !crate::core::access_lifecycle::member_is_admin(
        ctx,
        organization_id,
        assignment.user_identity,
        &after,
    ) {
        crate::core::access_lifecycle::ensure_another_admin(
            ctx,
            organization_id,
            assignment.user_identity,
        )?;
    }
    let old_values = serde_json::json!({
        "user_identity": assignment.user_identity.to_hex().to_string(),
        "role_id": assignment.role_id,
        "is_active": assignment.is_active,
    })
    .to_string();

    let user_identity = assignment.user_identity;
    let role_id = assignment.role_id;

    ctx.db
        .user_role_assignment()
        .id()
        .update(UserRoleAssignment {
            is_active: false,
            ..assignment
        });

    write_business_audit(
        ctx,
        organization_id,
        "revoke_role",
        AuditLogParams {
            company_id: None,
            table_name: "user_role_assignment",
            record_id: assignment_id,
            action: "UPDATE",
            old_values: Some(old_values),
            new_values: Some(
                serde_json::json!({
                    "user_identity": user_identity.to_hex().to_string(),
                    "role_id": role_id,
                    "is_active": false,
                })
                .to_string(),
            ),
            changed_fields: vec!["is_active".to_string()],
            metadata: None,
        },
    )?;

    touch_policy_snapshot_for_user(ctx, organization_id, user_identity);

    Ok(())
}

/// Rebuild and cache the unified permission snapshot for the caller in an organization.
#[spacetimedb::reducer]
pub fn refresh_policy_snapshot(ctx: &ReducerContext, organization_id: u64) -> Result<(), String> {
    let snapshot = build_policy_snapshot_row(ctx, organization_id, ctx.sender())?;
    upsert_policy_snapshot(ctx, snapshot)?;
    Ok(())
}

/// Seed / bootstrap: insert a typed permission row without `check_permission`.
pub(crate) fn seed_insert_org_permission(
    ctx: &ReducerContext,
    organization_id: u64,
    subject: PermissionSubject,
    resource: String,
    action: PermissionAction,
    effect: PermissionEffect,
) {
    let role_id = match &subject {
        PermissionSubject::Role(rid) => Some(*rid),
        PermissionSubject::User(_) => None,
    };
    ctx.db.org_permission().insert(OrgPermission {
        id: 0,
        organization_id,
        subject,
        role_id,
        resource,
        action,
        effect,
        created_by: ctx.sender(),
        created_at: ctx.timestamp,
    });
}
