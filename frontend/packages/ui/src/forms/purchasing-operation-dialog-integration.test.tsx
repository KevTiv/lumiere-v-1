import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { createInstance } from "i18next"
import type { ComponentProps } from "react"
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

it("previews a proportional 50 + 9 vendor credit from a posted bill and submits with source_bill_id metadata", async () => {
  const i18n = createInstance()
  await i18n.init({ lng: "en", fallbackLng: false, resources: { en: { translation: {} } } })
  const createCredit = vi.fn().mockResolvedValueOnce(undefined)
  const dismiss = vi.fn()
  const noop = async () => {}

  render(
    <PurchasingOperationDialogs
      request={{ kind: "create-vendor-credit", purchaseReturnId: "90" }}
      defaultCurrencyId={1n}
      options={{
        requisitions: [],
        rfqs: [],
        rfqBids: [],
        vendors: [],
        products: [],
        uoms: [],
        purchaseOrders: [],
        purchaseReturns: [{ value: "90", label: "VRMA/0090" }],
        journals: [{ value: "7", label: "BILL · Purchase Journal" }],
        expenseAccounts: [{ value: "5001", label: "5001 Cost of Goods" }],
        payableAccounts: [{ value: "2001", label: "2001 Accounts Payable" }],
        vendorCreditContext: {
          purchaseReturns: [{ id: 90, name: "VRMA/0090", purchaseOrderId: 5, partnerId: 22, state: "confirmed", creditMoveId: null }],
          purchaseReturnLines: [
            { id: 901, purchaseReturnId: 90, purchaseOrderLineId: 11, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
          ],
          purchaseOrders: [{ id: 5, name: "PO/0005", partnerId: 22, invoiceIds: [42] }],
          purchaseOrderLines: [
            { id: 11, orderId: 5, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [4201] },
          ],
          accountMoves: [
            { id: 42, name: "BILL/0042", moveType: { tag: "InInvoice" }, state: { tag: "Posted" }, journalId: 7, partnerId: 22, currencyId: 1, companyCurrencyId: 1, amountTax: 18, metadata: null },
          ],
          accountMoveLines: [
            { id: 4201, moveId: 42, accountId: 5001, accountInternalType: null, name: "Widget", quantity: 2, priceUnit: 50, discount: 0, priceSubtotal: 100, priceTotal: 118, debit: 100, credit: 0, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [18], excludeFromInvoiceTab: false, productId: 10, productUomId: 1 },
            { id: 4202, moveId: 42, accountId: 1401, accountInternalType: null, name: "Input VAT 18%", quantity: 1, priceUnit: 18, discount: 0, priceSubtotal: 18, priceTotal: 18, debit: 18, credit: 0, taxBaseAmount: 100, taxLineId: 18, taxGroupId: 3, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
            { id: 4203, moveId: 42, accountId: 2001, accountInternalType: "Payable", name: "AP", quantity: 1, priceUnit: 118, discount: 0, priceSubtotal: 118, priceTotal: 118, debit: 0, credit: 118, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
          ],
          currencies: [{ id: 1, code: "USD", decimalPlaces: 2 }],
          accountLabelById: new Map([["5001", "5001 Cost of Goods"], ["1401", "1401 Input VAT"], ["2001", "2001 Accounts Payable"]]),
          journalLabelById: new Map([["7", "BILL · Purchase Journal"]]),
          productLabelById: new Map([["10", "Widget"]]),
        },
      }}
      t={i18n.t}
      onDismiss={dismiss}
      onApproveSupplierIntake={noop}
      onCreateRfq={noop}
      onAddRfqBid={noop}
      onAwardRfqBid={noop}
      onCreatePurchaseReturn={noop}
      onCreateVendorCredit={createCredit}
    />,
  )

  const dialog = within(screen.getByRole("dialog", { name: "Create vendor credit" }))
  const preview = dialog.getByTestId("vendor-credit-preview")
  expect(preview.textContent).toContain("BILL/0042")
  expect(preview.textContent).toContain("50.00 USD")
  expect(preview.textContent).toContain("9.00 USD")
  expect(preview.textContent).toContain("59.00 USD")

  const submit = dialog.getByRole("button", { name: "Create vendor credit", exact: true }) as HTMLButtonElement
  expect(submit.disabled).toBe(false)
  fireEvent.click(submit)
  await waitFor(() => expect(dismiss).toHaveBeenCalledOnce())
  expect(createCredit).toHaveBeenCalledWith({
    purchaseReturnId: "90",
    params: {
      journalId: 7n,
      expenseAccountId: 5001n,
      payableAccountId: 2001n,
      metadata: JSON.stringify({ source_bill_id: 42 }),
    },
  })
})

it("blocks ambiguous legacy vendor returns for manual review and disables submission", async () => {
  const i18n = createInstance()
  await i18n.init({ lng: "en", fallbackLng: false, resources: { en: { translation: {} } } })
  const createCredit = vi.fn()
  const noop = async () => {}

  render(
    <PurchasingOperationDialogs
      request={{ kind: "create-vendor-credit", purchaseReturnId: "95" }}
      defaultCurrencyId={1n}
      options={{
        requisitions: [],
        rfqs: [],
        rfqBids: [],
        vendors: [],
        products: [],
        uoms: [],
        purchaseOrders: [],
        purchaseReturns: [{ value: "95", label: "VRMA/0095" }],
        journals: [{ value: "7", label: "BILL · Purchase Journal" }],
        expenseAccounts: [{ value: "5001", label: "5001 Cost of Goods" }],
        payableAccounts: [{ value: "2001", label: "2001 Accounts Payable" }],
        vendorCreditContext: {
          purchaseReturns: [{ id: 95, name: "VRMA/0095", purchaseOrderId: 9, partnerId: 22, state: "confirmed", creditMoveId: null }],
          purchaseReturnLines: [
            { id: 951, purchaseReturnId: 95, purchaseOrderLineId: null, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
          ],
          purchaseOrders: [{ id: 9, name: "PO/0009", partnerId: 22, invoiceIds: [51, 52] }],
          purchaseOrderLines: [
            { id: 21, orderId: 9, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [5101] },
            { id: 22, orderId: 9, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [5201] },
          ],
          accountMoves: [
            { id: 51, name: "BILL/0051", moveType: { tag: "InInvoice" }, state: { tag: "Posted" }, journalId: 7, partnerId: 22, currencyId: 1, companyCurrencyId: 1, amountTax: 0, metadata: null },
            { id: 52, name: "BILL/0052", moveType: { tag: "InInvoice" }, state: { tag: "Posted" }, journalId: 7, partnerId: 22, currencyId: 1, companyCurrencyId: 1, amountTax: 0, metadata: null },
          ],
          accountMoveLines: [
            { id: 5101, moveId: 51, accountId: 5001, accountInternalType: null, name: "Widget", quantity: 2, priceUnit: 50, discount: 0, priceSubtotal: 100, priceTotal: 100, debit: 100, credit: 0, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: false, productId: 10, productUomId: 1 },
            { id: 5102, moveId: 51, accountId: 2001, accountInternalType: "Payable", name: "AP", quantity: 1, priceUnit: 100, discount: 0, priceSubtotal: 100, priceTotal: 100, debit: 0, credit: 100, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
            { id: 5201, moveId: 52, accountId: 5001, accountInternalType: null, name: "Widget", quantity: 2, priceUnit: 50, discount: 0, priceSubtotal: 100, priceTotal: 100, debit: 100, credit: 0, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: false, productId: 10, productUomId: 1 },
            { id: 5202, moveId: 52, accountId: 2001, accountInternalType: "Payable", name: "AP", quantity: 1, priceUnit: 100, discount: 0, priceSubtotal: 100, priceTotal: 100, debit: 0, credit: 100, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
          ],
          currencies: [{ id: 1, code: "USD", decimalPlaces: 2 }],
          accountLabelById: new Map(),
          journalLabelById: new Map(),
          productLabelById: new Map(),
        },
      }}
      t={i18n.t}
      onDismiss={noop}
      onApproveSupplierIntake={noop}
      onCreateRfq={noop}
      onAddRfqBid={noop}
      onAwardRfqBid={noop}
      onCreatePurchaseReturn={noop}
      onCreateVendorCredit={createCredit}
    />,
  )

  const dialog = within(screen.getByRole("dialog", { name: "Create vendor credit" }))
  expect(dialog.getByTestId("vendor-credit-blocked-review").textContent).toContain("Blocked for manual review")
  const submit = dialog.getByRole("button", { name: "Create vendor credit", exact: true }) as HTMLButtonElement
  expect(submit.disabled).toBe(true)
  expect(createCredit).not.toHaveBeenCalled()
})

const creditOptions: ComponentProps<typeof PurchasingOperationDialogs>["options"] = {
  requisitions: [],
  rfqs: [],
  rfqBids: [],
  vendors: [],
  products: [],
  uoms: [],
  purchaseOrders: [],
  purchaseReturns: [{ value: "90", label: "VRMA/0090" }],
  journals: [{ value: "7", label: "BILL · Purchase Journal" }],
  expenseAccounts: [{ value: "5001", label: "5001 Cost of Goods" }],
  payableAccounts: [{ value: "2001", label: "2001 Accounts Payable" }],
  vendorCreditContext: {
    purchaseReturns: [{ id: 90, name: "VRMA/0090", purchaseOrderId: 5, partnerId: 22, state: "confirmed", creditMoveId: null }],
    purchaseReturnLines: [
      { id: 901, purchaseReturnId: 90, purchaseOrderLineId: 11, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
    ],
    purchaseOrders: [{ id: 5, name: "PO/0005", partnerId: 22, invoiceIds: [42] }],
    purchaseOrderLines: [
      { id: 11, orderId: 5, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [4201] },
    ],
    accountMoves: [
      { id: 42, name: "BILL/0042", moveType: { tag: "InInvoice" }, state: { tag: "Posted" }, journalId: 7, partnerId: 22, currencyId: 1, companyCurrencyId: 1, amountTax: 18, metadata: null },
    ],
    accountMoveLines: [
      { id: 4201, moveId: 42, accountId: 5001, accountInternalType: null, name: "Widget", quantity: 2, priceUnit: 50, discount: 0, priceSubtotal: 100, priceTotal: 118, debit: 100, credit: 0, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [18], excludeFromInvoiceTab: false, productId: 10, productUomId: 1 },
      { id: 4202, moveId: 42, accountId: 1401, accountInternalType: null, name: "Input VAT 18%", quantity: 1, priceUnit: 18, discount: 0, priceSubtotal: 18, priceTotal: 18, debit: 18, credit: 0, taxBaseAmount: 100, taxLineId: 18, taxGroupId: 3, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
      { id: 4203, moveId: 42, accountId: 2001, accountInternalType: "Payable", name: "AP", quantity: 1, priceUnit: 118, discount: 0, priceSubtotal: 118, priceTotal: 118, debit: 0, credit: 118, taxBaseAmount: 0, taxLineId: null, taxGroupId: null, taxIds: [], excludeFromInvoiceTab: true, productId: null, productUomId: null },
    ],
    currencies: [{ id: 1, code: "USD", decimalPlaces: 2 }],
    accountLabelById: new Map([["5001", "5001 Cost of Goods"], ["1401", "1401 Input VAT"], ["2001", "2001 Accounts Payable"]]),
    journalLabelById: new Map([["7", "BILL · Purchase Journal"]]),
    productLabelById: new Map([["10", "Widget"]]),
  },
}

async function renderDialog(request: ComponentProps<typeof PurchasingOperationDialogs>["request"]) {
  const i18n = createInstance()
  await i18n.init({ lng: "en", fallbackLng: false, resources: { en: { translation: {} } } })
  const dismiss = vi.fn()
  const noop = async () => {}
  render(
    <PurchasingOperationDialogs
      request={request}
      defaultCurrencyId={1n}
      options={{ ...creditOptions, rfqs: [{ value: "9", currencyId: "1", label: "RFQ/9" }] }}
      t={i18n.t}
      onDismiss={dismiss}
      onApproveSupplierIntake={noop}
      onCreateRfq={noop}
      onAddRfqBid={noop}
      onAwardRfqBid={noop}
      onCreatePurchaseReturn={noop}
      onCreateVendorCredit={noop}
    />,
  )
  return dismiss
}
const escape = () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })

it("closes an untouched purchasing dialog without asking", async () => {
  const dismiss = await renderDialog({ kind: "add-rfq-bid", rfqId: "9" })
  escape()
  expect(screen.queryByTestId("discard-changes-dialog")).toBeNull()
  expect(dismiss).toHaveBeenCalledOnce()
})

it("keeps a changed purchasing dialog until the user discards it", async () => {
  const dismiss = await renderDialog({ kind: "add-rfq-bid", rfqId: "9" })
  fireEvent.change(screen.getByLabelText("Notes"), { target: { value: "Delivery in May" } })
  escape()
  expect(dismiss).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(screen.getByTestId("discard-changes-keep"))
  fireEvent.click(screen.getByTestId("discard-changes-keep"))
  expect(screen.getByLabelText("Notes")).toHaveProperty("value", "Delivery in May")
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
  fireEvent.click(screen.getByTestId("discard-changes-confirm"))
  expect(dismiss).toHaveBeenCalledOnce()
})

it("does not treat accounts filled in from the bill as the user's edits", async () => {
  const dismiss = await renderDialog({ kind: "create-vendor-credit", purchaseReturnId: "90" })
  expect(screen.getByTestId("vendor-credit-preview").textContent).toContain("BILL/0042")
  escape()
  expect(screen.queryByTestId("discard-changes-dialog")).toBeNull()
  expect(dismiss).toHaveBeenCalledOnce()
})
