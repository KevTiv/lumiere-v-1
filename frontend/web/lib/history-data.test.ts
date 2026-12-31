import assert from "node:assert/strict"
import { test } from "node:test"
import {
  historyCalendarPeriod,
  historyCoverageUrl,
  historyNextStep,
  historyQueryKey,
  historyQueryMatchesScope,
  historyRowsUrl,
  parseHistoryCoverage,
  parseHistoryRows,
  shiftHistoryDate,
  type HistoryFilters,
} from "./history-data"
import { sourceHistoryCoverage, sourceHistoryRows } from "./history-data.fixtures"

const scope = { organizationId: 42, companyId: 7, actorIdentity: "operator-one" }
const filters: HistoryFilters = { batchId: null, period: "all", timeZone: "Africa/Kigali", dateMode: "all", state: "all" }
const params = (path: string) => new URL(path, "https://example.test").searchParams

test("all source history leaves date boundaries open and preserves unknown rows", () => {
  const query = params(historyRowsUrl(7, filters))
  assert.equal(query.get("dateMode"), "all")
  assert.equal(query.get("from"), null)
  assert.equal(query.get("toExclusive"), null)
  assert.equal(query.get("limit"), "50")
  assert.equal(query.get("organizationId"), null)
  assert.equal(query.get("actorIdentity"), null)
})

test("custom history spans arbitrary years and includes the complete final calendar day", () => {
  const query = params(historyRowsUrl(7, { ...filters, period: { kind: "custom", from: "1940-01-01", through: "2023-01-31" } }))
  assert.equal(query.get("from"), "1940-01-01")
  assert.equal(query.get("toExclusive"), "2023-02-01")
  const leap = params(historyRowsUrl(7, { ...filters, period: { kind: "custom", from: "2024-02-29", through: "2024-02-29" } }))
  assert.equal(leap.get("toExclusive"), "2024-03-01")
})

test("undated and invalid-date filters never acquire guessed calendar boundaries", () => {
  for (const dateMode of ["undated", "invalid"] as const) {
    const query = params(historyRowsUrl(7, { ...filters, dateMode, period: { kind: "custom", from: "2022-01-01", through: "2022-12-31" } }))
    assert.equal(query.get("from"), null)
    assert.equal(query.get("toExclusive"), null)
    assert.equal(query.get("dateMode"), dateMode)
  }
})

test("cursor requests retain dataset, review state and coverage snapshot", () => {
  const query = params(historyRowsUrl(7, { ...filters, batchId: "11", state: "needs_review" }, "cursor+/=", "snapshot-1"))
  assert.equal(query.get("batchId"), "11")
  assert.equal(query.get("state"), "needs_review")
  assert.equal(query.get("cursor"), "cursor+/=")
  assert.equal(query.get("snapshot"), "snapshot-1")
  assert.equal(params(historyCoverageUrl(7, "cursor+/=")).get("cursor"), "cursor+/=")
  assert.throws(() => historyRowsUrl(0, filters), /operating company/)
})

test("import progress is unknown without server data and names the first step left", () => {
  const fixture = sourceHistoryCoverage()
  assert.equal(parseHistoryCoverage(fixture, scope).importProgress, null)
  const known = parseHistoryCoverage({ ...fixture, importProgress: { imported: 2, blocked: 1, pending: 4, datasets: [{ id: "11", imported: 2, blocked: 1 }] } }, scope).importProgress
  assert.equal(known?.imported, 2)
  assert.equal(known?.pending, 4)
  // Servers that predate pending rows leave the field out.
  assert.deepEqual(known?.datasets.get("11"), { imported: 2, blocked: 1, pending: 0 })
  assert.throws(() => parseHistoryCoverage({ ...fixture, importProgress: { imported: -1, blocked: 0, datasets: [] } }, scope))
  const states = { needs_review: 3, confirmed: 5, excluded: 1 }
  assert.deepEqual(historyNextStep(states, { imported: 2, blocked: 1, pending: 1 }), { step: "blocked", count: 1 })
  assert.deepEqual(historyNextStep(states, { imported: 2, blocked: 0, pending: 1 }), { step: "check", count: 1 })
  assert.deepEqual(historyNextStep(states, { imported: 2, blocked: 0, pending: 0 }), { step: "review", count: 3 })
  assert.deepEqual(historyNextStep({ ...states, needs_review: 0 }, { imported: 2, blocked: 0, pending: 0 }), { step: "import", count: 3 })
  assert.deepEqual(historyNextStep({ ...states, needs_review: 0 }, { imported: 5, blocked: 0, pending: 0 }), { step: "done" })
})

test("coverage distinguishes full aggregates from an incomplete dataset page", () => {
  const fixture = sourceHistoryCoverage()
  const result = parseHistoryCoverage({ ...fixture, complete: false, nextCursor: "second-dataset-page" }, scope)
  assert.equal(result.aggregatesComplete, true)
  assert.equal(result.complete, false)
  assert.equal(result.totals.total, 2)
  assert.equal(result.totals.undated, 1)
  assert.equal(result.totals.minDate, "2022-10-31")
  assert.throws(() => parseHistoryCoverage({ ...fixture, complete: true, nextCursor: "second-dataset-page" }, scope), /invalid data/)
  assert.throws(() => parseHistoryCoverage({ ...fixture, aggregatesComplete: false }, scope), /invalid data/)
})

test("wrong tenant/company responses and changed continuation snapshots are rejected", () => {
  assert.throws(() => parseHistoryCoverage(sourceHistoryCoverage(8), scope), /does not match/)
  assert.throws(() => parseHistoryRows(sourceHistoryRows(7, 43), scope), /does not match/)
  assert.throws(() => parseHistoryCoverage(sourceHistoryCoverage(), scope, "older-snapshot"), /changed while loading/)
  assert.throws(() => parseHistoryRows(sourceHistoryRows(), scope, "older-snapshot"), /changed while loading/)
})

test("incomplete totals and malformed dates cannot render as valid coverage", () => {
  const fixture = sourceHistoryCoverage()
  assert.throws(() => parseHistoryCoverage({ ...fixture, totals: { ...fixture.totals, total: 3 } }, scope), /invalid data/)
  assert.throws(() => parseHistoryCoverage({ ...fixture, totals: { ...fixture.totals, minDate: "2022-02-31" } }, scope), /invalid data/)
  assert.throws(() => parseHistoryCoverage({ ...fixture, totals: { ...fixture.totals, dated: Number.MAX_SAFE_INTEGER + 1 } }, scope), /invalid data/)
  assert.throws(() => parseHistoryCoverage({ ...fixture, datasets: [...fixture.datasets, ...fixture.datasets] }, scope), /invalid data/)
})

test("unknown interpretation stays null while original source text remains inspectable", () => {
  const result = parseHistoryRows(sourceHistoryRows(), scope)
  const row = result.data[1]!
  assert.equal(row.businessDate.precision, "undated")
  assert.equal(row.businessDate.from, null)
  assert.equal(row.values.business_date, null)
  assert.equal(row.fields[0]!.sourceValue, "January")
  assert.equal(row.source.row, 9)
})

test("malformed row values and fabricated dates for undated rows fail closed", () => {
  const fixture = sourceHistoryRows(), row = fixture.data[1]!
  assert.throws(() => parseHistoryRows({ ...fixture, data: [{ ...row, values: { quantity: { value: 6 } } }] }, scope), /invalid data/)
  assert.throws(() => parseHistoryRows({ ...fixture, data: [{ ...row, businessDate: { ...row.businessDate, from: "2026-10-31" } }] }, scope), /invalid data/)
  assert.throws(() => parseHistoryRows({ ...fixture, data: [row, row] }, scope), /invalid data/)
})

test("query identities separate actors, organizations, companies, filters and snapshots", () => {
  const key = historyQueryKey("rows", scope, filters, "snapshot-1")
  for (const changed of [{ ...scope, actorIdentity: "operator-two" }, { ...scope, organizationId: 43 }, { ...scope, companyId: 8 }]) {
    assert.notDeepEqual(historyQueryKey("rows", changed, filters, "snapshot-1"), key)
  }
  assert.notDeepEqual(historyQueryKey("rows", scope, { ...filters, dateMode: "undated" }, "snapshot-1"), key)
  assert.notDeepEqual(historyQueryKey("rows", scope, filters, "snapshot-2"), key)
})

test("review refresh matches every history page for only the changed actor and company", () => {
  for (const key of [historyQueryKey("coverage", scope), historyQueryKey("rows", scope, filters, "old-snapshot")]) {
    assert.equal(historyQueryMatchesScope(key, scope), true)
    for (const other of [{ ...scope, actorIdentity: "operator-two" }, { ...scope, organizationId: 43 }, { ...scope, companyId: 8 }]) {
      assert.equal(historyQueryMatchesScope(key, other), false)
    }
  }
  const canonical = { ...scope, actorIdentity: "ab".repeat(32) }
  assert.equal(historyQueryMatchesScope(historyQueryKey("coverage", { ...canonical, actorIdentity: `0x${canonical.actorIdentity.toUpperCase()}` }), canonical), true)
  assert.equal(historyQueryMatchesScope(["import-reviews", 42, 7], scope), false)
  assert.equal(historyQueryMatchesScope(["available-history", "unrelated", "operator-one", 42, 7], scope), false)
})

test("year/month shortcuts and day arithmetic preserve historical dates and leap days", () => {
  assert.deepEqual(historyCalendarPeriod(2024, 2), { kind: "custom", from: "2024-02-01", through: "2024-02-29" })
  assert.deepEqual(historyCalendarPeriod(1940), { kind: "custom", from: "1940-01-01", through: "1940-12-31" })
  assert.deepEqual(historyCalendarPeriod(42, 2), { kind: "custom", from: "0042-02-01", through: "0042-02-28" })
  assert.equal(shiftHistoryDate("2023-01-01", -1), "2022-12-31")
  assert.throws(() => historyCalendarPeriod(2022, 13), /valid year/)
  assert.throws(() => shiftHistoryDate("2022-02-31", 1), /valid calendar date/)
})


test("confirmed-fact filters participate in requests, cache identities and continuation", () => {
  const verified = { ...filters, verifiedOnly: true }
  const url = params(historyRowsUrl(7, verified, "next-row", "snapshot-1"))
  assert.equal(url.get("verifiedOnly"), "true")
  assert.equal(url.get("cursor"), "next-row")
  assert.equal(params(historyRowsUrl(7, filters)).has("verifiedOnly"), false)
  assert.notDeepEqual(historyQueryKey("rows", scope, filters), historyQueryKey("rows", scope, verified))
})

test("partial confirmation preserves unresolved facts and rejects invented field confirmations", () => {
  const fixture = sourceHistoryRows(), row = fixture.data[1]!
  const parse = (confirmedFields: unknown) => parseHistoryRows({ ...fixture, data: [{ ...row, confirmedFields }] }, scope)
  const partial = parse(["quantity"]).data[0]!
  assert.equal(partial.state, "needs_review")
  assert.deepEqual(partial.confirmedFields, ["quantity"])
  assert.equal(partial.values.business_date, null)
  for (const invalid of [["made_up_field"], ["quantity", "quantity"], "quantity", null])
    assert.throws(() => parse(invalid), /invalid data/)
})

test("module, search, and exact source row filters are retained without numeric ID coercion", () => {
  const scoped: HistoryFilters = { ...filters, batchId: "11", rowId: "9007199254740993", view: "sales", search: "Kicukiro" }
  const query = params(historyRowsUrl(7, scoped, "next", "snapshot"))
  assert.equal(query.get("view"), "sales")
  assert.equal(query.get("rowId"), "9007199254740993")
  assert.equal(query.get("search"), "Kicukiro")
  assert.equal(query.get("cursor"), "next")
  assert.notDeepEqual(historyQueryKey("rows", scope, scoped), historyQueryKey("rows", scope, { ...scoped, view: "warehouse" }))
})
