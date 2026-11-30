import { isHistoryDate } from "@lumiere/erp-shared/history-period"
import {
  isModuleBackfillRecordId,
  moduleBackfillRecordHref,
} from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { sourceReviewHistoryHref } from "@lumiere/query-hooks/hooks/source-review-navigation"
import { importTaskHref } from "./import-task-navigation"
import { importAmountUnits } from "./import-workflow"
import {
  moduleBackfillProductLabel,
  moduleBackfillRecordKind,
  type ModuleBackfillRecord,
} from "./module-backfill-record"

type SalesModule = "sales" | "shop_sales"

type RecordedAmounts = {
  product: string
  quantity: string
  unit: string | null
  unitPrice: string
  amount: string
  currency: string
}

export type AlphaSalesFacts = RecordedAmounts &
  (
    | {
        kind: "customer_summary"
        customer: string
        sourceCustomer: string | null
        periodStart: string
        periodEnd: string
        reportedPayment: string | null
      }
    | {
        kind: "shop_sale"
        shop: string
        saleDate: string
        productId: string | null
        productSku: string | null
        sourceProduct: string
      }
  )

export type AlphaSalesBlocker =
  | "invalid_scope"
  | "record_unavailable"
  | "record_mismatch"
  | "invalid_saved_facts"
  | "source_review_unavailable"
  | "unit_unconfirmed"
  | "catalog_product_unconfirmed"
  | "product_sku_unconfirmed"
  | "summary_only"

export type AlphaSalesNextStep = {
  kind: "open_record" | "open_import_results"
  href: string
}

export type AlphaSalesSource = {
  file: string
  worksheet: string | null
  row: number
  reviewRevision: number
  href: string
}

export type AlphaSalesInspection = {
  state: "blocked" | "observed"
  facts: AlphaSalesFacts | null
  blockers: readonly AlphaSalesBlocker[]
  source: AlphaSalesSource | null
  nextSteps: readonly AlphaSalesNextStep[]
}

export type AlphaSalesInspectionInput = {
  companyId: number
  module: SalesModule
  recordId: string
  /** Exact owner read for this company, record and optional saved task. */
  record: ModuleBackfillRecord | null
  taskId?: string
}

const savedDecimal = /^-?[0-9]{1,12}(?:\.[0-9]{1,6})?$/
const savedTaskId = /^[a-f0-9]{32}$/
const currencyCode = /^[A-Z]{3}$/

function nonempty(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0
}

function optionalText(value: unknown): string | null {
  return nonempty(value) ? value : null
}

function positiveNativeId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[1-9][0-9]{0,19}$/.test(value) &&
    parseStrictU64(value) !== undefined
  )
}

function blocked(reason: AlphaSalesBlocker): AlphaSalesInspection {
  return {
    state: "blocked",
    facts: null,
    blockers: [reason],
    source: null,
    nextSteps: [],
  }
}

function sourceReview(
  companyId: number,
  record: ModuleBackfillRecord,
): AlphaSalesSource | null {
  const {
    batchId,
    itemId,
    sourceRevision,
    sourceFile,
    sourceWorksheet,
    sourceRow,
  } = record
  if (
    !isModuleBackfillRecordId(batchId) ||
    !isModuleBackfillRecordId(itemId) ||
    !Number.isInteger(sourceRevision) ||
    sourceRevision < 1 ||
    sourceRevision > 2_147_483_647 ||
    !nonempty(sourceFile) ||
    !Number.isSafeInteger(sourceRow) ||
    sourceRow < 1
  )
    return null

  return {
    file: sourceFile,
    worksheet: optionalText(sourceWorksheet),
    row: sourceRow,
    reviewRevision: sourceRevision,
    href: sourceReviewHistoryHref(String(companyId), {
      batchId,
      itemId,
      revision: sourceRevision,
    }),
  }
}

function recordedAmounts(
  facts: Extract<
    ModuleBackfillRecord["facts"],
    { kind: "sales" | "shop_sale" }
  >,
): RecordedAmounts | null {
  const { quantity, unit, unitPrice, amount, currency } = facts
  if (
    !nonempty(facts.product) ||
    ![quantity, unitPrice, amount].every(
      (value) => typeof value === "string" && savedDecimal.test(value),
    ) ||
    typeof currency !== "string" ||
    !currencyCode.test(currency)
  )
    return null

  const recordedQuantity = importAmountUnits(quantity)
  const recordedPrice = importAmountUnits(unitPrice)
  const recordedTotal = importAmountUnits(amount)
  const minimum = facts.kind === "shop_sale" ? 1n : 0n
  if (
    [recordedQuantity, recordedPrice, recordedTotal].some(
      (value) => value < minimum,
    ) ||
    recordedQuantity * recordedPrice !== recordedTotal * 1_000_000n
  )
    return null

  return {
    product: facts.product,
    quantity,
    unit: optionalText(unit),
    unitPrice,
    amount,
    currency,
  }
}

/** Inspect an existing reviewed observation without inferring native orders, stock, or payments. */
export function inspectAlphaSalesEvidence({
  companyId,
  module,
  recordId,
  record,
  taskId,
}: AlphaSalesInspectionInput): AlphaSalesInspection {
  if (
    !Number.isSafeInteger(companyId) ||
    companyId < 1 ||
    (module !== "sales" && module !== "shop_sales") ||
    !isModuleBackfillRecordId(recordId) ||
    (taskId !== undefined &&
      (typeof taskId !== "string" || !savedTaskId.test(taskId)))
  )
    return blocked("invalid_scope")
  if (!record) return blocked("record_unavailable")
  const { facts, periodStart, periodEnd } = record
  if (
    record.id !== recordId ||
    !facts ||
    facts.kind === "warehouse" ||
    facts.kind !== moduleBackfillRecordKind[module]
  )
    return blocked("record_mismatch")
  if (
    !isHistoryDate(periodStart) ||
    !isHistoryDate(periodEnd) ||
    periodStart > periodEnd ||
    (facts.kind === "shop_sale" && periodStart !== periodEnd)
  )
    return blocked("invalid_saved_facts")
  const amounts = recordedAmounts(facts)
  if (!amounts) return blocked("invalid_saved_facts")

  const source = sourceReview(companyId, record)
  const blockers: AlphaSalesBlocker[] = []
  if (!source) blockers.push("source_review_unavailable")
  if (!amounts.unit) blockers.push("unit_unconfirmed")

  let evidence: AlphaSalesFacts
  if (facts.kind === "sales") {
    if (!nonempty(facts.customer)) return blocked("invalid_saved_facts")
    blockers.push("summary_only")
    evidence = {
      ...amounts,
      kind: "customer_summary",
      customer: facts.customer,
      sourceCustomer: optionalText(facts.sourceCustomer),
      periodStart,
      periodEnd,
      reportedPayment: optionalText(facts.reportedPayment),
    }
  } else {
    if (!nonempty(facts.shop)) return blocked("invalid_saved_facts")
    const productId = positiveNativeId(facts.productId) ? facts.productId : null
    const savedSku = optionalText(facts.productSku)
    const productSku =
      productId && savedSku && !/^hist-/i.test(savedSku.trim())
        ? savedSku
        : null
    if (!productId) blockers.push("catalog_product_unconfirmed")
    else if (!productSku) blockers.push("product_sku_unconfirmed")
    evidence = {
      ...amounts,
      kind: "shop_sale",
      shop: facts.shop,
      product: productId
        ? (optionalText(moduleBackfillProductLabel(facts)) ?? amounts.product)
        : amounts.product,
      saleDate: periodStart,
      productId,
      productSku,
      sourceProduct: optionalText(facts.sourceProduct) ?? facts.product,
    }
  }

  const nextSteps: AlphaSalesNextStep[] = [
    {
      kind: "open_record",
      href: moduleBackfillRecordHref(module, { companyId, recordId, taskId }),
    },
  ]
  if (taskId) {
    nextSteps.push({
      kind: "open_import_results",
      href: importTaskHref({ companyId, taskId, view: "results" }),
    })
  }
  return { state: "observed", facts: evidence, blockers, source, nextSteps }
}
