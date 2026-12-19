import { expect, test, type Locator } from "@playwright/test"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"

import {
  expectNoAppError, fetchDefaultCompanyId, fetchSessionOrganizationId,
  gotoModule, isAiGatewayAvailable, openErpAiChat, signIn, smokeName,
} from "./helpers"
import {
  callRaw, callRawOk, field, idOf, openActorPages, provisionActor, queryRows, tagOf,
} from "./pretenant-support"
import { withSalesProvider } from "./sales-ollama-fixture"
import { verifyCombinedReceipts } from "./sales-combined-receipts"
import { createSalesTestPricelist, returnAndRefundSales, settleSalesByBank } from "./sales-settlement-scenarios"

/**
 * Phase 0 AI harness policy scenarios.
 *
 * - P3-AI-01: green report skill — scope/masking/resource caps/run audit.
 * - P4-AI-01: red action draft — denied capabilities are audited at the policy
 *   boundary and permitted requests become independently approved drafts.
 */
test.describe("AI harness policy", { tag: "@p0" }, () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page)
    if (!(await isAiGatewayAvailable(page))) {
      if (process.env.E2E_REQUIRE_AI === "1" || process.env.E2E_SALES_OLLAMA_PORT) {
        throw new Error("This rehearsal requires a healthy authenticated AI gateway")
      }
      test.skip(true, "ai-gateway health check unavailable in this environment")
    }
  })

  test("P3-AI-01: green report skill resolves scoped, masked summary with audit", async ({
    page,
  }) => {
    test.setTimeout(120_000)

    await gotoModule(page, "/ai-harness")

    // Open the report composer tab.
    await page.getByRole("tab", { name: /report composer/i }).click()
    await expect(page.getByText("Report Composer").first()).toBeVisible()

    // The panel requires a company and the daily business summary report.
    const companySelect = page.locator("[data-testid='report-composer-company-trigger']")
    if (await companySelect.isVisible().catch(() => false)) {
      await companySelect.click()
      const firstOption = page.locator("[role='option']").first()
      await expect(firstOption).toBeVisible({ timeout: 5_000 })
      await firstOption.click()
    }

    const reportSelect = page.locator("[data-testid='report-composer-report-trigger']")
    if (await reportSelect.isVisible().catch(() => false)) {
      await reportSelect.click()
      const option = page.getByRole("option", { name: /daily business summary/i })
      if (await option.isVisible().catch(() => false)) {
        await option.click()
      } else {
        // Close the select if the expected report is not available.
        await page.keyboard.press("Escape")
      }
    }

    const runButton = page.getByTestId("report-composer-run")
    await expect(runButton).toBeVisible()

    const [composeRes] = await Promise.all([
      page.waitForResponse(
        (res) => res.url().includes("/api/ai/report/compose") && res.status() < 500,
        { timeout: 30_000 },
      ),
      runButton.click(),
    ])

    expect(composeRes.status()).toBe(200)

    const result = (await composeRes.json()) as {
      decision?: { decision?: { outcome?: string }; privacy?: { rows_processed?: number } }
      summary?: string
      citations?: unknown[]
      audit?: { correlationId?: string; events?: unknown[] }
    }

    expect(result.decision?.decision?.outcome).toBe("allow")
    const rowsProcessed = result.decision?.privacy?.rows_processed ?? 0
    expect(rowsProcessed).toBeGreaterThan(0)
    expect(Array.isArray(result.audit?.events)).toBe(true)
    expect(result.audit?.correlationId).toBeTruthy()

    // UI reflects the result.
    await expect(page.getByTestId("report-composer-result")).toBeVisible({ timeout: 30_000 })
    await expect(page.getByText("Policy decision").first()).toBeVisible()
    await expect(page.getByText("Allowed", { exact: true }).first()).toBeVisible()
    await expect(page.getByText(`${rowsProcessed} rows`, { exact: true })).toBeVisible()

    await expectNoAppError(page)
  })

  test("P4-AI-01: red action draft denies network capability before persistence", async ({
    page,
  }) => {
    const response = await page.request.post("/api/ai/action-draft/bridge", {
      data: {
        execution: {
          skill: { skill_key: "create_sale_order_draft", version: 1 },
          company_id: await fetchDefaultCompanyId(page),
          correlation_id: `e2e-red-denied-${Date.now()}`,
          input: { partner_id: 1 },
          plan: {
            named_resources: [],
            tool_calls: [{ tool_name: "network", capability: "network" }],
            steps: 1,
            expected_rows: 0,
            output_type: "action_draft.create_sale_order.v1",
          },
        },
        candidate_output: null,
      },
    })

    expect(response.ok()).toBe(true)
    const body = (await response.json()) as {
      decision?: { outcome?: string; reasons?: Array<{ code?: string }> }
      draftId?: number
    }
    expect(body.decision?.outcome).toBe("deny")
    expect(body.decision?.reasons?.some((reason) => reason.code === "capability_denied")).toBe(
      true,
    )
    expect(body.draftId).toBeUndefined()
  })

  for (const surface of ["bridge", "chat", "combined"] as const) {
    test(`P4-AI-02 ${surface}: independent approval creates one quotation and an exact receipt`, { tag: "@dev-fixture" }, async ({
      page, browser,
    }) => {
      test.setTimeout(600_000)
      const organizationId = await fetchSessionOrganizationId(page)
      const companyId = await fetchDefaultCompanyId(page)
      const scoped = (resource: string) => queryRows(page, `${resource}?companyId=${companyId}`)
      const customer = (await scoped("contacts")).find(row => field(row, "isCustomer", "is_customer") === true)
      const product = (await scoped("products")).find(row => field(row, "name") === "Wireless Ergonomic Mouse" && field(row, "active") !== false)
      const prices = (await scoped("pricelists")).find(row => field(row, "isActive", "is_active") !== false)
      const warehouse = (await scoped("warehouses")).find(row => idOf(field(row, "companyId", "company_id")) === companyId)
      const reference = smokeName("reviewed-sales")
      const units = surface === "combined" ? 8 : 10
      const input = {
        partner_id: idOf(customer?.id),
        pricelist_id: idOf(prices?.id),
        currency_id: idOf(field(prices, "currencyId", "currency_id")),
        warehouse_id: idOf(warehouse?.id),
        client_order_ref: reference,
        order_lines: [{ product_id: idOf(product?.id), uom_id: idOf(field(product, "uomId", "uom_id")), quantity: units }],
      }
      expect(JSON.stringify(input)).not.toContain("null")
      if (surface !== "bridge") {
        input.pricelist_id = await createSalesTestPricelist(page, organizationId, companyId,
          input.currency_id, input.order_lines[0]!.product_id, reference)
      }
      const proposal = {
        execution: {
          skill: { skill_key: "create_sale_order_draft", version: 1 },
          company_id: companyId,
          correlation_id: reference,
          input,
          plan: {
            named_resources: [],
            tool_calls: [{ tool_name: "create_sale_order", capability: "action_draft" }],
            steps: 1, expected_rows: 0, output_type: "action_draft.create_sale_order.v1",
          },
        },
      }
      const submit = async () => {
        const response = await page.request.post("/api/ai/action-draft/bridge", { data: proposal })
        expect(response.ok()).toBe(true)
        const result = await response.json()
        expect(result.error).toBeUndefined()
        expect(result.decision?.outcome).toBe("draft_only")
        expect(result.decision?.reasons).toContainEqual(expect.objectContaining({ code: "red_approval_required" }))
        expect(result.draftId).toBeGreaterThan(0)
        return result.draftId as number
      }
      const sendChat = async () => {
        await gotoModule(page, "/overview")
        await openErpAiChat(page)
        await page.getByTestId("erp-ai-chat-input").fill(
          `@create sales order for customer ID ${input.partner_id}, pricelist ID ${input.pricelist_id}, ` +
          `currency ID ${input.currency_id}, warehouse ID ${input.warehouse_id}. ` +
          `Add ${units} of product ID ${input.order_lines[0]!.product_id} in sales unit ID ${input.order_lines[0]!.uom_id}. ` +
          `Use the pricelist price and client_order_ref ${reference}.`,
        )
        const [response] = await Promise.all([
          page.waitForResponse(res => res.url().endsWith("/api/ai/actions/draft"), { timeout: 90_000 }),
          page.getByTestId("erp-ai-chat-send").click(),
        ])
        expect(response.request().postDataJSON().allowed_reducers).toEqual(["create_sale_order"])
        expect(response.ok()).toBe(true)
        const result = await response.json()
        expect(result.run_id).toBeGreaterThan(0)
        expect(result.drafts).toHaveLength(1)
        expect(result.drafts[0].reducer_name).toBe("create_sale_order")
        const id = result.drafts[0].draft_id as number
        const data = response.request().postDataJSON()
        expect(data.turn_id).toBeTruthy()
        for (const recover_only of [false, true]) {
          const replay = await page.request.post("/api/ai/actions/draft", { data: { ...data, recover_only } })
          expect(replay.ok()).toBe(true)
          expect(await replay.json()).toMatchObject({ run_id: result.run_id, recovered_draft_id: id, drafts: [] })
        }
        const conflict = await page.request.post("/api/ai/actions/draft", { data: { ...data, query: data.query.replace(`Add ${units}`, "Add 3") } })
        expect(conflict.status()).toBe(409)
        await expect(page.getByTestId(`ai-action-draft-card-${id}`)).toBeVisible()
        return id
      }
      const draftId = surface === "bridge" ? await submit() : await withSalesProvider(companyId, reference, sendChat)
      const read = async () => {
        const response = await page.request.get(`/api/authoritative/ai-action-drafts/${draftId}?companyId=${companyId}`)
        expect(response.ok()).toBe(true)
        return (await response.json()).data
      }
      const orders = async () => (await scoped("sale-orders")).filter(row => field(row, "clientOrderRef", "client_order_ref") === reference)
      const args = [organizationId, companyId, draftId]
      expect((await read()).status).toBe("pending")
      const selfApproval = await callRaw(page, "approve_ai_action_draft", args)
      expect([403, 422]).toContain(selfApproval.status)
      expect((await read()).status).toBe("pending")
      expect(await orders()).toHaveLength(0)
      const reviewer = await provisionActor(page, "quotation-reviewer",
        ["ai_action_draft:read", "ai_action_draft:write", "sale_order:create", "sale_order:read"], companyId)
      const session = await openActorPages(browser, [reviewer])
      try {
        const independent = session.pages[0]!
        // Reviewing a pending quotation does not entitle the reviewer to create a generation run.
        const denied = surface === "bridge"
          ? await independent.request.post("/api/ai/action-draft/bridge", { data: proposal })
          : await independent.request.post("/api/ai/actions/draft", { data: {
              company_id: companyId, query: "Create a sales order", allowed_reducers: ["create_sale_order"],
              turn_id: crypto.randomUUID(),
            } })
        expect(denied.status()).toBe(403)
        expect(await denied.json()).toMatchObject({ error: "Order draft access required" })
        expect((await read()).status).toBe("pending")
        await independent.goto("/approvals?view=ai-drafts")
        const review = independent.getByTestId(`approval-draft-${draftId}`)
        await expect(review).toBeVisible()
        await review.getByTestId("ai-action-draft-reviewed").click()
        await review.getByRole("checkbox", { name: /reviewed the parameters/i }).click()
        await review.getByTestId("ai-action-draft-approve").click()
        await expect.poll(async () => (await read()).status).toBe("approved")
        // A replay of this exact decision must return the same quotation.
        await callRawOk(independent, "approve_ai_action_draft", args)
      } finally {
        await session.close()
      }
      if (surface === "bridge") expect(await submit()).toBe(draftId)
      const receipt = await read()
      expect(receipt.status).toBe("approved")
      const proposedBy = identityHex(field(receipt, "proposedBy", "proposed_by"))
      const reviewedBy = identityHex(field(receipt, "reviewedBy", "reviewed_by"))
      expect(proposedBy).toBeDefined()
      expect(reviewedBy).toBe(reviewer.identityHex)
      expect(reviewedBy).not.toBe(proposedBy)
      const saved = await orders()
      expect(saved).toHaveLength(1)
      expect(idOf(saved[0]?.id)).toBe(idOf(field(receipt, "executionRecordId", "execution_record_id")))
      expect(tagOf(saved[0]?.state)).toBe("draft")
      expect(field(saved[0], "orderLine", "order_line")).toHaveLength(1)
      if (surface !== "bridge") {
        await page.bringToFront()
        const card = page.getByTestId(`ai-action-draft-card-${draftId}`)
        await expect(card.getByRole("link", { name: "Open created record" })).toHaveAttribute(
          "href", `/sales/orders/${idOf(saved[0]?.id)}`, { timeout: 35_000 },
        )
        const workflow = card.getByRole("region", { name: "Sales workflow" })
        const accounts = await scoped("account-accounts")
        const journals = await scoped("account-journals")
        function byCode(rows: typeof accounts, code: string) {
          const selected = rows.filter(row => field(row, "code") === code && idOf(field(row, "companyId", "company_id")) === companyId)
          expect(selected).toHaveLength(1)
          const result = idOf(selected[0]?.id)
          expect(result).toBeGreaterThan(0)
          return String(result)
        }
        // Keep active controls above the sticky chat composer. Playwright's
        // normal click checks still verify that each one receives pointer input.
        const center = async (control: Locator) => {
          await control.evaluate(element => element.scrollIntoView({ block: "center", behavior: "instant" }))
          return control
        }
        const click = async (name: string) => {
          const button = await center(workflow.getByRole("button", { name, exact: true }))
          await button.click()
        }
        const advance = async (label: string, fields: Record<string, string> = {}) => {
          await click(`Review · ${label}`)
          for (const [name, value] of Object.entries(fields)) await workflow.locator(`input[name="${name}"]`).fill(value)
          await (await center(workflow.getByRole("checkbox"))).check()
          await click(label)
        }
        await click("Continue Sales workflow")
        await advance("Confirm order")
        const orderId = idOf(saved[0]?.id)
        const invoiceFields = {
          journalId: byCode(journals, "INV"), defaultIncomeAccountId: byCode(accounts, "4000"),
          receivableAccountId: byCode(accounts, "1100"),
        }
        const postFields = { cogsAccountId: byCode(accounts, "5000"), inventoryAccountId: byCode(accounts, "1400") }
        const bankJournalId = byCode(journals, "BNK")
        const sale = { workflow, companyId, organizationId, orderId, reference, click, advance, bankJournalId }
        const invoiceIds = []
        const paymentIds = new Set<number>()
        let firstShipment = 0
        for (const index of surface === "combined" ? [0] : [0, 1]) {
          const quantity = surface === "combined" ? units : index === 0 ? 6 : units - firstShipment
          await advance("Confirm transfer")
          await advance("Reserve stock")
          await click("Review · Validate delivery")
          await workflow.locator('input[name^="quantity-"]').fill(String(quantity))
          await (await center(workflow.getByRole("checkbox"))).check()
          const validate = () => click("Validate delivery")
          if (surface === "chat" && index === 0) {
            // Race two authenticated operators on the same reviewed revisions.
            // A partial shipment creates a backorder picking and stock move.
            // Both operators must be able to do that even if one loses the race.
            const operator = await provisionActor(page, "second-shipper", [
              "sale_order:read", "stock_picking:read", "stock_picking:write", "stock_picking:create",
              "stock_move:read", "stock_move:write", "stock_move:create",
            ], companyId)
            const second = await openActorPages(browser, [operator])
            const path = `/api/accounting/reviewed-sales/${companyId}/${orderId}`
            try {
              await page.route(`**${path}`, async route => {
                const reviewed = route.request().postDataJSON()
                expect(reviewed.kind).toBe("delivery")
                expect(reviewed.moves).toHaveLength(1)
                const rival = { ...reviewed, moves: [{ ...reviewed.moves[0], quantity: 5 }] }
                const [original, competing] = await Promise.all([
                  route.fetch(), second.pages[0]!.request.post(path, { data: rival }),
                ])
                expect(Number(original.ok()) + Number(competing.ok())).toBe(1)
                // Replaying the winning payload skips backorder creation, so a
                // successful replay alone cannot rule out a permission denial.
                const rejected = original.ok() ? competing : original
                expect(rejected.status()).toBe(422)
                expect(await rejected.text()).toContain("idempotency key already used with different sales_delivery input")
                firstShipment = original.ok() ? 6 : 5
                const loser = original.ok() ? second.pages[0]! : page
                expect((await loser.request.post(path, { data: original.ok() ? reviewed : rival })).ok()).toBe(true)
                await route.fulfill({ response: original })
              }, { times: 1 })
              await validate()
              await expect.poll(() => firstShipment).toBeGreaterThan(0)
              if (firstShipment === 5) {
                await expect(workflow.getByRole("alert")).toBeVisible()
                await click("Refresh workflow")
              }
              await expect(workflow.getByRole("link", { name: /Delivery #/ })).toHaveCount(2)
            } finally {
              await second.close()
            }
          } else {
            await validate()
          }
          await expect(workflow.getByRole("button", { name: "Review · Create invoice" })).toBeVisible()
          await advance("Create invoice", invoiceFields)
          await advance("Post invoice", postFields)
          if (surface === "combined") {
            await verifyCombinedReceipts(page, { ...sale, input, invoiceFields, postFields })
            return
          }
          const invoice = async () => {
            const response = await page.request.get(`/api/accounting/sales-invoice-results/${companyId}/${orderId}/${index + 1}`)
            expect(response.ok()).toBe(true)
            return (await response.json()).data
          }
          const bill = await invoice()
          const invoiceId = idOf(bill.id)
          invoiceIds.push(invoiceId)
          // Either shipper can win the first validation. Bill only what actually shipped.
          expect(Number(bill.amountTotal)).toBe((index === 0 ? firstShipment : quantity) * 10)
          const amounts = index === 0 ? ["25", ""] : [String(Number(bill.amountTotal) - 10)]
          for (const [n, amount] of amounts.entries()) {
            await advance("Record customer payment", {
              journalId: bankJournalId, date: new Date().toISOString().slice(0, 10),
              ref: `${reference}-${index}-${n}`, ...(amount && { amount }),
            })
            await advance("Post payment")
            await advance("Reconcile payment")
            const expected = amount ? Number(bill.amountTotal) - Number(amount) : 0
            await expect.poll(async () => Number((await invoice()).amountResidual)).toBeCloseTo(expected, 6)
            const payment = await page.request.get(`/api/accounting/sales-payment-results/${companyId}/${invoiceId}?sequence=${n + 1}`)
            expect(payment.ok()).toBe(true)
            const row = (await payment.json()).data
            expect(tagOf(row.state)).toBe("paid")
            expect(field(row, "reconciledInvoiceIds", "reconciled_invoice_ids")).toEqual([bill.id])
            const paymentId = idOf(row.id)
            if (!paymentId) throw new Error("Missing payment ID")
            paymentIds.add(paymentId)
          }
        }
        await settleSalesByBank({
          ...sale, page, partnerId: input.partner_id, currencyId: input.currency_id, invoiceId: invoiceIds[1],
        })
        await expect(workflow.getByText("Reconciled · Invoice balance 0")).toBeVisible()
        await expect(workflow.getByRole("link", { name: /Delivery #/ })).toHaveCount(2)
        const invoices = (await scoped("account-moves")).filter(row => idOf(field(row, "saleOrderId", "sale_order_id")) === orderId)
        expect(invoices).toHaveLength(2)
        expect(new Set(invoices.map(row => idOf(row.id)))).toEqual(new Set(invoiceIds))
        expect(paymentIds.size).toBe(3)
        await returnAndRefundSales({ ...sale, page, invoiceFields, postingFields: postFields })
      }
    })
  }
})
