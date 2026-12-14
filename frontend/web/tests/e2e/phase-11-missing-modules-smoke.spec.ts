import { expect, test } from "@playwright/test"

import {
  assertModuleTabs,
  expectNoAppError,
  gotoModule,
  openTabAndCancelCreate,
} from "./helpers"

test.describe("Phase 11 missing modules smoke", { tag: "@phase-11" }, () => {
  test("tasks board renders stats and create task modal", async ({ page }) => {
    await gotoModule(page, "/tasks?source=projects")
    await expect(page.getByRole("button", { name: /create task/i })).toBeVisible()
    await page.getByRole("button", { name: /create task/i }).click()
    await expect(page.getByTestId("form-modal-new-task")).toBeVisible()
    await page.getByTestId("form-modal-new-task").getByRole("button", { name: /^cancel$/i }).click()
    await expectNoAppError(page)
  })

  test("forensics switches audit sources and loads the selected activity", async ({ page }) => {
    await gotoModule(page, "/forensics")
    const view = page.getByTestId("module-view-forensics")
    const sources = view.getByRole("navigation", { name: "Audit sources" })
    await expect(sources.getByRole("link", { name: "Accounting" })).toHaveAttribute("aria-current", "page")
    await expect(view.getByTestId("record-changes")).toBeVisible()

    const sales = sources.getByRole("link", { name: "Sales" })
    const [activity] = await Promise.all([
      page.waitForResponse((response) => new URL(response.url()).pathname === "/api/history/activity/sales"),
      sales.click(),
    ])
    await expect(page).toHaveURL(/\/forensics\?area=sales$/)
    await expect(sales).toHaveAttribute("aria-current", "page")
    expect(activity.ok()).toBe(true)
    expect(await activity.json()).toMatchObject({
      module: "sales",
      companyId: new URL(activity.url()).searchParams.get("companyId"),
    })
    await expect(view.getByTestId("record-changes")).toBeVisible()
    await expectNoAppError(page)
  })

  test("trackers dashboard renders configured widgets", async ({ page }) => {
    await gotoModule(page, "/trackers")
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible()
    await expectNoAppError(page)
  })

  test("iot module tabs render and device create modal opens", async ({ page }) => {
    await gotoModule(page, "/iot", "iot")
    await assertModuleTabs(page, "iot", [
      "dashboard",
      "iot-pairing-tokens",
      "iot-hubs",
      "iot-devices",
    ])
    await openTabAndCancelCreate(page, "iot", "iot-devices", "new-iot-device")
  })
})
