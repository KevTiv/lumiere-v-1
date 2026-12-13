import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { CurrencyFormatProvider } from "../lib/currency-context"
import { chooseSelectValue } from "./select-test-utils"
import { PurchaseImportChecks } from "./purchase-import-checks"

vi.mock("@lumiere/i18n", () => ({ useTranslation: () => ({ t: (key: string) => key }) }))
afterEach(cleanup)

const scope = { organizationId: 1n, companyId: 5n }
const order = { ...scope, id: 33n, currencyId: 8n, currencyRate: 1400 }
const line = {
  ...scope,
  orderId: 33n,
  id: 77n,
  productQty: 7,
  qtyReceived: 2,
  datePlanned: "2026-05-01T00:00:00Z",
}
function update(name: string, value: string) {
  fireEvent.change(screen.getByLabelText(new RegExp(`purchasing.checks.${name}`)), { target: { value } })
}

it("limits manual checks to the authorized company and positive remaining quantities", () => {
  const view = render(
    <PurchaseImportChecks
      scope={scope}
      order={order}
      lines={[
        { ...line, companyId: 7n },
        { ...line, qtyReceived: 7 },
      ]}
    />,
  )
  expect(screen.queryByTestId("purchase-import-checks")).toBeNull()
  view.rerender(<PurchaseImportChecks scope={scope} order={order} lines={[line]} />)
  fireEvent.click(screen.getByText("purchasing.checks.title"))
  expect(screen.getByLabelText("purchasing.checks.quantity")).toHaveProperty("value", "5")
  expect(screen.getByLabelText("purchasing.checks.promised")).toHaveProperty("value", "2026-05-01T00:00")
  view.rerender(<PurchaseImportChecks scope={{ ...scope, companyId: 6n }} order={order} lines={[line]} />)
  expect(screen.queryByTestId("purchase-import-checks")).toBeNull()
})

it("uses the PO snapshot in the company's quote direction, without sending an ERP command", () => {
  render(
    <CurrencyFormatProvider locale="en" defaultCode="RWF" currencies={[{ id: 8n, code: "USD" }]}>
      <PurchaseImportChecks scope={scope} order={order} lines={[]} />
    </CurrencyFormatProvider>,
  )
  fireEvent.click(screen.getByText("purchasing.checks.title"))
  expect(screen.getByLabelText(/purchasing.checks.baseline/)).toHaveProperty("value", "1400")
  update("source", "Bank A")
  update("published", new Date().toISOString().slice(0, 16))
  update("rate", "1442")
  update("amount", "10000")
  fireEvent.click(screen.getByText("purchasing.checks.evaluate"))
  expect(screen.getByRole("status").textContent).toContain("420,000 RWF")
  fireEvent.click(screen.getByText("purchasing.checks.evaluate"))
  expect(screen.getByRole("status").textContent).toContain("purchasing.checks.duplicate")
})

it("projects warehouse readiness from an actual port arrival while leaving the open receipt unchanged", () => {
  render(<PurchaseImportChecks scope={scope} order={order} lines={[line]} />)
  fireEvent.click(screen.getByText("purchasing.checks.title"))
  const now = Date.now()
  const hours = (offset: number) => new Date(now + offset * 3_600_000).toISOString().slice(0, 16)
  update("source", "Forwarder")
  update("published", hours(0))
  update("promised", hours(-37))
  update("booking", "Container 7")
  chooseSelectValue(screen.getByRole("combobox", { name: "purchasing.checks.milestone" }), "actual")
  update("time", hours(-1))
  update("customs", "10")
  update("inland", "3")
  update("cover", hours(6))
  fireEvent.click(screen.getByText("purchasing.checks.evaluate"))
  expect(screen.getByRole("status").textContent).toContain("49.0 h")
  expect(screen.getByRole("status").textContent).toContain("purchasing.checks.shortage")
  expect(screen.getByLabelText("purchasing.checks.quantity")).toHaveProperty("value", "5")
})
