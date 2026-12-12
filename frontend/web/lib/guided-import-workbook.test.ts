import assert from "node:assert/strict"
import { test } from "node:test"
import { clearWorkbookProposalPointer, readSaleOrderWorkbook, readWorkbookProposalPointer, retainWorkbookProposalPointer, workbookKeyIssues } from "./guided-import-workbook"

test("workbook keys remain textual and report blank, repeated and overlong rows", () => {
  const headers = ["Key", "Note"]
  const rows = [
    ["001"],
    ["1"],
    [" 001 "],
    [""],
    ["A"],
    ["a"],
    ["x".repeat(129)],
  ]
  assert.deepEqual(workbookKeyIssues(headers, rows, "Key"), {
    invalidColumn: false, blank: [5], duplicate: [2, 4], tooLong: [8],
  })
  assert.equal(workbookKeyIssues(["Key", "Key"], rows, "Key").invalidColumn, true)
  assert.equal(workbookKeyIssues(headers, rows, "Renamed").invalidColumn, true)
})

test("only the scoped opaque proposal identity is retained and a different proposal cannot replace it", () => {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
  const pointer = { workbookId: "a".repeat(32), proposalId: "b".repeat(32) }
  const other = { ...pointer, proposalId: "c".repeat(32) }
  retainWorkbookProposalPointer(storage, "actor-a:company-a", pointer)
  const supplied = { ...pointer, rows: [{ privateValue: "example" }] }
  retainWorkbookProposalPointer(storage, "actor-a:company-a", supplied)
  assert.deepEqual([...values.values()], [JSON.stringify(pointer)])
  assert.throws(() => retainWorkbookProposalPointer(storage, "actor-a:company-a", other), /pending workbook proposal/)
  clearWorkbookProposalPointer(storage, "actor-a:company-a", other)
  assert.deepEqual(readWorkbookProposalPointer(storage, "actor-a:company-a"), pointer)
  assert.equal(readWorkbookProposalPointer(storage, "actor-a:company-b"), null)
  clearWorkbookProposalPointer(storage, "actor-a:company-a", pointer)
  assert.equal(values.size, 0)
})

test("the exact read for an older connection is company-scoped and rejects a different workbook", async (t) => {
  const id = "a".repeat(32)
  let responseId = id
  const paths: string[] = []
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0]) => {
    paths.push(String(input))
    return Response.json({
      workbook: { id: responseId, name: "Older workbook", rowKeyColumn: "Ref", revision: 1,
        mapping: { Customer: "partner_id" }, sourceSha256: "c".repeat(64), rows: [] },
    })
  })
  const { signal } = new AbortController()
  assert.equal((await readSaleOrderWorkbook(712, id, signal)).name, "Older workbook")
  assert.match(paths[0] ?? "", new RegExp(`/sale-order-workbooks/${id}\\?companyId=712$`))
  responseId = "b".repeat(32)
  await assert.rejects(readSaleOrderWorkbook(712, id, signal), /does not match the saved reference/)
})
