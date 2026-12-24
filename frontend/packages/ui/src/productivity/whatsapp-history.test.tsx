import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { WhatsAppHistoryDialog } from "../../../../web/app/(modules)/messages/whatsapp-history-dialog"
import { namedCompanyContacts } from "../../../../web/app/(modules)/messages/whatsapp-history-controls"
import { receiptSuggestions } from "../../../../web/app/(modules)/messages/whatsapp-receipt"
import type { HistoryFilter, HistoryItem, HistoryList, HistoryScope } from "../../../../web/app/(modules)/messages/whatsapp-history-types"

const api = vi.hoisted(() => ({
  list: vi.fn(), upload: vi.fn(), review: vi.fn(), log: vi.fn(), file: vi.fn(), ocr: vi.fn(), retry: vi.fn(),
}))
vi.mock("../../../../web/app/(modules)/messages/whatsapp-history-api", async importOriginal => ({
  ...await importOriginal<typeof import("../../../../web/app/(modules)/messages/whatsapp-history-api")>(),
  listHistory: api.list, importHistory: api.upload, reviewHistory: api.review,
  historyAudit: api.log, downloadHistoryAttachment: api.file,
  readHistoryOcr: api.ocr, retryHistoryReceipt: api.retry,
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string; [key: string]: unknown }) =>
      opts?.defaultValue?.replace(/{{(\w+)}}/g, (_, field: string) => String(opts[field])) ?? key,
  }),
}))

const scope = { organizationId: "7", companyId: "8", actorId: "a".repeat(64) }
const contact = { value: "9007199254740993", label: "Contact · Ben · #9007199254740993", name: "Ben" }
const report: HistoryItem = {
  ...scope, id: "91", source: "Managers", timestamp: "4/5/26, 19:50", sender: "Ben", text: "Closing cash RWF 450,000",
  occurrence: 1, attachment: { name: "till.png", mime: "image/png", size: 1024, scan: "clean", ocr: "off" },
  proposal: {
    module: "pos", title: "Closing count", date: "2026-05-04", time: "", amount: "450000", currency: "RWF",
    quantity: "", item: "", store: "", contactId: "", reference: "", notes: "",
  },
  revision: 3, status: "pending", importedBy: scope.actorId, importedAt: "2026-05-04T20:00:00Z",
  reviewedBy: null, reason: "", appliedId: null,
}
const second = { ...report, id: "89", text: "Second cash report", sender: "Cam" }
function attachment(change: Partial<NonNullable<HistoryItem["attachment"]>>) {
  return { ...report, attachment: { ...report.attachment!, ...change } }
}
const button = (name: string) => screen.getByRole("button", { name })
const click = (name: string) => fireEvent.click(button(name))
const fill = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } })

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView ??= () => {}
  api.log.mockResolvedValue([])
  api.file.mockResolvedValue(undefined)
  api.review.mockResolvedValue(undefined)
  api.upload.mockResolvedValue({ inserted: 1, duplicates: 0, updated: 0 })
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function open(overrides: Partial<HistoryList> = {}) {
  const view: HistoryList = { items: [report], before: null, sources: ["Managers"], canImport: true, canApprove: true, mappings: [], ...overrides }
  api.list.mockImplementation(async (_scope: HistoryScope, filter: HistoryFilter) => {
    if (filter.ids) {
      const all = view.before ? [...view.items, second] : view.items
      return { ...view, items: all.filter(item => filter.ids!.includes(item.id)), before: null }
    }
    return filter.before ? { ...view, items: [second], before: null }
      : { ...view, mappings: filter.source ? [{ sender: "Ben", store: "Central", contactId: contact.value }] : [] }
  })
  const client = new QueryClient()
  render(<QueryClientProvider client={client}><WhatsAppHistoryDialog {...scope} contacts={[contact]} /></QueryClientProvider>)
  expect(api.list).not.toHaveBeenCalled()
  click("Chat exports")
  await screen.findByLabelText("Search imported messages")
  return client
}

async function inspect(text: string) {
  fireEvent.click(screen.getByText(text))
  await screen.findByText("Back to history")
}

it("reads an export locally, applies source-specific suggestions and uploads only the acknowledged selection", async () => {
  await open()
  click("Preview export")
  const text = "4/5/26, 19:45 - Ava: private\n4/5/26, 19:50 - Ben: Closing cash RWF 450,000"
  const file = new File([text], "export.txt", { type: "text/plain" })
  file.arrayBuffer = async () => Uint8Array.from(new TextEncoder().encode(text)).buffer
  fireEvent.change(screen.getByLabelText("Choose a WhatsApp text or ZIP export"), { target: { files: [file] } })
  await screen.findByRole("checkbox", { name: /Ava/ })
  expect(api.upload).not.toHaveBeenCalled()
  fill("Chat name", "Managers")
  await screen.findByText("Central")
  fireEvent.click(screen.getByLabelText("Month first"))
  fireEvent.click(screen.getByRole("checkbox", { name: /Ben/ }))
  click("Review selection")
  expect(screen.queryByText("private")).toBeNull()
  expect(button("Import selected messages").hasAttribute("disabled")).toBe(true)
  expect(api.upload).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("checkbox", { name: /I am authorized/ }))
  click("Import selected messages")
  await screen.findByText(/Imported 1 messages/)
  expect(api.upload).toHaveBeenCalledOnce()
  const [submittedScope, body] = api.upload.mock.calls[0]!
  expect(submittedScope).toEqual(scope)
  expect(body).toMatchObject({ authorized: true, order: "MDY", source: "Managers" })
  expect(body.messages).toHaveLength(1)
  expect(body.messages[0]).toMatchObject({
    sender: "Ben", text: report.text, proposal: { module: "pos", store: "Central", date: "2026-04-05", currency: "RWF", amount: "450000", contactId: contact.value },
  })
  expect(JSON.stringify(body)).not.toContain("private")
  expect(api.review).not.toHaveBeenCalled()
})

it("supports every proposal field, file download, review log and confirmed approval with an exact revision", async () => {
  await open()
  await inspect(report.text)
  click("Download file")
  expect(api.file).toHaveBeenCalledWith(scope, report.id)
  click("Review log")
  expect(api.log).toHaveBeenCalledWith(scope, report.id)
  expect(button("Approve").hasAttribute("disabled")).toBe(true)
  fireEvent.click(screen.getByRole("combobox", { name: "Destination" }))
  fireEvent.click(await screen.findByRole("option", { name: "Purchasing" }))
  fill("Title", "Purchase")
  fill("Date", "2026-05-03")
  fill("Time", "19:12")
  fill("Amount", "120.50")
  fill("Currency", "usd")
  fill("Item", "Bread")
  fill("Store", "Central")
  fill("Reference", "RX2")
  fill("Notes", "From register")
  fireEvent.click(screen.getByRole("combobox", { name: "Contact" }))
  fireEvent.click(await screen.findByRole("option", { name: contact.label }))
  fill("Reason for this decision", "Checked receipt")
  expect(button("Approve").hasAttribute("disabled")).toBe(true)
  fill("Quantity", "12")
  click("Approve")
  expect(api.review).not.toHaveBeenCalled()
  click("Confirm decision")
  await screen.findByText(/Review saved/)
  expect(api.review).toHaveBeenCalledWith(scope, [{
    id: report.id, revision: report.revision, reason: "Checked receipt", action: "approve",
    proposal: { module: "purchasing", title: "Purchase", date: "2026-05-03", time: "19:12",
      amount: "120.50", currency: "USD", quantity: "12", item: "Bread", store: "Central",
      contactId: contact.value, reference: "RX2", notes: "From register" },
  }])
})

it("searches and reviews explicitly selected rows across server pages", async () => {
  await open({ before: "91" })
  fill("Search imported messages", "cash")
  click("Search")
  await waitFor(() => expect(api.list).toHaveBeenCalledWith(scope, expect.objectContaining({ q: "cash" })))
  fireEvent.click(await screen.findByRole("button", { name: "Select page" }))
  click("Next page")
  await screen.findByText(second.text)
  click("Select page")
  click("Review selected")
  await screen.findByText("Back to history")
  expect(api.list).toHaveBeenLastCalledWith(scope, { ids: [report.id, second.id] })
  expect(button("Reject selected").hasAttribute("disabled")).toBe(true)
  fill("Reason for this decision", "Duplicate reports")
  click("Reject selected")
  expect(api.review).not.toHaveBeenCalled()
  click("Confirm decision")
  await screen.findByText(/Review saved/)
  expect(api.review).toHaveBeenCalledWith(scope, [report, second].map(item => ({
    id: item.id, revision: item.revision, action: "reject", reason: "Duplicate reports",
  })))
})

it("shows only approved handoffs using the record ID and closes the view on authorization failure", async () => {
  const client = await open({ items: [{ ...report, status: "approved" }, second], canImport: false, canApprove: false })
  expect(screen.queryByText("Preview export")).toBeNull()
  expect(screen.getAllByRole("link")).toHaveLength(1)
  expect(screen.getByRole("link").getAttribute("href")).toBe("/pos?tab=admin&cashReportMessageId=history-91")
  await inspect(second.text)
  expect(screen.queryByText("Approve")).toBeNull()
  expect(screen.queryByText("Save correction")).toBeNull()
  api.list.mockRejectedValue({ status: 403 })
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText(/Unable to verify export history access/)
  expect(screen.queryByText(second.text)).toBeNull()
})

it("only offers current named company contacts with an authorized choice", () => {
  const choice = { model: "contact", resId: contact.value, value: "contact:" + contact.value, label: contact.label } as const
  const row = { id: contact.value, organizationId: 7, companyId: { some: 8 }, name: contact.name }
  expect(namedCompanyContacts([row], [choice], 7, 8)).toEqual([contact])
  for (const change of [{ organizationId: 999 }, { companyId: 7 }, { companyId: null }, { deletedAt: true }, { mergeTargetId: "3" }, { name: "" }]) {
    expect(namedCompanyContacts([{ ...row, ...change }], [choice], 7, 8)).toEqual([])
  }
  expect(namedCompanyContacts([row], [], 7, 8)).toEqual([])
})

it("lets importers correct only their own pending records without approving them", async () => {
  await open({ canApprove: false, items: [report, { ...second, importedBy: "b".repeat(64) }] })
  await inspect(second.text)
  expect(screen.queryByText("Save correction")).toBeNull()
  click("Back to history")
  await screen.findByLabelText("Search imported messages")
  await inspect(report.text)
  expect(screen.queryByText("Approve")).toBeNull()
  expect(screen.queryByText("Reject")).toBeNull()
  fill("Amount", "485000")
  fill("Reason for this decision", "Corrected the total")
  click("Save correction")
  click("Confirm decision")
  await screen.findByText(/Review saved/)
  expect(api.review).toHaveBeenCalledWith(scope, [{
    id: report.id, revision: report.revision, reason: "Corrected the total", action: "edit",
    proposal: { ...report.proposal, amount: "485000" },
  }])
})

it("reopens a rejected record with its exact revision and handles concurrent changes without retrying", async () => {
  api.review.mockRejectedValueOnce({ status: 409 })
  await open({ items: [{ ...report, status: "rejected" }] })
  await inspect(report.text)
  expect(screen.queryByText("Approve")).toBeNull()
  expect(screen.queryByText("Send")).toBeNull()
  fill("Reason for this decision", "New evidence")
  click("Reopen for review")
  click("Confirm decision")
  await screen.findByText(/A report changed/)
  expect(api.review).toHaveBeenCalledOnce()
  expect(api.review).toHaveBeenCalledWith(scope, [{
    id: report.id, revision: report.revision, reason: "New evidence", action: "reopen",
  }])
})

it("offers receipt text on demand and applies only explicit draft fields before normal confirmation", async () => {
  const text = "Receipt #INV-003\n2026-03-19 18:25\nSubtotal 900.00\nTotal USD 1,200.50\nCash 2000\nChange 799.50"
  api.ocr.mockResolvedValue({ text, truncated: false })
  await open({ items: [attachment({ ocr: "ready" })] })
  await inspect(report.text)
  fill("Notes", "Counted by hand")
  expect(api.ocr).not.toHaveBeenCalled()
  click("Review receipt text")
  await screen.findByText("Use Amount · 1200.5")
  expect(api.ocr).toHaveBeenCalledWith(scope, report.id)
  expect(screen.getByDisplayValue(report.proposal.amount)).toBeTruthy()
  const comparison = screen.getByTestId("history-field-diff")
  expect(comparison.querySelector('[data-diff-mark="removed"]')?.textContent).toContain(report.proposal.amount)
  expect(comparison.querySelector('[data-diff-mark="added"]')?.textContent).toContain("1200.5")
  click("Use Amount · 1200.5")
  expect(comparison.textContent).not.toContain("1200.5")
  click("Use Currency · USD")
  click("Use Reference · INV-003")
  expect(button("Use Time · 18:25")).toBeTruthy()
  expect(button("Use Date · 2026-03-19")).toBeTruthy()
  click("Hide receipt text")
  expect(screen.queryByText(/Subtotal/)).toBeNull()
  fill("Reason for this decision", "Checked against receipt")
  click("Save correction")
  const correction = screen.getByTestId("history-field-diff")
  expect(correction.textContent).toContain(report.proposal.amount)
  expect(correction.textContent).toContain("1200.5")
  expect(correction.textContent).not.toContain("18:25")
  expect(correction.querySelectorAll("dt")).toHaveLength(4)
  expect(api.review).not.toHaveBeenCalled()
  click("Confirm decision")
  await screen.findByText(/Review saved/)
  expect(api.review).toHaveBeenCalledWith(scope, [expect.objectContaining({
    action: "edit", proposal: { ...report.proposal, notes: "Counted by hand", amount: "1200.5", currency: "USD", reference: "INV-003" },
  })])
})

it.each(["pending", "infected", "unavailable", "invalid"] as const)("blocks %s files for download, text and bulk approval but allows rejection", async scan => {
  await open({ items: [attachment({ scan, ocr: "ready" }), { ...second, attachment: null }] })
  await inspect(report.text)
  expect(screen.queryByText("Download file")).toBeNull()
  expect(screen.queryByText("Review receipt text")).toBeNull()
  expect(Boolean(screen.queryByText("Retry malware scan"))).toBe(scan === "unavailable")
  fill("Reason for this decision", "File blocked")
  expect(button("Approve").hasAttribute("disabled")).toBe(true)
  click("Back to history")
  await screen.findByLabelText("Search imported messages")
  click("Select page")
  click("Review selected")
  await screen.findByText("Back to history")
  fill("Reason for this decision", "Invalid submission")
  expect(button("Approve selected").hasAttribute("disabled")).toBe(true)
  click("Reject selected")
  click("Confirm decision")
  await screen.findByText(/Review saved/)
  expect(api.review).toHaveBeenCalledWith(scope, [report, second].map(item => expect.objectContaining({ action: "reject", id: item.id })))
  expect(api.file).not.toHaveBeenCalled()
  expect(api.ocr).not.toHaveBeenCalled()
})

it("refreshes scan retries and text requests without overwriting edits or keeping stale confirm access", async () => {
  const client = await open({ items: [attachment({ scan: "unavailable" })] })
  await inspect(report.text)
  fill("Amount", "995")
  const state = { canImport: true, canApprove: true, sources: [], before: null, mappings: [] }
  api.list.mockResolvedValue({ ...state, items: [report] })
  click("Retry malware scan")
  await screen.findByText("Extract receipt text")
  expect(api.retry).toHaveBeenCalledWith(scope, report.id, false)
  expect(api.retry).toHaveBeenCalledOnce()
  api.list.mockResolvedValue({ ...state, items: [attachment({ ocr: "pending" })] })
  click("Extract receipt text")
  await screen.findByText(/Reading receipt/)
  expect(api.retry).toHaveBeenCalledTimes(2)
  expect(api.retry).toHaveBeenLastCalledWith(scope, report.id, true)
  expect(api.ocr).not.toHaveBeenCalled()
  expect(screen.getByDisplayValue("995")).toBeTruthy()
  fill("Reason for this decision", "Manually verified")
  click("Approve")
  expect(button("Confirm decision").hasAttribute("disabled")).toBe(false)
  api.list.mockResolvedValue({ ...state, items: [attachment({ scan: "infected" })] })
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText(/Malware detected/)
  expect(button("Confirm decision").hasAttribute("disabled")).toBe(true)
  expect(screen.queryByText("Download file")).toBeNull()
  expect(api.review).not.toHaveBeenCalled()
})

it("hides OCR controls from viewers and disables handoff on previously approved blocked files", async () => {
  await open({ canApprove: false, items: [
    { ...attachment({ scan: "infected" }), status: "approved" },
    { ...second, importedBy: "b".repeat(64) },
    { ...attachment({ ocr: "ready" }), id: "90", sender: "Ava", importedBy: "b".repeat(64), text: "Secret receipt" },
  ] })
  expect(screen.queryByRole("link")).toBeNull()
  await inspect(second.text)
  expect(screen.queryByText("Extract receipt text")).toBeNull()
  click("Back to history")
  await screen.findByLabelText("Search imported messages")
  await inspect("Secret receipt")
  expect(screen.queryByText("Review receipt text")).toBeNull()
})

it("revalidates off-page evidence for bulk review while text-only reports stay eligible", async () => {
  const first = attachment({ scan: "pending" })
  const client = await open({ before: report.id, items: [first] })
  click("Select page")
  click("Next page")
  await screen.findByText(second.text)
  click("Select page")
  const state = { canImport: true, canApprove: true, sources: [], before: null, mappings: [] }
  const textOnly = { ...second, attachment: null }
  api.list.mockResolvedValue({ ...state, items: [textOnly, first] })
  click("Review selected")
  await screen.findByText(/Malware scan pending/)
  fill("Reason for this decision", "Checked amounts")
  expect(button("Approve selected").hasAttribute("disabled")).toBe(true)
  api.list.mockResolvedValue({ ...state, items: [report, textOnly] })
  await act(async () => { await client.invalidateQueries() })
  await waitFor(() => expect(button("Approve selected").hasAttribute("disabled")).toBe(false))
  expect(api.list).toHaveBeenLastCalledWith(scope, { ids: [first.id, second.id] })
})

it("keeps a draft readable but cannot submit against a changed revision on receipt refresh", async () => {
  const client = await open({ items: [attachment({ ocr: "pending" })] })
  await inspect(report.text)
  fill("Amount", "995")
  fill("Reason for this decision", "Checked")
  click("Approve")
  api.list.mockResolvedValue({
    items: [{ ...attachment({ ocr: "ready" }), revision: report.revision + 1 }],
    canImport: true, canApprove: true, sources: [], before: null, mappings: [],
  })
  await act(async () => { await client.invalidateQueries() })
  await screen.findByText(/A report changed/)
  expect(screen.getByText("995")).toBeTruthy()
  expect(screen.queryByText("Review receipt text")).toBeNull()
  expect(screen.queryByText("Confirm decision")).toBeNull()
  expect(api.review).not.toHaveBeenCalled()
})

it("renders partial PDF text literally without proposing truncated amounts and permits manual approval", async () => {
  api.ocr.mockRejectedValueOnce({ status: 503 }).mockResolvedValue({ text: "<img src=secret>\nTOTAL 78", truncated: true })
  await open({ items: [attachment({ ocr: "ready", mime: "application/pdf", name: "receipt.pdf" })] })
  await inspect(report.text)
  expect(screen.getByText(/first three PDF pages/)).toBeTruthy()
  click("Review receipt text")
  await screen.findByText(/Could not process/)
  await waitFor(() => expect(button("Review receipt text").hasAttribute("disabled")).toBe(false))
  click("Review receipt text")
  await screen.findByText(/text is incomplete/)
  expect(screen.getByText(/<img src=secret>/)).toBeTruthy()
  expect(screen.queryByText(/Use Amount/)).toBeNull()
  fill("Reason for this decision", "Checked manually")
  expect(button("Approve").hasAttribute("disabled")).toBe(false)
})

it("proposes single labelled totals, unambiguous dates and explicit references only", () => {
  expect(receiptSuggestions("Facture n° 44-B\n31/12/2025 4:19:20 pm\nTotal TTC 4 200,50 €")).toEqual({
    reference: "44-B", amount: "4200.5", currency: "EUR", date: "2025-12-31", time: "16:19",
  })
  expect(receiptSuggestions("Jumla FRW 85000")).toEqual({ amount: "85000", currency: "RWF" })
  expect(receiptSuggestions("Grand Total $23.40")).toEqual({ amount: "23.4" })
  for (const text of [
    "TOTAL 350\nTotal 450", "Sub total 34\nCash 80\nTax 4", "TOTAL -$42", "Total 18%", "Total 45k",
    "Total 100 EUR 2 USD", "Receipt #R1\nInvoice #B2", "02/03/2025", "2026-02-29", "11:34 16:00",
  ]) expect(receiptSuggestions(text)).toEqual({})
})
