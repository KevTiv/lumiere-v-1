// Casbin-style RBAC Types for ERP System

/** Well-known UI resources; backend roles may emit additional `namespace:…` strings. */
export type KnownResource =
  | "dashboard:overview"
  | "dashboard:sales"
  | "dashboard:inventory"
  | "dashboard:customers"
  | "dashboard:analytics"
  | "dashboard:tasks"
  | "dashboard:settings"
  | "module:accounting"
  | "module:sales"
  | "module:crm"
  | "module:inventory"
  | "module:pos"
  | "module:purchasing"
  | "module:hr"
  | "module:manufacturing"
  | "module:projects"
  | "module:iot"
  | "module:documents"
  | "module:proposals"
  | "module:calendar"
  | "module:reports"
  | "module:subscriptions"
  | "module:expenses"
  | "module:helpdesk"
  | "module:workflows"
  | "module:messages"
  | "entries:products"
  | "module:map"
  | "entries:customers"
  | "entries:orders"
  | "forms:new-order"
  | "forms:new-customer"
  | "forms:generate-report"
  | "tools:notebook"
  | "tools:ai-chat"
  | "admin:users"
  | "admin:roles"
  | "admin:permissions"
  | "admin:audit-log"
  | "business_history"
  | "admin:organization"

/** Known resources plus arbitrary backend permission resource strings. */
export type Resource = KnownResource | (string & {})

// Actions that can be performed
export type Action = "read" | "create" | "update" | "delete" | "manage" | "write" | "admin" | "approve" | "reject" | "complete" | "post" | "reconcile" | "reverse" | "cancel" | "validate" | "confirm" | "close" | "execute" | "send"

// Effect of a policy rule
export type Effect = "allow" | "deny"

// Casbin-style policy rule: subject, resource, action, effect
export interface PolicyRule {
  id: string
  subject: string // role or user id
  resource: Resource | "*"
  action: Action | "*"
  effect: Effect
  conditions?: Record<string, unknown>
}

// Role definition
export interface Role {
  id: string
  name: string
  description: string
  isSystem?: boolean // system roles cannot be deleted
  isActive?: boolean
  color: "blue" | "green" | "orange" | "red" | "purple" | "teal"
  permissions: PolicyRule[]
  rawPermissions?: string[]
  createdAt: string
  updatedAt: string
}

/** SpacetimeDB / REST `role` row shape (camelCase or snake_case). */
export interface BackendRoleRow {
  id?: number | string
  name?: string
  description?: string | null
  permissions?: string[] | readonly string[]
  isSystem?: boolean
  is_system?: boolean
  isActive?: boolean
  is_active?: boolean
  metadata?: string | null
  createdAt?: string
  created_at?: string | number | { microsSinceUnixEpoch?: number }
  updatedAt?: string
  updated_at?: string | number | { microsSinceUnixEpoch?: number }
}

// User with role assignments
export interface User {
  isSuperuser?: boolean
  id: string
  email: string
  name: string
  avatar?: string
  roles: string[] // role ids
  status: "active" | "inactive" | "pending"
  department?: string
  lastLogin?: string
  createdAt: string
  updatedAt: string
}

// Permission check result
export interface PermissionCheckResult {
  allowed: boolean
  rule?: PolicyRule
  reason?: string
}

// Audit log entry
export interface AuditLogEntry {
  id: string
  userId: string
  userName: string
  action: string
  resource: string
  details?: string
  timestamp: string
  ip?: string
}

// Settings section configuration
export interface SettingsSection {
  id: string
  title: string
  description: string
  icon: string
  requiredPermission: Resource
  requiredAction: Action
}

// Dashboard view permission mapping
export interface DashboardViewPermission {
  viewId: string
  resource: Resource
  label: string
}

// Resource group for UI organization
export interface ResourceGroup {
  id: string
  label: string
  /** Translation key; shown instead of `label` when set. */
  labelKey?: string
  resources: {
    resource: Resource
    label: string
    labelKey?: string
    actions: Action[]
  }[]
}

// RBAC Context for the application
export interface RBACContext {
  currentUser: User | null
  roles: Role[]
  policies: PolicyRule[]
  checkPermission: (resource: Resource, action: Action) => PermissionCheckResult
  hasRole: (roleId: string) => boolean
  isAdmin: () => boolean
  /**
   * False while the signed-in user's roles/policies are still loading, so `checkPermission` would
   * deny everyone. Absent means ready. UI that hides controls on denial should not do so until ready.
   */
  permissionsReady?: boolean
}

// Settings module configuration
export interface SettingsModuleConfig {
  sections: SettingsSection[]
  adminOnly: boolean
}

// Form field visibility based on permissions
export interface FieldPermission {
  fieldId: string
  visible: boolean
  editable: boolean
  reason?: string
}
