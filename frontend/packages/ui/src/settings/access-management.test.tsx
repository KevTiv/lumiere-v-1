import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { RoleManagement } from "./role-management"
import { UserManagement } from "./user-management"

const createRole = vi.fn()
const createInvite = vi.fn()
const roles = [
  { id: "7", name: "Reader", color: "blue", permissions: [] },
  { id: "8", name: "Operator", color: "green", permissions: [] },
]

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ organizationId: 9 }) }))
vi.mock("@/lib/rbac-context", () => ({ useRBAC: () => ({ checkPermission: () => ({ allowed: true }) }) }))
vi.mock("@lumiere/query-hooks/hooks/hr", () => ({ useEmployees: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({ useCompanies: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lumiere/query-hooks/hooks/auth")>(),
  useSettingsRoles: () => ({ data: roles, refetch: vi.fn() }),
  useSettingsUsers: () => ({ data: [], refetch: vi.fn() }),
  useCreateRole: () => ({ mutateAsync: createRole }),
  useCreateUserInvite: () => ({ mutateAsync: createInvite }),
  useUpdateRole: () => ({}),
  useSodConflictRules: () => ({ data: [] }),
  useCreateSodConflictRule: () => ({}),
  useUpdateSodConflictRule: () => ({}),
  useSetMemberAccess: () => ({}),
  useAddOrgMember: () => ({}),
  useAddUserToOrganization: () => ({}),
  useUpdateOrgMemberDetails: () => ({}),
  useUpdateOrgMemberRole: () => ({}),
  useRemoveUserFromOrganization: () => ({}),
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it("creates a role with read access to Settings without granting manage access", async () => {
  render(<RoleManagement />)
  fireEvent.click(screen.getByRole("button", { name: "settings.roles.createRole" }))
  const dialog = within(await screen.findByRole("dialog"))
  fireEvent.change(dialog.getByLabelText("settings.roles.roleName"), { target: { value: "Viewer" } })
  fireEvent.click(dialog.getByRole("button", { name: "Dashboards" }))
  const read = await dialog.findByRole("button", { name: "Settings settings.roles.actions.read" })
  fireEvent.click(read)
  expect(read.getAttribute("aria-pressed")).toBe("true")
  expect(dialog.getByRole("button", { name: "Settings settings.roles.actions.manage" }).getAttribute("aria-pressed")).toBe("false")
  expect(createRole).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByRole("button", { name: "settings.roles.createRole" }))
  await waitFor(() => expect(createRole).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: "Viewer", permissions: ["dashboard:settings:read"] }),
  ))
})

it("requires a role, then invites with only the final selected role", async () => {
  vi.stubGlobal("PointerEvent", MouseEvent)
  render(<UserManagement />)
  fireEvent.click(screen.getByRole("button", { name: "settings.users.addUser" }))
  const dialog = within(await screen.findByRole("dialog"))
  const email = "operator@example.test"
  fireEvent.change(dialog.getByLabelText("settings.users.email"), { target: { value: email } })
  const save = dialog.getByTestId("settings-user-save")
  fireEvent.click(save)
  expect((await dialog.findByRole("alert")).textContent).toContain("Choose one initial role")
  expect(createInvite).not.toHaveBeenCalled()
  fireEvent.click(dialog.getByTestId("settings-user-role-7"))
  fireEvent.click(dialog.getByTestId("settings-user-role-8"))
  fireEvent.click(save)
  await waitFor(() => expect(createInvite).toHaveBeenCalledExactlyOnceWith({ email, roleId: "8" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
})
