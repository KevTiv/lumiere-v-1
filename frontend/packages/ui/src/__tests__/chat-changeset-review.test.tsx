import type { ReactNode } from "react"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, expect, it, vi } from "vitest"
import { apiFetch } from "../../../../web/lib/api-fetch"
import { ChatImportReceipt } from "../../../../web/lib/chat-import-receipt"
import type { Changeset, Review } from "../../../../web/lib/changeset-review/model"

vi.mock("@lumiere/i18n", () => ({
  formattingLocale: () => "en-US",
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}))
vi.mock("@lumiere/ui", () => ({
  CurrencyFormatProvider: ({ children }: { children: ReactNode }) => children,
}))
vi.mock("@lumiere/query-hooks/hooks/settings", () => ({ useCurrencies: () => ({ data: [] }) }))
vi.mock("@lumiere/ui/ai-chat/import-task-status-card", () => ({
  ImportTaskStatusCard: ({ onRefresh }: { onRefresh: () => void }) => (
    <button onClick={onRefresh}>Saved receipt</button>
  ),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch: vi.fn() }))
vi.mock("@lumiere/erp-session", () => ({ useErpSession: vi.fn() }))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({ useRBAC: vi.fn() }))
vi.mock("../../../../web/lib/module-backfill-navigation", () => ({
  moduleBackfillReadScope: vi.fn(),
}))

const scope = {
  identity: "reviewer",
  companyId: 4097,
  organizationId: 7,
  conversationKey: "reopened",
}
const taskId = "a".repeat(32)
const groupId = "b".repeat(64)
const revision = "c".repeat(64)
const selection = "d".repeat(64)
const ids = { requestId: taskId, companyId: "4097", organizationId: "7" }
const task = {
  ...ids,
  conversationKey: "original",
  status: "needs_review",
  handoff: {
    creator: "owner",
    recipient: "reviewer",
    revision: 5,
    canReview: true,
    canManage: false,
  },
  decision: {
    id: taskId + ":purpose",
    revision: 2,
    status: "approved",
    question: "Prepare?",
    options: [{ id: "prepare_import", label: "Prepare import" }],
    allowOther: true,
    selectedOptionId: "prepare_import",
    otherText: null,
    decisionId: "f".repeat(32),
  },
  decisionReceipt: null,
  decisionHistory: [],
  warnings: [],
  error: null,
  createdAt: "2026-01-15T12:00:00Z",
  files: [{ fileName: "report.xlsx", size: 9, sha256: "e".repeat(64), ordinal: 0 }],
  reviews: [
    {
      id: "12",
      title: "Report",
      targetEntity: "source_observation",
      total: 1,
      pending: 1,
      confirmed: 0,
      excluded: 0,
    },
  ],
}
const workflow = { ...ids, version: 1, capabilities: [], proposals: [] }
const draft: Review = {
  version: 0,
  status: "draft",
  selection: null,
  focus: groupId,
  note: "",
  staged: [],
  excluded: [],
  impact: [],
  outcomes: [],
}
const snapshot: Changeset = {
  version: 1,
  taskId,
  companyId: ids.companyId,
  organizationId: ids.organizationId,
  revision,
  review: draft,
  groups: [
    {
      id: groupId,
      adapter: "journal",
      kind: "link",
      reason: "journal_match",
      eligible: true,
      holds: [],
      record: "Daily report",
      targetId: "99",
      changes: [],
      sources: [{ batchId: "12", itemId: "34", row: 3 }],
    },
  ],
}

function mount(reviewEnabled = true) {
  const onOpen = vi.fn()
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatImportReceipt
        scope={scope}
        taskId={taskId}
        reviewEnabled={reviewEnabled}
        onOpen={onOpen}
      />
    </QueryClientProvider>,
  )
  return onOpen
}

function authorize(saved: unknown = task) {
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json(workflow))
}

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  sessionStorage.clear()
})

it("resumes the saved review and only sends explicit user decisions with the server selection", async () => {
  authorize()
  const staged: Review = {
    ...draft,
    selection,
    version: 1,
    staged: [groupId],
    impact: [{ currency: "RWF", amount: "250", lines: 1, journals: 1 }],
  }
  const approved: Review = { ...staged, version: 2, status: "approved", canApply: true }
  const verified: Review = {
    ...approved,
    version: 3,
    status: "verified",
    outcomes: [{ groupId, journalId: "99", status: "verified", recordIds: ["53"], reason: null }],
  }
  for (const review of [draft, staged, approved, verified])
    vi.mocked(apiFetch).mockResolvedValueOnce(Response.json({ ...snapshot, review }))
  mount()
  const compare = await screen.findByText("Compare business records")
  expect(apiFetch).toHaveBeenCalledTimes(2)
  expect(screen.getByText("Continue this review in Data import").getAttribute("href")).toContain(
    "importTask=" + taskId,
  )
  fireEvent.click(compare)
  await screen.findByText(/Check the date, currency and total/)
  expect(screen.queryByText("Hand over review")).toBeNull()
  expect(apiFetch).toHaveBeenCalledTimes(3)
  const click = async (name: string) => fireEvent.click(await screen.findByRole("button", { name }))
  await click("Stage group")
  await screen.findByRole("button", { name: "Unstage group" })
  fireEvent.click(screen.getByRole("tab", { name: "Staged" }))
  await screen.findByText(selection)
  const approve = screen.getByRole("button", { name: "Approve selection" }) as HTMLButtonElement
  expect(approve.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText(/How did you verify/), {
    target: { value: "Confirmed journal 99" },
  })
  await click("Approve selection")
  await screen.findByRole("button", { name: "Apply approved selection" })
  expect(apiFetch).toHaveBeenCalledTimes(5)
  await click("Apply approved selection")
  await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(6))
  const writes = vi
    .mocked(apiFetch)
    .mock.calls.slice(3)
    .map(([url, options]) => {
      expect(url).toBe("/api/import-tasks/" + taskId + "/changeset")
      expect(options?.method).toBe("POST")
      const body = JSON.parse(String(options?.body))
      expect(body).toMatchObject({ producer: "harness", revision, companyId: 4097 })
      expect(body).not.toHaveProperty("amount")
      return body
    })
  expect(writes[0]).toMatchObject({
    action: "stage",
    version: 0,
    staged: [groupId],
    focus: groupId,
  })
  expect(writes[1]).toMatchObject({
    action: "approve",
    version: 1,
    selection,
    note: "Confirmed journal 99",
  })
  expect(writes[2]).toMatchObject({ action: "merge", version: 2, selection })
  vi.mocked(apiFetch).mockResolvedValueOnce(
    Response.json({
      version: 1,
      organizationId: "7",
      companyId: "4097",
      taskId,
      status: "verified",
      asOf: "2026-01-15T12:00:00Z",
      details: [
        {
          batchId: "12",
          itemId: "34",
          recordId: "53",
          journalId: "99",
          revision: 1,
          productId: "55",
          day: "2026-01-01",
          shop: "Shop A",
          product: "Sample product",
          sku: "CHICKEN-KG",
          quantity: "1",
          unit: "kg",
          unitPrice: "250",
          amount: "250",
          currency: "RWF",
        },
      ],
      totals: [
        {
          currency: "RWF",
          amount: "250",
          lines: 1,
          journals: 1,
          from: "2026-01-01",
          through: "2026-01-01",
        },
      ],
    }),
  )
  fireEvent.click(screen.getByText("Check verified sales for this import"))
  expect(
    (await screen.findByText("2026-01-01")).closest('[data-coverage="harness"]')?.textContent,
  ).toContain("RWF 250")
  expect(vi.mocked(apiFetch).mock.calls.at(-1)?.[0]).toBe(
    "/api/changeset-insights?companyId=4097&taskId=" + taskId,
  )
})

it("explains a held journal without offering to stage it or posting on the user's behalf", async () => {
  authorize({ ...task, handoff: { ...task.handoff, canManage: true } })
  vi.mocked(apiFetch).mockResolvedValueOnce(
    Response.json({
      ...snapshot,
      groups: [
        { ...snapshot.groups[0], eligible: false, kind: "conflict", reason: "journal_mismatch" },
      ],
    }),
  )
  const open = mount()
  fireEvent.click(await screen.findByText("Compare business records"))
  await screen.findByText(/Ask an accountant/)
  expect(screen.queryByText("Stage group")).toBeNull()
  fireEvent.click(screen.getByText("Hand over review"))
  expect(open).toHaveBeenCalledWith("sources")
  expect(apiFetch).toHaveBeenCalledTimes(3)
})

it("reopens the server checkpoint ahead of other conflicts and drops it when the grant is revoked", async () => {
  authorize()
  vi.mocked(apiFetch).mockResolvedValueOnce(
    Response.json({
      ...snapshot,
      groups: [
        {
          ...snapshot.groups[0],
          id: "7".repeat(64),
          record: "Earlier conflict",
          kind: "conflict",
          reason: "possible_duplicate",
          eligible: false,
          sources: [{ batchId: "12", itemId: "13", row: 1 }],
        },
        ...snapshot.groups,
      ],
    }),
  )
  authorize({ ...task, handoff: { ...task.handoff, canReview: false, revision: 6 } })
  mount()
  fireEvent.click(await screen.findByText("Compare business records"))
  await screen.findByRole("heading", { name: "Daily report" })
  fireEvent.click(screen.getByText("Saved receipt"))
  await screen.findByText(/review access/)
  expect(screen.queryByText("Compare business records")).toBeNull()
  expect(screen.queryByText("Daily report")).toBeNull()
  expect(
    vi
      .mocked(apiFetch)
      .mock.calls.every(([, options]) => !options?.method || options.method === "GET"),
  ).toBe(true)
})

it.each([
  ["archived", false, task],
  [
    "inspection",
    true,
    { ...task, decision: { ...task.decision, selectedOptionId: "inspect_only" } },
  ],
  ["missing handoff", true, { ...task, handoff: undefined }],
  ["revoked", true, { ...task, handoff: { ...task.handoff, canReview: false } }],
] as const)(
  "keeps %s receipts free of review actions and coverage",
  async (reason, enabled, saved) => {
    authorize(saved)
    mount(enabled)
    await screen.findByText("Saved receipt")
    expect(screen.queryByText("Compare business records")).toBeNull()
    expect(screen.queryByText("Check verified sales for this import")).toBeNull()
    if (reason === "revoked" || reason === "missing handoff")
      expect(screen.getByText(/review access/)).toBeTruthy()
    expect(apiFetch).toHaveBeenCalledTimes(2)
  },
)
