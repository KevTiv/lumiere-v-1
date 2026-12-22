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
