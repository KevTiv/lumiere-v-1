import assert from "node:assert/strict"
import test from "node:test"
import { assistantSurfaceNavigationKey, getAssistantCapability } from "@lumiere/query-hooks/assistant-actions"
import { getProductSurface } from "@lumiere/ui/lib/product-surface-catalog"
import { AI_WORKSPACE_SCOPES, aiWorkspaceScopesForProfile, assistantThreadTopic, resolveAiWorkspaceScope } from "./ai-workspace-scope"

const selectedOrder = {
  entityType: "sale_order",
  entityId: "9007199254740993",
  activeTab: "orders",
  selectionSummary: "Draft order",
}

test("current-page context keeps the route and selected record", () => {
  assert.deepEqual(resolveAiWorkspaceScope("current", "/sales", selectedOrder), {
    label: "Current page",
    pathname: "/sales",
    commands: [],
    selection: selectedOrder,
    usesCurrentPage: true,
  })
})

test("choosing a module never carries a record selected in another module", () => {
  assert.deepEqual(resolveAiWorkspaceScope("module:inventory", "/sales", selectedOrder), {
    label: "Inventory",
    pathname: "/inventory",
    commands: ["inventory"],
    selection: null,
    usesCurrentPage: false,
  })
})

test("group context is not a fabricated ERP route or a cross-company grant", () => {
  const scope = resolveAiWorkspaceScope("group:commercial", "/sales", selectedOrder)
  assert.equal(scope.pathname, "/")
  assert.deepEqual(scope.commands, ["sales", "customers"])
  assert.equal(scope.selection, null)
  assert.equal("companyId" in scope, false)
})

test("all modules and unknown choices default to safe explicit contexts", () => {
  const all = resolveAiWorkspaceScope("all", "/accounting", selectedOrder)
  assert.equal(all.pathname, "/")
  assert.equal(all.selection, null)
  assert.deepEqual(resolveAiWorkspaceScope("unexpected", "/crm", null), {
    label: "Current page",
    pathname: "/crm",
    commands: [],
    selection: null,
    usesCurrentPage: true,
  })
  assert.equal(new Set(AI_WORKSPACE_SCOPES.map((scope) => scope.value)).size, AI_WORKSPACE_SCOPES.length)
})

test("Alpha offers every active workspace and honors the discovery policy", () => {
  const options = aiWorkspaceScopesForProfile("finance-alpha")
  const modules = options.filter(option => option.group === "Modules").map(option => option.value)
  assert.deepEqual(modules.sort(), [
    "accounting", "approvals", "calendar", "crm", "documents", "expenses", "fleet", "inventory", "overview",
    "products", "purchasing", "reports", "sales", "settings", "subscriptions", "tasks", "warehouse",
    "workflows", "manufacturing", "distributor", "pos", "proposals", "projects", "hr",
  ].map(module => `module:${module}`).sort())
  assert.equal(resolveAiWorkspaceScope("module:manufacturing", "/crm", null, options).pathname, "/manufacturing")
  const restricted = aiWorkspaceScopesForProfile("finance-alpha", false, (moduleId) => moduleId !== "hr")
  assert.equal(resolveAiWorkspaceScope("module:hr", "/crm", null, restricted).pathname, "/crm")
  for (const deferred of ["messages", "helpdesk", "iot"]) {
    assert.equal(options.some(option => option.value === `module:${deferred}`), false)
  }
  assert.ok(aiWorkspaceScopesForProfile("full").some(option => option.value === "module:manufacturing"))
  assert.ok(aiWorkspaceScopesForProfile("finance-alpha", true).some(option => option.value === "module:farm-batches"))
})

test("every Alpha module offered as context has typed navigation with the same read requirement", () => {
  for (const option of aiWorkspaceScopesForProfile("finance-alpha", true)) {
    if (option.group !== "Modules") continue
    const module = option.value.slice("module:".length)
    const navigation = getAssistantCapability(
      assistantSurfaceNavigationKey(module),
    )
    assert.equal(navigation?.kind, "navigate", module)
    assert.deepEqual(navigation?.permission, {
      resource: getProductSurface(module).requiredCapability,
      action: "read",
    })
  }
})

test("new history records use the selected authorized module without the old page tab", () => {
  const scope = resolveAiWorkspaceScope("module:inventory", "/accounting", selectedOrder)
  assert.deepEqual(assistantThreadTopic(scope, "accounting", "bills"), {
    route: "/inventory", module: "inventory", activeTab: undefined,
  })
  const restricted = AI_WORKSPACE_SCOPES.filter(option => option.value !== "module:inventory")
  const fallback = resolveAiWorkspaceScope("module:inventory", "/accounting", null, restricted)
  assert.deepEqual(assistantThreadTopic(fallback, "accounting", "bills"), {
    route: "/accounting", module: "accounting", activeTab: "bills",
  })
  const group = resolveAiWorkspaceScope("group:operations", "/accounting", null)
  assert.deepEqual(assistantThreadTopic(group, "accounting", "bills"), {
    route: "/", module: undefined, activeTab: undefined,
  })
})
