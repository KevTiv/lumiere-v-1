import type { FieldAccessContext } from "@lumiere/stdb/server"
import {
  matchingPermissionRule,
  permissionStringsToPolicyRules,
} from "@lumiere/ui/lib/rbac-defaults"
import type { Action, PolicyRule, Resource } from "@lumiere/ui/lib/rbac-types"

export interface SessionPermissionAuthority {
  identityHex: string
  organizationId: number | undefined
  fieldAccess?: FieldAccessContext
}

const identity = (value: string) =>
  value.trim().replace(/^0x/i, "").toLowerCase()

/** Session API and browser RBAC receive the same effective grants. */
export function sessionOverrides(access: FieldAccessContext, actor: string): PolicyRule[] {
  return (access.orgPermissions ?? []).map((rule, index) => ({
    id: `effective-grant-${index}`,
    subject: actor,
    resource: rule.resource,
    action: (rule.action === "all" ? "*" : rule.action) as PolicyRule["action"],
    effect: rule.allow ? "allow" : "deny",
  }))
}

/** Bind policy data to the same verified actor and organization on either side of the session API. */
export function sessionFieldAccess(authority: SessionPermissionAuthority) {
  const { fieldAccess, identityHex, organizationId } = authority
  if (!fieldAccess || !organizationId || organizationId <= 0 || !Number.isSafeInteger(organizationId) ||
      fieldAccess.organizationId !== organizationId || !identityHex || !fieldAccess.identityHex) return undefined
  const actor = identity(identityHex)
  return actor && actor !== "unknown" && actor === identity(fieldAccess.identityHex) ? fieldAccess : undefined
}

/** Build once per verified session snapshot. Never cache across requests. */
export function sessionPermissionCheck(authority: SessionPermissionAuthority) {
  const access = sessionFieldAccess(authority)
  if (!access) return () => false
  if (access.isSuperuser) return () => true

  const rules = [
    ...permissionStringsToPolicyRules(authority.identityHex, access.rolePermissions),
    ...sessionOverrides(access, authority.identityHex),
  ]
  return (resource: Resource, action: Action) =>
    matchingPermissionRule(rules, resource, action)?.effect === "allow"
}

export function sessionAllowsPermission(
  authority: SessionPermissionAuthority,
  resource: Resource,
  action: Action,
): boolean {
  return sessionPermissionCheck(authority)(resource, action)
}
