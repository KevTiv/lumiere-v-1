import { expect, test } from "@playwright/test"
import {
  defaultDeniedConsentActions,
  defaultPermittedConsentActions,
  symbolicExpenseFixture,
  syntheticActor,
  syntheticConsentNowUnix,
} from "./symbolic-expense-fixture"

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
  await page.getByRole("option", { name: "Account type", exact: true }).click()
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
  const initialHistory = page.waitForResponse(response => {
    const url = new URL(response.url())
    return response.ok() && response.request().method() === "GET"
      && url.pathname === "/api/reports/history" && url.searchParams.get("companyId") === "1"
  })
  // Private history is only available to an active company member.
  await page.goto("/reports-workspace?tab=owner-reports&syntheticSession=1")
  await initialHistory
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
      currency: { currencyId: 1, scale: 2, currencyCode: "EUR" },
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

  await page.goto(`/reports-workspace?tab=owner-reports&ownerReportKey=${key}&syntheticSession=1`, { waitUntil: "domcontentloaded" })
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

test("private monthly summary binds only on request, protects stale results and saves only on confirmation", async ({ page }, info) => {
  test.setTimeout(120_000)
  const fixture = symbolicExpenseFixture()
  const key = fixture.source.reportKey
  const path = "/reports-workspace?tab=owner-reports&ownerReportKey=" + key
  const historyId = "9007199254740995"
  const rerunId = "18446744073709551615"
  const receipts: string[] = []
  const calls: string[] = []
  let saved = false
  let response: "success" | "stale" | "denied" | "missing-receipt" = "success"
  let release: () => void = () => {}
  const delayed = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key, schemaVersion: 1, title: "Expense posting review", description: "Monthly expense review",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 31, manualOnly: true,
  }] } }))
  await page.route("**/api/reports/history?**", route => {
    const preferred = new URL(route.request().url()).searchParams.get("preferredReportId")
    if (preferred) receipts.push(preferred)
    return route.fulfill({ json: saved && preferred
      ? [{ idText: preferred, companyId: 1, reportKey: key, schemaVersion: 1, rendererVersion: "private_expense_review_v1", generatedAt: fixture.source.generatedAt }] : [] })
  })
  const historyCalls: string[] = []
  await page.route("**/api/reports/history/" + historyId + "/*", route => {
    const req = route.request()
    const action = req.url().endsWith("/rerun") ? "rerun" : "pdf"
    expect(req.method()).toBe(action === "rerun" ? "POST" : "GET")
    expect(req.postData()).toBeNull()
    historyCalls.push(action)
    return route.fulfill({ headers: action === "rerun" ? { "X-Lumiere-Owner-Report-Id": rerunId } : {},
      contentType: "application/pdf", body: "%PDF-1.4" })
  })
  await page.route("**/api/reports/" + key + "/symbolic/*", async route => {
    const req = route.request()
    const url = new URL(req.url())
    expect(url.search).toBe("")
    expect(req.method()).toBe("POST")
    expect(req.headers()["x-lumiere-expected-actor"]).toBe(fixture.source.generatedBy)
    expect(req.headers()["x-lumiere-organization-id"]).toBe("1")
    expect(req.postDataJSON()).toEqual({ companyId: 1, date: "2026-03-01", timezone: "Europe/Paris" })
    calls.push(url.pathname.endsWith("/pdf") ? "pdf" : "preview")
    if (url.pathname.endsWith("/pdf")) {
      if (response === "missing-receipt") return route.fulfill({ contentType: "application/pdf", body: "%PDF-1.4" })
      saved = true
      return route.fulfill({ headers: { "X-Lumiere-Owner-Report-Id": historyId }, contentType: "application/pdf", body: "%PDF-1.4" })
    }
    if (response === "denied") return route.fulfill({ status: 403, body: "private-error-marker" })
    if (response === "stale") await delayed
    return route.fulfill({ json: fixture })
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(path + "&syntheticSession=1", { waitUntil: "domcontentloaded" })
  const panel = page.getByRole("region", { name: "Private monthly expense summary" })
  await expect(panel.getByText("Example with fictional data")).toBeVisible({ timeout: 60_000 })
  const month = panel.getByLabel("Summary month")
  await month.fill("2026-03")
  await panel.getByLabel("Summary time zone").fill("Europe/Paris")
  expect(calls).toEqual([])
  await panel.getByRole("button", { name: "View private summary" }).click()
  await expect(panel.getByText(fixture.summary)).toBeVisible()
  await expect(panel.getByText(fixture.source.caveats[2]!)).toBeVisible()
  await expect(panel).not.toContainText("9007199254740993")
  expect(calls).toEqual(["preview"])
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await panel.screenshot({ path: info.outputPath("private-expenses-390.png") })
  await page.setViewportSize({ width: 1440, height: 900 })
  await panel.screenshot({ path: info.outputPath("private-expenses-1440.png") })
  const download = page.waitForEvent("download")
  await panel.getByRole("button", { name: "Save and download private PDF" }).click()
  expect((await download).suggestedFilename()).toBe("monthly_expense_review_v1.pdf")
  const reopen = page.getByRole("button", { name: "Download saved PDF" })
  await expect(reopen).toBeVisible()
  expect(calls).toEqual(["preview", "pdf"])
  expect(page.url()).not.toContain(historyId)
  expect(historyCalls).toEqual([])
  const savedDownload = page.waitForEvent("download")
  await reopen.click()
  await savedDownload
  expect(historyCalls).toEqual(["pdf"])
  const rerunDownload = page.waitForEvent("download")
  await page.getByRole("button", { name: "Rerun and save new PDF" }).click()
  await rerunDownload
  await expect.poll(() => receipts.at(-1)).toBe(rerunId)
  expect(historyCalls).toEqual(["pdf", "rerun"])
  expect(page.url()).not.toContain(rerunId)

  response = "stale"
  await panel.getByRole("button", { name: "Refresh summary" }).click()
  await expect.poll(() => calls.length).toBe(3)
  await month.fill("2026-04")
  release()
  await expect(panel.getByText(fixture.summary)).toHaveCount(0)
  await expect(panel.getByRole("button", { name: /PDF/ })).toHaveCount(0)
  await month.fill("2026-03")
  response = "denied"
  await panel.getByRole("button", { name: "View private summary" }).click()
  await expect(panel.getByRole("alert")).toContainText("current access")
  await expect(panel).not.toContainText("private-error-marker")
  await expect(panel).not.toContainText(fixture.summary)
  response = "success"
  await panel.getByRole("button", { name: "View private summary" }).click()
  await expect(panel.getByText(fixture.summary)).toBeVisible()
  response = "missing-receipt"
  await panel.getByRole("button", { name: "Save and download private PDF" }).click()
  await expect(panel.getByRole("alert")).toContainText("Check report history")
  await expect(panel.getByText(fixture.summary)).toHaveCount(0)
  expect(calls).toEqual(["preview", "pdf", "preview", "preview", "preview", "pdf"])
  response = "success"
  await panel.getByRole("button", { name: "View private summary" }).click()
  await expect(panel.getByText(fixture.summary)).toBeVisible()
  await page.evaluate(url => window.history.replaceState(null, "", url), path)
  await expect(panel.getByText(fixture.summary)).toHaveCount(0)
  await expect(panel.getByRole("button", { name: /private summary/ })).toHaveCount(0)
  await expect(reopen).toHaveCount(0)
})

test("private monthly summary reviews unbound layouts and runs only the exact confirmed offer", async ({ page }, info) => {
  test.setTimeout(120_000)
  const fixture = symbolicExpenseFixture()
  const key = fixture.source.reportKey
  const path = "/reports-workspace?tab=owner-reports&ownerReportKey=" + key
  const pending = {
    proposalId: "18446744073709551615", designDigest: "ab".repeat(32), clientId: "synthetic-client",
    status: "pending", blocks: ["receipts", "posting", "count_and_total"],
  }
  const offer = { requestId: "4ac51530-c4e8-47d2-8b5a-b2b9f1ee0900", nonce: "f3bc47b7-d117-4b79-ac1d-c252866e91ac" }
  const reportId = "9007199254740993"
  const calls: string[] = []
  let mode: "disabled" | "view" | "pending" | "accepted" = "disabled"
  let period = "2026-03"
  let confirms = 0

  await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key, schemaVersion: 1, title: "Expense posting review", description: "Monthly expense review",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 31, manualOnly: true,
  }] } }))
  await page.route("**/api/reports/history?**", route => {
    const saved = new URL(route.request().url()).searchParams.get("preferredReportId") === reportId
    return route.fulfill({ json: saved ? [{ idText: reportId, companyId: 1, reportKey: key, schemaVersion: 1,
      rendererVersion: "private_expense_review_v1", requiresConfirmation: true, generatedAt: fixture.source.generatedAt }] : [] })
  })
  await page.route("**/api/reports/" + key + "/symbolic/**", async route => {
    const req = route.request()
    const url = new URL(req.url())
    expect(url.search).toBe("")
    expect(req.method()).toBe("POST")
    expect(req.headers()["x-lumiere-expected-actor"]).toBe(fixture.source.generatedBy)
    expect(req.headers()["x-lumiere-organization-id"]).toBe("1")
    const action = url.pathname.split("/").at(-1)!
    calls.push(action)
    const reference = { companyId: 1, proposalId: pending.proposalId, designDigest: pending.designDigest }
    if (action === "list") {
      expect(req.postDataJSON()).toEqual({ companyId: 1 })
      if (mode === "disabled") return route.fulfill({ status: 404 })
      return route.fulfill({ json: { companyId: 1, canRun: mode !== "view",
        proposals: [{ ...pending, status: mode === "accepted" ? "accepted" : "pending" }] } })
    }
    if (action === "decline") {
      expect(req.postDataJSON()).toEqual(reference)
      return route.fulfill({ status: 204 })
    }
    if (action === "prepare") {
      expect(req.postDataJSON()).toEqual({ ...reference, date: period + "-01", timezone: "Europe/Paris" })
      return route.fulfill({ json: period === "2026-03"
        ? { ...offer, nonce: "4cfe7601-938e-42b0-93de-1d3de464401c" } : offer })
    }
    expect(action).toBe("confirm")
    expect(req.postDataJSON()).toEqual({ companyId: 1, ...offer })
    confirms++
    if (confirms === 1) return route.fulfill({ status: 503, body: "internal-error-marker" })
    return route.fulfill({ headers: { "X-Lumiere-Owner-Report-Id": reportId }, contentType: "application/pdf", body: "%PDF-1.4" })
  })

  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(path + "&syntheticSession=1", { waitUntil: "domcontentloaded" })
  const panel = page.getByRole("region", { name: "Private monthly expense summary" })
  const check = panel.getByRole("button", { name: "Review proposed layouts" })
  const open = panel.getByRole("button", { name: "Review layout 1" })
  const run = panel.getByRole("button", { name: "Confirm run and save PDF" })
  await expect(check).toBeVisible({ timeout: 60_000 })
  await panel.getByLabel("Summary month").fill(period)
  await panel.getByLabel("Summary time zone").fill("Europe/Paris")
  expect(calls).toEqual([])
  await check.click()
  await expect(panel.getByRole("status")).toContainText("layouts are unavailable")
  await expect(panel.getByRole("button", { name: "View private summary" })).toBeEnabled()

  mode = "view"
  await check.click()
  await open.click()
  await expect(panel.getByRole("listitem")).toHaveText(["Missing receipts", "Posting evidence", "Expense count and total"])
  await expect(panel.getByRole("button", { name: "Accept and review run" })).toHaveCount(0)
  await panel.getByRole("button", { name: "Decline layout" }).click()
  expect(calls).toEqual(["list", "list"])
  await panel.getByRole("button", { name: "Confirm decline" }).click()
  await expect(panel.getByRole("status").filter({ hasText: "Layout declined" })).toBeVisible()

  mode = "pending"
  await check.click()
  await open.click()
  await panel.getByRole("button", { name: "Accept and review run" }).click()
  await expect(run).toBeVisible()
  expect(confirms).toBe(0)
  period = "2026-04"
  await panel.getByLabel("Summary month").fill(period)
  await expect(run).toHaveCount(0)
  mode = "accepted"
  await check.click()
  await open.click()
  await expect(panel.getByRole("button", { name: "Decline layout" })).toHaveCount(0)
  await panel.getByRole("button", { name: "Review run" }).click()
  await expect(run).toBeVisible()
  await expect(panel).toContainText("Synthetic Alpha Ltd · 2026-04 · Europe/Paris")
  expect(await panel.evaluate(element => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
  await panel.screenshot({ path: info.outputPath("private-proposals-390.png") })
  await run.evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click() })
  await expect(panel.getByRole("alert")).toContainText("same request")
  await expect(panel).not.toContainText("internal-error-marker")
  expect(confirms).toBe(1)
  const download = page.waitForEvent("download")
  await panel.getByRole("button", { name: "Recover same request" }).click()
  await download
  await expect(panel.getByRole("status")).toContainText("Private report saved")
  await expect(page.getByRole("button", { name: "Download saved PDF" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Rerun and save new PDF" })).toHaveCount(0)
  expect(calls).toEqual(["list", "list", "decline", "list", "prepare", "list", "prepare", "confirm", "confirm"])
  await check.click()
  await open.click()
  await panel.getByRole("button", { name: "Review run" }).click()
  await expect(run).toBeVisible()
  await page.evaluate(url => window.history.replaceState(null, "", url), path)
  await expect(run).toHaveCount(0)
  await expect(panel).not.toContainText(pending.clientId)
  const state = await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage, history.state]))
  for (const privateValue of [pending.proposalId, pending.designDigest, pending.clientId, offer.requestId, offer.nonce, reportId]) {
    expect(state).not.toContain(privateValue)
  }
})

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
  test(`external client consent manages registration, tenant activation, grant, revocation, conflicts and scope changes at ${viewport.width}px`, async ({ page }, info) => {
    test.setTimeout(120_000)
    const key = "expense_posting_review_v1"
    const path = "/reports-workspace?tab=owner-reports&ownerReportKey=" + key
    const nowUnix = syntheticConsentNowUnix
    type MockGrant = {
      grantId: string
      endpointRevision: number
      revision: number
      expiresAtUnix: number
      revoked: boolean
      active: boolean
    }
    type MockEndpoint = {
      endpointRowId: string
      endpointId: string
      clientId: string
      issuer: string
      audience: string
      placementGeneration: number
      validUntilUnix: number
      zeroRetention: boolean
      enabled: boolean
      revision: number
      permittedActions: string[]
      deniedActions: string[]
      grant: MockGrant | null
    }
    const endpointsByCompany: Record<number, MockEndpoint[]> = { 1: [], 2: [] }
    let nextConflict = false
    let company2Status: 200 | 401 | 403 = 401
    const consentCalls: string[] = []

    await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
      key, schemaVersion: 1, title: "Expense posting review", description: "Monthly expense review",
      mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 31, manualOnly: true,
    }] } }))
    await page.route("**/api/reports/history?**", route => route.fulfill({ json: [] }))
    await page.route("**/api/reports/" + key + "/symbolic/consent/*", async route => {
      const req = route.request()
      const url = new URL(req.url())
      expect(url.search).toBe("")
      expect(req.method()).toBe("POST")
      expect(req.headers()["x-lumiere-expected-actor"]).toBe(syntheticActor)
      expect(req.headers()["x-lumiere-organization-id"]).toBe("1")
      const action = url.pathname.split("/").at(-1)!
      consentCalls.push(action)
      const body = req.postDataJSON() as Record<string, unknown>
      const companyId = Number(body.companyId)
      if (companyId === 2 && company2Status !== 200) {
        return route.fulfill({ status: company2Status, body: "private-auth-error" })
      }
      const list = endpointsByCompany[companyId] ?? []
      if (action === "list") {
        return route.fulfill({
          json: {
            organizationId: "1",
            companyId,
            actorIdentity: syntheticActor,
            nowUnix,
            canConfigureEndpoints: true,
            canManageTenantActivation: true,
            canManagePersonalGrant: true,
            endpoints: list.map(ep => ({
              ...ep,
              grant: ep.grant
                ? {
                    ...ep.grant,
                    active: !ep.grant.revoked && ep.enabled && ep.validUntilUnix > nowUnix &&
                      ep.grant.endpointRevision === ep.revision && ep.grant.expiresAtUnix > nowUnix,
                  }
                : null,
            })),
          },
        })
      }
      if (action === "endpoint") {
        const endpointId = String(body.endpointId)
        const existing = list.find(ep => ep.endpointId === endpointId)
        const expectedRevision = Number(body.expectedRevision)
        if ((existing?.revision ?? 0) !== expectedRevision) {
          return route.fulfill({ status: 409, body: "revision-conflict" })
        }
        const updated: MockEndpoint = {
          endpointRowId: existing?.endpointRowId ?? "9007199254740993",
          endpointId,
          clientId: String(body.clientId),
          issuer: String(body.issuer),
          audience: String(body.audience),
          placementGeneration: Number(body.placementGeneration),
          validUntilUnix: Number(body.validUntilUnix),
          zeroRetention: Boolean(body.zeroRetention),
          enabled: false,
          revision: expectedRevision + 1,
          permittedActions: [...defaultPermittedConsentActions],
          deniedActions: [...defaultDeniedConsentActions],
          grant: existing?.grant ?? null,
        }
        endpointsByCompany[companyId] = [...list.filter(ep => ep.endpointId !== endpointId), updated]
        return route.fulfill({ status: 204 })
      }
      if (action === "activation") {
        const endpointId = String(body.endpointId)
        const ep = list.find(item => item.endpointId === endpointId)
        if (!ep) return route.fulfill({ status: 404 })
        if (nextConflict) {
          nextConflict = false
          ep.revision += 1
          return route.fulfill({ status: 409, body: "stale-revision-marker" })
        }
        if (ep.revision !== Number(body.expectedRevision)) {
          return route.fulfill({ status: 409, body: "stale-revision-marker" })
        }
        ep.enabled = Boolean(body.enabled)
        ep.revision += 1
        return route.fulfill({ status: 204 })
      }
      if (action === "grant") {
        const endpointId = String(body.endpointId)
        const ep = list.find(item => item.endpointId === endpointId)
        if (!ep) return route.fulfill({ status: 404 })
        const expectedRevision = Number(body.expectedRevision)
        if ((ep.grant?.revision ?? 0) !== expectedRevision) {
          return route.fulfill({ status: 409, body: "grant-conflict" })
        }
        const revoke = Boolean(body.revoke)
        if (revoke) {
          if (!ep.grant) return route.fulfill({ status: 400 })
          ep.grant = { ...ep.grant, revision: expectedRevision + 1, revoked: true, active: false }
        } else {
          if (!ep.enabled || Number(body.endpointRevision) !== ep.revision) {
            return route.fulfill({ status: 409, body: "endpoint-revision-mismatch" })
          }
          const expiresAtUnix = Number(body.expiresAtUnix)
          expect(expiresAtUnix).toBeGreaterThan(nowUnix)
          expect(expiresAtUnix).toBeLessThanOrEqual(ep.validUntilUnix)
          expect(expiresAtUnix).toBeLessThanOrEqual(nowUnix + 30 * 86_400)
          ep.grant = {
            grantId: ep.grant?.grantId ?? "18446744073709551615",
            endpointRevision: ep.revision,
            revision: expectedRevision + 1,
            expiresAtUnix,
            revoked: false,
            active: true,
          }
        }
        return route.fulfill({ status: 204 })
      }
      return route.fulfill({ status: 404 })
    })

    await page.setViewportSize(viewport)
    await page.goto(path + "&syntheticSession=1", { waitUntil: "domcontentloaded" })
    const panel = page.getByRole("region", { name: "Private monthly expense summary" })
    const manageButton = panel.getByRole("button", { name: "Manage external client consent" })
    await expect(manageButton).toBeVisible({ timeout: 60_000 })
    await manageButton.click()

    const consentSection = panel.getByRole("region", { name: "External client consent" })
    await expect(consentSection).toContainText("No external client endpoints are registered for this company.")

    // 1. Platform Operator registers an endpoint
    await consentSection.getByRole("button", { name: "Register external endpoint" }).click()
    await consentSection.getByLabel("Endpoint ID").fill("claude-pilot-eu")
    await consentSection.getByLabel("Client ID").fill("client-symbolic-v1")
    await consentSection.getByLabel("OAuth Issuer (HTTPS)").fill("https://issuer.example.test")
    await consentSection.getByLabel("OAuth Audience (HTTPS)").fill("https://api.lumiere.example.test/mcp")
    await consentSection.getByLabel("Placement generation").fill("1")
    await consentSection.getByLabel("Valid until (UTC date)").fill("2026-07-01")
    await consentSection.getByRole("button", { name: "Save endpoint registration" }).click()

    const card = consentSection.getByRole("article", { name: "External client client-symbolic-v1" })
    await expect(card).toBeVisible()
    await expect(card).toContainText("claude-pilot-eu")
    await expect(card).toContainText("https://issuer.example.test")
    await expect(card).toContainText("https://api.lumiere.example.test/mcp")
    await expect(card).toContainText("Zero retention")
    await expect(card).toContainText("Tenant disabled")
    await expect(card).toContainText("Not granted")
    await expect(card).toContainText("Propose unbound expense layout only")
    await expect(card).toContainText("No ERP values")
    await expect(card).toContainText("No report execution")
    await expect(card).toContainText("No PDF bytes")
    await expect(card).toContainText("No internal identifiers")
    await expect(card.locator('time[datetime^="2026-07-01"]')).toBeVisible()

    // 2. Tenant Admin enables the endpoint with explicit confirmation
    await card.getByRole("button", { name: "Enable for tenant" }).click()
    await card.getByRole("button", { name: "Confirm enable for tenant" }).click()
    await expect(card).toContainText("Tenant enabled")

    // 3. Individual user grants bounded 14-day consent with explicit confirmation
    await card.getByRole("combobox", { name: "Grant duration for client-symbolic-v1" }).click()
    await page.getByRole("option", { name: "14 days" }).click()
    await card.getByRole("button", { name: "Grant consent" }).click()
    await card.getByRole("button", { name: "Confirm grant" }).click()
    await expect(card).toContainText("Active")
    await expect(card.locator("time")).toHaveCount(3) // validUntil + grant expiresAt + renewal preview

    // Check layout has no horizontal overflow on desktop and mobile
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    await panel.screenshot({ path: info.outputPath(`private-consent-${viewport.width}.png`) })

    // 4. Stale revision (409) triggers alert and reloads fresh revision
    nextConflict = true
    await card.getByRole("button", { name: "Disable for tenant" }).click()
    await card.getByRole("button", { name: "Confirm disable for tenant" }).click()
    await expect(consentSection.getByRole("alert")).toContainText("revision changed")
    await expect(consentSection).not.toContainText("stale-revision-marker")
    // Because the mock incremented endpoint revision, personal grant is now stale
    await expect(card).toContainText("Stale (endpoint updated)")

    // 5. Tenant Admin disables endpoint with refreshed revision
    await card.getByRole("button", { name: "Disable for tenant" }).click()
    await card.getByRole("button", { name: "Confirm disable for tenant" }).click()
    await expect(card).toContainText("Tenant disabled")

    // 6. Individual user explicitly revokes grant (works even while endpoint is disabled/stale)
    await card.getByRole("button", { name: "Revoke grant" }).click()
    await card.getByRole("button", { name: "Confirm revoke grant" }).click()
    await expect(card).toContainText("Revoked")
    await expect(card.getByRole("button", { name: "Revoke grant" })).toHaveCount(0)

    // 7. Company switching clears consent state immediately
    await page.getByRole("combobox").first().click()
    await page.getByRole("option", { name: "Synthetic Beta Corp" }).click()
    await expect(panel.getByRole("region", { name: "External client consent" })).toHaveCount(0)
    await expect(panel).not.toContainText("client-symbolic-v1")

    // 8. Stale session / unauthorized (401 then 403) denies cleanly without leaking server errors
    company2Status = 401
    await panel.getByRole("button", { name: "Manage external client consent" }).click()
    await expect(panel.getByRole("alert")).toContainText("current access")
    await expect(panel).not.toContainText("private-auth-error")
    company2Status = 403
    await panel.getByRole("button", { name: "Manage external client consent" }).click()
    await expect(panel.getByRole("alert")).toContainText("current access")
    await expect(panel).not.toContainText("private-auth-error")

    expect(consentCalls.slice(0, 6)).toEqual(["list", "endpoint", "list", "activation", "list", "grant"])
    const persisted = await page.evaluate(() => JSON.stringify([location.href, localStorage, sessionStorage, history.state]))
    for (const secret of ["client-symbolic-v1", "claude-pilot-eu", "9007199254740993", "18446744073709551615"]) {
      expect(persisted).not.toContain(secret)
    }
  })
}

test("company switching clears pending proposal confirmation on desktop without overflow", async ({ page }) => {
  test.setTimeout(120_000)
  const key = "expense_posting_review_v1"
  const pending = {
    proposalId: "18446744073709551615", designDigest: "ab".repeat(32), clientId: "synthetic-client",
    status: "pending", blocks: ["receipts", "posting", "count_and_total"],
  }
  const offer = { requestId: "4ac51530-c4e8-47d2-8b5a-b2b9f1ee0900", nonce: "f3bc47b7-d117-4b79-ac1d-c252866e91ac" }

  await page.route("**/api/reports/catalog", route => route.fulfill({ json: { catalogSchemaVersion: 1, reports: [{
    key, schemaVersion: 1, title: "Expense posting review", description: "Monthly expense review",
    mandatorySections: [], authoritativeSources: [], availability: "preview", maxWindowDays: 31, manualOnly: true,
  }] } }))
  await page.route("**/api/reports/history?**", route => route.fulfill({ json: [] }))
  await page.route("**/api/reports/" + key + "/symbolic/proposals/*", async route => {
    const action = new URL(route.request().url()).pathname.split("/").at(-1)!
    if (action === "list") return route.fulfill({ json: { companyId: 1, canRun: true, proposals: [pending] } })
    if (action === "prepare") return route.fulfill({ json: offer })
    return route.fulfill({ status: 403 })
  })

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.goto(`/reports-workspace?tab=owner-reports&ownerReportKey=${key}&syntheticSession=1`, { waitUntil: "domcontentloaded" })
  const panel = page.getByRole("region", { name: "Private monthly expense summary" })
  await expect(panel.getByRole("button", { name: "Review proposed layouts" })).toBeVisible({ timeout: 60_000 })
  await panel.getByLabel("Summary month").fill("2026-03")
  await panel.getByLabel("Summary time zone").fill("Europe/Paris")
  await panel.getByRole("button", { name: "Review proposed layouts" }).click()
  await panel.getByRole("button", { name: "Review layout 1" }).click()
  await panel.getByRole("button", { name: "Accept and review run" }).click()
  const confirmButton = panel.getByRole("button", { name: "Confirm run and save PDF" })
  await expect(confirmButton).toBeVisible()
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)

  // Switch company -> must immediately dispose of pending confirmation and client details
  await page.getByRole("combobox").first().click()
  await page.getByRole("option", { name: "Synthetic Beta Corp" }).click()
  await expect(confirmButton).toHaveCount(0)
  await expect(panel).not.toContainText("synthetic-client")
  await expect(panel).toContainText("Synthetic Beta Corp")
})
