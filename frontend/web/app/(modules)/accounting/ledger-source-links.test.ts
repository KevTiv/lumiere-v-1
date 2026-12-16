import assert from "node:assert/strict"
import test from "node:test"
import {
  ledgerSourcePath,
  parseLedgerSourceLinks,
  sameLedgerSource,
  type LedgerSourceScope,
} from "./ledger-source-links"

const scope: LedgerSourceScope = {
  resource: "account_move_line",
  recordId: "9007199254740993",
  companyId: "4097",
}
const link = {
  id: "1",
  documentId: "2",
  documentCompanyId: "4097",
  versionId: "3",
  sheet: "CSV",
  firstRow: 1168,
  lastRow: 1168,
}
const response = { schemaVersion: 1, ...scope, canAttach: true, data: [link] }

test("parses the exact current ledger source scope while preserving full-width record IDs", () => {
  assert.equal(
    ledgerSourcePath(scope),
    "/api/history/records/account_move_line/9007199254740993/source-links",
  )
  assert.deepEqual(parseLedgerSourceLinks(response, scope), {
    canAttach: true,
    data: [link],
  })
  assert.deepEqual(
    parseLedgerSourceLinks({ ...response, canAttach: false, data: [] }, scope),
    { canAttach: false, data: [] },
  )
})

test("fails closed for foreign targets, foreign documents, and invalid row locators", () => {
  assert.throws(() =>
    parseLedgerSourceLinks({ ...response, companyId: "4098" }, scope),
  )
  assert.throws(() =>
    parseLedgerSourceLinks(
      { ...response, recordId: "9007199254740992" },
      scope,
    ),
  )
  assert.throws(() =>
    parseLedgerSourceLinks({ ...response, resource: "account_move" }, scope),
  )
  assert.throws(() =>
    parseLedgerSourceLinks(
      { ...response, data: [{ ...link, documentCompanyId: "4098" }] },
      scope,
    ),
  )
  assert.throws(() =>
    parseLedgerSourceLinks(
      { ...response, data: [{ ...link, lastRow: 1167 }] },
      scope,
    ),
  )
})

test("a click-time recheck requires the exact document, version and source rows", () => {
  assert.ok(sameLedgerSource(link, { ...link }))
  assert.ok(!sameLedgerSource(link, { ...link, documentId: "4" }))
  assert.ok(!sameLedgerSource(link, { ...link, versionId: "4" }))
  assert.ok(!sameLedgerSource(link, { ...link, firstRow: 1167 }))
})
