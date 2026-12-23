import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { chooseSelectValue, installSelectDomShims } from "../components/select-test-utils"
import { DashboardAudiencePreview } from "../../../../web/app/(modules)/reports/dashboard-audience-preview"
import { CrmDuplicateContacts } from "../../../../web/lib/crm-duplicate-contacts-panel"

const access = vi.hoisted(() => ({ read: true, write: true, submit: vi.fn() }))
vi.mock("@lumiere/query-hooks/hooks/crm", () => ({
  useFindDuplicateContacts: () => ({ isPending: false }),
  useMergeContacts: () => ({ isPending: false, mutateAsync: access.submit }),
}))
vi.mock("@lumiere/query-hooks/hooks/ai-forms", () => ({
  useAiFormSuggest: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock("../lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    currentUser: { id: "operator" },
    checkPermission: (_: string, action: "read" | "write") => ({ allowed: access[action] }),
  }),
}))

afterEach(() => {
  cleanup()
  access.read = access.write = true
  access.submit.mockReset()
})

it("shows equal-size audience replacements without listing unchanged users or roles", () => {
  const current = { expectedUsers: ["a".repeat(64), "b".repeat(64)], expectedGroups: ["7", "9007199254740993"] }
  const next = { expectedUsers: ["b".repeat(64), "c".repeat(64)], expectedGroups: ["9", "7"] }
  const { rerender } = render(<DashboardAudiencePreview current={current} next={next} />)
  const diff = screen.getByTestId("history-field-diff")
  expect(diff.textContent).not.toContain("b".repeat(64))
  expect(diff.textContent).toContain("a".repeat(64))
  expect(diff.textContent).toContain("c".repeat(64))
  expect(diff.querySelectorAll('[data-diff-mark="removed"]')[1]?.textContent).toContain("9007199254740993")
  expect(diff.querySelectorAll('[data-diff-mark="added"]')[1]?.textContent).toContain("9")
  rerender(<DashboardAudiencePreview current={current} next={{ ...current, expectedGroups: [...current.expectedGroups].reverse() }} />)
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  rerender(<DashboardAudiencePreview current={current} next={{ ...current, expectedUsers: [] }} />)
  expect(screen.getByTestId("history-field-diff").querySelector('[data-diff-mark="added"]')).toBeNull()
})

const contacts = ["42", "9007199254740993"].map(id => ({
  id, companyId: 7n, organizationId: 3n, name: "Paper Supply", email: "hello@paper.example",
}))
const props = { companyId: 7n, organizationId: 3, contacts, state: { status: "ready" as const } }

function openMerge() {
  installSelectDomShims()
  const view = render(<CrmDuplicateContacts {...props} />)
  fireEvent.click(screen.getByTestId("crm-duplicate-merge-42-9007199254740993"))
  return view
}

it("distinguishes identical contact labels and submits the exact pair shown", async () => {
  openMerge()
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  chooseSelectValue(await screen.findByRole("combobox"), "42")
  const diff = await screen.findByTestId("history-field-diff")
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("#9007199254740993")
  expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain("#42")
  expect(access.submit).not.toHaveBeenCalled()
  chooseSelectValue(screen.getByRole("combobox"), "9007199254740993")
  expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain("#42")
  fireEvent.submit(screen.getByRole("combobox").closest("form")!)
  await waitFor(() => expect(access.submit).toHaveBeenCalledWith({ sourceContactId: 42n, targetContactId: 9007199254740993n }))
})

it("drops a stale pair and hides cached contacts after an access change", async () => {
  const { rerender } = openMerge()
  chooseSelectValue(await screen.findByRole("combobox"), "42")
  await screen.findByTestId("history-field-diff")
  rerender(<CrmDuplicateContacts {...props} contacts={contacts.map(row => ({ ...row }))} />)
  expect(screen.getByTestId("history-field-diff")).toBeTruthy()
  rerender(<CrmDuplicateContacts {...props} contacts={contacts.slice(1)} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  rerender(<CrmDuplicateContacts {...props} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  fireEvent.click(screen.getByTestId("crm-duplicate-merge-42-9007199254740993"))
  access.read = false
  rerender(<CrmDuplicateContacts {...props} />)
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(screen.queryByTestId("crm-duplicates-list")).toBeNull()
  expect(access.submit).not.toHaveBeenCalled()
})
