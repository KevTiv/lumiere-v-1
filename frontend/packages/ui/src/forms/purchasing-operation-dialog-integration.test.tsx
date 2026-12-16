import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createInstance } from "i18next"
import { afterEach, expect, it, vi } from "vitest"
import { PurchasingOperationDialogs } from "../../../../web/app/(modules)/purchasing/purchasing-operation-dialogs"

afterEach(cleanup)

it("submits and retries a purchasing operation from the separate modal footer", async () => {
  const i18n = createInstance()
  await i18n.init({ lng: "en", fallbackLng: false, resources: { en: { translation: {} } } })
  const award = vi.fn().mockRejectedValueOnce(new Error("The bid could not be awarded.")).mockResolvedValueOnce(undefined)
  const dismiss = vi.fn()
  const noop = async () => {}

  render(
    <PurchasingOperationDialogs
      request={{ kind: "award-rfq-bid", rfqId: "9", bidId: "13" }}
      defaultCurrencyId={2n}
      options={{
        requisitions: [],
        rfqs: [{ value: "9", currencyId: "2", label: "RFQ/9" }],
        rfqBids: [{ value: "13", rfqId: "9", label: "Bid 13" }],
        vendors: [], products: [], uoms: [], purchaseOrders: [], purchaseReturns: [],
        journals: [], expenseAccounts: [], payableAccounts: [],
      }}
      t={i18n.t}
      onDismiss={dismiss}
      onApproveSupplierIntake={noop}
      onCreateRfq={noop}
      onAddRfqBid={noop}
      onAwardRfqBid={award}
      onCreatePurchaseReturn={noop}
      onCreateVendorCredit={noop}
    />,
  )

  const dialog = within(screen.getByRole("dialog", { name: "Award RFQ bid" }))
  const submit = dialog.getByRole("button", { name: "Award RFQ bid", exact: true })
  fireEvent.click(submit)
  expect(await dialog.findByRole("alert")).toHaveProperty("textContent", "The bid could not be awarded.")
  expect(dismiss).not.toHaveBeenCalled()
  fireEvent.click(submit)
  await waitFor(() => expect(dismiss).toHaveBeenCalledOnce())
  expect(award.mock.calls).toEqual([[{ rfqId: "9", bidId: "13" }], [{ rfqId: "9", bidId: "13" }]])
})
