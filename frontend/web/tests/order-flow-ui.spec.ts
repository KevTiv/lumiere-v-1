import { expect, test, type Locator, type Page } from "@playwright/test"

async function openOrder(page: Page, kind: "sale" | "purchase", url = "/order-flow?kind=" + kind) {
  const buying = kind === "purchase"
  const scope = { organizationId: "7", companyId: "11" }
  const order = {
    ...scope,
    id: "12",
    partnerId: "6",
    currencyId: "2",
    invoiceIds: ["31"],
    amountUntaxed: 100000,
    amountTax: 18000,
    amountTotal: 118000,
    dateOrder: "2026-12-10",
    invoiceStatus: "Invoiced",
  }
  const resources: Record<string, unknown[]> = {
    companies: [{ id: "11", organizationId: "7", name: "Example", currencyId: "2" }],
    currencies: [{ id: "2", code: "RWF", decimalPlaces: 0 }],
    contacts: [{ id: "6", name: "Kivu Trading", ...scope }],
    "sale-orders": [{ ...order, name: "SO/2026/0012", state: "Sale" }],
    "purchase-orders": [{ ...order, name: "PO/2026/0012", state: "Purchase" }],
    "stock-pickings": buying
      ? [{ ...scope, id: "10", name: "WH/IN/0042", purchaseId: "12", pickingCode: "incoming", state: "Done" }]
      : [
          { ...scope, id: "10", name: "WH/OUT/0042", saleId: "12", state: "Done" },
          { ...scope, id: "11", name: "WH/OUT/0043", saleId: "12", backorderId: "10", state: "Assigned" },
        ],
    "account-moves": [
      {
        ...scope,
        id: "31",
        saleOrderId: buying ? null : "12",
        name: buying ? "BILL/2026/0103" : "INV/2026/0103",
        moveType: buying ? "InInvoice" : "OutInvoice",
        currencyId: "2",
        amountResidual: 48500,
        amountTotal: 118000,
        paymentState: "Partial",
        state: "Posted",
      },
    ],
  }
  await page.route("**/api/**", (route) => {
    const key = new URL(route.request().url()).pathname.split("/").pop()!
    return route.fulfill({ json: { data: resources[key] ?? [] } })
  })
  await page.goto(url)
  await expect(page.getByTestId(kind + "-order-view-flow")).toBeVisible({ timeout: 15000 })
}

// The order shell can finish loading before its lazy related-records panel mounts.
async function waitForOrderGraph(page: Page) {
  await expect(page.getByTestId("record-graph")).toBeVisible({ timeout: 30_000 })
}

async function closeInspector(page: Page, inspector: Locator, via: "click" | "tap" | "Escape" = "click") {
  const order = new URL(page.url())
  expect(order.searchParams.has("relatedRecord")).toBe(true)
  order.searchParams.delete("relatedRecord")
  if (via === "Escape") await page.keyboard.press("Escape")
  else await inspector.getByRole("button", { name: "Close inspector" })[via]()

  // The inspector is controlled by the order URL. Wait for router.replace before checking the graph.
  await expect(page).toHaveURL(order.href, { timeout: 30_000 })
  await expect(inspector).toHaveCount(0)
}

test("Sales opens a linked invoice from the order, then supports pointer and keyboard navigation", async ({
  page,
}) => {
  test.setTimeout(150000)
  await openOrder(page, "sale")
  const inspector = page.getByTestId("sale-order-related-record-inspector")
  await expect(page.getByTestId("sale-order-smart-deliveries")).toContainText("backorder pending")
  await expect(page.getByTestId("sale-order-smart-invoices")).toContainText("48,500")
  await page.getByTestId("sale-order-smart-invoices").click()
  await waitForOrderGraph(page)
  await expect(inspector).toContainText("48,500")
  await expect.poll(() => new URL(page.url()).searchParams.get("relatedRecord")).toBe("invoice:31")
  await closeInspector(page, inspector)
  const backorder = page.locator(".react-flow__node button").filter({ hasText: "WH/OUT/0043" })
  await backorder.click()
  await expect(inspector).toContainText("WH/OUT/0043")
  await closeInspector(page, inspector)
  await expect(backorder).toBeFocused()
  await backorder.press("Enter")
  await expect(inspector).toContainText("WH/OUT/0043")
  const graph = page.getByTestId("record-graph")
  await graph.getByRole("button", { name: "List", exact: true }).click()
  const listed = graph.getByRole("button", { name: /WH\/OUT\/0043/ })
  await expect(listed).toHaveAttribute("aria-pressed", "true")
  await closeInspector(page, inspector)
  await expect(listed).toBeFocused()
  await listed.press("Space")
  await expect(inspector).toContainText("WH/OUT/0043")
})

test("A delivery-risk order retains the invoice branch, list view and queue after Back and refresh", async ({ page }) => {
  test.setTimeout(150000)
  const list = "/sales?tab=orders&kpi=7.11.deliveryRisk&period=all&listSort=name.asc"
  await openOrder(page, "sale", "/sales/orders/12?" + new URLSearchParams({ returnTo: list }))
  await page.getByTestId("sale-order-smart-invoices").click()
  await waitForOrderGraph(page)
  const inspector = page.getByTestId("sale-order-related-record-inspector")
  await expect(inspector).toContainText("48,500")
  const invoice = "/accounting/invoices/31?" + new URLSearchParams({ fromOrder: "sales.12", returnTo: list })
  const openInvoice = inspector.getByRole("link")
  await expect(openInvoice).toHaveAttribute("href", invoice)
  await openInvoice.click()
  await expect(page).toHaveURL(invoice, { timeout: 30000 })
  await expect(page.getByText(/48,500/).first()).toBeVisible({ timeout: 30000 })
  const orderLink = page.getByTestId("invoice-smart-sale-order")
  await expect(orderLink).toBeVisible()
  const back = new URL(await orderLink.getAttribute("href") ?? "", page.url())
  expect(back.searchParams.get("returnTo")).toBe(list)
  expect(back.searchParams.get("relatedRecord")).toBe("invoice:31")
  await page.goBack()
  await waitForOrderGraph(page)
  await expect(inspector).toContainText("48,500")
  const graph = page.getByTestId("record-graph")
  const view = graph.getByRole("button", { name: "List", exact: true })
  await view.click()
  await expect(view).toHaveAttribute("aria-pressed", "true")
  await page.reload()
  await waitForOrderGraph(page)
  await expect(inspector).toContainText("48,500")
  await expect(view).toHaveAttribute("aria-pressed", "true")
  await closeInspector(page, inspector, "Escape")
  await expect(graph.getByRole("button", { name: /INV\/2026\/0103/ })).toBeFocused()
  await expect(page.locator('a[href="' + list + '"]').first()).toBeVisible()
})

test.describe("Touch order flow", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })
  test("Purchasing defaults to List, then opens a receipt from the diagram by touch", async ({ page }) => {
    test.setTimeout(150000)
    await openOrder(page, "purchase")
    await page.getByTestId("purchase-order-view-flow").tap()
    await waitForOrderGraph(page)
    const graph = page.getByTestId("record-graph")
    await expect(graph.getByRole("button", { name: "List", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
    await graph.getByRole("button", { name: "Diagram", exact: true }).tap()
    await graph.locator(".react-flow__node button").filter({ hasText: "WH/IN/0042" }).tap()
    const inspector = page.getByTestId("purchase-order-related-record-inspector")
    // The tap starts a Next.js navigation before the URL-driven inspector mounts.
    await expect(page).toHaveURL(
      (url) => url.searchParams.get("relatedRecord") === "receipt:10",
      { timeout: 30_000 },
    )
    await expect(inspector).toContainText("WH/IN/0042")
    await page.reload()
    await waitForOrderGraph(page)
    await expect(inspector).toContainText("WH/IN/0042")
    await closeInspector(page, inspector, "tap")
    await expect(graph.getByRole("button", { name: "Diagram", exact: true })).toHaveAttribute(
      "aria-pressed",
      "true",
    )
  })
})
