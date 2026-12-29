import { mobileAccountingQueuePicker, selectAccountingQueue } from "./accounting-queue-picker"
import { splitCsvRow } from "@lumiere/erp-shared/csv-import-safety"
import { chooseSelectOptionByTriggerValue } from "./e2e/helpers-legacy"
import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"

const unexpectedRequests = new WeakMap<Page, string[]>()
const browserErrors = new WeakMap<Page, string[]>()

for (const width of [320, 390, 768, 1440]) {
  test.describe(`${width}px financial insights with synthetic data`, () => {
    test.use({ viewport: { width, height: 1000 }, hasTouch: width < 1024 })
    test.beforeEach(async ({ page }) => {
      const calls: string[] = []
      unexpectedRequests.set(page, calls)
      const errors: string[] = []
      browserErrors.set(page, errors)
      page.on("pageerror", (error) => errors.push(error.message))
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()) })
      page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) calls.push(request.url()) })
      await page.goto("/insights")
      await expect(page.getByTestId("insights-fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
      await expect(page.getByTestId("insight-trend").locator(".recharts-area").first()).toBeVisible()
      expect(calls).toEqual([])
    })
    test.afterEach(async ({ page }) => {
      expect(unexpectedRequests.get(page), "Synthetic financial fixtures must not call ERP APIs").toEqual([])
      expect(browserErrors.get(page), "Financial views must render without runtime or accessibility errors").toEqual([])
    })

    test("real shared charts render, currency and period controls retain correct balances and queues", async ({ page }) => {
      const insights = page.getByTestId("accountant-insights")
      await expect(page.getByTestId("insight-open-invoices")).toContainText("€1,200.00")
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("€2,775.00")
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("No prior period for all history")
      await expect(page.getByTestId("insight-dso")).toContainText("All history has no finite duration")
      await expect(page.getByTestId("insight-dso")).not.toContainText("No posted")
      await expect(page.getByTestId("insight-aging").locator(".recharts-bar")).toHaveCount(2)
      const aging = page.getByTestId("insight-aging")
      await aging.getByText("View chart data", { exact: true }).click()
      await aging.getByRole("button", { name: /€1,200\.00/ }).click()
      const contributors = page.getByTestId("accounting-aging-records")
      await expect(contributors.getByRole("link", { name: "INV/2026/0101" })).toHaveAttribute("href", "/accounting/invoices/101")
      await expect(contributors.getByRole("link")).toHaveCount(1)
      await contributors.getByRole("button", { name: "Close", exact: true }).click()
      await expect(page.getByTestId("insight-budgets").locator(".recharts-bar")).toHaveCount(2)
      await expect(page.getByRole("link", { name: "Open budgets", exact: true })).toHaveAttribute("href", "/accounting?tab=budgets")
      await chooseSelectOptionByTriggerValue(
        page,
        page.getByLabel("Analysis period", { exact: true }),
        "30d",
      )
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("€0.00")
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("€2,400.00") // Previous period, not current.
      await expect(page.getByTestId("insight-open-invoices")).toContainText("€1,200.00")
      await chooseSelectOptionByTriggerValue(
        page,
        page.getByLabel("Analysis currency", { exact: true }),
        "2",
      )
      await expect(page.getByTestId("insight-open-invoices")).toContainText("$800.00")
      await expect(page.getByTestId("insight-budgets")).toContainText("Select the company currency (EUR)")
      await expect(page.getByTestId("insight-budgets").getByRole("button", { name: /Export/ })).toHaveCount(0)
      await expect(insights).not.toContainText("OTHER COMPANY MUST STAY HIDDEN")
      await selectAccountingQueue(page, "bank-lines")
      await page.getByRole("button", { name: /Incoming Acme transfer/ }).click()
      await expect(page.getByTestId("insights-fixture-action")).toContainText("Synthetic bank line: 301")
      await selectAccountingQueue(page, "draft-invoices")
      await expect(page.getByRole("link", { name: /Draft customer invoice/ }).first()).toHaveAttribute("href", "/accounting/invoices/103")
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      for (const control of [page.getByLabel("Analysis currency", { exact: true }), page.getByLabel("Analysis period", { exact: true })]) expect(await control.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
    })

    test("exports retain exact currency scope and source loss removes cached charts and export actions", async ({ page }) => {
      const trend = page.getByTestId("insight-trend")
      const downloadEvent = page.waitForEvent("download")
      await trend.getByRole("button", { name: /as CSV/ }).click()
      const download = await downloadEvent
      const csv = await readFile((await download.path())!, "utf8")
      const provenance = JSON.parse(splitCsvRow(csv.split("\r\n")[0]!)[0]!.slice("# lumiere-provenance:".length))
      expect(JSON.parse(provenance.domain).currencyId).toBe("1")
      expect(provenance.companyId).toBe("1")
      expect(provenance.period).toBe("all")
      expect(provenance.timeZone).toBe("America/New_York")
      expect(provenance.startMs).toBeUndefined()
      expect(provenance.endExclusive).toBe(true)
      expect(csv).toContain("2400")
      expect(csv).toContain("1965")
      expect(csv).toContain("125")
      expect(csv).not.toContain("9999")
      expect(csv).not.toContain("999999")
      expect(provenance.dateField).toBe("invoiceDate ?? date (source calendar)")
      expect(JSON.parse(provenance.domain).asOfMs).toBe(Date.parse("2026-10-16T12:00:00Z"))
      const agingDownloadEvent = page.waitForEvent("download")
      await page.getByTestId("insight-aging").getByRole("button", { name: /as CSV/ }).click()
      const agingCsv = await readFile((await (await agingDownloadEvent).path())!, "utf8")
      const agingProvenance = JSON.parse(splitCsvRow(agingCsv.split("\r\n")[0]!)[0]!.slice("# lumiere-provenance:".length))
      expect(agingProvenance.period).toBe("current")
      expect(agingProvenance.endExclusive).toBeUndefined()
      expect(agingProvenance.startMs).toBeUndefined()
      expect(agingProvenance.endMs).toBeUndefined()
      for (const state of ["loading", "denied", "error", "partial"]) {
        await page.getByLabel("Synthetic document source", { exact: true }).selectOption(state)
        if (state === "partial" && width < 1280) {
          await expect(mobileAccountingQueuePicker(page)).toHaveAccessibleDescription("Complete data unavailable")
          await expect(page.getByRole("region", { name: "Overdue receivables", exact: true })).not.toContainText("INV/2026/0101")
        }
        await expect(trend.locator(".recharts-wrapper")).toHaveCount(0)
        await expect(trend.getByRole("button", { name: /Export/ })).toHaveCount(0)
        await expect(page.getByTestId("insight-open-invoices")).not.toContainText("1,200.00")
      }
      await page.getByLabel("Synthetic document source", { exact: true }).selectOption("ready")
      await expect(trend.locator(".recharts-area").first()).toBeVisible()
      await page.getByRole("button", { name: "Toggle synthetic currency access", exact: true }).click()
      await expect(page.getByTestId("accountant-insights").getByRole("button", { name: /Export/ })).toHaveCount(0)
      await expect(page.getByLabel("Analysis currency", { exact: true })).toContainText("Currency #1")
      await page.getByRole("button", { name: "Toggle synthetic currency access", exact: true }).click()
      await expect(trend.locator(".recharts-area").first()).toBeVisible()
    })

    test("invalid period links suppress historical figures until explicitly cleared", async ({ page }) => {
      await page.goto("/insights?period=invalid")
      await expect(page.getByTestId("insights-fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
      await expect(page.getByTestId("accountant-overview").getByRole("alert")).toContainText("invalid date range")
      await expect(page.getByTestId("accountant-insights")).toHaveCount(0)
      await expect(page.locator("#accountant-activity-title")).toHaveCount(0)
      await selectAccountingQueue(page, "bank-lines")
      await expect(page.getByRole("region", { name: "Unreconciled bank lines", exact: true })).toBeVisible()
      await page.getByRole("button", { name: "Clear date range", exact: true }).click()
      await expect(page).toHaveURL(/period=all/)
      await expect(page.getByTestId("accountant-insights")).toBeVisible()
    })

    test("custom end-inclusive company day persists in URL and drives both historical views", async ({ page }) => {
      await chooseSelectOptionByTriggerValue(page, page.getByLabel("Analysis period", { exact: true }), "custom")
      await page.getByLabel("From", { exact: true }).fill("2024-03-10")
      await page.getByLabel("Through", { exact: true }).fill("2024-03-10")
      await page.getByRole("button", { name: "Apply dates", exact: true }).click()
      await expect(page).toHaveURL(/period=custom%3A2024-03-10%3A2024-03-10/)
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("€250.00")
      await expect(page.getByTestId("insight-open-invoices")).toContainText("€1,200.00")
      const activity = page.locator("section", { has: page.locator("#accountant-activity-title") })
      await activity.getByText("View period counts", { exact: true }).click()
      await expect(activity.getByRole("table")).toContainText("Mar 10, 2024")
      await expect(activity.getByRole("table").locator("tbody tr")).toHaveCount(1)
      await expect(activity.getByRole("table").locator("tbody td").first()).toHaveText("1")
      const downloaded = page.waitForEvent("download")
      await page.getByTestId("insight-trend").getByRole("button", { name: /as CSV/ }).click()
      const csv = await readFile((await (await downloaded).path())!, "utf8")
      const provenance = JSON.parse(splitCsvRow(csv.split("\r\n")[0]!)[0]!.slice("# lumiere-provenance:".length))
      expect(provenance.period).toBe("custom:2024-03-10:2024-03-10")
      expect(provenance.startMs).toBe(Date.parse("2024-03-10T05:00:00Z"))
      expect(provenance.endMs).toBe(Date.parse("2024-03-11T04:00:00Z"))
      await page.reload()
      await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("Custom dates")
      await expect(page.getByTestId("insight-posted-invoices")).toContainText("€250.00")
    })

    test("accessible tables, dark identity and company switching preserve scope without horizontal overflow", async ({ page }) => {
      const budgets = page.getByTestId("insight-budgets")
      await budgets.getByText("View chart data", { exact: true }).click()
      await expect(budgets.getByRole("table")).toContainText("Synthetic operating budget")
      await expect(budgets.getByRole("table")).toContainText("€12,000.00")
      const exportButton = budgets.getByRole("button", { name: /as CSV/ })
      expect(await exportButton.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
      await page.getByRole("button", { name: "Synthetic dark theme", exact: true }).click()
      await expect(page.locator("html")).toHaveClass(/dark/)
      const stroke = await page.getByTestId("insight-trend").locator(".recharts-area-curve").first().evaluate((element) => getComputedStyle(element).stroke)
      const themeStroke = await page.evaluate(() => {
        const probe = document.createElement("span")
        probe.style.color = "hsl(var(--chart-1))"
        document.body.append(probe)
        const color = getComputedStyle(probe).color
        probe.remove()
        return color
      })
      expect(stroke).toBe(themeStroke)
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      await chooseSelectOptionByTriggerValue(
        page,
        page.getByLabel("Analysis currency", { exact: true }),
        "1",
      )
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await expect(page.getByLabel("Analysis currency", { exact: true })).toContainText("USD")
      await expect(page.getByTestId("insight-open-invoices")).toContainText("$250.00")
      await expect(page.getByTestId("insight-open-invoices")).not.toContainText("1,200.00")
    })
  })
}

test("on a phone the first queue is near the top and the tabs scroll on one line", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
  const queue = page.getByRole("region", { name: "Needs attention", exact: true })
  expect((await queue.boundingBox())!.y).toBeLessThan(450)

  const strip = page.getByRole("navigation", { name: "Accounting workspaces" })
  const middles = await strip.locator(":scope > *").evaluateAll((tabs) => tabs.map((tab) => {
    const box = tab.getBoundingClientRect()
    return box.top + box.height / 2
  }))
  expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2)
  await expect(strip).toHaveAttribute("data-more-end", "")
  await expect(strip).not.toHaveAttribute("data-more-start", "")

  // Focus alone brings a hidden tab into view.
  const last = page.getByTestId("module-workspace-accounting-overflow")
  await expect(last).not.toBeInViewport({ ratio: 1 })
  await last.focus()
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(strip).toHaveAttribute("data-more-start", "")
  await expect(strip).not.toHaveAttribute("data-more-end", "")
})
