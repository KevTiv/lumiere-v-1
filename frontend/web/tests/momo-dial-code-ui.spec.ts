import { expect, test, type Page } from "@playwright/test"

const wallet = {
  id: 1, organizationId: 1, companyId: 1, paymentAccountId: 1, providerCode: "Mtn", mode: "Manual",
  environment: "Sandbox", countryCode: "RW", currencyCode: "RWF", targetEnvironment: "sandbox",
  displayName: "Shop MoMo", displayNumber: "123456", identifierKind: "merchant_code",
  accountHolderName: "Lumiere Shop Ltd", showOnInvoices: true, status: "Active", syncStatus: "Idle",
  isActive: true, lastError: null, credentialsConfigured: false, apiUserMasked: null,
  subscriptionKeyHint: null, webhookUrl: null,
}

async function open(page: Page, response: { status?: number; json: unknown }) {
  await page.route("**/api/payments/mobile-money/connections?*", (route) => route.fulfill(response))
  await page.goto("/momo-dial")
}

test("a manual wallet gives the customer a code and hands off to payment recording", async ({ page }) => {
  await open(page, { json: { data: [wallet, { ...wallet, id: 2, displayName: "Owner phone", identifierKind: "msisdn", displayNumber: "+250788123456" }] } })
  await expect(page.getByRole("region", { name: "Register", exact: true })).toContainText("*182*8*1*123456*3500#")
  await expect(page.getByRole("region", { name: "Airtel register" })).toBeEmpty()

  await page.getByRole("button", { name: "Open invoice code" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog.getByText("*182*8*1*123456*25000#")).toBeVisible()
  await expect(dialog).toContainText("Lumiere Shop Ltd")
  await dialog.getByLabel("Pay into").click()
  await page.getByRole("option", { name: /Owner phone/ }).click()
  await expect(dialog.getByText("*182*1*1*0788123456*25000#")).toBeVisible()
  await dialog.getByLabel("Amount (RWF)").fill("100.50")
  await expect(dialog.getByTestId("momo-dial-code")).toHaveCount(0)
  await expect(dialog).toContainText("Enter a whole amount")
  await dialog.getByRole("button", { name: "Record payment" }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByText("Payment form requested")).toBeVisible()
})

test("a supplier code follows the number typed and works without a wallet", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page, { json: { data: [] } })
  await page.getByRole("button", { name: "Open bill code" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText("MoMoPay code with 5 to 10 digits")
  await dialog.getByRole("textbox", { name: "MoMoPay code" }).fill("654321")
  await expect(dialog.getByText("*182*8*1*654321*25000#")).toBeVisible()
  await expect(dialog.getByRole("link", { name: "Open phone dialler" })).toHaveAttribute("href", "tel:*182*8*1*654321*25000%23")
  await dialog.getByLabel("Pay to").click()
  await page.getByRole("option", { name: "MTN phone number" }).click()
  await dialog.getByRole("textbox", { name: "MTN phone number" }).fill("0731234567")
  await expect(dialog).toContainText("starts with 078 or 079")
})

test("missing and unreadable wallets are explained", async ({ page }) => {
  await open(page, { json: { data: [] } })
  await page.getByRole("button", { name: "Open invoice code" }).click()
  await expect(page.getByRole("dialog")).toContainText("Add your number or MoMoPay code in Settings")
  await expect(page.getByRole("button", { name: "Record payment" })).toHaveCount(0)
  await page.unrouteAll()
  await open(page, { status: 403, json: { error: "denied" } })
  await page.getByRole("button", { name: "Open invoice code" }).click()
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Could not load your MoMo wallets")
})
