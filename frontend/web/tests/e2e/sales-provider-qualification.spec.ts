import { randomUUID } from "node:crypto"
import { expect, test } from "@playwright/test"
import { fetchDefaultCompanyId } from "./helpers"
import { field, idOf, queryRows } from "./pretenant-support"
import { withSalesProvider } from "./sales-ollama-fixture"
import { qualification } from "./sales-provider-qualification"

// Validate the explicitly selected origins during discovery, before auth setup.
const local = process.env.E2E_SALES_QUALIFICATION ? qualification(process.env) : null

test.use({ trace: "off", video: "off", screenshot: "off" })

test.describe("Sales provider qualification", { tag: "@dev-fixture" }, () => {
  test.skip(!process.env.E2E_SALES_QUALIFICATION, "Opt in on a disposable loopback stack")
  test.describe.configure({ retries: 0 })

  test("draft only, with preflight refusals and exact recovery", async ({ page, baseURL }, info) => {
    test.setTimeout(180_000)
    expect(baseURL).toBe(process.env.PLAYWRIGHT_BASE_URL)
    expect(info.project.repeatEach).toBe(1)
    expect(info.retry).toBe(0)
    const company = await fetchDefaultCompanyId(page)
    const scoped = (resource: string) => queryRows(page, `${resource}?companyId=${company}`)
    async function demo(resource: string, ...names: string[]) {
      const rows = await scoped(resource)
      const row = rows.find(row => names.includes(String(row.name)))
      if (!row) throw new Error(`Missing demo ${resource} in the active company`)
      return row
    }
    const customer = await demo("contacts", "Acme Corporation")
    const product = await demo("products", "Wireless Ergonomic Mouse")
    const prices = await demo("pricelists", "Default Pricelist", `E2E Pricelist ${company}`)
    const warehouse = await demo("warehouses", "Main Warehouse")
    const ref = `probe-${randomUUID()}`
    const params = {
      company_id: company,
      partner_id: idOf(customer.id),
      pricelist_id: idOf(prices.id),
      currency_id: idOf(field(prices, "currencyId", "currency_id")),
      warehouse_id: idOf(warehouse.id),
      client_order_ref: ref,
      order_lines: [{ product_id: idOf(product.id), uom_id: idOf(field(product, "uomId", "uom_id")), quantity: 2 }],
    }
    expect(JSON.stringify(params)).not.toContain("null")
    const query = `Create a sales order for customer ID ${params.partner_id}, pricelist ID ${params.pricelist_id}, ` +
      `currency ID ${params.currency_id}, warehouse ID ${params.warehouse_id}. ` +
      `Add 2 of product ID ${product.id} in sales unit ID ${params.order_lines[0]!.uom_id}. ` +
      `Use the pricelist price and client_order_ref ${ref}.`
    const orders = async () => (await scoped("sale-orders")).map(row => idOf(row.id)).sort()
    const before = await orders()
    const post = (body: object) => page.request.post("/api/ai/actions/draft", {
      data: { company_id: company, allowed_reducers: ["create_sale_order"], query, turn_id: randomUUID(), ...body },
      maxRedirects: 0, timeout: 65_000,
    })
    const metrics: { case: string; passed: boolean; elapsedMs: number }[] = []
    async function measure(name: string, run: () => Promise<void>) {
      const start = performance.now()
      const metric = { case: name, elapsedMs: 0, passed: false }
      metrics.push(metric)
      try {
        await run()
        metric.passed = true
      } finally {
        metric.elapsedMs = Math.round(performance.now() - start)
      }
    }
    async function quotation() {
      const turn_id = randomUUID()
      const response = await post({ turn_id })
      expect(response.status()).toBe(200)
      const { drafts, run_id } = await response.json()
      expect(drafts).toHaveLength(1)
      const { draft_id, reducer_name, params_json } = drafts[0]
      expect(draft_id).toBeGreaterThan(0)
      expect(run_id).toBeGreaterThan(0)
      expect(reducer_name).toBe("create_sale_order")
      expect(params_json).toEqual(params)
      const replay = await post({ turn_id, recover_only: true })
      expect(replay.status()).toBe(200)
      expect(await replay.json()).toMatchObject({ run_id, recovered_draft_id: draft_id, drafts: [] })
      const saved = await page.request.get(`/api/authoritative/ai-action-drafts/${draft_id}?companyId=${company}`)
      expect(saved.status()).toBe(200)
      const { data } = await saved.json()
      expect(idOf(data.id)).toBe(draft_id)
      expect(data.status).toBe("pending")
      expect(field(data, "executionRecordId", "execution_record_id") ?? null).toBeNull()
    }

    try {
      // Prove the disposable gateway reaches the listener before allowing one local inference.
      await withSalesProvider(company, ref, async () => {
        await measure("gateway-clarification", async () => {
          const missing = await post({ query: query.replace(`, warehouse ID ${warehouse.id}`, "") })
          expect(missing.status()).toBe(400)
          expect((await missing.json()).error).toContain("Specify one warehouse_id")
        })
        await measure("gateway-refusal", async () => {
          const restricted = await post({ allowed_entity_types: ["product"] })
          expect(restricted.status()).toBe(400)
          expect((await restricted.json()).error).toContain("Enable contact reads")
        })
        await measure("fixture-draft-and-replay", quotation)
      })
      if (local) {
        await measure("local-draft-and-replay", () => withSalesProvider(company, ref, quotation, local.complete))
        expect(local.usage.calls).toBe(1)
        expect(local.usage.syntheticUnits).not.toBeNull()
      }
    } finally {
      try {
        await measure("unchanged-sales-order-ids", async () => { expect(await orders()).toEqual(before) })
      } finally {
        await info.attach("sales-provider-qualification", {
          contentType: "application/json",
          body: JSON.stringify({ metrics, local: local?.usage ?? null }),
        })
      }
    }
  })
})
