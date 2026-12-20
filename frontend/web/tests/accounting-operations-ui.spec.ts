import { chooseSelectOptionByTriggerValue } from "./e2e/helpers-legacy"
import { expect, test, type Page, type Route } from "@playwright/test"
import { stdbBffCallUrl } from "../../packages/stdb/src/commands/stdb-http"

const unexpectedWrites = new WeakMap<Page, string[]>()
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
}
async function control(page: Page, value: string) {
  await page.evaluate((message) => {
    const channel = new BroadcastChannel("synthetic-alpha-operations-controls")
    channel.postMessage(message)
    channel.close()
  }, value)
}
const importCsv = "ref_,currency_id,debit,credit\nA,1,10,0\nA,1,0,10\nB,1,20,0\nB,1,0,20\nC,2,40,0\nC,2,0,40\n"

for (const width of [390, 1440]) {
  test.describe(`${width}px operational gaps with actual components`, () => {
    test.use({ viewport: { width, height: width < 768 ? 844 : 1000 }, hasTouch: width < 768 })
    test.beforeAll(async ({ request }) => {
      test.setTimeout(600_000)
      const response = await request.get("/operations", { timeout: 600_000 })
      expect(response.ok()).toBe(true)
    })
    test.beforeEach(async ({ page }, testInfo) => {
      const interactionBudget = testInfo.timeout
      const startupStartedAt = Date.now()
      // Route/chunk startup is separate from the unchanged interaction budget.
      testInfo.setTimeout(600_000)
      // Every API request ends at this test boundary. No request reaches an ERP server.
      const writes: string[] = []
      unexpectedWrites.set(page, writes)
      await page.route("**/api/**", (route) => {
        if (route.request().method() !== "GET") writes.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`)
        return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: [], imports: [], lines: [] }) })
      })
      await page.goto("/operations")
      await expect(page.getByTestId("operations-disclosure")).toHaveAttribute("data-hydrated", "true")
      await page.evaluate(async () => { await document.fonts.ready })
      await expect(page.locator("body")).toHaveCSS("font-family", /Geist/)
      testInfo.setTimeout(Date.now() - startupStartedAt + interactionBudget)
    })

    test.afterEach(async ({ page }) => {
      expect(unexpectedWrites.get(page), "Only the explicitly controlled synthetic allocation command may be invoked").toEqual([])
    })

    test("collections age filters retain separate currency totals and open the exact reviewed reminder", async ({ page }, testInfo) => {
      const collections = page.getByRole("region", { name: "Collections workspace" })
      await expect(collections.getByRole("listitem")).toHaveCount(3)
      await expect(collections).not.toContainText("OTHER COMPANY COLLECTION")
      await expect(collections).not.toContainText("OTHER ORGANIZATION COLLECTION")
      const totals = collections.getByLabel("Overdue balance by currency")
      await expect(totals).toContainText("EUR")
      await expect(totals).toContainText("USD")
      await chooseSelectOptionByTriggerValue(
        page,
        collections.getByRole("combobox", { name: "Days overdue" }),
        "61-90",
      )
      await expect(collections.getByRole("listitem")).toHaveCount(1)
      await expect(collections).toContainText("INV/USD/OLDER")
      await expect(totals).toContainText("USD")
      await expect(totals).not.toContainText("EUR")
      await chooseSelectOptionByTriggerValue(
        page,
        collections.getByRole("combobox", { name: "Days overdue" }),
        "1-30",
      )
      await expect(collections.getByRole("listitem")).toHaveCount(1)
      await expect(collections).toContainText("INV/EUR/RECENT")
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`collections-${width}.png`), fullPage: true })
      await collections.getByRole("button", { name: "Review reminder for INV/EUR/RECENT" }).click()
      const review = page.getByTestId("invoice-email-review")
      await expect(review.getByRole("heading", { name: "Review payment reminder" })).toBeVisible()
      await expect(review.getByLabel("Subject", { exact: true })).toHaveValue("Payment reminder: INV/EUR/RECENT")
      await expect(review.getByTestId("invoice-email-queue")).toBeDisabled()
      await review.getByTestId("invoice-email-recipient").fill("accountant@example.test")
      await review.getByRole("checkbox", { name: /I reviewed this recipient/ }).check()
      await expect(review.getByTestId("invoice-email-queue")).toBeEnabled()
      await review.getByLabel("Subject", { exact: true }).fill("Reviewed overdue invoice reminder")
      await expect(review.getByTestId("invoice-email-queue")).toBeDisabled()
      await review.getByRole("checkbox", { name: /I reviewed this recipient/ }).check()
      await review.getByTestId("invoice-email-queue").click()
      await expect(review.getByTestId("invoice-email-result")).toContainText("Email queue confirmed")
      await expect(page.getByTestId("operations-state")).toContainText("queued 9007199254740993:accountant@example.test")
      await expect(review.getByRole("button", { name: "Send reviewed email" })).toHaveCount(0)
      await noOverflow(page)
    })

    test("bill intake shows actionable source exceptions and suppresses canonical actions on read failure", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Bill intake", exact: true }).click()
      const intake = page.getByRole("region", { name: "Bill intake review" })
      await expect(intake).toContainText("2 draft bills to review")
      await expect(intake).not.toContainText("OTHER COMPANY BILL")
      const incomplete = intake.getByRole("listitem").filter({ hasText: "BILL/NEEDS/REVIEW" })
      await expect(incomplete).toContainText("Select supplier")
      await expect(incomplete).toContainText("Add bill lines")
      const canonical = intake.getByRole("listitem").filter({ hasText: "BILL/READY/DETAILS" })
      await expect(canonical).toContainText("2 journal lines")
      await canonical.getByRole("button", { name: "Review bill", exact: true }).click()
      await expect(page.getByTestId("operations-state")).toContainText("selected 802")
      await page.getByRole("button", { name: "Set source error", exact: true }).click()
      await expect(intake.getByRole("button", { name: "Review bill", exact: true })).toHaveCount(0)
      await expect(intake).not.toContainText("BILL/READY/DETAILS")
      await expect(intake).toContainText("Synthetic error source")
      await intake.getByRole("button", { name: "Retry", exact: true }).click()
      await expect(intake.getByRole("button", { name: "Review bill", exact: true })).toHaveCount(2)
      await page.getByRole("button", { name: "Set source denied", exact: true }).click()
      await expect(intake.getByRole("button", { name: "Review bill", exact: true })).toHaveCount(0)
      await expect(intake).not.toContainText("BILL/NEEDS/REVIEW")
      await page.getByRole("button", { name: "Restore source", exact: true }).click()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bill-intake-${width}.png`), fullPage: true })
    })

    test("CSV review totals cover rows beyond preview, require review and fence a company switch", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Import source", exact: true }).click()
      await page.getByRole("button", { name: "Open source import review", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Review accounting source import" })
      const input = dialog.getByLabel("CSV file", { exact: true })
      await input.setInputFiles({ name: "source-control.csv", mimeType: "text/csv", buffer: Buffer.from(importCsv) })
      const review = dialog.getByRole("region", { name: "Source control totals" })
      await expect(review).toContainText("all 6 source rows")
      await expect(review).toContainText("3 distinct document or journal references")
      await expect(review).toContainText("Currency ID 1")
      await expect(review).toContainText("Currency ID 2")
      await expect(review.locator("dd")).toHaveText(["30", "30", "40", "40"])
      const submit = dialog.getByRole("button", { name: "Import reviewed source", exact: true })
      await expect(submit).toBeDisabled()
      await review.getByRole("checkbox", { name: "I checked these source totals and references." }).check()
      await expect(submit).toBeEnabled()
      await control(page, "22")
      await expect(dialog.getByRole("alert")).toContainText("company or import target changed")
      await expect(submit).toBeDisabled()
      await expect(review).toHaveCount(0)
      await input.setInputFiles({ name: "company-22-source.csv", mimeType: "text/csv", buffer: Buffer.from(importCsv) })
      await expect(review).toBeVisible()
      await expect(submit).toBeDisabled()
      await review.getByRole("checkbox").check()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`import-review-${width}.png`), fullPage: true })
      await submit.click()
      await expect(page.getByTestId("operations-state")).toContainText("imports 1")
      await expect(dialog).toHaveCount(0)
    })

    test("bank exceptions preserve exact references and dispatch no settlement", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Bank recovery", exact: true }).click()
      await page.getByRole("button", { name: "Load partial bank payment", exact: true }).click()
      const desk = page.getByTestId("reconciliation-workbench")
      await desk.getByTestId("reconciliation-candidate-501").getByRole("checkbox").check()
      const partial = desk.getByRole("region", { name: "Bank amount is below the selected balance" })
      await expect(partial).toContainText("separate write-off in Payment Operations")
      await expect(partial).toContainText("The bank line stays unmatched")
      const document = partial.getByRole("link", { name: "Open INV/BANK/91 in a new tab" })
      await expect(document).toHaveAttribute("href", "/accounting/invoices/91")
      await expect(document).toHaveAttribute("target", "_blank")
      await expect(desk.getByTestId("reconciliation-confirm")).toBeDisabled()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bank-partial-${width}.png`), fullPage: true })

      await page.getByRole("button", { name: "Load FX bank line", exact: true }).click()
      const fx = desk.getByRole("region", { name: "FX review required" })
      await expect(fx).toContainText("Bank line #301")
      await expect(fx).toContainText("INV/BANK/91 (#91) · Item #501")
      await expect(fx).toContainText("USD")
      await expect(fx.getByRole("link")).toHaveCount(0)
      await expect(desk.getByTestId("reconciliation-confirm")).toHaveCount(0)
      await expect(page.getByTestId("operations-state")).toContainText("bank dispatches 0")
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bank-fx-${width}.png`), fullPage: true })
    })

    test("pending and unknown bank settlement retain the original request across workspace and company changes", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Bank recovery", exact: true }).click()
      const desk = page.getByTestId("reconciliation-workbench")
      await desk.getByTestId("reconciliation-candidate-501").getByRole("checkbox").check()
      await desk.getByRole("checkbox", { name: /I reviewed the statement/ }).check()
      await desk.getByTestId("reconciliation-confirm").click()
      await expect(desk.getByTestId("reconciliation-operation")).toContainText("Confirming the reviewed bank settlement")
      await page.getByRole("button", { name: "Collections", exact: true }).click()
      await expect(page.getByRole("region", { name: "Retained bank recovery" })).toBeVisible()
      await expect(page.getByTestId("operations-state")).toContainText("bank dispatches 1")
      await page.getByRole("button", { name: "Resolve pending bank as unknown", exact: true }).click()
      await expect(desk.getByTestId("reconciliation-operation")).toContainText("Previous action is unconfirmed")
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await expect(desk).toContainText("Company #11 · Statement #201 · Bank line #301")
      await expect(desk.getByRole("region", { name: "Eligible journal items" })).toHaveCount(0)
      await desk.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(page.getByTestId("operations-state")).toContainText("bank dispatches 1; bank checks 1")
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bank-recovery-${width}.png`), fullPage: true })
      await desk.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(page.getByTestId("operations-state")).toContainText("bank dispatches 1; bank checks 2")
      await expect(page.getByRole("region", { name: "Retained bank recovery" })).toHaveCount(0)
    })

    test("payment operations distinguish denied and failed reads from successful empty lists", async ({ page }, testInfo) => {
      const scope = { organizationId: "7", companyId: "11" }
      let phase: "seeded" | "unavailable" | "empty" = "seeded"
      const sources = [
        {
          path: "/api/query/payment-accounts?companyId=11",
          unavailableStatus: 503,
          body: { data: [{ ...scope, id: "1", name: "Synthetic EUR bank", active: true, archivedAt: null, currencyId: "1", providerCode: "Bank", accountJournalId: "5" }] },
          empty: { data: [] },
        },
        {
          path: "/api/query/payment-transactions?companyId=11",
          unavailableStatus: 503,
          body: { data: [{ ...scope, id: "301", paymentAccountId: "1", accountPaymentId: "1", partnerId: "601", partnerType: "Customer", status: "Posted", direction: "Inbound", currencyId: "1", settlementAmount: 100, externalReference: "SYNTHETIC-PAYMENT-301" }] },
          empty: { data: [] },
        },
        {
          path: "/api/accounting/bank-statement-imports/11",
          unavailableStatus: 403,
          body: { imports: [], lines: [] },
          empty: { imports: [], lines: [] },
        },
      ]
      for (const source of sources) {
        await page.route((url) => url.pathname + url.search === source.path, (route) => {
          if (route.request().method() !== "GET") return route.fallback()
          return route.fulfill({
            status: phase === "unavailable" ? source.unavailableStatus : 200,
            json: phase === "seeded" ? source.body : phase === "empty" ? source.empty : { error: "Synthetic read unavailable" },
          })
        })
      }
      const waitForRead = (source: typeof sources[number], status: number) => page.waitForResponse((response) => {
        const url = new URL(response.url())
        return response.request().method() === "GET" && url.pathname + url.search === source.path && response.status() === status
      })
      const refresh = (status: (source: typeof sources[number]) => number) => Promise.all([
        ...sources.map((source) => waitForRead(source, status(source))),
        control(page, "payment-sources-refresh"),
      ])

      const interactionBudget = testInfo.timeout
      const chunkStartedAt = Date.now()
      // Payment Operations is lazy-loaded after the main fixture hydrates.
      // Keep that cold chunk startup outside the read-state assertion budget.
      testInfo.setTimeout(interactionBudget + 90_000)
      await page.getByRole("button", { name: "Payment allocation", exact: true }).click()
      const panel = page.getByRole("region", { name: "Retained payment allocation" })
      await expect(panel.getByText("Payment accounts", { exact: true })).toBeVisible({ timeout: 90_000 })
      testInfo.setTimeout(interactionBudget + Date.now() - chunkStartedAt)
      // Exercise the HTTP decoders even when the fixture already populated the cache.
      await refresh(() => 200)
      await expect(panel.getByText("Synthetic EUR bank", { exact: true })).toBeVisible()
      await expect(panel.getByTestId("payment-operation-301")).toBeVisible()

      phase = "unavailable"
      await refresh((source) => source.unavailableStatus)

      const accounts = panel.locator('[data-slot="card"]').filter({ hasText: "Payment accounts" })
      const imports = panel.locator('[data-slot="card"]').filter({ hasText: "Bank statement imports" })
      const transactions = panel.locator('[data-slot="card"]').filter({ hasText: "Transactions & reconciliation" })
      await expect(accounts.getByRole("alert")).toContainText("Records could not be loaded")
      await expect(transactions.getByRole("alert")).toContainText("Records could not be loaded")
      await expect(imports.getByRole("status")).toContainText("You do not have access")
      await expect(panel.getByText(/^No (payment accounts|statement imports|payment transactions)$/)).toHaveCount(0)
      await expect(panel.getByRole("button", { name: "Add account", exact: true })).toHaveCount(0)
      await expect(panel.getByRole("button", { name: "Import CSV", exact: true })).toHaveCount(0)
      await expect(panel.getByRole("button", { name: "Record payment", exact: true })).toBeDisabled()

      await expect(panel.getByText("Synthetic EUR bank", { exact: true })).toHaveCount(0)
      await expect(panel.getByTestId("payment-operation-301")).toHaveCount(0)

      phase = "empty"
      await Promise.all([
        waitForRead(sources[0], 200),
        accounts.getByRole("button", { name: "Retry", exact: true }).click(),
      ])
      await Promise.all([
        waitForRead(sources[1], 200),
        transactions.getByRole("button", { name: "Retry", exact: true }).click(),
      ])
      await expect(accounts.getByText("No payment accounts", { exact: true })).toBeVisible()
      await expect(transactions.getByText("No payment transactions", { exact: true })).toBeVisible()
      await refresh(() => 200)
      await expect(imports.getByText("No statement imports", { exact: true })).toBeVisible()
    })

    test("actual payment allocation retains its pending request and exact retry after a lost synthetic response", async ({ page }, testInfo) => {
      const requests: unknown[] = []
      let pendingRoute: Route | undefined
      await page.route(`**${stdbBffCallUrl("allocate_payment_transaction")}`, async (route) => {
        requests.push(route.request().postDataJSON())
        if (requests.length === 1) pendingRoute = route
        else await route.fulfill({ status: 200, contentType: "application/json", body: "{}" })
      })
      await page.getByRole("button", { name: "Payment allocation", exact: true }).click()
      await expect(page.getByTestId("payment-allocation-balance-301")).toContainText("40.00 allocated · 60.00 remaining")
      await page.getByRole("button", { name: "Allocate", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Allocate payment", exact: true })
      await dialog.getByRole("combobox", { name: /Invoice or bill line/ }).click()
      await page.getByRole("option", { name: /Customer invoice INV\/BANK\/91/ }).click()
      await dialog.getByRole("textbox", { name: /Allocation amount/ }).fill("20")
      await dialog.getByRole("button", { name: "Allocate payment", exact: true }).click()
      await expect.poll(() => requests.length).toBe(1)
      await expect(page.getByTestId("operations-state")).toContainText("payment lock true")
      await control(page, "collections")
      // The open modal hides siblings from accessible-name queries; verify its
      // original parent remains rendered and the reviewed dialog remains intact.
      await expect(page.locator('section[aria-label="Retained payment allocation"]')).toBeVisible()
      await expect(dialog).toBeVisible()
      await expect(dialog.getByRole("textbox", { name: /Allocation amount/ })).toHaveValue("20.00")
      await pendingRoute!.fulfill({ status: 504, contentType: "application/json", body: JSON.stringify({ error: "Synthetic allocation response lost" }) })
      await expect(dialog).toContainText("Synthetic allocation response lost")
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click()
      await page.getByRole("alertdialog", { name: "Discard changes?", exact: true }).getByRole("button", { name: "Discard", exact: true }).click()
      await expect(dialog).toHaveCount(0)
      const retained = page.getByRole("region", { name: "Retained payment allocation" })
      await expect(retained).toContainText("allocation response is unresolved")
      await expect(page.getByTestId("operations-state")).toContainText("payment lock true")
      await control(page, "22")
      await expect(retained.getByRole("button", { name: "Retry original allocation", exact: true })).toBeDisabled()
      expect(requests).toHaveLength(1)
      await control(page, "11")
      await expect(retained.getByRole("button", { name: "Retry original allocation", exact: true })).toBeEnabled()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`payment-recovery-${width}.png`), fullPage: true })
      await retained.getByRole("button", { name: "Retry original allocation", exact: true }).click()
      await expect.poll(() => requests.length).toBe(2)
      expect(requests[1]).toEqual(requests[0])
      await expect(page.getByRole("region", { name: "Retained payment allocation" })).toHaveCount(0)
    })

    test("bank lifecycle resubmission retains its immutable request across navigation, actor and company changes", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Bank approval recovery", exact: true }).click()
      const retained = page.getByRole("region", { name: "Retained bank lifecycle recovery" })
      const desk = retained.getByTestId("reconciliation-workbench")
      await expect(desk).toContainText("Check the saved settlement before continuing")
      await expect(desk.getByRole("button", { name: "Resubmit for approval", exact: true })).toHaveCount(0)
      await desk.getByRole("button", { name: "Check settlement status", exact: true }).click()
      await desk.getByRole("button", { name: "Resubmit for approval", exact: true }).click()
      const review = desk.getByRole("region", { name: "Review settlement recovery" })
      await review.getByRole("textbox", { name: "Reason for recovery", exact: true }).fill("Closed approval reviewed against current customer invoice")
      const confirm = review.getByRole("button", { name: "Confirm reviewed recovery", exact: true })
      await expect(confirm).toBeDisabled()
      await review.getByRole("checkbox", { name: /I reviewed the original payment, selected invoices/ }).check()
      await expect(confirm).toBeEnabled()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bank-lifecycle-resubmit-${width}.png`), fullPage: true })
      await confirm.click()
      await expect(desk).toContainText("Confirming the reviewed settlement recovery")
      await control(page, "collections")
      await expect(retained).toBeVisible()
      await retained.getByRole("button", { name: "Resolve recovery as unknown", exact: true }).click()
      await expect(desk).toContainText("Synthetic recovery response lost")
      await control(page, "actor-2")
      await expect(desk.getByRole("button", { name: "Retry original recovery", exact: true })).toBeDisabled()
      await expect(desk.getByRole("button", { name: "Check original action", exact: true })).toBeDisabled()
      await control(page, "actor-1")
      await control(page, "22")
      await expect(desk.getByRole("button", { name: "Retry original recovery", exact: true })).toBeDisabled()
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("Recovery dispatches 1")
      await control(page, "11")
      await desk.getByRole("button", { name: "Retry original recovery", exact: true }).click()
      await expect(desk).toContainText("Payment awaiting approval or settlement completion")
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("Recovery dispatches 2")
      await expect(desk.getByRole("button", { name: "Complete approved settlement", exact: true })).toHaveCount(0)
      await expect(retained).toBeVisible()
      await noOverflow(page)
    })

    test("bank lifecycle reversal resumes its saved approval and requires canonical compensation proof", async ({ page }, testInfo) => {
      await page.getByRole("button", { name: "Load posted bank lifecycle", exact: true }).click()
      const retained = page.getByRole("region", { name: "Retained bank lifecycle recovery" })
      const desk = retained.getByTestId("reconciliation-workbench")
      await expect(desk).toContainText("Check the saved settlement before continuing")
      await expect(desk.getByRole("button", { name: "Reverse settlement", exact: true })).toHaveCount(0)
      await desk.getByRole("button", { name: "Check settlement status", exact: true }).click()
      await desk.getByRole("button", { name: "Reverse settlement", exact: true }).click()
      const review = desk.getByRole("region", { name: "Review settlement recovery" })
      await review.getByRole("textbox", { name: "Reason for recovery", exact: true }).fill("Wrong bank receipt reviewed for compensating entry")
      await review.getByLabel("Reversal date", { exact: true }).fill("2026-10-18")
      const confirm = review.getByRole("button", { name: "Confirm reviewed recovery", exact: true })
      await expect(confirm).toBeDisabled()
      await review.getByRole("checkbox", { name: /I reviewed the original payment, selected invoices/ }).check()
      await noOverflow(page)
      await page.screenshot({ path: testInfo.outputPath(`bank-lifecycle-reversal-${width}.png`), fullPage: true })
      await confirm.click()
      await expect(desk).toContainText("Settlement reversal awaiting approval")
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("Recovery dispatches 1")
      await retained.getByRole("button", { name: "Reload saved bank review", exact: true }).click()
      await expect(desk).toContainText("Check the saved settlement before continuing")
      await desk.getByRole("button", { name: "Check settlement status", exact: true }).click()
      await expect(desk.getByRole("button", { name: "Complete approved reversal", exact: true })).toHaveCount(0)
      await retained.getByRole("button", { name: "Hide reversal journal proof", exact: true }).click()
      await retained.getByRole("button", { name: "Approve synthetic reversal", exact: true }).click()
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("Recovery dispatches 1")
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("bank matched false")
      await desk.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(desk).toContainText("Previous action is unconfirmed")
      await expect(desk).not.toContainText("Settlement reversal confirmed")
      await expect(desk.getByRole("button", { name: "Retry original recovery", exact: true })).toHaveCount(0)
      await retained.getByRole("button", { name: "Restore reversal journal proof", exact: true }).click()
      await desk.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(desk).toContainText("Settlement reversal confirmed")
      await expect(desk).toContainText("statement is open with an unmatched bank line")
      await expect(retained.getByTestId("bank-lifecycle-state")).toContainText("Recovery dispatches 1")
      await noOverflow(page)
    })

  })
}
