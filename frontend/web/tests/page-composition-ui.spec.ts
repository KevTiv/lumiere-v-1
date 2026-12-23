import { expect, test, type Page } from "@playwright/test"

const errors = new WeakMap<Page, string[]>()
const apiRequests = new WeakMap<Page, string[]>()

test.use({ viewport: { width: 1440, height: 1100 } })
test.beforeEach(async ({ page }) => {
  const browserErrors: string[] = []
  const requests: string[] = []
  errors.set(page, browserErrors)
  apiRequests.set(page, requests)
  page.on("pageerror", (error) => browserErrors.push(error.message))
  page.on("console", (message) => {
    if (message.type() === "error") browserErrors.push(message.text())
  })
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.startsWith("/api/"))
      requests.push(request.url())
  })
  await page.goto("/page-composition")
  await expect(page.getByTestId("page-composition-fixture")).toHaveAttribute(
    "data-hydrated",
    "true",
  )
})
test.afterEach(async ({ page }) => {
  expect(errors.get(page), "Production editor has no browser errors").toEqual(
    [],
  )
  expect(
    apiRequests.get(page),
    "Synthetic adapter never calls ERP APIs",
  ).toEqual([])
})

test("gallery preview, adding, sizing and drag reorder persist through reload", async ({
  page,
}, testInfo) => {
  await page.getByRole("button", { name: "Edit page", exact: true }).click()
  await page.getByRole("button", { name: "Add widget", exact: true }).click()
  const gallery = page.getByRole("dialog", { name: "Add widget", exact: true })
  await gallery
    .getByRole("textbox", { name: "Search widgets" })
    .fill("Invoices by month")
  await expect(gallery.locator(".recharts-bar").first()).toBeVisible()
  await gallery.getByRole("combobox", { name: "New widget width" }).click()
  await page.getByRole("option", { name: "Full width", exact: true }).click()
  const galleryScreenshot = testInfo.outputPath("page-composition-gallery.png")
  await page.screenshot({ path: galleryScreenshot, fullPage: true })
  await testInfo.attach("Widget gallery", {
    path: galleryScreenshot,
    contentType: "image/png",
  })
  await gallery
    .getByRole("button", { name: "Add to page", exact: true })
    .click()

  const grid = page.getByTestId("page-composition-grid")
  const added = grid.locator('[data-widget-key="saved:101"]')
  await expect(added.locator(".recharts-bar").first()).toBeVisible()
  await page
    .getByRole("combobox", { name: "Width of Invoices by month" })
    .click()
  await page.getByRole("option", { name: "Wide", exact: true }).click()
  await page
    .getByRole("button", {
      name: "Move Invoices by month earlier",
      exact: true,
    })
    .click()
  await expect(grid.locator("[data-placement-id]").nth(4)).toHaveAttribute(
    "data-widget-key",
    "saved:101",
  )

  await grid.getByRole("button", { name: "Edit Open orders" }).hover()
  await grid
    .getByRole("button", { name: "Drag Open orders", exact: true })
    .dragTo(
      grid.getByRole("button", {
        name: "Edit Confirmed order value",
        exact: true,
      }),
      // Travel through the grip activation threshold before entering the target.
      { steps: 16 },
    )
  await expect(grid.locator("[data-placement-id]").first()).toHaveAttribute(
    "data-widget-key",
    "builtin:open-orders",
  )
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1)
  const editorScreenshot = testInfo.outputPath("page-composition-editor.png")
  await page.screenshot({ path: editorScreenshot, fullPage: true })
  await testInfo.attach("Edited page", {
    path: editorScreenshot,
    contentType: "image/png",
  })

  await page.getByRole("button", { name: "Done", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Edit page", exact: true }),
  ).toBeVisible()
  const snapshot = JSON.parse(
    (await page.getByTestId("fixture-saved-layout").textContent()) ?? "{}",
  )
  expect(snapshot.revision).toBe("1")
  expect(snapshot.value).toHaveLength(6)
  expect(snapshot.value[0].widgetId).toBe("open-orders")
  expect(
    snapshot.value.find(
      (widget: { widgetId: string }) => widget.widgetId === "101",
    ).width,
  ).toBe(8)
  await page.reload()
  await expect(page.getByTestId("page-composition-fixture")).toHaveAttribute(
    "data-hydrated",
    "true",
  )
  await expect(page.getByTestId("fixture-saved-layout")).toHaveText(
    JSON.stringify(snapshot),
  )
  await expect(
    page.getByText("Invoices by month", { exact: true }),
  ).toBeVisible()
})

test("assistant additions use the same cancellable draft and reset restores the template", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Simulate assistant add", exact: true })
    .click()
  await expect(
    page.getByRole("button", { name: "Done", exact: true }),
  ).toBeVisible()
  const grid = page.getByTestId("page-composition-grid")
  await expect(
    grid.locator('[data-widget-key="saved:102"] .recharts-pie'),
  ).toBeVisible()
  await expect(page.getByTestId("fixture-saved-layout")).toHaveText(
    '{"value":null,"revision":null}',
  )
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(
    page.getByText("Invoice payment status", { exact: true }),
  ).toHaveCount(0)

  await page
    .getByRole("button", { name: "Simulate assistant add", exact: true })
    .click()
  await page.getByRole("button", { name: "Done", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Edit page", exact: true }),
  ).toBeVisible()
  const saved = await page.getByTestId("fixture-saved-layout").textContent()
  await page.getByRole("button", { name: "Edit page", exact: true }).click()
  await page
    .getByRole("button", { name: "Reset to default", exact: true })
    .click()
  await expect(grid.locator('[data-widget-key="saved:102"]')).toHaveCount(0)
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(grid.locator('[data-widget-key="saved:102"]')).toHaveCount(1)
  await page.getByRole("button", { name: "Redo", exact: true }).click()
  await expect(grid.locator('[data-widget-key="saved:102"]')).toHaveCount(0)
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
  await expect(page.getByTestId("fixture-saved-layout")).toHaveText(saved ?? "")

  await page.getByRole("button", { name: "Edit page", exact: true }).click()
  await page
    .getByRole("button", { name: "Reset to default", exact: true })
    .click()
  await page.getByRole("button", { name: "Done", exact: true }).click()
  await expect(page.getByTestId("fixture-saved-layout")).toHaveText(
    '{"value":null,"revision":"2"}',
  )
  await page.reload()
  await expect(page.getByTestId("page-composition-fixture")).toHaveAttribute(
    "data-hydrated",
    "true",
  )
  await expect(
    page.getByText("Invoice payment status", { exact: true }),
  ).toHaveCount(0)
  await expect(
    page.getByText("Monthly order value", { exact: true }),
  ).toBeVisible()

  await page
    .getByRole("button", { name: "Simulate assistant request", exact: true })
    .click()
  const gallery = page.getByRole("dialog", { name: "Add widget", exact: true })
  await expect(
    gallery.getByRole("textbox", { name: "Search widgets" }),
  ).toHaveValue("")
  await expect(gallery).toContainText("Show invoice metrics on this page")
  await gallery.getByRole("button", { name: "Cancel", exact: true }).click()
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
})

test("native table accepts widgets immediately below it and remains movable at desktop and phone widths", async ({
  page,
}) => {
  const header = page.locator("header")
  await expect(
    header.getByRole("button", { name: "Edit page", exact: true }),
  ).toBeVisible()
  await header.getByRole("button", { name: "Edit page", exact: true }).click()
  await page.getByRole("button", { name: "Edit Sales orders" }).hover()
  await page
    .getByRole("button", { name: "Add widget below Sales orders", exact: true })
    .click()
  const gallery = page.getByRole("dialog", { name: "Add widget", exact: true })
  await gallery
    .getByRole("textbox", { name: "Search widgets" })
    .fill("Invoices by month")
  await gallery
    .getByRole("button", { name: "Add to page", exact: true })
    .click()
  const grid = page.getByTestId("page-composition-grid")
  const order = () =>
    grid
      .locator("[data-widget-key]")
      .evaluateAll((items) =>
        items.map((item) => item.getAttribute("data-widget-key")),
      )
  expect((await order()).slice(-2)).toEqual([
    "builtin:order-table",
    "saved:101",
  ])
  await page
    .getByRole("button", { name: "Edit Sales orders", exact: true })
    .click()
  await page
    .getByRole("button", { name: "Move Sales orders later", exact: true })
    .click()
  expect((await order()).slice(-2)).toEqual([
    "saved:101",
    "builtin:order-table",
  ])
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  expect((await order()).slice(-2)).toEqual([
    "builtin:order-table",
    "saved:101",
  ])
  await expect(
    page.getByRole("button", { name: "Remove Sales orders", exact: true }),
  ).toHaveCount(0)
  await page.getByRole("button", { name: "Done", exact: true }).click()
  await page.reload()
  await expect(
    header.getByRole("button", { name: "Edit page", exact: true }),
  ).toBeVisible()
  await expect(page.getByRole("table")).toContainText("SO-1042")
  await page.setViewportSize({ width: 390, height: 844 })
  await header.getByRole("button", { name: "Edit page", exact: true }).click()
  await expect(
    page.getByRole("button", {
      name: "Add widget below Sales orders",
      exact: true,
    }),
  ).toBeVisible()
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1)
  await page.getByRole("button", { name: "Cancel", exact: true }).click()
})

test("insertion below a KPI protects its row and accepts a companion chart, a heading and a responsive preview", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true })
  const grid = page.getByTestId("page-composition-grid")
  await button("Edit page").click()
  await button("Add widget below Confirmed order value").click()
  const gallery = page.getByRole("dialog")
  await expect(
    gallery.getByRole("button", { name: /^Invoices by month/ }),
  ).toHaveAttribute("aria-pressed", "true")
  const size = gallery.getByRole("combobox", { name: "New widget width" })
  const chart = gallery.getByTestId("library-preview")
  const half = await chart.evaluate((node) => node.clientWidth)
  await size.click()
  await page.getByRole("option", { name: "Full width" }).click()
  await expect
    .poll(() => chart.evaluate((node) => node.clientWidth))
    .toBeGreaterThan(half)
  await size.click()
  await page.getByRole("option", { name: "Half width" }).click()
  await button("Add to page").click()
  const geometry = () =>
    grid
      .locator("[data-placement-id]")
      .evaluateAll((items) =>
        items.map((node) => node.getBoundingClientRect().top),
      )
  const positions = await geometry()
  expect(positions[1]).toBe(positions[0])
  expect(positions[2]).toBe(positions[0])
  expect(positions[3]).toBeGreaterThan(positions[0]!)
  await page.getByLabel("Section name", { exact: true }).fill("Invoicing")
  await button("Apply section name").click()
  await expect(grid.getByRole("heading", { name: "Invoicing" })).toBeVisible()
  await button("Add beside").click()
  await expect(
    gallery.getByRole("button", { name: /^Invoice payment status/ }),
  ).toHaveAttribute("aria-pressed", "true")
  await button("Add to page").click()
  const pair = await geometry()
  expect(pair[3]).toBe(pair[4])
  await button("Preview").click()
  await button("Phone width").click()
  await expect(button("Edit Open orders")).toHaveCount(0)
  const stacked = await geometry()
  expect(stacked[1]).toBeGreaterThan(stacked[0]!)
  await expect(page.getByTestId("fixture-saved-layout")).toHaveText(
    '{"value":null,"revision":null}',
  )
  await button("Back to editing").click()
  await button("Done").click()
  await button("Edit page").waitFor()
  await page.reload()
  await expect(grid.getByRole("heading", { name: "Invoicing" })).toBeVisible()
  const saved = await geometry()
  expect(saved[3]).toBe(saved[4])
})

test("keyboard sorting keeps focus through undo and redo across row changes", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true })
  await button("Edit page").click()
  const grip = button("Drag Open orders")
  const first = page
    .getByTestId("page-composition-grid")
    .locator("[data-placement-id]")
    .first()
  await grip.focus()
  await page.keyboard.press("Space")
  await expect(grip).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("ArrowLeft")
  // The keyboard sensor moves the widget before the drop target updates.
  await expect(first).toHaveAttribute("data-drop-target", "true")
  await page.keyboard.press("Space")
  await expect(first).toHaveAttribute("data-widget-key", "builtin:open-orders")
  await expect(grip).toBeFocused()
  await page.keyboard.press("Control+z")
  await expect(first).toHaveAttribute(
    "data-widget-key",
    "builtin:confirmed-order-value",
  )
  await expect(grip).toBeFocused()
  await page.keyboard.press("Control+Shift+z")
  await expect(first).toHaveAttribute("data-widget-key", "builtin:open-orders")
  await expect(grip).toBeFocused()
  await button("Add widget").click()
  await page.getByRole("combobox", { name: "Placement" }).click()
  await page.getByRole("option", { name: "Top of page" }).click()
  await button("Add to page").click()
  await expect(first).toHaveAttribute("data-widget-key", "saved:101")
})

test("resize snaps and undoes in one step, and phone settings modify the same draft", async ({
  page,
}) => {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true })
  await button("Edit page").click()
  const handle = button("Resize Confirmed order value")
  const bounds = await handle.boundingBox()
  if (!bounds) throw new Error("Missing resize handle")
  await page.mouse.move(bounds.x + 10, bounds.y + 10)
  await page.mouse.down()
  await page.mouse.move(bounds.x + 155, bounds.y + 10, { steps: 8 })
  await page.mouse.up()
  const width = page.getByRole("combobox", {
    name: "Width of Confirmed order value",
  })
  await expect(width).toContainText("Half width")
  await button("Undo").click()
  await expect(width).toContainText("Third width")
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("complementary")).toHaveCount(0)
  if (await page.getByRole("dialog").count())
    await page.keyboard.press("Escape")
  await button("Edit Open orders").click()
  const sheet = page.getByRole("dialog", { name: "Widget settings" })
  await sheet.getByLabel("Minimum height").click()
  await page.getByRole("option", { name: "320 px" }).click()
  await sheet.getByLabel("Start a new row").check()
  await page.keyboard.press("Escape")
  await expect(sheet).toHaveCount(0)
  await button("Done").click()
  await button("Edit page").waitFor()
  await expect(page.getByTestId("fixture-saved-layout")).toContainText(
    '"minHeight":320',
  )
  await expect(page.getByTestId("fixture-saved-layout")).toContainText(
    '"startRow":true',
  )
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBe(0)
})
