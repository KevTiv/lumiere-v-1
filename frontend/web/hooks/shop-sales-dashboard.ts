import { isHistoryDate } from "@lumiere/erp-shared/history-period"
import { isModuleBackfillRecordId } from "@lumiere/erp-shared/record-links"
import { z } from "zod"
import { SHOP_SALES_MODEL } from "@lumiere/ui/lib/stored-dashboard-drill-target"
import { StoredDashboardSourceQueryError } from "./stored-dashboard-source-state"

type ShopSale = {
  id: string
  companyId: string
  saleDate: string
  product: string
  productKey: string
  dayProduct: string
  shop: string
  amountRwf: number
}

const recordId = z.string().refine(isModuleBackfillRecordId)
const label = z.string().trim().min(1)
const page = z.object({
  nextBeforeId: recordId.nullable(),
  data: z
    .array(
      z.object({
        id: recordId,
        periodStart: z.string().refine(isHistoryDate),
        periodEnd: z.string().refine(isHistoryDate),
        facts: z.object({
          kind: z.literal("shop_sale"),
          shop: label,
          product: label,
          canonicalProductName: label.nullish(),
          productId: z
            .string()
            .regex(/^[1-9]\d*$/)
            .nullish(),
          variantId: z
            .string()
            .regex(/^[1-9]\d*$/)
            .nullish(),
          currency: z.string().regex(/^[A-Z]{3}$/),
          amount: z.string().regex(/^\d+(?:\.\d+)?$/),
        }),
      }),
    )
    .max(100),
})

function invalidSource(): never {
  throw new StoredDashboardSourceQueryError(
    SHOP_SALES_MODEL,
    422,
    "The complete set of dated Shop Sales could not be verified.",
  )
}

/** Only accepted, single-day observations from the owning company endpoint. Never join these to orders. */
export async function fetchShopSalesDashboard(
  fetcher: (url: string, init?: RequestInit) => Promise<Response>,
  companyId: string,
  signal: AbortSignal,
) {
  if (!/^[1-9]\d*$/.test(companyId) || !Number.isSafeInteger(Number(companyId))) invalidSource()
  const params = new URLSearchParams({ companyId })
  const ids = new Set<string>()
  const rows: ShopSale[] = []
  const productLabels = new Map<string, string>()
  let total = 0
  // The endpoint caps pages at 100. Never return a subtotal as the complete series.
  for (let index = 0; index < 200; index++) {
    signal.throwIfAborted()
    const response = await fetcher(`/api/module-backfill/shop_sales?${params}`, {
      signal,
      cache: "no-store",
    })
    if (!response.ok) {
      throw new StoredDashboardSourceQueryError(
        SHOP_SALES_MODEL,
        response.status,
        "Shop Sales could not be loaded.",
      )
    }
    const result = page.safeParse(await response.json())
    signal.throwIfAborted()
    if (!result.success) invalidSource()
    const { data, nextBeforeId } = result.data
    for (const { id, periodStart, periodEnd, facts } of data) {
      if (ids.has(id) || periodStart !== periodEnd) invalidSource()
      ids.add(id)
      if (facts.currency !== "RWF") continue
      // Sum integer francs only. Never round a fractional source value to make it fit.
      if (!/^\d+(?:\.0+)?$/.test(facts.amount)) invalidSource()
      const amountRwf = Number(facts.amount)
      total += amountRwf
      if (amountRwf <= 0 || !Number.isSafeInteger(total)) invalidSource()
      const name = facts.canonicalProductName ?? facts.product
      if (facts.variantId && !facts.productId) invalidSource()
      const linkedId =
        facts.productId && [facts.productId, facts.variantId].filter(Boolean).join("/")
      const productKey = linkedId ? `id:${linkedId}` : `name:${name}`
      // The newest observation supplies the display name for a linked product.
      // A renamed catalog item remains a single group across cursor pages.
      const product = productLabels.get(productKey) ?? (linkedId ? `${name} (#${linkedId})` : name)
      productLabels.set(productKey, product)
      rows.push({
        id,
        companyId,
        shop: facts.shop,
        product,
        productKey,
        amountRwf,
        saleDate: periodStart,
        dayProduct: `${periodStart} · ${product}`,
      })
    }
    if (!nextBeforeId) return rows
    if (data.at(-1)?.id !== nextBeforeId) invalidSource()
    params.set("beforeId", nextBeforeId)
  }
  return invalidSource()
}
