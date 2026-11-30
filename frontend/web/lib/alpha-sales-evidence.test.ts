import assert from "node:assert/strict"
import test from "node:test"
import { inspectAlphaSalesEvidence } from "./alpha-sales-evidence"
import type { ModuleBackfillRecord } from "./module-backfill-record"

const taskId = "a".repeat(32)
const companyId = 4097
const recordId = "9007199254740993"
const ownerRead = {
  id: recordId,
  batchId: "34",
  itemId: "35",
  sourceRevision: 7,
  sourceFile: "sample.xlsx",
  sourceWorksheet: "April sales",
  sourceRow: 1168,
  periodStart: "2024-04-04",
  periodEnd: "2024-04-04",
}
const shopSale = {
  ...ownerRead,
  facts: {
    kind: "shop_sale",
    shop: "Test shop",
    product: "CHK-001",
    productId: "18446744073709551615",
    productSku: "CHK-001",
    catalogProductName: "Whole chicken",
    sourceProduct: "Whol chiken",
    quantity: "2.50",
    unit: "kg",
    unitPrice: "12.004",
    amount: "30.010",
    currency: "RWF",
  },
} satisfies ModuleBackfillRecord
const customerSummary = {
  ...ownerRead,
  periodEnd: "2024-04-12",
  facts: {
    kind: "sales",
    customer: "Test customer",
    sourceCustomer: "Customer source label",
    product: "Mixed products",
    quantity: "4.00",
    unit: null,
    unitPrice: "200.00",
    amount: "800.00",
    currency: "RWF",
    reportedPayment: "Reported as paid by cheque",
  },
} satisfies ModuleBackfillRecord

test("keeps customer receipts at aggregate scope and treats payment text as reported evidence", () => {
  const result = inspectAlphaSalesEvidence({
    companyId,
    module: "sales",
    recordId,
    record: customerSummary,
  })
  assert.equal(result.state, "observed")
  assert.deepEqual(result.facts, {
    kind: "customer_summary",
    customer: "Test customer",
    sourceCustomer: "Customer source label",
    periodStart: "2024-04-04",
    periodEnd: "2024-04-12",
    product: "Mixed products",
    quantity: "4.00",
    unit: null,
    unitPrice: "200.00",
    amount: "800.00",
    currency: "RWF",
    reportedPayment: "Reported as paid by cheque",
  })
  assert.deepEqual(result.blockers, ["unit_unconfirmed", "summary_only"])
  assert.deepEqual(
    result.nextSteps.map(({ kind }) => kind),
    ["open_record"],
  )
})

test("preserves an exact shop-sale date, SKU snapshot, matched catalog ID, and original label", () => {
  const result = inspectAlphaSalesEvidence({
    companyId,
    module: "shop_sales",
    recordId,
    record: shopSale,
    taskId,
  })
  assert.deepEqual(result.facts, {
    kind: "shop_sale",
    shop: "Test shop",
    product: "Whole chicken",
    quantity: "2.50",
    unit: "kg",
    unitPrice: "12.004",
    amount: "30.010",
    currency: "RWF",
    saleDate: "2024-04-04",
    productId: "18446744073709551615",
    productSku: "CHK-001",
    sourceProduct: "Whol chiken",
  })
  assert.deepEqual(result.blockers, [])
  assert.deepEqual(result.source, {
    file: "sample.xlsx",
    worksheet: "April sales",
    row: 1168,
    reviewRevision: 7,
    href: "/settings?section=imports&sourceReview=34&sourceReviewCompany=4097&sourceReviewItem=35&sourceReviewRevision=7#source-review-history",
  })
  assert.deepEqual(result.nextSteps, [
    {
      kind: "open_record",
      href: `/sales?tab=shop-sales&backfillCompany=4097&backfillRecord=${recordId}&backfillTask=${taskId}`,
    },
    {
      kind: "open_import_results",
      href: `/settings?section=imports&importTask=${taskId}&importCompany=4097&importView=results#import-task`,
    },
  ])
})

test("rejects a fabricated exact event, invalid money, and a wrongly scoped record", () => {
  const input = {
    companyId,
    module: "shop_sales",
    recordId,
    record: shopSale,
  } as const
  assert.deepEqual(
    inspectAlphaSalesEvidence({ ...input, record: customerSummary }).blockers,
    ["record_mismatch"],
  )
  assert.deepEqual(
    inspectAlphaSalesEvidence({ ...input, record: { ...shopSale, id: "2" } })
      .blockers,
    ["record_mismatch"],
  )
  for (const record of [
    { ...shopSale, periodEnd: "2024-04-12" },
    { ...shopSale, periodStart: "2024-04-31", periodEnd: "2024-04-31" },
    { ...shopSale, facts: { ...shopSale.facts, amount: "30.011" } },
    {
      ...shopSale,
      facts: { ...shopSale.facts, quantity: "-2.50", amount: "-30.010" },
    },
  ]) {
    const result = inspectAlphaSalesEvidence({ ...input, record })
    assert.deepEqual(result.blockers, ["invalid_saved_facts"])
    assert.equal(result.facts, null)
    assert.equal(result.source, null)
    assert.deepEqual(result.nextSteps, [])
  }
  assert.deepEqual(
    inspectAlphaSalesEvidence({ ...input, companyId: 0 }).blockers,
    ["invalid_scope"],
  )
  assert.deepEqual(
    inspectAlphaSalesEvidence({ ...input, taskId: "../private" }).blockers,
    ["invalid_scope"],
  )
  assert.deepEqual(
    inspectAlphaSalesEvidence({ ...input, record: null }).blockers,
    ["record_unavailable"],
  )
})

test("keeps missing source and catalog evidence explicit without promoting a history SKU", () => {
  const record = {
    ...shopSale,
    sourceRevision: 2_147_483_648,
    facts: { ...shopSale.facts, productSku: "hIsT-001", unit: null },
  }
  const input = { companyId, module: "shop_sales", recordId, record } as const
  const result = inspectAlphaSalesEvidence(input)
  assert.equal(result.source, null)
  assert.equal(
    result.facts?.kind === "shop_sale" && result.facts.productSku,
    null,
  )
  assert.deepEqual(result.blockers, [
    "source_review_unavailable",
    "unit_unconfirmed",
    "product_sku_unconfirmed",
  ])
  const unlinked = inspectAlphaSalesEvidence({
    ...input,
    record: {
      ...record,
      facts: { ...record.facts, productId: undefined, productSku: "CHK-001" },
    },
  })
  assert.equal(
    unlinked.facts?.kind === "shop_sale" && unlinked.facts.productSku,
    null,
  )
  assert.equal(unlinked.facts?.product, "CHK-001")
  assert.deepEqual(unlinked.blockers, [
    "source_review_unavailable",
    "unit_unconfirmed",
    "catalog_product_unconfirmed",
  ])
})
