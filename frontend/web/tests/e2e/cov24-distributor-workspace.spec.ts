import { expect, test, type Page } from "@playwright/test"

import { createAndPostPayment, moveSnapshot, openRegisterForm, replay, rows } from "./cov08-support"
import { expectExactRecordFocus, openCanonicalHandoffs } from "./cov25-link-navigation"
import {
  assertMoveLinesBalanced,
  chooseSelectOptionByLabel,
  fetchAccountSelectLabelByInternalType,
  fetchDraftInvoiceMoveIdForSaleOrder,
  fetchSalesInvoiceJournalLabel,
  gotoModule,
  openCreateInvoiceFromOrder,
  postDraftInvoiceViaUi,
  scalarQueryId,
  signIn,
  smokeName,
  submitForm,
} from "./helpers"
import {
  expectCanonicalPickingFocus,
  fetchPickingState,
  runPickingActionViaInventoryUi,
} from "./inventory-picking-fixtures"
import { matchesOperationResponse } from "./operation-response"
import {
  addLaptopLine,
  confirmOrderViaUi,
  createDraftSaleOrder,
  fetchOrderDeliveredQty,
  fetchOrderPickings,
} from "./sales-order-fixtures"

// COV-24 — see docs/plan/erp-cov24-distributor-workspace-status.md.
const PERSONA_PASSWORD = process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

/** The canonical record links the workspace must produce (`buildModuleTabHref`). */
const orderHref = (id: number) => `/sales?tab=orders&filter=${encodeURIComponent(`id:${id}`)}`
const pickingHref = (id: number) => `/inventory?tab=transfers&filter=${encodeURIComponent(`id:${id}`)}`

async function openWorkspace(page: Page) {
  await gotoModule(page, "/distributor", "distributor")
  const enable = page.getByRole("button", { name: /^Enable (distributor )?pack$/i }).first()
  if (await enable.isVisible({ timeout: 5_000 }).catch(() => false)) {
    await enable.click()
  }
  await expect(page.getByTestId("distributor-o2c")).toBeVisible({ timeout: 30_000 })
}

async function invoiceDeliveredOrder(page: Page, orderId: number) {
  await page.getByTestId(`distributor-o2c-row-${orderId}`).click()
  await page.getByTestId(`distributor-o2c-order-${orderId}`).click()
  await expectExactRecordFocus(page, { module: "sales", tab: "orders", id: orderId })
  await openCreateInvoiceFromOrder(page, orderId)
  await chooseSelectOptionByLabel(page, "journalId", await fetchSalesInvoiceJournalLabel(page))
  await chooseSelectOptionByLabel(
    page, "defaultIncomeAccountId", await fetchAccountSelectLabelByInternalType(page, "income"),
  )
  await chooseSelectOptionByLabel(
    page, "receivableAccountId", await fetchAccountSelectLabelByInternalType(page, "receivable"),
  )
  const [created] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "create_invoice_from_sale_order")),
    submitForm(page, "create-invoice-from-sale-order"),
  ])
  expect(created.ok()).toBe(true)
  const invoiceId = await fetchDraftInvoiceMoveIdForSaleOrder(page, orderId)

  // A draft is linked to the exception but does not discharge it.
  await openWorkspace(page)
  await page.getByTestId(`distributor-o2c-row-${orderId}`).click()
  await expect(page.getByTestId(`distributor-o2c-exception-${orderId}-not_invoiced`)).toBeVisible()
  const invoice = page.getByTestId(`distributor-o2c-${orderId}-invoice-${invoiceId}`)
  await expect(invoice).toContainText("draft")
  const exceptionUrl = page.url()
  await invoice.click()
  await expectExactRecordFocus(page, { module: "accounting", tab: "journal-entries", id: invoiceId })
  await postDraftInvoiceViaUi(page, invoiceId)
  await assertMoveLinesBalanced(page, invoiceId)
  return { invoiceId, exceptionUrl }
}

async function settleInvoice(page: Page, invoiceId: number) {
  const { paymentId, amountTotal } = await createAndPostPayment(page, invoiceId)
  expect(amountTotal).toBeGreaterThan(0)
  expect(await moveSnapshot(page, invoiceId)).toEqual({ state: "Posted", paymentState: "NotPaid", residual: amountTotal })
  await openRegisterForm(page, paymentId, invoiceId)
  const [registered] = await Promise.all([
    page.waitForResponse((response) => matchesOperationResponse(response, "register_payment_on_invoice")),
    submitForm(page, "register-payment-invoices"),
  ])
  expect(registered.ok()).toBe(true)
  const settled = { state: "Posted", paymentState: "Paid", residual: 0 }
  await expect.poll(() => moveSnapshot(page, invoiceId), { timeout: 30_000 }).toEqual(settled)
  expect((await replay(page, registered)).ok()).toBe(false)
  expect(await moveSnapshot(page, invoiceId)).toEqual(settled)
  const receipts = (await rows(page, "account-payments")).flatMap((payment) => {
    const ids = payment.reconciledInvoiceIds ?? payment.reconciled_invoice_ids
    const invoiceIds = Array.isArray(ids) ? ids.map(scalarQueryId) : []
    return invoiceIds.includes(invoiceId) ? [{ paymentId: scalarQueryId(payment.id), invoiceIds }] : []
  })
  expect(receipts).toEqual([{ paymentId, invoiceIds: [invoiceId] }])
  return paymentId
}

test.describe("COV-24 distributor order-to-cash workspace", { tag: ["@p0", "@cov24", "@unauthenticated"] }, () => {
  test("a distributor follows one order through delivery, invoicing and settlement", async ({ browser, page }) => {
    test.setTimeout(300_000)

    // Fixtures: one confirmed order (its delivery is generated by the canonical confirm) and
    // one draft order that must not appear. Both are created through the sales UI.
    await signIn(page, "test@email.com", PERSONA_PASSWORD)
    const orderId = await createDraftSaleOrder(page, smokeName("cov24-o2c"))
    await addLaptopLine(page, orderId, "1")
    await confirmOrderViaUi(page, orderId)
    const deliveries = await fetchOrderPickings(page, orderId)
    expect(deliveries, "confirming the order must generate one delivery").toHaveLength(1)
    const [delivery] = deliveries
    const draftOrderId = await createDraftSaleOrder(page, smokeName("cov24-draft"))

    // ── Delivery not done: the exception, the stage and exact links ───────
    await openWorkspace(page)
    const row = page.getByTestId(`distributor-o2c-row-${orderId}`)
    await expect(row).toBeVisible({ timeout: 30_000 })
    await expect(page.getByTestId(`distributor-o2c-stage-${orderId}`)).toHaveText("To deliver")
    await expect(page.getByTestId(`distributor-o2c-exception-${orderId}-delivery_incomplete`)).toBeVisible()
    await expect(page.getByTestId(`distributor-o2c-exception-${orderId}-no_delivery`)).toHaveCount(0)
    await expect(page.getByTestId(`distributor-o2c-row-${draftOrderId}`)).toHaveCount(0)
    await page.getByLabel("Search orders").fill(String(orderId))
    await page.getByRole("combobox", { name: "Stage", exact: true }).click()
    await page.getByRole("option", { name: "To deliver", exact: true }).click()
    await row.click()
    await expect(page.getByTestId(`distributor-o2c-order-${orderId}`)).toHaveAttribute("href", orderHref(orderId))
    await expect(page.getByTestId(`distributor-o2c-${orderId}-picking-${delivery!.id}`)).toHaveAttribute(
      "href",
      pickingHref(delivery!.id),
    )
    // The picking link lands on exactly that transfer in Inventory.
    await page.getByTestId(`distributor-o2c-${orderId}-picking-${delivery!.id}`).click()
    await expectCanonicalPickingFocus(page, delivery!.id, "inventory")
    await page.goBack()
    await expect(page.getByLabel("Search orders")).toHaveValue(String(orderId))
    await expect(page).toHaveURL((url) => url.searchParams.get("stage") === "to_deliver")
    await expect(page.getByTestId("distributor-o2c-inspector")).toBeVisible()
    await expect(page.getByTestId("distributor-stage-filter")).toHaveText("To deliver")
    await page.reload()
    await expect(page.getByTestId("distributor-o2c-inspector")).toBeVisible()
    await page.getByTestId(`distributor-o2c-${orderId}-picking-${delivery!.id}`).click()
    await expectCanonicalPickingFocus(page, delivery!.id, "inventory")

    // ── Deliver it through the canonical Inventory actions ────────────────
    const next = { draft: "confirm", confirmed: "assign", assigned: "validate" } as const
    for (let step = 0; step < 3; step += 1) {
      const state = await fetchPickingState(page, delivery!.id)
      if (state === "done") break
      const action = next[state as keyof typeof next]
      expect(action, `unexpected picking state ${state}`).toBeTruthy()
      await runPickingActionViaInventoryUi(page, delivery!.id, action)
    }
    await expect.poll(() => fetchPickingState(page, delivery!.id), { timeout: 30_000 }).toBe("done")
    await expect.poll(() => fetchOrderDeliveredQty(page, orderId), { timeout: 30_000 }).toBe(1)

    // ── Delivered but not invoiced: the exception moves to the next stage ─
    await openWorkspace(page)
    await expect(page.getByTestId(`distributor-o2c-stage-${orderId}`)).toHaveText("To invoice", { timeout: 30_000 })
    await expect(page.getByTestId(`distributor-o2c-exception-${orderId}-not_invoiced`)).toBeVisible()
    await expect(page.getByTestId(`distributor-o2c-exception-${orderId}-delivery_incomplete`)).toHaveCount(0)

    // ── A reader with no sales, inventory or accounting access sees none of it ─
    const readerContext = await browser.newContext({ storageState: { cookies: [], origins: [] } })
    try {
      const readerPage = await readerContext.newPage()
      await signIn(readerPage, "fixture.reader@example.test", PERSONA_PASSWORD)
      await gotoModule(readerPage, "/distributor", "distributor")
      await expect(readerPage.getByTestId("distributor-o2c-denied")).toBeVisible({ timeout: 30_000 })
      await expect(readerPage.getByTestId(`distributor-o2c-row-${orderId}`)).toHaveCount(0)
    } finally {
      await readerContext.close()
    }

    const { invoiceId, exceptionUrl } = await invoiceDeliveredOrder(page, orderId)
    const paymentId = await settleInvoice(page, invoiceId)

    // Reopen the original unfiltered selection and wait for an explicit, loaded result.
    await gotoModule(page, exceptionUrl, "distributor")
    await expect(page.getByText("This issue is no longer in the current worklist.", { exact: true }))
      .toBeVisible({ timeout: 30_000 })
    await expect(row).toHaveCount(0)
    const sheet = await openCanonicalHandoffs(page, { module: "sales", tab: "orders", id: orderId })
    await expect(sheet.locator('[data-testid^="sale-order-handoff-invoice-"]')).toHaveCount(1)
    await expect(sheet.getByTestId(`sale-order-handoff-invoice-${invoiceId}`)).toContainText("posted")
    await sheet.getByTestId(`sale-order-handoff-payment-${paymentId}`).click()
    await expectExactRecordFocus(page, { module: "accounting", tab: "payments", id: paymentId })
  })
})
