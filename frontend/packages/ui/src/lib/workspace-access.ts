import type { Action, PermissionCheckResult, PolicyRule } from "./rbac-types"
import { actionsMatch, permissionStringsToPolicyRules, resourcesMatch } from "./rbac-defaults"

export type Requirement = readonly [resource: string, action: Action]
export type CheckAccess = (resource: string, action: Action) => PermissionCheckResult
export interface WorkspaceDuty {
  label: string
  requires: readonly Requirement[]
}

export function missingRequirements(requires: readonly Requirement[], check: CheckAccess) {
  return requires.flatMap(([resource, action]) => {
    const result = check(resource, action)
    return result.allowed ? [] : [{ grant: `${resource}:${action}`, denied: result.rule?.effect === "deny" }]
  })
}

export const personalLayout: WorkspaceDuty = { label: "Edit my page", requires: [["personal_page", "write"]] }
export const buildWidgets: WorkspaceDuty = {
  label: "Build reusable widgets",
  requires: [
    ["dashboard_widget", "read"],
    ["dashboard_widget", "create"],
  ],
}
export const generateReport: WorkspaceDuty = {
  label: "Generate a financial report",
  requires: [
    ["financial_report", "create"],
    ["financial_report", "write"],
  ],
}
export const settleStatement: WorkspaceDuty = {
  label: "Match a statement and post payment",
  requires: [
    ["account_bank_statement_line", "write"],
    ["payment", "create"],
    ["payment", "post"],
    ["payment", "reconcile"],
    ["account_move", "write"],
  ],
}

export const financeDuties: Record<"accounting" | "reports", WorkspaceDuty[]> = {
  accounting: [
    { label: "Prepare invoices and bills", requires: [["account_move", "create"]] },
    { label: "Post payments", requires: [["payment", "post"]] },
    { label: "Reconcile payments", requires: [["payment", "reconcile"]] },
    settleStatement,
    { label: "Reverse payments", requires: [["payment", "reverse"]] },
    personalLayout,
  ],
  reports: [
    generateReport,
    { label: "Export or edit reports", requires: [["financial_report", "write"]] },
    { label: "Delete reports", requires: [["financial_report", "delete"]] },
    buildWidgets,
    personalLayout,
  ],
}

// For the membership form only. Effective session access comes from useRBAC.
export function previewRoleGrants(
  roles: readonly { id: string; rawPermissions?: string[]; isActive?: boolean }[],
  ids: string[],
  active: boolean,
  overrides: readonly PolicyRule[] = [],
  memberId?: string,
): CheckAccess {
  const assigned = roles.filter((role) => active && role.isActive !== false && ids.includes(role.id))
  const policies = assigned.flatMap((role) =>
    permissionStringsToPolicyRules(role.id, role.rawPermissions ?? []),
  )
  const applicable = overrides.filter(
    (rule) => active && (rule.subject === memberId || assigned.some((role) => role.id === rule.subject)),
  )
  return (resource, action) => {
    const matches = (rule: PolicyRule) =>
      resourcesMatch(rule.resource, resource) && actionsMatch(rule.action, action)
    const rule =
      applicable.find((rule) => rule.effect === "deny" && matches(rule)) ??
      applicable.find(matches) ??
      policies.find(matches)
    return { allowed: rule?.effect === "allow", rule }
  }
}

export interface WorkspaceShortcut {
  id: string
  tab: string
  label: string
  query?: Record<string, string>
  requires?: readonly Requirement[]
  /** Move these destinations first when the associated duty is assigned. */
  prioritizeFor?: WorkspaceDuty
  count?: number
}
export interface ColumnPreset {
  label: string
  columns: readonly string[]
}
export interface WorkspaceToolsConfig {
  organizationId: bigint | number
  companyId: bigint | number | null | undefined
  readResource: string
  duties: readonly WorkspaceDuty[]
  /** Resource denials override module-level reads even before tab data resolves. */
  readSources?: Record<string, readonly string[]>
  shortcuts: readonly WorkspaceShortcut[]
  columnPresets?: Record<string, readonly ColumnPreset[]>
}
