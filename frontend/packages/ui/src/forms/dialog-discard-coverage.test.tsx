import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { ReactNode } from "react"
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest"
import { OrgPermissionsPanel } from "../../../../web/app/(modules)/settings/admin-governance-panels"
import { TaskAssigneesDialog } from "../../../../web/app/(modules)/tasks/task-assignees-dialog"
import { CrmRecordChatterDialog } from "../crm-components/crm-record-chatter"
import { UserCustomFields } from "../settings/user-custom-fields"

const ME = "a".repeat(64)
const OTHER = "b".repeat(64)

vi.mock("@lumiere/i18n", () => {
  const t = (key: string) => key
  return { useTranslation: () => ({ t }) }
})
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ organizationId: 7, identity: ME, activeCompanyReady: true }),
}))
vi.mock("@/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, currentUser: { id: ME }, roles: [], policies: [], checkPermission: () => ({ allowed: true }) }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({ permissionsReady: true, currentUser: { id: ME }, roles: [], policies: [], checkPermission: () => ({ allowed: true }) }),
}))
// The package index pulls in app-only modules; the panel needs just these parts of it.
vi.mock("@lumiere/ui", async () => ({
  ...await import("../components/button"),
  ...await import("../components/dialog"),
  ...await import("@lumiere/ui/lib/rbac-context"),
  FormModal: () => null,
}))
vi.mock("@lumiere/stdb/browser-http", () => ({
  stdbBrowserQuery: async (resource: string) =>
    resource === "form-configs"
      ? [{ id: 1, organizationId: 7, moduleId: "accounting", formId: "invoice", name: "Invoice", isActive: true }]
      : [],
}))
vi.mock("@lumiere/stdb/client-ui-bridge", () => ({}))
vi.mock("@lumiere/query-hooks/hooks/use-operating-company", () => ({ useOperatingCompanyId: () => 2 }))
vi.mock("@lumiere/query-hooks/hooks/projects", () => ({
  useAssignTaskUsers: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTaskAssignees: () => ({
    data: [{ id: ME, name: "Amina" }, { id: OTHER, name: "Joel" }],
    isSuccess: true, isError: false, isFetching: false,
  }),
}))
vi.mock("@lumiere/query-hooks/hooks/task-assignment", () => ({ taskIdentityHex: (value: unknown) => String(value) }))
vi.mock("@lumiere/query-hooks/hooks/messages", () => ({ usePostMessage: () => ({ mutateAsync: vi.fn() }) }))
vi.mock("@lumiere/query-hooks/hooks/crm", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lumiere/query-hooks/hooks/crm")>(),
  useCreateActivity: () => ({}),
  useCompleteActivity: () => ({}),
}))
vi.mock("@lumiere/query-hooks/hooks/stdb", () => ({
  useStdbQuery: () => ({ data: [], isSuccess: true, isError: false, isLoading: false, status: "success" }),
}))
vi.mock("@lumiere/query-hooks/hooks/auth", async (importOriginal) => ({
  ...await importOriginal<typeof import("@lumiere/query-hooks/hooks/auth")>(),
  useSettingsRoles: () => ({ data: [{ id: "7", name: "Reader" }] }),
  useSettingsUsers: () => ({ data: [] }),
}))
vi.mock("./hooks/use-form-config", () => ({
  useUserCustomFields: () => ({ customFields: [], addCustomField: vi.fn(), removeCustomField: vi.fn(), isLoading: false }),
}))

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal("PointerEvent", MouseEvent)
  Element.prototype.scrollIntoView = () => {}
})
afterEach(cleanup)

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>
)
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
const prompt = () => screen.queryByTestId("discard-changes-dialog")

/** Untouched: closes. Changed: asks, keeps the value on Keep editing, closes on Discard. */
async function expectProtected(open: () => Promise<HTMLElement>, change: (dialog: HTMLElement) => void, closed: () => void) {
  await open()
  escape()
  expect(prompt()).toBeNull()
  await waitFor(closed)

  cleanup()
  const dialog = await open()
  change(dialog)
  escape()
  expect(prompt()).not.toBeNull()
  expect(document.activeElement).toBe(screen.getByTestId("discard-changes-keep"))
  fireEvent.click(screen.getByTestId("discard-changes-keep"))
  expect(prompt()).toBeNull()
  escape()
  fireEvent.click(screen.getByTestId("discard-changes-confirm"))
  await waitFor(closed)
}

const gone = () => expect(screen.queryByRole("dialog")).toBeNull()

describe("dialogs outside FormModal ask before losing edits", () => {
  it("direct permission grant, whose first role is preselected", async () => {
    await expectProtected(async () => {
      render(<OrgPermissionsPanel organizationId={7} />, { wrapper })
      fireEvent.click(screen.getByTestId("settings-permissions-grant"))
      return screen.findByRole("dialog")
    }, (dialog) => {
      fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "sale_order" } })
    }, gone)
  })

  it("custom field", async () => {
    await expectProtected(async () => {
      render(<UserCustomFields />, { wrapper })
      const add = screen.getAllByRole("button", { name: /addField|createField|customFields/ })[0]!
      await waitFor(() => expect(add).toHaveProperty("disabled", false))
      fireEvent.click(add)
      return screen.findByRole("dialog")
    }, (dialog) => {
      fireEvent.change(within(dialog).getAllByRole("textbox")[0]!, { target: { value: "Plot number" } })
    }, gone)
  })

  it("task assignment", async () => {
    let onClose = vi.fn()
    await expectProtected(async () => {
      onClose = vi.fn()
      render(
        <TaskAssigneesDialog organizationId={7n} task={{ id: 1n, companyId: 2n, name: "Shelving", userIds: [ME] } as never} onClose={onClose} />,
        { wrapper },
      )
      return screen.findByRole("dialog")
    }, (dialog) => {
      fireEvent.click(within(dialog).getAllByRole("checkbox")[1]!)
    }, () => expect(onClose).toHaveBeenCalledOnce())
  })

  it("record notes", async () => {
    let onOpenChange = vi.fn()
    await expectProtected(async () => {
      onOpenChange = vi.fn()
      render(
        <CrmRecordChatterDialog open onOpenChange={onOpenChange} organizationId={7} resModel="lead" resId={5n} />,
        { wrapper },
      )
      return screen.findByRole("dialog")
    }, (dialog) => {
      fireEvent.change(within(dialog).getAllByRole("textbox")[0]!, { target: { value: "Called the buyer" } })
    }, () => expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false))
  })
})
