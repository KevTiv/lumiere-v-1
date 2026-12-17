import type { Action, Resource } from "./rbac-types"

const KNOWN_ACTIONS = new Set<Action>([
  "read",
  "create",
  "update",
  "delete",
  "manage",
  "write",
  "admin",
  "approve",
  "post",
  "reconcile",
  "reverse",
  "cancel",
  "validate",
  "confirm",
  "close",
])

/** Parse backend permission strings such as `*:*`, `module:inventory:read`, `admin:roles:update`. */
export function parsePermissionString(
  permission: string,
): { resource: Resource | "*"; action: Action | "*" } | null {
  const trimmed = permission.trim()
  if (!trimmed) return null

  if (trimmed === "*:*") {
    return { resource: "*", action: "*" }
  }

  const colon = trimmed.lastIndexOf(":")
  if (colon <= 0) return null

  const resourcePart = trimmed.slice(0, colon)
  const actionPart = trimmed.slice(colon + 1)

  if (!resourcePart || !actionPart) return null

  const resource: Resource | "*" =
    resourcePart === "*" ? "*" : (resourcePart as Resource)

  const action: Action | "*" =
    actionPart === "*"
      ? "*"
      : KNOWN_ACTIONS.has(actionPart as Action)
        ? (actionPart as Action)
        : (actionPart as Action)

  return { resource, action }
}

/** Whether a stored rule action satisfies a requested UI action. */
export function actionsMatch(ruleAction: Action | "*", requested: Action): boolean {
  if (String(ruleAction) === "view") return String(requested) === "read" || String(requested) === "view"
  if (ruleAction === "read" && String(requested) === "view") return true
  if (ruleAction === "*") return true
  if (ruleAction === requested) return true
  // `admin` is a server-enforced capability. A broad UI `manage` policy must
  // not silently grant it; only an exact or wildcard rule can do that.
  if (ruleAction === "manage" && requested !== "admin") return true
  if (ruleAction === "write" && requested === "update") {
    return true
  }
  if (ruleAction === "update" && requested === "write") return true
  return false
}

/** Whether a stored rule resource satisfies a requested UI resource. */
export function resourcesMatch(ruleResource: Resource | "*", requested: Resource): boolean {
  if (ruleResource === "*") return true
  const canonical = (resource: string) => ({
    "admin:users": "user_organization",
    "admin:roles": "role",
    "admin:permissions": "org_permission",
    "admin:audit-log": "audit_log",
    "admin:organization": "organization",
  }[resource] ?? resource).replace(/-/g, "_")
  return canonical(ruleResource) === canonical(requested)
}
