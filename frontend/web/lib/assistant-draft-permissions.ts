import { getProductSurface } from "@lumiere/ui/lib/product-surface-catalog"
import type { Action } from "@lumiere/ui/lib/rbac-types"

// Shared by authenticated API routes and the browser. Keep presentation and
// React dependencies out of this policy so both callers evaluate the same rules.
export type Allows = (resource: string, action: Action) => boolean
export type Grant = readonly [string, Action]

export function allowsAll(allows: Allows, required: readonly Grant[]) {
  return required.every(([resource, action]) => allows(resource, action))
}

export function canReadAssistantSurface(id: string, allows: Allows) {
  const resource = getProductSurface(id).requiredCapability
  return resource !== null && allows(resource, "read")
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

const orderDrafts = [
  { reducer: "create_sale_order", module: "sales", resource: "sale_order" },
  { reducer: "create_purchase_order", module: "purchasing", resource: "purchase_order" },
] as const

export function orderDraftReducer(value: unknown, fromSkill = false) {
  return orderDrafts.find(item => (fromSkill ? `${item.reducer}_draft` : item.reducer) === value)?.reducer
}

/** Company membership is checked at the route. An existing receipt may still
 * be read after the actor loses the right to propose another order. */
export function canRequestOrderDraft(
  allows: Allows, reducer: string, recovery: boolean, visibleModules?: readonly string[],
) {
  const order = orderDrafts.find(item => item.reducer === reducer)
  if (!order || (visibleModules && !visibleModules.includes(order.module)) ||
      !canReadAssistantSurface(order.module, allows)) return false
  const drafts = draftPermissions(allows)
  return recovery ? drafts.read : drafts.propose && allows(order.resource, "create")
}
