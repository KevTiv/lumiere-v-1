import { expect, test, type Page } from "@playwright/test"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"

import {
  callReducerOwner,
  chooseSelectOptionByTriggerValue,
  fetchDefaultCompanyId,
  fetchSessionOrganizationId,
  gotoModule,
  openErpAiChat,
  scalarQueryId,
  smokeName,
} from "./helpers"
import { createProductFixture, fetchWarehouseStockLocationId } from "./inventory-quant-fixtures"
import { provisionIndependentApprover } from "./purchase-approval-fixture"
import { sessionActor } from "./sod-evidence"

type Row = Record<string, unknown>

async function rows(page: Page, resource: string, companyId: number, sessionKey?: string) {
  const response = await page.request.get(`/api/query/${resource}`, {
    params: sessionKey ? { companyId, sessionKey } : { companyId },
  })
  await expect(response).toBeOK()
  const { data } = (await response.json()) as { data: Row[] }
  expect(Array.isArray(data)).toBe(true)
  return data
}

function exactId(matches: Row[]) {
  expect(matches).toHaveLength(1)
  const id = scalarQueryId(matches[0].id)
  if (!id || !Number.isSafeInteger(id)) throw new Error("Missing fixture ID")
  return id
}

async function setupCommand(page: Page, { urlPath, init }: ReturnType<typeof stdbBffCommandPost>) {
  await expect(await page.request.post(urlPath, { data: JSON.parse(String(init.body)) })).toBeOK()
}

async function linkStaff(admin: Page, actor: Page, companyId: number, parentId?: number) {
  const name = smokeName("count-staff")
  await setupCommand(
    admin,
    stdbBffCommandPost("create_employee", {
      params: stdbParamsToJson(
        { companyId, name, parentId, isActive: true, employmentType: { tag: "FullTime" } },
        "CreateEmployeeParams",
      ),
    }),
  )
  const id = exactId((await rows(admin, "employees", companyId)).filter((row) => row.name === name))
  // Trusted setup only, as in COV-09. All decisions use independent signed-in browser sessions.
  await callReducerOwner("update_employee", [
    await fetchSessionOrganizationId(admin),
    companyId,
    id,
    stdbParamsToJson({ userId: await sessionActor(actor) }, "UpdateEmployeeParams"),
  ])
  return id
}

async function startCount(page: Page, companyId: number, locationId: number, productId: number) {
  const name = smokeName("review-count")
  await setupCommand(
    page,
    stdbBffCommandPost("create_cycle_count_plan", {
      companyId,
      locationId,
      params: stdbParamsToJson(
        {
          name,
          countBy: "product",
          productIds: [productId],
          productCategoryIds: [],
          frequency: "manual",
          tolerancePercentage: 0,
          toleranceValue: 0,
        },
        "CreateCycleCountPlanParams",
      ),
    }),
  )
  const cycleCountId = exactId(
    (await rows(page, "stock-cycle-counts", companyId)).filter((row) => row.name === name),
  )
  await setupCommand(page, stdbBffCommandPost("start_cycle_count_session", { companyId, cycleCountId }))
  return cycleCountId
}

async function openFromChat(page: Page, companyId: number) {
  await page.setViewportSize({ width: 1440, height: 900 })
  await gotoModule(page, "/warehouse", "warehouse")
  await openErpAiChat(page)
  const assistant = page.getByTestId("erp-ai-chat-panel")
  const prompt = "Open cycle count wizard"
  await assistant.getByTestId("erp-ai-chat-input").fill(prompt)
  await assistant.getByTestId("erp-ai-chat-send").click()
  const action = assistant.getByRole("button", { name: prompt, exact: true })
  const saved = assistant
    .locator("[data-chat-message-id]")
    .filter({ has: page.getByTestId("assistant-native-action") })
  await expect(saved).toHaveAttribute("data-chat-message-id", /^[1-9]\d*$/, { timeout: 30_000 })
  const messageId = await saved.getAttribute("data-chat-message-id")
  await action.click()
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/warehouse" &&
      url.searchParams.get("tab") === "cycle-wizard" &&
      url.searchParams.get("countOrigin") === "chat" &&
      url.searchParams.get("assistantCompany") === String(companyId) &&
      url.searchParams.get("assistantMessage") === messageId,
  )
  const sessionKey = new URL(page.url()).searchParams.get("assistantThread")
  if (!sessionKey) throw new Error("Missing saved chat thread")
  return { sessionKey, messageId }
}

test(
  "a reviewed offline count records once and changes stock only on explicit posting",
  { tag: ["@p0", "@cov06"] },
  async ({ page, browser }) => {
    test.setTimeout(180_000)
    const companyId = await fetchDefaultCompanyId(page)
    const locationId = await fetchWarehouseStockLocationId(page, companyId)
    const warehouseId = exactId(
      (await rows(page, "warehouses", companyId)).filter(
        (row) => scalarQueryId(row.lotStockId) === locationId && row.active === true,
      ),
    )
    const productId = await createProductFixture(page, smokeName("review-item"))
    const cycleId = await startCount(page, companyId, locationId, productId)
    const quants = async () =>
      (await rows(page, "stock-quants", companyId)).filter(
        (row) => scalarQueryId(row.productId) === productId && scalarQueryId(row.locationId) === locationId,
      )
    const sheet = async () => {
      const response = await page.request.get(`/api/authoritative/stock-cycle-counts/${cycleId}`, {
        params: { companyId, includeRelations: true },
      })
      await expect(response).toBeOK()
      const { data, relations } = (await response.json()) as { data: Row; relations: { lines: Row[] } }
      expect(scalarQueryId(data.id)).toBe(cycleId)
      return {
        state: data.state,
        lines: relations.lines.map((row) => ({
          ...row,
          productId: scalarQueryId(row.productId),
          locationId: scalarQueryId(row.locationId),
        })),
      }
    }
    const manager = await provisionIndependentApprover(page, browser)
    const employee = await provisionIndependentApprover(page, browser)
    try {
      expect(await sessionActor(manager.page)).not.toBe(await sessionActor(employee.page))
      const managerId = await linkStaff(page, manager.page, companyId)
      await linkStaff(page, employee.page, companyId, managerId)
      const worker = employee.page
      const { sessionKey, messageId } = await openFromChat(worker, companyId)
      const receipts = async () =>
        (await rows(worker, "ai-chat-messages", companyId, sessionKey))
          .filter((row) => String(row.turnId).startsWith("warehouse-count:"))
          .map((row) => ({
            turnId: row.turnId,
            role: row.role,
            status: row.status,
            content: row.content,
            details: JSON.parse(String(row.metadata)).warehouseCountReceipt,
          }))
      const chat = worker.getByTestId("erp-ai-chat-panel")
      const panel = worker.locator('[data-testid="warehouse-offline-panel"]:visible')
      await expect(panel).toHaveCount(1)
      const choose = (label: string, id: number) =>
        chooseSelectOptionByTriggerValue(worker, panel.locator(`[aria-label="${label}"]`), id)
      await choose("Warehouse", warehouseId)
      await choose("Count session", cycleId)
      await choose("Product", productId)
      await panel.getByLabel(/Counted quantity/).fill("8")
      await panel.getByLabel(/Ask my manager/).check()
      await panel.getByLabel(/Send the verified receipt/).check()
      await employee.context.setOffline(true)
      await expect(panel).toContainText("Offline. Reconnect")
      await panel.getByRole("button", { name: "Save on device" }).click()
      await expect(panel).toContainText("Saved on this device.")
      await employee.context.setOffline(false)
      await worker.reload()
      const detail = `Session #${cycleId} · Product #${productId} · Location #${locationId}`
      const item = panel.getByRole("listitem").filter({ hasText: `${detail} · 8 units` })
      await item.getByRole("button", { name: "Sync observation" }).click()
      await expect(item).toContainText("Waiting for manager approval")
      const intent = (await item.innerText()).match(/Receipt #(\d+)/)?.[1]
      if (!intent) throw new Error("Missing manager request ID")
      await gotoModule(
        manager.page,
        `/warehouse?tab=cycle-counts&reviewIntent=${intent}&reviewCompany=${companyId}`,
        "warehouse",
      )
      const review = manager.page.getByRole("region", { name: "Count approvals" })
      const request = review.getByRole("listitem").filter({ hasText: `Receipt #${intent} · ${detail}` })
      const diff = request.getByTestId("history-field-diff")
      const expected = diff.locator('[data-diff-mark="removed"]')
      const counted = diff.locator('[data-diff-mark="added"]')
      await expect(expected.getByText(/^Expected at revision [0-9]+$/)).toBeVisible()
      await expect(expected.getByText("0", { exact: true })).toBeVisible()
      await expect(counted.getByText("Counted", { exact: true })).toBeVisible()
      await expect(counted.getByText("8", { exact: true })).toBeVisible()
      await request.getByRole("button", { name: "Approve count", exact: true }).click()
      await request.getByRole("button", { name: "Confirm · Approve count" }).click()
      await expect(review).toContainText(`Request #${intent} was approved.`)
      expect(await sheet()).toEqual({ state: "in_progress", lines: [] })
      expect(await receipts()).toEqual([])
      expect(await quants()).toEqual([])
      await item.getByRole("button", { name: "Check approval and sync" }).click()
      await expect(item).toContainText(`Confirmed by server · Receipt #${intent}`)
      const line = {
        productId,
        locationId,
        expectedQty: 0,
        countedQty: 8,
        isProcessed: false,
      }
      const recorded = await sheet()
      expect(recorded).toMatchObject({ state: "in_progress", lines: [line] })
      const sheetId = exactId(recorded.lines)
      const receipt = {
        turnId: `warehouse-count:${intent}`,
        role: "assistant",
        status: "completed",
        content: `Count observation recorded after review (warehouse receipt #${intent}). Stock adjustments still require posting.`,
        details: { intentId: intent, originMessageId: messageId },
      }
      expect(await receipts()).toEqual([receipt])
      await expect(chat).toContainText(receipt.content)
      expect(await quants()).toEqual([])
      const post = worker.getByTestId(`reviewed-count-${intent}`)
      await post.getByTestId("reviewed-count-load").click()
      await expect(post.getByTestId("reviewed-count-impact")).toContainText(
        `Count sheet #${sheetId} · Expected 0 · Counted 8 · Stock change 8`,
      )
      await post.getByTestId("reviewed-count-validate").click()
      await expect(post.getByTestId("reviewed-count-post")).toBeEnabled()
      expect(await sheet()).toMatchObject({ state: "validated", lines: [line] })
      expect(await quants()).toEqual([])
      await post.getByTestId("reviewed-count-post").click()
      await expect(post.getByTestId("reviewed-count-posted")).toContainText(
        `Count sheet #${sheetId} processed.`,
      )
      expect(await sheet()).toMatchObject({ state: "posted", lines: [{ ...line, isProcessed: true }] })
      expect(await quants()).toMatchObject([{ quantity: 8, availableQuantity: 8, reservedQuantity: 0 }])
      const postedReceipt = {
        ...receipt,
        turnId: receipt.turnId + ":posted",
        content: `Stock adjustments posted for cycle #${cycleId}. Warehouse receipt #${intent} is included in count sheet #${sheetId}.`,
        details: { ...receipt.details, cycleId: String(cycleId), sheetId: String(sheetId), status: "posted" },
      }
      const delivered = await receipts()
      expect(delivered).toHaveLength(2)
      expect(delivered).toEqual(expect.arrayContaining([receipt, postedReceipt]))
      await expect(chat).toContainText(postedReceipt.content)
    } finally {
      await employee.context.close()
      await manager.context.close()
    }
  },
)
