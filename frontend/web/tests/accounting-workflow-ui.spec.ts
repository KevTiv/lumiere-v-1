import { humanTaskDecisionExpectation } from "../../packages/query-hooks/src/hooks/human-task-command"
import { chooseSelectOptionByTriggerValue } from "./e2e/helpers-legacy"
import { test as base, expect, type Locator, type Page } from "@playwright/test"

const exactInvoice = "9007199254740993"
const test = base.extend<{ workflowReady: void }>({
  // Compiling /workflows in Next's dev server has its own setup budget.
  workflowReady: [
    async ({ page }, use) => {
      const requests: string[] = []
      page.on("request", (request) => {
        if (new URL(request.url()).pathname.startsWith("/api/")) requests.push(request.url())
      })
      try {
        await page.goto("/workflows")
        await expect(page.getByTestId("workflow-fixture-disclosure")).toHaveAttribute("data-hydrated", "true")
        await expect(page.getByTestId(`entity-row-${exactInvoice}`)).toBeVisible()
        await page.evaluate(async () => {
          await document.fonts.ready
        })
        await expect(page.locator("body")).toHaveCSS("font-family", /Geist/)
        await use()
      } finally {
        expect(requests, "Workflow fixtures must not call ERP APIs").toEqual([])
      }
    },
    { auto: true, timeout: 90_000 },
  ],
})

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1)
}
async function touchTargets(page: Page, width: number, controls: Locator[]) {
  if (width >= 1024) return
  expect(await page.evaluate(() => matchMedia("(pointer: coarse)").matches)).toBe(true)
  for (const control of controls) expect(await control.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThanOrEqual(44)
}
async function openToolbarPanel(list: Locator, panel: "filters" | "actions") {
  await expect(list.getByTestId("accounting-worklist-toolbar")).toBeVisible()
  const toggle = list.getByTestId(`list-${panel}-toggle`)
  if (await toggle.isVisible() && await toggle.getAttribute("aria-expanded") !== "true") {
    await toggle.click()
    await expect(toggle).toHaveAttribute("aria-expanded", "true")
  }
}
async function openWorklistSettings(list: Locator) {
  await openToolbarPanel(list, "actions")
  const disclosure = list.getByRole("button", { name: "View settings", exact: true })
  if (await disclosure.getAttribute("aria-expanded") !== "true") await disclosure.click()
}
async function selectBank(page: Page) {
  await page.getByTestId("reconciliation-candidate-501").getByRole("checkbox").check()
  await expect(page.getByTestId("reconciliation-confirm")).toBeDisabled()
  await page.getByTestId("reconciliation-candidate-502").getByRole("checkbox").check()
  await page.getByRole("checkbox", { name: /I reviewed the statement/ }).check()
}
async function openEmail(page: Page) {
  await page.getByRole("tab", { name: "Email review", exact: true }).click()
  await page.getByRole("button", { name: "Review synthetic invoice email", exact: true }).click()
  await expect(page.getByTestId("invoice-email-review")).toBeVisible()
}
async function approveEmail(page: Page) {
  await page.getByTestId("invoice-email-recipient").fill("alpha@example.test")
  await page.getByRole("checkbox", { name: /I reviewed this recipient/ }).check()
}

for (const width of [320, 390, 768, 1440]) {
  test.describe(`${width}px actual accounting workflows with synthetic boundaries`, () => {
    test.use({ viewport: { width, height: width < 768 ? 844 : 1000 }, hasTouch: width < 1024 })

    test("saved worklists preserve exact record identity and isolate company and document-kind preferences", async ({ page }) => {
      const list = page.getByTestId("accounting-invoice-worklist")
      await expect(list.getByTestId("entity-row-9007199254740992")).toBeVisible()
      await expect(list.getByTestId("entity-row-999")).toHaveCount(0)
      await expect(list.getByTestId("entity-row-998")).toHaveCount(0)
      await expect(list.locator(`a[href='/accounting/invoices/${exactInvoice}']`)).toHaveCount(1)
      const row = list.getByTestId(`entity-row-${exactInvoice}`)
      await row.focus()
      await page.keyboard.press("Enter")
      await expect(page.getByTestId("workflow-fixture-state")).toContainText(`selected ${exactInvoice}`)
      await openToolbarPanel(list, "filters")
      await touchTargets(page, width, [list.getByLabel("Search", { exact: true }), list.getByRole("combobox", { name: "Currency", exact: true }), row.getByRole("checkbox").locator("..")])
      const table = list.locator('[data-slot="table-container"]')
      if (width < 768) expect(await table.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true)
      await chooseSelectOptionByTriggerValue(
        page,
        list.getByRole("combobox", { name: "Currency", exact: true }),
        "1",
      )
      await openWorklistSettings(list)
      await list.getByRole("button", { name: "Columns", exact: true }).click()
      await page.getByRole("menuitemcheckbox", { name: "Due Date", exact: true }).click()
      await page.keyboard.press("Escape")
      await list.getByLabel("View name", { exact: true }).fill("Synthetic EUR review")
      await list.getByRole("button", { name: "Save view", exact: true }).click()
      await page.reload()
      await openToolbarPanel(list, "filters")
      await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toContainText("EUR")
      await expect(list.getByRole("columnheader", { name: /Due Date/ })).toHaveCount(0)
      await openWorklistSettings(list)
      await list.getByRole("combobox", { name: "Saved views", exact: true }).click()
      await expect(page.getByRole("option", { name: "Synthetic EUR review", exact: true })).toHaveCount(1)
      await page.keyboard.press("Escape")
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await expect(list.getByTestId("entity-row-999")).toBeVisible()
      await openToolbarPanel(list, "filters")
      await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toContainText("All currencies")
      await openWorklistSettings(list)
      await list.getByRole("combobox", { name: "Saved views", exact: true }).click()
      await expect(page.getByRole("option", { name: "Synthetic EUR review", exact: true })).toHaveCount(0)
      await page.keyboard.press("Escape")
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await openToolbarPanel(list, "filters")
      await expect(list.getByRole("combobox", { name: "Currency", exact: true })).toContainText("EUR")
      await page.getByRole("tab", { name: "Bill worklist", exact: true }).click()
      const bills = page.getByTestId("accounting-bill-worklist")
      await expect(bills.getByTestId("entity-row-201")).toBeVisible()
      await expect(bills.getByTestId("entity-row-299")).toHaveCount(0)
      await openToolbarPanel(bills, "filters")
      await expect(bills.getByRole("combobox", { name: "Currency", exact: true })).toContainText("All currencies")
      await openWorklistSettings(bills)
      await bills.getByRole("combobox", { name: "Saved views", exact: true }).click()
      await expect(page.getByRole("option", { name: "Synthetic EUR review", exact: true })).toHaveCount(0)
      await page.keyboard.press("Escape")
      await noOverflow(page)
    })

    test("unavailable sources hide cached money and linked filters remain authoritative", async ({ page }) => {
      const list = page.getByTestId("accounting-invoice-worklist")
      await expect(list.getByRole("region", { name: "Totals by currency" })).toContainText("EUR")
      await expect(list.getByRole("region", { name: "Totals by currency" })).toContainText("USD")
      for (const state of ["loading", "error", "denied"]) {
        await page.getByRole("button", { name: "Cycle synthetic source state", exact: true }).click()
        await expect(page.getByTestId("workflow-fixture-state")).toContainText(`source ${state}`)
        await expect(page.getByTestId(`entity-row-${exactInvoice}`)).toHaveCount(0)
        await expect(page.getByRole("region", { name: "Totals by currency" })).toHaveCount(0)
      }
      await page.getByRole("button", { name: "Cycle synthetic source state", exact: true }).click()
      await expect(list.getByTestId(`entity-row-${exactInvoice}`)).toBeVisible()
      await openWorklistSettings(list)
      await list.getByLabel("View name", { exact: true }).fill("All synthetic documents")
      await list.getByRole("button", { name: "Save view", exact: true }).click()
      await page.getByRole("button", { name: "Apply linked overdue filter", exact: true }).click()
      await chooseSelectOptionByTriggerValue(
        page,
        list.getByRole("combobox", { name: "Saved views", exact: true }),
        "saved:All synthetic documents",
      )
      await openToolbarPanel(list, "filters")
      await expect(list.getByRole("combobox", { name: "Balance queue", exact: true })).toContainText("Overdue")
      await expect(list.getByRole("combobox", { name: "Balance queue", exact: true })).toBeDisabled()
      await expect(list.getByTestId("entity-row-9007199254740992")).toHaveCount(0)
      await expect(list.getByTestId("entity-row-103")).toHaveCount(0)
      await list.getByRole("button", { name: "Clear Balance queue filter", exact: true }).click()
      await expect(list.getByTestId("entity-row-103")).toBeVisible()
      await noOverflow(page)
    })

    test("bank matching requires exact complete records and explicit review before one scoped settlement", { tag: "@aside-fit" }, async ({ page }) => {
      await page.getByRole("tab", { name: "Bank matching", exact: true }).click()
      const desk = page.getByTestId("reconciliation-workbench")
      await expect(desk.getByTestId("reconciliation-candidate-599")).toHaveCount(0)
      await expect(desk.getByTestId("reconciliation-candidate-598")).toHaveCount(0)
      await expect(desk.getByTestId("reconciliation-candidate-501").getByRole("link")).toHaveAttribute("href", `/accounting/invoices/${exactInvoice}`)
      await page.getByRole("button", { name: "Toggle synthetic action permission", exact: true }).click()
      await expect(desk.getByTestId("reconciliation-candidate-501").getByRole("checkbox")).toBeDisabled()
      await expect(desk.getByTestId("reconciliation-confirm")).toBeDisabled()
      await page.getByRole("button", { name: "Toggle synthetic action permission", exact: true }).click()
      await touchTargets(page, width, [desk.getByRole("textbox", { name: "Search matching records" }), desk.getByTestId("reconciliation-candidate-501").getByRole("checkbox").locator(".."), desk.getByTestId("reconciliation-confirm")])
      if (width >= 1024) {
        await desk.evaluate((node) => { node.style.maxWidth = "42rem" })
      }
      const bank = await desk.getByRole("region", { name: "Current bank line" }).boundingBox()
      const candidates = await desk.getByRole("region", { name: "Eligible journal items" }).boundingBox()
      const review = await desk.getByRole("region", { name: "Review selected matches" }).boundingBox()
      expect(candidates!.y).toBeGreaterThanOrEqual(bank!.y + bank!.height)
      expect(review!.y).toBeGreaterThanOrEqual(candidates!.y + candidates!.height)
      await selectBank(page)
      await expect(desk.getByTestId("reconciliation-confirm")).toBeEnabled()
      await desk.getByTestId("reconciliation-confirm").click()
      await expect(desk.getByTestId("reconciliation-operation")).toContainText("Bank settlement confirmed")
      await expect(desk.getByTestId("reconciliation-operation")).toContainText("invoice balances are settled")
      await expect(page.getByTestId("workflow-fixture-state")).toContainText("bank dispatches 1; bank checks 0")
      await noOverflow(page)
    })

    test("rejected bank selections survive and unknown actions check original IDs without redispatch", async ({ page }) => {
      await page.getByRole("button", { name: "Reject synthetic bank action", exact: true }).click()
      await page.getByRole("tab", { name: "Bank matching", exact: true }).click()
      await selectBank(page)
      await page.getByTestId("reconciliation-confirm").click()
      await expect(page.getByTestId("reconciliation-workbench").getByRole("alert")).toContainText("Synthetic bank-link rejection")
      await expect(page.getByTestId("reconciliation-candidate-501").getByRole("checkbox")).toBeChecked()
      await expect(page.getByTestId("reconciliation-candidate-502").getByRole("checkbox")).toBeChecked()
      await expect(page.getByTestId("reconciliation-confirm")).toBeDisabled()
      await page.getByRole("button", { name: "Lose synthetic bank response", exact: true }).click()
      await page.getByRole("checkbox", { name: /I reviewed the statement/ }).check()
      await page.getByTestId("reconciliation-confirm").click()
      await expect(page.getByTestId("reconciliation-operation")).toContainText("Previous action is unconfirmed")
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await expect(page.getByTestId("reconciliation-operation")).toContainText("Company #11 · Statement #201 · Bank line #301")
      await expect(page.getByRole("region", { name: "Eligible journal items" })).toHaveCount(0)
      await page.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(page.getByTestId("workflow-fixture-state")).toContainText("bank dispatches 2; bank checks 1")
      await page.getByRole("button", { name: "Check original action", exact: true }).click()
      await expect(page.getByTestId("reconciliation-operation")).toContainText("Bank settlement confirmed")
      await expect(page.getByTestId("workflow-fixture-state")).toContainText("bank dispatches 2; bank checks 2")
      await noOverflow(page)
    })

    test("email review validates literal queue content and keeps compact-height actions reachable", async ({ page }) => {
      await openEmail(page)
      const dialog = page.getByTestId("invoice-email-review")
      const template = dialog.getByTestId("invoice-email-template")
      await template.click()
      await expect(page.getByRole("option", { name: /FOREIGN COMPANY/ })).toHaveCount(0)
      await page.keyboard.press("Escape")
      await dialog.getByTestId("invoice-email-recipient").fill("not-an-email")
      await expect(dialog.getByTestId("invoice-email-queue")).toBeDisabled()
      await chooseSelectOptionByTriggerValue(page, template, "103")
      await expect(dialog.getByRole("checkbox", { name: "Attach the managed invoice PDF", exact: true })).toBeChecked()
      await expect(dialog.getByTestId("invoice-email-queue")).toBeDisabled()
      await chooseSelectOptionByTriggerValue(page, template, "104")
      await expect(dialog.getByRole("alert")).toContainText(/placeholder/i)
      await chooseSelectOptionByTriggerValue(page, template, "101")
      await expect(dialog.getByTestId("invoice-email-body")).toContainText("<strong>Synthetic literal message</strong>")
      await expect(dialog.getByTestId("invoice-email-body").locator("strong")).toHaveCount(0)
      await approveEmail(page)
      await dialog.getByRole("button", { name: "Review PDF", exact: true }).click()
      await touchTargets(page, width, [dialog.getByTestId("invoice-email-recipient"), template, dialog.getByTestId("invoice-email-queue"), dialog.locator('label[for="invoice-email-reviewed"]')])
      if (width < 768) {
        await page.setViewportSize({ width, height: 480 })
        await dialog.getByTestId("invoice-email-queue").scrollIntoViewIfNeeded()
        await expect(dialog.getByTestId("invoice-email-queue")).toBeInViewport()
        await expect(dialog.getByRole("button", { name: "Close review", exact: true })).toBeInViewport()
      }
      await noOverflow(page)
      await dialog.getByTestId("invoice-email-queue").click()
      await expect(dialog.getByTestId("invoice-email-result")).toContainText("Email queue confirmed")
      await expect(dialog.getByTestId("invoice-email-result")).toContainText("Sending and delivery are not confirmed")
      await expect(dialog.getByTestId("invoice-email-queue")).toHaveCount(0)
      await dialog.getByRole("button", { name: "Close review", exact: true }).click()
      await expect(page.getByTestId("workflow-fixture-state")).toContainText(`email dispatches 1; email checks 0; PDF review ${exactInvoice}`)
      await noOverflow(page)
    })

    test("email rejection retains edits and unknown recovery cannot retarget or replay across company changes", async ({ page }) => {
      await page.getByRole("button", { name: "Reject synthetic email action", exact: true }).click()
      await openEmail(page)
      const dialog = page.getByTestId("invoice-email-review")
      await approveEmail(page)
      await dialog.getByTestId("invoice-email-queue").click()
      await expect(dialog.getByRole("alert")).toContainText("Synthetic queue rejection")
      await expect(dialog.getByTestId("invoice-email-recipient")).toHaveValue("alpha@example.test")
      await dialog.getByRole("button", { name: "Close review", exact: true }).click()
      await page.getByRole("button", { name: "Lose synthetic email response", exact: true }).click()
      await page.getByRole("button", { name: "Review synthetic invoice email", exact: true }).click()
      await dialog.getByTestId("invoice-email-queue").click()
      await expect(dialog.getByTestId("invoice-email-result")).toContainText("Queue status unknown")
      await dialog.getByRole("button", { name: "Close review", exact: true }).click()
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await page.getByRole("button", { name: "Review synthetic invoice email", exact: true }).click()
      await expect(dialog.getByRole("alert")).toContainText(`This review still belongs to INV/SYNTHETIC/${exactInvoice}`)
      await expect(dialog.getByTestId("invoice-email-check")).toBeDisabled()
      await expect(dialog.getByTestId("invoice-email-recipient")).toHaveCount(0)
      await dialog.getByRole("button", { name: "Close review", exact: true }).click()
      await page.getByRole("button", { name: "Switch synthetic company", exact: true }).click()
      await page.getByRole("button", { name: "Toggle synthetic action permission", exact: true }).click()
      await page.getByRole("button", { name: "Review synthetic invoice email", exact: true }).click()
      await expect(dialog.getByTestId("invoice-email-check")).toBeEnabled()
      await dialog.getByTestId("invoice-email-check").click()
      await expect(dialog).toContainText("Original queue review retained")
      await dialog.getByTestId("invoice-email-check").click()
      await expect(dialog).toContainText("Its queue record was confirmed. Sending and delivery are not confirmed.")
      await dialog.getByRole("button", { name: "Close review", exact: true }).click()
      await expect(page.getByTestId("workflow-fixture-state")).toContainText("email dispatches 2; email checks 2")
      await noOverflow(page)
    })

    test("legacy buyer identity is explicitly unavailable and V2 legal details stay captured after CRM changes", async ({ page }) => {
      await page.getByRole("tab", { name: "Buyer snapshots", exact: true }).click()
      const legacy = page.getByRole("region", { name: "Legacy buyer snapshot", exact: true })
      const captured = page.getByRole("region", { name: "Captured buyer snapshot", exact: true })
      await expect(legacy).toContainText("Customer billing details were not captured")
      await expect(legacy).not.toContainText("CAPTURED-BUYER-TAX")
      await expect(captured).toContainText("Captured Buyer Legal Identity Limited")
      await expect(captured).toContainText("10 Captured Legal Street")
      await expect(captured).toContainText("CAPTURED-BUYER-TAX")
      await expect(captured).toContainText("captured-buyer@example.test")
      const draft = page.getByRole("region", { name: "Draft captured buyer snapshot", exact: true })
      await expect(draft).toContainText("Captured Buyer Legal Identity Limited")
      await expect(draft).toContainText("Captured when this draft was created. Posting refreshes billing details from the linked customer.")
      await page.getByRole("button", { name: "Change synthetic live CRM contact", exact: true }).click()
      await expect(page.getByTestId("synthetic-live-contact")).toContainText("Changed CRM")
      await expect(captured).not.toContainText("Changed CRM")
      await expect(draft).not.toContainText("Changed CRM")
      await page.getByRole("button", { name: "Dark workspace", exact: true }).click()
      await expect(page.locator("html")).toHaveClass(/dark/)
      await expect(captured.getByTestId("invoice-document")).toHaveCSS("background-color", "rgb(255, 255, 255)")
      await noOverflow(page)
    })
  })
}

base("reviewed Sales workflow resumes after a lost payment response", async ({ page }) => {
  await page.goto("/sales-continuation")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  await button("Continue Sales workflow").click()
  for (const action of ["Confirm order", "Confirm transfer", "Reserve stock", "Validate delivery", "Create invoice",
    "Post invoice", "Record customer payment", "Post payment", "Reconcile payment"]) {
    await button(`Review · ${action}`).click()
    await button(action).click()
    await expect(button(action)).toBeVisible()
    for (const field of await page.locator("input[name]").all()) {
      const name = await field.getAttribute("name")
      if (name === "percentage" || name === "amount" || name?.startsWith("quantity-") || name?.startsWith("invoice-")) continue
      await field.fill(name === "date" ? "2026-03-01" : name === "ref" ? "Deposit 27" : "15")
    }
    await page.getByRole("checkbox").check()
    await button(action).click()
    if (action === "Record customer payment") {
      await expect(page.getByText("Receipt Deposit 27")).toBeVisible()
      await button("Reopen conversation").click()
      await button("Continue Sales workflow").click()
    }
  }
  await expect(page.getByText("Reconciled · Invoice balance 0")).toBeVisible()
  await expect(page.getByTestId("commands")).toHaveText("confirm,prepare,reserve,deliver,invoice,postInvoice,receive,postPayment,reconcile")
})

base("reviewed Sales workflow resumes split shipments, invoices and partial receipts", async ({ page }) => {
  base.setTimeout(90_000)
  await page.goto("/sales-continuation?split")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  async function submit(action: string, values: Record<string, string> = {}) {
    await button(`Review · ${action}`).click()
    for (const [name, value] of Object.entries(values)) await page.locator(`input[name="${name}"]`).fill(value)
    await page.getByRole("checkbox").check()
    await button(action).click()
  }
  await button("Continue Sales workflow").click()
  await submit("Confirm order")
  for (const [index, amounts] of [[25, 35], [40]].entries()) {
    await submit("Confirm transfer")
    await submit("Reserve stock")
    await submit("Validate delivery", { [`quantity-${25 + index}`]: index ? "4" : "6" })
    await expect(page.getByText(`Ready to invoice · ${index ? 40 : 60}`)).toBeVisible()
    await submit("Create invoice", { journalId: "1", defaultIncomeAccountId: "4", receivableAccountId: "2" })
    await submit("Post invoice", { cogsAccountId: "5", inventoryAccountId: "6" })
    for (const amount of amounts) {
      await expect(page.getByText(`Invoice #${71 + index} · Balance ${amount === 25 ? 60 : amount}`)).toBeVisible()
      await submit("Record customer payment", {
        journalId: "3", date: "2026-03-01", amount: String(amount), ref: `Receipt-${amount}`,
      })
      await expect(page.getByText(`Receipt Receipt-${amount} · ${amount}`)).toBeVisible()
      await button("Reopen conversation").click()
      await button("Continue Sales workflow").click()
      await submit("Post payment")
      await submit("Reconcile payment")
    }
  }
  await expect(page.getByText("Reconciled · Invoice balance 0")).toBeVisible()
  await expect(page.getByRole("link", { name: /Delivery #/ })).toHaveCount(2)
  await expect(page.getByRole("link", { name: /Invoice #/ })).toHaveCount(2)
  await expect(page.getByRole("link", { name: /Payment #/ })).toHaveCount(3)
  await expect(page.getByTestId("commands")).toHaveText([
    "confirm,prepare,reserve,deliver,invoice,postInvoice,receive,postPayment,reconcile",
    "receive,postPayment,reconcile,prepare,reserve,deliver,invoice,postInvoice,receive,postPayment,reconcile",
  ].join(","))
})

base("reviewed Sales workflow applies an advance, splits billing, clears the bank line and posts a return credit", async ({ page }) => {
  base.setTimeout(90_000)
  await page.goto("/sales-continuation?split")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  async function submit(action: string, values: Record<string, string> = {}) {
    await button(`Review · ${action}`).click()
    for (const [name, value] of Object.entries(values)) await page.locator(`input[name="${name}"]`).fill(value)
    await page.getByRole("checkbox").check()
    await button(action).click()
    await expect(button(action)).toHaveCount(0)
    await expect(page.getByRole("region", { name: "Sales workflow" }).getByRole("alert")).toHaveCount(0)
  }
  const journal = { journalId: "1", defaultIncomeAccountId: "4", receivableAccountId: "2" }
  const accounts = { cogsAccountId: "5", inventoryAccountId: "6" }
  await button("Continue Sales workflow").click()
  await submit("Confirm order")
  await submit("Record deposit", { journalId: "3", date: "2026-03-01", amount: "10", ref: "Advance" })
  await submit("Post payment")
  await submit("Confirm transfer")
  await submit("Reserve stock")
  await submit("Validate delivery")
  await submit("Create invoice", { ...journal, percentage: "30" })
  await submit("Post invoice", accounts)
  await submit("Reconcile payment")
  await submit("Create invoice", journal)
  await submit("Post invoice", accounts)
  await submit("Record customer payment", { journalId: "3", date: "2026-03-02", amount: "80", ref: "Combined" })
  await submit("Post payment")
  await expect(page.getByText("Apply in order to #71, #72.")).toBeVisible()
  await submit("Reconcile payment")
  await submit("Reconcile bank statement line", { bankLineId: "77" })
  await expect(page.getByText("Bank statement line #77 · Reconciled")).toBeVisible()
  await submit("Request return", { quantity: "2", reason: "Damaged" })
  await submit("Confirm return")
  await submit("Confirm incoming transfer")
  await submit("Reserve return")
  await submit("Receive returned goods")
  await button("Review · Create replacement draft").click()
  await expect(page.getByText("Replacement total · 20 in currency #1, including tax")).toBeVisible()
  await expect(page.getByRole("checkbox")).not.toBeChecked()
  await button("Cancel").click()
  await submit("Create replacement draft")
  const replacement = page.getByRole("link", { name: "Replacement #101" })
  await expect(replacement).toHaveAttribute("href", "/sales/orders/101")
  await expect(button("Review · Create replacement draft")).toHaveCount(0)
  await button("Reopen conversation").click()
  await button("Continue Sales workflow").click()
  await expect(replacement).toBeVisible()
  await expect(button("Review · Create replacement draft")).toHaveCount(0)
  await submit("Create credit note", journal)
  await submit("Post credit note", accounts)
  await expect(page.getByText("Credit note #90 · 20")).toBeVisible()
  await expect(page.getByText("Credit note posted.")).toBeVisible()
  await submit("Record customer refund", { journalId: "3", date: "2026-03-03", ref: "Payout" })
  await submit("Post refund")
  await submit("Apply refund to credit")
  await expect(page.getByText("Return #31 · Credit #90 · Outstanding 0")).toBeVisible()
  await submit("Request return", { quantity: "8", reason: "Wrong size" })
  await submit("Confirm return")
  await submit("Confirm incoming transfer")
  await submit("Reserve return")
  await submit("Receive returned goods")
  await submit("Create credit note", journal)
  await submit("Post credit note", accounts)
  await expect(page.getByText("Credit note #91 · 80")).toBeVisible()
  await expect(button("Review · Request return")).toHaveCount(0)
  await submit("Record customer refund", { journalId: "3", date: "2026-03-04", ref: "Payout 2", amount: "32.15" })
  await submit("Post refund")
  await expect(page.getByText("Apply refund to credit #91 · 32.15")).toBeVisible()
  await submit("Apply refund to credit")
  await button("Reopen conversation").click()
  await button("Continue Sales workflow").click()
  await expect(page.getByText("Return #41 · Credit #91 · Outstanding 47.85")).toBeVisible()
  await submit("Record customer refund", { journalId: "3", date: "2026-03-05", ref: "Payout 3" })
  await submit("Post refund")
  await expect(page.getByText("Apply refund to credit #91 · 47.85")).toBeVisible()
  await submit("Apply refund to credit")
  await expect(page.getByRole("link", { name: /Refund #/ })).toHaveCount(3)
  await expect(button("Review · Record customer refund")).toHaveCount(0)
})

base("reviewed Sales workflow shows all cross-order targets before combining a payment", async ({ page }) => {
  base.setTimeout(90_000)
  await page.goto("/sales-continuation?split")
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  async function submit(action: string, values: Record<string, string> = {}) {
    await button(`Review · ${action}`).click()
    if (action === "Combine orders") {
      await page.getByLabel("Other order IDs, separated by commas").fill("28")
      await button("Check balances").click()
      const partial = !!values["share-28"]
      await expect(page.getByText(`Order #28 · Invoice #75 · ${partial ? 50 : 40}`)).toBeVisible()
      await expect(page.getByLabel("Full payment received")).toHaveValue(partial ? "150" : "110")
      if (partial) await page.getByRole("checkbox").check()
    }
    for (const [name, value] of Object.entries(values)) await page.locator(`input[name="${name}"]`).fill(value)
    if (values["share-28"]) {
      await expect(page.getByRole("checkbox")).not.toBeChecked()
      await expect(page.getByLabel("Total payment received")).toHaveValue("40")
    }
    await page.getByRole("checkbox").check()
    await button(action).click()
    await expect(button(action)).toHaveCount(0)
  }
  await button("Continue Sales workflow").click()
  for (const step of ["Confirm order", "Confirm transfer", "Reserve stock", "Validate delivery"]) await submit(step)
  await submit("Create invoice", { journalId: "1", defaultIncomeAccountId: "4", receivableAccountId: "2" })
  await submit("Post invoice", { cogsAccountId: "5", inventoryAccountId: "6" })
  await submit("Combine orders", { journalId: "3", date: "2026-03-01", ref: "Combined", "share-24": "30", "share-28": "10" })
  await button("Reopen conversation").click()
  await button("Continue Sales workflow").click()
  await expect(page.getByText("Order #24 · Apply 30 of 100")).toBeVisible()
  await expect(page.getByText("Order #28 · Apply 10 of 50")).toBeVisible()
  await submit("Post payment")
  await expect(page.getByText("Apply in order to #71, #75.")).toBeVisible()
  await submit("Reconcile payment")
  await expect(page.getByText("Invoice #71 · Balance 70")).toBeVisible()
  await submit("Combine orders", { journalId: "3", date: "2026-03-02", ref: "Remainder" })
  await submit("Post payment")
  await submit("Reconcile payment")
  await expect(page.getByText("Reconciled · Invoice balance 0")).toBeVisible()
})

base("reviewed module workflow needs a new review after a stale read and at every warehouse step", async ({ page }) => {
  base.setTimeout(90_000)
  const actor = "ab".repeat(32)
  const record = { id: 21, companyId: 4, organizationId: 7, state: "pending", userId: null as string | null, pickingId: 31, name: "Pack shipment" }
  const writes: string[] = []
  await page.route("**/api/**", async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === "GET") {
      expect(url.pathname).toBe("/api/authoritative/warehouse-tasks/21")
      expect(url.searchParams.get("companyId")).toBe("4")
      return route.fulfill({ json: { data: record } })
    }
    expect(request.method()).toBe("POST")
    expect(url.pathname).toBe("/api/operations/erp.update_warehouse_task_status")
    const body = request.postDataJSON()
    expect(body).toMatchObject({ companyId: 4, taskId: 21 })
    expect(body.newStatus).toMatch(/^reviewed-v1:/)
    const review = JSON.parse(body.newStatus.slice("reviewed-v1:".length))
    expect(review).toEqual({
      organizationId: "7", companyId: "4", taskId: "21", actor, expectedState: record.state,
      expectedUserId: record.userId, expectedPickingId: "31", status: writes.length ? "done" : "in_progress",
    })
    record.state = review.status
    record.userId = review.actor
    writes.push(record.state)
    return route.abort("failed")
  })
  await page.goto("/reviewed-module")
  await expect(page.getByRole("main")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
  await page.getByText("Review an ERP action", { exact: true }).click()
  const menu = page.getByRole("combobox", { name: "ERP action" })
  await menu.press("Enter")
  const options = page.getByRole("listbox").getByRole("option")
  await expect(options).toHaveCount(4)
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()
  const search = page.getByRole("searchbox", { name: "Find ERP actions" })
  await search.fill("warehouse start")
  await menu.click()
  await expect(options).toHaveCount(2)
  await page.getByRole("option", { name: "Start warehouse task", exact: true }).click()
  await expect(menu).toHaveText("Start warehouse task")
  await search.fill("sales")
  await expect(menu).toHaveText("No matching actions")
  await page.getByText("Review an ERP action", { exact: true }).click()
  const message = page.getByLabel("Operator message")
  await message.fill("/review Start warehouse task #21")
  await message.press("Enter")
  await expect(menu).toBeVisible()
  await expect(menu).toHaveText("Start warehouse task")
  await expect(page.getByLabel(/Record ID/)).toHaveValue("21")
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  expect(writes).toEqual([])
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const check = page.getByRole("checkbox")
  await button("Review record").click()
  await check.check()
  record.userId = "cd".repeat(32)
  await button("Start warehouse task").click()
  await expect(page.getByRole("status")).toContainText("Review it again")
  expect(writes).toEqual([])
  record.userId = null
  record.name = "Pack revised shipment"
  await button("Review record").click()
  await expect(page.getByText(/Pack revised shipment/)).toBeVisible()
  await expect(page.getByText("Confirming will assign this task to you · Transfer #31")).toBeVisible()
  await check.check()
  await button("Start warehouse task").click()
  await expect(page.getByRole("status")).toContainText("Verified")
  await button("Finish warehouse task").click()
  expect(writes).toEqual(["in_progress"])
  await button("Review record").click()
  await expect(page.getByText("Assigned to you · Transfer #31")).toBeVisible()
  await expect(check).not.toBeChecked()
  await check.check()
  await button("Finish warehouse task").click()
  await expect(page.getByRole("status")).toContainText("state = done")
  await expect(page.getByText("Continue with record #21")).toHaveCount(0)
  expect(writes).toEqual(["in_progress", "done"])
})

base("reviewed module workflow discards a pending confirmation when the operator loses access", async ({ page }) => {
  const writes: string[] = []
  let reads = 0
  let release!: () => void
  const pause = new Promise<void>(resolve => { release = resolve })
  await page.route("**/api/**", async route => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().url())
      return route.abort()
    }
    if (++reads === 2) await pause
    return route.fulfill({ json: { data: { id: 21, companyId: 4, organizationId: 7, state: "pending", userId: null, pickingId: null } } })
  })
  await page.goto("/reviewed-module")
  await expect(page.getByRole("main")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
  const message = page.getByLabel("Operator message")
  await message.fill("/review Start warehouse task #21")
  await message.press("Enter")
  await page.getByRole("button", { name: "Review record" }).click()
  await page.getByRole("checkbox").check()
  await page.getByRole("button", { name: "Start warehouse task" }).click()
  await expect.poll(() => reads).toBe(2)
  await page.getByRole("button", { name: "Revoke warehouse access" }).click()
  const picker = page.getByText("Review an ERP action", { exact: true })
  await expect(picker).toHaveCount(0)
  const response = page.waitForResponse(res => res.url().includes("/api/authoritative/warehouse-tasks/21"))
  release()
  await response
  await message.press("Enter")
  await page.getByRole("button", { name: "Restore warehouse access" }).click()
  await picker.click()
  await expect(page.getByRole("combobox", { name: "ERP action" })).toHaveText("Choose an action")
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  expect(writes).toEqual([])
})

base("reviewed module workflow checks the direct reviewer and recovers only the original receipt after reconnect", async ({ page }) => {
  base.setTimeout(90_000)
  const actor = "ab".repeat(32)
  const row = {
    id: 21, companyId: 4, organizationId: 7, revision: 3, instanceRevision: 8, workflowInstanceId: 32,
    subjectModel: "sale_order", subjectId: 42, subjectRevisionHash: `sha256:${"a".repeat(64)}`,
    status: "Claimed", workAssignedToMe: true, claimedBy: actor, directlyEligible: true,
    workModule: "sales", workActions: ["approve"], workTeamRefs: [],
  }
  let receipt: Awaited<ReturnType<typeof humanTaskDecisionExpectation>> | undefined
  let connected = false
  let writes = 0
  await page.route("**/api/**", async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (request.method() === "POST") {
      expect(url.pathname).toBe("/api/operations/erp.decide_workflow_human_task")
      const { params } = request.postDataJSON()
      expect(params).toMatchObject({
        task_id: 21, company_id: 4, expected_task_revision: 3, expected_instance_revision: 8,
        decision: { approve: [] }, acting_for: { none: [] },
      })
      writes++
      receipt = await humanTaskDecisionExpectation({
        actorIdentity: actor, organizationId: 7, companyId: 4, authorizationKey: "fixture", scope: "finance", view: "eligible",
      }, {
        taskId: 21, companyId: 4, expectedTaskRevision: 3, expectedInstanceRevision: 8, decision: { tag: "Approve" },
        attempt: { idempotencyKey: params.idempotency_key, correlationId: params.correlation_id },
      })
      Object.assign(row, { status: "Approved", revision: 4, workActions: [] })
      return route.abort("failed")
    }
    expect(request.method()).toBe("GET")
    expect(url.pathname).toBe("/api/query/workflow-human-tasks")
    expect(url.searchParams.get("companyId")).toBe("4")
    expect(url.searchParams.get("taskId")).toBe("21")
    if (receipt) {
      expect(url.searchParams.get("idempotencyKey")).toBe(receipt.idempotencyKey)
      expect(url.searchParams.get("inputHash")).toBe(receipt.inputHash)
    }
    const commandEvidence = connected && receipt
      ? { ...receipt, workflowInstanceId: "32", resultRevision: "4", resultStatus: "Approved", eventId: "101" }
      : null
    return route.fulfill({ json: { data: [row], nextCursor: null, commandEvidence } })
  })
  const button = (name: string) => page.getByRole("button", { name, exact: true })
  const action = "Approve claimed workflow task"
  async function review() {
    await page.goto("/reviewed-module")
    await expect(page.getByRole("main")).toHaveAttribute("data-hydrated", "true", { timeout: 30_000 })
    await button("Enable workflow approval").click()
    await expect(button("Revoke workflow approval")).toBeVisible()
    const message = page.getByLabel("Operator message")
    await message.fill(`/review ${action} #21`)
    await message.press("Enter")
    await button("Review record").click()
  }
  await review()
  await expect(page.getByText(/sale order #42/)).toContainText("Task revision 3")
  await expect(page.getByRole("link", { name: "Open approval" })).toHaveAttribute("href", "/approvals?taskId=21&taskCompany=4")
  await page.getByRole("checkbox").check()
  row.claimedBy = "cd".repeat(32)
  await button(action).click()
  await expect(page.getByRole("status")).toContainText("Review it again")
  expect(writes).toBe(0)
  row.claimedBy = actor
  await button("Review record").click()
  await page.getByRole("checkbox").check()
  await button(action).click()
  await expect(page.getByRole("status")).toContainText("unconfirmed")
  connected = true
  await review()
  await expect(page.getByRole("status")).toContainText("Verified saved receipt")
  await expect(page.getByRole("checkbox")).toHaveCount(0)
  expect(writes).toBe(1)
})
