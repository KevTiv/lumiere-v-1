import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test"

const expect = baseExpect.configure({ timeout: 15_000 })

async function openView(page: Page, query: string) {
  await page.goto(`/module-review?view=${query}`)
  await expect(page.getByTestId("module-preview")).toHaveAttribute("data-hydrated", "true")
}

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((element) => element === document.activeElement)) return
    await page.keyboard.press("Tab")
  }
  await expect(target).toBeFocused()
}

test("table rows open with Tab and Enter, and other buttons act alone", async ({ page }) => {
  await openView(page, "openable-rows")
  const result = page.getByTestId("row-result")

  await tabTo(page, page.getByRole("button", { name: "Cash on hand" }))
  await page.keyboard.press("Enter")
  await expect(result).toHaveText("Opened Cash on hand, processed 0")
  await page.getByRole("cell", { name: "1100" }).click()
  await expect(result).toHaveText("Opened Accounts receivable, processed 0")

  const journalsTab = page.getByRole("tab", { name: /journal/i })
  if (await journalsTab.count()) await journalsTab.first().click()
  const journal = page.getByRole("button", { name: "January close" })
  await tabTo(page, journal)
  await page.keyboard.press("Enter")
  await expect(journal).toHaveAttribute("aria-expanded", "true")
  await page.keyboard.press("Enter")
  await expect(journal).toHaveAttribute("aria-expanded", "false")
  await page.getByRole("row", { name: /January close/ }).getByRole("button", { name: "Process", exact: true }).click()
  await expect(result).toHaveText("Opened Accounts receivable, processed 1")
  await expect(journal).toHaveAttribute("aria-expanded", "false")
})

for (const width of [390, 1440]) {
  test(`a hand-built dialog asks before losing edits at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await openView(page, "vendor-bid")
    const dialog = page.getByRole("dialog")
    const open = page.getByRole("button", { name: "Record vendor bid" })
    const keep = page.getByTestId("discard-changes-keep")

    await open.click()
    await expect(dialog).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(dialog).toHaveCount(0)

    await open.click()
    const notes = dialog.getByRole("textbox", { name: "Notes" })
    await notes.fill("Delivery in May")
    await page.keyboard.press("Escape")
    await expect(keep).toBeFocused()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.keyboard.press("Enter")
    await expect(notes).toBeFocused()
    await expect(notes).toHaveText("Delivery in May")

    await page.mouse.click(3, 3)
    await expect(keep).toBeFocused()
    await page.getByTestId("discard-changes-confirm").click()
    await expect(dialog).toHaveCount(0)
  })
}

test("proposal amounts carry the proposal currency", async ({ page }) => {
  await openView(page, "proposals&currency=EUR")
  const panel = page.getByTestId("module-preview")
  await expect(panel).toContainText("€237.50")
  await expect(panel).not.toContainText("$")
  await openView(page, "proposals&currency=none")
  await expect(panel).toContainText("237.50 (currency unavailable)")
  await expect(panel).not.toContainText("$")
})
