import { expect, test } from "@playwright/test"

for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
  test.describe(`Reports journey at ${viewport.width}px`, () => {
    test.use({ viewport })
    test.setTimeout(120_000)
    test("generate, retain rejected entries, reopen exact output, reload and return", async ({ page }, info) => {
      const requests: string[] = []
      const errors: string[] = []
      page.on("request", (request) => { if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url()) })
      page.on("pageerror", (error) => errors.push(error.message))
      await page.goto("/reports-workspace?before=1", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await page.screenshot({ path: info.outputPath(`before-${viewport.width}.png`), fullPage: true })
      await page.goto("/reports-workspace", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await expect(page.getByTestId("report-start")).toBeVisible()
      await page.screenshot({ path: info.outputPath(`after-${viewport.width}.png`), fullPage: true })
      await page.getByRole("button", { name: "Reject synthetic save", exact: true }).click()
      await page.getByRole("button", { name: "Profit & loss", exact: true }).click()
      const form = page.getByTestId("form-modal-new-financial-report")
      await expect(form.getByRole("combobox", { name: /Report type/ })).toContainText("Profit & loss")
      await form.getByRole("textbox", { name: /Report Name/ }).fill("Synthetic October P&L")
      await form.getByRole("textbox", { name: /From Date/ }).fill("2026-10-01")
      await form.getByRole("textbox", { name: /To Date/ }).fill("2026-10-31")
      await form.getByRole("button", { name: "Generate report", exact: true }).click()
      await expect(form.getByRole("alert")).toContainText("Synthetic generation rejected")
      await expect(form.getByRole("textbox", { name: /Report Name/ })).toHaveValue("Synthetic October P&L")
      await expect(form.getByRole("textbox", { name: /From Date/ })).toHaveValue(/Oct 1, 2026|2026-10-01/)
      await form.getByRole("button", { name: "Generate report", exact: true }).click()
      await expect(page).toHaveURL(/report=9007199254740995/)
      await expect(page.getByTestId("report-result")).toContainText("Synthetic October P&L")
      await expect(page.getByTestId("report-result")).toContainText("Posted entries only")
      await page.reload({ waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await expect(page.getByTestId("synthetic-report-output")).toContainText("Synthetic October P&L")
      await page.getByRole("button", { name: "Export CSV", exact: true }).click()
      await expect(page.getByRole("status").filter({ hasText: "Synthetic CSV requested" })).toBeVisible()
      await page.getByRole("button", { name: "Back to saved reports", exact: true }).click()
      await page.getByRole("button", { name: "October trial balance", exact: true }).click()
      await expect(page).toHaveURL(/report=9007199254740993/)
      await expect(page.getByTestId("report-result")).toContainText("Previous period")
      await page.screenshot({ path: info.outputPath(`result-${viewport.width}.png`), fullPage: true })
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
      expect(requests).toEqual([])
      expect(errors).toEqual([])
    })

    test("missing, loading and denied reports never show a substitute output", async ({ page }) => {
      await page.goto("/reports-workspace?tab=reports&report=999", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await expect(page.getByTestId("report-result")).toContainText("unavailable in the selected company or period")
      await expect(page.getByTestId("synthetic-report-output")).toHaveCount(0)
      await page.goto("/reports-workspace?tab=reports&report=9007199254740993", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await page.getByRole("button", { name: "Fail synthetic source", exact: true }).click()
      await expect(page.getByTestId("report-result").getByRole("alert")).toContainText("Records could not be loaded")
      await expect(page.getByTestId("synthetic-report-output")).toHaveCount(0)
      await page.getByRole("button", { name: "Retry", exact: true }).click()
      await expect(page.getByTestId("synthetic-report-output")).toBeVisible()
      await page.getByRole("button", { name: "Load synthetic source", exact: true }).click()
      await expect(page.getByTestId("synthetic-report-output")).toHaveCount(0)
      await page.getByRole("button", { name: "Deny synthetic source", exact: true }).click()
      await expect(page.getByTestId("report-result")).toContainText("do not have access")
      await expect(page.getByRole("button", { name: "Export CSV", exact: true })).toHaveCount(0)
    })

    test("period-launched catalog offers only its locked report type and readers cannot generate", async ({ page }) => {
      await page.goto("/reports-workspace?locked=1", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await expect(page.getByRole("button", { name: "Trial balance", exact: true })).toBeVisible()
      await expect(page.getByRole("heading", { name: "Profit & loss", exact: true })).toHaveCount(0)
      await page.goto("/reports-workspace?readOnly=1", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      await expect(page.getByRole("button", { name: "Generate report", exact: true })).toHaveCount(0)
      await expect(page.getByTestId("report-start")).toContainText("review saved reports")
    })
  })
}


test("pivot amounts render in both modes and disappear when balances cannot be verified", async ({ page }) => {
  test.setTimeout(120_000)
  await page.route("**/api/query/saved-reports?**", (route) => route.fulfill({ status: 503, json: { error: "Synthetic definitions unavailable" } }))
  await page.goto("/reports-workspace?tab=pivot-explorer")
  await expect(page.getByTestId("pivot-saved-select")).toBeDisabled()
  await expect(page.getByRole("alert").filter({ hasText: "Records could not be loaded" })).toBeVisible()
  await page.getByRole("combobox", { name: "Source financial report" }).click()
  await page.getByRole("option", { name: "October trial balance" }).click()
  await expect(page.getByRole("cell", { name: "125", exact: true })).toBeVisible()
  await page.getByRole("combobox", { name: "Column dimension" }).click()
  await page.getByRole("option", { name: "accountType", exact: true }).click()
  await expect(page.getByRole("columnheader", { name: "Expense", exact: true })).toBeVisible()
  await expect(page.getByRole("cell", { name: "125", exact: true })).toBeVisible()
  const exportButton = page.getByRole("button", { name: "Export XLSX", exact: true })
  await expect(exportButton).toBeEnabled()
  await page.getByRole("button", { name: "Fail pivot balances", exact: true }).click()
  await expect(page.getByRole("cell", { name: "125", exact: true })).toHaveCount(0)
  await expect(exportButton).toBeDisabled()
})

test("owner report scheduling previews the server-calculated delivery and submits its timing", async ({ page }) => {
  test.setTimeout(120_000)
  const firstDelivery = "2026-11-16T08:00:00Z"
  let previewOK = false
  await page.route("**/api/reports/catalog", (route) => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key: "daily_business_summary_v1", schemaVersion: 1, title: "Daily summary", description: "Synthetic",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 1,
  }] } }))
  await page.route("**/api/reports/history?**", (route) => route.fulfill({ json: [] }))
  await page.route("**/api/reports/schedules/recipients", (route) => route.fulfill({ json: [{ userIdentity: "test-recipient" }] }))
  await page.route("**/api/reports/schedules?**", (route) => route.fulfill({ json: { schedules: [], runs: [] } }))
  await page.route("**/api/reports/schedules/preview?**", (route) => route.fulfill({
    status: previewOK ? 200 : 503,
    json: previewOK ? { nextRun: firstDelivery } : { error: "Synthetic preview failure" },
  }))
  await page.route("**/api/reports/schedules", (route) => route.fulfill({ status: 201 }))
  await page.goto("/reports-workspace?tab=owner-reports")
  const create = page.getByRole("button", { name: "Create schedule", exact: true })
  await expect(create).toBeDisabled()
  await expect(page.getByRole("alert").filter({ hasText: "Could not preview the first delivery" })).toBeVisible()
  previewOK = true
  await page.getByRole("button", { name: "Retry", exact: true }).click()
  await expect(page.locator(`time[datetime="${firstDelivery}"]`)).toBeVisible()
  await page.getByRole("spinbutton", { name: "Hour", exact: true }).fill("14")
  const requestPromise = page.waitForRequest((request) => request.method() === "POST" && request.url().endsWith("/api/reports/schedules"))
  await create.click()
  const request = await requestPromise
  expect(request.postDataJSON()).toMatchObject({ hour: 14, minute: 0, frequency: "daily", companyId: 1 })
  expect(request.postDataJSON()).not.toHaveProperty("nextRun")
})

test("a lost Run now response reads report history without replaying the POST", async ({ page }) => {
  test.setTimeout(120_000)
  const reportKey = "daily_business_summary_v1"
  const reportId = "9007199254740995"
  let posts = 0
  let published = false
  let readbacks = 0
  await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key: reportKey, schemaVersion: 1, title: "Daily summary", description: "Synthetic",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 1,
  }] } }))
  await page.route("**/api/reports/schedules/recipients", route => route.fulfill({ json: [] }))
  await page.route("**/api/reports/schedules/preview?**", route => route.fulfill({ json: { nextRun: "2026-11-16T08:00:00Z" } }))
  await page.route("**/api/reports/schedules?**", route => route.fulfill({ json: {
    schedules: [{ id: 8, ownerReportKey: reportKey, frequency: "daily", hour: 8, minute: 0, isActive: true }],
    runs: [],
  } }))
  await page.route("**/api/reports/history?**", route => {
    if (posts > 0) readbacks += 1
    return route.fulfill({ json: published ? [{
      id: Number(reportId), idText: reportId, reportKey, schemaVersion: 1, generatedAt: "2026-10-05",
    }] : [] })
  })
  await page.route("**/api/reports/schedules/8/run", async route => {
    expect(route.request().method()).toBe("POST")
    posts += 1
    // The test transport loses the response after accepting the request.
    await route.abort()
  })
  await page.goto("/reports-workspace?tab=owner-reports")
  const run = page.getByRole("button", { name: "Run now", exact: true })
  await run.click()
  await expect(page.getByRole("alert").filter({ hasText: "Check Generated report history before running it again" })).toBeVisible()
  await expect.poll(() => readbacks).toBeGreaterThan(0)
  published = true
  await page.getByRole("button", { name: "Refresh history", exact: true }).click()
  const exactPdf = page.locator(`a[href="/api/reports/history/${reportId}/pdf"]`)
  await expect(exactPdf).toHaveCount(1)
  await expect(exactPdf).toBeVisible()
  expect(posts).toBe(1)
})

test("expense posting review opens exact evidence and reruns the saved period only on request", async ({ page }) => {
  test.setTimeout(120_000)
  const key = "expense_posting_review_v1"
  const total = { minorUnits: 1200, scale: 2 }
  let reruns = 0
  const firstId = "9007199254740995"
  const rerunId = "18446744073709551615"
  await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key, schemaVersion: 1, title: "Expense posting review", description: "Monthly expense review",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 31, manualOnly: true,
  }] } }))
  await page.route("**/api/reports/schedules/**", route => route.fulfill({ json: [] }))
  await page.route("**/api/reports/schedules?**", route => route.fulfill({ json: { schedules: [], runs: [] } }))
  await page.route("**/api/reports/history?**", route => {
    const pinned = new URL(route.request().url()).searchParams.get("preferredReportId")
    const rows = pinned === rerunId && reruns > 0 ? [rerunId, firstId] : [firstId]
    return route.fulfill({ json: rows.map(idText => ({
      id: Number(idText), idText, reportKey: key, schemaVersion: 1, generatedAt: "2026-10-05",
    })) })
  })
  await page.route(`**/api/reports/${key}/preview`, route => {
    const { companyId, date, timezone } = route.request().postDataJSON()
    return route.fulfill({ json: {
      reportKey: key, schemaVersion: 1, scope: { companyId, organizationId: 1, localDate: date.slice(0, 7) + "-01", timezone },
      report: { expenseCount: 1, total, states: [{ state: "posted", count: 1, total }], missingReceiptCount: 1,
        holdCount: 0, postedEvidenceCount: 1, missingPostingCount: 0, excludedOtherCurrencyCount: 0,
        evidence: [{ expenseId: "9007199254740993", sheetId: "4", postedMoveId: "5", state: "posted", missingReceipt: true, onHold: false }],
        evidenceOmittedCount: 0 },
      sourceWatermark: { cutoffLabel: date, windowStartUtc: date, windowEndUtc: date }, caveats: [], watermark: "Synthetic evidence",
    } })
  })
  await page.route(`**/api/reports/history/${firstId}/rerun`, route => {
    expect(route.request().method()).toBe("POST")
    expect(route.request().postData()).toBeNull()
    reruns++
    return route.fulfill({ contentType: "application/pdf", headers: { "X-Lumiere-Owner-Report-Id": rerunId }, body: "%PDF-1.4" })
  })

  await page.goto(`/reports-workspace?tab=owner-reports&ownerReportKey=${key}`, { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
  await expect(page.getByRole("button", { name: "Create schedule" })).toHaveCount(0)
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await expect(page.getByRole("link", { name: "9007199254740993" })).toHaveAttribute("href", "/expenses?tab=expenses&filter=id%3A9007199254740993&companyId=1")
  await expect(page.getByRole("link", { name: "5", exact: true })).toHaveAttribute("href", "/accounting?tab=journal-entries&filter=id%3A5&companyId=1")
  await expect(page.getByRole("button", { name: "XLSX" })).toHaveCount(0)
  await expect(page.locator(`a[href="/api/reports/history/${firstId}/pdf"]`)).toBeVisible()
  expect(reruns).toBe(0)
  await page.getByRole("button", { name: "Rerun for the same period" }).click()
  await expect(page.locator(`a[href="/api/reports/history/${rerunId}/pdf"]`)).toBeVisible()
  expect(new URL(page.url()).searchParams.get("ownerReportId")).toBe(rerunId)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("reports-fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
  await expect(page.locator(`a[href="/api/reports/history/${rerunId}/pdf"]`)).toBeVisible()
  expect(reruns).toBe(1)
})
