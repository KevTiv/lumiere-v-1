import { selectAccountingQueue } from "./accounting-queue-picker"
import { test, expect } from "@playwright/test"

for (const viewport of [{ width: 390, height: 600 }, { width: 640, height: 320 }, { width: 1440, height: 900 }]) {
  test.describe(`guided accounting actions ${viewport.width}px`, () => {
    test.use({ viewport })
    test.beforeEach(async ({ page }) => {
      await page.goto("/guided-workflows")
      await expect(page.getByTestId("guided-fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
    })
    test("invoice and bill flows explain the action, retain a rejected selection, and link the confirmed result", async ({ page }, testInfo) => {
      for (const isBill of [false, true]) {
        if (isBill) await page.getByRole("button", { name: "Switch document kind" }).click()
        const guide = page.getByTestId("invoice-workflow-guide")
        await expect(guide).toContainText("Saving a draft does not post it to the ledger")
        await page.getByRole("button", { name: "Review line items" }).click()
        await expect(page.getByText("Review synthetic line:", { exact: false })).toBeVisible()
        await page.getByRole("button", { name: isBill ? "Post bill" : "Post invoice", exact: true }).click()
        await expect(guide).toContainText(isBill ? "does not send money to your vendor" : "does not charge your customer")
        await page.screenshot({ path: testInfo.outputPath(`next-step-${isBill ? "bill" : "invoice"}.png`) })
        await page.getByRole("button", { name: "Toggle rejected payment" }).click()
        await page.getByRole("button", { name: "Apply existing payment", exact: true }).click()
        const dialog = page.getByTestId("apply-posted-payment-dialog")
        await expect(dialog.getByRole("button", { name: "Apply payment", exact: true })).toBeDisabled()
        await dialog.getByRole("combobox", { name: "Posted payment" }).click()
        await page.getByRole("option", { name: "PAY/001 · EUR 125.00" }).click()
        await dialog.getByRole("button", { name: "Apply payment", exact: true }).click()
        await expect(dialog.getByRole("alert")).toContainText("Synthetic payment rejected; selection retained")
        await expect(dialog.getByRole("combobox")).toContainText("PAY/001")
        const bounds = await dialog.boundingBox()
        expect(bounds!.y).toBeGreaterThanOrEqual(0)
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height)
        await page.screenshot({ path: testInfo.outputPath(`payment-rejection-${isBill ? "bill" : "invoice"}.png`) })
        const cancel = dialog.getByRole("button", { name: "Cancel", exact: true })
        const apply = dialog.getByRole("button", { name: "Apply payment", exact: true })
        await expect(dialog.locator('[data-slot="dialog-body"]')).toHaveCSS("overflow-y", viewport.height < 384 ? "visible" : "auto")
        await cancel.focus()
        await page.keyboard.press("Tab")
        await expect(apply).toBeFocused()
        await expect(apply).toBeInViewport()
        const cancelBounds = (await cancel.boundingBox())!
        const applyBounds = (await apply.boundingBox())!
        if (viewport.width < 640) expect(applyBounds.y).toBeGreaterThan(cancelBounds.y)
        else expect(applyBounds.x).toBeGreaterThan(cancelBounds.x)
        await cancel.click()
        await page.getByRole("button", { name: "Toggle rejected payment" }).click()
        await page.getByRole("button", { name: "Apply existing payment", exact: true }).click()
        await page.getByRole("combobox", { name: "Posted payment" }).click()
        await page.getByRole("option", { name: "PAY/001 · EUR 125.00" }).click()
        await page.getByRole("button", { name: "Apply payment", exact: true }).click()
        await expect(dialog).toHaveCount(0)
        await expect(guide).toContainText("Payment complete")
        await expect(page.getByRole("link", { name: "View linked payments" })).toHaveAttribute("href", "#linked-payments")
        const sizes = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }))
        expect(sizes.document).toBeLessThanOrEqual(sizes.width)
      }
      await expect(page.getByTestId("guided-dispatches")).toContainText("Payment applications: 4")
    })
    test("permission and source failures explain why the next action is unavailable", async ({ page }) => {
      await page.getByRole("button", { name: "Toggle permission" }).click()
      await expect(page.getByTestId("invoice-next-step-action")).toBeDisabled()
      await expect(page.getByTestId("invoice-next-step-blocked")).toBeVisible()
      await page.getByRole("button", { name: "Toggle permission" }).click()
      await page.getByRole("button", { name: "Post invoice", exact: true }).click()
      await page.getByRole("button", { name: "Cycle payment source" }).click()
      await page.getByRole("button", { name: "Apply existing payment", exact: true }).click()
      const dialog = page.getByTestId("apply-posted-payment-dialog")
      await expect(dialog).toContainText("Loading posted payments")
      await expect(dialog).not.toContainText("No posted payments available")
      await expect(dialog.getByRole("button", { name: "Apply payment", exact: true })).toBeDisabled()
    })
  })
}

test("accounting desk puts task queues before charts and preserves exact queue drill-through", async ({ page }, testInfo) => {
  await page.goto("/")
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
  const queue = page.getByRole("region", { name: "Needs attention", exact: true })
  await expect(queue).toBeVisible()
  const positions = await page.evaluate(() => ({ queues: document.getElementById("accountant-attention-title")!.getBoundingClientRect().top, insights: document.getElementById("financial-overview-title")!.getBoundingClientRect().top }))
  expect(positions.queues).toBeLessThan(positions.insights)
  await selectAccountingQueue(page, "draft-invoices")
  await expect(page.getByRole("link", { name: "Open filtered list" })).toHaveAttribute("href", "/accounting?tab=invoices&filter=status%3ADraft")
  await selectAccountingQueue(page, "bills-due")
  await expect(page.getByRole("region", { name: "Bills due soon", exact: true })).toContainText("next seven days")
  await page.screenshot({ path: testInfo.outputPath("accounting-desk.png"), fullPage: true })
})

test("Farm editors validate localized dates and submit the ISO values", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 600 })
  await page.route(/\/api\/farm-batches(?:\/|\?)/, async (route) => {
    await route.fulfill({ json: { data: { id: "2" } } })
  })
  await page.goto("/usability-forms")
  await expect(page.getByTestId("usability-forms-disclosure")).toHaveAttribute("data-hydrated", "true")
  await page.getByRole("button", { name: "New farm batch fixture" }).click()
  const batch = page.getByRole("dialog", { name: "New farm batch" })
  await expect(batch).toHaveAttribute("data-size", "form")
  await batch.getByLabel("Batch reference").fill("Batch A")
  await batch.getByLabel("Farm or house").fill("House A")
  const startDate = batch.getByLabel("Start date")
  await expect(startDate).toHaveAttribute("required", "")
  await startDate.fill("11/2/2026")
  await startDate.press("Enter")
  await expect(startDate).toHaveValue("Nov 2, 2026")
  const batchRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("/api/farm-batches?"))
  await batch.getByRole("button", { name: "Create batch" }).click()
  expect((await batchRequest).postDataJSON()).toMatchObject({ startDate: "2026-11-02" })
  await expect(batch).toBeHidden()

  await page.getByRole("button", { name: "Record farm event fixture" }).click()
  const event = page.getByRole("dialog", { name: "Record farm event" })
  const businessDate = event.getByLabel("Business date")
  await expect(businessDate).toHaveValue("Nov 9, 2026")
  await businessDate.fill("10/31/2026")
  await businessDate.press("Tab")
  await expect(businessDate).toHaveAttribute("aria-invalid", "true")
  await expect.poll(() => businessDate.evaluate((input: HTMLInputElement) => input.checkValidity())).toBe(false)
  await businessDate.fill("11/12/2026")
  const eventRequest = page.waitForRequest((request) => request.method() === "POST" && request.url().includes("/api/farm-batches/2/events"))
  await event.getByRole("button", { name: "Save event" }).click()
  expect((await eventRequest).postDataJSON()).toMatchObject({ event: { kind: "mortality", count: 1, businessDate: "2026-11-12" } })
  await expect(event).toBeHidden()
})

for (const width of [390, 768, 1440]) {
  test(`record form columns follow the editor width at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await page.goto("/usability-forms")
    await expect(page.getByTestId("usability-forms-disclosure")).toHaveAttribute("data-hydrated", "true")

    for (const form of [
      { trigger: "Price rule columns", id: "new-pricelist-item", fields: ["productId", "categId", "minQuantity"] },
      { trigger: "Price rule review", id: "new-pricelist-item", fields: ["productId", "categId", "minQuantity"], preview: true },
      { trigger: "Replenishment columns", id: "new-replenishment-rule", fields: ["minQty", "maxQty"] },
      { trigger: "Packaging columns", id: "new-product-packaging", fields: ["length", "width", "height"] },
    ]) {
      await page.getByRole("button", { name: form.trigger, exact: true }).click()
      const modal = page.getByTestId(`form-modal-${form.id}`)
      await expect(modal).toHaveAttribute("data-size", form.preview ? "review" : "form")
      await modal.evaluate(async (element) => {
        await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
      })
      // Capture the controls in one animation frame so the dialog's scale is the same for each.
      const controls = await modal.evaluate((dialog, fields) => {
        return fields.map((field) => {
          const control = dialog.querySelector(`[data-testid="form-field-${field}"]`)
          if (!control?.getClientRects().length) {
            throw new Error(`Form control ${field} has no layout box`)
          }
          const { x, y } = control.getBoundingClientRect()
          return { x, y }
        })
      }, form.fields)
      if (width === 390) {
        for (let index = 1; index < controls.length; index++) {
          expect(controls[index]!.x).toBeCloseTo(controls[0]!.x)
          expect(controls[index]!.y).toBeGreaterThan(controls[index - 1]!.y)
        }
      } else {
        for (let index = 1; index < controls.length; index++) {
          expect(controls[index]!.x).toBeGreaterThan(controls[index - 1]!.x)
          expect(Math.abs(controls[index]!.y - controls[0]!.y)).toBeLessThan(1)
        }
        if (form.id === "new-pricelist-item") {
          const long = await modal.locator('label[for="productId"]').boundingBox()
          const short = await modal.locator('label[for="categId"]').boundingBox()
          expect(long!.height).toBeGreaterThan(short!.height)
        }
      }
      if (form.preview) {
        await expect(modal.locator("[data-form-preview]")).toBeVisible()
        const position = await modal.locator("[data-form-preview]").evaluate((element) => getComputedStyle(element).position)
        expect(position).toBe(width === 1440 ? "sticky" : "static")
      }
      await modal.getByRole("button", { name: "Cancel", exact: true }).click()
    }
  })
}
