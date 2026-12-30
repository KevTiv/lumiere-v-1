import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { RoleManagement } from "./role-management"
import { UserManagement } from "./user-management"

const createRole = vi.fn()
const createInvite = vi.fn()
const users = [
  { id: "u1", name: "Amina", email: "amina@example.test", department: "Sales", status: "active", roles: ["7"], primaryRoleId: "7" },
]
const roles = [
  { id: "7", name: "Reader", color: "blue", permissions: [] },
  { id: "8", name: "Operator", color: "green", permissions: [] },
]

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string, options?: { name?: string }) => (options?.name ? `${key}:${options.name}` : key) }) }))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: () => ({ organizationId: 9 }) }))
vi.mock("@/lib/rbac-context", () => ({ useRBAC: () => ({ checkPermission: () => ({ allowed: true }) }) }))
vi.mock("@lumiere/stdb/browser-http", () => ({ stdbBrowserQuery: async () => [] }))
vi.mock("@lumiere/query-hooks/hooks/hr", () => ({ useEmployees: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/organization-company", () => ({ useCompanies: () => ({ data: [] }) }))
vi.mock("@lumiere/query-hooks/hooks/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lumiere/query-hooks/hooks/auth")>(),
  useSettingsRoles: () => ({ data: roles, refetch: vi.fn() }),
  useSettingsUsers: () => ({ data: users, refetch: vi.fn() }),
  useCreateRole: () => ({ mutateAsync: createRole }),
  useCreateUserInvite: () => ({ mutateAsync: createInvite }),
  useUpdateRole: () => ({}),
  useGrantFieldPermission: () => ({}),
  useRevokeFieldPermission: () => ({}),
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

const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
const keepEditing = () => fireEvent.click(screen.getByTestId("discard-changes-keep"))
const discard = () => fireEvent.click(screen.getByTestId("discard-changes-confirm"))
const gone = () => waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

it("protects role edits from Escape and Cancel, and reopens clean after a discard", async () => {
  render(<RoleManagement />)
  const open = async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "settings.roles.edit" })[0]!)
    return within(await screen.findByRole("dialog"))
  }
  await open()
  escape()
  await gone()

  let dialog = await open()
  fireEvent.change(dialog.getByLabelText("settings.roles.roleName"), { target: { value: "Auditor" } })
  escape()
  expect(document.activeElement).toBe(screen.getByTestId("discard-changes-keep"))
  keepEditing()
  expect(dialog.getByLabelText("settings.roles.roleName")).toHaveProperty("value", "Auditor")
  fireEvent.click(dialog.getByRole("button", { name: "common.cancel" }))
  discard()
  await gone()

  dialog = await open()
  expect(dialog.getByLabelText("settings.roles.roleName")).toHaveProperty("value", "Reader")
  fireEvent.click(dialog.getByRole("button", { name: "Dashboards" }))
  fireEvent.click(await dialog.findByRole("button", { name: "Settings settings.roles.actions.read" }))
  escape()
  expect(screen.getByTestId("discard-changes-dialog")).toBeTruthy()
})

it("protects a half-written conflict rule", async () => {
  render(<RoleManagement />)
  const open = async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings.roles.sod.addRule" }))
    return within(await screen.findByRole("dialog"))
  }
  await open()
  escape()
  await gone()
  const dialog = await open()
  fireEvent.change(dialog.getAllByRole("textbox")[0]!, { target: { value: "invoice:create" } })
  escape()
  keepEditing()
  expect(dialog.getAllByRole("textbox")[0]).toHaveProperty("value", "invoice:create")
  escape()
  discard()
  await gone()
})

it("protects an unsent invitation", async () => {
  render(<UserManagement />)
  const open = async () => {
    fireEvent.click(screen.getByRole("button", { name: "settings.users.addUser" }))
    return within(await screen.findByRole("dialog"))
  }
  await open()
  escape()
  await gone()
  let dialog = await open()
  fireEvent.change(dialog.getByLabelText("settings.users.email"), { target: { value: "a@example.test" } })
  escape()
  keepEditing()
  expect(dialog.getByLabelText("settings.users.email")).toHaveProperty("value", "a@example.test")
  escape()
  discard()
  await gone()
  dialog = await open()
  expect(dialog.getByLabelText("settings.users.email")).toHaveProperty("value", "")
})

it("names the row actions and the delete button after their person and role", () => {
  render(<UserManagement />)
  expect(screen.getByRole("button", { name: "settings.users.actionsFor:Amina" })).toBeTruthy()
  cleanup()
  render(<RoleManagement />)
  expect(screen.getByRole("button", { name: "settings.roles.deleteRole:Reader" })).toBeTruthy()
})
