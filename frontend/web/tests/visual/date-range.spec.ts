import { expect, test } from "@playwright/test"
import { open, sameRow } from "./support"

// French labels are the longest, and compact is the desktop default.
for (const language of ["en", "fr"]) {
  for (const layout of ["compact", "comfortable", "touch"] as const) {
    const touch = layout === "touch"
    test.describe(`date range in ${language}, ${layout}`, () => {
      test.use({ viewport: { width: touch ? 390 : 1440, height: 900 }, hasTouch: touch })

      test("keeps its three controls level and shows every period in full", async ({ page }) => {
        await open(page, `/module-insights?lang=${language}`, "module-insights-disclosure")
        await expect(page.locator("html")).toHaveAttribute("lang", language)
        if (!touch) await page.locator("html").evaluate((root, value) => { root.dataset.density = value }, layout)

        const previous = page.getByTestId("history-period-prev")
        const group = page.locator('[data-slot="button-group"]').filter({ has: previous })
        const trigger = group.getByRole("combobox")
        await sameRow(previous, trigger, page.getByTestId("history-period-next"))

        await trigger.click()
        const labels = await page.getByRole("option").allInnerTexts()
        await page.keyboard.press("Escape")
        expect(labels.length).toBeGreaterThan(8)
        // The last option opens the custom date fields instead of naming a period.
        for (const label of labels.slice(0, -1)) {
          await trigger.click()
          await page.getByRole("option", { name: label, exact: true }).click()
          await expect(trigger).toHaveText(label)
          const clipped = await trigger.locator("span").first().evaluate((span) =>
            span.scrollWidth > span.clientWidth || span.scrollHeight > span.clientHeight + 1)
          expect(clipped, `"${label}" is cut off`).toBe(false)
        }
        await sameRow(previous, trigger, page.getByTestId("history-period-next"))
      })
    })
  }
}
