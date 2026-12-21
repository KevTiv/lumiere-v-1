import { expect, test } from "@playwright/test"
import { checkAccessibility, open, phone, sameRow } from "./support"

test("collapsed sidebar shows a single route label on hover and keyboard focus", async ({ page }) => {
  await open(page, "/sidebar-preview", "sidebar-preview-ready")
  await page.getByTestId("workspace-navigation-toggle").click()
  const reports = page.getByRole("link", { name: "Reports", exact: true })
  const tooltip = page.getByRole("tooltip")
  await expect(reports).toHaveAttribute("href", "/reports")
  await reports.hover()
  await expect(tooltip).toHaveText("Reports")
  await expect(tooltip).toHaveAttribute("data-side", "right")
  const link = (await reports.boundingBox())!
  const label = (await tooltip.boundingBox())!
  expect(label.x).toBeGreaterThan(link.x + link.width)
  expect(label.height).toBeLessThanOrEqual(link.height)
  expect(Math.abs(label.y + label.height / 2 - link.y - link.height / 2)).toBeLessThanOrEqual(1)
  await expect(page).toHaveScreenshot("sidebar-reports-label.png", {
    clip: { x: link.x - 8, y: link.y, width: label.x + label.width - link.x + 8, height: link.height },
  })

  await page.mouse.move(600, 300)
  await expect(tooltip).toBeHidden()
  await reports.press("Shift+Tab")
  await page.keyboard.press("Tab")
  await expect(reports).toBeFocused()
  await expect(tooltip).toHaveText("Reports")
  await page.keyboard.press("Escape")
  await expect(tooltip).toBeHidden()
  await expect(reports).toBeFocused()
})

test("calendar and files align toolbar controls", async ({ page }) => {
  await open(page, "/productivity?panel=calendar&date=2026-10-28&view=agenda", "productivity-disclosure")
  const calendar = page.getByTestId("calendar-workspace")
  const search = calendar.getByRole("textbox", { name: /Search events/ })
  await sameRow(search, ...["Agenda", "Month", "Next period"].map(name => calendar.getByRole("button", { name, exact: true })))
  await expect(search.locator("..")).toHaveScreenshot("calendar-toolbar.png")
  await open(page, "/productivity?panel=files", "productivity-disclosure")
  const files = page.getByRole("textbox", { name: /^Search files/ })
  await sameRow(files, page.getByTestId("file-browser-upload"))
  await expect(files.locator("../..")).toHaveScreenshot("files-toolbar.png")
  await expect(page.getByTestId("file-browser-folder-7")).toContainText(/1 loaded file\b/)
})

test("month opens on the requested date before any swipe", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await open(page, "/productivity?panel=calendar&date=2026-10-28&view=month", "productivity-disclosure")
  const event = page.getByTestId("calendar-workspace").getByRole("button", { name: /Invoice review/ }).first()
  // Locator screenshots auto-scroll. Verify the opening position before taking one.
  await expect(event).toBeVisible()
  expect(await event.evaluate(el => {
    const box = el.getBoundingClientRect()
    const frame = el.closest('[data-testid="calendar-workspace"]')!.getBoundingClientRect()
    return box.left >= frame.left && box.right <= frame.right
  })).toBe(true)
  await expect(event.locator("..")).toHaveScreenshot("calendar-day-320.png")
})

test("read-only messages leave just the composer editable", async ({ page }) => {
  await open(page, "/productivity?panel=messages", "productivity-disclosure")
  await page.getByRole("button", { name: /Please review invoice INV-0041/ }).click()
  const history = page.getByTestId("conversation-messages")
  await expect(history.getByText("The receipt is attached", { exact: true })).toBeVisible()
  await expect(page.getByRole("textbox", { name: /Reply to this conversation/ })).toBeVisible()
  await expect(history.getByRole("textbox")).toHaveCount(0)
})

for (const kind of ["invoice", "bill"]) {
  test(`${kind} numbers align with the amount in both densities`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 720 })
    for (const density of ["comfortable", "compact"]) {
      if (density === "comfortable") {
        await page.addInitScript((key) => {
          if (!localStorage.getItem(key)) localStorage.setItem(key, "comfortable")
        }, `accounting-${kind}s-list:density`)
      } else {
        await page.evaluate((key) => localStorage.setItem(key, "compact"), `accounting-${kind}s-list:density`)
      }
      await open(page, "/list-refinement?view=" + kind + "s", "list-refinement-disclosure")
      const worklist = page.getByTestId(`accounting-${kind}-worklist`)
      await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", density)
      const row = worklist.locator("tbody tr").first()
      // Include clipping by the workspace frame as well as by the browser viewport.
      await expect(row).toBeInViewport({ ratio: 1 })
      const metrics = await row.evaluate(tr => {
        const cells = [...tr.querySelectorAll("td")]
        const amountIndex = [...tr.closest("table")!.querySelectorAll("th")].findIndex(th => th.innerText.trim() === "Amount")
        const rect = (i: number) => {
          const text = document.createTreeWalker(cells[i]!, NodeFilter.SHOW_TEXT).nextNode()!
          const range = document.createRange()
          range.selectNodeContents(text)
          return range.getBoundingClientRect()
        }
        const viewport = tr.closest('[data-slot="table-container"]')!.getBoundingClientRect()
        return { tops: [1, 2, 3, 4, amountIndex].map(i => rect(i).top), clipped: rect(amountIndex).right - viewport.right }
      })
      expect(Math.max(...metrics.tops) - Math.min(...metrics.tops)).toBeLessThanOrEqual(1)
      expect(metrics.clipped).toBeLessThanOrEqual(1)
      const totals = worklist.getByRole("region", { name: "Totals by currency" })
      await expect(totals.getByRole("heading").first()).toBeVisible()
      await expect(totals.locator("dl > dt")).toHaveCount(0)
      if (density === "comfortable") {
        // A whole-table screenshot scrolls tall worklists behind the sticky shell header.
        // Frame the headings and first three rows, including the long customer name.
        const clip = await row.evaluate(tr => {
          tr.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" })
          const viewport = tr.closest('[data-slot="table-container"]')!.getBoundingClientRect()
          const bottom = tr.closest("tbody")!.rows[2]!.getBoundingClientRect().bottom
          return { x: viewport.x, y: viewport.y, width: viewport.width, height: bottom - viewport.top }
        })
        await expect(page).toHaveScreenshot(kind + "-list.png", { clip })
        await checkAccessibility(totals)
      }
    }
  })
}

test("desktop catalog keeps names, units and status readable", async ({ page }) => {
  await open(page, "/product-fleet?module=products", "module-view-products")
  await expect(page.getByTestId("entity-table-toolbar")).toHaveScreenshot("products-toolbar.png")
  await expect(page.getByRole("region", { name: "Records" })).toHaveScreenshot("products-table.png")
})

test.describe("touch layouts", () => {
  test.use(phone)

  test("a tap near the filename edge opens only the disclosure", async ({ page }) => {
    await open(page, "/productivity?panel=files", "productivity-disclosure")
    const card = page.getByTestId("file-browser-file-91")
    const filename = card.getByRole("button", { name: /Show original filename/ })
    await expect(card).toHaveScreenshot("file-card-390.png")
    for (const button of [filename, card.getByRole("button", { name: "October vendor bill" })]) {
      const box = await button.boundingBox()
      expect(Math.min(box!.width, box!.height)).toBeGreaterThanOrEqual(44)
    }
    await filename.tap({ position: { x: 12, y: 8 } })
    await expect(page.getByRole("dialog")).toBeVisible()
    await expect(page.getByTestId("synthetic-document")).toHaveCount(0)
  })

  for (const module of ["products", "warehouse", "fleet"]) {
    test(`${module} table and empty search results`, async ({ page }) => {
      await open(page, "/product-fleet?module=" + module, "module-view-" + module)
      const table = page.getByRole("region", { name: "Records" }).getByRole("table")
      await expect(table.getByRole("row").nth(1)).toBeVisible()
      const fragments = await table.evaluate(el => {
        const split: string[] = []
        for (const cell of el.querySelectorAll("th, td")) {
          const nodes = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT)
          for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
            for (const word of node.textContent!.matchAll(/[a-zA-Z]{3,}/g)) {
              const range = document.createRange()
              range.setStart(node, word.index)
              range.setEnd(node, word.index + word[0].length)
              const lines = new Set([...range.getClientRects()].filter(r => r.width > 1).map(r => Math.round(r.y)))
              if (lines.size > 1) split.push(word[0])
            }
          }
        }
        return split
      })
      expect(fragments).toEqual([])
      if (module === "warehouse") await checkAccessibility(page.getByRole("tablist").first())
      await page.getByRole("textbox", { name: "Search records" }).fill("missing")
      const empty = page.getByTestId("entity-empty-no-results")
      await expect(empty).toBeVisible()
      await expect(page.getByRole("columnheader")).toHaveCount(0)
      await expect(empty).toHaveScreenshot("empty-" + module + "-390.png")
      await page.getByTestId("entity-empty-clear-filters").click()
      await expect(table.getByRole("row").nth(1)).toBeVisible()
    })
  }
})

for (const width of [390, 1440]) {
  test.describe(`sales at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 768 })
    test("order entry labels, spacing and product picker", async ({ page }) => {
      await open(page, "/sales-workflow", "sales-fixture")
      await checkAccessibility(page.getByTestId("sale-order-page"))
      await page.getByTestId("sale-order-tab-lines").click()
      const form = page.getByTestId("sale-order-lines-add")
      await expect(form.getByRole("combobox", { name: "Product" })).toBeVisible()
      const fields = form.getByRole("spinbutton")
      await expect(fields).toHaveCount(3)
      const positions = await fields.evaluateAll(nodes => nodes.map(node => {
        const label = (node as HTMLInputElement).labels![0]!.getBoundingClientRect()
        const field = node.getBoundingClientRect()
        return { x: field.x, gap: field.top - label.bottom }
      }))
      expect(positions.every(p => p.gap >= 4)).toBe(true)
      if (width === 390) {
        expect(new Set(positions.map(p => p.x)).size).toBe(1)
      } else {
        await sameRow(form.getByRole("combobox"), ...await fields.all(), form.getByRole("button", { name: "Add line" }))
      }
      await expect(form).toHaveScreenshot(`order-entry-${width}.png`)
      await checkAccessibility(form)
    })
  })
}

test("subscription cards align links with distinct destinations", async ({ page }) => {
  await page.route("**/api/**", route => route.fulfill({ json: { data: [] } }))
  await open(page, "/subscriptions", "subscription-fixture-disclosure")
  const group = page.getByTestId("subscription-overview")
  const links = group.locator('[data-testid^="subscription-queue-"]').getByRole("link")
  await expect(page.getByRole("heading", { name: "Needs attention", exact: true })).toHaveCount(1)
  await expect(links).toHaveCount(4)
  await sameRow(...await links.all())
  expect(new Set(await links.allTextContents()).size).toBe(4)
  const destinations = await links.evaluateAll(items => items.map(link => link.getAttribute("href")))
  expect(new Set(destinations).size).toBe(4)
  await expect(group).toHaveScreenshot("subscription-cards.png")
})

test("workspace search names its scope and shows the shortcut", async ({ page }) => {
  await open(page, "/list-refinement", "list-refinement-disclosure")
  const search = page.getByTestId("workspace-search")
  await expect(search).toHaveAccessibleName("Search modules and records")
  await expect(search.locator("kbd")).toBeVisible()
  const label = search.getByText("Search…", { exact: true })
  await expect(label).toBeVisible()
  expect(await label.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  await expect(search).toHaveScreenshot("workspace-search.png")
})

test.describe("phone dialogs and charts", () => {
  test.use(phone)

  test("gallery has one scroll area and keeps the action visible", async ({ page }) => {
    await open(page, "/page-composition", "page-composition-fixture")
    await page.getByRole("button", { name: "Edit page", exact: true }).click()
    await page.getByRole("button", { name: "Add widget", exact: true }).click()
    const gallery = page.getByRole("dialog", { name: "Add widget", exact: true })
    await expect(gallery).toBeVisible()
    const action = gallery.getByRole("button", { name: "Add to page" })
    await expect(action).toBeInViewport({ ratio: 1 })
    const scrollers = await gallery.evaluate(root => [root, ...root.querySelectorAll("*")].filter(el =>
      /auto|scroll/.test(getComputedStyle(el).overflowY) && el.scrollHeight > el.clientHeight + 1
    ).length)
    expect(scrollers).toBe(1)
    await expect(gallery).toHaveScreenshot("widget-gallery-390.png")
    await gallery.getByRole("textbox", { name: "Search widgets" }).fill("Invoices by month")
    await expect(action).toBeEnabled()
    await expect(action).toBeInViewport({ ratio: 1 })
    await action.click()
    await expect(gallery).toBeHidden()
  })

  test("invoice review adapts to available space without losing edits", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-10-28T12:00:00Z"))
    await open(page, "/personalization", "personalization-fixture-disclosure")
    await page.getByRole("button", { name: "Compose synthetic invoice" }).click()
    const dialog = page.getByTestId("create-invoice-modal")
    const tabs = dialog.getByRole("tablist", { name: "Review view" })
    const compare = tabs.getByRole("tab", { name: "Compare" })
    const editor = dialog.getByTestId("finance-review-editor")
    const preview = dialog.getByTestId("finance-review-document")
    await expect(editor).toBeVisible()
    await expect(compare).toHaveAttribute("aria-selected", "true")
    await expect(preview).toBeVisible()
    const editorBox = (await editor.boundingBox())!
    expect((await preview.boundingBox())!.y).toBeGreaterThanOrEqual(editorBox.y + editorBox.height)
    await checkAccessibility(tabs)
    await expect(dialog).toHaveScreenshot("invoice-editor-390.png")
    const description = dialog.getByTestId("create-invoice-line-description")
    await description.fill("Consulting")
    await dialog.getByTestId("create-invoice-preview-toggle").click()
    await expect(preview).toContainText("Consulting")
    await tabs.getByRole("tab", { name: "Edit document" }).click()
    await expect(description).toHaveValue("Consulting")
    await page.setViewportSize({ width: 768, height: 950 })
    await expect(compare).toBeVisible()
    await expect(preview).toBeHidden()
    await page.setViewportSize({ width: 1440, height: 950 })
    await compare.click()
    const a = (await editor.boundingBox())!
    const b = (await preview.boundingBox())!
    expect(a.x + a.width).toBeLessThanOrEqual(b.x)
    expect(Math.abs(a.y - b.y)).toBeLessThanOrEqual(1)
    await expect(description).toHaveValue("Consulting")
  })

  test("reports tabs have readable inactive labels", async ({ page }) => {
    await open(page, "/reports-workspace", "reports-fixture-disclosure")
    const tabs = page.getByRole("tablist").filter({ hasText: "Report catalog" })
    await expect(tabs).toBeVisible()
    await checkAccessibility(tabs)
    await expect(tabs).toHaveScreenshot("report-tabs-390.png")
  })

  test("trend captions agree with daily chart data", async ({ page }) => {
    await open(page, "/module-insights", "module-insights-disclosure")
    for (const module of ["sales", "purchasing", "expenses", "reports", "crm"]) {
      await page.getByLabel("Synthetic module", { exact: true }).selectOption(module)
      const trend = page.getByTestId(`${module}-insights-trend`)
      await expect(trend).toContainText("Grouped by day.")
      await expect(trend).not.toContainText(/by (order|creation) month/)
      await trend.getByText("View chart data", { exact: true }).click()
      await expect(trend.locator("tbody tr")).toHaveCount(31)
      await expect(trend.locator("tbody tr").nth(1)).toContainText("Sep 2, 2026")
    }
    await open(page, "/module-insights?period=90d", "module-insights-disclosure")
    await expect(page.getByTestId("sales-insights-trend")).toContainText("Grouped by week.")
  })
})
