import { expect, test, type Page } from "@playwright/test"

const manual = {
  id: 1, organizationId: 1, companyId: 1, paymentAccountId: 11, providerCode: "Mtn", mode: "Manual",
  environment: "Sandbox", countryCode: "RW", currencyCode: "RWF", targetEnvironment: "sandbox",
  displayName: "Shop MoMo", displayNumber: "+250788123456", identifierKind: "msisdn",
  accountHolderName: "Demo Shop", showOnInvoices: true, status: "Active", syncStatus: "Idle",
  isActive: true, lastError: null, credentialsConfigured: false, apiUserMasked: null,
  subscriptionKeyHint: null, webhookUrl: null,
}
const sandbox = { ...manual, id: 2, paymentAccountId: 12, mode: "DirectApi", currencyCode: "EUR", displayName: "Test wallet", credentialsConfigured: true }

async function open(page: Page, wallet: typeof manual, liveExecutionEnabled: boolean) {
  const saved: unknown[] = []
  await page.route("**/api/payments/mobile-money/capabilities?*", (route) =>
    route.fulfill({ json: { data: { providers: [{ stdbProviderCode: "Mtn", liveExecutionEnabled }] } } }))
  await page.route("**/api/payments/mobile-money/connections**", (route) => {
    if (route.request().method() !== "PUT") return route.fulfill({ json: { data: [wallet] } })
    saved.push({ path: new URL(route.request().url()).pathname, body: route.request().postDataJSON() })
    return route.fulfill({ json: { data: wallet } })
  })
  await page.goto("/momo-settings")
  await page.getByRole("button", { name: "Edit", exact: true }).click()
  return saved
}

async function chooseMode(page: Page, name: RegExp) {
  await page.getByRole("dialog").getByRole("combobox").click()
  await page.getByRole("option", { name }).click()
}

test("an RWF wallet cannot be switched to live while the server has it off", async ({ page }) => {
  await open(page, manual, false)
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("not switched on for this system yet")
  await dialog.getByRole("combobox").click()
  await expect(page.getByRole("option")).toHaveCount(1)
})

test("going live needs credentials, approval details and a confirmed sandbox test", async ({ page }, info) => {
  const saved = await open(page, manual, true)
  const dialog = page.getByRole("dialog")
  await chooseMode(page, /live/)
  await dialog.getByLabel(/Collections Primary Key/).fill("subscription")
  await dialog.getByLabel(/API User/).fill("user")
  await dialog.getByLabel(/API Key/).fill("key")
  await dialog.getByLabel(/MTN approval reference/).fill("MTN-2026-001")
  await dialog.getByLabel(/Approved by/).fill("Finance lead")
  await dialog.getByLabel(/sandbox test record/).fill("Drive/momo-sandbox")
  await dialog.getByRole("button", { name: "Save changes" }).click()
  await expect(dialog).toContainText("Test a sandbox payment before taking real payments")
  expect(saved).toEqual([])
  await page.screenshot({ path: info.outputPath("edit.png") })

  await dialog.getByRole("switch", { name: /sandbox payment was tested/ }).click()
  await dialog.getByRole("button", { name: "Save changes" }).click()
  await expect(dialog).toBeHidden()
  expect(saved).toEqual([{
    path: "/api/payments/mobile-money/connections/11",
    body: {
      companyId: 1, displayName: "Shop MoMo", accountHolderName: "Demo Shop", showOnInvoices: true,
      mode: "direct_api", environment: "live",
      credentials: { subscriptionKey: "subscription", apiUser: "user", apiKey: "key" },
      liveActivationEvidence: {
        approvalReference: "MTN-2026-001", approvedBy: "Finance lead",
        evidenceReference: "Drive/momo-sandbox", sandboxVerified: true,
      },
    },
  }])
})

test("a sandbox wallet stays in the sandbox and keeps its saved credentials", async ({ page }) => {
  const saved = await open(page, sandbox, true)
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByLabel(/API Key/)).toHaveValue("")
  await expect(dialog.getByLabel(/MTN approval reference/)).toHaveCount(0)
  await dialog.getByLabel("Wallet name").fill("Renamed")
  await dialog.getByRole("button", { name: "Save changes" }).click()
  await expect(dialog).toBeHidden()
  expect(saved).toEqual([{
    path: "/api/payments/mobile-money/connections/12",
    body: { companyId: 1, displayName: "Renamed", accountHolderName: "Demo Shop", showOnInvoices: true, mode: "direct_api", environment: "sandbox" },
  }])
})
