import { expect, test } from "@playwright/test"

for (const width of [1440, 390]) {
  test.describe(`form errors at ${width}px`, () => {
    test.use({ viewport: { width, height: 900 } })

    test("an empty farm batch shows its problems under the fields and clears them", async ({ page }) => {
      await page.goto("/usability-forms")
      await page.getByRole("button", { name: "New farm batch fixture" }).click()
      const dialog = page.getByRole("dialog")
      const reference = dialog.locator('input[name="reference"]')
      const location = dialog.locator('input[name="location"]')
      await reference.fill("")
      await location.fill("")
      await dialog.locator('button[type="submit"]').click()

      const problems = dialog.getByRole("alert")
      await expect(problems.first()).toHaveText("This field is required")
      expect(await dialog.locator("form").evaluate((form: HTMLFormElement) => form.noValidate)).toBe(true)
      await expect(reference).toBeFocused()
      await expect(reference).toHaveAttribute("aria-invalid", "true")
      const [field, message] = await Promise.all([reference.boundingBox(), problems.first().boundingBox()])
      expect(message!.y).toBeGreaterThanOrEqual(field!.y + field!.height)
      expect(message!.x + message!.width).toBeLessThanOrEqual(width)

      const count = await problems.count()
      await reference.fill("B-2026-01")
      await expect(problems).toHaveCount(count - 1)
      await expect(reference).not.toHaveAttribute("aria-invalid", "true")
    })
  })
}
