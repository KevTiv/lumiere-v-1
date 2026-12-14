import assert from "node:assert/strict"
import test from "node:test"

import { previewAllImportRows } from "./import-preview-batches"

test("previews more than 100 rows in bounded batches and corrects row indexes", async () => {
  const rows = Array.from({ length: 205 }, (_, index) => [`row-${index}`])
  const batchSizes: number[] = []
  const result = await previewAllImportRows(
    { targetEntity: "account_move", headers: ["name"], rows, mapping: { name: "name" } },
    async (batch) => {
      batchSizes.push(batch.rows.length)
      return {
        target_entity: batch.targetEntity,
        rows: batch.rows.map(([name]) => ({ name })),
        validation_errors:
          batch.rows.at(-1)?.[0] === "row-199"
            ? [{ row_index: 99, field: "name", message: "invalid", severity: "error" }]
            : [],
        safety: {
          findings:
            batch.rows[0]?.[0] === "row-200"
              ? [{ location: "row[2].col[0]", kind: "warning", message: "review", severity: "warning" }]
              : [],
          blocked_cell_count: 0,
          is_safe_for_ai: true,
        },
        warnings: ["review dates"],
      }
    },
  )

  assert.deepEqual(batchSizes, [100, 100, 5])
  assert.equal(result.rows.length, 205)
  assert.equal(result.validation_errors[0]?.row_index, 199)
  assert.equal(result.safety.findings[0]?.location, "row[202].col[0]")
  assert.deepEqual(result.warnings, ["review dates"])
})

test("fails closed when a batch response omits rows", async () => {
  const rows = Array.from({ length: 101 }, (_, index) => [`row-${index}`])
  await assert.rejects(
    () =>
      previewAllImportRows(
        { targetEntity: "account_move", headers: ["name"], rows, mapping: { name: "name" } },
        async (batch) => ({
          target_entity: batch.targetEntity,
          rows: batch.rows.slice(0, 99).map(([name]) => ({ name })),
          validation_errors: [],
          safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
          warnings: [],
        }),
      ),
    /Import was blocked so no unpreviewed rows are submitted/,
  )
})

test("a column hold discards earlier previews and stops remaining batches", async () => {
  let calls = 0
  const rows = Array.from({ length: 205 }, () => ["A"])
  const result = await previewAllImportRows(
    { targetEntity: "contact", headers: ["Code"], rows, mapping: { Code: "old" } },
    async (batch) => ({
      target_entity: "contact",
      rows: batch.rows.map(([code]) => ({ code })),
      mapping_choices:
        ++calls === 2
          ? [{ source_column: "Code", column_index: 0, reason: "stale_target", candidate_fields: [] }]
          : [],
      validation_errors: [],
      safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
      warnings: [],
    }),
  )
  assert.equal(calls, 2)
  assert.equal(result.mapping_choices?.[0]?.reason, "stale_target")
  assert.deepEqual(result.rows, [])
})

test("product preview scans all columns and preserves exact local prices across gateway batches", async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ["Tea", "10.0500", index === 100 ? "" : "0"])
  const mapping = { Item: "name", Retail: "sale_price", Purchase: "cost_price" }
  const input = { targetEntity: "product", headers: ["Item", "Retail", "Purchase"], mapping, rows }
  const result = await previewAllImportRows(input, async batch => {
    assert.deepEqual(batch.mapping, { Item: "name", Retail: "list_price", Purchase: "__skip__" })
    assert.deepEqual(batch.headers, input.headers)
    assert.equal(batch.rows[0].length, 3)
    return {
      target_entity: "product",
      rows: batch.rows.map(([name]) => ({ name, list_price: 10.05 })),
      validation_errors: [],
      safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
      warnings: [],
    }
  })
  assert.deepEqual(result.rows[0], { name: "Tea", sale_price: "10.0500", cost_price: "0" })
  assert.deepEqual(result.validation_errors.map(e => [e.field, e.row_index, e.requires_correction]), [["cost_price", 100, true]])
  await assert.rejects(() => previewAllImportRows({ ...input, mapping: { ...mapping, Purchase: "list_price" } },
    async () => assert.fail("must reject before preview")), /distinct source column/)
})

test("gateway column holds remain unresolved and use the exact native price label", async () => {
  const result = await previewAllImportRows(
    { targetEntity: "product", headers: ["R", "C"], mapping: { R: "sale_price", C: "cost_price" }, rows: [["10", "0"]] },
    async () => ({
      target_entity: "product", rows: [{}], validation_errors: [], warnings: [],
      safety: { findings: [], blocked_cell_count: 0, is_safe_for_ai: true },
      mapping_choices: [{ source_column: "R", column_index: 0, reason: "ambiguous_alias", candidate_fields: ["list_price", "default_code"] }],
    }),
  )
  assert.deepEqual(result.rows, [])
  assert.deepEqual(result.mapping_choices?.[0].candidate_fields, ["sale_price", "default_code"])
})
