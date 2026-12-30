import { mobileAccountingQueuePicker, selectAccountingQueue } from "./accounting-queue-picker"
import { reviewInvoiceAccountingChoices } from "./invoice-accounting-choices"
import { test, expect, type Page } from "@playwright/test"

async function expectNoHorizontalOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({ width: innerWidth, document: document.documentElement.scrollWidth }))
  expect(sizes.document).toBeLessThanOrEqual(sizes.width)
}

for (const viewport of [{ width: 320, height: 844 }, { width: 390, height: 844 }, { width: 768, height: 1000 }, { width: 1440, height: 1000 }]) {
  test.describe(`${viewport.width}px production components with synthetic data`, () => {
    // The Next dev fixture can recompile after its initial warmup.
    test.describe.configure({ timeout: 60_000 })
    const hasTouch = viewport.width < 1024
    test.use({ viewport, hasTouch })

    test.beforeEach(async ({ page }) => {
      await page.goto("/")
      await expect(page.getByTestId("fixture-disclosure")).toContainText("no backend operations")
      await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 20_000 })
      await page.evaluate(async () => { await document.fonts.ready })
      await expect(page.getByTestId("workspace-header")).toBeVisible()
    })

    test("workspace groups expose secondary views and configuration without page overflow", async ({ page }, testInfo) => {
      await expect(page.getByTestId("module-tab-accounting-invoices")).toHaveCount(0)
      await page.getByTestId("module-workspace-accounting-receivables").click()
      await expect(page.getByTestId("module-tab-accounting-invoices")).toHaveAttribute("aria-selected", "true")
      await page.getByTestId("module-tab-accounting-credit-control").click()
      await expect(page.getByRole("tabpanel")).toContainText("Credit Control")
      await page.getByTestId("module-workspace-accounting-overflow").click()
      await page.getByTestId("module-workspace-item-accounting-fiscal-years").click()
      await expect(page.getByTestId("module-tab-accounting-fiscal-years")).toHaveAttribute("aria-selected", "true")
      await page.getByTestId("module-workspace-accounting-overview").click()
      await expectNoHorizontalOverflow(page)
      const border = await page.getByRole("navigation", { name: "Accounting workspaces" }).evaluate((element) => {
        const probe = document.createElement("span")
        probe.style.color = "hsl(var(--border))"
        element.append(probe)
        const expected = getComputedStyle(probe).color
        probe.remove()
        return { actual: getComputedStyle(element).borderTopColor, expected }
      })
      expect(border.actual).toBe(border.expected)
      await page.screenshot({ path: testInfo.outputPath(`accounting-${viewport.width}.png`), fullPage: true })
    })

    test("header search is reachable and workspace preferences survive reload", async ({ page }) => {
      await page.getByTestId("workspace-search").click()
      await expect(page.getByText("Search requested", { exact: true })).toBeVisible()
      await page.getByTestId("workspace-account-menu").click()
      await expect(page.getByTestId("workspace-user")).toContainText("Alpha Accountant")
      await expect(page.getByTestId("workspace-sign-out")).toBeVisible()
      await page.getByRole("button", { name: "Layout", exact: true }).click()
      await expect(page.getByRole("group", { name: "Content width", exact: true })).toHaveCount(viewport.width >= 768 ? 1 : 0)
      await expect(page.getByRole("group", { name: "Workspace density", exact: true })).toBeVisible()
      const root = page.locator("html")
      await expect(root).toHaveAttribute("data-density-auto", "")
      await expect(root).toHaveAttribute("data-density", hasTouch ? "comfortable" : "compact")
      const choice = hasTouch ? "compact" : "comfortable"
      await page.getByTestId(`workspace-density-${choice}`).click()
      await page.getByRole("button", { name: "Appearance", exact: true }).click()
      await page.getByRole("button", { name: "Dark", exact: true }).click()
      await page.keyboard.press("Escape")
      await expect(page.getByTestId("workspace-content")).toHaveAttribute("data-content-width", "centered")
      await page.reload()
      await expect(page.getByTestId("workspace-content")).toHaveAttribute("data-content-width", "centered")
      await expect(root).toHaveClass(/dark/)
      await expect(root).toHaveAttribute("data-density", choice)
      await expect(root).not.toHaveAttribute("data-density-auto", "")
      await page.getByTestId("module-workspace-accounting-ledger").click()
      await page.getByTestId("module-tab-accounting-move-lines").click()
      await expect(page.getByTestId("fixture-density-cell")).toHaveCSS("padding-top", hasTouch ? "12px" : "8px")
    })

    test("journal review keeps typed values and actions readable at the viewport", { tag: "@dialog-fit" }, async ({ page }) => {
      await page.getByTestId("module-workspace-accounting-ledger").click()
      const invoice = page.getByRole("button", { name: "INV/2026/0901" })
      if (viewport.width < 1024) await invoice.tap()
      else await invoice.press("Enter")

      const invoiceDialog = page.getByRole("dialog", { name: "INV/2026/0901" })
      await expect(invoiceDialog.getByText("Partial", { exact: true })).toBeVisible()
      await expect(invoiceDialog.locator("dt").filter({ hasText: /^Partner$/ }).locator("xpath=following-sibling::dd")).toHaveText("—")
      await invoiceDialog.getByRole("button", { name: "Close", exact: true }).click()
      await expect(invoice).toBeFocused()

      const bill = page.getByRole("button", { name: "BILL/2026/0902" })
      await bill.press("Enter")
      const dialog = page.getByRole("dialog", { name: "BILL/2026/0902" })
      const close = dialog.getByRole("button", { name: "Close", exact: true })
      const heading = dialog.getByRole("heading", { name: "BILL/2026/0902" })
      await expect(dialog).toBeVisible()
      await expect(dialog.getByText("Acme Corporation")).toBeVisible()
      await expect(dialog.getByRole("button", { name: "Cancel entry" })).toBeInViewport()
      await expect(dialog.getByRole("button", { name: "Post", exact: true })).toBeInViewport()
      const geometry = await dialog.evaluate((node) => ({
        width: node.clientWidth,
        scrollWidth: node.scrollWidth,
        height: node.clientHeight,
        scrollHeight: node.scrollHeight,
      }))
      expect(geometry.width).toBeLessThanOrEqual(viewport.width - 16)
      if (viewport.width >= 768) expect(geometry.width).toBeGreaterThan(600)
      expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width)
      expect(geometry.scrollHeight).toBeLessThanOrEqual(geometry.height)
      const [headingBox, closeBox] = await Promise.all([heading.boundingBox(), close.boundingBox()])
      expect(headingBox).not.toBeNull()
      expect(closeBox).not.toBeNull()
      expect(headingBox!.x + headingBox!.width).toBeLessThanOrEqual(closeBox!.x)
      await expectNoHorizontalOverflow(page)

      await page.keyboard.press("Escape")
      await expect(dialog).toBeHidden()
      await expect(bill).toBeFocused()
      await expect(page.getByText("Synthetic posting requested")).toHaveCount(0)
    })

    test("accountant queues preserve currency and permission boundaries and target exact bank records", async ({ page }, testInfo) => {
      const overview = page.getByTestId("accountant-overview")
      await expect(overview).toBeVisible()
      const activity = overview.getByRole("region", { name: "Document activity", exact: true })
      await expect(activity.getByRole("img")).toBeVisible()
      await activity.getByText("View period counts", { exact: true }).click()
      const activityTable = activity.getByRole("table", { name: "Document activity" })
      const totals = await activityTable.locator("tbody tr").evaluateAll(rows => rows.reduce((sum, row) => {
        const cells = row.querySelectorAll("td")
        return [sum[0]! + Number(cells[0]!.textContent), sum[1]! + Number(cells[1]!.textContent)]
      }, [0, 0]))
      expect(totals).toEqual([2, 1])
      await expect(activityTable).toContainText("2026")
      await activity.getByText("View period counts", { exact: true }).click()
      await expect(overview).not.toContainText("OTHER COMPANY MUST STAY HIDDEN")
      await expect(overview.getByRole("link", { name: /INV\/2026\/0101/ }).first()).toHaveAttribute("href", "/accounting/invoices/101")
      await expect(overview.getByRole("link", { name: /INV\/2026\/0102/ }).first()).toHaveAttribute("href", "/accounting/invoices/102")
      await expect(overview).toContainText("€1,200.00")
      await expect(overview).toContainText("$800.00")
      await selectAccountingQueue(page, "unlinked-payments")
      await expect(page.getByRole("region", { name: "Payments with funds to allocate", exact: true })).toContainText("Access restricted")
      await expect(page.getByRole("region", { name: "Payments with funds to allocate", exact: true })).not.toContainText("Nothing waiting")
      await selectAccountingQueue(page, "bank-lines")
      await overview.getByRole("button", { name: /Incoming Acme transfer/ }).click()
      await expect(page.getByText("Synthetic bank selection: statement 201, line 301", { exact: true })).toBeVisible()
      await expectNoHorizontalOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`accounting-queue-${viewport.width}.png`), fullPage: true })
    })

    if (viewport.width === 390 || viewport.width === 1440) {
      test("queue picker keeps selected records next to the controls at each layout", async ({ page }) => {
        const picker = mobileAccountingQueuePicker(page)
        const controls = page.getByRole("region", { name: "Needs attention", exact: true })
        const records = page.locator("#accountant-queue-records")
        const [controlsBox, recordsBox] = await Promise.all([controls.boundingBox(), records.boundingBox()])

        if (viewport.width === 390) {
          await expect(picker).toHaveRole("combobox")
          await expect(picker).toHaveAccessibleName("Needs attention")
          await expect(picker).toHaveAccessibleDescription("Records: 2")
          await expect(controls.getByRole("button")).toHaveCount(0)
          const pickerBox = (await picker.boundingBox())!
          const firstRow = (await records.getByRole("link", { name: /INV\/2026\/0101/ }).boundingBox())!
          expect(pickerBox.height).toBeGreaterThanOrEqual(44)
          expect(controlsBox!.x).toBeCloseTo(recordsBox!.x, 0)
          expect(recordsBox!.y - controlsBox!.y - controlsBox!.height).toBeCloseTo(12, 0)
          expect(firstRow.y - pickerBox.y).toBeLessThan(180)

          await picker.press("ArrowDown")
          const options = page.getByRole("listbox")
          await expect(options.getByRole("option", { name: "Overdue receivables", exact: true })).toBeFocused()
          await page.keyboard.press("ArrowDown")
          await expect(options.getByRole("option", { name: "Bills due soon", exact: true })).toBeFocused()
          await page.keyboard.press("Enter")
          await expect(picker).toBeFocused()
          await expect(picker).toHaveText("Bills due soon")
          await expect(records.getByRole("heading", { name: "Bills due soon", exact: true })).toBeVisible()
        } else {
          await expect(picker).toBeHidden()
          await expect(controls.getByRole("button")).toHaveCount(8)
          expect(controlsBox!.y).toBeCloseTo(recordsBox!.y, 0)
          expect(recordsBox!.x).toBeGreaterThan(controlsBox!.x + controlsBox!.width)
        }

        for (const [key, label] of [
          ["bills-due", "Bills due soon"],
          ["draft-invoices", "Draft customer invoices"],
          ["draft-bills", "Draft vendor bills"],
          ["bank-lines", "Unreconciled bank lines"],
          ["unlinked-payments", "Payments with funds to allocate"],
          ["deadlines", "Tax deadlines"],
          ["periods", "Open accounting periods"],
          ["overdue", "Overdue receivables"],
        ] as const) {
          await selectAccountingQueue(page, key)
          await expect(records.getByRole("heading", { name: label, exact: true })).toBeVisible()
          if (key === "bank-lines" && viewport.width === 390) {
            await expect(picker).toHaveAccessibleDescription("Records: 1")
          }
          if (key === "unlinked-payments") {
            await expect(records.getByRole("status")).toHaveText("Access restricted")
            if (viewport.width === 390) await expect(picker).toHaveAccessibleDescription("Access restricted")
          }
        }

        await expectNoHorizontalOverflow(page)
      })
    }

    test("invoice composer updates its document preview and captures a synthetic draft", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "New invoice", exact: true }).click()
      await expect(page.getByTestId("create-invoice-modal")).toBeVisible()
      await expect(page.getByTestId("create-invoice-save-draft")).toBeDisabled()
      await page.getByTestId("create-invoice-partner").click()
      await page.getByRole("option", { name: "Acme Corporation", exact: true }).click()
      await page.getByTestId("create-invoice-line-description").fill("Alpha accounting support")
      await page.getByTestId("create-invoice-line-unit-price").fill("1250")
      await reviewInvoiceAccountingChoices(page)
      if (viewport.width < 1024) await page.getByTestId("create-invoice-preview-toggle").click()
      const document = page.getByRole("article", { name: "Document preview" })
      await expect(document).toBeVisible()
      await expect(document).toContainText("Acme Corporation")
      await expect(document).toContainText("Alpha accounting support")
      await expect(document).toContainText("1,250.00")
      await expectNoHorizontalOverflow(page)
      const dialogSizes = await page.getByTestId("create-invoice-modal").evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }))
      expect(dialogSizes.scroll).toBeLessThanOrEqual(dialogSizes.width)
      await page.screenshot({ path: testInfo.outputPath(`invoice-${viewport.width}.png`), fullPage: true })
      await page.getByTestId("create-invoice-save-draft").click()
      await expect(page.getByTestId("create-invoice-modal")).toBeHidden()
      await expect(page.getByText("Synthetic draft captured", { exact: true })).toBeVisible()
    })

    for (const density of hasTouch ? ["comfortable"] : ["compact", "comfortable"]) {
      test(`document review spaces the panes and keeps the draft next action reachable in ${density}`, { tag: ["@aside-fit", "@dialog-fit"] }, async ({ page }, testInfo) => {
        if (!hasTouch && density === "comfortable") {
          await page.getByTestId("workspace-account-menu").click()
          await page.getByRole("button", { name: "Layout", exact: true }).click()
          await page.getByTestId("workspace-density-comfortable").click()
          await page.keyboard.press("Escape")
        }
        await expect(page.locator("html")).toHaveAttribute("data-density", density)
        const expectedGap = density === "compact" ? 12 : 16
        await page.getByRole("button", { name: "Review invoice", exact: true }).click()
        const dialog = page.getByTestId("invoice-detail-modal")
        await expect(dialog).toContainText("INV/2026/0103")
        await expect(dialog).toContainText("Acme Corporation")
        await expect(dialog).toContainText("EUR")
        const panes = dialog.locator('[data-slot="modal-split-layout"]')
        const paneGap = (sideBySide: boolean) => panes.evaluate((layout, horizontal) => {
          const preview = layout.querySelector('[data-slot="modal-split-main"]')!.getBoundingClientRect()
          const actions = layout.querySelector('[data-slot="modal-split-aside"]')!.getBoundingClientRect()
          return horizontal ? actions.left - preview.right : actions.top - preview.bottom
        }, sideBySide)
        await expect(panes).toHaveCSS("gap", `${expectedGap}px`)
        if (viewport.width === 1440) {
          await expect.poll(() => paneGap(true)).toBeCloseTo(expectedGap, 0)
          // A constrained host stacks even though the desktop viewport is unchanged.
          await dialog.evaluate((node) => node.style.setProperty("max-width", "36rem"))
        }
        await expect.poll(() => paneGap(false)).toBeCloseTo(expectedGap, 0)
        await expect(page.getByTestId("invoice-detail-post-draft")).toBeVisible()
        await expectNoHorizontalOverflow(page)
        await page.screenshot({ path: testInfo.outputPath(`invoice-review-${viewport.width}-${density}.png`), fullPage: true })
        await page.getByTestId("invoice-detail-post-draft").click()
        await page.keyboard.press("Escape")
        await expect(page.getByText("Synthetic posting requested", { exact: true })).toBeVisible()
      })
    }

    if (viewport.width < 768) {
      test("mobile drawer closes on Escape, returns focus, and closes after navigation", async ({ page }) => {
        const toggle = page.getByTestId("workspace-navigation-toggle")
        await expect(page.getByTestId("dashboard-sidebar")).toBeHidden()
        await toggle.click()
        await expect(page.getByTestId("dashboard-sidebar")).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(page.getByTestId("dashboard-sidebar")).toBeHidden()
        await expect(toggle).toBeFocused()
        await toggle.click()
        await page.getByTestId("dashboard-sidebar").getByRole("link", { name: "Accounting", exact: true }).click()
        await expect(page).toHaveURL(/\/accounting$/)
        await expect(page.getByTestId("dashboard-sidebar")).toBeHidden()
        await expectNoHorizontalOverflow(page)
      })
    } else {
      test("desktop navigation collapse survives reload", async ({ page }) => {
        await page.getByTestId("workspace-navigation-toggle").click()
        await expect(page.locator('[data-slot="sidebar"][data-state="collapsed"]')).toBeVisible()
        await page.reload()
        await expect(page.locator('[data-slot="sidebar"][data-state="collapsed"]')).toBeVisible()
      })
    }
  })
}

for (const viewport of [{ width: 320, height: 560 }, { width: 1440, height: 640 }]) {
  test(`historical journal entry keeps amounts and actions contained at ${viewport.width}×${viewport.height}`, { tag: "@dialog-fit" }, async ({ page }) => {
    await page.setViewportSize(viewport)
    await page.goto("/")
    await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
    if (viewport.width === 320) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "125%" })
    }
    await page.getByTestId("module-workspace-accounting-ledger").click()

    const historicalJournalName = "Historical shop sales and cash receipts, 29 May to 4 June 2023"
    const opener = page.getByRole("button", { name: historicalJournalName, exact: true })
    await opener.press("Enter")
    const dialog = page.getByRole("dialog", { name: historicalJournalName, exact: true })
    const heading = dialog.getByRole("heading", { name: historicalJournalName, exact: true })
    const close = dialog.getByRole("button", { name: "Close", exact: true })
    const post = dialog.getByRole("button", { name: "Post", exact: true })
    const cancel = dialog.getByRole("button", { name: "Cancel entry", exact: true })
    const valueFor = (label: string) => dialog.getByText(label, { exact: true }).locator("xpath=following-sibling::dd")

    await expect(dialog).toBeInViewport({ ratio: 1 })
    await expect(valueFor("Partner")).toHaveText("—")
    await expect(valueFor("Total")).toHaveText("RWF 3,541,923,100")
    for (const label of ["Untaxed", "Residual", "Payment", "Recalculate totals"]) {
      await expect(dialog.getByText(label, { exact: true })).toHaveCount(0)
    }
    await expect(dialog).not.toContainText("[object Object]")
    await expect(dialog).not.toContainText("Partner #undefined")
    for (const action of [close, post, cancel]) {
      await expect(action).toBeInViewport({ ratio: 1 })
      await expect(action).toBeEnabled()
    }

    const [headingBox, closeBox] = await Promise.all([heading.boundingBox(), close.boundingBox()])
    expect(headingBox!.x + headingBox!.width).toBeLessThanOrEqual(closeBox!.x + 1)
    const lines = dialog.getByRole("table", { name: "Move lines", exact: true })
    await expect(lines.getByRole("row", { name: /Cash receipts/ })).toBeAttached()
    await expect(lines.getByRole("row", { name: /Shop sales/ })).toBeAttached()
    const lineViewport = lines.locator("..")
    await expect(lineViewport).toHaveAccessibleName("Move lines")
    if (viewport.width === 320) {
      await expect.poll(() => lineViewport.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0)
      await lineViewport.focus()
      await lineViewport.press("ArrowRight")
      await expect.poll(() => lineViewport.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
    }
    await expect.poll(() => dialog.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await expect(post).toBeInViewport({ ratio: 1 })
    await expect(cancel).toBeInViewport({ ratio: 1 })

    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(opener).toBeFocused()
    await expect(page.getByText("Synthetic posting requested")).toHaveCount(0)
  })
}

for (const height of [720, 900]) {
  test(`refined invoice list keeps the first record above the fold at 1440x${height}`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width: 1440, height })
    await page.goto("/list-refinement", { waitUntil: "domcontentloaded" })
    await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
    await page.evaluate(async () => { await document.fonts.ready })
    const list = page.getByTestId("accounting-invoice-worklist")
    const row = list.getByTestId("entity-row-9007199254740993")
    await expect(row).toBeVisible()
    await expect(list.getByRole("heading", { name: "Invoices", exact: true })).toBeVisible()
    await expect(list.getByRole("button", { name: "New Invoice", exact: true })).toBeVisible()
    await expect(list.getByRole("textbox", { name: "Search", exact: true })).toBeVisible()
    const settings = list.getByRole("button", { name: "View settings", exact: true })
    await expect(settings).toHaveAttribute("aria-expanded", "false")
    await expect(list.getByRole("textbox", { name: "View name", exact: true })).toBeHidden()
    await expect(list.getByRole("button", { name: "Columns", exact: true })).toBeHidden()
    const firstBounds = await row.boundingBox()
    expect(firstBounds!.y).toBeGreaterThanOrEqual(0)
    expect(firstBounds!.y + firstBounds!.height).toBeLessThanOrEqual(height)
    await expectNoHorizontalOverflow(page)
    await page.screenshot({ path: testInfo.outputPath(`invoice-list-fold-1440x${height}.png`) })
  })
}

test("refined invoice settings preserve filters, selections, density and unfinished view names", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 720 })
  await page.goto("/list-refinement", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
  await page.evaluate(async () => { await document.fonts.ready })
  const list = page.getByTestId("accounting-invoice-worklist")
  await expect(list.getByTestId("entity-row-9007199254740993")).toBeVisible()
  await list.getByRole("textbox", { name: "Search", exact: true }).fill("international")
  const selected = list.getByTestId("entity-row-9007199254740993").getByRole("checkbox")
  await selected.check()
  const settings = list.getByRole("button", { name: "View settings", exact: true })
  await settings.click()
  await list.getByRole("textbox", { name: "View name", exact: true }).fill("Unfinished receivables review")
  await list.getByRole("button", { name: "Compact", exact: true }).click()
  await settings.click()
  await expect(list.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("international")
  await expect(selected).toBeChecked()
  await expect(list.getByTestId("entity-row-9007199254740992")).toHaveCount(0)
  await expect(list.getByRole("button", { name: "Export selected", exact: true })).toBeVisible()
  await settings.click()
  await expect(list.getByRole("textbox", { name: "View name", exact: true })).toHaveValue("Unfinished receivables review")
  await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", "compact")
  await list.getByRole("button", { name: "Columns", exact: true }).click()
  await page.getByRole("menuitemcheckbox", { name: "Due Date", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(list.getByRole("columnheader", { name: /Due Date/ })).toHaveCount(0)
  await list.getByRole("button", { name: "Save view", exact: true }).click()
  await page.reload()
  await expect(list.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("international")
  await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", "compact")
  await list.getByRole("button", { name: "View settings", exact: true }).click()
  await list.getByRole("combobox", { name: "Saved views", exact: true }).click()
  await expect(page.getByRole("option", { name: "Unfinished receivables review", exact: true })).toHaveCount(1)
  await page.keyboard.press("Escape")
})

test("owner queue filters apply to the worklist and survive record navigation and clearing", async ({ page }) => {
  const scope = page.getByTestId("owner-queue-scope")
  const invoiceList = page.getByTestId("accounting-invoice-worklist")
  const billList = page.getByTestId("accounting-bill-worklist")
  const invoiceHref = "/accounting?tab=invoices&journey=owner-queue&ownerQueue=overdue-invoices"
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(invoiceHref)
  await expect(scope).toContainText("Overdue customer balances")
  await expect(invoiceList.locator('[data-testid^="entity-row-"]')).toHaveCount(1)
  const overdue = invoiceList.getByRole("link", { name: "INV/SYNTHETIC/9007199254740993", exact: true })
  await overdue.click()
  await expect(page.getByTestId("return-record-ready")).toHaveAttribute("data-hydrated", "true")
  await expect(page.getByTestId("invoice-page").getByRole("link", { name: "Invoices", exact: true })).toHaveAttribute("href", invoiceHref)
  await page.goBack()
  await expect(overdue).toBeVisible()
  await expect(invoiceList.getByRole("link", { name: "INV/SYNTHETIC/9007199254740992", exact: true })).toHaveCount(0)
  await scope.getByRole("link", { name: "Clear queue filter" }).click()
  await expect(scope).toHaveCount(0)
  await expect(invoiceList.getByRole("link", { name: "INV/SYNTHETIC/9007199254740992", exact: true })).toBeVisible()
  await page.goBack()
  await expect(scope).toContainText("Overdue customer balances")
  await expect(invoiceList.locator('[data-testid^="entity-row-"]')).toHaveCount(1)

  await page.goto("/accounting?tab=bills&journey=owner-queue&ownerQueue=draft-bills")
  await expect(scope).toContainText("Draft vendor bills")
  await expect(billList.locator('[data-testid^="entity-row-"]')).toHaveCount(1)
  await expect(billList.getByRole("link", { name: "BILL/SYNTHETIC/DRAFT", exact: true })).toBeVisible()
  await scope.getByRole("link", { name: "Clear queue filter" }).click()
  await expect(billList.getByRole("link", { name: "BILL/SYNTHETIC/0201", exact: true })).toBeVisible()
  await page.goBack()
  await expect(billList.getByRole("link", { name: "BILL/SYNTHETIC/0201", exact: true })).toHaveCount(0)
  await expect(scope).toContainText("Draft vendor bills")
})

for (const width of [390, 1440]) {
test(`refined invoice linked currency filters use business labels and clear only their exact key at ${width}px`, async ({ page }, testInfo) => {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 900 })
  await page.goto("/list-refinement", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
  await page.evaluate(async () => { await document.fonts.ready })
  const list = page.getByTestId("accounting-invoice-worklist")
  await page.getByRole("button", { name: "Apply linked EUR filter", exact: true }).click()
  const filters = list.getByLabel("Linked record filters", { exact: true })
  await expect(filters).toContainText("Currency: Euro")
  await expect(filters).not.toContainText("currencyId:")
  if (width === 390) {
    const toggle = list.getByTestId("list-filters-toggle")
    await expect(toggle).toContainText("1")
    await expect(toggle).toHaveAttribute("aria-expanded", "false")
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
  }
  await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toContainText("Euro (EUR)")
  await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toBeDisabled()
  await expect(list.getByTestId("entity-row-9007199254740992")).toHaveCount(0)
  await list.getByRole("textbox", { name: "Search", exact: true }).fill("Synthetic")
  await filters.getByRole("button", { name: "Clear Currency filter", exact: true }).click()
  if (width === 390) await expect(list.getByTestId("list-filters-toggle")).not.toContainText("1")
  await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toBeEnabled()
  await expect(list.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("Synthetic")
  await expect(list.getByTestId("entity-row-9007199254740992")).toBeVisible()
  await expect(list.getByTestId("entity-row-999")).toHaveCount(0)
  await expect(list.getByTestId("entity-row-998")).toHaveCount(0)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath(`invoice-linked-filter-${width}.png`), fullPage: true })
})
}


test("refined bills keep the first record above the fold while draft intake stays available at 1440x720", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 720 })
  await page.goto("/list-refinement?view=bills", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
  await page.evaluate(async () => { await document.fonts.ready })
  const disclosure = page.getByTestId("bill-intake-disclosure")
  const toggle = disclosure.getByRole("button", { name: "Bill intake review", exact: true })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(disclosure.getByTestId("bill-intake-summary")).toHaveText("Draft bills to review: 21")
  const list = page.getByTestId("accounting-bill-worklist")
  await expect(list.getByRole("heading", { name: "Bills (Accounts Payable)", exact: true })).toBeVisible()
  await expect(list.getByRole("button", { name: "New Bill", exact: true })).toBeVisible()
  await expect(list.getByRole("textbox", { name: "Search", exact: true })).toBeVisible()
  await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", "compact")
  const toolbar = list.getByTestId("accounting-worklist-toolbar")
  const search = toolbar.getByRole("textbox", { name: "Search", exact: true })
  const exportCsv = toolbar.getByRole("button", { name: "Export CSV", exact: true })
  await expect(search).toHaveCSS("height", "32px")
  await expect(exportCsv).toBeVisible()
  expect((await search.boundingBox())!.y).toBeCloseTo((await exportCsv.boundingBox())!.y, 0)
  const first = list.getByTestId("entity-row-319")
  await expect(first).toBeVisible()
  const bounds = await first.boundingBox()
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(720)
  await expectNoHorizontalOverflow(page)
  await page.screenshot({ path: testInfo.outputPath("bill-list-fold-1440x720.png") })
  await list.getByRole("textbox", { name: "Search", exact: true }).fill("INTAKE-20")
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  const intake = disclosure.getByRole("region", { name: "Bill intake review", exact: true })
  await expect(intake).toContainText("21 draft bills to review")
  await expect(intake.getByRole("button", { name: "Review bill", exact: true })).toHaveCount(21)
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(list.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("INTAKE-20")
  await expect(first).toBeVisible()
  await page.getByTestId("workspace-content").evaluate((element) => element.parentElement?.scrollTo(0, 0))
  // The intake panel animates closed after aria-expanded changes.
  await expect(first).toBeInViewport({ ratio: 1 })
})

for (const width of [390, 1440]) {
  test.describe(`${width}px canonical worklist return`, () => {
    test.use({ viewport: { width, height: width === 390 ? 844 : 900 }, hasTouch: width === 390 })

    for (const entry of ["number link", "sheet Open"] as const) {
      test(`${entry} restores the exact filtered page, sort, scroll and row focus after Back`, async ({ page }, testInfo) => {
        const sourceHref = "/accounting?tab=invoices&journey=return&filter=currencyId%3A1&keep=alpha"
        const requests: string[] = []
        page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()) })
        await page.goto(sourceHref, { waitUntil: "domcontentloaded" })
        await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
        await page.evaluate(async () => { await document.fonts.ready })
        const list = page.getByTestId("accounting-invoice-worklist")
        const search = list.getByRole("textbox", { name: "Search", exact: true })
        const checkLinkedCurrency = async () => {
          const toggle = list.getByTestId("list-filters-toggle")
          if (width === 390) await toggle.click()
          const currency = list.getByRole("combobox", { name: "Currency", exact: true })
          await expect(currency).toContainText("Euro (EUR)")
          await expect(currency).toBeDisabled()
          if (width === 390) await toggle.click()
        }
        await checkLinkedCurrency()
        await search.fill("Return journey")
        const numberColumn = list.getByRole("columnheader", { name: /^Invoices/ })
        await numberColumn.getByRole("button").click()
        await expect(numberColumn).toHaveAttribute("aria-sort", "ascending")
        const pagination = list.getByRole("navigation", { name: "Worklist pages", exact: true })
        await pagination.getByRole("button", { name: "Next", exact: true }).click()
        await expect(pagination).toContainText("2 / 3")
        await expect(list.locator('[data-testid^="entity-row-"]').first()).toHaveAttribute("data-testid", "entity-row-9007199254741025")
        const recordId = "9007199254741030"
        const row = list.getByTestId(`entity-row-${recordId}`)
        await row.scrollIntoViewIfNeeded()
        const numberLink = row.getByRole("link", { name: "INV/RETURN/031", exact: true })
        if (entry === "number link") await numberLink.focus()
        else await row.focus()
        const tableScroll = list.locator('[data-slot="table-container"]')
        await tableScroll.evaluate((element) => {
          element.scrollLeft = Math.min(100, element.scrollWidth - element.clientWidth)
          element.scrollTop = 80
        })
        const horizontalBefore = await tableScroll.evaluate((element) => element.scrollLeft)
        const tableVerticalBefore = await tableScroll.evaluate((element) => element.scrollTop)
        expect(tableVerticalBefore).toBeGreaterThan(0)
        if (width === 390) expect(horizontalBefore).toBeGreaterThan(0)
        const owner = page.locator('[data-slot="sidebar-inset"]')
        const verticalBefore = await owner.evaluate((element) => element.scrollTop)
        expect(verticalBefore).toBeGreaterThan(0)
        const rowOrderBefore = await list.locator('[data-testid^="entity-row-"]').evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid")))

        // Keyboard activation is a real anchor/row action; table scrolling after focus must not be reset by a test click.
        await page.keyboard.press("Enter")
        if (entry === "sheet Open") {
          await expect(page.getByRole("dialog")).toContainText("INV/RETURN/031")
          await page.getByTestId("entity-record-sheet-open").click()
        }
        await expect(page).toHaveURL(new RegExp(`/accounting/invoices/${recordId}$`))
        await expect(page.getByTestId("return-record-ready")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
        await expect(page.getByTestId("return-record-id")).toContainText(recordId)
        const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb", exact: true })
        await expect(breadcrumb).toHaveCount(1)
        await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText("INV/RETURN/031")
        await expect(breadcrumb.getByRole("link", { name: "Accounting", exact: true })).toHaveAttribute("href", "/accounting")
        await expect(breadcrumb.getByRole("link", { name: "Invoices", exact: true })).toHaveAttribute("href", sourceHref)

        await page.goBack({ waitUntil: "domcontentloaded" })
        await expect.poll(() => new URL(page.url()).pathname + new URL(page.url()).search).toBe(sourceHref)
        await expect(page.getByTestId("list-refinement-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
        await expect(search).toHaveValue("Return journey")
        await expect(numberColumn).toHaveAttribute("aria-sort", "ascending")
        await expect(pagination).toContainText("2 / 3")
        await expect.poll(() => list.locator('[data-testid^="entity-row-"]').evaluateAll((elements) => elements.map((element) => element.getAttribute("data-testid")))).toEqual(rowOrderBefore)
        await expect(list.getByTestId("entity-row-9007199254741100")).toHaveCount(0)
        await expect(list.getByTestId("entity-row-9007199254741200")).toHaveCount(0)
        await expect(list.getByTestId("entity-row-9007199254741300")).toHaveCount(0)
        await expect.poll(() => tableScroll.evaluate((element) => element.scrollLeft)).toBeCloseTo(horizontalBefore, 0)
        await expect.poll(() => owner.evaluate((element) => element.scrollTop)).toBeCloseTo(verticalBefore, 0)
        await expect.poll(() => tableScroll.evaluate((element) => element.scrollTop)).toBeCloseTo(tableVerticalBefore, 0)
        await expect.poll(() => row.evaluate((element) => element.getBoundingClientRect().top + 1 >= (element.closest("table")?.tHead?.getBoundingClientRect().bottom ?? 0))).toBe(true)
        await expect.poll(() => row.evaluate((element) => element === document.activeElement || element.contains(document.activeElement))).toBe(true)
        await expectNoHorizontalOverflow(page)
        await page.screenshot({ path: testInfo.outputPath(`worklist-return-${entry.replaceAll(" ", "-")}-${width}.png`) })
        // Opening the narrow filter controls moves focus. Check them after restoration.
        await checkLinkedCurrency()
        expect(requests, "Real fixture navigation must not call ERP APIs").toEqual([])
      })
    }
  })
}
