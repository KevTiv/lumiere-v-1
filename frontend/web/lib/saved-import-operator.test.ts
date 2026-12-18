import assert from "node:assert/strict"
import test from "node:test"
import type { ChatImportTask } from "./chat-import-task"
import { parseShopSalesTrace } from "./durable-import-contract"
import type { ImportWorkflow } from "./import-workflow"
import { heldShopSalesRunId, parseSavedImportRuns, savedImportOperatorState } from "./saved-import-operator"

const taskId = "a".repeat(32)
const review = { id: "12", title: "Source rows", targetEntity: "product", total: 4, pending: 0, confirmed: 4, excluded: 0 }
const task: ChatImportTask = {
  requestId: taskId, companyId: "2", conversationKey: "saved-import", status: "needs_review",
  decision: {
    id: "question", revision: 1, status: "approved", question: "What should we do?",
    options: [{ id: "prepare_import", label: "Prepare" }], allowOther: true,
    selectedOptionId: "prepare_import", otherText: null, decisionId: null,
  },
  decisionReceipt: null, decisionHistory: [],
  files: [{ ordinal: 0, fileName: "original.csv", size: 8, sha256: "a".repeat(64) }],
  reviews: [review], warnings: [], error: null, createdAt: "2026-11-27T21:00:00Z",
}
function run(status: string, verifiedRowCount = 0) {
  return parseSavedImportRuns({
    runs: [{ id: "b".repeat(64), taskId, status, rowCount: 4, verifiedRowCount }],
    coverage: { reviewRowCount: 4, verifiedRowCount, complete: verifiedRowCount === 4 },
  }, taskId)
}

test("durable activity and partial evidence give different operator actions", () => {
  assert.deepEqual(savedImportOperatorState({ task, nextView: "preview" }), { queue: "needs-me", action: "preview" })
  for (const status of ["queued", "running"]) {
    assert.deepEqual(savedImportOperatorState({ task, progress: run(status) }), { queue: "running", action: "check" })
  }
  assert.deepEqual(savedImportOperatorState({ task, progress: run("partial", 2) }), { queue: "needs-me", action: "check" })
  assert.equal(savedImportOperatorState({ task, runCheckFailed: true }).action, "check")
})

test("native receipt success is separate from full verified current-source coverage", () => {
  const held = { ...task, reviews: [{ ...review, pending: 1, confirmed: 3 }] }
  assert.deepEqual(savedImportOperatorState({ task, progress: run("verified", 4) }), { queue: "done", action: "results" })
  assert.deepEqual(savedImportOperatorState({ task: held, progress: run("verified", 4) }), { queue: "needs-me", action: "decisions" })
  const oldReceipt: ImportWorkflow = {
    version: 1, requestId: taskId, organizationId: "1", companyId: "2", capabilities: [], proposals: [],
    nativeResultsMore: false,
    nativeResults: [{
      requestId: taskId, entity: "product", fileName: "original.csv", contentSha256: "a".repeat(64),
      reviewItemCount: 4, reviewIds: ["12"], submittedAt: task.createdAt,
      verification: "native_receipt_only", state: "receipt_available",
      receipt: { jobId: "13", status: "success", totalRows: 4, rowsImported: 4, errorRows: 0 },
    }],
  }
  assert.deepEqual(savedImportOperatorState({ task, workflow: oldReceipt, nextView: "results" }), { queue: "needs-me", action: "results" })
  oldReceipt.nativeResults[0]!.receipt!.status = "rolled_back"
  assert.deepEqual(savedImportOperatorState({ task, workflow: oldReceipt, progress: run("verified", 4) }), { queue: "needs-me", action: "results" })
})

test("the reviewer and sender get different actions, and uncertain answers can be checked", () => {
  const handedOff = { ...task, handoff: { creator: "clerk", recipient: "owner", revision: 1, canManage: true, canReview: false } }
  assert.deepEqual(savedImportOperatorState({ task: handedOff }), { queue: "with-reviewer", action: "handoff" })
  const received = { ...handedOff, handoff: { ...handedOff.handoff, canManage: false, canReview: true } }
  assert.equal(savedImportOperatorState({ task: received, nextView: "decisions" }).queue, "needs-me")
  assert.equal(savedImportOperatorState({ task: received, pendingAnswer: true }).action, "check")
})

test("foreign and inconsistent run coverage cannot certify completion", () => {
  const complete = run("verified", 4)
  assert.throws(() => parseSavedImportRuns(complete, "f".repeat(32)))
  assert.throws(() => parseSavedImportRuns({ ...complete, runs: [...complete.runs, ...complete.runs] }, taskId))
  assert.throws(() => parseSavedImportRuns({ ...complete, runs: [] }, taskId))
  assert.throws(() => parseSavedImportRuns({ ...complete, coverage: { ...complete.coverage, verifiedRowCount: 1 } }, taskId))
})

test("explicit exclusions close verified work and older run evidence may exceed the latest list", () => {
  const payload = run("verified", 4)
  const excluded = parseSavedImportRuns({
    ...payload, more: true,
    coverage: { reviewRowCount: 21, verifiedRowCount: 20, excludedRowCount: 1, complete: true },
  }, taskId)
  assert.equal(savedImportOperatorState({ task, progress: excluded }).queue, "done")
})

const runId = "b".repeat(64)
const batchId = "71"
const recordId = "9007199254740993"

test("the held-row shortcut points at the newest Shop Sales receipt only", () => {
  const progress = run("partial", 1)
  const sale = { ...progress.runs[0]!, adapter: "shop_sales", heldRows: 2, failedRows: 1 }
  const other = { ...sale, id: "c".repeat(64), adapter: "tracked_master_data" }
  assert.equal(heldShopSalesRunId({ ...progress, runs: [other, sale] }), runId)
  assert.equal(heldShopSalesRunId({ ...progress, runs: [other] }), undefined)
  assert.equal(heldShopSalesRunId({ ...progress, runs: [{ ...sale, id: "d".repeat(64), heldRows: 0 }, sale] }), undefined)
  assert.equal(heldShopSalesRunId({ ...progress, runs: [sale], coverage: run("verified", 4).coverage }), undefined)
  assert.equal(heldShopSalesRunId(), undefined)
})

test("Shop Sales trace keeps pinned source revisions and omits unverified destinations", () => {
  const reason = "The source appears to duplicate an existing sale."
  const sourceRows = [
    { batchId, itemId: "711", revision: 3 },
    { batchId, itemId: "712", revision: 5 },
  ]
  const detail = {
    id: runId,
    taskId,
    adapter: "shop_sales",
    chunks: [
      { receipt: null },
      {
        sourceRows,
        receipt: {
          module: "shop_sales",
          verifiedItemIds: ["711"],
          results: [
            { itemId: "711", status: "saved", recordId },
            { itemId: "712", status: "held", recordId, reason },
          ],
        },
      },
    ],
  }
  const rows = parseShopSalesTrace(detail, taskId, runId)
  assert.deepEqual(rows.map(({ itemId, revision, recordId: id }) => [itemId, revision, id]), [
    ["711", 3, recordId],
    ["712", 5, null],
  ])
  assert.equal(rows[1]?.reason, reason)
  assert.throws(() => parseShopSalesTrace(detail, "c".repeat(32), runId))
  assert.throws(() => parseShopSalesTrace({
    ...detail,
    chunks: [{ ...detail.chunks[1], sourceRows: sourceRows.slice(1) }],
  }, taskId, runId), /does not match the approved rows/)
})

test("Shop Sales trace preserves the exact ordering and identities across a 907-row receipt", () => {
  const sources = Array.from({ length: 907 }, (_, index) => ({
    batchId,
    itemId: (BigInt(recordId) + BigInt(index)).toString(),
    revision: 7,
  }))
  const chunks = Array.from({ length: 5 }, (_, page) => {
    const sourceRows = sources.slice(page * 200, (page + 1) * 200)
    return {
      sourceRows,
      receipt: {
        module: "shop_sales",
        verifiedItemIds: sourceRows.map(({ itemId }) => itemId),
        results: sourceRows.map(({ itemId }) => ({ itemId, status: "matched", recordId: itemId })),
      },
    }
  })
  const rows = parseShopSalesTrace({ id: runId, taskId, adapter: "shop_sales", chunks }, taskId, runId)
  assert.deepEqual(rows.map(({ itemId, revision }) => ({ itemId, batchId, revision })), sources)
  assert.equal(rows.at(-1)?.recordId, "9007199254741899")
})
