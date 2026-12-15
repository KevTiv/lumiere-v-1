import { parseRecordId } from "@lumiere/erp-shared/u64"
import {
  ALPHA_ASSISTANT_CAPABILITIES, canPresentAssistantCapability, getAssistantCapability,
  type AssistantActionScope,
} from "@lumiere/query-hooks/assistant-actions"
import type { AssistantDomainRead } from "./assistant-domain-reads"
import type { Action, RBACContext } from "@lumiere/ui/lib/rbac-types"
import { getProductSurface, isFirstOrgNavigationAdmitted, isFirstOrgRouteAdmitted } from "@lumiere/ui/lib/product-surface-catalog"
import type { WorkspaceProfile } from "@lumiere/ui/lib/workspace-profile"
import { aiWorkspaceScopesForProfile } from "./ai-workspace-scope"

export type Allows = (resource: string, action: Action) => boolean
type Grant = readonly [string, Action]

function allowsAll(allows: Allows, required: readonly Grant[]) {
  return required.every(([resource, action]) => allows(resource, action))
}

/** All chat entry points use the current actor's RBAC decision. A stale
 * provider during an account switch must never supply another user's grants. */
export function assistantAllows(rbac: RBACContext, actor: string | null | undefined): Allows {
  const user = rbac.currentUser
  if (!actor || actor === "unknown" || user?.id !== actor || user.status !== "active" ||
      rbac.permissionsReady !== true) return () => false
  return (resource, action) => rbac.checkPermission(resource, action).allowed
}

export function canReadAssistantSurface(id: string, allows: Allows) {
  const resource = getProductSurface(id).requiredCapability
  return resource !== null && allows(resource, "read")
}

export function assistantPagePermissions(allows: Allows, moduleId: string) {
  const page = getAssistantCapability(`${moduleId}.page.edit`)
  const permitted = Boolean(page && canPresentAssistantCapability(page, allows))
  const canReadWidgets = permitted && allows("dashboard_widget", "read")
  return { permitted, canReadWidgets, canCreateWidgets: canReadWidgets && allows("dashboard_widget", "create") }
}

export function canAskAboutRecord(entityType: string, allows: Allows) {
  // A stock balance has no standalone open-record card.
  if (entityType === "stock_quant") return canReadAssistantSurface("inventory", allows) && allows("stock_quant", "read")
  const card = ALPHA_ASSISTANT_CAPABILITIES.find(item =>
    item.kind === "open_record" && item.entityType === entityType && item.module !== "distributor")
  return Boolean(card && canPresentAssistantCapability(card, allows))
}

export function draftPermissions(allows: Allows) {
  const read = allows("ai_action_draft", "read")
  return {
    read,
    review: read && allows("ai_action_draft", "write"),
    propose: read && allowsAll(allows, [["ai_action_draft", "create"], ["ai_agent_run", "write"]]),
  }
}

export type DraftOperation = "read" | "approve" | "reject" | "edit"

export function canAccessDraft(
  access: ReturnType<typeof draftPermissions>,
  companyId: number | null | undefined,
  draft: { companyId?: number },
  operation: DraftOperation,
) {
  return companyId != null && companyId > 0 && (draft.companyId == null || draft.companyId === companyId)
    && (operation === "read" ? access.read : access.review)
}

/** Discovery and explicit execution share one snapshot. The server still
 * authorizes each record, the requested operation and the final transaction. */
export function assistantAccess(rbac: RBACContext, scope: AssistantActionScope | null, options: {
  workspaceProfile: WorkspaceProfile
  firstOrgProfile: boolean
  farmOperationsEnabled: boolean
}) {
  const actor = scope && parseRecordId(scope.organizationId) && parseRecordId(scope.companyId) ? scope.actorId : null
  const allows = assistantAllows(rbac, actor)
  const admin = rbac.isAdmin()
  const { workspaceProfile, firstOrgProfile, farmOperationsEnabled } = options
  const contextOptions = aiWorkspaceScopesForProfile(workspaceProfile, farmOperationsEnabled,
    id => (!firstOrgProfile || isFirstOrgNavigationAdmitted(id, admin)) && canReadAssistantSurface(id, allows))
  const allowedModules = contextOptions.filter(option => option.group === "Modules")
    .map(option => option.value.slice("module:".length))
  const drafts = draftPermissions(allows)
  const sales = allowedModules.includes("sales")
  const canUseWorkbook = admin && sales
  const canReadFarm = allowedModules.includes("farm-batches") && canAskAboutRecord("farm_batch", allows)
  return {
    allows, allowedModules, contextOptions, drafts,
    authorizationKey: JSON.stringify([scope, rbac.permissionsReady, rbac.currentUser, rbac.roles, rbac.policies, allowedModules]),
    canOpenSkillSetup: (!firstOrgProfile || isFirstOrgRouteAdmitted("ai-skills", admin)) && canReadAssistantSurface("ai-skills", allows),
    canPrepareWorkflow: allowedModules.includes("workflows") &&
      allowsAll(allows, [["workflow", "read"], ["workflow", "create"], ["workflow", "write"]]),
    canUseWorkbook, canReadFarm,
    canScanStock: allowedModules.includes("inventory"),
    canReadRecord: (entityType: string) => canAskAboutRecord(entityType, allows),
    canReadDomain(request: AssistantDomainRead) {
      switch (request.kind) {
        case "clarify": return true
        case "sales": return sales
        case "workbook_activity": return canUseWorkbook
        case "farm": case "farm_portfolio": return canReadFarm
      }
    },
    canUseWorkbench: !firstOrgProfile && allows("dashboard:analytics", "read"),
    canContinueSales: sales && drafts.read && allows("sale_order", "read"),
    distributorEnabled: allowedModules.includes("distributor") && allows("sale_order", "read"),
    canRequestOrder(reducer: string, recovery: boolean) {
      if (reducer === "create_sale_order")
        return sales && (recovery ? drafts.read : drafts.propose && allows("sale_order", "create"))
      if (reducer === "create_purchase_order")
        return allowedModules.includes("purchasing") && (recovery ? drafts.read : drafts.propose && allows("purchase_order", "create"))
      return false
    },
  }
}

export type ReviewedActionAccess = {
  module: string
  capability: string
  permission?: Action
  grants?: readonly Grant[]
}

export function allowsReviewedAction(action: ReviewedActionAccess, modules: readonly string[], allows: Allows) {
  const available = modules.includes(action.module) ||
    (action.module === "approvals" && (modules.includes("workflows") || modules.includes("tasks")))
  if (!available || !allows(action.capability, "read")) return false
  if (action.permission !== "read" && !allows(action.capability, action.permission ?? "write")) return false
  return !action.grants || allowsAll(allows, action.grants)
}

export const salesCommands = {
  confirm: ["Confirm order", "sale_order", "confirm"],
  prepare: ["Confirm transfer", "stock_picking", "write"],
  reserve: ["Reserve stock", "stock_picking", "write"],
  deliver: ["Validate delivery", "stock_picking", "write"],
  invoice: ["Create invoice", "account_move", "create"],
  postInvoice: ["Post invoice", "account_move", "write"],
  receive: ["Record customer payment", "payment", "create"],
  postPayment: ["Post payment", "payment", "post"],
  reconcile: ["Reconcile payment", "payment", "reconcile"],
  combined: ["Combine orders", "payment", "create"],
  refund: ["Record customer refund", "payment", "create"],
  postRefund: ["Post refund", "payment", "post"],
  reconcileRefund: ["Apply refund to credit", "payment", "reconcile"],
  deposit: ["Record deposit", "payment", "create"],
  bank: ["Reconcile bank statement line", "account_bank_statement_line", "write"],
  startReturn: ["Request return", "sale_order", "create"],
  confirmReturn: ["Confirm return", "sale_order", "write"],
  prepareReturn: ["Confirm incoming transfer", "stock_picking", "write"],
  reserveReturn: ["Reserve return", "stock_picking", "write"],
  receiveReturn: ["Receive returned goods", "stock_picking", "write"],
  credit: ["Create credit note", "account_move", "create"],
  postCredit: ["Post credit note", "account_move", "write"],
} as const satisfies Record<string, readonly [string, ...Grant]>

export type SalesPermission = Allows

/** Use the same rule for displaying the primary action, alternatives, and
 * the final check on newly read quantities. Full deliveries need no backorder. */
export function salesPermissionError(
  stage: keyof typeof salesCommands,
  allows: Allows,
  delivery?: () => readonly { record: boolean; short: boolean }[],
): string | undefined {
  const [label, resource, action] = salesCommands[stage]
  if (!allows(resource, action)) return `${label} requires ${resource} ${action} permission.`
  if (stage === "deliver" && delivery) {
    const moves = delivery()
    if (moves.some(move => move.record) && !allows("stock_move", "write"))
      return "Partial delivery requires stock move write permission."
    if (moves.some(move => move.short) && !allowsAll(allows, [["stock_picking", "create"], ["stock_move", "create"]]))
      return "A backorder requires permission to create transfers and stock moves."
  }
}
