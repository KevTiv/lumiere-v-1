import { expect, test, type Page } from "@playwright/test"

const scope = { organizationId: "7", companyId: "11" }
const at = (date: string) => ({ microsSinceUnixEpoch: Date.parse(date) * 1000 })
const entry = (id: number, name: string, state: string, date: string) =>
  ({ ...scope, id: String(id), name, state, date: at(date), moveType: "Entry", currencyId: "1", companyCurrencyId: "1" })
const line = (id: number, moveId: number, accountId: number, balance: number) =>
  ({ ...scope, id: String(id), moveId: String(moveId), accountId: String(accountId), balance })
const reads = {
  "account-moves": [
    entry(1, "Zinia shop sales 2024-05-02", "Posted", "2024-05-02"),
    entry(2, "Historic Nyabugogo 2023-06-19 to 2023-06-25", "Posted", "2023-06-25"),
    entry(3, "Zinia electricity 2024-05-02 · row 9", "Posted", "2024-05-02"),
    entry(4, "Zinia shop sales 2024-07-01", "Draft", "2024-07-01"),
  ],
  "account-move-lines": [
    line(1, 1, 1, -248080.4), line(2, 1, 3, 248080.4), line(3, 2, 1, -1517108), line(4, 2, 3, 1517108),
    line(5, 3, 2, 20000), line(6, 3, 3, -20000), line(7, 4, 1, -90000), line(8, 4, 3, 90000),
  ],
  "account-accounts": [["HIST-REV", "Income"], ["UTIL-ELEC", "Expense"], ["HIST-CLR", "Other"]]
    .map(([code, internalGroup], index) => ({ ...scope, id: String(index + 1), code, name: code, internalGroup })),
  "analytic-accounts": ["Zinia", "Nyabugogo"].map((name, index) => ({ ...scope, id: String(index + 1), code: name, name })),
  currencies: [{ id: "1", organizationId: "7", code: "RWF", name: "RWF", decimalPlaces: 0 }],
}

async function open(page: Page, query = "", status = 200, rows: { readonly [Key in keyof typeof reads]: readonly object[] } = reads) {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await page.route("**/api/**", (route) => {
    const resource = new URL(route.request().url()).pathname.split("/").at(-1) as keyof typeof reads
    const denied = status !== 200 && resource === "account-move-lines"
    return route.fulfill({ status: denied ? status : 200, json: denied ? { error: "unavailable" } : { data: rows[resource] ?? [] } })
  })
  await page.goto(`/posted-activity${query}`)
  return errors
}

for (const width of [390, 1440]) {
  test(`${width}px: imported entries appear as sales, costs and shops`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 })
    const errors = await open(page)
    const panel = page.getByTestId("posted-activity")
    await expect(panel).toContainText(/RWF\s1,765,188/)
    await expect(panel).toContainText(/RWF\s20,000/)
    await expect(panel).toContainText("Entries not posted yet: 1")
    await panel.getByTestId("posted-activity-shops").getByText("View chart data").click()
    const zinia = panel.getByRole("row", { name: /^Zinia/ })
    await expect(zinia).toContainText(/RWF\s248,080/)
    await expect(zinia).toContainText(/RWF\s20,000/)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: test.info().outputPath("panel.png"), fullPage: true })
    expect(errors).toEqual([])
  })
}

test("the page period limits the figures", async ({ page }) => {
  await open(page, "?period=custom:2023-01-01:2023-12-31")
  await expect(page.getByTestId("posted-activity")).toContainText(/RWF\s1,517,108/)
  await expect(page.getByTestId("posted-activity")).toContainText("Entries not posted yet: 0")
})

test("Sales leaves out costs, in French too", async ({ page }) => {
  await open(page, "?sales&lang=fr")
  const panel = page.getByTestId("posted-activity")
  await expect(panel).toContainText("Ventes comptabilisées")
  await expect(panel).toContainText("Par boutique")
  await expect(panel).not.toContainText("Coûts")
})

test("a failed read shows no total; no ledger access or no entries shows nothing", async ({ page }) => {
  await open(page, "", 500)
  await expect(page.getByTestId("posted-activity")).toContainText("no total is shown")
  await page.unrouteAll()
  for (const [status, rows] of [[403, reads], [200, { ...reads, "account-moves": [], "account-move-lines": [] }]] as const) {
    const settled = page.waitForResponse((response) => response.url().includes("account-move-lines"))
    await open(page, "", status, rows)
    await settled
    await page.waitForLoadState("networkidle")
    await expect(page.getByTestId("posted-activity")).toHaveCount(0)
    await page.unrouteAll()
  }
})
