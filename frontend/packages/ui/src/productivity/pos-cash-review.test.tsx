import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { chooseSelectValue } from "../components/select-test-utils"
import { RegisterReports } from "../../../../web/app/(modules)/pos/register-reports"
import { PosCashReviewPanel } from "../../../../web/app/(modules)/pos/pos-cash-review-panel"

const api = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api-fetch", () => ({ apiFetch: api }))
vi.mock("@lumiere/query-hooks/hooks/settings", () => ({
  useCurrencies: () => ({ data: [
    { id: 7, code: "RWF", decimalPlaces: 0 },
    { id: 8, code: "USD", decimalPlaces: 2 },
  ] }),
}))
vi.mock("@lumiere/query-hooks/hooks/sales", () => ({
  usePosPaymentMethods: () => ({ isSuccess: true, data: [
    { id: 1n, companyId: 2n, paymentMethodType: "Cash", isCashCount: true, name: "Main drawer" },
    { id: 2n, companyId: 2n, paymentMethodType: "Cash", isCashCount: true, name: "Other register" },
  ] }),
}))
vi.mock("@lumiere/ui", async () => ({
  Button: (await import("../components/button")).Button,
  useCurrencyFormat: () => ({ locale: "en-US" }),
}))
vi.mock("@lumiere/i18n", () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string; amount?: string }) =>
      (options?.defaultValue ?? key).replace("{{amount}}", options?.amount ?? ""),
  }),
}))

afterEach(() => {
  cleanup()
  api.mockReset()
})

const props = { registerCurrencyId: undefined, companyId: 2n, opening: 50000, canCreateActivity: true }
const chooseCurrency = (id: string) => chooseSelectValue(screen.getByRole("combobox", { name: /register currency/ }), id)
const enter = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })

it("requires a currency, all movements and explicit review before prefilling the counted balance", () => {
  const onPrefill = vi.fn()
  render(<PosCashReviewPanel {...props} methodIds={[1n]} onPrefill={onPrefill} />)
  expect(screen.queryByLabelText(/Counted cash/)).toBeNull()
  chooseCurrency("7")
  expect(screen.getByText(/Main drawer/)).toBeTruthy()
  expect(screen.queryByText(/Other register/)).toBeNull()
  fireEvent.click(screen.getByText("Paste a WhatsApp cash report"))
  enter(/Single cash report/, "Till 2, counted RWF 485,000")
  fireEvent.click(screen.getByText(/Use reported count/))
  const verify = screen.getByRole("checkbox")
  const prefill = screen.getByRole("button", { name: "Review closing balance" })
  expect(verify.hasAttribute("disabled")).toBe(true)
  enter(/Net cash receipts/, "460000")
  enter(/Other cash added/, "10000")
  enter(/Cash drops and payouts/, "30000")
  expect(prefill.hasAttribute("disabled")).toBe(true)
  fireEvent.click(verify)
  expect(screen.getByText("Short by 5,000 RWF")).toBeTruthy()
  expect(onPrefill).not.toHaveBeenCalled()
  fireEvent.click(prefill)
  expect(onPrefill).toHaveBeenCalledWith(485000)
  enter(/Counted cash/, "485001")
  expect(prefill.hasAttribute("disabled")).toBe(true)
  expect(screen.queryByText(/Short by/)).toBeNull()
  expect(screen.getByText("Plan a follow-up").closest("a")?.getAttribute("href"))
    .toBe("/calendar?tab=activities&create=activity&source=register-review")
})

it("clears the draft on currency changes and hides unavailable actions", () => {
  render(<PosCashReviewPanel {...props} canCreateActivity={false} />)
  chooseCurrency("7")
  enter(/Counted cash/, "50000")
  chooseCurrency("8")
  expect((screen.getByLabelText("Counted cash (USD)") as HTMLInputElement).value).toBe("")
  expect(screen.queryByText("Review closing balance")).toBeNull()
  expect(screen.queryByText("Plan a follow-up")).toBeNull()
})

it("locks a known register currency and blocks an unknown one", () => {
  const view = render(<PosCashReviewPanel {...props} registerCurrencyId={7n} />)
  expect(screen.queryByRole("combobox")).toBeNull()
  expect(screen.getByLabelText("Counted cash (RWF)")).toBeTruthy()
  view.rerender(<PosCashReviewPanel {...props} registerCurrencyId={9n} />)
  expect(screen.getByRole("alert").textContent).toContain("Register currency unavailable")
  expect(screen.queryByLabelText(/Counted cash/)).toBeNull()
  expect(screen.queryByRole("combobox")).toBeNull()
})

const register = { ...props, actorId: "operator", organizationId: 3n, sessionId: "9", configId: "4", open: true, messageId: null }
const overview = {
  organizationId: "3", companyId: "2", sessionId: "9", configId: "4", currencyId: "7", code: "RWF",
  decimals: 0, orderCount: 1, openingMinor: 50000, netCashMinor: 460000, canSave: true,
  actorId: "operator", canPrefill: false, canReview: true, events: [], source: null,
}
const entries = { countedMinor: 485000, receiptsMinor: 460000, addedMinor: 10000, removedMinor: 30000, fromPayments: true }
const submitted = {
  action: "submit", revision: 1, actorId: "manager", recordedAt: "2026-03-19T13:00:00Z", linkedWhatsApp: true,
  snapshot: { currencyId: "7", code: "RWF", decimals: 0, orderCount: 1, openingMinor: 50000, entries,
    expectedMinor: 490000, varianceMinor: -5000 },
}
const base = "/api/register-reports/9?organizationId=3&companyId=2&configId=4"
const post = (expected: object, url = base) => {
  const calls = api.mock.calls.filter(([, options]) => options?.method === "POST")
  expect(calls).toHaveLength(1)
  expect(calls[0]![0]).toBe(url)
  expect(JSON.parse(calls[0]![1].body)).toEqual({
    expectedActor: "operator", currencyId: "7", code: "RWF", decimals: 0, openingMinor: 50000, orderCount: 1, ...expected,
  })
}

it.each(["9007199254740993", "group-9007199254740993"])("links verified message %s without copying its body or closing the session", async (id) => {
  const source = { id, body: "Till 2, counted RWF 485,000", contact: "Store manager" }
  const onPrefill = vi.fn()
  api.mockResolvedValueOnce(Response.json({ ...overview, source }))
    .mockResolvedValueOnce(Response.json({ revision: 1 }))
    .mockResolvedValueOnce(Response.json({ ...overview, source, events: [submitted] }))
  render(<RegisterReports {...register} messageId={source.id} onPrefill={onPrefill} />)
  const report = await screen.findByLabelText("Single cash report") as HTMLTextAreaElement
  expect(screen.queryByText("Review closing balance")).toBeNull()
  expect(report.readOnly).toBe(true)
  expect(report.value).toBe(source.body)
  const receipts = screen.getByLabelText(/Net cash receipts/) as HTMLInputElement
  expect(receipts.readOnly).toBe(true)
  expect(receipts.value).toBe("460000")
  fireEvent.click(screen.getByText(/Use reported count/))
  enter(/Other cash added/, "10000")
  enter(/Cash drops and payouts/, "30000")
  const save = screen.getByRole("button", { name: "Save report" })
  expect(save.hasAttribute("disabled")).toBe(true)
  fireEvent.click(screen.getByRole("checkbox"))
  expect(api).toHaveBeenCalledTimes(1)
  fireEvent.click(save)
  expect(await screen.findByText("Report history updated.")).toBeTruthy()
  expect(screen.getByText(/Recorded by · manager/)).toBeTruthy()
  post({ action: "submit", expectedRevision: 0, entries, reason: "" }, base + "&messageId=" + source.id)
  expect(onPrefill).not.toHaveBeenCalled()
})

it("requires a reason to correct the latest revision and stops on a conflicting write", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, events: [submitted] }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
  render(<RegisterReports {...register} />)
  const count = await screen.findByLabelText(/Counted cash/)
  expect((count as HTMLInputElement).value).toBe("485000")
  fireEvent.change(count, { target: { value: "490000" } })
  fireEvent.click(screen.getByRole("checkbox", { name: /I verified/ }))
  const correct = screen.getByRole("button", { name: "Save correction" })
  expect(correct.hasAttribute("disabled")).toBe(true)
  enter(/Reason for correction/, "Recount")
  fireEvent.click(correct)
  expect((await screen.findByRole("alert")).textContent).toContain("Reload")
  post({ action: "correct", expectedRevision: 1, entries: { ...entries, countedMinor: 490000 }, reason: "Recount" })
  expect(correct.hasAttribute("disabled")).toBe(true)
})

it("reviews a saved revision after closing without sending replacement amounts", async () => {
  const closed = { ...overview, events: [submitted], canSave: false, netCashMinor: null }
  api.mockResolvedValueOnce(Response.json(closed))
    .mockResolvedValueOnce(Response.json({ revision: 2 }))
    .mockResolvedValueOnce(Response.json({ ...closed, events: [
      { ...submitted, revision: 2, actorId: "supervisor", action: "review" }, submitted,
    ] }))
  render(<RegisterReports {...register} open={false} />)
  const review = await screen.findByRole("button", { name: "Mark reviewed" })
  expect(screen.queryByLabelText(/Counted cash/)).toBeNull()
  expect(review.hasAttribute("disabled")).toBe(true)
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.click(review)
  expect(await screen.findByText(/Recorded by · supervisor/)).toBeTruthy()
  post({ action: "review", expectedRevision: 1 })
  expect(screen.queryByRole("button", { name: "Mark reviewed" })).toBeNull()
})

it("does not display an unverified source or accept a submission for another session", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, sessionId: "10", source: { id: "3", body: "Private" } }))
  render(<RegisterReports {...register} messageId="3" />)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByDisplayValue("Private")).toBeNull()
  expect(screen.queryByText("Save report")).toBeNull()
})

it("blocks a stale browser session when the server actor changes", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, actorId: "another operator", events: [submitted] }))
  render(<RegisterReports {...register} />)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByText(/Recorded by · manager/)).toBeNull()
  expect(screen.queryByLabelText(/Counted cash/)).toBeNull()
})

it("offers only a local worksheet when storage is unavailable", async () => {
  api.mockResolvedValueOnce(new Response(null, { status: 503 }))
  render(<RegisterReports {...register} onPrefill={vi.fn()} />)
  expect((await screen.findByRole("alert")).textContent).toContain("temporary worksheet")
  chooseCurrency("7")
  expect(screen.getByLabelText(/Counted cash/)).toBeTruthy()
  expect(screen.queryByText("Review closing balance")).toBeNull()
  expect(screen.queryByText("Save report")).toBeNull()
})


it("does not substitute a direct message for a group reference with the same row number", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, source: { id: "123", body: "Wrong conversation" } }))
  render(<RegisterReports {...register} messageId="group-123" />)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByDisplayValue("Wrong conversation")).toBeNull()
  expect(screen.queryByText("Save report")).toBeNull()
})

const imported = {
  revision: 3, source: "User export", timestamp: "3/18/26, 19:56", token: "approval-specific-hash", countedMinor: 485000,
  alreadyLinked: false, proposal: { amount: "485000", currency: "RWF", date: "2026-03-18", store: "Kigali", reference: "Till 2" },
}
const supplied = { id: "history-9007199254740993", contact: "Unverified sender", body: "Counted RWF 600,000", imported }
const matched = { ...supplied, imported: { ...imported, alreadyLinked: true } }
const evidence = { actorId: "operator", recordedAt: "2026-03-20T13:00:00Z", countedMinor: 485000, code: "RWF", decimals: 0 }

it("prefills only the approved import count alongside its original, then sends no original text or sender", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, source: supplied, canPrefill: true }))
    .mockResolvedValueOnce(Response.json({ revision: 1 }))
    .mockResolvedValueOnce(Response.json({ ...overview, source: matched, events: [{ ...submitted, linkedWhatsApp: false }],
      imports: [{ ...evidence, revision: 1 }] }))
  render(<RegisterReports {...register} messageId={supplied.id} onPrefill={vi.fn()} />)
  expect(await screen.findByText("User-supplied WhatsApp history · Unverified sender")).toBeTruthy()
  expect(screen.getByText("Counted RWF 600,000")).toBeTruthy()
  expect(screen.getByText("2026-03-18 · Kigali · Till 2")).toBeTruthy()
  expect(screen.queryByText(/Received via WhatsApp/)).toBeNull()
  expect(screen.queryByText(/Use reported count/)).toBeNull()
  expect(screen.queryByText("Review closing balance")).toBeNull()
  const count = screen.getByLabelText(/Counted cash/) as HTMLInputElement
  expect(count.value).toBe("485000")
  expect(count.readOnly).toBe(true)
  enter(/Other cash added/, "10000")
  enter(/Cash drops and payouts/, "30000")
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.click(screen.getByRole("button", { name: "Save report" }))
  expect(await screen.findByText(/User-supplied historical count · Unverified · #1/)).toBeTruthy()
  expect(screen.queryByText("Save report")).toBeNull()
  post({ action: "submit", expectedRevision: 0, entries, reason: "", importToken: imported.token, importRevision: 3 }, base + "&messageId=" + supplied.id)
})

it("attaches approved evidence to a closed register without replacing its current revision", async () => {
  const closed = { ...overview, source: supplied, events: [submitted], canSave: false, canReview: false, canAttach: true }
  api.mockResolvedValueOnce(Response.json(closed))
    .mockResolvedValueOnce(Response.json({ revision: 1 }))
    .mockResolvedValueOnce(Response.json({ ...closed, source: matched, imports: [{ ...evidence, revision: null }] }))
  render(<RegisterReports {...register} open={false} messageId={supplied.id} />)
  const attach = await screen.findByRole("button", { name: "Attach historical count" })
  expect(attach.hasAttribute("disabled")).toBe(true)
  expect(screen.queryByLabelText(/Counted cash/)).toBeNull()
  fireEvent.click(screen.getByRole("checkbox"))
  fireEvent.click(attach)
  expect(await screen.findByText("User-supplied historical count · Unverified")).toBeTruthy()
  expect(screen.queryByText("Attach historical count")).toBeNull()
  expect(screen.getByText(/Recorded by · manager/)).toBeTruthy()
  post({ action: "attach", expectedRevision: 1, importToken: imported.token, importRevision: 3 }, base + "&messageId=" + supplied.id)
})

it("rejects a historical count in a different currency before displaying the original", async () => {
  const source = { ...supplied, imported: { ...imported, proposal: { ...imported.proposal, currency: "USD" } } }
  api.mockResolvedValueOnce(Response.json({ ...overview, source }))
  render(<RegisterReports {...register} messageId={supplied.id} />)
  expect(await screen.findByRole("alert")).toBeTruthy()
  expect(screen.queryByText(supplied.body)).toBeNull()
  expect(screen.queryByText("Save report")).toBeNull()
})


it("removes the imported text and attachment action after an approval conflict", async () => {
  api.mockResolvedValueOnce(Response.json({ ...overview, source: supplied, canAttach: true, canSave: false }))
    .mockResolvedValueOnce(new Response(null, { status: 409 }))
  render(<RegisterReports {...register} open={false} messageId={supplied.id} />)
  fireEvent.click(await screen.findByRole("checkbox"))
  fireEvent.click(screen.getByRole("button", { name: "Attach historical count" }))
  expect((await screen.findByRole("alert")).textContent).toContain("Reload")
  expect(screen.queryByText(supplied.body)).toBeNull()
  expect(screen.queryByText("Attach historical count")).toBeNull()
  post({ action: "attach", expectedRevision: 0, importToken: imported.token, importRevision: 3 }, base + "&messageId=" + supplied.id)
})

it("shows only corrected cash amounts, including zero, between consecutive saved revisions", async () => {
  const corrected = { ...submitted, action: "correct", revision: 2, reason: "Recount",
    snapshot: { ...submitted.snapshot, entries: { ...entries, countedMinor: 490000 }, varianceMinor: 0 } }
  api.mockResolvedValueOnce(Response.json({ ...overview, events: [corrected, submitted] }))
  render(<RegisterReports {...register} open={false} />)
  const diff = await screen.findByTestId("history-field-diff")
  expect([...diff.querySelectorAll("dt")].map(node => node.textContent)).toEqual(["pos.session.cashEnd", "pos.cash.variance"])
  expect(diff.textContent).toContain("#1")
  expect(diff.textContent).toContain("#2")
  expect(diff.textContent).toContain("485,000 RWF")
  expect(diff.textContent).toContain("490,000 RWF")
  expect(diff.querySelectorAll('[data-diff-mark="added"]')[1]?.textContent).toContain("0 RWF")
  expect(screen.getByText("Recount")).toBeTruthy()
  expect(api).toHaveBeenCalledTimes(1)
})

it.each([
  { revision: 3 }, { action: "review" }, { snapshot: { ...submitted.snapshot, code: "USD" } },
  { snapshot: { ...submitted.snapshot, currencyId: "8" } }, { snapshot: { ...submitted.snapshot, decimals: 2 } },
])("keeps decisions, revision gaps and incompatible currencies out of the comparison", async patch => {
  const latest = { ...submitted, action: "correct", revision: 2, reason: "Checked", ...patch }
  const previous = { ...submitted, snapshot: { ...submitted.snapshot, openingMinor: 40000 } }
  api.mockResolvedValueOnce(Response.json({ ...overview, events: [latest, previous] }))
  render(<RegisterReports {...register} open={false} />)
  await screen.findByText("Checked")
  expect(screen.queryByTestId("history-field-diff")).toBeNull()
})
