import assert from "node:assert/strict"
import test from "node:test"
import { reviewBusinessDate } from "./import-review-business-date"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import {
  reviewArithmetic,
  reviewSaleReconciliation,
  reviewDatasetFromCsv,
  reviewedImportSource,
  type ReviewDetail,
  type ReviewRow,
} from "./import-review-model"

test("review arithmetic preserves totals without guessing a weight conversion", () => {
  assert.equal(reviewArithmetic({ quantity: "8", unit_price: "600" }), "4800")
  assert.equal(
    reviewArithmetic({ quantity: "0.008", unit_price: "600000" }),
    "4800",
  )
  assert.equal(reviewArithmetic({ quantity: "1", unit_price: "4800" }), "4800")
  assert.equal(reviewArithmetic({ quantity: "", unit_price: "4800" }), null)
  assert.equal(reviewArithmetic({ quantity: "NaN", unit_price: "4800" }), null)
})

test("shop sales compare the recorded amount against exact sales fields", () => {
  assert.deepEqual(
    reviewSaleReconciliation({
      sold_quantity: "0.100001",
      sale_unit_price: "0.100001",
      sale_amount: "0.01",
      quantity: "20",
      unit_price: "19",
      amount: "380",
    }),
    {
      calculated: "0.010000200001",
      recorded: "0.01",
      difference: "-0.000000200001",
    },
  )
  assert.deepEqual(
    reviewSaleReconciliation({
      sold_quantity: "0.5",
      sale_unit_price: "60.00",
    }),
    { calculated: "30", recorded: null, difference: null },
  )
  assert.equal(
    reviewSaleReconciliation({ sold_quantity: "0.5", unit_price: "60.00" }),
    null,
  )
})

test("a review copy retains bad and missing source cells without confirming them", async () => {
  const sourceRows = [["Sausage", "not known", "2024-02-30"]]
  const before = JSON.stringify(sourceRows)
  const result = await reviewDatasetFromCsv({
    title: "History",
    targetEntity: "product",
    fileName: "history.csv",
    csv: "name,cost,date\nSausage,not known,2024-02-30",
    headers: ["name", "cost", "date"],
    rows: sourceRows,
    mapping: { name: "name", cost: "cost_price", date: "date" },
    requiredFields: ["name", "cost_price"],
    issues: [],
  })
  assert.equal(result.items[0].fields[1].sourceValue, "not known")
  assert.equal(result.items[0].proposed.cost_price, null)
  assert.equal(result.items[0].proposed.date, null)
  assert.equal(result.items[0].source.row, 2)
  assert.match(result.items[0].source.sha256, /^[0-9a-f]{64}$/)
  assert.equal(JSON.stringify(sourceRows), before)
})

test("only confirmed corrections enter the next import and a cleared value stays cleared", () => {
  const row: ReviewRow = {
    id: "42",
    source: {
      key: "sausage",
      label: "Sausage",
      source: { file: "shop.csv", row: 8, sha256: "a".repeat(64) },
      issue: "Weight unknown",
      fields: [
        {
          key: "name",
          label: "Name",
          kind: "text",
          sourceValue: "Sausage",
          required: true,
        },
        {
          key: "sale_price",
          label: "Price",
          kind: "decimal",
          sourceValue: "600",
          required: false,
        },
      ],
      proposed: { name: "Sausage", sale_price: "4800" },
    },
    values: { name: "Sausage", sale_price: null },
    state: "confirmed",
    revision: 2,
    reason: "Price removed pending source check",
    reviewedBy: "actor",
    reviewedAt: "2026-10-30",
  }
  const detail: ReviewDetail = {
    id: "1",
    title: "History",
    targetEntity: "source_observation",
    sourceFile: "shop.csv",
    items: [
      row,
      { ...row, id: "43", state: "needs_review" },
      { ...row, id: "44", state: "excluded" },
    ],
    history: [],
  }
  const result = parseCsvText(reviewedImportSource(detail).csv)
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0][result.headers.indexOf("sale_price")], "")
  assert.equal(result.rows[0][result.headers.indexOf("_source_row")], "8")
  assert.equal(result.rows[0][result.headers.indexOf("_review_revision")], "2")
  assert.equal(row.source.fields[1].sourceValue, "600")
  assert.throws(
    () => reviewedImportSource({ ...detail, targetEntity: "product" }),
    /explicit sale price and cost price/,
  )
})

test("supported draft records retain exact source file, row, revision and decision evidence", () => {
  const row: ReviewRow = {
    id: "9007199254740993",
    source: {
      key: "farm-row",
      label: "Farm record",
      source: {
        file: "farm, sales.csv",
        row: 8,
        sha256: "b".repeat(64),
        rowBasis: "source_line",
      },
      issue: "Unit verified",
      fields: [
        {
          key: "name",
          label: "Name",
          kind: "text",
          sourceValue: "Farm record",
          required: true,
        },
        {
          key: "sale_price",
          label: "Sale price",
          kind: "decimal",
          sourceValue: "600",
          required: true,
        },
        {
          key: "cost_price",
          label: "Cost",
          kind: "decimal",
          sourceValue: "3000",
          required: true,
        },
        {
          key: "metadata",
          label: "Metadata",
          kind: "text",
          sourceValue: null,
          required: false,
        },
      ],
      proposed: {},
    },
    values: {
      name: "Farm record",
      sale_price: "4800",
      cost_price: "3000",
      metadata: JSON.stringify({
        existing: true,
        source_review: { item_id: "forged" },
      }),
    },
    confirmedFields: ["name", "sale_price", "cost_price", "metadata"],
    state: "confirmed",
    revision: 7,
    reason: "Confirmed price and independently verified cost",
    reviewedBy: "actor",
    reviewedAt: "2026-10-31",
  }
  for (const targetEntity of ["product", "stock_location", "contact"]) {
    const csv = parseCsvText(
      reviewedImportSource({
        id: "31",
        title: "Farm",
        sourceFile: "farm-review.json",
        targetEntity,
        items: [row],
        history: [],
      }).csv,
    )
    const metadata = JSON.parse(csv.rows[0][csv.headers.indexOf("metadata")])
    assert.equal(metadata.existing, true)
    assert.deepEqual(metadata.source_review, {
      version: 1,
      batch_id: "31",
      item_id: "9007199254740993",
      revision: 7,
      source_file: "farm, sales.csv",
      source_row: 8,
      source_sha256: "b".repeat(64),
      row_basis: "source_line",
      decision_reason: row.reason,
    })
    assert.equal(
      csv.rows[0][csv.headers.indexOf("_source_file")],
      "farm, sales.csv",
    )
  }
  assert.equal(JSON.parse(row.values.metadata!).source_review.item_id, "forged")
})

test("mapped product fields are native before review and hash the original evidence", async () => {
  const csv = "Item,SKU,Retail,Purchase\nCoffee,0008,10.0500,3.2"
  const review = await reviewDatasetFromCsv({
    title: "Test", targetEntity: "product", fileName: "rows.csv", csv, ...parseCsvText(csv),
    mapping: { Item: "name", SKU: "default_code", Retail: "list_price", Purchase: "cost_price" },
    requiredFields: ["name"], issues: [],
  })
  const item = review.items[0]
  assert.deepEqual(item.proposed, { name: "Coffee", internal_reference: "0008", sale_price: "10.0500", cost_price: "3.2" })
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(csv))
  assert.equal(item.source.sha256, Buffer.from(digest).toString("hex"))
})

test("mapped contacts establish their destination before approval without changing source evidence", async () => {
  const csv = "name,email\nAda,a@b.test"
  const args = {
    title: "Test", targetEntity: "contact", fileName: "rows.csv", csv, ...parseCsvText(csv),
    companyId: 22, mapping: { name: "name", email: "email" }, requiredFields: ["name"], issues: [],
  }
  const [item] = (await reviewDatasetFromCsv(args)).items
  assert.deepEqual(item.proposed, { name: "Ada", email: "a@b.test", company_id: "22" })
  const field = item.fields.find(field => field.key === "company_id")
  assert.equal(field?.required, true)
  assert.equal(field?.sourceValue, null)
  await assert.rejects(() => reviewDatasetFromCsv({ ...args, mapping: { name: "name", email: "company_id" } }), /selected operating company/)
})

test("confirmed source dates use the exact revision and preserve explicit calendar evidence", () => {
  const source: ReviewRow["source"] = {
    key: "history",
    label: "History",
    source: { file: "history.csv", row: 1, sha256: "a".repeat(64) },
    issue: "Check report dates",
    fields: [
      { key: "start", label: " Report period start ", kind: "text", required: true, sourceValue: null },
      { key: "report_end", label: "Through", kind: "date", required: true, sourceValue: null },
    ],
    proposed: { start: "2001-01-01" },
  }
  const values = { start: "2024-02-28", report_end: "2024-02-29" }
  const row = { source, state: "confirmed" as const, values }
  assert.deepEqual(reviewBusinessDate(row), {
    precision: "interval", from: "2024-02-28", toExclusive: "2024-03-01",
  })
  assert.equal(reviewBusinessDate({ ...row, state: "needs_review" }), undefined)
  assert.equal(reviewBusinessDate({ ...row, state: "excluded" }), undefined)
  assert.equal(reviewBusinessDate({ ...row, values: {} }), undefined)
  const businessDate = { precision: "undated" as const }
  assert.equal(reviewBusinessDate({ ...row, source: { ...source, businessDate } }), businessDate)
  for (const invalid of [
    { ...values, start: null },
    { ...values, start: "2024-03-01" },
    { ...values, report_end: "2023-02-29" },
    { ...values, report_end: "9999-12-31" },
  ]) {
    assert.deepEqual(reviewBusinessDate({ ...row, values: invalid }), { precision: "invalid" })
  }
  const day = { key: "sale_date", label: "Sale", kind: "date" as const, required: true, sourceValue: null }
  const sale = { ...row, source: { ...source, fields: [day] }, values: { sale_date: "2024-02-29" } }
  assert.deepEqual(reviewBusinessDate(sale), {
    precision: "day", from: "2024-02-29", toExclusive: "2024-03-01",
  })
  for (const field of [day, { ...day, key: "period_start" }, { ...day, label: "Period end" }]) {
    const mixed = { ...source, fields: [...source.fields, field] }
    assert.deepEqual(reviewBusinessDate({
      ...row, source: mixed, values: { ...values, [field.key]: "2024-02-28" },
    }), { precision: "invalid" })
  }
})
