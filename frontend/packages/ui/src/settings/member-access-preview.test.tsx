import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { SettingsRoleRecord, SettingsUserRecord } from "@lumiere/query-hooks/hooks/auth"
import { MemberAccessPreview } from "./member-access-preview"

const access = vi.hoisted(() => ({ allowed: true, requests: vi.fn() }))
vi.mock("../lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, checkPermission: () => ({ allowed: access.allowed }) }),
}))
vi.mock("@lumiere/query-hooks/hooks/stdb", () => ({
  useStdbQuery: (resource: string, org: bigint, options: { enabled: boolean }) => {
    if (options.enabled) access.requests(resource, org)
    return {
      isSuccess: true,
      isFetching: false,
      data: [{ subject: { User: "0xAB" }, resource: "financial_report", action: "Write", effect: "Deny" }],
    }
  },
}))

const member: SettingsUserRecord = {
  id: "ab",
  userOrgId: "5",
  primaryRoleId: "1",
  status: "active",
  companyId: "9",
  name: "Reader",
  email: "",
  roles: ["1"],
  roleAssignments: [],
  createdAt: "",
  updatedAt: "",
}
const role = (id: string, rawPermissions: string[]): SettingsRoleRecord => ({
  id,
  rawPermissions,
  permissions: [],
  name: id,
  isSystem: false,
  isActive: true,
  color: "blue",
  description: "",
  createdAt: "",
  updatedAt: "",
})
const roles = [
  role("1", ["module:reports:read"]),
  role("2", ["financial_report:create", "financial_report:write"]),
]
const preview = (user = member) => (
  <MemberAccessPreview organizationId={1n} member={user} roles={roles} proposedIds={["1", "2"]} active />
)
afterEach(() => {
  cleanup()
  access.allowed = true
  access.requests.mockClear()
})

describe("member access preview", () => {
  it("only requests authorized overrides on expansion and distinguishes denials", async () => {
    render(preview())
    expect(access.requests).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText(/Preview finance access.*Company 9/))
    await waitFor(() => expect(access.requests).toHaveBeenCalledWith("org-permissions", 1n))
    expect(screen.getAllByText("Denied financial_report:write")).toHaveLength(2)
    expect(screen.queryByText("Added")).toBeNull()
  })
  it("ignores cached policies without permission and labels the role-only estimate", async () => {
    access.allowed = false
    render(preview())
    fireEvent.click(screen.getByText(/Preview finance access/))
    expect(await screen.findByText(/Role grants only/)).toBeTruthy()
    expect(screen.getAllByText("Added")).toHaveLength(2)
    expect(access.requests).not.toHaveBeenCalled()
  })
  it("does not claim current access after an assignment expires", () => {
    render(preview({ ...member, roleAssignments: [{ assignmentId: "a", roleId: "2", expiresAtMs: 1 }] }))
    expect(screen.getByText(/An assignment expired/)).toBeTruthy()
    expect(screen.queryByText("Added")).toBeNull()
  })
})
