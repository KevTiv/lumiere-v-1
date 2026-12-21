import { expect, test, type Page } from "@playwright/test"
import { expectAuthenticatedShell } from "./e2e/helpers"

test.setTimeout(90_000)

async function openWorkspace(page: Page) {
  await page.setViewportSize({ width: 1440, height: 950 })
  await page.goto("/")
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
}

async function dragEdge(page: Page, delta: number) {
  const edge = page.getByTestId("sidebar-resize-handle")
  const box = (await edge.boundingBox())!
  const x = box.x + box.width / 2
  const y = box.y + 100
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + delta, y, { steps: 12 })
  await page.mouse.up()
}

const container = (page: Page) => page.locator('[data-slot="sidebar-container"]')

for (const width of [768, 1440]) {
  test(`desktop panels keep a shared gutter and radius at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/")
    await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
    const sidebar = container(page)
    const main = page.getByRole("main")
    const edge = page.getByTestId("sidebar-resize-handle")
    await expect(sidebar).toHaveCSS("border-radius", "16px")
    await expect(main).toHaveCSS("border-radius", "16px")
    async function expectAlignedPanels() {
      await expect.poll(async () => {
        const [nav, content, handle] = await Promise.all([sidebar.boundingBox(), main.boundingBox(), edge.boundingBox()])
        if (!nav || !content || !handle) return null
        return {
          workspaceInset: nav.x,
          gutter: content.x - nav.x - nav.width,
          top: content.y,
          topDifference: content.y - nav.y,
          heightDifference: content.height - nav.height,
          resizeInset: handle.x - nav.x - nav.width,
          resizeWidth: handle.width,
        }
      }).toEqual({ workspaceInset: 12, gutter: 12, top: 12, topDifference: 0, heightDifference: 0, resizeInset: 0, resizeWidth: 12 })
    }

    await expectAlignedPanels()
    if (width === 768) {
      await edge.press("End")
      await expect(sidebar).toHaveCSS("width", "212px")
      const header = page.getByTestId("workspace-header")
      await expect(page.getByTestId("workspace-search").locator("kbd")).toBeHidden()
      expect(await header.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    }
    await page.getByTestId("workspace-navigation-toggle").click()
    await expect(sidebar).toHaveCSS("width", "48px")
    await expectAlignedPanels()
  })
}

test("sidebar edge resizes, snaps both ways, and restores saved width", async ({ page }) => {
  await openWorkspace(page)
  await expect(container(page)).toHaveCSS("width", "256px")
  await dragEdge(page, 64)
  await expect(container(page)).toHaveCSS("width", "320px")
  expect(await page.evaluate(() => localStorage.getItem("lumiere-sidebar-width"))).toBe("320")
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
  await expect(container(page)).toHaveCSS("width", "320px")
  // Crossing the threshold snaps to the icon rail; pointer capture survives it.
  await dragEdge(page, -180)
  await expect(container(page)).toHaveCSS("width", "48px")
  // Park the pointer outside the sidebar before reload so layout changes don't
  // open a preview before the explicit hover.
  await page.mouse.move(600, 300)
  await page.reload({ waitUntil: "domcontentloaded" })
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
  await expect(container(page)).toHaveCSS("width", "48px")
  const preview = page.getByTestId("sidebar-page-preview").filter({ visible: true })
  await expect(preview).toBeHidden()
  await page.getByTestId("sidebar-link-overview").hover()
  await expect(preview).toHaveCSS("pointer-events", "none")
  await dragEdge(page, 200)
  await expect(container(page)).toHaveCSS("width", "248px")
  await dragEdge(page, 250)
  await expect(container(page)).toHaveCSS("width", "400px")
  const edge = page.getByTestId("sidebar-resize-handle")
  await expect(edge).toHaveAttribute("aria-valuemin", "48")
  await edge.focus()
  await page.keyboard.press("Home")
  await expect(container(page)).toHaveCSS("width", "48px")
  await expect(edge).toHaveAttribute("aria-valuenow", "48")
  await page.keyboard.press("ArrowRight")
  await expect(container(page)).toHaveCSS("width", "208px")
  await expect(edge).toHaveAttribute("aria-valuenow", "208")
  await expect(page.getByTestId("workspace-header")).toBeVisible()
})

test("sidebar categories persist and every destination remains accessible in icon mode", async ({ page }) => {
  await openWorkspace(page)
  const finance = page.getByRole("button", { name: "Finance", exact: true })
  const accounting = page.getByTestId("sidebar-link-accounting")
  await finance.click()
  await expect(finance).toHaveAttribute("aria-expanded", "false")
  await expect(accounting).toBeHidden()
  await page.reload()
  await expect(finance).toHaveAttribute("aria-expanded", "false")
  const edge = page.getByTestId("sidebar-resize-handle")
  await edge.focus()
  await page.keyboard.press("Home")
  await expect(accounting).toBeVisible()
  await expect(accounting).toHaveAttribute("aria-label", "Accounting")
  await page.keyboard.press("End")
  await expect(accounting).toBeHidden()
  await finance.focus()
  await page.keyboard.press("Enter")
  await expect(accounting).toBeVisible()
})

test("sidebar preserves the preferred width while the ERP workspace is narrow", { tag: "@aside-fit" }, async ({ page }) => {
  await openWorkspace(page)
  const edge = page.getByTestId("sidebar-resize-handle")
  await edge.press("End")
  await expect(container(page)).toHaveCSS("width", "400px")

  // The shell reserves 32.5rem for the workspace in addition to its outer padding and panel gutter.
  await page.setViewportSize({ width: 800, height: 950 })
  await expect(edge).toHaveAttribute("aria-valuemax", "244")
  await expect(container(page)).toHaveCSS("width", "244px")
  await edge.press("End")
  expect(await page.evaluate(() => localStorage.getItem("lumiere-sidebar-width"))).toBe("400")

  await page.evaluate(() => { document.documentElement.style.fontSize = "20px" })
  await page.setViewportSize({ width: 980, height: 950 })
  await expect(edge).toHaveAttribute("aria-valuemax", "285")
  await expect(container(page)).toHaveCSS("width", "285px")

  await page.evaluate(() => { document.documentElement.style.fontSize = "" })
  await page.setViewportSize({ width: 1440, height: 950 })
  await expect(container(page)).toHaveCSS("width", "400px")
})

test("sidebar highlights the active module for a nested record and leaves AI neutral", async ({ page }) => {
  await openWorkspace(page)
  const ai = page.getByTestId("sidebar-open-ai-chat")
  await expect(ai).toBeVisible()
  await expect(ai).not.toHaveClass(/(?:^|\s)ui-sidebar-current(?:\s|$)/)
  await page.goto("/accounting/invoices/9007199254741000")
  await expect(page.getByTestId("return-record-ready")).toHaveAttribute("data-hydrated", "true")
  await expect(page.getByTestId("sidebar-link-accounting")).toHaveAttribute("aria-current", "page")
  await expect(page.locator('[data-testid="dashboard-sidebar"] [aria-current="page"]')).toHaveCount(1)
})

test("sidebar categories and account sign-out stay usable on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/")
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
  const toggle = page.getByTestId("workspace-navigation-toggle")
  await toggle.click()
  const finance = page.getByRole("button", { name: "Finance", exact: true })
  await finance.click()
  await expect(page.getByTestId("sidebar-link-accounting")).toBeHidden()
  await finance.click()
  await expect(page.getByTestId("sidebar-link-accounting")).toBeVisible()
  await expect(page.getByTestId("sidebar-resize-handle")).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(toggle).toBeFocused()
  await page.getByTestId("workspace-account-menu").click()
  await expect(page.getByTestId("workspace-user")).toContainText("Alpha Accountant")
  await page.getByTestId("workspace-sign-out").click()
  await page.keyboard.press("Escape")
  await expect(page.getByText("Sign out requested", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})

for (const width of [390, 1440]) {
  test(`authenticated shell helper checks the account menu and restores navigation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 950 })
    await page.goto("/")
    await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
    await expectAuthenticatedShell(page)
    await expect(page.getByTestId("workspace-user")).toBeHidden()
    if (width < 768) {
      const toggle = page.getByTestId("workspace-navigation-toggle")
      await expect(toggle).toHaveAttribute("aria-expanded", "false")
      await toggle.click()
      await expectAuthenticatedShell(page)
      await expect(toggle).toHaveAttribute("aria-expanded", "true")
    }
  })
}

test("appearance choices persist independently and System follows the device", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/")
  await expect(page.getByTestId("fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
  const menu = page.getByTestId("workspace-account-menu")
  const root = page.locator("html")
  const option = (name: string) => page.getByRole("button", { name, exact: true })
  await menu.click()
  await expect(option("Appearance")).toHaveAttribute("aria-expanded", "false")
  await expect(option("Mistral")).toBeHidden()
  await option("Appearance").press("Enter")
  await expect(option("Mistral")).toHaveAttribute("aria-pressed", "true")
  const vision = page.getByRole("switch", { name: "Color vision support" })
  await expect(vision).not.toBeChecked()
  await vision.press("Space")
  await expect(vision).toBeChecked()
  await expect(root).toHaveAttribute("data-color-vision", "")
  await option("Ocean").press("Enter")
  await expect(root).toHaveAttribute("data-palette", "ocean")
  await expect(option("Light")).toHaveAttribute("aria-pressed", "true")
  await option("Dark").click()
  await expect(root).toHaveClass(/dark/)
  await expect(option("Ocean")).toHaveAttribute("aria-pressed", "true")
  await option("System").click()
  await expect(root).toHaveClass(/light/)
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(root).toHaveClass(/dark/)
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  await page.reload()
  await expect(root).toHaveAttribute("data-palette", "ocean")
  await menu.click()
  await option("Appearance").click()
  await expect(option("Ocean")).toHaveAttribute("aria-pressed", "true")
  await expect(option("System")).toHaveAttribute("aria-pressed", "true")
  await expect(option("Dark")).toHaveAttribute("aria-pressed", "false")
  await expect(option("Light")).toBeInViewport()
  await expect(option("System")).toBeInViewport()
  await expect(vision).toBeChecked()
  await vision.click()
  await expect(root).not.toHaveAttribute("data-color-vision", "")
  await expect(root).toHaveAttribute("data-palette", "ocean")
  await expect(option("System")).toHaveAttribute("aria-pressed", "true")
})

test("the sidebar account popup keeps all palettes available in compact navigation", async ({ page }) => {
  await openWorkspace(page)
  const account = page.getByTestId("workspace-account-menu")
  const option = (name: string) => page.getByRole("button", { name, exact: true })
  await expect(account).toContainText("Alpha Accountant")
  await account.press("Enter")
  await expect(page.getByTestId("workspace-user")).toContainText("Alpha Accountant")
  for (const name of ["Appearance", "Layout", "Language"]) {
    await expect(option(name)).toHaveAttribute("aria-expanded", "false")
  }
  await option("Appearance").click()
  for (const [label, id] of [["Mistral", "default"], ["Ocean", "ocean"], ["Plum", "plum"], ["Clay", "clay"]] as const) {
    await option(label).click()
    await expect(page.locator("html")).toHaveAttribute("data-palette", id)
    await expect(option(label)).toHaveAttribute("aria-pressed", "true")
  }
  await expect(option("Appearance")).toContainText("Clay")
  await option("Layout").press("Space")
  await expect(option("Appearance")).toHaveAttribute("aria-expanded", "false")
  await expect(option("Clay")).toBeHidden()
  await option("Ambient art").click()
  await expect(page.locator("html")).toHaveAttribute("data-shell", "css-art")
  await page.getByRole("group", { name: "Navigation" }).getByRole("button", { name: "Compact" }).click()
  await page.keyboard.press("Escape")
  await expect(account).toBeFocused()
  await account.click()
  await expect(option("Layout")).toHaveAttribute("aria-expanded", "false")
  await option("Appearance").click()
  await option("Dark").click()
  await page.keyboard.press("Escape")
  await page.reload()
  await expect(page.locator("html")).toHaveAttribute("data-palette", "clay")
  await page.getByTestId("workspace-account-menu").click()
  await expect(page.locator("html")).toHaveAttribute("data-shell", "css-art")
  await option("Appearance").click()
  await expect(option("Clay")).toHaveAttribute("aria-pressed", "true")
  await expect(option("Dark")).toHaveAttribute("aria-pressed", "true")
  await option("Close").click()
  await expect(account).toBeFocused()
})

test("color vision support pairs chart marks with their legend keys", async ({ page }) => {
  await openWorkspace(page)
  await page.getByTestId("workspace-account-menu").click()
  await page.getByRole("button", { name: "Appearance", exact: true }).click()
  await page.getByText("Color vision support", { exact: true }).click()
  await expect(page.getByRole("switch", { name: "Color vision support" })).toBeChecked()

  await page.goto("/insights")
  const trend = page.getByTestId("insight-trend")
  const aging = page.getByTestId("insight-aging")
  await expect(trend.locator(".recharts-area-curve[stroke-dasharray]")).toHaveCount(1)
  const dash = await trend.locator(".recharts-area-curve[stroke-dasharray]").getAttribute("stroke-dasharray")
  await expect(trend.locator(".recharts-legend-wrapper path[stroke-dasharray]")).toHaveAttribute("stroke-dasharray", dash!)
  const pattern = aging.locator("pattern")
  await expect(pattern).toHaveCount(1)
  const fill = "url(#" + await pattern.getAttribute("id") + ")"
  await expect(aging.locator(".recharts-bar .recharts-rectangle[fill^='url']").first()).toHaveAttribute("fill", fill)
  await expect(aging.locator(".recharts-legend-wrapper rect[fill^='url']")).toHaveAttribute("fill", fill)
})

test("the account menu saves only the language, supports loanwords and recovers from failed saves", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  const profile = { name: "Alpha Accountant", email: "accountant@example.test", language: "en" }
  const patches: unknown[] = []
  await page.route("**/api/auth/profile", async route => {
    const request = route.request()
    if (request.method() === "PATCH") {
      const body = request.postDataJSON()
      patches.push(body)
      if (patches.length === 1) return route.fulfill({ status: 500 })
      profile.language = body.language
      return route.fulfill({ json: { success: true } })
    }
    await route.fulfill({ json: { data: profile } })
  })
  await page.goto("/account-preferences")
  const menu = page.getByTestId("workspace-account-menu")
  const popup = page.getByRole("dialog", { name: profile.name })
  const button = (name: string) => popup.getByRole("button", { name, exact: true })
  const root = page.locator("html")
  await menu.click()
  await button("Language").press("Enter")
  await expect(button("English")).toHaveAttribute("aria-pressed", "true")
  await button("Français").click()
  await expect(popup.getByRole("alert")).toBeVisible()
  await expect(root).toHaveAttribute("lang", "en")
  await button("Français").click()
  await expect(root).toHaveAttribute("lang", "fr")
  await expect(popup.getByRole("alert")).toBeHidden()
  await expect(button("Langue")).toContainText("Français")
  await button("Kinyarwanda").click()
  await expect(root).toHaveAttribute("lang", "rw")
  const loanwords = popup.locator("fieldset")
  await expect(loanwords.getByRole("button", { name: "Français" })).toHaveAttribute("aria-pressed", "true")
  await loanwords.getByRole("button", { name: "English" }).click()
  await expect(loanwords.getByRole("button", { name: "English" })).toHaveAttribute("aria-pressed", "true")
  await button("Kiswahili").click()
  await expect(root).toHaveAttribute("lang", "sw")
  await button("Português (Brasil)").click()
  await expect(root).toHaveAttribute("lang", "pt-BR")
  expect(patches).toEqual(["fr", "fr", "rw-x-fr", "rw-x-en", "sw", "pt-BR"].map(language => ({ language })))
  await page.reload()
  await expect(root).toHaveAttribute("lang", "pt-BR")
  await menu.click()
  await expect(popup).toContainText("Português (Brasil)")
  await button("Language").click()
  await expect(button("Português (Brasil)")).toHaveAttribute("aria-pressed", "true")
  await button("Language").click()
  await expect(button("Português (Brasil)")).toBeHidden()
  expect(await popup.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
})
