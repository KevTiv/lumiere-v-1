import { expect, test } from "@playwright/test"
import { checkAccessibility, open, sameRow } from "./support"

for (const width of [320, 390, 1080]) {
  const hasTouch = width < 700
  test.describe(`dashboard at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch })

    test("inventory shortcuts are compact controls above the metrics", async ({ page }) => {
      await open(page, "/product-fleet?module=inventory&tab=dashboard", "module-view-inventory")
      const actions = page.getByRole("group", { name: "Quick Actions", exact: true })
      const buttons = actions.getByRole("button")
      await expect(buttons).toHaveText(["Add Product", "New Transfer", "Adjust Inventory", "View Warehouses"])
      const controls = await buttons.all()
      if (hasTouch) {
        await sameRow(controls[0]!, controls[1]!)
        await sameRow(controls[2]!, controls[3]!)
      } else {
        await sameRow(actions.getByRole("heading"), ...controls)
      }
      for (const control of controls) {
        const bounds = await control.evaluate((button) => {
          const icon = button.querySelector("svg")!.getBoundingClientRect()
          const label = button.querySelector("span")!
          return {
            height: button.getBoundingClientRect().height,
            leadingIcon: icon.right < label.getBoundingClientRect().left,
            clipped: label.scrollWidth > label.clientWidth || button.scrollHeight > button.clientHeight,
          }
        })
        expect(bounds.leadingIcon).toBe(true)
        expect(bounds.clipped).toBe(false)
        expect(bounds.height).toBeGreaterThanOrEqual(hasTouch ? 44 : 32)
        expect(bounds.height).toBeLessThanOrEqual(hasTouch ? 56 : 36)
      }

      // Keep the adjacent KPI strip in frame to reveal any return to two rows of tiles.
      const row = (await actions.boundingBox())!
      const strip = page.locator('[data-slot="stat-strip"]').filter({ has: page.getByTestId("stat-0") })
      const metric = (await strip.boundingBox())!
      expect(row.y + row.height).toBeLessThan(metric.y)
      const padding = 8
      await expect(page).toHaveScreenshot(`inventory-actions-${width}.png`, {
        clip: {
          x: row.x - padding,
          y: row.y - padding,
          width: row.width + 2 * padding,
          height: metric.y + metric.height - row.y + 2 * padding,
        },
      })
      await checkAccessibility(actions)
    })

    if (width === 320) return

    test("quick actions precede queue filters and the selected records", async ({ page }) => {
      await open(page, "/module-insights", "module-insights-disclosure")
      const section = page.locator("#sales-insights-actions")
      const create = section.getByTestId("quick-action-synthetic-create")
      const filters = section.getByRole("group", { name: "Action queues" })
      const records = section.getByTestId("sales-insights-queue-records")
      const draft = filters.getByRole("button", { name: /^Draft/ })
      const sent = filters.getByRole("button", { name: /^Sent/ })
      await expect(draft).toHaveAttribute("aria-pressed", "true")
      await expect(draft).toHaveAttribute("aria-controls", "sales-insights-queue-records")
      await expect(records.getByRole("link")).toHaveCount(2)
      expect((await create.boundingBox())!.y).toBeLessThan((await filters.boundingBox())!.y)
      await expect(section).toHaveScreenshot(`sales-actions-${width}.png`)

      await create.press("Enter")
      await expect(page.getByTestId("module-insights-fixture-action")).toContainText("Synthetic existing create opened")
      await page.keyboard.press("Tab")
      await expect(draft).toBeFocused()
      if (hasTouch) {
        await sent.tap()
      } else {
        await page.keyboard.press("Tab")
        await expect(sent).toBeFocused()
        await page.keyboard.press("Space")
      }
      await expect(sent).toHaveAttribute("aria-pressed", "true")
      await expect(draft).toHaveAttribute("aria-pressed", "false")
      await expect(records.getByRole("link")).toHaveText(["Synthetic sales Sent"])
      await checkAccessibility(filters)
    })
  })
}
