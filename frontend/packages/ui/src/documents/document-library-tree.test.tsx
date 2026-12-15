import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { DocumentLibraryTree } from "../../../../web/components/document-library-tree"

const controls = vi.hoisted(() => ({
  actor: "ab".repeat(32), company: 8, permissions: true, folders: true, companyNames: true,
}))

vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    identity: controls.actor, organizationId: 7, companyIds: [8, 9], activeCompanyId: controls.company, activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    currentUser: { id: controls.actor, name: "" }, permissionsReady: controls.permissions,
    checkPermission: (resource: string) => ({ allowed: resource === "document" || controls.folders }),
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({
  useCompanies: () => ({
    isSuccess: controls.companyNames,
    data: [
      { id: 8n, organizationId: 7n, parentId: 9n, name: "Riverside" },
      { id: 9n, organizationId: 7n, name: "Northstar" },
    ],
  }),
}))

const root = { organizationId: "7", companyId: "8", id: "1", name: "Purchases", parentId: null }
const folder = { ...root, id: "2", name: "Agreements", parentId: "1", parentPath: "Private label", documentCount: 400 }
const file = {
  id: "9007199254740993", name: "Terms", fileName: "terms.txt", mimetype: "text/plain", fileSize: 55,
  ownerId: { __identity__: "0x" + "AB".repeat(32) }, organizationId: 7, companyId: 8, folderId: 2, resModel: "purchase_order",
}
const props = {
  organizationId: 7n, companyId: 8n, documents: [file], folders: [root, folder],
  identityLabels: new Map([["ab".repeat(32), "Maya"]]),
}

afterEach(cleanup)
beforeEach(() => {
  Object.assign(controls, { actor: "ab".repeat(32), company: 8, permissions: true, folders: true, companyNames: true })
})

describe("My files", () => {
  it("uses the current company, real folder ancestry, owner and exact document link", () => {
    render(<DocumentLibraryTree {...props} />)
    expect(screen.getByText("Northstar")).toBeTruthy()
    expect(screen.getByText("Riverside")).toBeTruthy()
    const category = screen.getByText("Purchases / Agreements")
    expect(category.textContent).toContain("(1)")
    expect(screen.getByText("Maya")).toBeTruthy()
    expect(document.body.textContent).not.toContain("Private label")
    expect(screen.getByRole("link", { name: "Terms" }).getAttribute("href")).toBe("/documents/9007199254740993")
    const module = screen.getByText("Purchasing")
    fireEvent.click(module)
    expect(module.closest("details")?.open).toBe(false)
  })

  it("uses only the active actor's active company documents, excluding unsafe IDs and hidden ancestry", () => {
    const invalid = [
      { ownerId: "cd".repeat(32) }, { ownerId: null }, { organizationId: 13 }, { companyId: 9 },
      { companyId: null }, { isDeleted: true }, { folderId: "404" }, { folderId: "3" },
      { folderId: "4" }, { folderId: "5" }, { id: Number.MAX_SAFE_INTEGER + 2 },
    ].map((override, index) => ({ ...file, name: "Hidden", id: String(index + 10), ...override }))
    render(<DocumentLibraryTree {...props} documents={[file, ...invalid]} folders={[
      root, folder, { ...root, id: "3", isHidden: true }, { ...root, id: "4", parentId: "4" },
      { ...root, id: "5", companyId: "9" },
    ]} />)
    expect(screen.getAllByRole("link")).toHaveLength(1)
    expect(screen.queryByText("Hidden")).toBeNull()
    expect(screen.getByText("Purchases / Agreements").textContent).toContain("(1)")
  })

  it("shows owner-only unfiled files without cached folder or company names after permission changes", () => {
    const view = render(<DocumentLibraryTree {...props} />)
    controls.folders = false
    controls.companyNames = false
    view.rerender(<DocumentLibraryTree {...props} documents={[file, {
      id: "20", organization_id: "7", company_id: "8", owner_id: controls.actor, file_name: "Notes.pdf", folder_id: null,
    }]} />)
    expect(screen.getByText("Unfiled")).toBeTruthy()
    expect(screen.getByRole("link", { name: "Notes.pdf" })).toBeTruthy()
    expect(screen.queryByText("Northstar")).toBeNull()
    expect(screen.queryByText("Riverside")).toBeNull()
    expect(screen.queryByText("Terms")).toBeNull()
    expect(screen.queryByText("Purchases / Agreements")).toBeNull()
  })

  it("clears retained file rows on actor and company switches and while permissions reload", () => {
    const view = render(<DocumentLibraryTree {...props} />)
    controls.actor = "ef".repeat(32)
    view.rerender(<DocumentLibraryTree {...props} />)
    expect(screen.queryByText("Maya")).toBeNull()
    expect(screen.queryByText("Terms")).toBeNull()
    controls.actor = "ab".repeat(32)
    controls.company = 9
    view.rerender(<DocumentLibraryTree {...props} />)
    expect(screen.queryByText("Terms")).toBeNull()
    controls.company = 8
    controls.permissions = false
    view.rerender(<DocumentLibraryTree {...props} />)
    expect(screen.queryByText("Terms")).toBeNull()
  })
})
