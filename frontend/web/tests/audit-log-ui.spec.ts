import { expect, test, type Page } from "@playwright/test"
import { accessibilityViolations } from "./visual/support"

const NOW = new Date("2026-05-03T15:31:00Z")
const people = ["ab", "cd", "ef"].map((byte, index) => ({ id: byte.repeat(32), identity: byte.repeat(32), name: ["Amina Uwase", "Jean Mugabo", "Grace Wanjiru"][index] }))
const tables = ["sale_order", "product", "account_move", "org_permission", "contact"]

/** Fixed, uneven activity: busy weeks, quiet weekends and one spike. */
function auditRows(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const daysAgo = index < 60 ? 3 : Math.floor((index * index) % 83)
    const action = index % 9 === 0 ? "DELETE" : index % 3 === 0 ? "CREATE" : "UPDATE"
    const quantity = index % 7
    return {
      id: String(count - index), organization_id: "7", table_name: tables[index % 5], record_id: String(1000 + index), action,
      old_values: action === "CREATE" ? null : JSON.stringify({ state: "Draft", quantity }),
      new_values: action === "DELETE" ? null : JSON.stringify({ state: "Confirmed", quantity: quantity + 1 }),
      changed_fields: action === "UPDATE" ? ["state", "quantity"] : [],
      user_identity: `0x${people[index % 3]!.identity}`, ip_address: index % 2 ? "10.0.0.4" : null, user_agent: null, session_id: null,
      timestamp: new Date(NOW.getTime() - daysAgo * 86_400_000 - (index % 8) * 3_600_000).toISOString(),
    }
  })
}

async function open(page: Page, count: number, query = "") {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.clock.setFixedTime(NOW)
  await page.route("**/api/**", (route) => {
    const path = new URL(route.request().url()).pathname
    return route.fulfill({ json: { data: path.endsWith("/audit-log") ? auditRows(count) : path.includes("user") ? people : [] } })
  })
  await page.goto(`/audit-log${query}`)
  await expect(page.getByTestId("audit-log-list").or(page.getByTestId("audit-log-empty"))).toBeVisible({ timeout: 60_000 })
  return errors
}

const shot = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: true })

for (const [width, query] of [[1280, ""], [1280, "?dark"], [390, ""]] as const) {
  test(`${width}px${query}: the heatmap, figures and events fit and are accessible`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    const errors = await open(page, 320, query)
    const panel = page.getByTestId("audit-log-panel")
    await expect(panel.getByTestId("audit-log-list")).toContainText("Amina Uwase")
    await panel.locator('[data-level="4"]').hover()
    await shot(page, "table")
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    expect(await accessibilityViolations(panel, ["button-name", "color-contrast", "aria-allowed-attr", "label"])).toEqual([])
    await panel.locator('[data-level="4"]').click()
    await expect(panel.getByTestId("event-histogram")).toBeVisible()
    await panel.getByRole("button", { name: "Timeline" }).click()
    await expect(panel.locator("[data-activity-kind]").first()).toBeVisible()
    await shot(page, "timeline")
    await panel.getByTestId(/^audit-log-entry-/).nth(1).getByRole("button").click()
    await expect(page.getByTestId("audit-log-detail")).toContainText("Confirmed")
    await page.waitForTimeout(300)
    await page.screenshot({ path: test.info().outputPath("detail.png") })
    expect(errors).toEqual([])
  })
}

test("days beyond the row limit read as not loaded, and arrow keys reach each day", async ({ page }) => {
  await open(page, 500)
  const heatmap = page.getByTestId("activity-heatmap")
  await expect(page.getByTestId("audit-log-coverage")).toContainText("500 most recent events")
  await expect(heatmap.locator('[data-level="not-loaded"]').first()).toHaveAttribute("aria-label", /Not loaded/)
  await heatmap.locator('[data-day="2026-05-03"]').focus()
  await page.keyboard.press("ArrowLeft")
  await expect(heatmap.locator('[data-day="2026-04-26"]')).toBeFocused()
  await page.keyboard.press("Enter")
  await expect(heatmap.locator('[data-day="2026-04-26"]')).toHaveAttribute("aria-pressed", "true")
})
