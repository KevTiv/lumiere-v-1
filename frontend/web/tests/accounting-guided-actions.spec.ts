import { selectAccountingQueue } from "./accounting-queue-picker"
import { test, expect, type Page } from "@playwright/test"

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

// A cold Next.js route can take longer than the interaction budget on CI.
const deskTest = test.extend({
  page: [async ({ page }, use) => {
    await page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 })
    await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
    await use(page)
  }, { scope: "test", timeout: 90_000 }],
})

deskTest("accounting desk puts task queues before charts and preserves exact queue drill-through", async ({ page }, testInfo) => {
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
  await openUsabilityForms(page)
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

async function openUsabilityForms(page: Page) {
  // The dev server can serve this page before its client chunks are ready and then
  // never hydrate it, so load it again instead of waiting on the same document.
  await expect(async () => {
    await page.goto("/usability-forms", { timeout: 60_000, waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("usability-forms-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 20_000 })
  }).toPass({ timeout: 75_000 })
  await page.evaluate(async () => { await document.fonts.ready })
}

for (const width of [390, 768, 1440]) {
  // Keep cold route compilation outside the interaction and layout assertion budget.
  const formTest = test.extend({
    page: [async ({ page }, use) => {
      await page.setViewportSize({ width, height: 844 })
      await openUsabilityForms(page)
      await use(page)
    }, { scope: "test", timeout: 90_000 }],
  })

  formTest(`record form columns follow the editor width at ${width}px`, async ({ page }) => {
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

// Starting the fixture route can consume the whole test budget on a cold CI
// worker. Budget for setup separately, while retaining the action timeout.
function productionJobsFixture<Write>(setup: (page: Page, writes: Write[]) => Promise<void>) {
  return test.extend<{ writes: Write[] }>({
    writes: [async ({ page }, use) => {
      const writes: Write[] = []
      await page.setViewportSize({ width: 390, height: 660 })
      await setup(page, writes)
      await openUsabilityForms(page)
      await use(writes)
    }, { timeout: 90_000 }],
  })
}

const poultryJobsTest = productionJobsFixture<{ path: string; body: unknown }>(async (page, writes) => {
  await page.route(/\/api\/farm-batches(?:\/|\?)/, async (route) => {
    const request = route.request()
    writes.push({ path: new URL(request.url()).pathname, body: request.postDataJSON() })
    await route.fulfill({ json: { data: { id: "3" } } })
  })
})

poultryJobsTest("Batch workflow setup, product selection and measured completion on mobile", async ({ page, writes }) => {
  const dialog = page.getByRole("dialog")
  await page.getByRole("button", { name: "Use chicken preset" }).click()
  await expect(dialog.getByLabel("Workflow name")).toHaveValue("Raising chickens")
  await dialog.getByRole("button", { name: "Move step 3 up" }).click()
  await expect(dialog.getByLabel("Step 2", { exact: true })).toHaveValue("Grow-out")
  await dialog.getByRole("button", { name: "Save workflow" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[0]).toMatchObject({
    path: "/api/farm-batches/workflows",
    body: { kind: "poultry", companyId: "1", steps: [
      { unit: "birds" }, { name: "Grow-out" }, { name: "Brooding" }, { unit: "kg" },
    ] },
  })
  await page.getByRole("button", { name: "New production batch fixture" }).click()
  await dialog.getByRole("combobox").click()
  await page.getByRole("option", { name: "Bakery" }).click()
  await dialog.getByLabel("Job reference").fill("B3")
  await dialog.getByLabel("Product", { exact: true }).fill("Bread")
  await dialog.getByLabel("Location").fill("Kitchen")
  await dialog.getByLabel("Start date").fill("1/1/2026")
  await dialog.getByLabel("Start date").press("Tab")
  await dialog.getByRole("button", { name: "Create job" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[1]).toMatchObject({
    path: "/api/farm-batches", body: { reference: "B3", workflowId: "8", productName: "Bread", companyId: "1" },
  })
  await page.getByRole("button", { name: "Complete step" }).click()
  await expect(dialog).toHaveAccessibleName("Bake")
  await dialog.getByLabel("Quantity (kg)").fill("12.345")
  await dialog.getByRole("button", { name: "Complete step" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[2]).toMatchObject({
    path: "/api/farm-batches/3/steps",
    body: { expectedRevision: 2, stepNumber: 2, quantity: "12.345", businessDate: "2026-01-03" },
  })
})

const serviceJobsTest = productionJobsFixture(async (page, writes) => {
  await page.route(/\/api\/farm-batches\//, async (route) => {
    writes.push(route.request().postDataJSON())
    await route.fulfill({ json: { data: { id: "4" } } })
  })
  await page.route("**/api/query/tasks?companyId=1", async (route) =>
    route.fulfill({ json: { data: [
      { id: "31", companyId: "1", name: "Close repair", state: "Done" },
      { id: "32", companyId: "2", name: "Other company", state: "Done" },
    ] } }))
})

serviceJobsTest("Production & Jobs templates and service handover retain scoped ERP evidence", async ({ page, writes }) => {
  // A closing dropdown is a dialog too; match only the form window.
  const dialog = page.locator("[role=dialog][data-erp-modal]")
  for (const [label, kind] of [["Crop farming", "farming"], ["Manufacturing", "manufacturing"], ["Service work", "service"]]) {
    await page.getByRole("button", { name: label, exact: true }).click()
    await expect(dialog.getByLabel("Workflow name")).toHaveValue(label)
    if (kind === "service") {
      await dialog.getByLabel("Responsible team").first().fill("Support")
      await dialog.getByText("Require sign-off", { exact: false }).last().click()
    }
    await dialog.getByRole("button", { name: "Save workflow" }).click()
    await expect(dialog).toBeHidden()
    expect(writes.at(-1)).toMatchObject({ kind })
  }
  expect(writes[1]).toMatchObject({ steps: [
    { source: "transfer" }, { source: "manufacturing" }, { fields: [{ kind: "check" }] },
  ] })
  expect(writes[2]).toMatchObject({ steps: [
    { team: "Support", source: "project" }, { source: "task" }, { review: true, unit: "" },
  ] })
  await page.getByRole("button", { name: "Service job fixture" }).click()
  await page.getByRole("button", { name: "Complete step" }).click()
  await expect(dialog.getByText(/Quantity/)).toHaveCount(0)
  await dialog.getByLabel("Report").fill("Handed over")
  await dialog.getByLabel(/Work time/).fill("90")
  await dialog.getByRole("combobox").click()
  await expect(page.getByText(/Other company/)).toHaveCount(0)
  // The list can still slide just after opening, so pick with the keyboard.
  await expect(page.getByRole("option", { name: /Close repair/ })).toBeVisible()
  await page.keyboard.type("Close repair")
  await page.keyboard.press("Enter")
  await expect(dialog.getByRole("combobox")).toContainText("Close repair")
  await dialog.getByRole("button", { name: "Complete step" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[3]).toMatchObject({
    stepNumber: 2, companyId: "1", details: {
      values: ["Handed over"], minutes: 90, record: { source: "task", id: "31" },
    },
  })
})

const automationJobsTest = productionJobsFixture(async (page, writes) => {
  await page.route(/\/api\/farm-batches\//, async (route) => {
    writes.push(route.request().postDataJSON())
    await route.fulfill({ json: { data: { id: "5" } } })
  })
  const resources: Record<string, object[]> = {
    "account-journals": [{ id: "7", active: true, type: "Sale", name: "Retail journal" },
      { id: "8", active: true, type: "General", name: "Wages journal" }],
    "account-accounts": ["Income", "Receivable", "Expense", "Payable"].map((role, i) => ({
      id: String(20 + i), deprecated: false, name: "Ledger " + role, internalType: role,
    })),
    payslips: [{ id: "91", name: "March wages", state: "Verify" },
      { id: "92", name: "Unapproved", state: "Draft" },
      { id: "93", name: "Other company", state: "Verify", companyId: "2" }],
  }
  for (const [key, rows] of Object.entries(resources)) {
    await page.route("**/api/query/" + key + "?companyId=1", async (route) =>
      route.fulfill({ json: { data: rows.map((row) => ({ companyId: "1", ...row })) } }))
  }
})

automationJobsTest("Production & Jobs saves automated steps and recovers an uncertain posting on mobile", async ({ page, writes }) => {
  await page.getByRole("button", { name: "Manufacturing", exact: true }).click()
  // Picker popovers are dialogs too and linger while closing, so name the form modal.
  const dialog = page.locator('[role="dialog"][data-erp-modal]')
  for (const [i, name] of ["Consume materials", "Create draft invoice", "Post approved payslip"].entries()) {
    await dialog.getByLabel("Automatic action on completion").nth(i).click()
    await page.getByRole("option", { name }).click()
  }
  await dialog.getByRole("button", { name: "Save workflow" }).click()
  await expect(dialog.getByText(/Choose a journal and the required accounts/)).toBeVisible()
  expect(writes).toHaveLength(0)
  for (const [label, choice, index] of [
    ["Journal", "Retail journal", 0], ["Income account", "Ledger Income", 0],
    ["Receivable account", "Ledger Receivable", 0], ["Journal", "Wages journal", 1],
    ["Payroll expense account", "Ledger Expense", 0], ["Salaries payable account", "Ledger Payable", 0],
  ] as const) {
    await dialog.getByLabel(label, { exact: true }).nth(index).click()
    await page.getByText(new RegExp(choice)).click()
  }
  await dialog.getByRole("button", { name: "Save workflow" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[0]).toMatchObject({ steps: [
    { automation: { kind: "consume" } },
    { automation: { kind: "invoice", journalId: "7", incomeAccountId: "20", receivableAccountId: "21" } },
    { automation: { kind: "payroll", journalId: "8", expenseAccountId: "22", payableAccountId: "23" } },
  ] })
  await page.getByRole("button", { name: "Payroll step fixture" }).click()
  await page.getByRole("button", { name: "Complete step" }).click()
  await dialog.getByLabel("Approved payslip", { exact: true }).click()
  await expect(page.getByText(/Other company|Unapproved/)).toHaveCount(0)
  await page.getByText(/March wages/).click()
  await dialog.getByRole("button", { name: "Post approved payslip" }).click()
  await expect(dialog).toBeHidden()
  expect(writes[1]).toMatchObject({ stepNumber: 2, details: { record: { source: "payslip", id: "91" } } })
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "1")
  await page.getByRole("button", { name: "Check and retry" }).click()
  await expect(page.getByRole("link", { name: "Posted payroll entry #48" })).toHaveAttribute("href", /journal-entries.*48/)
  expect(writes[2]).toEqual({ stepNumber: 2, companyId: "1" })
  await expect(page.getByRole("progressbar")).toHaveAttribute("value", "2")
})
