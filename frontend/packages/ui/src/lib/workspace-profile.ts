import { ALPHA_AI_WORKSPACES, ALPHA_EXPANDED_WORKSPACES } from "./product-surface-catalog"

/** UI discovery only. Destination authorization and first-org admission remain separate. */
export type WorkspaceProfile = "full" | "finance-alpha"

const FINANCE_MODULES = new Set([
  "accounting", "sales", "crm", "purchasing", "reports", "subscriptions", "expenses",
])
const ALPHA_MODULES = new Set(["products", "warehouse", "inventory", "fleet", "farm-batches"])
const FINANCE_SUPPORT = new Set([
  "overview", "tasks", "approvals", "documents", "calendar", "settings",
  "forensics", "ai-assistant",
])
const ALPHA_IMPORT_TARGETS = new Set([
  "contact", "vendor", "lead", "product", "stock_location", "sale_order", "purchase_order", "opportunity",
  "account", "sale_order_line", "purchase_order_line", "supplier_info", "account_move",
  "tax_rate", "budget", "hr_employee", "hr_department", "expense", "subscription",
  "project", "task", "timesheet", "hr_leave", "hr_contract", "hr_payslip",
  "manufacturing_order", "bom", "workcenter",
])

export function isWorkspaceSurfaceVisible(profile: WorkspaceProfile, surfaceId: string): boolean {
  return profile === "full" ||
    FINANCE_MODULES.has(surfaceId) ||
    ALPHA_MODULES.has(surfaceId) ||
    FINANCE_SUPPORT.has(surfaceId) ||
    ALPHA_AI_WORKSPACES.has(surfaceId) ||
    ALPHA_EXPANDED_WORKSPACES.has(surfaceId)
}

/** For global discovery links; do not apply this to record/workflow handoffs. */
export function isWorkspaceHrefVisible(profile: WorkspaceProfile, href: string): boolean {
  return isWorkspaceSurfaceVisible(profile, href.split(/[/?#]/)[1] ?? "")
}

/** Settings catalogs only. Keep the runtime form registry complete for linked workflows. */
export function isWorkspaceFormModuleVisible(profile: WorkspaceProfile, moduleId: string): boolean {
  return profile === "full" ||
    FINANCE_MODULES.has(moduleId) ||
    ALPHA_MODULES.has(moduleId) ||
    ALPHA_EXPANDED_WORKSPACES.has(moduleId) ||
    ["documents", "calendar"].includes(moduleId)
}

/** Settings offers the supported import types for the selected workspace profile. */
export function isWorkspaceImportTargetVisible(profile: WorkspaceProfile, wizardKey: string): boolean {
  return profile === "full" || ALPHA_IMPORT_TARGETS.has(wizardKey)
}
