import { expect, test, type Page, type Request } from "@playwright/test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"

import {
  callReducerBff,
  chooseSelectOptionByValue,
  fillField,
  fetchFirstUomId,
  gotoModule,
  scalarQueryId,
  signIn,
  smokeName,
  submitForm,
} from "./helpers"
import { matchesOperationResponse } from "./operation-response"

const PERSONA_PASSWORD =
  process.env.E2E_FIRST_ORG_PERSONA_PASSWORD ?? "Password123$"

type Row = Record<string, unknown>

function tagged(value: unknown): string {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if ("tag" in value) return String((value as { tag?: unknown }).tag ?? "")
    const keys = Object.keys(value)
    if (keys.length === 1) {
      return keys[0]!.charAt(0).toUpperCase() + keys[0]!.slice(1)
    }
  }
  return ""
}

async function rows(page: Page, resource: string): Promise<Row[]> {
  const response = await page.request.get(`/api/query/${resource}`)
  if (!response.ok()) {
    throw new Error(`${resource} query failed: ${response.status()}`)
  }
  return ((await response.json()) as { data?: Row[] }).data ?? []
}

async function replay(page: Page, request: Request) {
  const url = new URL(request.url())
  return page.request.post(`${url.pathname}${url.search}`, {
    headers: { "Content-Type": "application/json" },
    data: request.postDataJSON(),
  })
}

async function closedSessionSnapshot(
  page: Page,
  sessionId: number,
  companyId: number,
) {
  const session = (await rows(page, "pos-sessions")).find(
    (row) => scalarQueryId(row.id) === sessionId,
  )
  if (!session) throw new Error(`POS session not found: ${sessionId}`)
  const configId = scalarQueryId(session.configId ?? session.config_id)
  if (configId == null) throw new Error("POS session has no config_id")

  const config = (await rows(page, "pos-configs")).find(
    (row) => scalarQueryId(row.id) === configId,
  )
  if (!config) throw new Error(`POS config not found: ${configId}`)

  return {
    id: sessionId,
    organizationId: scalarQueryId(
      session.organizationId ?? session.organization_id,
    ),
    configId,
    companyId: scalarQueryId(config.companyId ?? config.company_id),
    configOrganizationId: scalarQueryId(
      config.organizationId ?? config.organization_id,
    ),
    state: tagged(session.state),
    orderCount: Number(session.orderCount ?? session.order_count ?? 0),
    closingBalance: Number(
      session.cashRegisterBalanceEndReal ??
        session.cash_register_balance_end_real ??
        0,
    ),
    stopAt: session.stopAt ?? session.stop_at ?? null,
  }
}

test.describe(
  "COV-13 POS session order/payment → close",
  { tag: ["@p0", "@cov13"] },
  () => {
    test("closes the exact scoped session after a paid order and preserves it on stale/denied replay", async ({
      browser,
      page,
    }) => {
      test.setTimeout(240_000)
      await gotoModule(page, "/pos", "pos")

      const seedConfig = (await rows(page, "pos-configs")).find(
        (row) => row.name === "Front Desk Demo POS",
      )
      const companyId = scalarQueryId(seedConfig?.companyId ?? seedConfig?.company_id)
      const organizationId = scalarQueryId(seedConfig?.organizationId ?? seedConfig?.organization_id)
      const currencyId = scalarQueryId(seedConfig?.currencyId ?? seedConfig?.currency_id)
      const warehouseId = scalarQueryId(seedConfig?.warehouseId ?? seedConfig?.warehouse_id)
      const journalId = scalarQueryId(seedConfig?.journalId ?? seedConfig?.journal_id)
      if (companyId == null || organizationId == null || currencyId == null ||
          warehouseId == null || journalId == null) {
        throw new Error("seeded Front Desk Demo POS configuration fields are unavailable")
      }

      const [pricelists, paymentMethods] = await Promise.all([
        rows(page, "pricelists"),
        rows(page, "pos-payment-methods"),
      ])
      const pricelistId = scalarQueryId(pricelists.find((row) =>
        row.name === "Default Pricelist" && scalarQueryId(row.currencyId ?? row.currency_id) === currencyId,
      )?.id)
      const paymentMethod = paymentMethods.find((row) =>
        scalarQueryId(row.companyId ?? row.company_id) === companyId &&
        row.active === true &&
        tagged(row.paymentMethodType ?? row.payment_method_type) === "Cash",
      )
      const paymentMethodId = scalarQueryId(paymentMethod?.id)
      if (pricelistId == null || paymentMethodId == null || typeof paymentMethod?.name !== "string") {
        throw new Error("The seeded company requires a default pricelist and active cash payment method")
      }

      // Each attempt owns its register, so a failed assertion cannot leave the
      // next retry blocked by an open session on the shared demo config.
      const registerName = smokeName("COV-13 register")
      await page.getByTestId("pos-tab-admin").click()
      await page.getByRole("button", { name: "Create POS Config", exact: true }).click()
      await fillField(page, "name", registerName)
      await chooseSelectOptionByValue(page, "warehouseId", warehouseId)
      await chooseSelectOptionByValue(page, "journalId", journalId)
      await chooseSelectOptionByValue(page, "pricelistId", pricelistId)
      await chooseSelectOptionByValue(page, "paymentMethodId", paymentMethodId)
      await page.getByTestId("form-field-additionalMethodIds").click()
      await page.getByRole("option", { name: "Mobile Money", exact: true }).click()
      if (await page.getByRole("listbox").isVisible()) await page.keyboard.press("Escape")
      await submitForm(page, "pos-create-config")

      let configId: number | null = null
      await expect.poll(async () => {
        const saved = (await rows(page, "pos-configs")).find((row) =>
          row.name === registerName && scalarQueryId(row.companyId ?? row.company_id) === companyId,
        )
        configId = scalarQueryId(saved?.id)
        return configId
      }).not.toBeNull()
      if (configId == null) throw new Error("Test register was not saved")

      await page.getByRole("button", { name: "Open POS Session" }).click()
      await expect(page.getByTestId("form-modal-pos-open-session")).toBeVisible({
        timeout: 15_000,
      })
      await chooseSelectOptionByValue(page, "configId", configId)
      await fillField(page, "openingBalance", "100")
      await submitForm(page, "pos-open-session")

      let sessionId: number | null = null
      await expect
        .poll(async () => {
          const opened = (await rows(page, "pos-sessions")).find((row) => {
            const id = scalarQueryId(row.id)
            return (
              id != null &&
              scalarQueryId(row.configId ?? row.config_id) === configId &&
              tagged(row.state) === "Opened"
            )
          })
          sessionId = scalarQueryId(opened?.id)
          return sessionId
        })
        .not.toBeNull()
      if (sessionId == null) throw new Error("opened POS session not found")
      const openedSessionId = sessionId

      const amount = 49.99
      const productName = smokeName("COV-13 register product")
      const categoryId = scalarQueryId((await rows(page, "product-categories"))[0]?.id)
      if (categoryId == null) throw new Error("Missing POS product category")
      const uomId = await fetchFirstUomId(page)
      await callReducerBff(page, "create_product", [
        organizationId,
        stdbParamsToJson({
          name: productName,
          categId: categoryId,
          type: "consumable",
          uomId,
          uomPoId: uomId,
          standardPrice: 10,
          listPrice: amount,
          currencyId,
          availableInPos: true,
        }, "CreateProductParams"),
      ])

      await gotoModule(page, "/pos", "pos")
      await page.getByRole("combobox", { name: "Session", exact: true }).click()
      await page.getByTestId(`pos-register-session-${openedSessionId}`).click()
      await page.getByRole("button", { name: new RegExp(productName) }).click()
      await page.getByRole("button", { name: /^Charge/ }).click()
      const paymentDialog = page.getByRole("dialog")
      await paymentDialog.getByRole("button", { name: "Split payment", exact: true }).click()
      await paymentDialog.getByLabel(paymentMethod.name, { exact: true }).fill("30")
      await paymentDialog.getByLabel("Mobile Money", { exact: true }).fill("25")
      await expect(paymentDialog.getByRole("button", { name: "Record payment", exact: true })).toBeDisabled()
      await paymentDialog.getByRole("checkbox").check()
      // Commit the sale, then drop the response before the browser sees it.
      await page.route((url) => matchesOperationResponse({ url: () => url.href }, "create_pos_order"), async (route) => {
        const result = await route.fetch()
        expect(result.ok()).toBe(true)
        await route.abort("failed")
      }, { times: 1 })
      await paymentDialog.getByRole("button", { name: "Record payment", exact: true }).click()
      const checkReceipt = page.getByRole("button", { name: "Check receipt" })
      await expect(checkReceipt).toBeVisible()
      // Force the pending checkout to restore before the payment method names.
      const methods = Promise.withResolvers<void>()
      await page.route("**/api/query/pos-payment-methods*", async (route) => {
        await methods.promise
        await route.continue()
      })
      try {
        await page.reload({ waitUntil: "domcontentloaded" })
        await expect(page.getByTestId("module-view-pos")).toHaveAttribute("data-hydrated", "true")
        const sessionPicker = page.getByRole("combobox", { name: "Session", exact: true })
        const pendingOrders = page.locator(`a[href="/pos/sessions/${openedSessionId}?tab=orders"]`)
        // A single session restores automatically. Only choose when prompted.
        await expect(async () => {
          if (await sessionPicker.and(page.locator("[data-placeholder]:enabled")).isVisible()) {
            const option = page.getByTestId(`pos-register-session-${openedSessionId}`)
            if (!(await option.isVisible())) await sessionPicker.click({ timeout: 2_000 })
            await option.click({ timeout: 2_000 })
          }
          await expect(pendingOrders).toBeVisible({ timeout: 2_000 })
        }).toPass({ timeout: 30_000 })
        await expect(checkReceipt).toBeDisabled()
      } finally {
        methods.resolve()
      }
      await expect(checkReceipt).toBeEnabled()
      await checkReceipt.click()
      const receipt = page.getByRole("dialog", { name: "Receipt", exact: true })
      await expect(receipt).toContainText(/TICKET-/)
      await expect(receipt).toContainText("Mobile Money")
      await expect(receipt).toContainText(/5[.,]01/)
      await receipt.locator('[data-modal-region="footer"]').getByRole("button", { name: "Close", exact: true }).click()
      await expect(receipt).toBeHidden()

      await expect
        .poll(async () => {
          const session = (await rows(page, "pos-sessions")).find(
            (row) => scalarQueryId(row.id) === openedSessionId,
          )
          return Number(session?.orderCount ?? session?.order_count ?? 0)
        })
        .toBeGreaterThanOrEqual(1)

      await gotoModule(page, "/pos", "pos")
      await page.getByTestId("pos-tab-admin").click()
      await page.getByTestId(`pos-session-link-${openedSessionId}`).click()
      await page.getByTestId("pos-session-close").click()
      await expect(page.getByTestId("form-modal-pos-close-session-page")).toBeVisible({
        timeout: 15_000,
      })
      await fillField(page, "closingBalance", "124.99")

      const [closed] = await Promise.all([
        page.waitForResponse(
          (response) => matchesOperationResponse(response, "close_pos_session"),
          { timeout: 45_000 },
        ),
        submitForm(page, "pos-close-session-page"),
      ])
      expect(closed.ok()).toBe(true)

      await expect
        .poll(async () => {
          const snapshot = await closedSessionSnapshot(
            page,
            openedSessionId,
            companyId,
          )
          return {
            state: snapshot.state,
            closingBalance: snapshot.closingBalance,
            orderCount: snapshot.orderCount,
            companyId: snapshot.companyId,
          }
        })
        .toEqual({
          state: "Closed",
          closingBalance: 124.99,
          orderCount: 1,
          companyId,
        })

      const effect = await closedSessionSnapshot(page, openedSessionId, companyId)
      expect(effect.organizationId).toBe(organizationId)
      expect(effect.configOrganizationId).toBe(organizationId)
      expect(effect.configId).toBe(configId)
      expect(effect.stopAt).not.toBeNull()

      await page.reload()
      await expect(page.getByTestId("pos-session-close")).toHaveCount(0)
      await page.getByRole("tab", { name: "Orders", exact: true }).click()
      const orders = page.getByTestId("pos-session-orders").getByTestId("entity-table")
      const ticket = orders.getByRole("row").filter({ hasText: /TICKET-/ })
      await expect(ticket).toBeVisible()
      // The hourly summary and the tendered amount can both match the ticket total.
      const totalColumn = await orders
        .getByRole("columnheader", { name: "Total", exact: true })
        .evaluate((header: HTMLTableCellElement) => header.cellIndex)
      const total = ticket.locator("td").nth(totalColumn)
      await expect(total).toBeVisible()
      await expect(total).toHaveText(/49[.,]99/)

      const stale = await replay(page, closed.request())
      expect(stale.status()).toBe(422)
      expect(await closedSessionSnapshot(page, openedSessionId, companyId)).toEqual(
        effect,
      )

      const readerContext = await browser.newContext({
        storageState: { cookies: [], origins: [] },
      })
      const readerPage = await readerContext.newPage()
      try {
        await signIn(
          readerPage,
          "fixture.reader@example.test",
          PERSONA_PASSWORD,
        )
        const denied = await replay(readerPage, closed.request())
        expect(denied.status()).toBe(403)
        expect(
          await closedSessionSnapshot(page, openedSessionId, companyId),
        ).toEqual(effect)
      } finally {
        await readerContext.close()
      }
    })
  },
)
