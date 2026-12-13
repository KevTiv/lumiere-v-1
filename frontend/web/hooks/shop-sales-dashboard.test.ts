import assert from "node:assert/strict"
import test from "node:test"
import { fetchShopSalesDashboard } from "./shop-sales-dashboard"
import { storedDashboardSourceIssue } from "./stored-dashboard-source-state"

const signal = new AbortController().signal
const row = {
  id: "9007199254740993",
  periodStart: "2026-03-08",
  periodEnd: "2026-03-08",
  facts: {
    kind: "shop_sale",
    shop: "Kicukiro",
    product: "Inkoko",
    productId: "45",
    canonicalProductName: "Chicken",
    amount: "5500.00",
    currency: "RWF",
  },
}

test("Shop Sales only includes dated RWF evidence from the selected company across every page", async () => {
  const requests: string[] = []
  const rows = await fetchShopSalesDashboard(
    async (url, init) => {
      requests.push(url)
      assert.equal(init?.signal, signal)
      return Response.json(
        requests.length === 1
          ? { data: [row], nextBeforeId: row.id }
          : {
              data: [
                { ...row, id: "19" },
                { ...row, id: "18", facts: { ...row.facts, currency: "USD" } },
              ],
              nextBeforeId: null,
            },
      )
    },
    "4097",
    signal,
  )
  assert.deepEqual(requests, [
    "/api/module-backfill/shop_sales?companyId=4097",
    "/api/module-backfill/shop_sales?companyId=4097&beforeId=9007199254740993",
  ])
  assert.deepEqual(
    rows.map((item) => item.id),
    [row.id, "19"],
  )
  assert.deepEqual(rows[0], {
    id: row.id,
    companyId: "4097",
    product: "Chicken (#45)",
    productKey: "id:45",
    dayProduct: "2026-03-08 · Chicken (#45)",
    saleDate: "2026-03-08",
    shop: "Kicukiro",
    amountRwf: 5500,
  })
})

test("Shop Sales rejects missing evidence, ambiguous amounts, repeated pages, cancellation and denial", async () => {
  for (const data of [
    [{ ...row, periodEnd: "2026-03-09" }],
    [{ ...row, facts: { ...row.facts, amount: "1.5" } }],
    [{ ...row, facts: { ...row.facts, amount: "9007199254740993" } }],
    [{ ...row, facts: { ...row.facts, kind: "sales" } }],
    [row, row],
  ]) {
    await assert.rejects(
      fetchShopSalesDashboard(
        async () => Response.json({ data, nextBeforeId: null }),
        "4097",
        signal,
      ),
      /could not be verified/,
    )
  }
  await assert.rejects(
    fetchShopSalesDashboard(
      async () => Response.json({ data: [row], nextBeforeId: row.id }),
      "4097",
      signal,
    ),
    /could not be verified/,
  )
  await assert.rejects(
    fetchShopSalesDashboard(async () => Response.json({ data: [row] }), "4097", signal),
    /could not be verified/,
  )
  await assert.rejects(
    fetchShopSalesDashboard(async () => new Response(null, { status: 403 }), "4097", signal),
    (error: unknown) => storedDashboardSourceIssue(error)?.kind === "denied",
  )
  await assert.rejects(
    fetchShopSalesDashboard(
      async () => assert.fail("unexpected fetch"),
      "4097",
      AbortSignal.abort(),
    ),
    { name: "AbortError" },
  )
})

test("linked products retain identity across pages and variants stay separate", async () => {
  const sale = (id: string, canonicalProductName: string, variantId?: string) => ({
    ...row,
    id,
    facts: { ...row.facts, canonicalProductName, variantId },
  })
  const rows = await fetchShopSalesDashboard(
    async (url) =>
      Response.json(
        url.includes("beforeId=")
          ? { data: [sale("19", "Previous name"), sale("18", "Chicken", "8")], nextBeforeId: null }
          : { data: [sale("20", "Chicken")], nextBeforeId: "20" },
      ),
    "4097",
    signal,
  )
  assert.deepEqual(
    rows.map(({ product, productKey }) => [product, productKey]),
    [
      ["Chicken (#45)", "id:45"],
      ["Chicken (#45)", "id:45"],
      ["Chicken (#45/8)", "id:45/8"],
    ],
  )
})
