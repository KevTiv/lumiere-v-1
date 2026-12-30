import { expect, test, type Locator, type Page } from "@playwright/test"

/** Assert the actual layout owner; document width misses clipped/nested overflow. */
async function expectContained(owner: Locator, children?: Locator) {
  await expect(owner).toBeVisible()
  await expect
    .poll(() => owner.evaluate((element) => element.scrollWidth - element.clientWidth), {
      message: owner.toString(),
    })
    .toBeLessThanOrEqual(1)
  if (children) {
    for (const child of await children.all()) {
      if (!(await child.isVisible())) continue
      // Sheets animate into place; compare fresh bounds until the layout settles.
      await expect.poll(async () => {
        const bounds = await owner.boundingBox()
        const childBounds = await child.boundingBox()
        return !!bounds && !!childBounds
          && childBounds.x >= bounds.x - 1
          && childBounds.x + childBounds.width <= bounds.x + bounds.width + 1
      }, { message: `${child.toString()} must fit within ${owner.toString()}` }).toBe(true)
    }
  }
}

async function openFixture(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await page.route("**/api/**", (route) => {
    // Only browser reads are allowed in this fixture; never execute ERP mutations.
    if (route.request().method() !== "GET") return route.abort()
    return route.fulfill({
      json: { data: [{ id: 1, name: "X".repeat(220), state: "open", amount: 10 }] },
    })
  })
  await page.goto("/overflow", { waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("overflow-fixture-ready")).toHaveAttribute("data-hydrated", "true", { timeout: test.info().timeout })
  await expect(page.getByTestId("entity-action-Create")).toBeVisible()
}

for (const scenario of [
  { viewport: 320, panel: "240", fontSize: "100%" },
  { viewport: 390, panel: "320", fontSize: "100%" },
  { viewport: 1280, panel: "560", fontSize: "100%" },
  { viewport: 1280, panel: "240", fontSize: "200%" },
]) {
  test(`card content fits ${scenario.panel}px panels at ${scenario.fontSize} text on ${scenario.viewport}px screens`, { tag: "@card-fit" }, async ({ page }) => {
    await openFixture(page, scenario.viewport)
    await page.getByLabel("Panel width").selectOption(scenario.panel)
    await page.evaluate((size) => { document.documentElement.style.fontSize = size }, scenario.fontSize)
    const sample = page.getByTestId("card-stress-sample")
    // Check descendants too: overflow-hidden on a parent must not conceal a broken layout.
    for (const owner of await sample.locator('[data-slot="card"], [data-slot="card-header"], [data-slot="card-action"], [data-slot="card-content"], [data-slot="card-footer"], [data-testid^="stress-"], [data-testid="kpi-tile-stress"], [data-testid^="kanban-card-"]').all()) {
      await expectContained(owner, owner.locator("p, h4, button, [data-slot=badge]"))
    }
    for (const text of await sample.locator("p:not(.truncate), h4, [data-slot=card-title], [data-slot=card-description], [data-slot=empty-title], [data-slot=empty-description]").all()) {
      await expectContained(text)
    }
    const label = page.getByTestId("kpi-tile-stress").locator("span").first()
    await expect(label).toHaveAttribute("title", /unbroken/)
    expect(await label.evaluate((el) => getComputedStyle(el).textOverflow)).toBe("ellipsis")
    expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    await expect(sample.locator('[data-slot=card-description]')).toHaveText(/unbroken/)
    const description = sample.locator('[data-slot=card-description]')
    expect(await description.evaluate((el) => el.clientHeight > parseFloat(getComputedStyle(el).lineHeight))).toBe(true)
    await page.getByTestId("stress-card").getByRole("button").press("Enter")
    await expect(page.getByTestId("last-action")).toHaveText("card-action")
    await page.getByTestId("kpi-tile-stress").press("Enter")
    await expect(page.getByTestId("last-action")).toHaveText("kpi-tile")
    await sample.screenshot({ path: test.info().outputPath("card-content.png") })
  })
}

test("loading, long badges and empty actions fit narrow panels at both densities", { tag: "@card-fit" }, async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" })
  await openFixture(page, 320)
  await page.getByLabel("Panel width").selectOption("240")
  const panel = page.getByTestId("page-states")
  const badge = panel.locator('[data-slot="badge"]')
  const workspace = panel.getByRole("status", { name: "Loading workspace" })
  const record = panel.getByRole("status", { name: "Loading record" })
  for (const [density, gap] of [["compact", "12px"], ["comfortable", "16px"]] as const) {
    await page.evaluate((choice) => { document.documentElement.dataset.density = choice }, density)
    for (const state of [workspace, record]) {
      await expect(state).toHaveAttribute("aria-busy", "true")
      const blocks = state.locator('[data-slot="skeleton"]')
      await expect(blocks.first()).toHaveCSS("animation-name", "none")
      await expect(state.locator(":scope > *").first()).toHaveCSS("margin-bottom", gap)
      await expectContained(state, blocks)
    }
    await expectContained(panel, panel.locator("button, [data-slot=badge]"))
    await expectContained(badge)
    expect(await badge.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(1)
    await expect(panel.getByTestId("new-order")).toHaveAttribute("data-variant", "default")
    await expect(panel.getByTestId("import-orders")).toHaveAttribute("data-variant", "ghost")
  }
  await panel.getByTestId("import-orders").press("Enter")
  await expect(page.getByTestId("last-action")).toHaveText("import-orders")
})

test("dashboard and board spacing follows density without clipping values or losing keyboard actions", { tag: "@card-fit" }, async ({ page }) => {
  await openFixture(page, 1280)
  await page.getByLabel("Panel width").selectOption("320")
  const stat = page.getByTestId("stress-stat-0")
  const metric = stat.getByText("RWF 123,456,789,012,345.67", { exact: true })
  const card = page.getByTestId("kanban-card-stress")
  const value = page.getByTestId("kpi-tile-stress-value")
  for (const [density, panel, item, font] of [
    ["comfortable", "16px", "12px", "24px"],
    ["compact", "12px", "8px", "20px"],
  ] as const) {
    await page.evaluate((choice) => { document.documentElement.dataset.density = choice }, density)
    await expect(stat).toHaveCSS("padding-top", panel)
    await expect(metric).toHaveCSS("font-size", font)
    await expect(card).toHaveCSS("padding-top", item)
    await expectContained(stat, metric)
    await expectContained(value)
    await expectContained(card, card.locator("h4, [data-slot=badge]"))
  }
  await card.press("Enter")
  await expect(page.getByTestId("last-action")).toHaveText("kanban-card")
  await stat.press("Enter")
  await expect(page.getByTestId("last-action")).toHaveText("stat-card")
})

for (const width of [320, 390, 768, 1280]) {
  test(`shared layouts contain long content at ${width}px`, async ({ page }) => {
    await openFixture(page, width)
    const toolbar = page.getByTestId("entity-table-toolbar")
    await expectContained(toolbar, toolbar.locator("button, input"))
    await expectContained(page.getByTestId("entity-active-filters"))
    await page.getByTestId("entity-action-Long").focus()
    await page.keyboard.press("Enter")
    await expect(page.getByTestId("last-action")).toHaveText("Long")
    await page.getByTestId("entity-select-row-1").click()
    await expectContained(page.getByTestId("entity-selection-actions"))
    await page.getByTestId("entity-action-selected").click()
    await expect(page.getByTestId("last-action")).toHaveText("selected")

    const detail = page.getByTestId("detail-sample")
    await expectContained(detail, detail.locator("dd"))
    await expectContained(detail.locator('[data-slot="badge"]'))
    await expect(detail.locator("dd").first()).toContainText("unbroken".repeat(32))
    const attachments = page.getByTestId("record-attachments-panel")
    await expectContained(attachments, attachments.locator("li, a, input, button"))
    await expect(attachments.getByRole("link")).toHaveAttribute("href", /unbroken/)

    // A board/table can scroll deliberately; each card and its children must still fit.
    const board = page.getByTestId("entity-board-readonly")
    const card = page.getByTestId("entity-board-card-1")
    await expectContained(card, card.locator("h4, span"))
    await expectContained(card.locator('[data-slot="badge"]'))
    await expect
      .poll(() => board.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(true)
    await board.evaluate((element) => {
      element.scrollLeft = element.scrollWidth
    })
    await expect.poll(() => board.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    const table = page.getByTestId("toolbar-sample").locator('[data-slot="table-container"]')
    await expect
      .poll(() => table.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(true)

    await expectContained(page.getByTestId("entity-pivot-chart"))
    await expectContained(page.locator("main"))
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth))
      .toBeLessThanOrEqual(1)
  })

  test(`record sheet tabs remain reachable at ${width}px`, async ({ page }) => {
    await openFixture(page, width)
    const opener = page.getByRole("button", { name: "Open record sheet", exact: true })
    await opener.click()
    const dialog = page.getByRole("dialog")
    const tabs = dialog.getByRole("tablist", { name: "Record views" })
    await expectContained(dialog)
    await dialog.evaluate(async (element) => {
      await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
    })
    if (width < 640) {
      // On a phone the strip is one line that scrolls sideways inside the sheet.
      const strip = (await tabs.boundingBox())!
      const sheet = (await dialog.boundingBox())!
      expect(strip.x).toBeGreaterThanOrEqual(sheet.x - 1)
      expect(strip.x + strip.width).toBeLessThanOrEqual(sheet.x + sheet.width + 1)
      const middles = await tabs.getByRole("tab").evaluateAll((items) => items.map((item) => {
        const box = item.getBoundingClientRect()
        return box.top + box.height / 2
      }))
      expect(Math.max(...middles) - Math.min(...middles)).toBeLessThan(2)
    } else await expectContained(tabs, tabs.getByRole("tab"))
    await tabs.getByRole("tab", { name: "Overview", exact: true }).focus()
    await page.keyboard.press("End")
    const history = tabs.getByRole("tab", { name: "History & sources", exact: true })
    await expect(history).toBeFocused()
    await page.keyboard.press("Enter")
    await expect(history).toHaveAttribute("aria-selected", "true")
    await expect(history).toBeInViewport({ ratio: 1 })
    const tabBounds = await tabs.boundingBox()
    const panel = await dialog.getByRole("tabpanel", { name: "History & sources" }).boundingBox()
    expect(panel!.y).toBeGreaterThanOrEqual(tabBounds!.y + tabBounds!.height - 1)
    await page.keyboard.press("Escape")
    await expect(dialog).toBeHidden()
    await expect(opener).toBeFocused()
  })
}

test("narrow nested panels stay contained on a wide screen and under text enlargement", async ({
  page,
}) => {
  await openFixture(page, 1280)
  await page.getByLabel("Panel width").selectOption("240")
  await page.getByRole("button", { name: "Toggle sidebar", exact: true }).click()
  await page.evaluate(() => {
    document.documentElement.style.fontSize = "200%"
  })
  await expect(page.getByLabel("Panel width")).toHaveValue("240")
  await expectContained(page.getByTestId("entity-table-toolbar"))
  await expectContained(page.getByTestId("detail-sample"))
  await expectContained(page.getByTestId("record-attachments-panel"))
  await expectContained(page.getByTestId("entity-pivot-chart"))
})

for (const { height, short } of [{ height: 600, short: false }, { height: 340, short: true }]) {
  test(`calendar sheet keeps its actions and long content reachable at 390x${height}`, { tag: "@aside-fit" }, async ({ page }) => {
    await openFixture(page, 390)
    await page.setViewportSize({ width: 390, height })
    await page.getByRole("button", { name: "Open calendar event", exact: true }).click()
    const sheet = page.getByRole("dialog", { name: "Quarterly operating review with external attendees" })
    const body = sheet.locator('[data-slot="sheet-body"]')
    const edit = sheet.getByRole("button", { name: "Edit", exact: true })
    const close = sheet.getByRole("button", { name: "Close", exact: true })
    await expectContained(sheet)
    await expectContained(body)
    await expectInViewport(page, close)

    const scrollRegion = short ? sheet : body
    if (!short) await expectInViewport(page, edit)
    await expect.poll(() => scrollRegion.evaluate((element) => element.scrollHeight - element.clientHeight)).toBeGreaterThan(1)
    const relatedRecord = sheet.getByText("Quarterly review project", { exact: true })
    await relatedRecord.scrollIntoViewIfNeeded()
    await expect(relatedRecord).toBeInViewport({ ratio: 1 })
    if (short) {
      await edit.scrollIntoViewIfNeeded()
    } else {
      await expectInViewport(page, close)
    }
    await expectInViewport(page, edit)
    await edit.click()
    await expect(sheet).toBeHidden()
    await expect(page.getByTestId("last-action")).toHaveText("event edited")
  })
}

test.describe("touch date drawer", () => {
  test.use({ hasTouch: true, isMobile: true })

  test("fits a short phone and dismisses before the parent sheet", { tag: "@aside-fit" }, async ({ page }) => {
    await openFixture(page, 320)
    await page.setViewportSize({ width: 320, height: 340 })
    const opener = page.getByRole("button", { name: "Open date sheet", exact: true })
    await opener.click()
    const sheet = page.getByTestId("date-sheet")
    const input = sheet.getByRole("textbox", { name: "Scheduled date" })
    const initialDate = await input.inputValue()
    const trigger = sheet.getByRole("button", { name: "Open calendar", exact: true })
    await trigger.click()
    const drawer = page.locator('[data-slot="drawer-content"]')
    await expectContained(drawer)
    const shortcut = drawer.getByRole("button", { name: "End of month", exact: true })
    await shortcut.scrollIntoViewIfNeeded()
    await expect(shortcut).toBeInViewport({ ratio: 1 })

    await page.keyboard.press("Escape")
    await expect(drawer).toBeHidden()
    await expect(sheet).toBeVisible()
    await expect(input).toHaveValue(initialDate)
    await expect(trigger).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(sheet).toBeHidden()
    await expect(opener).toBeFocused()
  })
})

test("query builder added filters fit the panel and remain removable", async ({ page }) => {
  await openFixture(page, 1280)
  await page.getByTestId("qb-model").click()
  await page.getByRole("option", { name: "Sale Order", exact: true }).click()
  await expect(page.getByTestId("qb-source-row-count")).toContainText("1")
  await page.getByRole("button", { name: "Add filter", exact: true }).click()
  const filter = page.getByTestId("qb-filter-row")
  await filter.getByRole("combobox", { name: "Field", exact: true }).click()
  await page.getByRole("option", { name: "Name", exact: true }).click()
  await filter.getByRole("combobox", { name: "Operator", exact: true }).click()
  await page.getByRole("option", { name: "in (comma-separated)", exact: true }).click()
  await filter.getByRole("textbox", { name: "Value", exact: true }).fill("value".repeat(50))
  for (const width of ["240", "560", "1200"]) {
    await page.getByLabel("Panel width").selectOption(width)
    await expectContained(filter, filter.locator("button, input"))
    await expectContained(page.getByTestId("query-builder"))
  }
  await filter.getByRole("button", { name: "Remove filter", exact: true }).focus()
  await page.keyboard.press("Enter")
  await expect(filter).toHaveCount(0)
})

test("read-only action/tab changes preserve access to the remaining content", async ({ page }) => {
  await openFixture(page, 390)
  await page.getByRole("button", { name: "Toggle read-only", exact: true }).click()
  await expect(page.getByTestId("entity-action-Create")).toHaveCount(0)
  await expectContained(page.getByTestId("entity-table-toolbar"))
  await page.getByRole("button", { name: "Open record sheet", exact: true }).click()
  await expect(page.getByRole("tab", { name: "Privileged", exact: true })).toHaveCount(0)
  await page.getByRole("tab", { name: "Offboarding", exact: true }).click()
  // The previous panel stays mounted (inert) while its exit transition runs.
  await expect(page.getByRole("tabpanel", { name: "Offboarding", exact: true })).toHaveText("Offboarding content")
})

for (const mode of ["floating", "docked"] as const) {
  test(`${mode} chat contains long messages and preserves newlines`, async ({ page }) => {
    await openFixture(page, 1280)
    await page.getByRole("button", { name: `Open ${mode} chat`, exact: true }).click()
    const message = page.getByTestId("erp-ai-chat-message-assistant")
    await expectContained(message, message.locator("p"))
    await expect(message.locator("p")).toHaveText(/unbroken.*\nPreserved newline/)
    expect(
      await message.locator("p").evaluate((element) => getComputedStyle(element).whiteSpace)
    ).toBe("pre-wrap")
  })
}

async function expectInViewport(page: Page, locator: Locator) {
  await expect(locator).toBeVisible()
  const viewport = page.viewportSize()!
  await expect.poll(async () => {
    const box = await locator.boundingBox()
    return !!box && box.x >= -1 && box.y >= -1
      && box.x + box.width <= viewport.width + 1
      && box.y + box.height <= viewport.height + 1
  }, { message: `${locator.toString()} must fit in the viewport` }).toBe(true)
}

for (const viewport of [
  { width: 390, height: 600 },
  { width: 390, height: 844 },
  { width: 1440, height: 720 },
  { width: 1440, height: 900 },
]) {
  test(`plain dialog stress keeps content and confirmation reachable at ${viewport.width}x${viewport.height}`, { tag: "@dialog-fit" }, async ({ page }) => {
    await openFixture(page, viewport.width)
    await page.setViewportSize(viewport)
    const opener = page.getByRole("button", { name: "Open stressed plain dialog", exact: true })
    await opener.click()
    const dialog = page.getByTestId("plain-stress-dialog")
    await page.screenshot({ path: test.info().outputPath("plain-dialog-initial.png") })
    await expectInViewport(page, dialog)
    await expectContained(dialog)
    await expectInViewport(page, dialog.getByRole("button", { name: "Close", exact: true }))
    const lastRow = dialog.getByTestId("plain-stress-row-19")
    await lastRow.scrollIntoViewIfNeeded()
    await expectInViewport(page, lastRow)
    const confirm = dialog.getByTestId("plain-stress-confirm")
    await confirm.scrollIntoViewIfNeeded()
    await expectInViewport(page, confirm)
    await confirm.focus()
    await page.keyboard.press("Enter")
    await expect(dialog).toBeHidden()
    await expect(opener).toBeFocused()
  })

  test(`form dialog stress retains edits and reachable actions after failed save at ${viewport.width}x${viewport.height}`, { tag: "@dialog-fit" }, async ({ page }) => {
    await openFixture(page, viewport.width)
    await page.setViewportSize(viewport)
    if (viewport.width === 390 && viewport.height === 600) {
      await page.evaluate(() => { document.documentElement.style.fontSize = "150%" })
    }
    const opener = page.getByRole("button", { name: "Open stressed form dialog", exact: true })
    await opener.click()
    const dialog = page.getByTestId("form-modal-overflow-stress")
    const save = dialog.getByTestId("form-submit-overflow-stress")
    const close = dialog.getByRole("button", { name: "Close", exact: true })
    const body = dialog.locator("[data-form-body]")
    await page.screenshot({ path: test.info().outputPath("form-dialog-initial.png") })
    await expectInViewport(page, dialog)
    await expectContained(dialog, dialog.locator("[data-slot=dialog-close], button[type=submit]"))
    await expectContained(body)
    await expectInViewport(page, save)
    await expectInViewport(page, close)
    for (const action of await dialog.locator("[data-form-actions] button").all()) {
      await expect.poll(() => action.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)
    }

    const first = dialog.getByTestId("form-field-reference-0")
    await first.fill("Unsaved commercial reference")
    const last = dialog.getByTestId("form-field-reference-19")
    await last.fill("")
    await save.click()
    await expect(last).toBeFocused()
    await expect(last).toHaveAttribute("aria-invalid", "true")
    await expect(last).toBeInViewport({ ratio: 1 })
    await expect(body.getByText("This field is required", { exact: true })).toBeInViewport()
    await last.fill("Last field remains reachable")
    await expectInViewport(page, last)
    expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
    await expectInViewport(page, save)
    await save.click()
    await expect(dialog.getByRole("alert")).toContainText("The example save was rejected")
    await page.screenshot({ path: test.info().outputPath("form-dialog-rejected-save.png") })
    await expectInViewport(page, dialog)
    await expectContained(dialog, dialog.locator("[data-slot=dialog-close], button[type=submit]"))
    await expectContained(body)
    await expectInViewport(page, save)
    await expectInViewport(page, close)
    await expect(save).toBeEnabled()
    await expect(first).toHaveValue("Unsaved commercial reference")
    await expect(last).toHaveValue("Last field remains reachable")
    await expect.poll(() => body.evaluate((element) => element.clientHeight)).toBeGreaterThan(40)
    await last.scrollIntoViewIfNeeded()
    await expectInViewport(page, last)
    await close.click()
    const discard = page.getByTestId("discard-changes-dialog")
    await expectInViewport(page, discard)
    await discard.getByTestId("discard-changes-keep").click()
    await expect(discard).toBeHidden()
    await expect(last).toHaveValue("Last field remains reachable")
    await close.click()
    await page.getByTestId("discard-changes-confirm").click()
    await expect(dialog).toBeHidden()
    await expect(opener).toBeFocused()
  })
}

test("short form dialog scrolls as a whole and keeps validation and discard reachable", { tag: "@dialog-fit" }, async ({ page }) => {
  await openFixture(page, 390)
  await page.setViewportSize({ width: 390, height: 340 })
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%" })

  const opener = page.getByRole("button", { name: "Open stressed form dialog", exact: true })
  await opener.click()
  const dialog = page.getByTestId("form-modal-overflow-stress")
  const save = dialog.getByTestId("form-submit-overflow-stress")
  const close = dialog.getByRole("button", { name: "Close", exact: true })
  const body = dialog.locator("[data-form-body]")

  await expectInViewport(page, dialog)
  await expect(body).toHaveCSS("overflow-y", "visible")
  expect(await dialog.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true)
  await body.getByTestId("form-field-reference-0").fill("Unsaved reference")
  const last = body.getByTestId("form-field-reference-19")
  await last.fill("")
  await save.scrollIntoViewIfNeeded()
  await expectInViewport(page, save)
  await save.click()
  await expect(last).toBeFocused()
  await expect(last).toBeInViewport({ ratio: 1 })
  await expect(body.getByText("This field is required", { exact: true })).toBeVisible()

  await close.scrollIntoViewIfNeeded()
  await expectInViewport(page, close)
  await close.click()
  const discard = page.getByTestId("discard-changes-dialog")
  await expectInViewport(page, discard)
  await expect(discard.getByTestId("discard-changes-keep")).toBeFocused()
  await discard.getByTestId("discard-changes-confirm").click()
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
})

test("bounded dialog fallback keeps the body and footer reachable at 390x340", { tag: "@dialog-fit" }, async ({ page }) => {
  await openFixture(page, 390)
  await page.setViewportSize({ width: 390, height: 340 })
  await page.evaluate(() => { document.documentElement.style.fontSize = "150%" })

  const opener = page.getByRole("button", { name: "Open stressed bounded dialog", exact: true })
  await opener.press("Enter")
  const dialog = page.getByTestId("plain-stress-dialog")
  const body = dialog.getByTestId("plain-stress-body")
  await expectInViewport(page, dialog)
  await expectContained(dialog)
  await expect(dialog.getByRole("button", { name: "Close", exact: true })).toBeInViewport({ ratio: 1 })
  await expect.poll(() => dialog.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeGreaterThan(0)
  await expect.poll(() => body.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1)

  const last = body.getByTestId("plain-stress-row-19")
  await last.scrollIntoViewIfNeeded()
  await expect(last).toBeInViewport()
  const confirm = dialog.getByTestId("plain-stress-confirm")
  await confirm.scrollIntoViewIfNeeded()
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await confirm.press("Enter")
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
})

test("wide import dialog scrolls preview columns locally and keeps confirmation reachable", { tag: "@dialog-fit" }, async ({ page }) => {
  const longHeading = "registered_company_name".repeat(12)
  const headers = ["name", longHeading, "primary_contact_email", "business_phone_number", "registered_business_address", "company_registration_reference"]
  const values = ["Synthetic Contact", "Synthetic Trading Company", "contact@example.test", "5550123", "123 Example Street", "Historical registration 2023"]
  const safety = { findings: [], blocked_cell_count: 0, is_safe_for_ai: true }
  await openFixture(page, 390)
  await page.setViewportSize({ width: 390, height: 560 })
  await page.route("**/api/query/import-mapping-templates", (route) => route.fulfill({ json: { data: [] } }))
  await page.route("**/api/ai/import/analyze", (route) => route.fulfill({
    json: {
      target_entity: "contact",
      mappings: headers.map((header) => ({ source_column: header, target_field: header, confidence: 1 })),
      unmapped_source_columns: [],
      unmapped_target_fields: [],
      metadata_suggestions: [],
      structure: {
        column_count: headers.length, sample_row_count: 1, duplicate_headers: [], empty_columns: [], delimiter_hint: ",",
      },
      safety,
      warnings: [],
    },
  }))
  await page.route("**/api/ai/import/preview", (route) => route.fulfill({
    json: {
      target_entity: "contact",
      rows: [Object.fromEntries(headers.map((header, index) => [header, values[index]]))],
      validation_errors: [],
      safety,
      warnings: [],
    },
  }))

  const opener = page.getByRole("button", { name: "Open wide import wizard", exact: true })
  await opener.press("Enter")
  const dialog = page.getByRole("dialog", { name: "Review a wide historical contact import", exact: true })
  const body = dialog.locator("[data-slot=dialog-body]")
  await dialog.getByLabel("CSV file", { exact: true }).setInputFiles({
    name: "synthetic-historical-contacts.csv",
    mimeType: "text/csv",
    buffer: Buffer.from([headers.join(","), values.join(",")].join("\n")),
  })
  await dialog.getByRole("button", { name: "Analyze columns", exact: true }).click()
  const mapping = dialog.getByRole("region", { name: "Map columns", exact: true })
  const source = mapping.getByRole("cell", { name: longHeading, exact: true })
  const target = mapping.getByRole("combobox", { name: longHeading, exact: true })
  for (const { width, fontSize } of [
    { width: 390, fontSize: "100%" },
    { width: 320, fontSize: "100%" },
    { width: 320, fontSize: "200%" },
  ]) {
    await page.setViewportSize({ width, height: 560 })
    await page.evaluate((size) => { document.documentElement.style.fontSize = size }, fontSize)
    await source.scrollIntoViewIfNeeded()
    await expect.poll(() => source.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await target.scrollIntoViewIfNeeded()
    await expect(target).toBeInViewport()
    await expect(target).toBeEnabled()
    await expectContained(body)
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = "" })
  await page.setViewportSize({ width: 390, height: 560 })
  await dialog.getByRole("button", { name: "Preview import", exact: true }).click()

  const preview = dialog.getByRole("region", { name: "Preview import", exact: true })
  const lastColumn = preview.getByRole("columnheader", { name: "company_registration_reference", exact: true })
  const confirm = dialog.getByRole("button", { name: "Confirm import", exact: true })
  const close = dialog.getByRole("button", { name: "Close", exact: true })
  await expectInViewport(page, dialog)
  await expectContained(dialog, dialog.locator("[data-slot=dialog-close], [data-slot=dialog-footer] button"))
  await expectContained(body)
  await expect(close).toBeInViewport({ ratio: 1 })
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await expect(confirm).toBeEnabled()
  await expect(lastColumn).not.toBeInViewport()
  await expect.poll(() => preview.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(0)

  await preview.focus()
  await preview.press("ArrowRight")
  await expect.poll(() => preview.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0)
  await lastColumn.scrollIntoViewIfNeeded()
  await expect(lastColumn).toBeInViewport()
  await expectContained(dialog)
  await expect(confirm).toBeInViewport({ ratio: 1 })
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()
  await expect(opener).toBeFocused()
  await expect(page.getByTestId("last-action")).not.toContainText("import confirmed")
})

test("form picker stays in its own Escape layer and keeps the edited draft", { tag: "@dialog-fit" }, async ({ page }) => {
  await openFixture(page, 390)
  await page.setViewportSize({ width: 390, height: 600 })
  await page.getByRole("button", { name: "Open stressed form dialog", exact: true }).click()
  const dialog = page.getByTestId("form-modal-overflow-stress")
  const customer = dialog.getByTestId("form-field-customer")
  await customer.scrollIntoViewIfNeeded()
  await customer.click()
  const search = page.getByPlaceholder("Search...", { exact: true })
  await search.fill("International")
  const option = page.getByRole("option", { name: /International customer/ })
  await expectInViewport(page, option)
  await expectContained(page.getByRole("listbox"))
  await page.keyboard.press("Escape")
  await expect(search).toBeHidden()
  await expect(dialog).toBeVisible()
  await expect(customer).toBeFocused()
  await customer.click()
  await page.getByPlaceholder("Search...", { exact: true }).fill("International")
  await page.getByRole("option", { name: /International customer/ }).click()
  await expect(customer).toContainText("International customer")
  await page.keyboard.press("Escape")
  await expect(page.getByTestId("discard-changes-dialog")).toBeVisible()
  await page.getByTestId("discard-changes-keep").click()
  await expect(customer).toContainText("International customer")
})
