import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { SkillUserAccessPanel } from "../../../../web/app/(modules)/ai-skills/skill-user-access-panel"
import type { RecordPickerProps } from "../components/record-picker"

const { apiFetch, access } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  access: { identity: "owner", directory: true },
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    currentUser: { id: access.identity },
    checkPermission: () => ({ allowed: access.directory }),
  }),
}))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({ identity: access.identity, organizationId: 7 }),
}))
vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
vi.mock("@lumiere/ui", async () => ({
  Button: (await import("../components/button")).Button,
  Label: (await import("../components/label")).Label,
}))
vi.mock("@lumiere/ui/components/record-picker", () => ({
  RecordPicker: ({ id, disabled, value, options, onChange }: RecordPickerProps) => (
    <select id={id} disabled={disabled} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="" />
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  ),
}))

const memberId = "ab".repeat(32)
const member = {
  identity: memberId,
  isActive: true,
  name: "Alex",
  membership: { userIdentity: memberId, organizationId: 7, isActive: true },
}
const skill = "invoice_review"
const panel = () => <SkillUserAccessPanel organizationId={7} skills={[]} />

async function openMember(revoked = false, missing = false) {
  const state = { revoked }
  apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.startsWith("/api/settings/users")) return Response.json({ data: [member] })
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body))
      state.revoked = body.revoked
      return Response.json(body)
    }
    const selected = url.includes("?skillKey=")
    return Response.json({
      builtInSkillKeys: missing && selected ? [] : [skill],
      revokedUserIdentities: selected && state.revoked ? [memberId] : [],
    })
  })
  const client = new QueryClient()
  const view = render(panel(), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  const pick = await screen.findByLabelText("aiSkills.userAccess.skill")
  fireEvent.change(pick, { target: { value: skill } })
  await screen.findByRole("option", { name: /Alex/ })
  fireEvent.change(screen.getByLabelText("aiSkills.userAccess.person"), {
    target: { value: memberId },
  })
  return { state, view }
}

const writes = () => apiFetch.mock.calls.filter(([, init]) => init?.method === "PUT")

afterEach(() => {
  cleanup()
  apiFetch.mockReset()
  access.directory = true
  access.identity = "owner"
})

it.each([false, true])(
  "shows the reviewed override and writes only the selected person and skill (%s)",
  async (revoked) => {
    await openMember(revoked)
    const diff = await screen.findByTestId("history-field-diff")
    expect(diff.textContent).toContain(`Alex · ${skill}`)
    expect(diff.textContent).not.toContain(memberId)
    const original = revoked ? "aiSkills.userAccess.revoked" : "aiSkills.userAccess.defaultAccess"
    const proposed = revoked ? "aiSkills.userAccess.defaultAccess" : "aiSkills.userAccess.revoked"
    expect(diff.querySelector('[data-diff-mark="removed"]')?.textContent).toContain(original)
    expect(diff.querySelector('[data-diff-mark="added"]')?.textContent).toContain(proposed)
    expect(writes()).toHaveLength(0)
    const name = revoked ? "aiSkills.userAccess.restore" : "aiSkills.userAccess.revoke"
    fireEvent.click(screen.getByRole("button", { name }))
    await waitFor(() => expect(writes()).toHaveLength(1))
    expect(JSON.parse(writes()[0]![1].body)).toEqual({
      skillKey: skill,
      userIdentity: memberId,
      revoked: !revoked,
    })
    await waitFor(() =>
      expect(
        screen.getByTestId("history-field-diff").querySelector('[data-diff-mark="removed"]')
          ?.textContent,
      ).toContain(proposed),
    )
  },
)

it("cancels the update if the member override changed before submission", async () => {
  const { state } = await openMember()
  await screen.findByTestId("history-field-diff")
  state.revoked = true
  fireEvent.click(screen.getByRole("button", { name: "aiSkills.userAccess.revoke" }))
  await screen.findByText("aiSkills.userAccess.saveError")
  expect(writes()).toHaveLength(0)
})

it("never guesses default access from an incomplete catalog or a restricted directory", async () => {
  const { view } = await openMember(false, true)
  await screen.findByText("aiSkills.userAccess.accessError")
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  access.directory = false
  view.rerender(panel())
  expect(screen.queryByText(/Alex/)).toBeNull()
  expect(writes()).toHaveLength(0)
})

it("clears the reviewed person and skill on a session change", async () => {
  const { view } = await openMember()
  await screen.findByTestId("history-field-diff")
  access.identity = "another"
  view.rerender(panel())
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText(/Alex/)).toBeNull()
  expect(writes()).toHaveLength(0)
})
