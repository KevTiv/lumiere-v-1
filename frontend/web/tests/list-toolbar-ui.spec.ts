import { expect, test, type Locator } from "@playwright/test"
import { financeRowGeometry } from "./finance-row-geometry"

test.use({ hasTouch: true })

for (const width of [320, 390, 768, 1440]) {
  test(`shared list controls preserve work at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000)
    await page.setViewportSize({ width, height: width < 768 ? 844 : 1000 })
    const apiRequests: string[] = []
    page.on("request", (request) => {
      if (new URL(request.url()).pathname.startsWith("/api/")) apiRequests.push(request.url())
    })
    await page.addInitScript(() => localStorage.setItem("lumiere-density", "comfortable"))
    await page.goto("/list-toolbar", { waitUntil: "domcontentloaded" })
    expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)
    // SSR is visible before cold client chunks finish loading. Give hydration its
    // own bounded budget while keeping the interaction assertions at 5 seconds.
    await expect(page.getByTestId("toolbar-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
    const generic = page.getByRole("region", { name: "Generic records", exact: true })
    const search = generic.getByRole("textbox", { name: "Search records", exact: true })
    const settings = generic.getByRole("button", { name: "View settings", exact: true })
    const status = generic.getByRole("group", { name: "Status", exact: true })
    const allStatusSegment = generic.getByTestId("entity-status-segment-state-__all__")
    for (const control of [search, status, allStatusSegment, settings,
      ...["List", "Board", "Summary"].map((name) => generic.getByRole("button", { name, exact: true }))]) {
      await expect(control).toBeVisible()
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    if (width >= 768) {
      const controls = await geometry([status, search, settings])
      expect(controls[0]!.y).toBeCloseTo(controls[1]!.y, 0)
      expect(controls[0]!.y).toBeCloseTo(controls[2]!.y, 0)
    }
    await expect(generic.getByTestId("entity-row-40")).toBeVisible()
    await expect(generic.getByTestId("entity-row-1")).toHaveCount(0)
    await expect(generic.getByTestId("table-density")).toBeHidden()
    await search.fill("Synthetic order 1")
    await expect(generic.locator('tr[data-testid^="entity-row-"]')).toHaveCount(11)
    const clearSearch = generic.getByRole("button", { name: "Clear search", exact: true })
    const clearTarget = (await clearSearch.boundingBox())!
    expect(clearTarget.width).toBeGreaterThanOrEqual(44)
    expect(clearTarget.height).toBeGreaterThanOrEqual(44)
    await clearSearch.tap()
    await expect(search).toBeFocused()
    await expect(search).toHaveValue("")
    await search.fill("Synthetic order 1")
    await clearSearch.press("Enter")
    await expect(search).toBeFocused()
    await expect(search).toHaveValue("")
    await search.fill("Synthetic order 1")
    await generic.getByTestId("entity-select-row-1").click()
    await settings.click()
    await generic.getByRole("button", { name: "Compact", exact: true }).click()
    await expect(generic.getByTestId("entity-select-row-1")).toHaveAttribute("aria-checked", "true")
    await expect(search).toHaveValue("Synthetic order 1")
    await generic.getByRole("button", { name: "Saved filters", exact: true }).click()
    await page.getByTestId("entity-saved-filter-name").fill("Orders one")
    await page.getByTestId("entity-saved-filter-save").click()
    await page.keyboard.press("Escape")
    await generic.getByTestId("entity-clear-filters").click()
    await expect(generic.locator('tr[data-testid^="entity-row-"]')).toHaveCount(25)
    await generic.getByRole("button", { name: "Saved filters", exact: true }).click()
    await page.getByTestId("entity-saved-filter-apply-Orders one").click()
    await page.keyboard.press("Escape")
    await expect(search).toHaveValue("Synthetic order 1")
    await expect(generic.locator('tr[data-testid^="entity-row-"]')).toHaveCount(11)
    await generic.getByRole("button", { name: "Choose columns", exact: true }).click()
    await page.getByRole("menuitemcheckbox", { name: "Amount", exact: true }).click()
    await page.keyboard.press("Escape")
    await expect(generic.getByRole("columnheader", { name: "Amount", exact: true })).toHaveCount(0)
    await settings.click()
    await settings.focus()
    await page.keyboard.press("Tab")
    expect(await page.evaluate(() => document.activeElement?.closest('[role="region"][aria-label="View settings"]') != null)).toBe(false)
    await generic.getByTestId("entity-clear-filters").click()
    await generic.getByRole("button", { name: "Board", exact: true }).click()
    await expect(generic.getByTestId("entity-board-readonly")).toBeVisible()
    await generic.getByRole("button", { name: "Summary", exact: true }).click()
    await expect(generic.getByRole("button", { name: "Summary", exact: true })).toHaveAttribute("aria-pressed", "true")
    await generic.getByRole("button", { name: "List", exact: true }).click()
    await expect(generic.getByTestId("entity-row-40")).toBeVisible()
    for (const name of ["Customer invoices", "Vendor bills"]) {
      const section = page.getByRole("region", { name, exact: true })
      for (const control of [section.getByRole("textbox", { name: "Search", exact: true }),
        section.getByRole("combobox", { name: "Currency", exact: true }),
        section.getByRole("button", { name: "View settings", exact: true })]) {
        await expect(control).toBeVisible()
        expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44)
      }
      await section.getByRole("textbox", { name: "Search", exact: true }).fill("no synthetic match")
      await selectCompactRows(section.getByTestId("finance-money-list"))
      await expect(section.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("no synthetic match")
      await section.getByRole("button", { name: "Clear filters", exact: true }).first().click()
      await expect(section.getByRole("textbox", { name: "Search", exact: true })).toHaveValue("")
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    expect(apiRequests).toEqual([])
  })
}

async function geometry(controls: Locator[]) {
  return Promise.all(controls.map(async (control) => {
    await expect(control).toBeVisible()
    return (await control.boundingBox())!
  }))
}

async function expandSearch(search: Locator) {
  // Narrow toolbars render the empty search as an icon until it receives focus.
  await search.focus()
  await expect(search).toBeFocused()
  await expect.poll(async () => (await search.boundingBox())?.width ?? 0).toBeGreaterThan(44)
}

async function selectCompactRows(list: Locator) {
  await list.getByRole("button", { name: "View settings", exact: true }).click()
  const panel = list.getByRole("region", { name: "View settings", exact: true })
  // The density control can be clipped while the settings panel expands.
  await expect(panel).toBeVisible()
  await panel.evaluate(async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished))
  })
  await panel.getByRole("button", { name: "Compact", exact: true }).click()
  await expect(list).toHaveAttribute("data-density", "compact")
}

for (const [width, hasTouch] of [[390, true], [1440, false]] as const) {
  test.describe(`List geometry at ${width}px`, () => {
    test.use({ hasTouch, viewport: { width, height: 1000 } })

    test("toolbar peers, sort targets, row menus and finance rows keep their geometry", async ({ page }) => {
      test.setTimeout(90_000)
      await page.addInitScript(() => localStorage.setItem("lumiere-density", "comfortable"))
      await page.goto("/list-toolbar", { waitUntil: "domcontentloaded" })
      await expect(page.getByTestId("toolbar-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 60_000 })
      expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(hasTouch)
      const toolbarTarget = hasTouch ? 44 : 32
      const generic = page.getByRole("region", { name: "Generic records", exact: true })
      const searchInput = generic.getByRole("textbox", { name: "Search records", exact: true })
      if (hasTouch) {
        await expect(searchInput).toHaveCSS("width", "44px")
        await expandSearch(searchInput)
      }
      const fields = await geometry([
        generic.getByRole("group", { name: "Status", exact: true }),
        searchInput,
        generic.getByRole("button", { name: "View settings", exact: true }),
      ])
      // Clear-all and active filter chips render on demand only when a filter or search is active.
      await expect(generic.getByTestId("entity-clear-filters")).toHaveCount(0)
      const actions = await geometry([
        generic.getByTestId("entity-table-export"),
        generic.getByTestId("entity-action-new-order"),
      ])
      expect([...fields, ...actions].map(({ height }) => height)).toEqual(Array(5).fill(toolbarTarget))
      expect(fields[1]!.width).toBeGreaterThan(fields[2]!.width)
      if (!hasTouch) {
        expect(new Set(fields.map(({ y }) => y)).size).toBe(1)
        expect(new Set(actions.map(({ y }) => y)).size).toBe(1)
      } else {
        expect(fields[0]!.y).toBeLessThan(fields[1]!.y)
        expect(fields[1]!.y).toBeCloseTo(fields[2]!.y, 0)
      }

      await generic.getByTestId("entity-status-segment-state-Draft").click()
      await expect(generic.getByTestId("entity-active-filter-state")).toBeVisible()
      await expect(generic.getByTestId("entity-clear-filters")).toBeVisible()
      await generic.getByTestId("entity-clear-filters").click()
      await expect(generic.getByTestId("entity-active-filters")).toHaveCount(0)

      const orderHeader = generic.getByRole("columnheader", { name: /Order/ })
      const sort = orderHeader.getByRole("button", { name: "Order", exact: true })
      const help = orderHeader.getByRole("button", { name: "Explain Order", exact: true })
      const [headerBox, sortBox, helpBox] = await geometry([orderHeader, sort, help])
      expect(sortBox.height).toBeGreaterThanOrEqual(hasTouch ? 44 : 40)
      expect(sortBox.x).toBeCloseTo(headerBox.x, 0)
      expect(helpBox.x).toBeGreaterThanOrEqual(sortBox.x + sortBox.width)
      await sort.press("Enter")
      await expect(orderHeader).toHaveAttribute("aria-sort", "ascending")
      await help.click()
      await expect(page.getByText("Sort by the synthetic order reference.")).toBeVisible()
      await expect(orderHeader).toHaveAttribute("aria-sort", "ascending")
      await page.keyboard.press("Escape")

      const rowTrigger = generic.getByTestId("entity-row-actions-1")
      await rowTrigger.click()
      const rowAction = page.getByTestId("entity-row-action-long-action-1")
      // Measure the positioned popup after its entry animation.
      await expect(async () => {
        const [menuBox, actionBox] = await geometry([page.getByRole("menu"), rowAction])
        expect(menuBox.x).toBeGreaterThanOrEqual(0)
        expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(width)
        expect(actionBox.height).toBeGreaterThanOrEqual(44)
      }).toPass({ timeout: 5_000 })
      await rowAction.click()
      await expect(generic.getByTestId("last-row-action")).toHaveText("1")

      for (const [name, createLabel] of [["Customer invoices", "New Invoice"], ["Vendor bills", "New Bill"]]) {
        const finance = page.getByRole("region", { name, exact: true })
        const toolbar = finance.getByTestId("accounting-worklist-toolbar")
        const settings = toolbar.getByRole("button", { name: "View settings", exact: true })
        const financeSearch = toolbar.getByRole("textbox", { name: "Search", exact: true })
        if (hasTouch) await expandSearch(financeSearch)
        const [search, currency, settingsBox, clear, exportBox, create] = await geometry([
          financeSearch,
          toolbar.getByRole("combobox", { name: "Currency", exact: true }),
          settings,
          toolbar.getByRole("button", { name: "Clear filters", exact: true }),
          toolbar.getByRole("button", { name: "Export CSV", exact: true }),
          finance.getByRole("button", { name: createLabel, exact: true }),
        ])
        expect([search, currency, settingsBox, clear, exportBox].map(({ height }) => height)).toEqual(Array(5).fill(toolbarTarget))
        expect(create.height).toBe(hasTouch ? 44 : 32)
        expect(search.width).toBeGreaterThan(settingsBox.width)
        if (!hasTouch) {
          expect(new Set([search.y, currency.y, settingsBox.y]).size).toBe(1)
          expect(search.width).toBeGreaterThan(currency.width)
        } else {
          const [balance] = await geometry([toolbar.getByRole("combobox", { name: "Balance queue", exact: true })])
          expect(balance!.y).toBeCloseTo(settingsBox.y, 0)
          expect(balance!.width).toBeCloseTo(currency.width, 0)
          expect((await toolbar.boundingBox())!.height).toBeLessThan(310)
        }
        expect(clear.y).toBe(exportBox.y)

        const list = finance.getByTestId("finance-money-list")
        const shortRow = list.getByTestId("entity-row-7001")
        const wrappedRow = list.getByTestId("entity-row-7000")
        await expect(list).toHaveAttribute("data-density", "comfortable")
        expect((await financeRowGeometry(wrappedRow)).firstLineSpread).toBeLessThanOrEqual(1)
        const comfortable = (await shortRow.boundingBox())!.height
        await selectCompactRows(list)
        const compact = (await shortRow.boundingBox())!.height
        expect(compact).toBeLessThan(comfortable)
        expect((await wrappedRow.boundingBox())!.height).toBeGreaterThan(compact)
        for (const control of [shortRow.getByRole("link"), shortRow.getByRole("button", { name: /^Actions for/ })]) {
          expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(hasTouch ? 44 : 32)
        }
        for (const row of [shortRow, wrappedRow]) {
          expect((await financeRowGeometry(row)).firstLineSpread).toBeLessThanOrEqual(1)
        }

        for (const moneyHeader of ["Amount", "Balance Due"]) {
          const header = finance.getByRole("columnheader", { name: moneyHeader, exact: true })
          if (moneyHeader === "Amount") await header.getByRole("button").click()
          const headerEdge = await header.locator("button > span:not([aria-hidden])").evaluate((node) => node.getBoundingClientRect().right)
          const index = await header.evaluate((node) => (node as HTMLTableCellElement).cellIndex)
          for (const id of [7000, 7001, 7002]) {
            const cell = finance.getByTestId(`entity-row-${id}`).locator("td").nth(index)
            const right = await cell.evaluate((node) => {
              const range = document.createRange()
              range.selectNodeContents(node)
              return range.getBoundingClientRect().right
            })
            expect(right).toBeCloseTo(headerEdge, 0)
          }
        }

        const viewport = finance.getByRole("region", { name: "Records", exact: true })
        const heading = viewport.locator("thead")
        const before = await heading.evaluate((node) => node.getBoundingClientRect().top)
        const scroll = await viewport.evaluate((node) => {
          node.scrollTop = 180
          node.scrollLeft = 160
          return { top: node.scrollTop, left: node.scrollLeft }
        })
        expect(scroll.top).toBeGreaterThan(0)
        expect(scroll.left > 0).toBe(hasTouch)
        expect(await heading.evaluate((node) => node.getBoundingClientRect().top)).toBeCloseTo(before, 0)

        if (hasTouch) {
          const table = viewport.getByRole("table")
          const fullWidth = (await table.boundingBox())!.width
          await toolbar.getByRole("button", { name: "Columns", exact: true }).click()
          await page.getByRole("menuitemcheckbox", { name: "Due Date", exact: true }).click()
          await page.getByRole("menuitemcheckbox", { name: "Currency", exact: true }).click()
          await page.keyboard.press("Escape")
          await expect(finance.getByRole("columnheader", { name: "Due Date", exact: true })).toHaveCount(0)
          expect((await table.boundingBox())!.width).toBeLessThan(fullWidth - 120)
          await expect(shortRow.getByRole("cell", { name: /EUR|USD/ }).first()).toBeVisible()
        }
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
    })
  })
}
