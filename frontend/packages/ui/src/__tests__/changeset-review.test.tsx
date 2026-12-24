import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import Sample from "../../../../web/lib/changeset-review/sample"
import { SavedChangeset } from "../../../../web/lib/changeset-review/saved-changeset"
import { ChangesetReview } from "../../../../web/lib/changeset-review/changeset-review"
import type { Changeset } from "../../../../web/lib/changeset-review/model"
import { apiFetch } from "../../../../web/lib/api-fetch"

vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }),
}))
vi.mock("../../../../web/lib/api-fetch", () => ({ apiFetch: vi.fn() }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  sessionStorage.clear()
})

it("reopens the selected source from fresh data and discards a stale revision", async () => {
  const data: Changeset = {
    version: 1,
    companyId: "7",
    taskId: "a".repeat(32),
    revision: "b".repeat(64),
    groups: ["1", "2"].map((n) => ({
      id: n.repeat(64),
      adapter: "shop_sale",
      kind: "held",
      reason: "needs_evidence",
      holds: ["missing_date"],
      record: "Private item " + n,
      changes: [],
      sources: [{ batchId: n, itemId: n, row: Number(n) }],
      targetId: null,
    })),
  }
  const review = (snapshot: Changeset) => (
    <ChangesetReview data={snapshot} storageKey="scoped" sourceHref={(id) => "/review/" + id} />
  )
  const first = render(review(data))
  fireEvent.click(screen.getByRole("button", { name: "Next" }))
  fireEvent.click(screen.getByText("Source rows (1)"))
  await screen.findByRole("link")
  first.unmount()
  expect(sessionStorage.getItem("scoped")).not.toMatch(/Private|review|itemId/)
  const resumed = render(review(data))
  expect((await screen.findByRole("link")).getAttribute("href")).toBe("/review/2")
  resumed.unmount()
  render(review({ ...data, revision: "c".repeat(64) }))
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.getByRole("heading").textContent).toBe("Private item 1")
})

it("walks through four independent sample decisions and undoes a selection without requests", async () => {
  render(<Sample />)
  const click = async (name: string, role = "button") =>
    fireEvent.click(await screen.findByRole(role, { name }))
  await click("Use report B")
  await click("Use file for draft")
  await click("Reuse active SKU")
  await click("Changes", "tab")
  await click("Link existing entry")
  await click("Staged", "tab")
  expect(screen.getByText("Draft change · RWF +156,877")).toBeTruthy()
  expect(screen.getByText("Historical sale lines · 2")).toBeTruthy()
  expect(screen.getByText("Payments · 0")).toBeTruthy()
  expect(screen.getByText("Stock movements · 0")).toBeTruthy()
  await click("Undo selection")
  expect(screen.getByText("Historical sale lines · 0")).toBeTruthy()
  expect(apiFetch).not.toHaveBeenCalled()
})

it("loads on demand, never exposes simulation choices and clears the old preview after access loss", async () => {
  const taskId = "a".repeat(32)
  const scope = { identity: "user", organizationId: 1, companyId: 7 }
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(
      Response.json({
        version: 1,
        companyId: "7",
        taskId,
        revision: "1".repeat(64),
        groups: [
          {
            id: "3".repeat(64),
            adapter: "shop_sale",
            kind: "add",
            reason: "new_fact",
            holds: [],
            record: "A · Wings · 2024-05-12",
            changes: [
              ["quantity", "1"],
              ["unit", "kg"],
              ["unitPrice", "1324"],
              ["amount", "1324"],
              ["currency", "RWF"],
            ].map(([field, after]) => ({ field, before: null, base: null, after })),
            sources: [{ batchId: "7", itemId: "18", row: 9 }],
            targetId: null,
          },
          {
            id: "2".repeat(64),
            adapter: "journal",
            kind: "conflict",
            reason: "journal_mismatch",
            holds: [],
            record: "A · 2024-05-12",
            changes: [{ field: "amount", before: "5580", after: "162457", base: null }],
            sources: [{ batchId: "7", itemId: "18", row: 9 }],
            targetId: "12",
          },
        ],
      }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SavedChangeset taskId={taskId} scope={scope} reviewIds={["7"]} />
    </QueryClientProvider>,
  )
  expect(apiFetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByText("Compare business records"))
  await screen.findByText("162457")
  fireEvent.click(screen.getByText("Historical sale lines · 1"))
  expect(screen.getByText("1 kg × 1324 = 1324 RWF")).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Use file for draft" })).toBeNull()
  fireEvent.click(screen.getByText("Source rows (1)"))
  expect((await screen.findByRole("link")).getAttribute("href")).toContain("sourceReview=7")
  fireEvent.click(screen.getByRole("button", { name: "Refresh comparison" }))
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("review access"))
  expect(screen.queryByText("162457")).toBeNull()
  expect(apiFetch).toHaveBeenCalledTimes(2)
})

const taskId = "a".repeat(32)
const scope = { identity: "user", organizationId: 4097, companyId: 7 }
const groupId = "3".repeat(64)
const selection = "4".repeat(64)
const review = {
  status: "draft",
  version: 0,
  selection: null,
  staged: [],
  excluded: [],
  note: "",
  focus: null,
  impact: [],
  outcomes: [],
}
const draft = {
  ...review,
  version: 1,
  selection,
  staged: [groupId],
  focus: groupId,
  impact: [{ amount: "44891", currency: "RWF", lines: 2, journals: 1 }],
}
const approved = {
  ...draft,
  status: "approved",
  version: 2,
  canApply: true,
  note: "Matched to the posted entry",
}

function response(snapshot: unknown, writeAccess?: Changeset["writeAccess"]) {
  return Response.json({
    version: 1,
    companyId: "7",
    organizationId: "4097",
    taskId,
    revision: "b".repeat(64),
    review: snapshot,
    writeAccess,
    groups: [
      {
        id: groupId,
        adapter: "journal",
        kind: "link",
        reason: "journal_match",
        holds: [],
        record: "24 April · Main store",
        changes: [],
        eligible: true,
        sources: [{ batchId: "7", itemId: "18", row: 9 }],
        targetId: "123",
      },
    ],
  })
}

function mountLive() {
  const client = new QueryClient()
  const onHandoff = vi.fn()
  client.setQueryData(["changeset-insights", "sales"], { cached: true })
  render(
    <QueryClientProvider client={client}>
      <SavedChangeset
        taskId={taskId}
        scope={scope}
        reviewIds={["7"]}
        producer="harness"
        renderSuggestion={(group) => "Check " + group.targetId}
        onHandoff={onHandoff}
      />
    </QueryClientProvider>,
  )
  fireEvent.click(screen.getByText("Compare business records"))
  return { client, onHandoff }
}

it("names disabled operations before staging and keeps the harness review available", async () => {
  const access = { erp: ["journal" as const] }
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(response(review, access))
    .mockResolvedValueOnce(response(draft, access))
  mountLive()
  expect(await screen.findByText("Harness · Accounting")).toBeTruthy()
  expect(screen.getByText(/You can still stage them for review/)).toBeTruthy()
  expect(apiFetch).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Stage all ready groups (1)" }))
  fireEvent.change(await screen.findByRole("textbox", { name: /verify the postings/ }), {
    target: { value: approved.note },
  })
  const approve = screen.getByRole("button", { name: "Approve selection" })
  expect(approve.hasAttribute("disabled")).toBe(true)
  expect(apiFetch).toHaveBeenCalledTimes(2)
})

it("stages the server groups, requires a fresh finance note and applies only after approval", async () => {
  const outcome = {
    ...approved,
    version: 3,
    status: "verified",
    outcomes: [
      { groupId, journalId: "123", status: "verified", recordIds: ["45", "46"], reason: null },
    ],
  }
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(response(review))
    .mockResolvedValueOnce(response(draft))
    .mockResolvedValueOnce(response(approved))
    .mockResolvedValueOnce(response(outcome))
  const { client, onHandoff } = mountLive()
  await screen.findByText("Check 123")
  fireEvent.click(screen.getByRole("button", { name: "Hand over review" }))
  expect(onHandoff).toHaveBeenCalledOnce()
  fireEvent.click(screen.getByRole("button", { name: "Stage all ready groups (1)" }))
  expect(await screen.findByText("RWF 44891")).toBeTruthy()
  const approve = screen.getByRole("button", { name: "Approve selection" })
  expect(approve.hasAttribute("disabled")).toBe(true)
  expect(screen.queryByText("Apply approved selection")).toBeNull()
  fireEvent.change(screen.getByRole("textbox", { name: /verify the postings/ }), {
    target: { value: approved.note },
  })
  fireEvent.click(approve)
  const merge = await screen.findByRole("button", { name: "Apply approved selection" })
  expect(apiFetch).toHaveBeenCalledTimes(3)
  fireEvent.click(merge)
  fireEvent.click(merge)
  const accounting = await screen.findByRole("link", { name: "Accounting #123" })
  expect(accounting.getAttribute("href")).toContain("importEntryCompany=7&importEntryIds=123")
  for (const id of ["45", "46"]) {
    const link = screen.getByRole("link", { name: "Sales #" + id }).getAttribute("href")
    expect(link).toContain("backfillCompany=7&backfillRecord=" + id)
    expect(link).not.toContain("backfillTask")
  }
  expect(client.getQueryState(["changeset-insights", "sales"])?.isInvalidated).toBe(true)
  expect(apiFetch).toHaveBeenCalledTimes(4)
  const commands = vi
    .mocked(apiFetch)
    .mock.calls.slice(1)
    .map(([, init]) => JSON.parse(String(init?.body)))
  expect(commands).toMatchObject([
    {
      action: "stage",
      version: 0,
      producer: "harness",
      staged: [groupId],
      excluded: [],
      focus: groupId,
    },
    { action: "approve", version: 1, selection, note: approved.note },
    { action: "merge", version: 2, selection },
  ])
  expect(JSON.stringify(commands)).not.toContain("44891")
})

it.each([409, 503])(
  "refreshes on %s and never replays merge or exposes blocked links",
  async (status) => {
    const recovered = {
      ...approved,
      version: 3,
      status: "partial",
      outcomes: [
        {
          groupId,
          journalId: "123",
          status: "blocked",
          recordIds: ["45"],
          reason: "ambiguous_sale",
        },
      ],
    }
    vi.mocked(apiFetch)
      .mockResolvedValueOnce(response(approved))
      .mockResolvedValueOnce(new Response(null, { status }))
      .mockResolvedValueOnce(response(recovered))
    mountLive()
    fireEvent.click(await screen.findByRole("button", { name: "Apply approved selection" }))
    await screen.findByText("Possible duplicate sale")
    expect(screen.getByRole("alert").textContent).toMatch(status === 409 ? /changed/ : /lost/)
    expect(screen.queryByRole("link")).toBeNull()
    expect(screen.queryByText("Apply approved selection")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Review group" }))
    await screen.findByRole("button", { name: "Stage group" })
    expect(vi.mocked(apiFetch).mock.calls.map(([, init]) => init?.method)).toEqual([
      "GET",
      "POST",
      "GET",
    ])
  },
)

it("respects a different approver and hides records if the handoff revokes access", async () => {
  vi.mocked(apiFetch)
    .mockResolvedValueOnce(response({ ...approved, canApply: false }))
    .mockResolvedValueOnce(new Response(null, { status: 403 }))
  mountLive()
  await screen.findByText(/Only the reviewer who approved/)
  expect(screen.queryByText("Apply approved selection")).toBeNull()
  fireEvent.click(screen.getByRole("button", { name: "Cancel selection" }))
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("review access"))
  expect(screen.queryByText("24 April · Main store")).toBeNull()
  const cancel = JSON.parse(String(vi.mocked(apiFetch).mock.calls[1][1]?.body))
  expect(cancel).toMatchObject({ action: "cancel", version: 2 })
  expect(cancel).not.toHaveProperty("selection")
})
