import { expect, test } from "@playwright/test"
import { checkAccessibility, open, openModule, phone, sameRow } from "./support"

test("HR work queues associate each count with a complete label", async ({ page }) => {
  const panel = await openModule(page, "hr")
  await expect(panel.getByText("107", { exact: true })).toBeVisible()
  await expect(panel).toHaveScreenshot("hr-queues.png")
  await checkAccessibility(panel)
})

test("project timeline presents the deadline and progress for the same task", async ({ page }) => {
  const panel = await openModule(page, "projects")
  const row = panel.getByRole("row").filter({ hasText: "Install shelving" })
  await expect(row).toContainText("Nov 4, 2026")
  await expect(row).toContainText("Warehouse expansion")
  await expect(row).toContainText("30%")
  await expect(row.getByRole("cell", { name: "In Progress", exact: true })).toBeVisible()
  await expect(panel.getByRole("cell", { name: "Awaiting inspection", exact: true })).toBeVisible()
  await expect(panel).toHaveScreenshot("projects-timeline.png")
})

test("cash payment distinguishes insufficient tender from change due", async ({ page }) => {
  const register = await openModule(page, "pos")
  await register.getByRole("button", { name: /Charge/ }).click()
  const payment = page.getByRole("dialog")
  const confirm = payment.getByRole("button", { name: "Record payment" })
  const amount = payment.getByRole("spinbutton")
  await amount.fill("1")
  await expect(confirm).toBeDisabled()
  await amount.fill("100")
  await expect(confirm).toBeEnabled()
  await expect(payment.getByText(/Change.*\$13\.61/)).toBeVisible()
  await sameRow(payment.getByRole("button", { name: "Cancel" }), confirm)
  await expect(payment).toHaveScreenshot("pos-payment.png")
})

test.describe("touch layouts", () => {
  test.use(phone)

  test("task search and list view preserve project and assignee details", async ({ page }) => {
    const tasks = await openModule(page, "tasks")
    const search = tasks.getByRole("textbox", { name: /Search tasks/ })
    await tasks.getByRole("button", { name: "List view" }).tap()
    const task = tasks.getByRole("button", { name: /Install shelving.*Warehouse expansion.*Alex Martin/ })
    await expect(task).toBeVisible()
    await expect(tasks).toHaveScreenshot("tasks-list-390.png")
    await search.fill("missing task")
    await expect(task).toHaveCount(0)
    await search.clear()
    await expect(task).toBeVisible()
    await checkAccessibility(tasks)
  })

  test("the HR directory keeps the manager inside the child department", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    const directory = await openModule(page, "directory")
    await expect(directory.getByText("Manager: Alex Martin")).toBeVisible()
    await expect(directory.getByText(/Alex Martin · Regional manager/)).toBeVisible()
    await expect(directory).toHaveScreenshot("hr-directory-320.png")
  })

  test("purchasing shows all three quantities and links to the order", async ({ page }) => {
    const panel = await openModule(page, "purchasing")
    await sameRow(
      ...["12500.75", "11400.25", "12000.75"].map((value) => panel.getByText(value, { exact: true }))
    )
    await expect(panel.getByRole("link", { name: "Review order lines" })).toHaveCount(2)
    await expect(panel).toHaveScreenshot("purchasing-discrepancies-390.png")
    await checkAccessibility(panel)
  })

  test("CRM wraps blocked actions with the link to configure loss reasons", async ({ page }) => {
    const panel = await openModule(page, "crm")
    await expect(panel.getByRole("button", { name: "Mark lost" })).toBeDisabled()
    await expect(panel.getByRole("link", { name: "Open Pipeline setup" })).toHaveAttribute(
      "href",
      "/crm?tab=pipeline-admin"
    )
    await expect(panel).toHaveScreenshot("crm-actions-390.png")
    await checkAccessibility(panel)
  })

  test("expenses keep the selected employee and advance name visible", async ({ page }) => {
    const fields = await openModule(page, "expenses")
    const picker = fields.getByRole("combobox", { name: "Employee" })
    await picker.tap()
    await page.getByRole("option", { name: "Alex Martin" }).tap()
    await expect(picker).toContainText("Alex Martin")
    await expect(fields.getByRole("textbox", { name: "Advance name" })).toHaveValue("Supplier visit")
    await expect(fields).toHaveScreenshot("expenses-advance-390.png")
    await checkAccessibility(fields)
  })

  test("a second material can be edited and removed without losing the first", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    const panel = await openModule(page, "manufacturing")
    await panel.getByTestId("bom-component-add").tap()
    await panel.getByTestId("bom-component-quantity-1").fill("3.5")
    await expect(panel.getByTestId("bom-component-quantity-1")).toHaveValue("3.5")
    await panel.getByTestId("bom-component-remove-1").tap()
    await expect(panel.getByRole("spinbutton")).toHaveCount(1)
    await expect(panel.getByRole("spinbutton")).toHaveValue("2")
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  })

  test("helpdesk keeps Save and Cancel reachable while editing a ticket", async ({ page }) => {
    await openModule(page, "helpdesk")
    const dialog = page.getByRole("dialog", { name: "Ticket", exact: true })
    const subject = dialog.getByRole("textbox", { name: /Subject/ })
    await expect(subject).toHaveValue("Missing delivery receipt")
    await expect(dialog.getByRole("textbox", { name: /Description/ })).toContainText(
      "Confirm the delivery address."
    )
    const save = dialog.getByRole("button", { name: "Save changes" })
    const cancel = dialog.getByRole("button", { name: "Cancel" })
    await expect(save).toBeInViewport({ ratio: 0.99 })
    await expect(cancel).toBeInViewport({ ratio: 0.99 })
    await expect(dialog).toHaveScreenshot("helpdesk-ticket-390.png")
    await subject.fill("Edited receipt")
    const actions = dialog.getByRole("button", { name: "Ticket actions" })
    await actions.press("Enter")
    await expect(page.getByRole("button", { name: "Close ticket" })).toBeDisabled()
    await expect(page.getByText(/Save your edits/)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(subject).toHaveValue("Edited receipt")
    await dialog.getByRole("combobox", { name: "Assign to" }).scrollIntoViewIfNeeded()
    await expect(save).toBeInViewport({ ratio: 0.99 })
    await cancel.tap()
    await expect(dialog).toBeHidden()
  })

  test("helpdesk groups close and reopen in ticket actions", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await openModule(page, "helpdesk")
    const actions = page.getByRole("button", { name: "Ticket actions" })
    await expect(actions).toBeInViewport({ ratio: 0.99 })
    await expect(page.getByRole("button", { name: "Save changes" })).toBeInViewport({ ratio: 0.99 })
    await actions.tap()
    await page.getByRole("button", { name: "Close ticket" }).tap()
    await expect(page.getByRole("button", { name: "Reopen ticket" })).toBeEnabled()
    await page.getByRole("button", { name: "Reopen ticket" }).tap()
    await expect(page.getByRole("button", { name: "Close ticket" })).toBeEnabled()
  })

  for (const module of ["crm", "purchasing", "expenses"]) {
    test(`${module} navigation keeps workspace links on one line at 320px`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 844 })
      await open(page, `/navigation?module=${module}`, "navigation-disclosure")
      const nav = page.getByRole("navigation", { name: "Module workspaces" })
      await expect(nav.locator('a[aria-current="page"]')).toHaveCount(1)
      await expect(nav).toHaveScreenshot(`${module}-navigation-320.png`)
      await checkAccessibility(nav)
    })
  }
})
