import { describe, expect, it } from "vitest"
import { buildNavGroups } from "./navigation-catalog"
import { formRegistry } from "../forms/config/registry"
import {
  isWorkspaceFormModuleVisible,
  isWorkspaceHrefVisible,
  isWorkspaceImportTargetVisible,
  isWorkspaceSurfaceVisible,
} from "./workspace-profile"

const ids = (options: Parameters<typeof buildNavGroups>[1]) =>
  buildNavGroups((key) => key, options).flatMap((group) => group.items.map((item) => item.surfaceId))

describe("Finance Alpha global discovery", () => {
  it("includes the expanded workspaces and removes empty groups", () => {
    expect(ids({ workspaceProfile: "finance-alpha" }).sort()).toEqual([
      "accounting", "approvals", "calendar", "crm", "documents", "expenses", "fleet", "forensics", "helpdesk", "inventory",
      "overview", "purchasing", "reports", "sales", "settings", "subscriptions", "tasks",
      "workflows", "manufacturing", "distributor", "pos", "proposals", "projects", "hr", "ai-skills",
    ].sort())
    // Its tools live in Reports, Inventory, Approvals and Settings; old links still open.
    expect(isWorkspaceSurfaceVisible("finance-alpha", "ai-harness")).toBe(true)
    expect(ids({ workspaceProfile: "finance-alpha", isAdmin: false })).not.toContain("forensics")
    expect(ids({ workspaceProfile: "finance-alpha", isAdmin: true })).toContain("forensics")
    expect(buildNavGroups((key) => key, { workspaceProfile: "finance-alpha" })
      .every((group) => group.items.length > 0)).toBe(true)
    expect(isWorkspaceSurfaceVisible("finance-alpha", "unknown-module")).toBe(false)
  })

  it("intersects with existing first-org admission instead of granting access", () => {
    const firstOrg = ids({ firstOrgProfile: true, isAdmin: true })
    const finance = ids({ workspaceProfile: "finance-alpha" })
    expect(ids({ workspaceProfile: "finance-alpha", firstOrgProfile: true, isAdmin: true }))
      .toEqual(firstOrg.filter((id) => finance.includes(id)))
  })

  it("hides deferred Alpha features across discovery and Settings while keeping the full profile available", () => {
    const finance = ids({ workspaceProfile: "finance-alpha" })
    for (const id of ["messages", "iot", "journal", "notebook"]) {
      expect(finance).not.toContain(id)
      expect(isWorkspaceSurfaceVisible("finance-alpha", id)).toBe(false)
      expect(isWorkspaceSurfaceVisible("full", id)).toBe(true)
    }
    expect(isWorkspaceHrefVisible("finance-alpha", "/messages/42?tab=activity")).toBe(false)
    expect(isWorkspaceHrefVisible("full", "/messages/42?tab=activity")).toBe(true)
    expect(isWorkspaceFormModuleVisible("finance-alpha", "journal")).toBe(false)
    expect(isWorkspaceFormModuleVisible("full", "journal")).toBe(true)
    expect(isWorkspaceSurfaceVisible("finance-alpha", "ai-assistant")).toBe(true)
  })

  it("filters Settings forms without removing runtime forms for linked workflows", () => {
    const modules = formRegistry.getModules()
    const visible = modules.filter((module) => isWorkspaceFormModuleVisible("finance-alpha", module.id))
    expect(visible.map((module) => module.id)).toContain("accounting")
    expect(visible.map((module) => module.id)).toContain("documents")
    expect(isWorkspaceFormModuleVisible("finance-alpha", "fleet")).toBe(true)
    expect(isWorkspaceFormModuleVisible("finance-alpha", "products")).toBe(true)
    expect(isWorkspaceFormModuleVisible("finance-alpha", "warehouse")).toBe(true)
    expect(visible.map((module) => module.id)).toContain("inventory")
    for (const id of ["hr", "projects", "manufacturing", "proposals", "helpdesk"]) {
      expect(visible.map((module) => module.id)).toContain(id)
    }
    for (const id of ["forensic"]) {
      expect(visible.map((module) => module.id)).not.toContain(id)
      expect(formRegistry.getByModule(id).length).toBeGreaterThan(0)
    }
    expect(formRegistry.getModules()).toEqual(modules)
  })

  it("includes supported HR, Projects, and Manufacturing imports", () => {
    for (const key of ["product", "stock_location", "contact", "hr_employee", "hr_department", "account_move", "expense", "subscription", "task", "project", "timesheet", "hr_leave", "hr_payslip", "hr_contract", "manufacturing_order", "bom", "workcenter"]) {
      expect(isWorkspaceImportTargetVisible("finance-alpha", key)).toBe(true)
    }
    for (const key of ["stock_quant", "warehouse", "helpdesk_ticket", "helpdesk_team", "unknown"]) {
      expect(isWorkspaceImportTargetVisible("finance-alpha", key)).toBe(false)
    }
  })

  it("leaves full-profile consumers intact and applies href filtering only to discovery", () => {
    expect(ids({})).toContain("inventory")
    expect(ids({ workspaceProfile: "full" })).toEqual(ids({}))
    expect(isWorkspaceHrefVisible("finance-alpha", "/accounting?tab=assets")).toBe(true)
    expect(isWorkspaceHrefVisible("finance-alpha", "/inventory/transfers/1")).toBe(true)
    expect(isWorkspaceHrefVisible("full", "/inventory/transfers/1")).toBe(true)
    expect(isWorkspaceHrefVisible("finance-alpha", "/products?tab=categories")).toBe(true)
    expect(isWorkspaceHrefVisible("finance-alpha", "/warehouse?tab=stock")).toBe(true)
    expect(isWorkspaceHrefVisible("finance-alpha", "/fleet/vehicles/1?tab=service")).toBe(true)
  })

  it("consolidates Inventory into one navigation entry while keeping Activity log labeled cleanly", () => {
    const full = ids({ workspaceProfile: "full" })
    const alpha = ids({ workspaceProfile: "finance-alpha" })
    expect(full.filter((id) => id === "products")).toHaveLength(0)
    expect(full.filter((id) => id === "warehouse")).toHaveLength(0)
    expect(full.filter((id) => id === "inventory")).toHaveLength(1)
    expect(alpha.filter((id) => id === "products")).toHaveLength(0)
    expect(alpha.filter((id) => id === "warehouse")).toHaveLength(0)
    expect(alpha.filter((id) => id === "inventory")).toHaveLength(1)
    expect(alpha).toContain("fleet")
    expect(alpha).toContain("helpdesk")
    expect(alpha).not.toContain("map")
    const forensicsItem = buildNavGroups(
      (key, opts) => opts?.defaultValue ?? key,
      { workspaceProfile: "finance-alpha", isAdmin: true },
    ).flatMap((g) => g.items).find((i) => i.surfaceId === "forensics")
    expect(forensicsItem).toMatchObject({
      label: "Activity log",
      href: "/forensics",
      resource: "admin:audit-log",
    })
  })
})
