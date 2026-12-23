import assert from "node:assert/strict"
import test from "node:test"
import { createInstance } from "i18next"
import { businessWorkspaceNavigation, type BusinessWorkspaceModule } from "./business-workspace-navigation"
import { resolveWorkspaceNavigation } from "@lumiere/ui/lib/workspace-navigation"
import type { ModuleTab } from "@lumiere/ui/lib/module-types"
import en from "../../packages/i18n/src/locales/en/index"

const i18n = createInstance()
await i18n.init({ lng: "en", resources: { en: { translation: en } }, initImmediate: false })

for (const module of ["sales", "crm", "purchasing", "reports", "expenses", "documents", "calendar", "messages"] as BusinessWorkspaceModule[]) {
  test(`${module}: translated, bounded workspaces retain every runtime destination exactly once`, () => {
    const config = businessWorkspaceNavigation(module, i18n.t)
    const groups = [...config.workspaces, ...(config.overflow ?? [])]
    const ids = groups.flatMap((group) => group.tabIds)
    assert.equal(new Set(ids).size, ids.length)
    assert.ok(config.workspaces.length <= 5)
    const expectedLabel = module === "crm" ? "My Work" : module === "reports" ? "Run a report"
      : module === "documents" ? "Files" : module === "calendar" ? "Schedule" : module === "messages" ? "Conversations" : "Overview"
    assert.equal(config.workspaces[0]?.label, expectedLabel)
    for (const group of groups) assert.ok(!group.label.startsWith("modules."), group.label)
    const tabs: ModuleTab[] = [...ids, "future-extension"].map((id) => ({ id, label: id, type: "custom" }))
    const result = resolveWorkspaceNavigation(tabs, config)
    const reachable = [...result.workspaces, ...result.overflow].flatMap((group) => group.tabs.map((tab) => tab.id))
    assert.deepEqual(new Set(reachable), new Set(tabs.map((tab) => tab.id)))
    assert.equal(reachable.length, tabs.length)
    assert.ok(result.overflow.some((group) => group.tabs.some((tab) => tab.id === "future-extension")))
  })
}

test("partial module installations omit empty workspaces and never invent tabs", () => {
  const result = resolveWorkspaceNavigation([{ id: "dashboard", label: "Dashboard", type: "dashboard" }], businessWorkspaceNavigation("purchasing", i18n.t))
  assert.deepEqual(result.workspaces.map((group) => group.id), ["overview"])
  assert.deepEqual(result.overflow, [])
})

test("runtime activity views join CRM while base-only installs retain a valid landing view", () => {
  const config = businessWorkspaceNavigation("crm", i18n.t)
  const tab = (id: string): ModuleTab => ({ id, label: id, type: "custom" })
  assert.equal(resolveWorkspaceNavigation([tab("activities")], config).workspaces[0]?.tabs[0]?.id, "activities")
  assert.deepEqual(resolveWorkspaceNavigation([tab("activities"), tab("my-activities")], config).workspaces.flatMap((group) => group.tabs.map((item) => item.id)), ["my-activities", "activities"])
})

test("Expenses operations land on the connected Inbox and keep specialist settings separate", () => {
  const config = businessWorkspaceNavigation("expenses", i18n.t)
  const operations = config.workspaces.find((group) => group.id === "operations")
  assert.equal(operations?.tabIds[0], "inbox")
  assert.ok(operations?.tabIds.includes("card-reconciliation"))
  assert.ok(config.overflow?.some(group => group.tabIds.includes("expense-settings")))
})

test("Documents keeps every file, knowledge and management destination reachable after grouping", () => {
  const config = businessWorkspaceNavigation("documents", i18n.t)
  const tab = (id: string): ModuleTab => ({ id, label: id, type: "custom" })
  const ids = ["dashboard", "documents", "my-files", "document-publications", "knowledge-base", "knowledge-categories", "document-folders", "documents-recycle-bin", "document-folders-trash", "document-templates", "mail-templates", "document-processing", "document-insights"]
  const result = resolveWorkspaceNavigation(ids.map(tab), config)
  assert.deepEqual(result.workspaces.map((group) => group.id), ["files", "knowledge", "templates"])
  assert.deepEqual(result.overflow.map((group) => group.id), ["manage", "overview"])
  assert.deepEqual(new Set([...result.workspaces, ...result.overflow].flatMap((group) => group.tabs.map((item) => item.id))), new Set(ids))
})

test("productivity navigation resolves only the authorized runtime destinations", () => {
  const tab = (id: string): ModuleTab => ({ id, label: id, type: "custom" })
  const filesOnly = resolveWorkspaceNavigation([tab("documents")], businessWorkspaceNavigation("documents", i18n.t))
  assert.deepEqual(filesOnly.workspaces.map((group) => group.id), ["files"])
  assert.deepEqual(filesOnly.overflow, [])
  const notificationsOnly = resolveWorkspaceNavigation([tab("notifications")], businessWorkspaceNavigation("messages", i18n.t))
  assert.deepEqual(notificationsOnly.workspaces.map((group) => group.id), ["notifications"])
  assert.deepEqual(notificationsOnly.overflow, [])
  const eventsOnly = resolveWorkspaceNavigation([tab("events")], businessWorkspaceNavigation("calendar", i18n.t))
  assert.equal(eventsOnly.workspaces[0]?.tabs[0]?.id, "events")
})

test("Purchasing keeps discrepancies alongside the order lines without adding a missing tab", () => {
  const config = businessWorkspaceNavigation("purchasing", i18n.t)
  for (const ids of [["orders", "lines"], ["orders", "lines", "discrepancies"]]) {
    const tabs: ModuleTab[] = ids.map(id => ({ id, label: id, type: "custom" }))
    const result = resolveWorkspaceNavigation(tabs, config)
    assert.equal(result.workspaces[0]?.id, "orders")
    assert.deepEqual(result.workspaces[0]?.tabs.map(tab => tab.id), ids)
    assert.deepEqual(result.overflow, [])
  }
})
