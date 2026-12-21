import { type SavedNativeEntity } from "@lumiere/query-hooks/hooks/csv-import-request"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { z } from "zod"
import { apiFetch } from "./api-fetch"
import { importsPausedFrom } from "./import-write-pause"
import { assertReviewedProducts, type ProductReview } from "./reviewed-product-import"
import {
  durableImportRunIdSchema,
  durableImportSourceRowSchema,
  parseShopSalesTrace,
  type SourceRow,
} from "./durable-import-contract"

export async function readShopSalesTrace(
  taskId: string,
  runId: string,
  companyId: number,
  signal: AbortSignal,
) {
  const response = await apiFetch(
    `/api/import-tasks/${encodeURIComponent(taskId)}/runs/${encodeURIComponent(runId)}?companyId=${companyId}`,
    { cache: "no-store", signal },
  )
  if (!response.ok) throw new Error("The saved Shop Sales receipt is unavailable.")
  return parseShopSalesTrace(await response.json(), taskId, runId)
}

export type ShopSaleDuplicateApproval = {
  recordIds: string[]
  note: string
}
type BackfillRow = SourceRow & {
  expectedDigest: string
  customerId?: string
  productId?: string
  variantId?: string
  duplicateApproval?: ShopSaleDuplicateApproval
}

type Approval = { companyId: number; rows: SourceRow[] } & (
  | {
    adapter: "tracked_master_data"
    config: { entity: SavedNativeEntity; csvData: string; fileName: string; currencyId?: string }
  }
  | {
    adapter: "sales" | "shop_sales" | "warehouse"
    config: { rows: BackfillRow[] }
  }
)

export function approvedMasterDataRows(csv: string, batchId: string): SourceRow[] {
  const { headers, rows } = parseCsvText(csv)
  const item = headers.indexOf("_review_item_id")
  const revision = headers.indexOf("_review_revision")
  if (item < 0 || revision < 0 || rows.length === 0) throw new Error("Reopen the saved review before importing.")
  const parsed = rows.map(row => durableImportSourceRowSchema.parse({
    batchId,
    itemId: row[item],
    revision: /^[1-9]\d*$/.test(row[revision] ?? "") ? Number(row[revision]) : NaN,
  }))
  if (new Set(parsed.map(row => row.itemId)).size !== parsed.length) {
    throw new Error("The reviewed export contains a duplicate row identity.")
  }
  return parsed
}

/** Retry the same task and approved source after a timeout, even on a new page. */
export async function durableImportRequestId(taskId: string, approval: Approval) {
  const input = new TextEncoder().encode(JSON.stringify([taskId, approval]))
  const digest = await crypto.subtle.digest("SHA-256", input)
  return Array.from(new Uint8Array(digest).slice(0, 16), byte =>
    byte.toString(16).padStart(2, "0")).join("")
}

export async function startDurableImportRun(taskId: string, input: Approval, review?: ProductReview) {
  // Hash and post the same snapshot, including across asynchronous digest calls.
  const approval = structuredClone(input)
  if (approval.adapter === "tracked_master_data" && approval.config.entity === "product") {
    const batchId = approval.rows[0]?.batchId
    if (!batchId || JSON.stringify(approvedMasterDataRows(approval.config.csvData, batchId)) !== JSON.stringify(approval.rows)) {
      throw new Error("Check the reviewed product row identities before importing.")
    }
    await assertReviewedProducts({ ...approval.config, taskId, batchId, companyId: approval.companyId }, review)
  } else if (review) {
    throw new Error("Reopen the saved product review before changing the import destination.")
  }
  const requestId = await durableImportRequestId(taskId, approval)
  if (review && !review.current()) throw new Error("The product preview changed. Check the current matches before importing.")
  const response = await apiFetch("/api/import-tasks/" + encodeURIComponent(taskId) + "/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...approval, requestId }),
  })
  if (!response.ok) {
    const paused = await importsPausedFrom(response)
    if (paused) throw paused
    const body: unknown = await response.json().catch(() => null)
    if (body && typeof body === "object" && "error" in body && typeof body.error === "string") throw new Error(body.error)
    throw new Error("Check the saved task before retrying the import.")
  }
  const run = z.object({
    id: durableImportRunIdSchema,
    taskId: z.literal(taskId),
    adapter: z.literal(approval.adapter),
  }).parse(await response.json())
  return run.id
}
