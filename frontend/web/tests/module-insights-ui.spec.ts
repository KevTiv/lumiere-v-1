import { splitCsvRow } from "@lumiere/erp-shared/csv-import-safety"
import { chooseSelectOptionByTriggerValue } from "./e2e/helpers-legacy"
import { expect, test, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"

const errors = new WeakMap<Page, string[]>()
const apiCalls = new WeakMap<Page, string[]>()
for (const width of [320, 390, 768, 1440]) {
  const hasTouch = width < 1024
  for (const module of ["sales", "crm", "purchasing", "expenses", "reports"] as const) {
    test.describe(`${width}px ${module} shared financial-style overview`, () => {
      test.use({ viewport: { width, height: 1000 }, hasTouch })
      test.beforeEach(async ({ page }) => {
        const browserErrors: string[] = [], requests: string[] = []
        errors.set(page, browserErrors); apiCalls.set(page, requests)
        page.on("pageerror", (error) => browserErrors.push(error.message))
        page.on("console", (message) => { if (message.type() === "error") browserErrors.push(message.text()) })
        page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()) })
        await page.goto("/module-insights")
        await expect(page.getByTestId("module-insights-disclosure")).toHaveAttribute("data-hydrated", "true")
        await page.getByLabel("Synthetic module", { exact: true }).selectOption(module)
      })
      test.afterEach(async ({ page }) => {
        expect(errors.get(page), "No runtime or component contract errors").toEqual([])
        expect(apiCalls.get(page), "Synthetic previews must not call ERP APIs").toEqual([])
      })
      test("charts, currency/period scope, queues, exports, unavailable sources and retained workspaces", async ({ page }) => {
        const overview = page.getByTestId(`module-insights-${module}`)
        const trend = page.getByTestId(`${module}-insights-trend`)
        await expect(page.getByTestId("module-insights-period-callback")).toContainText("All history")
        await expect(trend.locator(".recharts-area").first()).toBeVisible()
        await expect(page.getByTestId(`${module}-insights-states`).locator(".recharts-bar")).toHaveCount(1)
        await expect(page.getByText("LEGACY FIGURES MUST NOT RENDER")).toHaveCount(0)
        await expect(overview).not.toContainText("FOREIGN COMPANY MUST STAY HIDDEN")
        await expect(overview).not.toContainText("999999")
        await expect(page.getByRole("button", { name: "Export dashboard" })).toHaveCount(0)
        const exportButton = trend.getByRole("button", { name: /as CSV/ })
        const pointer = hasTouch ? "coarse" : "fine"
        expect(await page.evaluate((value) => matchMedia(`(pointer: ${value})`).matches, pointer)).toBe(true)
        const target = (await exportButton.boundingBox())!
        const minimumTarget = hasTouch ? 44 : 28
        expect(target.width).toBeGreaterThanOrEqual(minimumTarget)
        expect(target.height).toBeGreaterThanOrEqual(minimumTarget)

        const csvEvent = page.waitForEvent("download")
        if (hasTouch) await exportButton.tap()
        else await exportButton.click()
        const csv = await readFile((await (await csvEvent).path())!, "utf8")
        const provenance = JSON.parse(splitCsvRow(csv.split("\r\n")[0]!)[0]!.slice("# lumiere-provenance:".length))
        expect(provenance.companyId).toBe("1")
        expect(provenance.period).toBe("all")
        expect(provenance).not.toHaveProperty("startMs")
        expect(provenance).not.toHaveProperty("endMs")
        expect(JSON.parse(provenance.domain).currencyId).toBe(module === "reports" ? null : "1")
        expect(csv).not.toContain("999999")
        await trend.getByText("View chart data", { exact: true }).click()
        await expect(trend.getByRole("table")).toBeVisible()
        await chooseSelectOptionByTriggerValue(
          page,
          page.getByLabel("Analysis period", { exact: true }),
          "30d",
        )
        await expect(page).toHaveURL((url) => url.searchParams.get("period") === "30d")
        await expect(page.getByTestId("module-insights-period-callback")).toContainText("2026-09-18T00:00:00.000Z")
        await expect(page.getByTestId("module-insights-period-callback")).toContainText("2026-10-18T00:00:00.000Z")
        await expect(page.getByTestId(`${module}-insights-periodValue`)).toContainText("Previous period")
        if (module !== "reports") {
          await expect(page.getByTestId(`${module}-insights-periodValue`)).toContainText("600.00 EUR")
          await chooseSelectOptionByTriggerValue(
            page,
            page.getByLabel("Analysis currency", { exact: true }),
            "2",
          )
          await expect(page.getByTestId(`${module}-insights-periodValue`)).toContainText("250.00 USD")
          await chooseSelectOptionByTriggerValue(
            page,
            page.getByLabel("Analysis currency", { exact: true }),
            "1",
          )
        } else await expect(page.getByLabel("Analysis currency", { exact: true })).toHaveCount(0)
        await page.getByTestId(`${module}-insights-queue-${module === "crm" ? "open" : "draft"}`).click()
        await expect(page.getByTestId(`${module}-insights-queue-records`).getByRole("link", { name: /exact u64/ })).toHaveAttribute("href", new RegExp("9007199254740993"))
        await page.getByRole("button", { name: "Toggle synthetic long names", exact: true }).click()
        await expect(page.getByTestId(`${module}-insights-queue-records`)).toContainText("Synthetic international")
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
        await page.getByRole("button", { name: "Toggle synthetic long names", exact: true }).click()
        await page.getByRole("button", { name: "Synthetic existing create action", exact: true }).click()
        await expect(page.getByTestId("module-insights-fixture-action")).toContainText("Synthetic existing create opened")
        if (module === "sales") {
          await overview.getByText("More operational queues", { exact: true }).click()
          await expect(overview.getByRole("link", { name: "Credit holds", exact: true })).toHaveAttribute("href", "/sales?tab=ops&queue=credit_holds")
          await expect(overview.getByRole("link", { name: "Commissions accrued", exact: true })).toHaveAttribute("href", "/sales?tab=ops&queue=commissions_accrued")
        }
        for (const state of ["loading", "denied", "error", "partial"]) {
          await page.getByLabel("Synthetic source", { exact: true }).selectOption(state)
          await expect(overview.locator(".recharts-wrapper")).toHaveCount(0)
          await expect(overview.getByRole("button", { name: /Export/ })).toHaveCount(0)
          await expect(page.getByTestId(`${module}-insights-queue-records`)).toHaveCount(0)
          await expect(page.getByTestId(`${module}-insights-periodValue`)).not.toContainText("EUR")
        }
        await page.getByLabel("Synthetic source", { exact: true }).selectOption("ready")
        await page.getByRole("button", { name: "Synthetic dark theme", exact: true }).click()
        await page.getByRole("button", { name: "Synthetic Ocean palette", exact: true }).click()
        await expect(page.locator("html")).toHaveClass(/dark/)
        const gradient = await trend.locator(".recharts-area-area").first().evaluate((element) => {
          const fill = element.getAttribute("fill") ?? ""
          const id = fill.match(/^url\(#([a-zA-Z0-9_-]+)\)$/)?.[1]
          return { fill, valid: Boolean(id && document.getElementById(id)?.tagName.toLowerCase() === "lineargradient") }
        })
        expect(gradient.valid, `Area fill must resolve to its own gradient: ${gradient.fill}`).toBe(true)
        const ticks = await page.getByTestId(`${module}-insights-states`).locator(".recharts-xAxis .recharts-cartesian-axis-tick-value tspan").allTextContents()
        expect(ticks.length).toBeGreaterThan(0)
        expect(ticks.every((tick) => Number.isInteger(Number(tick)))).toBe(true)
        const stroke = await trend.locator(".recharts-area-curve").first().evaluate((element) => getComputedStyle(element).stroke)
        const tokenColor = await page.evaluate(() => { const probe = document.createElement("span"); probe.style.color = "hsl(var(--chart-1))"; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color })
        expect(stroke).toBe(tokenColor)
        expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
        await expect(page).toHaveURL((url) => url.searchParams.get("period") === "30d")
        await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
        await expect(page).toHaveURL((url) => url.searchParams.get("period") === "30d")
        if (module !== "reports") {
          await expect(page.getByLabel("Analysis currency", { exact: true })).toContainText("USD")
          await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("30")
          await expect(page.getByTestId(`${module}-insights-periodValue`)).toContainText("375.00 USD")
          await expect(overview).not.toContainText("Synthetic exact u64 record")
        } else await expect(page.getByTestId(`${module}-insights-periodValue`)).toContainText("1")
        await page.getByRole("button", { name: "Toggle synthetic currency access", exact: true }).click()
        if (module !== "reports") {
          await expect(overview.getByRole("button", { name: /Export/ })).toHaveCount(0)
          await expect(page.getByLabel("Analysis currency", { exact: true })).toBeVisible()
          await page.getByRole("button", { name: "Toggle synthetic currency access", exact: true }).click()
          await expect(trend.locator(".recharts-area").first()).toBeVisible()
        } else await expect(trend.locator(".recharts-area").first()).toBeVisible()
        await page.getByRole("link", { name: "Existing records workspace", exact: true }).click()
        await expect(page.getByText("Original record workspace remains available.")).toBeVisible()
        await expect(overview).toHaveCount(0)
      })
    })
  }
}


test("period is committed before a company-keyed remount in the same event", async ({ page }) => {
  await page.goto("/module-insights?retained=1#overview")
  await expect(page.getByTestId("module-insights-disclosure")).toHaveAttribute("data-hydrated", "true")
  await expect(page.getByTestId("period-at-company-remount")).toHaveText("all")
  await page.getByRole("button", { name: "Select period and immediately switch company", exact: true }).click()
  await expect(page.getByTestId("period-at-company-remount")).toHaveText("180d")
  await expect(page).toHaveURL(url => url.searchParams.get("period") === "180d" && url.searchParams.get("retained") === "1" && url.hash === "#overview")
  await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("180")
})

test("shared history period survives reload and follows browser back navigation", async ({ page }) => {
  await page.goto("/module-insights?retained=1#overview")
  await expect(page.getByTestId("module-insights-disclosure")).toHaveAttribute("data-hydrated", "true")
  await chooseSelectOptionByTriggerValue(page, page.getByLabel("Analysis period", { exact: true }), "30d")
  await expect(page).toHaveURL((url) => url.searchParams.get("period") === "30d" && url.searchParams.get("retained") === "1" && url.hash === "#overview")
  await page.reload()
  await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("30")
  await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
  await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("30")
  await page.evaluate(() => {
    const url = new URL(window.location.href)
    url.searchParams.set("period", "all")
    window.history.pushState(null, "", url)
  })
  await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("All history")
  await page.goBack()
  await expect(page).toHaveURL((url) => url.searchParams.get("period") === "30d")
  await expect(page.getByLabel("Analysis period", { exact: true })).toContainText("30")
})

test("empty CRM sources keep the dashboard available and recover when data returns", async ({ page }) => {
  const runtimeErrors: string[] = []
  page.on("pageerror", (error) => runtimeErrors.push(error.message))
  await page.goto("/module-insights")
  await expect(page.getByTestId("module-insights-disclosure")).toHaveAttribute("data-hydrated", "true")
  await page.getByLabel("Synthetic module", { exact: true }).selectOption("crm")
  await page.getByRole("button", { name: "Toggle synthetic empty sources", exact: true }).click()
  const currency = page.getByLabel("Analysis currency", { exact: true })
  await expect(currency).toContainText("Currency details unavailable")
  await expect(page.getByTestId("module-view-crm")).toBeVisible()
  await page.getByRole("button", { name: "Toggle synthetic empty sources", exact: true }).click()
  await expect(currency).toContainText("EUR")
  await expect(page.getByTestId("crm-insights-trend").locator(".recharts-area").first()).toBeVisible()
  expect(runtimeErrors).toEqual([])
})


for (const { width, mode } of [
  { width: 1024, mode: "full" },
  { width: 1280, mode: "side" },
  { width: 1440, mode: "side" },
]) {
  test(`uses the dashboard content width with the assistant in ${mode} mode at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    await page.goto("/module-insights?workspace=1")
    await expect(page.getByTestId("module-insights-disclosure")).toHaveAttribute("data-hydrated", "true")
    const dashboard = page.getByTestId("module-insights-sales")
    const trend = dashboard.getByTestId("sales-insights-trend")
    const breakdown = dashboard.getByTestId("sales-insights-states")
    await expect(trend.locator(".recharts-area")).toBeVisible()
    await expect(breakdown.locator(".recharts-bar")).toBeVisible()
    await page.getByRole("button", { name: "Toggle synthetic long names" }).click()
    const firstMetric = dashboard.getByTestId("sales-insights-currentValue")
    const firstQueue = dashboard.getByTestId("sales-insights-queue-draft")
    const gridColumns = (node: Element) => getComputedStyle(node.parentElement!).gridTemplateColumns.split(" ").length
    const expectLayout = async () => {
      const contentWidth = (await dashboard.boundingBox())!.width
      const rootRem = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))
      const rems = contentWidth / rootRem
      expect(await firstMetric.evaluate(gridColumns)).toBe(rems >= 64 ? 4 : rems >= 34 ? 2 : 1)
      expect(await trend.evaluate(gridColumns)).toBe(rems >= 60 ? 2 : 1)
      expect(await firstQueue.evaluate(gridColumns)).toBe(rems >= 48 ? 3 : rems >= 32 ? 2 : 1)
      expect(await dashboard.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
      return contentWidth
    }
    const closedWidth = await expectLayout()
    await page.getByRole("button", { name: "Open dashboard assistant" }).click()
    const assistant = page.getByTestId("erp-ai-chat-panel")
    await expect(assistant).toHaveAttribute("data-mode", mode)
    if (mode === "side") {
      // Docking collapses the sidebar, moving the dashboard across grid breakpoints.
      await page.locator('[data-slot="sidebar-container"]').evaluate(async (sidebar) => {
        await Promise.allSettled(sidebar.getAnimations().map((animation) => animation.finished))
      })
      expect(await expectLayout()).toBeLessThan(closedWidth)
    } else {
      await assistant.getByRole("button", { name: "Close", exact: true }).click()
      await expect(assistant).toBeHidden()
      expect(await expectLayout()).toBe(closedWidth)
    }
    await expect(trend.locator(".recharts-area")).toBeVisible()
    await expect(breakdown.locator(".recharts-bar")).toBeVisible()
  })
}
