import { webcrypto } from "node:crypto"
import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { I18nProvider } from "@lumiere/i18n"
import { QueryClient, QueryClientProvider } from "../../../query-hooks/node_modules/@tanstack/react-query"
import { StockDraftSession } from "../../../../web/app/(modules)/inventory/stock-draft-session"
import {
  StockDraftReview,
  type SupplyScenario,
} from "../../../../web/app/(modules)/inventory/stock-draft-review"

const state = vi.hoisted(() => ({ send: vi.fn(), canCreate: true, companyId: 11 }))
vi.mock("@lumiere/query-hooks/http", () => ({ apiFetch: state.send }))
vi.mock("@lumiere/erp-session", () => ({
  useErpSession: () => ({
    identity: "buyer",
    organizationId: 7,
    activeCompanyId: state.companyId,
    activeCompanyReady: true,
  }),
}))
vi.mock("@lumiere/ui/lib/rbac-context", () => ({
  useRBAC: () => ({
    permissionsReady: true,
    currentUser: { id: "buyer", roles: ["purchasing"] },
    checkPermission: (_: string, action: string) => ({ allowed: action === "read" || state.canCreate }),
  }),
}))
vi.mock("@lumiere/ui", () => ({
  useCurrencyFormat: () => ({
    locale: "en",
    money: (n: number, currency: string) => n.toLocaleString("en") + " " + currency,
  }),
}))

const scope = { organizationId: 7n, companyId: 11n }
const scenario: SupplyScenario = {
  input: {
    ...scope,
    productId: "41",
    locationId: "119",
    uomId: "13",
    tracking: "none",
    today: "2026-12-12",
    dueDate: "2026-12-15",
    quantity: 12,
    quants: [],
    moves: [],
  },
  shortfall: 4,
  product: "Feed",
  unit: "bag",
  destination: "Main store",
}
const offer = {
  offerId: "1",
  vendorId: "81",
  vendor: "Valley Feeds",
  minimum: 2,
  price: 28500,
  currency: "RWF",
  currencyId: "2",
  total: 114000,
  quantity: 4,
  arrival: "2026-12-14",
  from: null,
  until: null,
}
const transfer = {
  locationId: "120",
  name: "Remera",
  minimum: 2,
  available: 6,
  committed: 0,
  quantity: 4,
  remaining: 0,
  arrival: "2026-12-14",
}
let client: QueryClient

function panel(option: typeof offer | typeof transfer = offer) {
  return (
    <I18nProvider language="en">
      <QueryClientProvider client={client}>
        <StockDraftSession scope={scope} title="Stock availability" loading={false}>
          <StockDraftReview scenario={scenario} option={option} />
        </StockDraftSession>
      </QueryClientProvider>
    </I18nProvider>
  )
}

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  client = new QueryClient()
  state.send.mockReset()
  state.canCreate = true
  state.companyId = 11
})

afterEach(() => {
  cleanup()
  client.clear()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))

it("changing terms, cancelling, late arrivals and missing permissions never write", () => {
  const view = render(panel())
  click("Review purchase draft")
  expect(screen.getByTestId("stock-draft-review").textContent).toContain("114,000 RWF")
  click("Cancel")
  expect(document.activeElement?.textContent).toBe("Review purchase draft")
  click("Review purchase draft")
  view.rerender(panel({ ...offer, price: 29000, total: 116000 }))
  expect(screen.queryByText("Save draft")).toBeNull()
  view.rerender(panel({ ...offer, arrival: "2026-12-17" }))
  expect(screen.queryByRole("button")).toBeNull()
  state.canCreate = false
  view.rerender(panel(transfer))
  expect(screen.queryByRole("button")).toBeNull()
  state.canCreate = true
  state.companyId = 22
  view.rerender(panel())
  expect(screen.queryByRole("button")).toBeNull()
  expect(state.send).not.toHaveBeenCalled()
})

it("a timeout survives remount and reopens the exact verified order without resending", async () => {
  state.send.mockRejectedValueOnce(new Error("lost response"))
  const view = render(panel())
  click("Review purchase draft")
  click("Save draft")
  await screen.findByText("Check draft")
  const [path, init] = state.send.mock.calls[0]!
  const key = path.split("/").at(-1)
  expect(init.method).toBe("POST")
  expect(JSON.parse(init.body).review.source).toEqual({
    kind: "purchase",
    vendorId: "81",
    offerId: "1",
    currencyId: "2",
    unitPrice: 28500,
    minimum: 2,
  })
  view.unmount()
  render(panel())
  state.send.mockResolvedValueOnce(
    Response.json({
      organizationId: "7",
      companyId: "11",
      idempotencyKey: key,
      kind: "purchase",
      id: "9007199254740993",
    }),
  )
  click("Check draft")
  const link = await screen.findByRole("link")
  expect(link.getAttribute("href")).toBe("/purchasing/orders/9007199254740993?companyId=11")
  expect(state.send.mock.calls[1]).toEqual([path + "?organizationId=7", { method: "GET", cache: "no-store" }])
  expect(state.send).toHaveBeenCalledTimes(2)
})

it("shows the previous donor quantity alongside the refreshed transfer and requires fresh approval", async () => {
  state.send.mockResolvedValueOnce(Response.json({ error: "stock_review_stale" }, { status: 409 }))
  const view = render(panel(transfer))
  click("Review transfer draft")
  click("Save draft")
  await screen.findByText(/Review the refreshed stock/)
  expect(screen.queryByText("Save draft")).toBeNull()
  view.rerender(panel({ ...transfer, available: 5, quantity: 3, remaining: 1 }))
  click("Review transfer draft")
  const preview = screen.getByTestId("stock-draft-review").textContent
  expect(preview).toContain("Previous review · 4 bag")
  expect(preview).toContain("Still needed after transfer · 1 bag")
  expect(state.send).toHaveBeenCalledTimes(1)
  state.send.mockImplementationOnce((path: string) =>
    Response.json({
      organizationId: "7",
      companyId: "11",
      idempotencyKey: path.split("/").at(-1),
      kind: "transfer",
      id: "903",
    }),
  )
  click("Save draft")
  expect((await screen.findByRole("link")).getAttribute("href")).toBe("/inventory/transfers/903?companyId=11")
  expect(state.send.mock.calls[1]![0]).not.toBe(state.send.mock.calls[0]![0])
  expect(JSON.parse(state.send.mock.calls[1]![1].body).review.draftQuantity).toBe(3)
})

it("reuses the original request key after comparing a different source while the result is uncertain", async () => {
  state.send.mockRejectedValueOnce(new Error("lost response")).mockResolvedValueOnce(Response.json(null))
  render(panel())
  click("Review purchase draft")
  click("Save draft")
  fireEvent.click(await screen.findByText("Check draft"))
  fireEvent.click(await screen.findByText("Start a new review"))
  const path = state.send.mock.calls[0]![0]
  state.send.mockResolvedValueOnce(Response.json(null)).mockResolvedValueOnce(
    Response.json({
      organizationId: "7",
      companyId: "11",
      idempotencyKey: path.split("/").at(-1),
      kind: "purchase",
      id: "91",
    }),
  )
  click("Review purchase draft")
  click("Save draft")
  await screen.findByRole("link")
  expect(state.send.mock.calls.map(([url, init]) => [url, init.method])).toEqual([
    [path, "POST"],
    [path + "?organizationId=7", "GET"],
    [path + "?organizationId=7", "GET"],
    [path, "POST"],
  ])
})

it("a second panel cannot present another selection's pending receipt as a new save", async () => {
  state.send.mockRejectedValueOnce(new Error("lost response"))
  const first = render(panel())
  const second = render(panel(transfer))
  click("Review purchase draft")
  click("Save draft")
  await screen.findByText("Check draft")
  first.unmount()
  click("Review transfer draft")
  click("Save draft")
  await screen.findByText("Check draft")
  expect(second.queryByRole("link")).toBeNull()
  expect(state.send).toHaveBeenCalledTimes(1)
})
