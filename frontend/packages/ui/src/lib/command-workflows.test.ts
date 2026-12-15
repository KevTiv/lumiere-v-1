import { cleanup, renderHook } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { useCommandWorkflows } from "./command-workflows"
import { buildNavGroups } from "./navigation-catalog"

const access = vi.hoisted(() => ({
  denied: new Set<string>(),
  companyId: 7,
  permissionsReady: true,
  administrator: true,
  actor: "user",
  farmEnabled: true,
  translations: new Map<string, string>(),
}))

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options: { defaultValue: string }) => access.translations.get(key) ?? options.defaultValue,
  }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    identity: "user", organizationId: 3, activeCompanyId: access.companyId, companyIds: [7, 8], activeCompanyReady: true,
  }),
}))
vi.mock("./rbac-context", () => ({
  useRBAC: () => ({
    currentUser: { id: access.actor },
    isAdmin: () => access.administrator,
    permissionsReady: access.permissionsReady,
    checkPermission: (resource: string, action: string) => ({ allowed: !access.denied.has(`${resource}:${action}`) }),
  }),
}))
function useWorkflowLinks() {
  const groups = buildNavGroups((key) => key, {
    workspaceProfile: "finance-alpha",
    farmOperationsEnabled: access.farmEnabled,
  })
  return useCommandWorkflows(groups, true)
}

beforeEach(() => {
  access.denied.clear()
  access.translations.clear()
  access.companyId = 7
  access.administrator = true
  access.actor = "user"
  access.farmEnabled = true
  access.permissionsReady = true
})
afterEach(cleanup)

describe("workflow destinations", () => {
  it("resolves role-specific phrases to the owning review, queue or form", () => {
    const { result } = renderHook(useWorkflowLinks)
    const destination = (phrase: string) => result.current.find((entry) => entry.aliases.includes(phrase))?.href
    expect(destination("invite user")).toBe("/settings?section=users")
    expect(destination("failed runs")).toBe("/workflows?tab=deadLetters")
    expect(destination("my approvals")).toBe("/approvals")
    expect(destination("count stock")).toBe("/warehouse?tab=cycle-wizard")
    expect(destination("review count")).toBe("/warehouse?tab=cycle-counts")
    expect(destination("close register")).toBe("/pos?tab=admin")
    expect(destination("edit template")).toBe("/settings?section=form-config")
    expect(destination("review payslips")).toBe("/hr?tab=payslips")
    expect(destination("open jobs")).toBe("/farm-batches?jobs=open")
    expect(destination("late deliveries")).toBe("/distributor?stage=overdue-dispatches")
    expect(destination("quality check")).toBe("/manufacturing?tab=orders")
    expect(destination("import flock")).toBe("/farm-batches/import?companyId=7#start-import")
    expect(destination("import data")).toBe("/settings?section=imports")
    expect(destination("validate hours")).toBe("/projects?tab=timesheet-review")
    expect(destination("pending bids")).toBe("/proposals?tab=proposal-review")
    expect(destination("review hold")).toBe("/documents?tab=documents")
    expect(destination("service")).toBe("/fleet?tab=fleet-vehicles")
    expect(destination("new event")).toBe("/calendar?create=event")
    const keys = result.current.map(({ key }) => key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it.each(["pos_session:write", "pos_session:close", "pos_config:read"])("keeps the POS list without offering closure when %s is denied", (denied) => {
    access.denied.add(denied)
    const { result } = renderHook(useWorkflowLinks)
    const sessions = result.current.find(({ key }) => key === "posSessions")
    expect(sessions?.href).toBe("/pos?tab=admin")
    expect(sessions?.aliases).not.toContain("close register")
  })

  it("drops shortcut and queue suggestions during scope or access changes", () => {
    const { result, rerender } = renderHook(useWorkflowLinks)
    expect(result.current.length).toBeGreaterThan(0)
    access.permissionsReady = false
    rerender()
    expect(result.current).toEqual([])
    access.permissionsReady = true
    access.actor = "other"
    rerender()
    expect(result.current).toEqual([])
    access.actor = "user"
    access.companyId = 9
    rerender()
    expect(result.current).toEqual([])
  })

  it("honors operation permissions, settings admission and both company add-ons", () => {
    const { result, rerender } = renderHook(useWorkflowLinks)
    access.denied.add("stock_picking:read")
    access.denied.add("calendar_event:create")
    access.denied.add("stock_cycle_count:write")
    access.denied.add("farm_batch:create")
    access.administrator = false
    rerender()
    const keys = result.current.map(({ key }) => key)
    expect(keys).toContain("deliveryExceptions")
    expect(keys).toContain("cycleCount")
    for (const key of ["lateDeliveries", "newEvent", "reviewCount", "farmBatch", "farmImport", "roles", "users", "forms"]) {
      expect(keys).not.toContain(key)
    }
    access.denied.clear()
    access.denied.add("dashboard:settings:read")
    access.farmEnabled = false
    access.companyId = 8
    rerender()
    expect(result.current.some(({ key }) => key === "imports")).toBe(false)
    expect(result.current.some(({ surfaceId }) => surfaceId === "farm-batches")).toBe(false)
    expect(result.current.some(({ key }) => key === "deliveryExceptions")).toBe(true)
    access.denied.add("sale_order:read")
    rerender()
    expect(result.current.some(({ surfaceId }) => surfaceId === "distributor")).toBe(false)
  })

  it("resolves labels and aliases in the active language", () => {
    const { result, rerender } = renderHook(useWorkflowLinks)
    access.translations.set("commandPalette.workflows.lowStock.label", "Stock faible")
    access.translations.set("commandPalette.workflows.lowStock.aliases", "stock faible|alertes de stock")
    rerender()
    expect(result.current.find(({ key }) => key === "lowStock")).toMatchObject({
      label: "Stock faible", aliases: ["stock faible", "alertes de stock"],
      href: "/warehouse?tab=stock&ownerQueue=low-stock",
    })
  })
})
