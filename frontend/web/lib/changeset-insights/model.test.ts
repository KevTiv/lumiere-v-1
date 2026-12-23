import assert from "node:assert/strict"
import test from "node:test"
import { readObservations, coverageUrl, evidenceLinks, exactAmount, readCoverage } from "./model"
import { insightLabels } from "./labels"

const day = "2026-04-24"
const period = { from: day, through: day }
const scope = { identity: "viewer", organizationId: 4097, companyId: 7 }
const taskId = "a".repeat(32)
const total = { currency: "RWF", amount: "44891", lines: 2, journals: 1, from: day, through: day }
const summary = {
  version: 1,
  organizationId: "4097",
  companyId: "7",
  taskId: null,
  status: "verified",
  asOf: "2026-04-25T10:00:00.000000Z",
  totals: [total],
  details: [],
}
const first = {
  recordId: "123",
  journalId: "9007199254740993",
  productId: "21",
  day,
  batchId: "5",
  itemId: "7",
  revision: 3,
  shop: "Outlet",
  product: "Item",
  sku: "CAT-1",
  quantity: "1",
  unit: "kg",
  unitPrice: "32000.001",
  amount: "32000.001",
  currency: "RWF",
}
const second = {
  ...first,
  recordId: "124",
  itemId: "8",
  unitPrice: "12890.999",
  amount: "12890.999",
}

test("regional language variants select the matching page and verification labels", () => {
  for (const key of ["title", "ledger", "empty", "incomplete", "denied"] as const) {
    const translated = ["en-GB", "fr-FR", "rw_RW", "sw-KE"].map((language) =>
      insightLabels(language)(key),
    )
    assert.equal(new Set(translated).size, 4)
    assert.equal(insightLabels("unknown")(key), translated[0])
  }
})

test("company summary and approved task detail share exact historical totals", () => {
  const view = readCoverage(summary, scope, period)
  assert.deepEqual(view.details, [])
  const task = readCoverage(
    { ...summary, taskId, details: [first, second] },
    { ...scope, taskId },
    period,
  )
  assert.deepEqual(view.totals, task.totals)
  const links = evidenceLinks(scope.companyId, task.details[0])
  assert.equal(links.record, "/sales?tab=shop-sales&backfillCompany=7&backfillRecord=123")
  assert.equal(
    links.journal,
    "/accounting?tab=journal-entries&importEntryCompany=7&importEntryIds=9007199254740993",
  )
  assert.ok(links.source)
  const source = new URL(links.source, "https://example.test")
  assert.equal(source.searchParams.get("sourceReview"), "5")
  assert.equal(source.searchParams.get("sourceReviewCompany"), "7")
  assert.equal(source.searchParams.get("sourceReviewItem"), "7")
  assert.equal(source.searchParams.get("sourceReviewRevision"), "3")
  assert.equal(
    coverageUrl({ ...scope, taskId }, period),
    `/api/changeset-insights?companyId=7&taskId=${taskId}&from=${day}&through=${day}`,
  )
})

test("mismatched scope, leaked sources and unverified totals cannot render", () => {
  for (const invalid of [
    { organizationId: "4098" },
    { companyId: "8" },
    { taskId },
    { details: [first, second] },
    { details: [first, first] },
    { status: "empty" },
    { status: "incomplete" },
    { asOf: null },
    { totals: [{ ...total, amount: 44891 }] },
    { totals: [{ ...total, amount: "1.1234567" }] },
    { totals: [{ ...total, through: "2026-05-12" }] },
    { totals: [total, total] },
    { filename: "raw.xlsx" },
  ])
    assert.throws(() => readCoverage({ ...summary, ...invalid }, scope, period))
})

test("verified zero, empty and incomplete stay distinct and decimal formatting is exact", () => {
  const zero = readCoverage({ ...summary, totals: [{ ...total, amount: "0" }] }, scope, period)
  assert.equal(zero.totals[0].amount, "0")
  for (const status of ["empty", "incomplete"]) {
    assert.equal(
      readCoverage({ ...summary, status, asOf: null, totals: [] }, scope, period).status,
      status,
    )
  }
  assert.equal(exactAmount("0.008", "en"), "0.008")
  assert.equal(exactAmount("1234567890123456.000001", "en"), "1,234,567,890,123,456.000001")
  assert.equal(exactAmount("0.001", "fr"), "0,001")
})

test("period and customer totals stay separate and overlapping observations cannot inflate them", () => {
  const row = {
    id: "1",
    adapter: "period_sale",
    start: "2026-04-23",
    endExclusive: "2026-04-25",
    product: "Wings",
    shop: "North",
    customer: null,
    location: null,
    quantity: "1",
    unit: "kg",
    unitPrice: "0.1",
    amount: "0.1",
    currency: "RWF",
    pieces: null,
    kilograms: null,
    batchId: "5",
    itemId: "6",
    revision: 1,
    recordId: null,
    coverage: "separate",
  }
  const totals = [{ adapter: "period_sale", currency: "RWF", amount: "0.1", lines: 1 }]
  const source = {
    version: 1,
    organizationId: "4097",
    companyId: "7",
    status: "verified",
    counts: 0,
    partial: 0,
    overlaps: 1,
    details: [row, { ...row, coverage: "overlap", id: "2" }],
    totals,
  }
  const range = { from: "2026-04-01", through: day }
  assert.deepEqual(readObservations(source, scope, range).totals, totals)
  assert.throws(() =>
    readObservations({ ...source, totals: [{ ...totals[0], amount: "0.2" }] }, scope, range),
  )
  assert.throws(() => readObservations(source, scope, period))
  assert.throws(() => readObservations(source, { ...scope, companyId: 9 }, range))
  assert.throws(() => readObservations(source, { ...scope, taskId }, range))
  assert.throws(() =>
    readObservations(
      { ...source, totals: [{ ...totals[0], adapter: "customer_summary" }] },
      scope,
      range,
    ),
  )
})
