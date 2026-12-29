import { expect, test, type Locator, type Page } from "@playwright/test"
import { accessibilityViolations, openModule, phone, sameRow } from "./support"
import { chooseOption } from "../choose-option"

async function setup(page: Page, mode = "existing") {
  await page.goto(`/company-setup?mode=${mode}`, { waitUntil: "domcontentloaded" })
  await expect(page.locator("#setup-name")).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
}

async function expectReadable(label: Locator) {
  await expect(label).toBeVisible()
  const overflow = await label.evaluate((el) => ({
    horizontal: el.scrollWidth - el.clientWidth,
    vertical: el.scrollHeight - el.clientHeight,
  }))
  expect(overflow.horizontal).toBeLessThanOrEqual(1)
  expect(overflow.vertical).toBeLessThanOrEqual(1)
}

test("company setup country and currency align", async ({ page }) => {
  await setup(page)
  await sameRow(page.locator("#setup-country"), page.locator("#setup-currency"))
  await expect(page.locator("#setup-currency")).toBeDisabled()
})

test("manufacturing material controls align", async ({ page }) => {
  const panel = await openModule(page, "manufacturing")
  await sameRow(
    ...["product", "quantity", "remove"].map((key) => panel.getByTestId(`bom-component-${key}-0`))
  )
  await expect(panel).toHaveScreenshot("manufacturing-components.png")
})

async function checkCatalog(register: Locator) {
  // Check visibility before any click or screenshot can scroll a clipped ancestor.
  const catalog = register.getByTestId("pos-catalog")
  const first = catalog.getByRole("button", { name: /Wireless Keyboard/ })
  await expect(first).toBeInViewport({ ratio: 0.99 })
  const last = catalog.getByRole("button", { name: /Sticky Notes Pack/ })
  await catalog.evaluate((el) => {
    el.scrollTop = el.scrollHeight
  })
  await expect(last).toBeInViewport({ ratio: 0.99 })
}

test("register categories remain fully visible above the catalog", async ({ page }) => {
  const register = await openModule(page, "pos")
  const category = register.getByRole("button", { name: "Electronics", exact: true })
  await expect(category).toBeInViewport({ ratio: 0.99 })
  await expect(register.getByRole("button", { name: /Charge/ })).toBeInViewport({ ratio: 0.99 })
  await expect(register.getByRole("button", { name: "Products", exact: true })).toBeHidden()
  await expect(register).toHaveScreenshot("pos-register.png")
})

test("the register can scroll to the last product", async ({ page }) => {
  await checkCatalog(await openModule(page, "pos"))
})

test("Forensics opens a recorded change by keyboard at tablet width", async ({ page }) => {
  await page.setViewportSize({ width: 768, height: 950 })
  const panel = await openModule(page, "forensics")
  const event = panel.getByTestId("record-change-42")
  await expect(event.getByText(/12345678901234567/)).toBeInViewport({ ratio: 0.99 })
  await event.locator("summary").first().press("Enter")
  await expect(event.getByText("Steel bearing assembly", { exact: true })).toBeVisible()
  await expect(panel).toHaveScreenshot("forensics-history-768.png")
})

test("proposal checklist exposes completion to assistive technology", async ({ page }) => {
  const panel = await openModule(page, "compliance")
  const item = panel.getByRole("button", { name: /Proof of insurance/ })
  const openCount = panel.getByText("1 open")
  await expect(panel.getByRole("button", { name: /Site visit.*Waived/ })).toBeDisabled()
  await expect(openCount).toBeVisible()
  await expect(item).toHaveAttribute("aria-pressed", "false")
  await item.press("Space")
  await expect(openCount).toBeHidden()
  await expect(item).toHaveAttribute("aria-pressed", "true")
  await item.press("Space")
  await expect(openCount).toBeVisible()
  await expect(item).toHaveAttribute("aria-pressed", "false")
})

for (const [view, rule] of [
  ["pos", "button-name"],
  ["forensics", "button-name"],
  ["proposals", "button-name"],
  ["proposals", "label"],
] as const) {
  test(`${view} controls meet the ${rule} accessibility rule`, async ({ page }) => {
    const panel = await openModule(page, view)
    await expect(panel.getByRole("button").first()).toBeVisible()
    expect(await accessibilityViolations(panel, [rule])).toEqual([])
  })
}

test.describe("touch layouts", () => {
  test.use(phone)

  for (const mode of ["existing", "new"]) {
    test(`all historical data options fit at 320px in ${mode} company setup`, async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 844 })
      await setup(page, mode)
      const control = page.getByRole("combobox", { name: "Historical data" })
      const inputHeight = await page.locator("#setup-country").evaluate((el) => el.clientHeight)
      expect(await control.evaluate((el) => el.clientHeight)).toBe(inputHeight)
      for (const [value, description] of [
        ["undecided", /undecided/],
        ["opening-balances", /outstanding documents/],
        ["full-history", /drafts for review/],
      ] as const) {
        await chooseOption(control, value)
        await expect(control).toHaveAccessibleDescription(description)
        await expectReadable(control)
      }
      if (mode === "new") await expect(control.locator("..")).toHaveScreenshot("setup-history-320.png")
    })
  }

  for (const width of [320, 390, 768]) {
    test(`the register shows the first and last product and full charge action at ${width}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      const register = await openModule(page, "pos")
      await checkCatalog(register)
      await register.getByRole("button", { name: /Sticky Notes Pack/ }).tap()
      await register.getByRole("button", { name: /Cart \(2\)/ }).tap()
      const charge = register.getByRole("button", { name: /Charge/ })
      await expect(charge).toBeInViewport({ ratio: 0.99 })
      await expect(register.getByRole("button", { name: /Remove Sticky Notes Pack/ })).toBeVisible()
      if (width === 320) await expect(register).toHaveScreenshot("pos-cart-320.png")
      await register.getByRole("button", { name: /Remove Sticky Notes Pack/ }).tap()
      await expect(charge).toHaveAccessibleName("Charge $86.39")
      const session = register.getByRole("combobox", { name: "Session" })
      await expect(session).toContainText("Front counter")
      await expect(session).toBeDisabled()
      await expect(charge).toBeInViewport({ ratio: 0.99 })
      await charge.tap()
      await expect(page.getByRole("dialog", { name: "Collect Payment" })).toBeVisible()
    })
  }

  test("the register offers session selection before showing products", async ({ page }) => {
    const register = await openModule(page, "pos-choose")
    const session = register.getByRole("combobox", { name: "Session" })
    await expect(session).toBeInViewport({ ratio: 0.99 })
    await session.tap()
    await page.getByRole("option", { name: "Back counter" }).tap()
    await expect(register.getByTestId("pos-catalog")).toBeVisible()
    await register.getByRole("button", { name: /Cart \(0\)/ }).tap()
    await expect(session).toContainText("Back counter")
  })

  test("a pending payment keeps receipt recovery visible and locks the cart", async ({ page }) => {
    const register = await openModule(page, "pos-pending")
    await expect(register.getByRole("button", { name: "Check receipt" })).toBeInViewport({ ratio: 0.99 })
    await expect(register.getByRole("button", { name: "Products", exact: true })).toBeDisabled()
    await expect(register.getByRole("button", { name: /Increase quantity/ })).toBeDisabled()
    await expect(register.getByRole("button", { name: /Charge/ })).toBeDisabled()
  })

  test("switching between catalog and cart retains filters, view and quantity", async ({ page }) => {
    const register = await openModule(page, "pos")
    const search = register.getByRole("textbox", { name: /Search products/ })
    const electronics = register.getByRole("button", { name: "Electronics", exact: true })
    const list = register.getByRole("button", { name: "List view" })
    await expect(register).toHaveScreenshot("pos-catalog-390.png")
    await electronics.tap()
    await search.fill("keyboard")
    await list.tap()
    await register.getByRole("button", { name: /Cart \(1\)/ }).tap()
    await register.getByRole("button", { name: /Increase quantity of Wireless Keyboard/ }).tap()
    await register.getByRole("button", { name: "Products", exact: true }).tap()
    await expect(search).toHaveValue("keyboard")
    await expect(list).toHaveAttribute("aria-pressed", "true")
    await expect(electronics).toHaveAttribute("aria-pressed", "true")
    await expect(register.getByRole("button", { name: /Cart \(2\)/ })).toBeVisible()
  })

  test("proposal product names are readable with prices", async ({ page }) => {
    const panel = await openModule(page, "proposals")
    for (const name of ["Steel bearing assembly", "Mounting bracket", "Retaining ring"]) {
      await expectReadable(panel.getByText(name, { exact: true }))
      await sameRow(
        panel.getByRole("spinbutton", { name: `Quantity — ${name}` }),
        panel.getByRole("spinbutton", { name: `Unit price — ${name}` })
      )
    }
    await expect(panel).toHaveScreenshot("proposals-390.png")
  })

  test("expanded proposal line items stay within a 320px page", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    const panel = await openModule(page, "proposals")
    await expect(panel.getByRole("spinbutton")).toHaveCount(6)
    const row = panel.getByRole("group", { name: "Steel bearing assembly" })
    const details = row.getByRole("button", { name: /Discount and notes/ })
    await details.tap()
    await expect(details).toHaveAttribute("aria-expanded", "true")
    await expect(row.getByRole("spinbutton", { name: /Discount %/ })).toHaveValue("5")
    await expect(row.getByRole("textbox", { name: /Notes/ })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await expect(row).toHaveScreenshot("proposal-expanded-320.png")
    await row.getByRole("spinbutton", { name: /Quantity/ }).fill("4")
    await expect(row.getByText("$475.00")).toBeVisible()
  })

  test("proposal delete is visible on keyboard focus without hover", async ({ page }) => {
    const panel = await openModule(page, "proposals")
    const remove = panel.getByRole("button", { name: "Delete Steel bearing assembly" })
    await panel.getByRole("button", { name: /Discount and notes.*Steel/ }).press("Tab")
    await expect(remove).toBeFocused()
    await expect(remove).toHaveCSS("opacity", "1")
  })

  test("adjacent proposal reorder targets have enough space", async ({ page }) => {
    const panel = await openModule(page, "proposals")
    const up = panel.getByTestId("proposal-line-item-move-up")
    const down = panel.getByTestId("proposal-line-item-move-down")
    await expect(up.first()).toBeDisabled()
    await expect(down.last()).toBeDisabled()
    await expect(up.nth(1)).toBeEnabled()
    await expect(down.nth(1)).toBeEnabled()
    expect(await accessibilityViolations(panel, ["target-size"])).toEqual([])
  })

  test("all three HR queue descriptions fit", async ({ page }) => {
    const panel = await openModule(page, "hr")
    for (const label of ["Leave requests to approve", "Payslips to export", "Pending payroll integrations"]) {
      await expectReadable(panel.getByText(label, { exact: true }))
    }
    await expect(panel).toHaveScreenshot("hr-queues-390.png")
  })

  test("the project timeline is a keyboard accessible scroll region", async ({ page }) => {
    const panel = await openModule(page, "projects")
    const timeline = panel.getByRole("region", { name: "Gantt View" })
    await page.keyboard.press("Tab")
    await expect(timeline).toBeFocused()
    await page.keyboard.press("ArrowRight")
    await expect.poll(() => timeline.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    for (let i = 0; i < 12; i++) await page.keyboard.press("ArrowRight")
    await expect(timeline.getByRole("columnheader", { name: "Progress" })).toBeInViewport({ ratio: 0.99 })
    expect(await accessibilityViolations(panel, ["scrollable-region-focusable"])).toEqual([])
  })

  test("Forensics keeps record identifiers and details readable at 320px", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    const panel = await openModule(page, "forensics")
    const event = panel.getByTestId("record-change-42")
    await expectReadable(event.getByText(/12345678901234567/))
    await event.locator("summary").first().tap()
    await expect(event.getByText("Steel bearing assembly", { exact: true })).toBeVisible()
    await event.locator("summary").last().tap()
    await expectReadable(event.locator("code"))
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
    await expect(panel).toHaveScreenshot("forensics-identity-320.png")
  })

  test("Forensics coverage and refresh controls fit on a phone", async ({ page }) => {
    const panel = await openModule(page, "forensics")
    const coverage = panel.getByTestId("record-changes-coverage")
    await coverage.locator("summary").tap()
    await expectReadable(coverage.locator("details p"))
    await expect(panel.getByRole("button", { name: /Refresh/ })).toBeInViewport({ ratio: 0.99 })
    await expect(panel).toHaveScreenshot("forensics-coverage-390.png")
  })
})
