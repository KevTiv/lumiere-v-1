import { expect, test } from "@playwright/test"
import { checkAccessibility, openModule } from "./support"

for (const width of [320, 390, 1080]) {
  test.describe(`agreement comparisons at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 }, hasTouch: width < 600 })

    test("distinguishes clause, amount and title edits and keeps revision metadata accessible", async ({ page }) => {
      if (width === 390) {
        await page.addInitScript(() => {
          localStorage.setItem("lumiere-theme", "dark")
          localStorage.setItem("lumiere-palette", "plum")
          localStorage.setItem("lumiere-color-vision", "true")
        })
      }
      const root = await openModule(page, "revisions")
      const diff = root.getByTestId("history-field-diff")
      await expect(diff.locator("dt")).toHaveCount(5)
      await expect(diff.locator("del")).toHaveText("30")
      await expect(diff.locator("ins")).toHaveText("45")
      await expect(diff.getByText("Shipment", { exact: true })).toBeVisible()
      await expect(diff.getByText("Dispatch", { exact: true })).toBeVisible()
      await expect(diff.getByText("Ship on Mondays.")).toHaveCount(0)
      const before = await diff.getByText("$12,500.00").boundingBox()
      const after = await diff.getByText("$13,500.00").boundingBox()
      if (width < 600) expect(after!.y).toBeGreaterThan(before!.y)
      else expect(after!.y).toBe(before!.y)
      await checkAccessibility(root)
      await root.getByRole("button", { name: "Added 1" }).click()
      await expect(diff.locator("dt")).toHaveCount(1)
      await expect(diff).toContainText("Inspect each shipment")
      await root.getByRole("tab", { name: "History (3)" }).click()
      await expect(root.getByRole("listitem")).toHaveCount(3)
      await expect(root.getByRole("listitem").first()).toContainText("a7a4da53d905")
      await expect(root.getByRole("listitem").last()).toContainText("By Kai")
    })
  })
}

test("changing revision pairs resets filters and keeps the base earlier than the target", async ({ page }) => {
  const root = await openModule(page, "revisions")
  const search = root.getByRole("searchbox")
  await search.fill("delivery")
  await expect(root.getByRole("status")).toHaveText("Showing 1 of 5 changes")
  const before = root.getByRole("combobox", { name: "Before" })
  const after = root.getByRole("combobox", { name: "After" })
  await before.press("Enter")
  await page.getByRole("option", { name: "Revision 1" }).click()
  await expect(search).toHaveValue("")
  await expect(root.locator("dt")).toHaveCount(6)
  await before.click()
  await page.getByRole("option", { name: "Revision 2" }).click()
  await after.click()
  await page.getByRole("option", { name: "Revision 2" }).click()
  await expect(before).toHaveText("Revision 1")
  await expect(root.locator("dt")).toHaveText("Effective date")
  await expect(search).toHaveCount(0)
  await expect(root.getByText("2026-03-01")).toBeVisible()
})
