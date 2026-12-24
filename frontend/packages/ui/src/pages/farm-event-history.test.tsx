import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { FarmEventHistory } from "../../../../web/app/(modules)/farm-batches/farm-event-history"

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const event = {
  id: "42", revision: 3, kind: "feedUsage" as const, businessDate: "2026-03-19", feedProduct: "Maize", quantityKg: 120,
}
const props = { companyId: "7", scopeKey: "operator-7", batchId: "9", locale: "en", events: [event], initialEventId: event.id }
const correction = {
  event, reason: "Checked the weigh ticket", recordedAt: "2026-03-19T13:00:00Z", recordedBy: "observer",
}
const previous = {
  ...correction, reason: null, event: { ...event, revision: 2, quantityKg: 125 },
}

it("keeps the original source and correction reason with the comparison and clears it on a company switch", async () => {
  const source = { file: "Feed.xlsx", sheet: "Issues", row: 28, reviewBatchId: "21", reviewItemId: "58", revision: 4 }
  const fetch = vi.fn()
    .mockResolvedValueOnce(Response.json({ data: [correction, previous].map(row => ({ ...row, event: { ...row.event, source } })) }))
    .mockResolvedValueOnce(Response.json({ error: "Denied" }, { status: 403 }))
  vi.stubGlobal("fetch", fetch)
  const client = new QueryClient()
  const history = (companyId: string) => (
    <QueryClientProvider client={client}>
      <FarmEventHistory {...props} companyId={companyId} scopeKey={`operator-${companyId}`} />
    </QueryClientProvider>
  )
  const { rerender } = render(history("7"))
  const diff = within(await screen.findByTestId("history-field-diff"))
  expect(diff.getByText("Revision 2").parentElement?.textContent).toContain("125")
  expect(diff.getByText("Revision 3").parentElement?.textContent).toContain("120")
  const latest = within(screen.getAllByRole("listitem")[0]!)
  expect(latest.getByText(/Checked the weigh ticket/)).toBeTruthy()
  expect(latest.getByRole("link", { name: /Feed.xlsx.*Issues.*28/ }).getAttribute("href"))
    .toBe("/farm-batches/import?sourceReview=21&sourceReviewCompany=7&sourceReviewItem=58&sourceReviewRevision=4#source-review-history")
  rerender(history("8"))
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText(/Checked the weigh ticket/)).toBeNull()
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(fetch.mock.calls.map(([url]) => url)).toEqual([
    "/api/farm-batches/9/events/42/history?companyId=7", "/api/farm-batches/9/events/42/history?companyId=8",
  ])
})

it("keeps manual entries visible when a revision is missing and supplies no source link", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    data: [correction, { ...previous, event: { ...previous.event, revision: 1 } }],
  })))
  render(<QueryClientProvider client={new QueryClient()}><FarmEventHistory {...props} /></QueryClientProvider>)
  const rows = await screen.findAllByRole("listitem")
  expect(rows).toHaveLength(2)
  expect(rows[0]?.textContent).toContain("Manual entry")
  expect(screen.queryByRole("link")).toBeNull()
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
})

it("does not display a history response for a different event", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({
    data: [correction, previous].map(row => ({ ...row, event: { ...row.event, id: "43" } })),
  })))
  render(<QueryClientProvider client={new QueryClient()}><FarmEventHistory {...props} /></QueryClientProvider>)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
  expect(screen.queryByText(/Checked the weigh ticket/)).toBeNull()
})
