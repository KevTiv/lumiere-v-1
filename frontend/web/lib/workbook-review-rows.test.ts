import assert from "node:assert/strict"
import test from "node:test"
import { nextWorkbookConflict, workbookPosition, workbookReviewRows } from "./workbook-review-rows"

test("row filters and next conflict operate on the whole revision before paging", () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    rowKey: String(i + 1), sourceRow: i + 1,
    state: i === 400 || i === 496 ? "conflict" as const : "changed" as const,
  }))
  const groups = workbookReviewRows(rows)
  assert.equal(groups.get("all")!.length, 500)
  assert.deepEqual(groups.get("conflict")!.map((row) => row.sourceRow), [401, 497])
  assert.equal(groups.get("changed")!.length, 498)
  const first = workbookPosition(groups, null)
  assert.deepEqual(first, { filter: "conflict", index: 0 })
  const second = nextWorkbookConflict(first, 2)
  assert.equal(groups.get(second.filter)![second.index]!.sourceRow, 497)
  assert.deepEqual(nextWorkbookConflict(second, 2), first)
  assert.deepEqual(nextWorkbookConflict({ filter: "changed", index: 400 }, 2), first)
  assert.deepEqual(workbookPosition(groups, JSON.stringify({ ...second, consent: true })), second)
  assert.deepEqual(workbookPosition(groups, '{"filter":"conflict","index":2}'), first)
  assert.deepEqual(workbookPosition(groups, 'corrupt'), first)
  assert.equal(rows[0]!.sourceRow, 1)
})

test("an empty or out-of-date position cannot hide all the reviewable rows", () => {
  const groups = workbookReviewRows([{ rowKey: "kept", state: "missing" }])
  assert.deepEqual(workbookPosition(groups, '{"filter":"conflict","index":0}'), { filter: "all", index: 0 })
  assert.equal(groups.get("all")![0]!.rowKey, "kept")
})
