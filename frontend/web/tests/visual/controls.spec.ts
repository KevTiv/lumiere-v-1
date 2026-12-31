import { expect, test } from "@playwright/test"
import { controlDefects, open, openModule, sameRow } from "./support"

// French labels are usually the longest. Each page is measured as a whole, so a
// new control is covered without a test of its own.
// Company setup and account preferences are left out: they choose their own language.
const pages = [
  "module-insights", "products", "product-fleet", "accounting", "sales", "subscriptions", "operations",
  "work-board", "navigation", "reports-workspace", "order-flow",
  ...["pos", "pos-choose", "pos-pending", "tasks", "helpdesk", "manufacturing", "proposals", "crm-work"]
    .map((view) => `module-review?view=${view}`),
]

for (const language of ["en", "fr"]) {
  for (const path of pages) {
    test(`controls on ${path} are level and readable in ${language}`, async ({ page }) => {
      // At this width the CRM "Today" card needs two lines while its neighbours need one.
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto(`/${path}${path.includes("?") ? "&" : "?"}lang=${language}`, { waitUntil: "domcontentloaded" })
      await expect(page.locator("html")).toHaveAttribute("data-fixture-ready", "true", { timeout: 60_000 })
      await expect(page.locator("html")).toHaveAttribute("lang", language)
      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => controlDefects(page)).toEqual([])
    })
  }
}

for (const density of ["compact", "comfortable"]) {
  test(`register panes share their divider lines at ${density} density`, async ({ page }) => {
    const register = await openModule(page, "pos-choose")
    await page.locator("html").evaluate((root, value) => { root.dataset.density = value }, density)
    await sameRow(register.getByTestId("pos-search-row"), register.getByTestId("pos-cart-header"))
    await sameRow(register.getByTestId("pos-category-row"), register.getByTestId("pos-session-row"))
  })
}

test("the control check reports stacked arrows, uneven neighbours, uneven cards and cut labels", async ({ page }) => {
  await open(page, "/module-insights", "module-insights-disclosure")
  await page.evaluate(() => {
    document.body.innerHTML = `
      <details><summary style="list-style:inside disclosure-closed"><span style="display:block">Stacked</span></summary></details>
      <div style="display:flex"><button style="height:28px">Short</button><button style="height:32px">Tall</button></div>
      <div style="display:grid;grid-template-columns:1fr 1fr;align-items:start"><p style="border:1px solid">One</p><p style="border:1px solid">Two<br>lines</p></div>
      <button><span style="display:block;width:40px;overflow:hidden;white-space:nowrap">A long label that is cut</span></button>`
  })
  const defects = await controlDefects(page)
  for (const kind of ["stacked arrow", "uneven:", "uneven cards", "cut off"]) expect(defects.join("\n")).toContain(kind)
})
