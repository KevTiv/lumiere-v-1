import { assertCsvSafeForAi } from "@lumiere/erp-shared/csv-import-safety"
import { escapeCsvField } from "@lumiere/erp-shared/csv-import-transform"
import { submitChatImportFiles } from "./chat-import-task"
import { sha256Hex } from "./document-blob-upload"
import { preparationTargetFields } from "./import-preparation-editor"
import type { ReviewDetail } from "./import-review-model"
import {
  readNativeReceiptRows, type ImportNativeResult, type WorkflowFetch, type WorkflowScope,
} from "./import-workflow"

const unavailable = "Check the latest product receipt and source revisions before retrying failed rows."

/** Durable claims include failed rows. Retry in a new review, with one stable
 * request per original job, so re-opening a receipt cannot create extra tasks. */
export async function reviewFailedProducts({
  result, scope, actor, fetcher, storage, isCurrent,
}: {
  result: ImportNativeResult
  scope: WorkflowScope
  actor: string
  fetcher: WorkflowFetch
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">
  isCurrent: () => boolean
}) {
  const { receipt, requestId, reviewIds } = result
  const batch = reviewIds[0]
  if (result.entity !== "product" || !receipt || !["partial", "failed"].includes(receipt.status) ||
    !receipt.errorRows || receipt.errorRows + receipt.rowsImported !== receipt.totalRows ||
    receipt.totalRows > 1000 || receipt.totalRows !== result.reviewItemCount ||
    reviewIds.length !== 1 || !batch || !/^[1-9]\d*$/.test(batch)) throw new Error(unavailable)

  const seen = new Set<string>()
  const failed = new Map<string, number>()
  let after = 0
  do {
    const page = await readNativeReceiptRows(fetcher, scope, result, after)
    if (!isCurrent() || !page.rows.length) throw new Error(unavailable)
    for (const row of page.rows) {
      if (row.importRow !== seen.size + 2 || row.batchId !== batch || !row.itemId || !row.revision ||
        seen.has(row.itemId) || !["failed", "verified"].includes(row.state)) throw new Error(unavailable)
      seen.add(row.itemId)
      if (row.state === "failed") failed.set(row.itemId, row.revision)
    }
    after = page.nextRow ?? 0
  } while (after)
  if (seen.size !== receipt.totalRows || failed.size !== receipt.errorRows) throw new Error(unavailable)

  const response = await fetcher(`/api/import-reviews/${batch}?companyId=${scope.companyId}`, { cache: "no-store" })
  if (!response.ok || !isCurrent()) throw new Error(unavailable)
  const detail: ReviewDetail = await response.json()
  if (detail.id !== batch || detail.targetEntity !== "product") throw new Error(unavailable)
  const items = new Map(detail.items.map(item => [item.id, item]))
  if (items.size !== detail.items.length) throw new Error(unavailable)
  const fields = new Set<string>()
  const selected = Array.from(failed, ([id, revision]) => {
    const item = items.get(id)
    if (!item || item.state !== "confirmed" || item.revision !== revision) throw new Error(unavailable)
    for (const field of item.source.fields) {
      if (field.export === false) continue
      if (field.key === "metadata" && (!item.values.metadata || item.values.metadata === "{}")) continue
      fields.add(field.key)
    }
    return item
  })
  const headers = preparationTargetFields.product.filter(key => fields.has(key))
  if (!headers.length || headers.length !== fields.size) throw new Error(unavailable)
  const rows = selected.map(item => headers.map(key => item.values[key] ?? ""))
  assertCsvSafeForAi(headers, rows)
  const csv = [headers, ...rows].map(row => row.map(escapeCsvField).join(",")).join("\n")
  const file = new File([csv], `products-job-${receipt.jobId}-failed.csv`, { type: "text/csv" })
  const sourceSha256 = await sha256Hex(file)
  const retryId = (await sha256Hex(new Blob([JSON.stringify([
    "product-retry", scope.organizationId, scope.companyId, scope.taskId, requestId, receipt.jobId,
  ])]))).slice(0, 32)
  return submitChatImportFiles({
    fetcher, storage, isCurrent, files: [file], createRequestId: () => retryId, initialMode: "prepare_import",
    scope: { ...scope, identity: actor, conversationKey: `product-retry-${requestId}` },
    preparation: {
      version: 1,
      files: [{ fileName: file.name, sourceSha256, delimiter: ",", sections: [{
        key: "products", targetEntity: "product", headerRecord: 1, firstRecord: 2,
        lastRecord: rows.length + 1, expectedHeaders: headers,
      }] }],
    },
  })
}
