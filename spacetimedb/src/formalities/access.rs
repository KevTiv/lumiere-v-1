use super::*;
use crate::core::{
    organization::default_company_id_for_organization,
    permissions::{
        canonical_policy_resource, effective_roles, field_permission, FieldPermissionAction,
        PermissionSubject,
    },
    users::{find_user_profile_for_organization, user_organization},
};
use crate::helpers::{check_permission, roles_allow_permission};
use lumiere_policy_core::formalities::{Actor, Proof, Scope};

pub(super) const HIDDEN: &str = "Formality unavailable";

// Evaluate current membership for both the sender and proposed assignees.
// A role on a different company or an expired assignment cannot participate.
pub(super) fn participant(
    ctx: &ReducerContext,
    scope: Scope,
    actor: Actor,
    action: &str,
) -> Result<(), String> {
    let identity = Identity::from_be_byte_array(actor);
    let org = scope.organization_id;
    let profile = find_user_profile_for_organization(ctx, identity, org)
        .filter(|p| p.is_active)
        .ok_or(HIDDEN)?;
    let roles = effective_roles(ctx, org, identity).map_err(|_| HIDDEN)?;
    let mut memberships = ctx
        .db
        .user_organization()
        .user_org_by_user()
        .filter(identity)
        .filter(|m| m.organization_id == org && m.is_active);
    let member = memberships.next().ok_or(HIDDEN)?;
    let wide = roles
        .iter()
        .any(|r| r.permissions.iter().any(|p| p == "*:*"));
    if memberships.next().is_some()
        || (!wide
            && member
                .company_id
                .or_else(|| default_company_id_for_organization(ctx, org).ok())
                != Some(scope.company_id))
    {
        return Err(HIDDEN.into());
    }
    for op in ["read", action] {
        if !roles_allow_permission(
            ctx,
            org,
            identity,
            &roles,
            profile.is_superuser,
            "formal_occurrence",
            op,
        ) {
            return Err(HIDDEN.into());
        }
    }
    Ok(())
}

pub(super) fn fields(
    ctx: &ReducerContext,
    org: u64,
    resource: &str,
    action: FieldPermissionAction,
    required: &[&str],
) -> Result<(), String> {
    let roles = effective_roles(ctx, org, ctx.sender())?;
    for rule in ctx.db.field_permission().field_perm_by_org().filter(org) {
        if rule.action != action
            || (rule.resource != "*" && canonical_policy_resource(&rule.resource) != resource)
        {
            continue;
        }
        let applies = match rule.subject {
            PermissionSubject::User(id) => id == ctx.sender(),
            PermissionSubject::Role(id) => roles.iter().any(|r| r.id == id),
        };
        if applies
            && required
                .iter()
                .any(|f| !rule.allowed_fields.iter().any(|allowed| allowed == f))
        {
            return Err(HIDDEN.into());
        }
    }
    Ok(())
}

// The owner grants only the assigned independent reviewer a review copy.
// Reuse the same parent, folder, version, discard and managed-object policy
// as payment reviews. No caller-supplied checksum or URL is trusted.
pub(super) fn proof(
    ctx: &ReducerContext,
    scope: Scope,
    owner: Actor,
    document_id: u64,
    version_id: u64,
) -> Result<Proof, String> {
    let org = scope.organization_id;
    for (resource, columns) in [
        (
            "document",
            &["id", "company_id", "owner_id", "url", "checksum"][..],
        ),
        (
            "document_version",
            &[
                "id",
                "document_id",
                "url",
                "checksum",
                "file_name",
                "version_number",
                "created_by",
            ][..],
        ),
    ] {
        check_permission(ctx, org, resource, "read").map_err(|_| HIDDEN)?;
        fields(ctx, org, resource, FieldPermissionAction::Read, columns)?;
    }
    participant(ctx, scope, owner, "write")?;
    let owner = Identity::from_be_byte_array(owner);
    let roles = effective_roles(ctx, org, owner)?;
    let profile = find_user_profile_for_organization(ctx, owner, org).ok_or(HIDDEN)?;
    for resource in ["document", "document_version"] {
        if !roles_allow_permission(
            ctx,
            org,
            owner,
            &roles,
            profile.is_superuser,
            resource,
            "read",
        ) {
            return Err(HIDDEN.into());
        }
    }
    let pins =
        crate::documents::payment_evidence::pins(ctx, org, scope.company_id, owner, &[document_id])
            .map_err(|_| HIDDEN)?;
    let pin = pins.first().ok_or(HIDDEN)?;
    if pin["versionId"] != version_id.to_string() {
        return Err(HIDDEN.into());
    }
    let mut sha256 = [0; 32];
    hex::decode_to_slice(pin["checksum"].as_str().ok_or(HIDDEN)?, &mut sha256)
        .map_err(|_| HIDDEN)?;
    Ok(Proof {
        scope,
        document_id,
        version_id,
        sha256,
    })
}
