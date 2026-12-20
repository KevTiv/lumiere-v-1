import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildVendorCreditPreview,
  type AccountMoveLineSummaryRow,
  type AccountMoveSummaryRow,
  type CurrencyPrecisionRow,
  type PurchaseOrderLineSummaryRow,
  type PurchaseOrderSummaryRow,
  type PurchaseReturnLineRow,
  type PurchaseReturnSummaryRow,
} from "./vendor-return-credit-preview"

const USD: CurrencyPrecisionRow = { id: 1, code: "USD", decimalPlaces: 2 }

function makeTaxedBill(
  billId: number,
  quantity: number,
  subtotal: number,
  tax: number,
): { move: AccountMoveSummaryRow; lines: AccountMoveLineSummaryRow[] } {
  const total = Math.round((subtotal + tax) * 100) / 100
  return {
    move: {
      id: billId,
      name: `BILL/${billId}`,
      moveType: { tag: "InInvoice" },
      state: { tag: "Posted" },
      journalId: 7,
      partnerId: 22,
      currencyId: 1,
      companyCurrencyId: 1,
      amountTax: tax,
      metadata: null,
    },
    lines: [
      {
        id: billId * 100 + 1,
        moveId: billId,
        accountId: 5001,
        accountInternalType: null,
        name: "Product 10",
        quantity,
        priceUnit: subtotal / quantity,
        discount: 0,
        priceSubtotal: subtotal,
        priceTotal: total,
        debit: subtotal,
        credit: 0,
        taxBaseAmount: 0,
        taxLineId: null,
        taxGroupId: null,
        taxIds: tax > 0 ? [18] : [],
        excludeFromInvoiceTab: false,
        productId: 10,
        productUomId: 1,
      },
      {
        id: billId * 100 + 2,
        moveId: billId,
        accountId: 1401,
        accountInternalType: null,
        name: "Input VAT 18%",
        quantity: 1,
        priceUnit: tax,
        discount: 0,
        priceSubtotal: tax,
        priceTotal: tax,
        debit: tax,
        credit: 0,
        taxBaseAmount: subtotal,
        taxLineId: 18,
        taxGroupId: 3,
        taxIds: [],
        excludeFromInvoiceTab: true,
        productId: null,
        productUomId: null,
      },
      {
        id: billId * 100 + 3,
        moveId: billId,
        accountId: 2001,
        accountInternalType: "Payable",
        name: "Accounts Payable",
        quantity: 1,
        priceUnit: total,
        discount: 0,
        priceSubtotal: total,
        priceTotal: total,
        debit: 0,
        credit: total,
        taxBaseAmount: 0,
        taxLineId: null,
        taxGroupId: null,
        taxIds: [],
        excludeFromInvoiceTab: true,
        productId: null,
        productUomId: null,
      },
    ],
  }
}

describe("buildVendorCreditPreview (FIN-03)", () => {
  it("previews 50 + 9 proportional vendor credit for returning half of a 100 + 18 tax bill", () => {
    const bill = makeTaxedBill(42, 2, 100, 18)
    const purchaseOrders: PurchaseOrderSummaryRow[] = [
      { id: 5, name: "PO/0005", partnerId: 22, invoiceIds: [42] },
    ]
    const purchaseOrderLines: PurchaseOrderLineSummaryRow[] = [
      { id: 11, orderId: 5, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [4201] },
    ]
    const purchaseReturns: PurchaseReturnSummaryRow[] = [
      { id: 90, name: "VRMA/0090", purchaseOrderId: 5, partnerId: 22, state: "confirmed", creditMoveId: null },
    ]
    const purchaseReturnLines: PurchaseReturnLineRow[] = [
      { id: 901, purchaseReturnId: 90, purchaseOrderLineId: 11, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
    ]

    const preview = buildVendorCreditPreview({
      purchaseReturnId: "90",
      purchaseReturns,
      purchaseReturnLines,
      purchaseOrders,
      purchaseOrderLines,
      accountMoves: [bill.move],
      accountMoveLines: bill.lines,
      currencies: [USD],
    })

    assert.equal(preview.status, "ready")
    if (preview.status !== "ready") return
    assert.equal(preview.plan.sourceBillId, "42")
    assert.equal(preview.plan.journalId, "7")
    assert.equal(preview.plan.payableAccountId, "2001")
    assert.equal(preview.plan.amountUntaxedDoc, 50)
    assert.equal(preview.plan.amountTaxDoc, 9)
    assert.equal(preview.plan.amountTotalDoc, 59)
    assert.equal(preview.plan.expenseLines[0]?.expenseAccountId, "5001")
    assert.equal(preview.plan.taxLines[0]?.taxAccountId, "1401")
    assert.equal(preview.plan.taxLines[0]?.amountDoc, 9)
  })

  it("caps repeat returns and absorbs rounding remainder on the final return", () => {
    const bill = makeTaxedBill(43, 3, 100, 18.01)
    const purchaseOrders: PurchaseOrderSummaryRow[] = [
      { id: 6, name: "PO/0006", partnerId: 22, invoiceIds: [43] },
    ]
    const purchaseOrderLines: PurchaseOrderLineSummaryRow[] = [
      { id: 12, orderId: 6, productId: 10, productUom: 1, priceUnit: 100 / 3, qtyReceived: 3, qtyInvoiced: 3, invoiceLines: [4301] },
    ]

    const priorMoves: AccountMoveSummaryRow[] = [
      bill.move,
      {
        id: 501,
        name: "BILL/CREDIT-1",
        moveType: { tag: "InRefund" },
        state: { tag: "Posted" },
        journalId: 7,
        partnerId: 22,
        currencyId: 1,
        companyCurrencyId: 1,
        metadata: JSON.stringify({
          vendor_return_credit_version: 1,
          source_bill_id: 43,
          line_allocations: [
            {
              source_bill_line_id: 4301,
              quantity: 1,
              subtotal_doc_minor: 3333,
              taxes: [{ tax_id: 18, amount_doc_minor: 600 }],
            },
          ],
        }),
      },
      {
        id: 502,
        name: "BILL/CREDIT-2",
        moveType: { tag: "InRefund" },
        state: { tag: "Draft" },
        journalId: 7,
        partnerId: 22,
        currencyId: 1,
        companyCurrencyId: 1,
        metadata: JSON.stringify({
          vendor_return_credit_version: 1,
          source_bill_id: 43,
          line_allocations: [
            {
              source_bill_line_id: 4301,
              quantity: 1,
              subtotal_doc_minor: 3334,
              taxes: [{ tax_id: 18, amount_doc_minor: 601 }],
            },
          ],
        }),
      },
    ]

    const overQty = buildVendorCreditPreview({
      purchaseReturnId: "91",
      purchaseReturns: [{ id: 91, purchaseOrderId: 6, partnerId: 22, state: "confirmed", creditMoveId: null }],
      purchaseReturnLines: [
        { id: 911, purchaseReturnId: 91, purchaseOrderLineId: 12, productId: 10, productUom: 1, productUomQty: 2, priceUnit: 100 / 3, toRefund: true },
      ],
      purchaseOrders,
      purchaseOrderLines,
      accountMoves: priorMoves,
      accountMoveLines: bill.lines,
      currencies: [USD],
    })
    assert.equal(overQty.status, "blocked")
    if (overQty.status === "blocked") {
      assert.equal(overQty.reasonCode, "return_quantity_exceeds_remaining")
    }

    const finalReturn = buildVendorCreditPreview({
      purchaseReturnId: "92",
      purchaseReturns: [{ id: 92, purchaseOrderId: 6, partnerId: 22, state: "confirmed", creditMoveId: null }],
      purchaseReturnLines: [
        { id: 912, purchaseReturnId: 92, purchaseOrderLineId: 12, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 100 / 3, toRefund: true },
      ],
      purchaseOrders,
      purchaseOrderLines,
      accountMoves: priorMoves,
      accountMoveLines: bill.lines,
      currencies: [USD],
    })
    assert.equal(finalReturn.status, "ready")
    if (finalReturn.status !== "ready") return
    assert.equal(finalReturn.plan.amountUntaxedDocMinor, 3333)
    assert.equal(finalReturn.plan.amountTaxDocMinor, 600)
    assert.equal(finalReturn.plan.amountTotalDocMinor, 3933)
    assert.equal(finalReturn.plan.expenseLines[0]?.isFinalReturn, true)
    assert.equal(3333 + 3334 + finalReturn.plan.amountUntaxedDocMinor, 10000)
    assert.equal(600 + 601 + finalReturn.plan.amountTaxDocMinor, 1801)
  })

  it("blocks ambiguous legacy records and missing posted tax splits for manual review", () => {
    const bill1 = makeTaxedBill(51, 2, 100, 18)
    const bill2 = makeTaxedBill(52, 2, 100, 18)

    const ambiguous = buildVendorCreditPreview({
      purchaseReturnId: "95",
      purchaseReturns: [{ id: 95, purchaseOrderId: 9, partnerId: 22, state: "confirmed", creditMoveId: null }],
      purchaseReturnLines: [
        { id: 951, purchaseReturnId: 95, purchaseOrderLineId: null, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
      ],
      purchaseOrders: [{ id: 9, name: "PO/0009", partnerId: 22, invoiceIds: [51, 52] }],
      purchaseOrderLines: [
        { id: 21, orderId: 9, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [5101] },
        { id: 22, orderId: 9, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [5201] },
      ],
      accountMoves: [bill1.move, bill2.move],
      accountMoveLines: [...bill1.lines, ...bill2.lines],
      currencies: [USD],
    })
    assert.equal(ambiguous.status, "blocked")
    if (ambiguous.status === "blocked") {
      assert.equal(ambiguous.reasonCode, "ambiguous_bill_line_linkage")
    }

    const brokenBill = makeTaxedBill(53, 2, 100, 18)
    brokenBill.lines = brokenBill.lines.filter((line) => line.taxLineId === null)
    const missingTax = buildVendorCreditPreview({
      purchaseReturnId: "96",
      purchaseReturns: [{ id: 96, purchaseOrderId: 10, partnerId: 22, state: "confirmed", creditMoveId: null }],
      purchaseReturnLines: [
        { id: 961, purchaseReturnId: 96, purchaseOrderLineId: 31, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
      ],
      purchaseOrders: [{ id: 10, name: "PO/0010", partnerId: 22, invoiceIds: [53] }],
      purchaseOrderLines: [
        { id: 31, orderId: 10, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 2, qtyInvoiced: 2, invoiceLines: [5301] },
      ],
      accountMoves: [brokenBill.move],
      accountMoveLines: brokenBill.lines,
      currencies: [USD],
    })
    assert.equal(missingTax.status, "blocked")
    if (missingTax.status === "blocked") {
      assert.equal(missingTax.reasonCode, "ambiguous_or_missing_tax_split")
    }
  })

  it("supports explicit sourceBillId disambiguation when a PO line spans two posted bills", () => {
    const bill1 = makeTaxedBill(61, 2, 100, 18)
    const bill2 = makeTaxedBill(62, 4, 200, 36)
    const baseInput = {
      purchaseReturnId: "97",
      purchaseReturns: [{ id: 97, purchaseOrderId: 11, partnerId: 22, state: "confirmed", creditMoveId: null }],
      purchaseReturnLines: [
        { id: 971, purchaseReturnId: 97, purchaseOrderLineId: 41, productId: 10, productUom: 1, productUomQty: 1, priceUnit: 50, toRefund: true },
      ],
      purchaseOrders: [{ id: 11, name: "PO/0011", partnerId: 22, invoiceIds: [61, 62] }],
      purchaseOrderLines: [
        { id: 41, orderId: 11, productId: 10, productUom: 1, priceUnit: 50, qtyReceived: 6, qtyInvoiced: 6, invoiceLines: [6101, 6201] },
      ],
      accountMoves: [bill1.move, bill2.move],
      accountMoveLines: [...bill1.lines, ...bill2.lines],
      currencies: [USD],
    }

    const blocked = buildVendorCreditPreview(baseInput)
    assert.equal(blocked.status, "blocked")
    if (blocked.status === "blocked") {
      assert.equal(blocked.reasonCode, "ambiguous_bill_line_linkage")
      assert.equal(blocked.candidateBills?.length, 2)
    }

    const disambiguated = buildVendorCreditPreview({ ...baseInput, sourceBillId: "61" })
    assert.equal(disambiguated.status, "ready")
    if (disambiguated.status !== "ready") return
    assert.equal(disambiguated.plan.sourceBillId, "61")
    assert.equal(disambiguated.plan.amountUntaxedDoc, 50)
    assert.equal(disambiguated.plan.amountTaxDoc, 9)
    assert.equal(disambiguated.plan.amountTotalDoc, 59)
  })
})
