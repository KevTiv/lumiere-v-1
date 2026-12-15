import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { approvedMasterDataRows, startDurableImportRun } from "./durable-import-request"
import { reviewFailedProducts } from "./failed-product-import"
import { buildGuidedImportCsv } from "./guided-import-request"
import { reviewedImportSource, type ReviewRow } from "./import-review-model"
import type { ImportNativeResult, WorkflowFetch } from "./import-workflow"
import { previewPreparedProducts } from "./prepared-product-preview"
import { rollbackReviewedImport } from "./reviewed-import-rollback"
import { assertReviewedProducts, productPreviewDigest } from "./reviewed-product-import"

const taskId = "a".repeat(32)
const scope = { organizationId: 7, companyId: 13, taskId }
const product = (id: string, name: string): ReviewRow => {
  const values = { name, sale_price: "10", cost_price: "0", category_id: "8", uom_id: "9", uom_po_id: "9", active: "true" }
  return {
    id, revision: 3, state: "confirmed", values, reviewedBy: "actor", reviewedAt: null, reason: "Checked",
    source: {
      key: id, label: name, issue: "", proposed: values,
      source: { file: "items.csv", row: Number(id), sha256: "b".repeat(64) },
      fields: Object.entries(values).map(([key, sourceValue]) => ({ key, label: key, sourceValue, kind: "text", required: true })),
    },
  }
}
const detail = {
  id: "2", title: "Catalog", targetEntity: "product", sourceFile: "items.csv", history: [],
  items: [product("11", "Existing"), product("12", "Tea, green")],
}
const { csv, fileName } = reviewedImportSource(detail)
const { headers, rows } = parseCsvText(csv)
const { mapping, preview } = previewPreparedProducts({
  csv, organizationId: 7, categories: [{ id: 8, organizationId: 7 }], uoms: [{ id: 9, organizationId: 7 }],
})
const input = { taskId, batchId: detail.id, companyId: 13, currencyId: "646", fileName }
const csvData = buildGuidedImportCsv(headers, rows, mapping, new Set([0]), taskId)
const duplicate = {
  rowIndex: 0, action: "skip" as const,
  match: {
    rowIndex: 0, confidence: "exact" as const, candidateIds: ["74"], existingId: "74",
    matchReason: "barcode" as const, previewValues: preview.rows[0]!,
  },
}

test("the product mutation accepts only the reviewed mapping, bytes, currency and explicit skips", async () => {
  const digest = await productPreviewDigest({ ...input, csv, mapping })
  const review = { digest, csv, mapping, duplicates: [duplicate], current: () => false }
  const submitted = { ...input, csvData }
  await assertReviewedProducts(submitted, review)
  assert.deepEqual(approvedMasterDataRows(csvData, detail.id), [{ batchId: "2", itemId: "12", revision: 3 }])
  for (const change of [
    { fileName: "other.csv" }, { companyId: 14 }, { taskId: "d".repeat(32) }, { currencyId: "7" },
    { csvData: csvData.replace("Tea", "Coffee") }, { csvData: csvData.replace("b".repeat(64), "c".repeat(64)) },
    { csvData: buildGuidedImportCsv(headers, rows, mapping, new Set(), taskId) },
  ]) await assert.rejects(assertReviewedProducts({ ...submitted, ...change }, review), /changed/)
  for (const change of [
    { csv: csv.replace("Existing", "Changed") }, { mapping: { ...mapping, cost_price: "sale_price" } },
    { duplicates: [{ ...duplicate, action: "import" as const }] }, { duplicates: [{ ...duplicate, action: "review" as const }] },
  ]) await assert.rejects(assertReviewedProducts(submitted, { ...review, ...change }), /changed|duplicate/)
  const approval = {
    companyId: 13, adapter: "tracked_master_data" as const, rows: approvedMasterDataRows(csvData, detail.id),
    config: { entity: "product" as const, csvData, fileName, currencyId: "646" },
  }
  await assert.rejects(startDurableImportRun(taskId, approval), /changed/)
  await assert.rejects(startDurableImportRun(taskId, { ...approval, rows: [] }, review), /row identities/)
  await assert.rejects(startDurableImportRun(taskId, approval, review), /preview changed/)
})

const result: ImportNativeResult = {
  requestId: "e".repeat(32), entity: "product", fileName, contentSha256: "a".repeat(64),
  reviewItemCount: 2, reviewIds: ["2"], submittedAt: "2026-03-01", verification: "native_receipt_only",
  state: "receipt_available", receipt: { jobId: "26", status: "partial", totalRows: 2, rowsImported: 1, errorRows: 1 },
}
const evidence = { batchId: "2", revision: 3, sourceFile: null, sourceRow: null }
const accepted = { ...evidence, importRow: 2, itemId: "11", state: "verified", recordId: "74" }
const failure = { ...evidence, importRow: 3, itemId: "12", state: "failed", recordId: null }
const options = {
  result, scope, actor: "actor", isCurrent: () => true,
  storage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
}

function fixture(onUpload: (body: string) => Response, last = failure): WorkflowFetch {
  return async (url, init) => {
    if (init?.method === "POST") {
      assert.equal(url, "/api/import-tasks")
      return onUpload(String(init.body))
    }
    if (url === "/api/import-reviews/2?companyId=13") return Response.json(detail)
    const first = url.endsWith("after=0")
    return Response.json({
      organizationId: "7", companyId: "13", taskId, requestId: result.requestId, entity: "product",
      rows: first ? [accepted] : [last], nextRow: first ? 2 : null,
    })
  }
}

test("a paginated retry prepares only failed products and reuses the same review identity", async () => {
  const requests: string[] = []
  const fetcher = fixture(body => {
    requests.push(body)
    const { files, requestId, preparation, conversationKey, initialMode } = JSON.parse(body)
    const bytes = Buffer.from(files[0].contentBase64, "base64")
    assert.equal(initialMode, "prepare_import")
    assert.equal(preparation.files[0].sections[0].targetEntity, "product")
    const parsed = parseCsvText(bytes.toString())
    assert.deepEqual(parsed.rows.map(row => row[parsed.headers.indexOf("name")]), ["Tea, green"])
    return Response.json({
      requestId, companyId: "13", conversationKey, status: "saved", warnings: [], error: null, createdAt: "2026-03-01",
      decision: {
        id: requestId + ":purpose", revision: 2, status: "approved", question: "Prepare?", allowOther: true,
        options: [{ id: initialMode, label: "Prepare" }], selectedOptionId: initialMode, otherText: null, decisionId: requestId,
      },
      decisionHistory: [{ decisionId: requestId, optionId: initialMode, otherText: null, revision: 2, createdAt: "2026-03-01" }],
      decisionReceipt: null, reviews: [], preparation,
      files: [{ ordinal: 0, fileName: files[0].fileName, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") }],
    })
  })
  for (let i = 0; i < 2; i++) await reviewFailedProducts({ ...options, fetcher })
  assert.equal(requests.length, 2)
  assert.equal(requests[0], requests[1])
})

test("a changed, unverified, compensated or duplicate receipt never creates a retry", async () => {
  for (const change of [
    { state: "rolled_back" }, { state: "unverified" }, { revision: 4 }, { itemId: "11" }, { importRow: 4 }, { batchId: "3" },
  ]) {
    const fetcher = fixture(() => assert.fail("unexpected write"), { ...failure, ...change })
    await assert.rejects(reviewFailedProducts({ ...options, fetcher }), /product receipt/)
  }
})

test("rollback checks the exact job before and after the command, including a lost response", async () => {
  const job = { id: "9007199254740993", status: "partial", table_name: "product", imported_rows: 1, error_rows: 1 }
  let writes = 0
  const submit = async (id: bigint) => { writes++; assert.equal(id, 9007199254740993n) }
  const read = async () => ({ data: [writes ? { ...job, status: "rolled_back" } : job], isError: false })
  await assert.rejects(rollbackReviewedImport({ ...job, imported_rows: 2 }, read, submit, () => true), /changed/)
  await assert.rejects(rollbackReviewedImport(job, read, submit, () => false), /changed/)
  assert.equal(writes, 0)
  await rollbackReviewedImport(job, read, async id => { await submit(id); throw new Error("response lost") }, () => true)
  assert.equal(writes, 1)
  await assert.rejects(rollbackReviewedImport(job, read, submit, () => true), /changed/)
  assert.equal(writes, 1)
  await assert.rejects(rollbackReviewedImport(job, async () => ({ data: [job], isError: false }), submit, () => true), /could not be verified/)
})
