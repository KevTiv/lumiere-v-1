import type {
  Role,
  User,
  PolicyRule,
  ResourceGroup,
  SettingsSection,
  DashboardViewPermission,
  BackendRoleRow,
  Resource,
  Action,
  Effect,
} from "./rbac-types"

// ── Backend bridge ───────────────────────────────────────────────────────────

export const ADMIN_ROLE_NAMES = ["admin", "owner", "administrator"] as const

export const ROLE_COLORS = ["blue", "green", "orange", "red", "purple", "teal"] as const

const KNOWN_ACTIONS = new Set<Action>([
  "read",
  "create",
  "update",
  "delete",
  "manage",
  "write",
  "admin",
  "approve",
  "reject",
  "complete",
  "post",
  "reconcile",
  "reverse",
  "cancel",
  "validate",
  "confirm",
  "close",
  "execute",
  "send",
])

function readBool(row: BackendRoleRow, camel: "isSystem" | "isActive"): boolean {
  const snake = camel === "isSystem" ? "is_system" : "is_active"
  const camelVal = row[camel]
  const snakeVal = row[snake as keyof BackendRoleRow]
  if (typeof camelVal === "boolean") return camelVal
  if (typeof snakeVal === "boolean") return snakeVal
  return false
}

function readTimestamp(
  row: BackendRoleRow,
  camel: "createdAt" | "updatedAt",
): string {
  const snake = camel === "createdAt" ? "created_at" : "updated_at"
  const raw = row[camel] ?? row[snake as keyof BackendRoleRow]
  if (typeof raw === "string" && raw.length > 0) return raw
  if (typeof raw === "number") return new Date(raw / 1000).toISOString()
  if (raw && typeof raw === "object" && "microsSinceUnixEpoch" in raw) {
    const micros = Number(raw.microsSinceUnixEpoch)
    if (Number.isFinite(micros)) return new Date(micros / 1000).toISOString()
  }
  return new Date().toISOString()
}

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

export function permissionStringsToPolicyRules(
  roleId: string,
  permissions: readonly string[],
): PolicyRule[] {
  const rules: PolicyRule[] = []

  permissions.forEach((permission, index) => {
    const parsed = parsePermissionString(permission)
    if (!parsed) return

    rules.push({
      id: `${roleId}-perm-${index}`,
      subject: roleId,
      resource: parsed.resource,
      action: parsed.action,
      effect: "allow",
    })
  })

  return rules
}

/** SpacetimeDB `org_permission` row (camelCase or snake_case from BFF). */
export interface BackendOrgPermissionRow {
  id?: bigint | number | string
  organizationId?: bigint | number
  organization_id?: bigint | number
  roleId?: bigint | number | null
  role_id?: bigint | number | null
  resource?: string
  subject?: unknown
  action?: unknown
  effect?: unknown
}

function readOrgPermissionEnumTag(value: unknown): string | null {
  if (value == null) return null
  if (typeof value === "string") return value
  if (typeof value !== "object") return null
  const record = value as Record<string, unknown>
  if (typeof record.tag === "string") return record.tag
  const keys = Object.keys(record)
  if (keys.length === 1) return keys[0] ?? null
  return null
}

function orgPermissionActionToUiAction(action: unknown): Action | "*" | null {
  const tag = readOrgPermissionEnumTag(action)?.toLowerCase()
  if (tag === "read" || tag === "write" || tag === "create" || tag === "delete") return tag
  return tag === "all" ? "*" : null
}

function orgPermissionSubjectToPolicySubject(
  subject: unknown,
  roleId: bigint | number | null | undefined,
): string | null {
  const tag = readOrgPermissionEnumTag(subject)?.toLowerCase()
  const record = subject && typeof subject === "object" ? subject as Record<string, unknown> : {}
  if (tag === "role") {
    const numeric = record.Role ?? record.role ?? record.value ?? roleId
    return numeric != null && /^\d+$/.test(String(numeric)) ? String(numeric) : null
  }
  if (tag !== "user") return null
  const raw = record.User ?? record.user ?? record.value
  const value = typeof raw === "object" && raw !== null
    ? (raw as { toHexString?: () => string }).toHexString?.() ?? (raw as { __identity__?: unknown }).__identity__
    : raw
  return typeof value === "string" && value ? value.replace(/^0x/i, "").toLowerCase() : null
}

export function mapOrgPermissionRowsToPolicyRules(
  rows: readonly BackendOrgPermissionRow[],
): PolicyRule[] {
  const rules: PolicyRule[] = []

  rows.forEach((row, index) => {
    const resource = String(row.resource ?? "").trim()
    if (!resource) return

    const roleId = row.roleId ?? row.role_id ?? null
    const subject = orgPermissionSubjectToPolicySubject(row.subject, roleId)
    if (!subject) return

    const effectTag = readOrgPermissionEnumTag(row.effect)?.toLowerCase()
    const action = orgPermissionActionToUiAction(row.action)
    if (!action || (effectTag !== "allow" && effectTag !== "deny")) return
    const effect: Effect = effectTag
    const rowId = row.id ?? index

    rules.push({
      id: `org-perm-${rowId}`,
      subject,
      resource: resource as Resource | "*",
      action,
      effect,
    })
  })

  return rules
}

export function mapBackendRoleToRole(row: BackendRoleRow, index = 0): Role | null {
  const id = row.id
  if (id === undefined || id === null || id === "") return null

  const roleId = String(id)
  const permissions = Array.isArray(row.permissions)
    ? row.permissions
    : []
  const isActive = readBool(row, "isActive")
  let color = ROLE_COLORS[index % ROLE_COLORS.length]
  if (row.metadata) {
    try {
      const saved = JSON.parse(row.metadata) as { color?: unknown }
      if (ROLE_COLORS.includes(saved.color as typeof color)) color = saved.color as typeof color
    } catch { /* Invalid display metadata does not affect access. */ }
  }

  return {
    id: roleId,
    name: String(row.name ?? ""),
    description: String(row.description ?? ""),
    isSystem: readBool(row, "isSystem"),
    isActive,
    color,
    permissions: isActive ? permissionStringsToPolicyRules(roleId, permissions) : [],
    createdAt: readTimestamp(row, "createdAt"),
    updatedAt: readTimestamp(row, "updatedAt"),
  }
}

export function mapBackendRolesToRoles(rows: readonly BackendRoleRow[]): Role[] {
  return rows
    .map((row, index) => mapBackendRoleToRole(row, index))
    .filter((role): role is Role => role != null)
}

export function isAdminRoleName(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return (ADMIN_ROLE_NAMES as readonly string[]).includes(normalized)
}

export function roleHasWildcardPermission(role: Role): boolean {
  return role.permissions.some(
    (rule) => rule.effect === "allow" && rule.resource === "*" && rule.action === "*",
  )
}

export function buildRbacUserFromServer(
  roles: readonly Role[],
  serverRoleIds: readonly (number | string)[] | undefined,
  serverIdentity: string | undefined,
): User | null {
  if (!serverIdentity || serverIdentity === "unknown") return null

  const roleIds = new Set((serverRoleIds ?? []).map(String))
  const assignedRoleIds = roles
    .filter((role) => roleIds.has(role.id))
    .map((role) => role.id)

  return {
    id: serverIdentity,
    email: "",
    name: "",
    roles: assignedRoleIds,
    status: "active",
    department: "",
    lastLogin: new Date().toISOString(),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

/** Shared by browser RBAC and server presentation preflights. Denials win,
 * then the most specific match. Preserve declaration order for equal rules. */
export function matchingPermissionRule<T extends Pick<PolicyRule, "resource" | "action" | "effect">>(
  rules: readonly T[], resource: Resource, action: Action,
): T | undefined {
  let best: T | undefined
  let bestScore = -1
  for (const rule of rules) {
    if (!resourcesMatch(rule.resource, resource) || !actionsMatch(rule.action, action)) continue
    const score = (rule.effect === "deny" ? 4 : 0) +
      Number(rule.resource !== "*") + Number(rule.action !== "*")
    if (score > bestScore) {
      best = rule
      bestScore = score
    }
  }
  return best
}

/** Whether a stored rule action satisfies a requested UI action. */
export function actionsMatch(ruleAction: Action | "*", requested: Action): boolean {
  if (String(ruleAction) === 'view') return String(requested) === 'read' || String(requested) === 'view'
  if (ruleAction === 'read' && String(requested) === 'view') return true
  if (ruleAction === "*" || String(ruleAction) === "all") return true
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

const RESOURCE_ALIASES = new Map([
  ["admin:users", "user_organization"],
  ["admin:roles", "role"],
  ["admin:permissions", "org_permission"],
  ["admin:audit-log", "audit_log"],
  ["admin:organization", "organization"],
])

function canonicalResource(resource: string): string {
  return (RESOURCE_ALIASES.get(resource) ?? resource).replace(/-/g, "_")
}

/** Whether a stored rule resource satisfies a requested UI resource. */
export function resourcesMatch(ruleResource: Resource | "*", requested: Resource): boolean {
  return ruleResource === "*" || canonicalResource(ruleResource) === canonicalResource(requested)
}

/** Index one effective policy snapshot. Keep the shared scorer and its first-match tie break. */
export function createPermissionLookup(rules: readonly PolicyRule[]) {
  if (rules.length <= 1 || rules.every((rule) => rule.resource === "*")) {
    return (resource: Resource, action: Action) => matchingPermissionRule(rules, resource, action)
  }

  const byResource = new Map<string, number[]>()
  rules.forEach((rule, index) => {
    const key = canonicalResource(rule.resource)
    const positions = byResource.get(key)
    if (positions) positions.push(index)
    else byResource.set(key, [index])
  })

  const wildcard = byResource.get("*") ?? []
  return (resource: Resource, action: Action) => {
    const exact = byResource.get(canonicalResource(resource))
    // An exact resource with a wildcard action can tie a wildcard resource with an exact action.
    const positions = !exact || exact === wildcard
      ? wildcard
      : wildcard.length === 0 ? exact : [...exact, ...wildcard].sort((a, b) => a - b)
    return matchingPermissionRule(positions.map((i) => rules[i]!), resource, action)
  }
}

// ── Default fixtures (dev / storybook) ───────────────────────────────────────
export const defaultRoles: Role[] = [
  {
    id: "role-admin",
    name: "Administrator",
    description: "Full system access with ability to manage users and permissions",
    isSystem: true,
    color: "red",
    permissions: [
      { id: "admin-all", subject: "role-admin", resource: "*", action: "*", effect: "allow" }
    ],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z"
  },
  {
    id: "role-manager",
    name: "Manager",
    description: "Access to most features except admin settings",
    isSystem: true,
    color: "purple",
    permissions: [
      { id: "mgr-dashboard", subject: "role-manager", resource: "dashboard:overview", action: "read", effect: "allow" },
      { id: "mgr-sales", subject: "role-manager", resource: "dashboard:sales", action: "*", effect: "allow" },
      { id: "mgr-inventory", subject: "role-manager", resource: "dashboard:inventory", action: "*", effect: "allow" },
      { id: "mgr-customers", subject: "role-manager", resource: "dashboard:customers", action: "*", effect: "allow" },
      { id: "mgr-analytics", subject: "role-manager", resource: "dashboard:analytics", action: "read", effect: "allow" },
      { id: "mgr-tasks", subject: "role-manager", resource: "dashboard:tasks", action: "*", effect: "allow" },
      { id: "mgr-products", subject: "role-manager", resource: "entries:products", action: "*", effect: "allow" },
      { id: "mgr-cust-entries", subject: "role-manager", resource: "entries:customers", action: "*", effect: "allow" },
      { id: "mgr-orders", subject: "role-manager", resource: "entries:orders", action: "*", effect: "allow" },
      { id: "mgr-forms", subject: "role-manager", resource: "forms:new-order", action: "*", effect: "allow" },
      { id: "mgr-forms-cust", subject: "role-manager", resource: "forms:new-customer", action: "*", effect: "allow" },
      { id: "mgr-reports", subject: "role-manager", resource: "forms:generate-report", action: "*", effect: "allow" },
      { id: "mgr-mod-accounting", subject: "role-manager", resource: "module:accounting", action: "read", effect: "allow" },
      { id: "mgr-mod-sales", subject: "role-manager", resource: "module:sales", action: "read", effect: "allow" },
      { id: "mgr-mod-crm", subject: "role-manager", resource: "module:crm", action: "read", effect: "allow" },
      { id: "mgr-mod-inventory", subject: "role-manager", resource: "module:inventory", action: "read", effect: "allow" },
      { id: "mgr-mod-purchasing", subject: "role-manager", resource: "module:purchasing", action: "read", effect: "allow" },
      { id: "mgr-mod-hr", subject: "role-manager", resource: "module:hr", action: "read", effect: "allow" },
      { id: "mgr-mod-manufacturing", subject: "role-manager", resource: "module:manufacturing", action: "read", effect: "allow" },
      { id: "mgr-mod-projects", subject: "role-manager", resource: "module:projects", action: "read", effect: "allow" },
      { id: "mgr-mod-iot", subject: "role-manager", resource: "module:iot", action: "read", effect: "allow" },
      { id: "mgr-mod-documents", subject: "role-manager", resource: "module:documents", action: "read", effect: "allow" },
      { id: "mgr-mod-proposals", subject: "role-manager", resource: "module:proposals", action: "read", effect: "allow" },
      { id: "mgr-mod-calendar", subject: "role-manager", resource: "module:calendar", action: "read", effect: "allow" },
      { id: "mgr-mod-reports", subject: "role-manager", resource: "module:reports", action: "read", effect: "allow" },
      { id: "mgr-mod-subscriptions", subject: "role-manager", resource: "module:subscriptions", action: "read", effect: "allow" },
      { id: "mgr-mod-expenses", subject: "role-manager", resource: "module:expenses", action: "read", effect: "allow" },
      { id: "mgr-mod-helpdesk", subject: "role-manager", resource: "module:helpdesk", action: "read", effect: "allow" },
      { id: "mgr-mod-workflows", subject: "role-manager", resource: "module:workflows", action: "read", effect: "allow" },
      { id: "mgr-mod-messages", subject: "role-manager", resource: "module:messages", action: "read", effect: "allow" },
    ],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z"
  },
  {
    id: "role-sales",
    name: "Sales Representative",
    description: "Access to sales and customer management",
    isSystem: false,
    color: "blue",
    permissions: [
      { id: "sales-dashboard", subject: "role-sales", resource: "dashboard:overview", action: "read", effect: "allow" },
      { id: "sales-sales", subject: "role-sales", resource: "dashboard:sales", action: "read", effect: "allow" },
      { id: "sales-customers", subject: "role-sales", resource: "dashboard:customers", action: "read", effect: "allow" },
      { id: "sales-tasks", subject: "role-sales", resource: "dashboard:tasks", action: "*", effect: "allow" },
      { id: "sales-cust-entries", subject: "role-sales", resource: "entries:customers", action: "read", effect: "allow" },
      { id: "sales-cust-create", subject: "role-sales", resource: "entries:customers", action: "create", effect: "allow" },
      { id: "sales-orders", subject: "role-sales", resource: "entries:orders", action: "*", effect: "allow" },
      { id: "sales-new-order", subject: "role-sales", resource: "forms:new-order", action: "*", effect: "allow" },
      { id: "sales-new-cust", subject: "role-sales", resource: "forms:new-customer", action: "*", effect: "allow" },
      { id: "sales-mod-sales", subject: "role-sales", resource: "module:sales", action: "read", effect: "allow" },
      { id: "sales-mod-crm", subject: "role-sales", resource: "module:crm", action: "read", effect: "allow" },
    ],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z"
  },
  {
    id: "role-warehouse",
    name: "Warehouse Staff",
    description: "Access to inventory management only",
    isSystem: false,
    color: "orange",
    permissions: [
      { id: "wh-dashboard", subject: "role-warehouse", resource: "dashboard:overview", action: "read", effect: "allow" },
      { id: "wh-inventory", subject: "role-warehouse", resource: "dashboard:inventory", action: "read", effect: "allow" },
      { id: "wh-products", subject: "role-warehouse", resource: "entries:products", action: "read", effect: "allow" },
      { id: "wh-products-update", subject: "role-warehouse", resource: "entries:products", action: "update", effect: "allow" },
      { id: "wh-tasks", subject: "role-warehouse", resource: "dashboard:tasks", action: "*", effect: "allow" },
      { id: "wh-mod-inventory", subject: "role-warehouse", resource: "module:inventory", action: "read", effect: "allow" },
    ],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z"
  },
  {
    id: "role-viewer",
    name: "Viewer",
    description: "Read-only access to dashboards",
    isSystem: false,
    color: "teal",
    permissions: [
      { id: "viewer-overview", subject: "role-viewer", resource: "dashboard:overview", action: "read", effect: "allow" },
      { id: "viewer-sales", subject: "role-viewer", resource: "dashboard:sales", action: "read", effect: "allow" },
      { id: "viewer-analytics", subject: "role-viewer", resource: "dashboard:analytics", action: "read", effect: "allow" },
      { id: "viewer-tasks", subject: "role-viewer", resource: "dashboard:tasks", action: "read", effect: "allow" },
    ],
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-01-01T00:00:00Z"
  },
]

// Default users
export const defaultUsers: User[] = [
  {
    id: "user-1",
    email: "admin@company.com",
    name: "John Doe",
    roles: ["role-admin"],
    status: "active",
    department: "IT",
    lastLogin: "2024-03-13T10:30:00Z",
    createdAt: "2024-01-01T00:00:00Z",
    updatedAt: "2024-03-13T10:30:00Z"
  },
  {
    id: "user-2",
    email: "manager@company.com",
    name: "Jane Smith",
    roles: ["role-manager"],
    status: "active",
    department: "Operations",
    lastLogin: "2024-03-12T14:20:00Z",
    createdAt: "2024-01-15T00:00:00Z",
    updatedAt: "2024-03-12T14:20:00Z"
  },
  {
    id: "user-3",
    email: "sales@company.com",
    name: "Mike Johnson",
    roles: ["role-sales"],
    status: "active",
    department: "Sales",
    lastLogin: "2024-03-13T09:00:00Z",
    createdAt: "2024-02-01T00:00:00Z",
    updatedAt: "2024-03-13T09:00:00Z"
  },
  {
    id: "user-4",
    email: "warehouse@company.com",
    name: "Sarah Wilson",
    roles: ["role-warehouse"],
    status: "active",
    department: "Warehouse",
    lastLogin: "2024-03-11T16:45:00Z",
    createdAt: "2024-02-15T00:00:00Z",
    updatedAt: "2024-03-11T16:45:00Z"
  },
  {
    id: "user-5",
    email: "viewer@company.com",
    name: "Tom Brown",
    roles: ["role-viewer"],
    status: "active",
    department: "Finance",
    lastLogin: "2024-03-10T11:00:00Z",
    createdAt: "2024-03-01T00:00:00Z",
    updatedAt: "2024-03-10T11:00:00Z"
  },
]

// Additional standalone policies
export const defaultPolicies: PolicyRule[] = []

// Resource groups for admin UI
export const resourceGroups: ResourceGroup[] = [
  {
    id: "personalization",
    label: "Personal pages and widgets",
    resources: [
      { resource: "personal_page", label: "Edit and reset own pages", actions: ["write"] },
      { resource: "list_view_default", label: "Publish company and role list defaults", actions: ["write"] },
      { resource: "dashboard_widget", label: "Reusable widgets", actions: ["read", "create", "write"] },
      { resource: "dashboard", label: "Shared dashboards", actions: ["read", "create", "write"] },
    ],
  },
  {
    id: "finance",
    label: "Accounting and reporting duties",
    resources: [
      { resource: "account_move", label: "Invoices, bills and journals", actions: ["read", "create", "write"] },
      { resource: "account_move_line", label: "Journal items", actions: ["read"] },
      { resource: "account_bank_statement", label: "Bank statements", actions: ["read", "write"] },
      { resource: "account_bank_statement_line", label: "Statement lines", actions: ["read", "write"] },
      { resource: "account_payment", label: "Payment records", actions: ["read", "write"] },
      { resource: "payment", label: "Payment operations", actions: ["create", "post", "reconcile", "reverse", "cancel"] },
      { resource: "financial_report", label: "Financial reports", actions: ["read", "create", "write", "delete"] },
      { resource: "report_template", label: "Report templates", actions: ["read", "create", "write"] },
      { resource: "scheduled_report", label: "Report schedules", actions: ["read", "create", "write"] },
      { resource: "analytics_metric", label: "Analytics metrics", actions: ["read", "create", "write"] },
    ],
  },
  {
    id: "inventory-operations",
    label: "Inventory operations",
    labelKey: "settings.roles.groups.inventoryOperations",
    resources: [
      { resource: "replenishment_rule", label: "Restocking rules", labelKey: "settings.roles.resources.replenishmentRule", actions: ["read", "create", "write", "execute"] },
    ],
  },
  {
    id: "customer-messaging",
    label: "Customer messaging",
    labelKey: "settings.roles.groups.customerMessaging",
    resources: [
      { resource: "operational_message", label: "Customer messages", labelKey: "settings.roles.resources.operationalMessage", actions: ["read", "create", "write", "send"] },
    ],
  },
  {
    id: "modules",
    label: "Modules",
    resources: [
      { resource: "module:accounting", label: "Accounting", actions: ["read"] },
      { resource: "module:sales", label: "Sales", actions: ["read"] },
      { resource: "module:crm", label: "CRM", actions: ["read"] },
      { resource: "module:inventory", label: "Inventory", actions: ["read"] },
      { resource: "module:pos", label: "Point of Sale", actions: ["read"] },
      { resource: "module:purchasing", label: "Purchasing", actions: ["read"] },
      { resource: "module:hr", label: "HR & People", actions: ["read"] },
      { resource: "module:manufacturing", label: "Manufacturing", actions: ["read"] },
      { resource: "farm_batch", label: "Production and jobs", actions: ["read"] },
      { resource: "module:projects", label: "Projects", actions: ["read"] },
      { resource: "module:iot", label: "IoT", actions: ["read"] },
      { resource: "module:map", label: "Map", actions: ["read"] },
      { resource: "module:fleet", label: "Fleet", actions: ["read"] },
      { resource: "module:documents", label: "Documents", actions: ["read"] },
      { resource: "module:proposals", label: "Proposals", actions: ["read"] },
      { resource: "module:calendar", label: "Calendar", actions: ["read"] },
      { resource: "module:reports", label: "Reports", actions: ["read"] },
      { resource: "module:subscriptions", label: "Subscriptions", actions: ["read"] },
      { resource: "module:expenses", label: "Expenses", actions: ["read"] },
      { resource: "module:helpdesk", label: "Helpdesk", actions: ["read"] },
      { resource: "module:workflows", label: "Workflows", actions: ["read"] },
      { resource: "module:messages", label: "Messages", actions: ["read"] },
    ]
  },
  {
    id: "dashboards",
    label: "Dashboards",
    resources: [
      { resource: "dashboard:overview", label: "Overview", actions: ["read"] },
      { resource: "dashboard:sales", label: "Sales", actions: ["read", "create", "update"] },
      { resource: "dashboard:inventory", label: "Inventory", actions: ["read", "create", "update"] },
      { resource: "dashboard:customers", label: "Customers", actions: ["read", "create", "update"] },
      { resource: "dashboard:analytics", label: "Analytics", actions: ["read"] },
      { resource: "dashboard:tasks", label: "Tasks", actions: ["read", "create", "update", "delete"] },
      { resource: "dashboard:settings", label: "Settings", actions: ["read", "manage"] },
    ]
  },
  {
    id: "entries",
    label: "Data Entries",
    resources: [
      { resource: "entries:products", label: "Products", actions: ["read", "create", "update", "delete"] },
      { resource: "entries:customers", label: "Customers", actions: ["read", "create", "update", "delete"] },
      { resource: "entries:orders", label: "Orders", actions: ["read", "create", "update", "delete"] },
      { resource: "business_history", label: "Business change history", actions: ["read"] },
    ]
  },
  {
    id: "forms",
    label: "Forms",
    resources: [
      { resource: "forms:new-order", label: "New Order", actions: ["create"] },
      { resource: "forms:new-customer", label: "New Customer", actions: ["create"] },
      { resource: "forms:generate-report", label: "Generate Report", actions: ["create"] },
    ]
  },
  {
    id: "admin",
    label: "Administration",
    resources: [
      { resource: "admin:users", label: "User Management", actions: ["read", "create", "update", "delete"] },
      { resource: "admin:roles", label: "Role Management", actions: ["read", "create", "update", "delete"] },
      { resource: "admin:permissions", label: "Permissions", actions: ["read", "manage"] },
      { resource: "admin:audit-log", label: "Audit Log", actions: ["read"] },
    ]
  },
]

// Settings sections with required permissions
export const settingsSections: SettingsSection[] = [
  {
    id: "profile",
    title: "Profile",
    description: "Manage your personal information and preferences",
    icon: "user",
    requiredPermission: "dashboard:settings",
    requiredAction: "read"
  },
  {
    id: "notifications",
    title: "Notifications",
    description: "Configure how and when you receive notifications",
    icon: "bell",
    requiredPermission: "dashboard:settings",
    requiredAction: "read"
  },
  {
    id: "appearance",
    title: "Appearance",
    description: "Customize the look and feel of your dashboard",
    icon: "palette",
    requiredPermission: "dashboard:settings",
    requiredAction: "read"
  },
  {
    id: "custom-fields",
    title: "My Custom Fields",
    description: "Add personal tracking fields to your journal",
    icon: "bookmarked",
    requiredPermission: "dashboard:settings",
    requiredAction: "read"
  },
  {
    id: "users",
    title: "User Management",
    description: "Add, edit, and manage user accounts",
    icon: "users",
    requiredPermission: "admin:users",
    requiredAction: "read"
  },
  {
    id: "roles",
    title: "Roles & Permissions",
    description: "Configure roles and access control policies",
    icon: "shield",
    requiredPermission: "admin:roles",
    requiredAction: "read"
  },
  {
    id: "sso",
    title: "SSO",
    description: "Single sign-on status and WorkOS account linking",
    icon: "keyround",
    requiredPermission: "admin:roles",
    requiredAction: "read"
  },
    {
    id: "form-config",
    title: "Form Configuration",
    description: "Configure Journal and Forensic Report fields",
    icon: "settings2",
    requiredPermission: "admin:roles",
    requiredAction: "update"
  },
  {
    id: "audit",
    title: "Audit Log",
    description: "View system activity and security events",
    icon: "scroll",
    requiredPermission: "admin:audit-log",
    requiredAction: "read"
  },
  {
    id: "organization",
    title: "Organization",
    description: "Manage organization settings and configuration",
    icon: "building",
    requiredPermission: "admin:organization",
    requiredAction: "update"
  },
  {
    id: "ai",
    title: "AI",
    description: "Agents, team personas, insights, and usage spend",
    icon: "sparkles",
    requiredPermission: "admin:organization",
    requiredAction: "update"
  },
]

export type SettingsSectionExposure = "enabled" | "admin-only" | "hidden"

export interface SettingsSectionExposurePolicy {
  readonly id: string
  readonly exposure: SettingsSectionExposure
  readonly owner: string
  readonly minimumEvidence: string
  readonly hiddenReason: string | null
}

/**
 * Authoritative standard Settings exposure manifest. Every section must be
 * classified exactly once. The first-organization profile adds an
 * AI-only overlay in `isSettingsSectionVisibleForProfile`.
 */
export const SETTINGS_SECTION_EXPOSURE: readonly SettingsSectionExposurePolicy[] = [
  { id: "profile", exposure: "enabled", owner: "COV-23", minimumEvidence: "authenticated profile settings", hiddenReason: null },
  { id: "notifications", exposure: "hidden", owner: "COV-23", minimumEvidence: "saved notification settings applied to delivery", hiddenReason: "notification preferences have no delivery integration" },
  { id: "appearance", exposure: "enabled", owner: "UX-02", minimumEvidence: "theme, palette, and shell persistence", hiddenReason: null },
  { id: "custom-fields", exposure: "enabled", owner: "COV-23", minimumEvidence: "user-owned custom fields", hiddenReason: null },
  { id: "users", exposure: "admin-only", owner: "COV-23", minimumEvidence: "membership assign and revoke", hiddenReason: "organization administrators only" },
  { id: "roles", exposure: "admin-only", owner: "COV-23", minimumEvidence: "role and permission lifecycle", hiddenReason: "organization administrators only" },
  { id: "sso", exposure: "admin-only", owner: "COV-23", minimumEvidence: "SSO status and account-link lifecycle", hiddenReason: "organization administrators only" },
  { id: "form-config", exposure: "admin-only", owner: "COV-22", minimumEvidence: "versioned form publish and stale rejection", hiddenReason: "organization administrators only" },
  { id: "audit", exposure: "admin-only", owner: "COV-23", minimumEvidence: "organization-scoped audit read", hiddenReason: "organization administrators only" },
  { id: "organization", exposure: "admin-only", owner: "COV-23", minimumEvidence: "organization and company lifecycle", hiddenReason: "organization administrators only" },
  { id: "ai", exposure: "hidden", owner: "GOV/CAP", minimumEvidence: "governed AI settings admission", hiddenReason: "AI governance is outside the standard ERP settings surface" },
] as const

const settingsExposureById = new Map(
  SETTINGS_SECTION_EXPOSURE.map((policy) => [policy.id, policy]),
)

export function isSettingsSectionAdmitted(sectionId: string, isAdmin: boolean): boolean {
  const policy = settingsExposureById.get(sectionId)
  if (!policy || policy.exposure === "hidden") return false
  return policy.exposure === "enabled" || isAdmin
}

export function isSettingsSectionVisibleForProfile(
  sectionId: string,
  isAdmin: boolean,
  firstOrgProfile: boolean,
): boolean {
  return isSettingsSectionAdmitted(sectionId, isAdmin) || (firstOrgProfile && sectionId === "ai" && isAdmin)
}

// Dashboard view to permission mapping
export const dashboardViewPermissions: DashboardViewPermission[] = [
  { viewId: "overview", resource: "dashboard:overview", label: "Overview" },
  { viewId: "sales", resource: "dashboard:sales", label: "Sales" },
  { viewId: "inventory", resource: "dashboard:inventory", label: "Inventory" },
  { viewId: "customers", resource: "dashboard:customers", label: "Customers" },
  { viewId: "analytics", resource: "dashboard:analytics", label: "Analytics" },
  { viewId: "tasks", resource: "dashboard:tasks", label: "Tasks" },
  { viewId: "settings", resource: "dashboard:settings", label: "Settings" },
]
