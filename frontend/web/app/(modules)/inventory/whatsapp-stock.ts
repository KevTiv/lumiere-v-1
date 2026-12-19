import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { HistoryItem } from "../messages/whatsapp-history-types"

export type StockDraft = { item: HistoryItem; reference: string }
export type StockScope = {
  module: "inventory" | "purchasing"
  organizationId: bigint
  companyId: bigint
  actor: string | null | undefined
}

export function acceptsStockReport(item: HistoryItem, scope: StockScope) {
  return item.status === "approved" && !item.appliedId && item.proposal.module === scope.module &&
    !!parseStrictU64(item.id) && String(parseStrictU64(item.id)) === item.id &&
    scope.companyId > 0n && item.companyId === String(scope.companyId) &&
    scope.organizationId > 0n && item.organizationId === String(scope.organizationId) &&
    /^[a-f0-9]{64}$/.test(item.actorId) && scope.actor?.replace(/^0x/i, "").toLowerCase() === item.actorId
}

export function stockReference(item: HistoryItem): string {
  return `WA-${item.id}-${crypto.randomUUID().replaceAll("-", "")}`
}

// A reported count may be zero. A purchase request always needs a positive quantity.
// Leave unsupported values empty for review instead of rounding or defaulting to zero.
export function stockQuantity(value: unknown, allowZero: boolean): number | undefined {
  if (typeof value !== "string" && typeof value !== "number") return
  const text = String(value).trim()
  if (!/^\d+(?:\.\d+)?$/.test(text)) return
  const number = Number(text)
  if (!Number.isFinite(number) || number > Number.MAX_SAFE_INTEGER || (!allowZero && !number)) return
  const normalized = text.replace(/^0+(?=\d)/, "").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "")
  return String(number) === normalized ? number : undefined
}

export function reportNotes(item: HistoryItem) {
  const { title, item: product, store, reference, notes } = item.proposal
  return [...new Set([title, product, store, reference, notes].map(v => v.trim()).filter(Boolean))].join("\n")
}

// The native create hooks do not return an ID. Only accept one exact fresh
// reference match. The receipt API independently checks company and creator.
type ReceiptRow = {
  id?: unknown; organizationId?: unknown; companyId?: unknown; origin?: unknown; name?: unknown
}
export function createdStockId(draft: StockDraft, rows: readonly ReceiptRow[]) {
  const { item, reference } = draft
  const matches = rows.filter(row => {
    if (String(row.organizationId) !== item.organizationId) return false
    if (item.proposal.module === "purchasing") {
      return String(row.companyId) === item.companyId && row.origin === reference
    }
    return item.proposal.module === "inventory" &&
      (row.companyId == null || String(row.companyId) === item.companyId) &&
      typeof row.name === "string" && row.name.endsWith(" " + reference)
  })
  return matches.length === 1 ? parseStrictU64(matches[0]?.id) : undefined
}

export type StockRefresh = () => Promise<{ isSuccess: boolean; data?: readonly ReceiptRow[] }>

/** Once the ERP saves a draft, a receipt failure must never invite another create. */
export async function saveStockDraft(draft: StockDraft, operations: {
  assertCurrent: () => void
  verify: (item: HistoryItem) => Promise<void>
  create: () => Promise<void>
  refresh: StockRefresh
  link: (item: HistoryItem, id: bigint) => Promise<void>
}) {
  operations.assertCurrent()
  await operations.verify(draft.item)
  operations.assertCurrent()
  await operations.create()
  try {
    operations.assertCurrent()
    const result = await operations.refresh()
    const id = result.isSuccess && result.data && createdStockId(draft, result.data)
    if (!id) return false
    operations.assertCurrent()
    await operations.link(draft.item, id)
    return true
  } catch {
    return false
  }
}
