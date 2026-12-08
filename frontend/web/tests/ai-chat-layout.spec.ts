import { expect, test } from "@playwright/test"

test("context recovery attaches a source and retries the original question without replacing the draft", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 })
  await page.goto("/chat-workspace")
  await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
  const panel = page.getByTestId("erp-ai-chat-panel")
  const input = panel.getByTestId("erp-ai-chat-input")
  await input.fill("What is outstanding on invoice INV/2026/104?")
  await panel.getByRole("button", { name: "Send message" }).click()
  await panel.getByRole("button", { name: "Attach source" }).click()
  await input.fill("Keep this separate draft")
  await panel.getByTestId("erp-ai-chat-context-file-input").setInputFiles({
    name: "invoice.csv",
    mimeType: "text/csv",
    buffer: Buffer.from("reference,outstanding,currency\nINV/2026/104,123.45,EUR\n"),
  })
  await panel.getByRole("button", { name: "Retry with attached source" }).click()
  await expect(panel.getByText("Outstanding balance: EUR 123.45")).toBeVisible()
  await expect(input).toHaveValue("Keep this separate draft")
})


for (const { width, docked } of [{ width: 390, docked: false }, { width: 1440, docked: false }, { width: 1280, docked: true }]) {
  test(`finds archived conversations and preserves drafts at ${width}px (${docked ? "docked" : "expanded"})`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/chat-workspace")
    await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
    const panel = page.getByTestId("erp-ai-chat-panel")
    if (width >= 1024 && !docked) await panel.getByRole("button", { name: "Open full workspace" }).click()
    await expect(panel).toHaveAttribute("data-mode", docked ? "side" : "full")
    const input = panel.getByTestId("erp-ai-chat-input")
    const history = panel.getByRole("button", { name: "History", exact: true })
    const contextToggle = panel.getByRole("button", { name: "Workspace context", exact: true })
    if (width >= 1024 && !docked) {
      await contextToggle.click()
      await expect(contextToggle).toHaveAttribute("aria-expanded", "false")
    }
    await input.fill("Review the catalog mapping")
    await history.click()
    const search = panel.getByRole("searchbox", { name: "Search conversations" })
    await expect(search).toBeFocused()
    await expect(contextToggle).toHaveCount(1)
    await contextToggle.focus()
    await page.keyboard.press("Enter")
    const context = page.getByRole("dialog", { name: "Workspace context", exact: true })
    await expect(context.getByText("Accounting", { exact: true })).toBeInViewport()
    await page.keyboard.press("Escape")
    await expect(context).toBeHidden()
    await expect(contextToggle).toBeFocused()
    await expect(history).toHaveAttribute("aria-expanded", "true")
    await search.fill("no such conversation")
    await expect(panel.getByText("No matching conversations.")).toBeVisible()
    await search.fill("")
    await panel.getByRole("button", { name: "Archived", exact: true }).click()
    await panel.getByRole("button", { name: "Warehouse stock review" }).click()
    const restore = panel.getByRole("button", { name: "Restore", exact: true })
    await expect(restore).toBeVisible()
    await restore.click()
    await expect(panel.getByRole("button", { name: "Archive", exact: true })).toBeVisible()
    await expect(input).toHaveValue("")
    await history.click()
    await panel.getByRole("button", { name: "Recent", exact: true }).click()
    await panel.getByRole("button", { name: "Products catalog import" }).click()
    await expect(input).toHaveValue("Review the catalog mapping")
    await history.click()
    await panel.getByRole("button", { name: "New chat", exact: true }).click()
    await expect(input).toHaveValue("")
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
}

// Geometry and interactions use the real shell and panel; replies are simulated.
for (const width of [320, 390, 768, 1024, 1040, 1440]) {
  const fitsDock = width >= 1040
  test(`keeps ERP and chat usable at ${width}px`, { tag: "@aside-fit" }, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/chat-workspace")
    const reference = page.getByRole("textbox", { name: "Invoice reference" })
    await reference.fill("Unsent invoice reference")
    await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
    const panel = page.getByTestId("erp-ai-chat-panel")
    const input = page.getByTestId("erp-ai-chat-input")
    await expect(input).toBeFocused()
    const bounds = (await panel.boundingBox())!
    await expect(panel).toHaveAttribute("data-mode", fitsDock ? "side" : "full")
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width)
    if (fitsDock) {
      await expect(page.getByTestId("sidebar-open-ai-chat")).toHaveAttribute("aria-pressed", "true")
      const dock = page.getByTestId("workspace-tool-host")
      const dockBounds = (await dock.boundingBox())!
      const canvas = (await page.locator('[data-slot="sidebar-inset"]').boundingBox())!
      expect(dockBounds.y).toBe(canvas.y)
      expect(dockBounds.height).toBe(canvas.height)
      expect(dockBounds.x - canvas.x - canvas.width).toBeCloseTo(12, 0)
      const dockContent = await dock.evaluate((element) => ({
        top: element.clientTop,
        height: element.clientHeight,
      }))
      expect(bounds.y).toBe(dockBounds.y + dockContent.top)
      expect(bounds.height).toBe(dockContent.height)
      const erp = (await page.getByTestId("workspace-content").boundingBox())!
      expect(erp.x + erp.width).toBeLessThanOrEqual(bounds.x)
      await reference.fill("Edited alongside chat")
    } else {
      expect(bounds.x).toBe(0)
      expect(bounds.y).toBe(0)
      expect(bounds.width).toBe(width)
      expect(bounds.height).toBe(900)
    }
    await input.fill("Keep this question")
    const contextToggle = panel.getByRole("button", { name: "Workspace context" })
    if (width === 1024) {
      const context = panel.getByRole("complementary", { name: "Workspace context" })
      await expect(context.getByText("Accounting", { exact: true })).toBeVisible()
      await contextToggle.click()
      await expect(context).toBeHidden()
    } else {
      await contextToggle.click()
      const context = page.getByRole("dialog", { name: "Workspace context" })
      await expect(context.getByText("Accounting", { exact: true })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(context).toBeHidden()
    }
    await expect(input).toHaveValue("Keep this question")
    await expect(panel.getByRole("group", { name: "ERP quick actions" })).toBeHidden()
    await expect(panel.locator("header")).toHaveCSS("border-bottom-width", fitsDock ? "0px" : "1px")
    await panel.getByRole("button", { name: "Skills", exact: true }).click()
    await panel.getByRole("button", { name: "Create a draft", exact: true }).click()
    await expect(input).toHaveValue("Keep this question")
    await expect(panel.getByRole("button", { name: "Create a draft", exact: true })).toHaveAttribute("aria-pressed", "true")
    await expect(panel.getByTestId("erp-ai-chat-message-user")).toHaveCount(0)
    if (fitsDock) {
      await panel.getByRole("button", { name: "Open full workspace" }).click()
      await expect(panel).toHaveAttribute("data-mode", "full")
      await expect(input).toHaveValue(/^Keep this question/)
      await panel.getByRole("button", { name: "Dock beside ERP" }).click()
    } else {
      await expect(panel.getByRole("button", { name: "Dock beside ERP" })).toHaveCount(0)
    }
    await input.fill("Check overflow wrapping of long record references.")
    await panel.getByRole("button", { name: "Send message" }).click()
    const reply = panel.getByTestId("erp-ai-chat-message-assistant")
    await expect(reply).toContainText("Review the customer")
    await expect(panel.getByRole("group", { name: "ERP quick actions" })).toBeVisible()
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
    const answer = (await reply.boundingBox())!
    const composer = (await input.locator("..").boundingBox())!
    expect(Math.abs(answer.x - composer.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(answer.width - composer.width)).toBeLessThanOrEqual(1)
    await panel.getByRole("button", { name: "Close", exact: true }).click()
    await expect(reference).toHaveValue(fitsDock ? "Edited alongside chat" : "Unsent invoice reference")
  })
}

test("switches to a modal when the workspace shrinks and preserves the chat draft", { tag: "@aside-fit" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/chat-workspace")
  const opener = page.getByRole("button", { name: "Ask Lumière", exact: true }).last()
  await opener.click()
  const host = page.getByTestId("workspace-tool-host")
  await expect(host).toHaveAttribute("data-docked", "assistant")
  const input = page.getByTestId("erp-ai-chat-input")
  await input.fill("Retain this draft across placements")
  const original = await input.elementHandle()
  await page.locator('[data-slot="sidebar-wrapper"]').evaluate(element => {
    element.style.width = "800px"
  })
  const modal = page.getByRole("dialog", { name: "Lumière Assistant" })
  await expect(modal).toBeVisible()
  await expect(input).toHaveValue("Retain this draft across placements")
  await expect(input).toBeFocused()
  expect(await original?.evaluate(node => node === document.querySelector('[data-testid="erp-ai-chat-input"]'))).toBe(true)
  await page.keyboard.press("Escape")
  await expect(modal).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test("keeps a notebook draft while one tool at a time uses the dock", { tag: "@aside-fit" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/chat-workspace")
  const notebook = page.getByTestId("notebook-panel")
  const opener = page.getByRole("button", { name: "Open notebook", exact: true })
  const host = page.getByTestId("workspace-tool-host")
  await opener.click()
  await expect(host).toHaveAttribute("data-docked", "notebook")
  await notebook.getByRole("button", { name: "Rename notebook" }).click()
  const title = notebook.getByRole("textbox", { name: "Notebook title" })
  await title.fill("Operations handover")
  await title.press("Enter")
  await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
  await expect(host).toHaveAttribute("data-docked", "assistant")
  await expect(notebook).toHaveCount(0)
  await opener.click()
  await expect(host).toHaveAttribute("data-docked", "notebook")
  await expect(page.getByTestId("erp-ai-chat-panel")).toHaveCount(0)
  await expect(notebook.getByRole("button", { name: "Rename notebook" })).toHaveText("Operations handover")
  await page.setViewportSize({ width: 768, height: 640 })
  await expect(page.getByRole("dialog", { name: "Notebook" })).toBeVisible()
  await expect(notebook.getByRole("button", { name: "Rename notebook" })).toHaveText("Operations handover")
})

for (const width of [390, 1440]) {
  test(`scrolls skills into view and keeps multiple selections at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/chat-workspace")
    await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
    const panel = page.getByTestId("erp-ai-chat-panel")
    const input = panel.getByTestId("erp-ai-chat-input")
    await panel.getByRole("button", { name: "Skills", exact: true }).click()
    const list = panel.getByRole("region", { name: "Skills" })
    expect(await list.evaluate(element => element.scrollHeight > element.clientHeight)).toBe(true)
    await list.hover()
    await page.mouse.wheel(0, 200)
    await expect.poll(() => list.evaluate(element => element.scrollTop)).toBeGreaterThan(0)
    await input.fill("Review my invoices /bank")
    const reconcile = panel.getByRole("button", { name: "Reconcile accounts", exact: true })
    await expect(reconcile).toHaveAttribute("data-active", "true")
    const unselected = await reconcile.evaluate(element => ({ border: getComputedStyle(element).borderColor, background: getComputedStyle(element).backgroundColor }))
    await input.press("Enter")
    await expect(input).toHaveValue("Review my invoices ")
    await expect(reconcile).toHaveAttribute("aria-pressed", "true")
    await expect(reconcile).not.toHaveCSS("border-color", unselected.border)
    await expect(reconcile).not.toHaveCSS("background-color", unselected.background)
    await input.press("End")
    await input.pressSequentially("/report")
    await expect(panel.getByRole("button", { name: "Generate report", exact: true }).last()).toHaveAttribute("data-active", "true")
    await input.press("Tab")
    const selected = panel.getByRole("group", { name: "Selected skills" })
    await expect(selected.getByRole("button")).toHaveCount(2)
    await expect(panel.getByTestId("erp-ai-chat-message-user")).toHaveCount(0)
    await input.fill("Review my invoices /nothing-matches")
    await expect(panel.getByText("No matching skills. Try another name.")).toBeVisible()
    await input.press("Enter")
    await expect(panel.getByTestId("erp-ai-chat-message-user")).toHaveCount(0)
    await input.press("Escape")
    await input.fill("Review my invoices")
    await selected.getByRole("button", { name: "Remove Reconcile accounts" }).click()
    await expect(selected.getByRole("button")).toHaveCount(1)
    await expect(input).toHaveValue("Review my invoices")
    await list.getByRole("button", { name: "Generate report", exact: true }).focus()
    await page.keyboard.press("ArrowRight")
    await expect(list.getByRole("button", { name: "Explain this page", exact: true })).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(list.getByRole("button", { name: "Reconcile accounts", exact: true })).toBeFocused()
    expect(await list.evaluate(element => element.scrollTop > 0)).toBe(true)
    expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true)
  })
}

test("docked assistant keeps the sidebar preference and one workspace gutter", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto("/chat-workspace")
  const toggle = page.getByTestId("workspace-navigation-toggle")
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
  const panel = page.getByTestId("erp-ai-chat-panel")
  const dock = page.getByTestId("workspace-tool-host")
  const main = page.getByRole("main")
  await expect(toggle).toBeDisabled()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(page.getByTestId("sidebar-resize-handle")).toHaveCount(0)
  await expect.poll(async () => {
    const [mainBox, dockBox] = await Promise.all([main.boundingBox(), dock.boundingBox()])
    return mainBox && dockBox ? dockBox.x - mainBox.x - mainBox.width : null
  }).toBe(12)
  await panel.getByRole("button", { name: "Close", exact: true }).click()
  await expect(toggle).toBeEnabled()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")

  await toggle.click()
  await page.getByRole("button", { name: "Ask Lumière", exact: true }).last().click()
  await panel.getByRole("button", { name: "Close", exact: true }).click()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  expect((await page.context().cookies()).find(({ name }) => name === "sidebar_state")?.value).toBe("false")
})

for (const width of [1024, 1440]) {
  test(`Notebook fits the workspace at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.goto("/chat-workspace")
    const toggle = page.getByTestId("workspace-navigation-toggle")
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
    await page.getByRole("button", { name: "Open notebook", exact: true }).click()
    const notebook = page.getByTestId("notebook-panel")
    const main = page.getByRole("main")
    const host = page.getByTestId("workspace-tool-host")
    if (width === 1440) {
      await expect(toggle).toHaveAttribute("aria-expanded", "false")
      await expect(host).toHaveCSS("border-radius", "16px")
      await expect.poll(async () => {
        const [mainBox, dockBox] = await Promise.all([main.boundingBox(), host.boundingBox()])
        return mainBox && dockBox
          ? { gutter: dockBox.x - mainBox.x - mainBox.width, top: dockBox.y, height: dockBox.height }
          : null
      }).toEqual({ gutter: 12, top: 12, height: 876 })
    } else {
      const modal = page.getByRole("dialog", { name: "Notebook" })
      await expect(modal).toBeVisible()
      expect(await modal.boundingBox()).toEqual({ x: 0, y: 0, width, height: 900 })
    }
    await notebook.getByRole("button", { name: "Close", exact: true }).click()
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
  })
}
