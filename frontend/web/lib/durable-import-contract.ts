import { z } from "zod"

const positiveId = z.string().regex(/^[1-9]\d{0,18}$/)
export const durableImportSourceRowSchema = z.object({
  batchId: positiveId,
  itemId: positiveId,
  revision: z.number().int().positive().max(2_147_483_647),
})
export type SourceRow = z.infer<typeof durableImportSourceRowSchema>
export const durableImportRunIdSchema = z.string().regex(/^[0-9a-f]{64}$/)
const shopSaleOutcome = z.object({
  itemId: positiveId,
  status: z.enum(["saved", "matched", "held", "conflict"]),
  recordId: positiveId.nullish(),
  reason: z.string().nullish(),
})
const shopSaleChunk = z.object({
  sourceRows: z.array(durableImportSourceRowSchema).optional(),
  receipt: z.object({
    module: z.literal("shop_sales"),
    results: z.array(shopSaleOutcome),
    verifiedItemIds: z.array(positiveId),
  }).nullable(),
})
export type ShopSalesTraceRow = SourceRow & Omit<z.infer<typeof shopSaleOutcome>, "itemId">

export function parseShopSalesTrace(
  payload: unknown,
  taskId: string,
  runId: string,
): ShopSalesTraceRow[] {
  const { chunks } = z.object({
    id: durableImportRunIdSchema.refine((value) => value === runId),
    taskId: z.literal(taskId),
    adapter: z.literal("shop_sales"),
    chunks: z.array(shopSaleChunk),
  }).parse(payload)
  const rows: ShopSalesTraceRow[] = []
  const seen = new Set<string>()
  for (const { sourceRows, receipt } of chunks) {
    if (!receipt) continue
    if (!sourceRows) throw new Error("The saved Shop Sales receipt is missing approved rows.")
    const sources = new Map(sourceRows.map((source) => [source.itemId, source]))
    const verified = new Set(receipt.verifiedItemIds)
    if (sources.size !== sourceRows.length || verified.size !== receipt.verifiedItemIds.length) {
      throw new Error("The saved Shop Sales receipt contains duplicate row identities.")
    }
    for (const { itemId, status, recordId, reason } of receipt.results) {
      const source = sources.get(itemId)
      const isVerified = status === "saved" || status === "matched"
      if (!source || seen.has(itemId) || isVerified !== verified.has(itemId) || (isVerified && !recordId)) {
        throw new Error("The saved Shop Sales receipt does not match the approved rows.")
      }
      verified.delete(itemId)
      seen.add(itemId)
      rows.push({ ...source, status, recordId: isVerified ? recordId : null, reason })
    }
    if (verified.size) throw new Error("The saved Shop Sales receipt is missing verified outcomes.")
  }
  return rows
}
