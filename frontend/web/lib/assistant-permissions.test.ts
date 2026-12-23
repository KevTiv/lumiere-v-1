import assert from "node:assert/strict"
import test from "node:test"
import { matchingPermissionRule, permissionStringsToPolicyRules } from "@lumiere/ui/lib/rbac-defaults"
import type { RBACContext } from "@lumiere/ui/lib/rbac-types"
import { ALPHA_ASSISTANT_CAPABILITIES, canPresentAssistantCapability } from "@lumiere/query-hooks/assistant-actions"
import { getProductSurface } from "@lumiere/ui/lib/product-surface-catalog"
import { assistantAccess, assistantAllows, assistantPagePermissions, canAccessDraft, canAskAboutRecord, canReadAssistantSurface, canRequestOrderDraft, draftPermissions, orderDraftReducer, salesCommands, salesPermissionError } from "./assistant-permissions"
import { reviewIntent } from "./reviewed-action-intent"
import { reviewedActionsFor } from "./reviewed-module-actions"
import { sessionOverrides, sessionPermissionCheck, type SessionPermissionAuthority } from "./session-permissions"

const actor = "ab".repeat(32)
const scope = { actorId: actor, organizationId: "7", companyId: "4" }
const options = { workspaceProfile: "full", firstOrgProfile: false, farmOperationsEnabled: false } as const
const user = { id: actor, name: "Operator", email: "", roles: [], status: "active", createdAt: "", updatedAt: "" } as const
function policy(permissions: string[], overrides: { resource: string; action: string; allow: boolean }[] = []) {
  const session: SessionPermissionAuthority = {
    identityHex: actor, organizationId: 7,
    fieldAccess: {
      identityHex: actor, organizationId: 7, roleId: 3, roleName: "operator",
      rolePermissions: permissions, fieldPermissions: [], orgPermissions: overrides, isSuperuser: false,
    },
  }
  const policies = [...permissionStringsToPolicyRules(actor, permissions), ...sessionOverrides(session.fieldAccess!, actor)]
  const rbac: RBACContext = {
    currentUser: { ...user, roles: [] }, roles: [], policies, hasRole: () => false, isAdmin: () => false,
    permissionsReady: true,
    checkPermission(resource, action) {
      const rule = matchingPermissionRule(policies, resource, action)
      return { rule, allowed: rule?.effect === "allow" }
    },
  }
  return { rbac, session }
}

test("unready, missing, inactive and mismatched actors have no ERP chat actions", () => {
  const { rbac } = policy(["*:*"])
  for (const state of [
    { ...rbac, permissionsReady: false }, { ...rbac, currentUser: null },
    { ...rbac, currentUser: { ...rbac.currentUser!, status: "inactive" as const } },
    { ...rbac, currentUser: { ...rbac.currentUser!, id: "another" } },
  ]) {
    const access = assistantAccess(state, scope, options)
    assert.deepEqual(access.allowedModules, [])
    assert.deepEqual(reviewedActionsFor(access), [])
    assert.equal(access.drafts.review || access.canContinueSales || access.canPrepareWorkflow, false)
    assert.equal(access.canRequestOrder("create_sale_order", false), false)
  }
  assert.equal(assistantAccess(rbac, null, options).canOpenSkillSetup, false)
  for (const invalid of [{ ...scope, companyId: "7 1" }, { ...scope, organizationId: "0" }]) {
    assert.equal(assistantAccess(rbac, invalid, options).drafts.review, false)
  }
})

test("typed requests, the picker and fresh checks lose the same grant on revocation", () => {
  const grants = ["module:inventory:read", "warehouse_task:read", "warehouse_task:update"]
  const allow = assistantAccess(policy(grants).rbac, scope, options)
  const deny = assistantAccess(policy(grants, [{ resource: "warehouse_task", action: "write", allow: false }]).rbac, scope, options)
  const selected = reviewedActionsFor(allow)
  const label = "Start warehouse task"
  assert.ok(selected.some(item => item.label === label))
  assert.equal(reviewIntent(`/review ${label} #21`, selected)?.request?.record, "21")
  assert.equal(reviewIntent(`/review ${label} #21`, reviewedActionsFor(deny))?.request, undefined)
  assert.notEqual(allow.authorizationKey, deny.authorizationKey)
  assert.deepEqual(reviewedActionsFor(assistantAccess(policy(grants.slice(1)).rbac, scope, options)), [])
})

test("draft readback, review, proposal and Sales continuation have independent grants", () => {
  const base = ["ai_action_draft:read", "module:sales:read", "sale_order:read"]
  const viewer = assistantAccess(policy(base).rbac, scope, options)
  assert.deepEqual(viewer.drafts, { read: true, review: false, propose: false })
  assert.equal(viewer.canContinueSales, true)
  assert.equal(viewer.canRequestOrder("create_sale_order", true), true)
  assert.equal(viewer.canRequestOrder("create_sale_order", false), false)
  assert.equal(viewer.canRequestOrder("create_purchase_order", true), false)
  const grants = [...base, "ai_action_draft:create", "ai_agent_run:write", "sale_order:create"]
  const proposer = assistantAccess(policy(grants).rbac, scope, options)
  assert.equal(proposer.canRequestOrder("create_sale_order", false), true)
  assert.equal(proposer.canRequestOrder("unknown", true), false)
  assert.equal(proposer.drafts.review, false)
  const reviewer = assistantAccess(policy(["ai_action_draft:read", "ai_action_draft:write"]).rbac, scope, options)
  assert.equal(reviewer.drafts.review, true)
  const draft = { companyId: 4 }
  assert.equal(canAccessDraft(viewer.drafts, 4, draft, "read"), true)
  for (const operation of ["edit", "approve", "reject"] as const) {
    assert.equal(canAccessDraft(viewer.drafts, 4, draft, operation), false)
    assert.equal(canAccessDraft(reviewer.drafts, 4, draft, operation), true)
    assert.equal(canAccessDraft(reviewer.drafts, 5, draft, operation), false)
  }
  assert.equal(reviewer.canContinueSales, false)
  assert.equal(assistantAccess(policy(["ai_action_draft:write"]).rbac, scope, options).drafts.review, false)
})

test("server offers and browser cards share deny precedence, including organization-wide overrides", () => {
  const { rbac, session } = policy(["*:*"], [
    { resource: "sale_order", action: "all", allow: false },
    { resource: "ai_action_draft", action: "write", allow: false },
    { resource: "ai_action_draft", action: "write", allow: true },
  ])
  const server = sessionPermissionCheck(session)
  const browser = assistantAllows(rbac, actor)
  assert.deepEqual(draftPermissions(server), draftPermissions(browser))
  assert.equal(draftPermissions(server).review, false)
  assert.equal(server("sale_order", "create"), false)
  for (const capability of ALPHA_ASSISTANT_CAPABILITIES) {
    assert.equal(canPresentAssistantCapability(capability, server), canPresentAssistantCapability(capability, browser), capability.key)
    const surface = getProductSurface(capability.module).requiredCapability
    assert.equal(canPresentAssistantCapability(capability, resource => resource !== surface, true), false, capability.key)
  }
})

test("all Sales choices use the same permission check and compute quantities only after authorization", () => {
  for (const stage of Object.keys(salesCommands) as (keyof typeof salesCommands)[]) {
    const [, resource, action] = salesCommands[stage]
    assert.equal(salesPermissionError(stage, (r, a) => r === resource && a === action || stage === "exchange" && a === "read"), undefined)
    assert.match(salesPermissionError(stage, () => false, () => assert.fail("denied before parsing"))!, /permission/)
  }
  const partial = () => [{ record: true, short: true }]
  for (const resource of ["sale_order", "stock_picking", "stock_move", "account_move"]) {
    assert.match(salesPermissionError("exchange", (r, op) => r !== resource || op !== "read")!, /requires access/)
  }
  assert.match(salesPermissionError("deliver", (_, op) => op === "write", partial)!, /backorder/)
  assert.equal(salesPermissionError("deliver", (_, op) => op === "write", () => [{ record: false, short: false }]), undefined)
})

test("workflow tools respect the profile, current grants and org policy", () => {
  const grants = ["module:workflows:read", "workflow:read", "workflow:create", "workflow:write"]
  assert.equal(assistantAccess(policy(grants).rbac, scope, options).canPrepareWorkflow, true)
  for (const missing of grants) {
    const access = assistantAccess(policy(grants.filter(grant => grant !== missing)).rbac, scope, options)
    assert.equal(access.canPrepareWorkflow, false, missing)
  }
  const access = assistantAccess(policy(["*:*"]).rbac, scope, { ...options, firstOrgProfile: true })
  assert.equal(access.allowedModules.includes("settings"), false)
  assert.equal(access.allowedModules.includes("farm-batches"), false)
})

test("record questions, typed reads and native cards use the same surface and record grants", () => {
  for (const capability of ALPHA_ASSISTANT_CAPABILITIES) {
    if (capability.kind !== "open_record" || !capability.entityType || capability.module === "distributor") continue
    for (const denied of [null, capability.permission.resource, getProductSurface(capability.module).requiredCapability]) {
      const allows = (resource: string) => resource !== denied
      assert.equal(canAskAboutRecord(capability.entityType, allows), canPresentAssistantCapability(capability, allows), capability.key)
    }
  }
  const access = assistantAccess(policy(["module:inventory:read", "module:sales:read"]).rbac, scope, options)
  assert.equal(access.canScanStock, true)
  for (const granted of [[], ["module:inventory:read"]]) {
    const { rbac, session } = policy(granted)
    assert.equal(assistantAccess(rbac, scope, options).canScanStock,
      canReadAssistantSurface("inventory", sessionPermissionCheck(session)))
  }
  assert.equal(access.canReadRecord("stock_quant"), false)
  assert.equal(access.canReadRecord("sale_order"), false)
  assert.equal(access.canReadDomain({ kind: "workbook_activity" }), false)
  assert.equal(access.canReadDomain({ kind: "farm_portfolio" }), false)
  assert.equal(canAskAboutRecord("unknown", () => true), false)
  assert.equal(canAskAboutRecord("stock_quant", () => true), true)
})

test("page editing and saved widget access are independent, actor-bound decisions", () => {
  const { rbac } = policy(["module:sales:read", "dashboard_widget:read"])
  const allows = assistantAllows(rbac, actor)
  assert.deepEqual(assistantPagePermissions(allows, "sales"), { permitted: true, editable: false, canReadWidgets: true, canCreateWidgets: false })
  for (const denied of [assistantAllows(rbac, "other"), (resource: string) => resource === "dashboard_widget"]) {
    assert.deepEqual(assistantPagePermissions(denied, "sales"), { permitted: false, editable: false, canReadWidgets: false, canCreateWidgets: false })
  }
  assert.equal(assistantPagePermissions(() => true, "unknown").permitted, false)
})

test("chat, direct generation and bridge require the same order grants before creating a run", () => {
  for (const [module, resource] of [["sales", "sale_order"], ["purchasing", "purchase_order"]]) {
    const reducer = `create_${resource}`
    const grants = [`module:${module}:read`, `${resource}:create`, "ai_agent_run:write", "ai_action_draft:read", "ai_action_draft:create"]
    assert.equal(orderDraftReducer(`${reducer}_draft`, true), reducer)
    assert.equal(orderDraftReducer(reducer), reducer)
    for (const removed of [undefined, ...grants]) {
      const { session, rbac } = policy(grants.filter(grant => grant !== removed))
      const ui = assistantAccess(rbac, scope, options)
      const server = sessionPermissionCheck(session)
      assert.equal(canRequestOrderDraft(server, reducer, false), removed === undefined, removed)
      for (const recover of [false, true]) {
        assert.equal(ui.canRequestOrder(reducer, recover), canRequestOrderDraft(server, reducer, recover))
      }
    }
  }
  assert.equal(orderDraftReducer("create_sale_order_draft"), undefined)
  assert.equal(canRequestOrderDraft(() => true, "unknown", true), false)
})
