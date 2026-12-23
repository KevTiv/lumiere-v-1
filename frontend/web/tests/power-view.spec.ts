import { expect, test } from "@playwright/test"

test("report shortcuts, scoped preferences, access changes and column presets", async ({ page }) => {
  await page.goto("/power-view?company=7")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const power = button("Power view")
  const pins = page.getByRole("navigation", { name: "Pinned shortcuts" })
  await expect(power).toHaveAttribute("aria-pressed", "false")
  await power.click()
  await expect(pins.getByText("Generated reports")).toBeVisible()
  await button("Columns").click()
  await button("Review status").click()
  await page.keyboard.press("Alt+1")
  await expect(page).toHaveURL(/filter=state%3Agenerated.*company=7/, { timeout: 30000 })
  await expect(page.getByText("March review")).toBeVisible()
  await expect(page.getByText("April review")).toHaveCount(0)
  await pins.getByText("Trial balance").click()
  await expect(page.getByText("Operating cash")).toBeVisible()
  await button("Columns").click()
  await button("Closing balances").click()
  await expect(page.locator("tbody tr").first().locator("td")).toHaveCount(4)
  await button("Edit pins").click()
  await page.getByRole("checkbox", { name: /Draft reports/ }).uncheck()
  await page.keyboard.press("Escape")
  await page.reload()
  await expect(power).toHaveAttribute("aria-pressed", "true")
  await expect(pins.getByText("Draft reports")).toHaveCount(0)
  await expect(page.locator("tbody tr").first().locator("td")).toHaveCount(4)
  await button("Columns").click()
  await button("All columns").click()
  await expect(page.locator("tbody tr").first().locator("td")).toHaveCount(8)
  for (const label of ["Switch company", "Switch user"]) {
    await button(label).click()
    await expect(power).toHaveAttribute("aria-pressed", "false")
    await button(label).click()
    await expect(power).toHaveAttribute("aria-pressed", "true")
  }
  await expect(pins.getByText("Build a widget")).toBeVisible()
  await button("Change permissions").click()
  await expect(pins.getByText("Build a widget")).toHaveCount(0)
  await expect(pins.getByText("Trial balance")).toHaveCount(0)
  await button("My access").click()
  await page.getByText("Build reusable widgets").click()
  await expect(page.getByText("Explicit denial")).toBeVisible()
  await page.keyboard.press("Escape")
  await power.click()
  await expect(pins).toHaveCount(0)
})

test("accountants can open an owner queue on mobile without mistaking unavailable data for zero", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto("/power-view")
  await page.getByRole("button", { name: "Switch module" }).click()
  const power = page.getByRole("button", { name: "Power view" })
  await power.click()
  const pins = page.getByRole("navigation", { name: "Pinned shortcuts" })
  await expect(pins.getByRole("link").first()).toHaveText("Bank statements")
  await expect(pins.getByText("Draft bills")).toHaveText("Draft bills")
  await pins.getByText("Overdue invoices").click()
  await expect(page.getByTestId("fixture-queue")).toHaveText("overdue-invoices")
  await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", "compact")
  await page.getByRole("button", { name: "Columns", exact: true }).click()
  await page.getByRole("button", { name: "Outstanding balances" }).click()
  const tools = page.getByTestId("power-list-toolbar")
  await tools.getByRole("button", { name: "Filters", exact: true }).click()
  await tools.getByRole("combobox", { name: "Balance queue" }).click()
  await page.getByRole("option", { name: "Overdue", exact: true }).click()
  const top = async (name: string) => tools.getByRole("button", { name, exact: true }).evaluate(el => el.getBoundingClientRect().top)
  expect(await top("Filters")).toEqual(await top("Columns"))
  expect(await top("Filters")).toEqual(await top("Saved views"))
  await expect(page.getByText("INV-0183")).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  await power.click()
  await expect(page.getByTestId("finance-money-list")).toHaveAttribute("data-density", "comfortable")
})

test("saved invoice views restore filters and columns, and stay scoped to the current user", async ({ page }) => {
  await page.goto("/power-view?module=accounting")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await expect(page.getByText("INV-0183")).toBeVisible()
  await button("Power view").click()
  const tools = page.getByTestId("power-list-toolbar")
  await expect(tools.getByRole("region")).toHaveCount(0)
  await button("Filters").click()
  await tools.getByRole("combobox", { name: "Balance queue" }).click()
  await page.getByRole("option", { name: "Overdue", exact: true }).click()
  await expect(page.getByText("INV-0183")).toBeVisible()
  await expect(page.getByText("INV-0187")).toHaveCount(0)
  await button("Columns").click()
  await expect(tools.getByRole("region")).toHaveCount(1)
  await button("Outstanding balances").click()
  await expect(button("Outstanding balances")).toHaveAttribute("aria-pressed", "true")
  await button("Saved views").click()
  await tools.getByPlaceholder("View name").fill("Collections")
  await button("Save").click()
  await expect(button("Saved views")).toBeFocused()
  await button("Clear filters").click()
  await button("Columns").click()
  await button("All columns").click()
  await expect(page.getByText("INV-0187")).toBeVisible()
  await page.reload()
  await button("Saved views").click()
  await button("Collections").click()
  await expect(page.getByText("INV-0183")).toBeVisible()
  await expect(page.getByText("INV-0187")).toHaveCount(0)
  await button("Columns").click()
  await expect(button("Outstanding balances")).toHaveAttribute("aria-pressed", "true")
  await page.keyboard.press("Escape")
  await expect(button("Columns")).toBeFocused()
  await button("Switch user").click()
  await button("Power view").click()
  await button("Saved views").click()
  await expect(button("Collections")).toHaveCount(0)
  await expect(page.getByText("INV-0187")).toBeVisible()
})

test("syncs a personal invoice view to a fresh browser and publishes a role default", async ({ browser }) => {
  test.setTimeout(120_000)
  // The backend test exercises SQL and RBAC. Here both isolated browsers share only the HTTP contract.
  type View = { name: string; filters: Record<string, string>; hiddenColumns: string[]; search: string }
  let views: View[] = []
  let revision = 0
  let role: View | null = null
  let roleRevision = 0
  let conflict = false
  const visit = async (admin: boolean) => {
    const page = await browser.newPage()
    await page.route("**/api/presentation/list-views/**", async route => {
      const url = new URL(route.request().url())
      expect(url.pathname).toBe("/api/presentation/list-views/accounting/invoices")
      expect(url.searchParams.get("companyId")).toBe("7")
      expect(url.searchParams.get("organizationId")).toBe("1")
      if (route.request().method() === "PUT") {
        const input = route.request().postDataJSON()
        expect(input.expectedActor).toBe("alex")
        if (input.audience === "personal") {
          if (conflict || input.expectedRevision !== String(revision)) {
            conflict = false
            await route.fulfill({ status: 409, json: {} })
            return
          }
          views = input.views
          revision++
        } else {
          expect(admin).toBe(true)
          expect(input.audience).toBe("role:8")
          expect(input.expectedRevision).toBe(String(roleRevision))
          role = input.views[0] ?? null
          roleRevision++
        }
      }
      const target = { audience: "role:8", label: "Accountants", revision: String(roleRevision), view: role }
      await route.fulfill({ json: {
        actor: "alex", revision: String(revision), canSave: true, views,
        effective: role ? target : null,
        targets: admin ? [{ audience: "company", label: "", revision: "0", view: null }, target] : [],
      } })
    })
    await page.goto("/power-view?module=accounting&sync=1")
    await expect(page.getByText("INV-0183")).toBeVisible({ timeout: 30000 })
    return page
  }
  const first = await visit(true)
  const button = (name: string) => first.getByRole("button", { name, exact: true })
  await button("Filters").click()
  await first.getByRole("combobox", { name: "Balance queue" }).click()
  await first.getByRole("option", { name: "Overdue", exact: true }).click()
  await button("Columns").click()
  await button("Outstanding balances").click()
  await button("Saved views").click()
  await first.getByPlaceholder("View name").fill("My collection queue")
  await button("Save").click()
  await expect(button("Saved views")).toHaveAttribute("aria-expanded", "false")
  expect(views[0]).toMatchObject({ filters: { queue: "overdue" }, hiddenColumns: ["issueDate", "amountTotal"] })

  const second = await visit(false)
  const action = (name: string) => second.getByRole("button", { name, exact: true })
  await action("Saved views").click()
  await expect(second.getByRole("combobox", { name: "Audience" })).toHaveCount(0)
  await action("My collection queue").click()
  await expect(second.getByText("INV-0187")).toHaveCount(0)
  await expect(second.getByRole("columnheader", { name: "Issue Date" })).toHaveCount(0)
  await action("Saved views").click()
  conflict = true
  await second.getByPlaceholder("View name").fill("Keep this draft")
  await action("Save").click()
  await expect(second.getByText(/Another device changed/)).toBeVisible()
  await action("Refresh").click()
  await expect(second.getByPlaceholder("View name")).toHaveValue("Keep this draft")
  await expect(action("Save")).toBeEnabled()
  await second.close()

  await button("Saved views").click()
  await first.getByRole("combobox", { name: "Audience" }).click()
  await first.getByRole("option", { name: "Accountants" }).click()
  await first.getByLabel("Default name").fill("Collections")
  await button("Use current view").click()
  expect(roleRevision).toBe(0)
  await button("Confirm").click()
  await expect(first.getByText(/Default updated/)).toBeVisible()
  const fresh = await visit(false)
  await expect(fresh.getByText("INV-0187")).toHaveCount(0)
  await expect(fresh.getByRole("columnheader", { name: "Issue Date" })).toHaveCount(0)
  await fresh.getByRole("button", { name: "Clear filters" }).click()
  await expect(fresh.getByText("INV-0187")).toBeVisible()
  await fresh.getByRole("button", { name: "Saved views", exact: true }).click()
  await fresh.getByRole("button", { name: "Apply default" }).click()
  await expect(fresh.getByText("INV-0187")).toHaveCount(0)
  await fresh.close()
  await button("Remove default").click()
  await button("Confirm").click()
  await expect(button("Remove default")).toHaveCount(0)
  expect(roleRevision).toBe(2)
  expect(views).toHaveLength(1)
  await first.close()
})
