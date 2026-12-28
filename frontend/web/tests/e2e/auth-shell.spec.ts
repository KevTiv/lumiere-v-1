import { expect, test } from "@playwright/test"

import {
  expectAuthenticatedShell,
  gotoModule,
  installPostHogResetProbe,
  signIn,
} from "./helpers"

test.describe("public access", { tag: "@unauthenticated" }, () => {
  test("private alpha redirects the anonymous root to sign-in", async ({ page }) => {
    await page.goto("/")
    await expect(page).toHaveURL(/\/sign-in(?:\?|$)/)
    await expect(page.getByRole("heading", { name: /run your operations/i })).toBeHidden()
    await expect(page.getByTestId("overview-dashboard")).toBeHidden()
  })

  test("overview redirects unauthenticated users to sign-in", async ({ page }) => {
    await page.goto("/overview")

    await expect(page).toHaveURL(/\/sign-in\?/)
    const url = new URL(page.url())
    expect(url.searchParams.get("callbackUrl")).toBe("/overview")
  })
})

test.describe("sign-in and sign-out", () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test("seeded user can sign in and see the authenticated shell", { tag: "@p0" }, async ({ page }) => {
    await signIn(page)
    await expectAuthenticatedShell(page)
  })

  test("sign out resets analytics identity and returns to sign-in", async ({ page }) => {
    const resetProbe = await installPostHogResetProbe(page)
    await signIn(page)

    await page.getByTestId("workspace-account-menu").click()
    await page.getByTestId("workspace-sign-out").click()

    await expect.poll(() => resetProbe.wasReset()).toBe(true)
    await expect(page).toHaveURL(/\/sign-in(?:\?|$)/)
  })
})

test.describe("authenticated shell", () => {
  test("authenticated shell can open high-value module routes", { tag: "@p0" }, async ({ page }) => {
    await gotoModule(page, "/overview")

    const modules = [
      { route: "/crm", id: "crm" },
      { route: "/sales", id: "sales" },
      { route: "/inventory", id: "inventory" },
      { route: "/helpdesk", id: "helpdesk" },
      { route: "/proposals", id: "proposals" },
      { route: "/accounting", id: "accounting" },
    ]

    for (const module of modules) {
      await gotoModule(page, module.route, module.id)
    }

    await gotoModule(page, "/settings")
    await expect(page.getByRole("heading", { name: /settings/i })).toBeVisible()
  })

  test("an unknown address shows the not-found page", { tag: "@p0" }, async ({ page }) => {
    await page.goto("/no-such-page")
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible()
    await page.getByRole("link", { name: "Back to Overview" }).click()
    await expect(page).toHaveURL(/\/overview(?:\?|$)/)
  })
})
