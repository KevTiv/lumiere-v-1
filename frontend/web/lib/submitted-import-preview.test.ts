import assert from "node:assert/strict"
import test from "node:test"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import {
  SUBMITTED_ROW_ENTITIES,
  supportsSavedNativeImport,
} from "@lumiere/query-hooks/hooks/csv-import-request"
import {
  approvedMasterDataRows,
  durableImportRequestId,
} from "./durable-import-request"
import {
  buildGuidedImportCsv,
  trackedImportEntity,
} from "./guided-import-request"
import { WIZARD_IMPORT_ENTITIES } from "./import-entities"
import { parseSavedImportRuns } from "./saved-import-operator"
import {
  reviewedImportSource,
  unsubmittedReviewRows,
  type ReviewRow,
} from "./import-review-model"
import { readNativeReceiptRows } from "./import-workflow"
import { previewSubmittedReview } from "./submitted-import-preview"
import { submittedImportDestinations } from "./submitted-import-records"

const taskId = "a".repeat(32)
const file = "atelier.csv"
const hash = "b".repeat(64)

function workcenter(id: string, state: ReviewRow["state"]): ReviewRow {
  const values = { name: "Atelier, Nord", capacity: "4", active: "true" }
  return {
    id,
    state,
    revision: 3,
    values,
    reason: "Confirmé",
    reviewedBy: "actor",
    reviewedAt: null,
    source: {
      key: id,
      label: values.name,
      source: { file, row: 5, sha256: hash },
      issue: "",
      proposed: values,
      fields: Object.entries(values).map(([key, sourceValue]) => ({
        key,
        label: key,
        sourceValue,
        kind: "text",
        required: true,
      })),
    },
  }
}

test("only approved work centers keep their original row, revision and retry identity", async () => {
  const source = reviewedImportSource({
    id: "72",
    title: "Work centers",
    targetEntity: "mrp_workcenter",
    sourceFile: file,
    history: [],
    items: [
      workcenter("98", "confirmed"),
      workcenter("99", "needs_review"),
      workcenter("100", "excluded"),
    ],
  })
  const { headers, rows } = parseCsvText(source.csv)
  const { preview, mapping } = previewSubmittedReview("mrp_workcenter", {
    headers,
    rows,
  })
  assert.equal(preview.validation_errors.length, 0)
  assert.equal(preview.rows.length, 1)
  assert.equal(preview.rows[0]._source_sha256, hash)
  const csvData = buildGuidedImportCsv(
    headers,
    rows,
    mapping,
    new Set(),
    taskId,
  )
  const approved = approvedMasterDataRows(csvData, source.reviewId)
  assert.deepEqual(approved, [{ batchId: "72", itemId: "98", revision: 3 }])
  const approval = {
    adapter: "tracked_master_data" as const,
    companyId: 7,
    rows: approved,
    config: {
      entity: "mrp_workcenter" as const,
      csvData,
      fileName: source.fileName,
    },
  }
  const id = await durableImportRequestId(taskId, approval)
  assert.equal(
    await durableImportRequestId(taskId, structuredClone(approval)),
    id,
  )
  for (const change of [
    { companyId: 8 },
    { rows: [{ ...approved[0], revision: 4 }] },
    {
      config: {
        ...approval.config,
        csvData: csvData.replace(hash, "c".repeat(64)),
      },
    },
  ])
    assert.notEqual(
      await durableImportRequestId(taskId, { ...approval, ...change }),
      id,
    )
  assert.throws(() => previewSubmittedReview("mrp_bom", { headers, rows }))
  assert.throws(() =>
    previewSubmittedReview("mrp_workcenter", {
      headers: headers.slice(0, -1),
      rows,
    }),
  )
})

test("all nine wizard aliases resume with scoped record links, preserving failed row gaps", async () => {
  const scope = { organizationId: 1, companyId: 7, taskId }
  const row = {
    importRow: 2,
    sourceFile: file,
    sourceRow: 5,
    batchId: "72",
    itemId: "98",
    revision: 3,
    state: "verified",
    recordId: "9007199254740993",
  }
  for (const entity of SUBMITTED_ROW_ENTITIES) {
    assert.ok(supportsSavedNativeImport(entity))
    assert.ok(
      WIZARD_IMPORT_ENTITIES.some(
        (option) => trackedImportEntity(option.tableName) === entity,
      ),
    )
    const result = { requestId: "d".repeat(32), entity }
    const envelope = {
      ...result,
      taskId,
      organizationId: "1",
      companyId: "7",
      nextRow: null,
      rows: [
        row,
        { ...row, importRow: 3, itemId: "99", state: "failed", recordId: null },
      ],
    }
    const page = await readNativeReceiptRows(
      async () => Response.json(envelope),
      scope,
      result,
      0,
    )
    assert.ok(
      submittedImportDestinations[entity]
        .href(page.rows[0].recordId!)
        .includes(row.recordId),
    )
    assert.equal(page.rows[1].recordId, null)
    for (const foreign of [
      { companyId: "8" },
      { requestId: "e".repeat(32) },
      { entity: "contact" },
    ]) {
      await assert.rejects(
        readNativeReceiptRows(
          async () => Response.json({ ...envelope, ...foreign }),
          scope,
          result,
          0,
        ),
      )
    }
  }
  assert.equal(supportsSavedNativeImport("mrp_bom_line"), false)
})

test("returning after a checkpoint submits only the newly corrected held row", () => {
  const coverage = {
    reviewRowCount: 4,
    verifiedRowCount: 1,
    complete: false,
    nativeClaimedItemIds: ["98", "99"],
  }
  const progress = {
    coverage,
    runs: [
      {
        id: "c".repeat(64),
        taskId,
        status: "running",
        rowCount: 2,
        verifiedRowCount: 1,
        adapter: "tracked_master_data",
      },
    ],
  }
  const saved = parseSavedImportRuns(progress, taskId)
  const corrected = { ...workcenter("100", "confirmed"), revision: 4 }
  const items = unsubmittedReviewRows(
    [
      workcenter("98", "confirmed"),
      workcenter("99", "confirmed"),
      corrected,
      workcenter("101", "excluded"),
    ],
    saved.coverage.nativeClaimedItemIds,
  )
  const source = reviewedImportSource({
    id: "72",
    title: "Work centers",
    targetEntity: "mrp_workcenter",
    sourceFile: file,
    history: [],
    items,
  })
  assert.deepEqual(approvedMasterDataRows(source.csv, source.reviewId), [
    { batchId: "72", itemId: "100", revision: 4 },
  ])
  assert.throws(() =>
    parseSavedImportRuns(
      {
        ...progress,
        coverage: { ...coverage, nativeClaimedItemIds: ["98", "98"] },
      },
      taskId,
    ),
  )
})

test("reviewed previews check the whole matrix and keep exact evidence aliases", () => {
  const headers = ["name", "_source_file", "_source_row", "_source_sha256", "_review_item_id", "_review_revision", "_review_reason"]
  const rows = Array.from({ length: 51 }, (_, i) => ["Work center", file, String(i + 1), hash, String(i + 1), "3", "Confirmed"])
  rows[49][4] = "18446744073709551615"
  rows[50][4] = "18446744073709551616"
  const { preview } = previewSubmittedReview("mrp_workcenter", { headers, rows })
  assert.deepEqual(preview.validation_errors.map(error => [error.row_index, error.field, error.requires_correction]), [
    [50, "_review_item_id", true],
  ])
  rows[50][0] = "=1+1"
  assert.throws(() => previewSubmittedReview("mrp_workcenter", { headers, rows }), /safety scan/)
})
