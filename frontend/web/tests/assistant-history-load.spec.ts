import { writeFile } from "node:fs/promises"

import { expect, test } from "@playwright/test"

import { TEST_EMAIL, TEST_PASSWORD } from "./e2e/helpers"

test("keeps the authenticated mobile transcript bounded and preserves drafts across history navigation", async ({ page, context }, info) => {
  const company = process.env.ASSISTANT_HISTORY_COMPANY
  const thread = process.env.ASSISTANT_HISTORY_SESSION
  const message = process.env.ASSISTANT_HISTORY_MESSAGE
  expect(company, "Run this test with the seeded assistant-history CI fixture").toBeTruthy()
  expect(thread).toBeTruthy()
  expect(message).toBeTruthy()
  const signIn = await page.request.post("/api/auth/signin", {
    data: { email: TEST_EMAIL, password: TEST_PASSWORD },
  })
  expect(signIn.ok()).toBe(true)
  const threadLink = new URLSearchParams({ assistantCompany: company!, assistantThread: thread! })
  await page.goto(`/overview?${threadLink}`)

  const panel = page.getByTestId("erp-ai-chat-panel")
  const input = panel.getByTestId("erp-ai-chat-input")
  const history = panel.getByRole("button", { name: "History", exact: true })
  const messages = panel.locator('[data-testid^="erp-ai-chat-message-"]')
  const older = panel.getByRole("button", { name: "Load older messages", exact: true })
  const search = panel.getByRole("searchbox", { name: "Search conversations", exact: true })
  const title = "Products long-thread acceptance"
  const recentMarker = "PRODUCTS-RECENT-CATALOG-2026"
  const draft = "Keep this question after visiting another conversation."
  const cdp = await context.newCDPSession(page)
  const heap = async () => {
    await cdp.send("HeapProfiler.collectGarbage")
    return (await cdp.send("Runtime.getHeapUsage")).usedSize
  }

  await expect(panel).toHaveAttribute("data-mode", "full")
  await expect(messages.first()).toBeVisible()
  await history.click()
  await panel.getByRole("combobox", { name: "Module", exact: true }).click()
  await page.getByRole("option", { name: "Products", exact: true }).click()
  const firstSearchPage = page.waitForResponse((response) => {
    const { pathname, searchParams } = new URL(response.url())
    return pathname === "/api/query/ai-chat-sessions"
      && searchParams.get("companyId") === company
      && searchParams.get("module") === "products"
      && searchParams.get("search") === recentMarker
      && !searchParams.has("cursor")
  })
  await search.fill(recentMarker)
  const response = await firstSearchPage
  expect(response.ok(), `Products transcript search returned HTTP ${response.status()}`).toBe(true)
  const firstPage = (await response.json()) as { data: unknown[]; nextCursor?: string }
  // The seeded newer Products thread is empty, so the matching transcript is on the next page.
  expect(firstPage.data).toEqual([])
  expect(firstPage.nextCursor).toBeTruthy()
  await panel.getByRole("button", { name: "Load more conversations", exact: true }).click()
  const hit = panel.getByRole("button", { name: title, exact: true }).filter({ hasText: recentMarker })
  await expect(hit).toBeVisible()
  await expect(panel.getByRole("button", { name: recentMarker, exact: true })).toHaveCount(0)
  await hit.click()
  await expect(messages.filter({ hasText: recentMarker }).first()).toBeVisible()

  // Measure the transcript window without a pinned search-result message.
  await history.click()
  await search.clear()
  await panel.getByRole("button", { name: title, exact: true }).filter({ hasNotText: recentMarker }).click()
  await expect(page).toHaveURL((url) => url.searchParams.get("assistantThread") === thread && !url.searchParams.has("assistantMessage"))
  await expect(messages.first()).toBeVisible()
  await expect(older).toBeVisible()
  await input.fill(draft)
  const baseline = await heap()
  const observations: number[] = []
  for (let cycle = 0; cycle < 5; cycle++) {
    await older.click()
    await expect(older).toBeEnabled()
    const count = await messages.count()
    expect(count).toBeGreaterThan(0)
    expect(count).toBeLessThanOrEqual(90)
    expect(await panel.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true)
    observations.push(await heap())
  }
  expect(Math.min(...observations.slice(-2))).toBeLessThan(baseline + 32 * 1024 * 1024)
  await writeFile(info.outputPath("browser-heap.json"), JSON.stringify({ baseline, observations }))

  const renamed = "Renamed Products history acceptance"
  const menu = panel.getByRole("button", { name: "Conversation actions", exact: true })
  await menu.click()
  await page.getByRole("menuitem", { name: "Rename", exact: true }).click()
  await panel.getByRole("textbox", { name: "Conversation title", exact: true }).fill(renamed)
  await panel.getByRole("button", { name: "Save", exact: true }).click()
  await expect(panel.getByText(renamed, { exact: true })).toBeVisible()
  await menu.click()
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click()
  await expect(panel.getByText("Restore this conversation to continue.", { exact: true })).toBeVisible()
  await expect(input).toHaveCount(0)
  const undo = panel.getByRole("button", { name: "Undo", exact: true })
  await expect(undo).toBeInViewport()
  await undo.click()
  await expect(input).toHaveValue(draft)
  await expect(undo).toHaveCount(0)
  await menu.click()
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click()
  await expect(input).toHaveCount(0)
  await history.click()
  await panel.getByRole("button", { name: "Archived", exact: true }).click()
  await search.clear()
  await panel.getByRole("button", { name: renamed, exact: true }).click()
  await menu.click()
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click()
  await expect(input).toHaveValue(draft)

  await history.click()
  await panel.getByRole("button", { name: "New chat", exact: true }).click()
  await expect(input).toHaveValue("")
  await history.click()
  await panel.getByRole("button", { name: "Recent", exact: true }).click()
  await panel.getByRole("button", { name: renamed, exact: true }).click()
  await expect(input).toHaveValue(draft)
  await expect(page).toHaveURL(new RegExp(`assistantThread=${thread}`))

  const query = new URLSearchParams({ assistantCompany: company!, assistantThread: thread!, assistantMessage: message! })
  await page.goto(`/overview?${query}`)
  await expect(panel).toBeVisible()
  await expect(older).toBeVisible()
  const originalMessage = messages.filter({ hasText: "Confirm Products mapping SKU-ALPHA-2026 before resuming." })
  await expect(originalMessage).toHaveAttribute("data-chat-message-id", message!)
  await expect(originalMessage).toBeInViewport()
  await originalMessage.getByRole("button", { name: "Use in new chat", exact: true }).first().click()
  await expect(page).toHaveURL(url => !url.searchParams.has("assistantThread") && !url.searchParams.has("assistantMessage"))
  const attached = panel.getByRole("list", { name: "Attached chat references", exact: true })
  await expect(attached).toContainText("Earlier chat message")
  await input.fill("Which product fields did we confirm?")
  await attached.getByRole("button", { name: "Remove Earlier chat message", exact: true }).click()
  await expect(attached).toHaveCount(0)
  await expect(input).toHaveValue("Which product fields did we confirm?")
})
