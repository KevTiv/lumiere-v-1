import { expect, test, type Page } from "@playwright/test"

async function choose(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click()
  await page.getByRole("option", { name: option, exact: true }).click()
}

test.beforeEach(async ({ page }) => {
  await page.goto("/workflow-builder")
  await expect(page.getByRole("dialog")).toBeVisible()
})

test("purchase approval preview routes rejection without saving or confirming", async ({ page }) => {
  await choose(page, "Apply a template", "Purchase order approval")
  await page.getByLabel("Order threshold").fill("5000")
  await page.locator('[data-flow-node="review"] button').first().click()
  await choose(page, "Assigned role", "Purchasing manager")
  await page.getByRole("button", { name: "Preview", exact: true }).click()
  await choose(page, "Preview input", "PO-0027")
  await page.getByRole("button", { name: "Request approval" }).click()
  await page.getByRole("button", { name: "Reject", exact: true }).click()
  await expect(page.getByText("Rejected. The order stays unconfirmed.")).toBeVisible()
  await page.getByRole("button", { name: "Restart preview" }).click()
  await page.getByLabel("Order total", { exact: true }).fill("5000")
  await expect(page.getByText(/At or below the threshold/)).toBeVisible()
  await page.getByRole("button", { name: "Continue", exact: true }).click()
  await expect(page.getByText("The order would proceed to confirmation.")).toBeVisible()
  await page.getByRole("button", { name: "Exit preview" }).click()
  await page.getByRole("button", { name: "Save draft" }).click()
  await expect(page.getByTestId("saved-design")).toContainText('"amount_minor":500000')
})

test("schedule rejects invalid dates and reopens the saved receivables selector", async ({ page }) => {
  await choose(page, "Apply a template", "Overdue invoices")
  await page.getByLabel("Cron expression").fill("0 10 31 2 *")
  await expect(page.getByRole("button", { name: "Save draft" })).toBeDisabled()
  await page.getByLabel("Cron expression").fill("15 8 * * 1-5")
  await expect(page.getByText("Next scheduled times · UTC")).toBeVisible()
  await choose(page, "Time zone", "America/New York")
  await expect(page.getByText("Next scheduled times · America/New_York")).toBeVisible()
  await expect(page.locator("time")).toHaveCount(3)
  await page.locator('[data-flow-node="review"] button').first().click()
  await choose(page, "Assigned role", "Accounts receivable")
  await page.getByRole("button", { name: "Save draft" }).click()
  await expect(page.getByTestId("saved-design")).toContainText('"subject_id":0')
  await page.getByRole("button", { name: "Open draft" }).click()
  await expect(page.getByLabel("Cron expression")).toHaveValue("15 8 * * 1-5")
  await expect(page.getByRole("combobox", { name: "Time zone" })).toContainText("America/New York")
})

test("an editor can undo and redo a delay and discard changes on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole("button", { name: "Add delay" }).click()
  await expect(page.getByLabel("Wait time in minutes")).toHaveValue("60")
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(page.getByLabel("Wait time in minutes")).toHaveCount(0)
  await page.getByRole("button", { name: "Redo" }).click()
  await expect(page.locator("[data-flow-node]")).toHaveCount(4)
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Discard", exact: true }).click()
  await expect(page.getByRole("dialog")).toHaveCount(0)
})

test("canvas positions persist after moving a node and reopening a saved workflow", async ({ page }) => {
  await page.getByLabel("Workflow name").fill("Purchase review")
  const approval = page.locator('[data-flow-node="review"]')
  await approval.locator("button").first().click()
  await choose(page, "Assigned role", "Purchasing manager")
  const box = await approval.boundingBox()
  if (!box) throw new Error("Approval node is missing")
  const x = box.x + box.width / 2
  const y = box.y + box.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 25, y - 80, { steps: 10 })
  await page.mouse.up()
  await page.getByRole("button", { name: "Save draft" }).click()
  const snapshot = JSON.parse(await page.getByTestId("saved-design").innerText())
  expect(snapshot.layout.find((point: { key: string }) => point.key === "review")?.y).toBeLessThan(0)
  await page.getByRole("button", { name: "Open draft" }).click()
  await expect(page.getByLabel("Workflow name")).toHaveValue("Purchase review")
  await expect(approval).toContainText("Purchasing manager")
})

test("run now needs confirmation and verifies the company and revision before closing", async ({ page }) => {
  const requests: unknown[] = []
  await page.route("**/api/operations/erp.control_workflow_schedule", async route => {
    requests.push({ org: route.request().headers()["x-lumiere-organization-id"], ...route.request().postDataJSON() })
    await route.fulfill({ json: { ok: true } })
  })
  await page.route("**/api/query/workflow-versions", route => route.fulfill({ json: { data: [{
    organizationId: 1, companyId: 2, id: 8, status: "Published", scheduleRevision: 4, schedulePaused: false,
  }] } }))
  await page.keyboard.press("Escape")
  await page.getByRole("button", { name: "Run now" }).click()
  await expect(page.getByText(/Run one batch now/)).toBeVisible()
  expect(requests).toEqual([])
  await page.getByRole("button", { name: "Confirm run" }).click()
  await expect(page.getByText("Schedule verified")).toBeVisible()
  expect(requests).toEqual([{ org: "1", companyId: 2, workflowVersionId: 8, expectedRevision: 3, action: "run_now" }])
})

test("a pause with an unrelated readback prevents repeat submissions", async ({ page }) => {
  await page.route("**/api/operations/erp.control_workflow_schedule", route => route.fulfill({ json: { ok: true } }))
  await page.route("**/api/query/workflow-versions", route => route.fulfill({ json: { data: [{
    organizationId: 1, companyId: 9, id: 8, status: "Published", scheduleRevision: 4, schedulePaused: true,
  }] } }))
  await page.keyboard.press("Escape")
  const pause = page.getByRole("button", { name: "Pause" })
  await pause.click()
  await expect(page.getByRole("alert").filter({ hasText: /Schedule change unverified/ })).toBeVisible()
  await expect(pause).toBeDisabled()
  await expect(page.getByRole("button", { name: "Run now" })).toBeDisabled()
})

test("purchase events route matching orders to a parallel review with an escalation on the following approval", async ({ page }) => {
  await page.getByLabel("Workflow name").fill("Confirmed orders")
  await choose(page, "Start this workflow", "On an ERP event")
  await expect(page.locator('[data-flow-node="start"]')).toContainText("Purchase order confirmed")
  await expect(page.getByRole("button", { name: "Add external" })).toHaveCount(0)

  await page.locator('[data-flow-node="review"] button').click()
  await choose(page, "Assigned role", "Purchasing manager")
  await page.getByLabel("Escalate if overdue").check()
  await choose(page, "Escalation role", "Accounts receivable")
  await page.getByRole("button", { name: "Add condition" }).click()
  await choose(page, "Compare with status", "Confirmed")
  await page.getByRole("button", { name: "Move step up" }).click()
  await page.getByRole("button", { name: "Add task" }).click()
  await choose(page, "Assigned role", "Accounts receivable")
  await page.getByRole("button", { name: "Add parallel role" }).click()
  await choose(page, "Additional role 1", "Purchasing manager")
  await expect(page.getByText("2 roles in parallel", { exact: true })).toBeVisible()

  await page.getByRole("button", { name: "Save draft" }).click()
  const snapshot = JSON.parse(await page.getByTestId("saved-design").innerText())
  expect(snapshot.record_event).toBe(true)
  expect(snapshot.steps).toMatchObject([
    { kind: "Condition", condition_value: "Purchase", reject_to: "end" },
    { kind: "Task", role_id: 2, parallel_role_ids: [1] },
    { kind: "Approval", escalation_role_id: 2, escalate_after_minutes: 1440 },
  ])
  await page.getByRole("button", { name: "Open draft" }).click()
  await expect(page.getByText("2 roles in parallel", { exact: true })).toBeVisible()
})
