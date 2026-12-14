import { expect, test, type Page } from "@playwright/test"
import { chooseSelectOptionByValue, chooseSelectOptionByLabel } from "./e2e/helpers-legacy"

async function expectControlSizes(page: Page, density: "compact" | "comfortable", height: number, aligned: boolean) {
  await page.locator("html").evaluate((root, value) => { root.dataset.density = value }, density)
  const controls = ["control-reference", "control-choice", "control-record", "control-save"].map((id) => page.getByTestId(id))
  for (const control of controls) await expect(control).toBeVisible()
  const boxes = await Promise.all(controls.map((control) => control.boundingBox()))
  for (const box of boxes) {
    expect(box).not.toBeNull()
    expect(box!.height).toBe(height)
    if (aligned) expect(Math.abs(box!.y - boxes[0]!.y)).toBeLessThanOrEqual(1)
  }
  expect(await page.getByTestId("control-sizing-sample").evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1)
}

for (const width of [320, 1440]) {
  test.describe(`${width}px shared select controls`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 768 })
    test("form fields and actions share a height and retain persistent labels", async ({ page }) => {
      await page.goto("/select-controls")
      if (width < 768) expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)
      await expectControlSizes(page, "comfortable", width < 768 ? 44 : 36, width >= 768)
      await page.getByText("Control reference", { exact: true }).click()
      await expect(page.getByTestId("control-reference")).toBeFocused()
      await page.getByTestId("control-reference").fill("STAT-42")
      await expectControlSizes(page, "compact", width < 768 ? 44 : 32, width >= 768)
      await expect(page.getByTestId("control-reference")).toBeFocused()
      await expect(page.getByText("Control reference", { exact: true })).toBeVisible()
      await page.getByTestId("control-save").click()
      await expect(page.getByTestId("control-saved-reference")).toHaveText("STAT-42")
    })
    test("account options receive pointer clicks above a scrolling posting form", async ({ page }) => {
      await page.goto("/select-controls")
      await page.getByRole("button", { name: "Open posting form" }).click()
      await chooseSelectOptionByLabel(page, "journalId", "Account 01")
      await chooseSelectOptionByLabel(page, "defaultExpenseAccountId", "Account 13")
      await chooseSelectOptionByLabel(page, "payableAccountId", "Account 02")
      await expect(page.getByTestId("form-field-journalId")).toContainText("Account 01")
      await expect(page.getByTestId("form-field-defaultExpenseAccountId")).toContainText("Account 13")
      await expect(page.getByTestId("form-field-payableAccountId")).toContainText("Account 02")
      await expect(page.getByTestId("form-modal-post-expense-report")).toBeVisible()
    })
    test("record selection preserves exact ids and settles before the next picker opens", async ({ page }) => {
      await page.setViewportSize({ width, height: 600 })
      await page.goto("/select-controls")
      await page.getByRole("button", { name: "Open select dialog" }).click()
      await chooseSelectOptionByValue(page, "record", "90071992547409932")
      await expect(page.getByTestId("record-value")).toHaveText("90071992547409932")
      await chooseSelectOptionByLabel(page, "record", "Record 40")
      await expect(page.getByTestId("record-value")).toHaveText("40")
      await chooseSelectOptionByValue(page, "record", "90071992547409931")
      await expect(page.getByTestId("record-value")).toHaveText("90071992547409931")
      await chooseSelectOptionByLabel(page, "record", "No record")
      await expect(page.getByTestId("record-value")).toHaveText("")
      await expect(page.getByTestId("form-field-record")).toHaveText("No record")
      await expect(page.getByRole("dialog", { name: "Account selectors" })).toBeVisible()
    })
    test("search starts at 15, retains selection and supports keyboard input inside a dialog", async ({
      page,
    }, testInfo) => {
      await page.goto("/select-controls")
      await page.getByRole("button", { name: "Open select dialog" }).click()
      const short = page.getByRole("combobox", { name: "Fourteen accounts" })
      await short.press("Enter")
      await expect(page.getByRole("searchbox")).toHaveCount(0)
      await page.keyboard.press("Escape")
      await expect(short).toBeFocused()
      const trigger = page.getByTestId("long-select")
      await trigger.press("Enter")
      const search = page.getByRole("searchbox", { name: "Search options…" })
      await expect(search).toBeFocused()
      await search.pressSequentially("account 13")
      await expect(page.getByRole("option")).toHaveCount(1)
      await page.screenshot({
        path: testInfo.outputPath(`select-search-${width}.png`),
        fullPage: true,
      })
      await expect(trigger).toContainText("Account 02")
      await page.keyboard.press("ArrowDown")
      await expect(page.getByRole("option", { name: "Account 13" })).toBeFocused()
      await page.keyboard.press("Tab")
      await expect(search).toBeFocused()
      await page.keyboard.press("ArrowDown")
      await page.keyboard.press("Enter")
      await expect(trigger).toContainText("Account 13")
      await trigger.click()
      await expect(search).toHaveValue("")
      await expect(search).toBeFocused()
      await search.fill("account 14")
      await expect(page.getByRole("option", { name: "Account 14" })).toBeDisabled()
      await search.press("Enter")
      await expect(search).toBeVisible()
      await expect(trigger).toContainText("Account 13")
      await search.fill("no such account")
      await expect(page.getByRole("status")).toHaveText("No matching options")
      await expect(page.getByRole("option")).toHaveCount(0)
      await search.press("Escape")
      await expect(trigger).toBeFocused()
      await expect(page.getByRole("dialog", { name: "Account selectors" })).toBeVisible()
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - innerWidth),
      ).toBeLessThanOrEqual(1)
    })
    test("multiple selection displays checked boxes, toggles rows and keeps unavailable values", async ({
      page,
    }, testInfo) => {
      await page.goto("/select-controls")
      await page.getByRole("button", { name: "Open select dialog" }).click()
      if (width < 768) {
        const remove = page.getByRole("button", { name: "Remove Account 02", exact: true })
        await expect(remove).toHaveCSS("height", "44px")
        await expect(remove).toHaveCSS("width", "44px")
      }
      await page.getByTestId("multiple-accounts").click()
      const first = page.getByRole("option", { name: /Account 01/ })
      const selected = page.getByRole("option", { name: /Account 02/ })
      if (width < 768) {
        await expect(page.locator('[data-slot="command-input"]')).toHaveCSS("height", "44px")
        await expect(first).toHaveCSS("min-height", "44px")
      }
      await expect(first.locator('[data-slot="option-checkbox"]')).toHaveAttribute(
        "data-checked",
        "false",
      )
      await expect(selected.locator('[data-slot="option-checkbox"]')).toHaveAttribute(
        "data-checked",
        "true",
      )
      await first.locator('[data-slot="option-checkbox"]').click()
      await expect(first).toHaveAttribute("aria-checked", "true")
      await expect(page.getByRole("listbox")).toBeVisible()
      await selected.click()
      await expect(selected.locator('[data-slot="option-checkbox"]')).toHaveAttribute(
        "data-checked",
        "false",
      )
      await page.screenshot({
        path: testInfo.outputPath(`select-checkboxes-${width}.png`),
        fullPage: true,
      })
      await expect(page.getByRole("option", { name: /Account 14/ })).toBeDisabled()
      await page.keyboard.press("Escape")
      await expect(page.getByTestId("multiple-accounts-chips")).toContainText(
        "Unavailable: missing",
      )
      await expect(page.getByTestId("multiple-accounts-chips")).toContainText("Account 14")
      await page.getByRole("button", { name: "Close", exact: true }).click()
      await expect(page.getByTestId("multiple-value")).toHaveText("14,missing,01")
    })
  })
}

test("shared controls retain equal heights with enlarged text", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/select-controls")
  await page.addStyleTag({ content: "html { font-size: 20px; }" })
  await expectControlSizes(page, "comfortable", 45, true)
  await expectControlSizes(page, "compact", 40, true)
})
