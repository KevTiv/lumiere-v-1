import { SAVED_NATIVE_ENTITIES } from "@lumiere/query-hooks/hooks/csv-import-request"
import { escapeCsvField } from "@lumiere/erp-shared/csv-import-transform"

import { contactCompanyId } from "./contact-import-scope"
import { nativeProductMapping, productPriceFields } from "./guided-product-mapping"

export type ReviewField = {
  key: string
  label: string
  kind: "text" | "decimal" | "date" | "choice"
  sourceValue: string | null
  sourceColumn?: number
  required: boolean
  options?: string[]
  export?: boolean
}
/** Source-calendar evidence, independent of upload time. Period ends are exclusive. */
export type ReviewBusinessDate =
  | { precision: "day" | "month" | "year" | "interval"; from: string; toExclusive: string; raw?: string }
  | { precision: "undated" | "invalid"; from?: never; toExclusive?: never; raw?: string }

export type ReviewSource = {
  key: string
  label: string
  source: {
    file: string
    row: number
    sha256: string
    sheet?: string
    rowBasis?: "source_line" | "import_row"
  }
  issue: string
  productVocabulary?: { productId: string; revision: number; terms: string[] }
  businessDate?: ReviewBusinessDate
  fields: ReviewField[]
  proposed: Record<string, string | null>
}
export type ReviewDataset = {
  format: "lumiere-import-review/v1"
  title: string
  targetEntity: string
  sourceFile: string
  items: ReviewSource[]
}
export type ReviewRow = {
  id: string
  source: ReviewSource
  values: Record<string, string | null>
  confirmedFields?: string[]
  state: "needs_review" | "confirmed" | "excluded"
  revision: number
  reason: string | null
  reviewedBy: string | null
  reviewedAt: string | null
}
export type ReviewBatch = {
  id: string
  title: string
  targetEntity: string
  sourceFile: string
  total: number
  pending: number
  confirmed: number
  excluded: number
}
export type ReviewHistory = {
  itemId: string
  revision: number
  values: Record<string, string | null>
  confirmedFields?: string[]
  state: ReviewRow["state"]
  reason: string
  actor: string
  createdAt: string
  previousValues?: Record<string, string | null> | null
  previousConfirmedFields?: string[] | null
  previousState?: ReviewRow["state"] | null
}
export type ReviewedRecordOperation = {
  key: string
  version: number
  label: string
  destination: string
  reviewedRecord: {
    dispatch: string
    inputs: Array<"customer">
    previewFields: Array<{ key: string; label: string }>
  }
  itemIds: string[]
}
export type ReviewDetail = {
  id: string
  title: string
  targetEntity: string
  sourceFile: string
  items: ReviewRow[]
  history: ReviewHistory[]
  comparisonTaskId?: string | null
  reviewOperations?: ReviewedRecordOperation[]
}
export type ReviewedImportSource = {
  reviewId: string
  targetEntity: string
  fileName: string
  csv: string
}

export const REVIEW_TARGETS = new Set([
  ...SAVED_NATIVE_ENTITIES,
  "account_move",
  "source_observation",
])

/** Capture the import copy exactly. Original cells never become confirmed facts. */
export async function reviewDatasetFromCsv(args: {
  title: string
  targetEntity: string
  fileName: string
  csv: string
  companyId?: number
  headers: string[]
  rows: string[][]
  mapping: Record<string, string>
  requiredFields: string[]
  issues: { row_index: number; field: string; message: string }[]
}): Promise<ReviewDataset> {
  if (
    !REVIEW_TARGETS.has(args.targetEntity) ||
    !args.rows.length ||
    args.rows.length > 1000
  )
    throw new Error("Source review supports 1 to 1,000 rows for this target.")
  const sha256 = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(args.csv)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("")
  const mapping = args.targetEntity === "product" ? nativeProductMapping(args.mapping) : args.mapping
  const mapped = args.headers.flatMap((header, index) => {
    const target = mapping[header]
    return target && target !== "__skip__" ? [{ header, index, target }] : []
  })
  if (
    !mapped.length ||
    new Set(mapped.map((column) => column.target)).size !== mapped.length
  )
    throw new Error("Map each target field once before saving a review.")
  if (
    mapped.some(
      (column) =>
        !/^[A-Za-z][A-Za-z0-9_]{0,99}$/.test(column.target) ||
        ["constructor", "prototype"].includes(column.target),
    )
  )
    throw new Error(
      "Use simple target column names before saving a source review.",
    )
  const decimalFields = new Set([
    "sale_price",
    "cost_price",
    "quantity",
    "unit_price",
    "price_unit",
    "debit",
    "credit",
    "amount",
    "amount_total",
    "amount_untaxed",
    "amount_tax",
  ])
  const dateFields = new Set(["date", "invoice_date", "invoice_date_due"])
  return {
    format: "lumiere-import-review/v1",
    title: args.title,
    targetEntity: args.targetEntity,
    sourceFile: args.fileName,
    items: args.rows.map((row, index) => {
      const issues = args.issues.filter((issue) => issue.row_index === index)
      const productPrice = (key: string) =>
        args.targetEntity === "product" &&
        productPriceFields.some(field => field === key)
      const fields: ReviewField[] = mapped.map((column) => ({
        key: column.target,
        label: column.target.replaceAll("_", " "),
        kind: decimalFields.has(column.target)
          ? "decimal"
          : dateFields.has(column.target)
            ? "date"
            : "text",
        sourceValue: row[column.index] ?? "",
        required:
          args.requiredFields.includes(column.target) ||
          productPrice(column.target),
        export: true,
      }))
      const proposed = Object.fromEntries(
        mapped.map((column, fieldIndex) => {
          const value = row[column.index] ?? ""
          const kind = fields[fieldIndex].kind
          const invalid =
            kind === "decimal" &&
            value !== "" &&
            !/^-?\d{1,12}(?:\.\d{1,6})?$/.test(value)
          const invalidDate =
            kind === "date" &&
            value !== "" &&
            (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
              !Number.isFinite(Date.parse(`${value}T00:00:00Z`)) ||
              new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !==
                value)
          return [
            column.target,
            invalid ||
            invalidDate ||
            issues.some((issue) => issue.field === column.target)
              ? null
              : value,
          ]
        }),
      )
      if (args.targetEntity === "contact") {
        const company = contactCompanyId(args.companyId)
        const field = fields.find(item => item.key === "company_id")
        if (field) {
          if (proposed.company_id !== company) throw new Error("Each contact row must identify the selected operating company.")
          field.required = true
        } else {
          fields.push({ key: "company_id", label: "company id", kind: "text", required: true, sourceValue: null, export: true })
          proposed.company_id = company
        }
      }
      const name = mapped.find((column) =>
        ["name", "ref_", "internal_reference"].includes(column.target),
      )
      if (args.targetEntity === "product") {
        for (const key of productPriceFields)
          if (!fields.some((field) => field.key === key)) {
            fields.push({
              key,
              label: key.replaceAll("_", " "),
              kind: "decimal",
              sourceValue: null,
              required: true,
              export: true,
            })
            proposed[key] = null
          }
      }
      return {
        key: `row-${index + 2}`,
        label: (name ? row[name.index] : null) || `Row ${index + 2}`,
        source: {
          file: args.fileName,
          row: index + 2,
          sha256,
          rowBasis: "import_row",
        },
        issue:
          issues.map((issue) => issue.message).join("; ") ||
          "Review units, dates and prices before import.",
        fields,
        proposed,
      }
    }),
  }
}

/** A later approval may add corrected rows. Other rows already have a durable
 * request, even when its outcome is still being checked. */
export function unsubmittedReviewRows(items: ReviewRow[], claimedIds: readonly string[] = []) {
  const claimed = new Set(claimedIds)
  return items.filter(item => item.state === "confirmed" && !claimed.has(item.id))
}

/** Export only explicit confirmed values. Missing values never fall back to source cells. */
export function reviewedImportSource(
  detail: ReviewDetail,
): ReviewedImportSource {
  const confirmed = detail.items.filter((item) => item.state === "confirmed")
  if (!confirmed.length)
    throw new Error("Confirm at least one row before continuing the import.")
  const headers = [
    ...new Set(
      confirmed.flatMap((item) =>
        item.source.fields
          .filter((field) => field.export !== false)
          .map((field) => field.key),
      ),
    ),
  ]
  const linkedSource = ["product", "stock_location", "contact"].includes(
    detail.targetEntity,
  )
  if (linkedSource && !headers.includes("metadata")) headers.push("metadata")
  const provenance = [
    "_source_file",
    "_source_row",
    "_source_sha256",
    "_review_item_id",
    "_review_revision",
    "_review_reason",
  ]
  const csvRows = confirmed.map((item) => {
    const values = { ...item.values }
    if (detail.targetEntity === "product") {
      if (
        ["sale_price", "cost_price"].some(
          (key) => !/^\d{1,12}(?:\.\d{1,6})?$/.test(values[key] ?? ""),
        )
      )
        throw new Error(
          "Enter an explicit sale price and cost price before continuing a product import. Unknown prices remain in review.",
        )
    }
    if (linkedSource) {
      let metadata: unknown = {}
      if (values.metadata) {
        try {
          metadata = JSON.parse(values.metadata)
        } catch {
          throw new Error(
            "Record metadata must be a JSON object before continuing the import.",
          )
        }
      }
      if (
        metadata == null ||
        typeof metadata !== "object" ||
        Array.isArray(metadata)
      )
        throw new Error(
          "Record metadata must be a JSON object before continuing the import.",
        )
      values.metadata = JSON.stringify({
        ...metadata,
        source_review: {
          version: 1,
          batch_id: detail.id,
          item_id: item.id,
          revision: item.revision,
          source_file: item.source.source.file,
          source_row: item.source.source.row,
          source_sha256: item.source.source.sha256,
          row_basis: item.source.source.rowBasis ?? "source_line",
          decision_reason: item.reason,
        },
      })
    }
    return [
      ...headers.map((key) => values[key] ?? ""),
      item.source.source.file,
      String(item.source.source.row),
      item.source.source.sha256,
      item.id,
      String(item.revision),
      item.reason ?? "",
    ]
  })
  return {
    reviewId: detail.id,
    targetEntity: detail.targetEntity,
    fileName: `reviewed-${detail.id}.csv`,
    csv: [[...headers, ...provenance], ...csvRows]
      .map((row) => row.map(escapeCsvField).join(","))
      .join("\n"),
  }
}

type ReviewSaleValues = {
  quantity?: unknown
  unit_price?: unknown
  amount?: unknown
  sold_quantity?: unknown
  sale_unit_price?: unknown
  sale_amount?: unknown
}

const reviewDecimalScale = 1_000_000n

function exactReviewDecimal(value: unknown): bigint | null {
  if (typeof value !== "string" || !/^-?\d{1,12}(?:\.\d{1,6})?$/.test(value))
    return null
  const negative = value.startsWith("-")
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".")
  const result =
    BigInt(whole) * reviewDecimalScale + BigInt(fraction.padEnd(6, "0"))
  return negative ? -result : result
}

function formatReviewProduct(value: bigint): string {
  const scale = reviewDecimalScale * reviewDecimalScale
  const absolute = value < 0n ? -value : value
  const whole = absolute / scale
  const fraction = (absolute % scale)
    .toString()
    .padStart(12, "0")
    .replace(/0+$/, "")
  return `${value < 0n ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`
}

/** Compare only like-for-like fields, including the Shop Sales source shape. */
export function reviewSaleReconciliation(values: ReviewSaleValues) {
  const shopSale = "sold_quantity" in values || "sale_unit_price" in values
  const quantity = exactReviewDecimal(
    shopSale ? values.sold_quantity : values.quantity,
  )
  const price = exactReviewDecimal(
    shopSale ? values.sale_unit_price : values.unit_price,
  )
  if (quantity == null || price == null) return null
  const product = quantity * price
  const sourceAmount = shopSale ? values.sale_amount : values.amount
  const recorded = exactReviewDecimal(sourceAmount)
  return {
    calculated: formatReviewProduct(product),
    recorded: recorded == null ? null : String(sourceAmount),
    difference:
      recorded == null
        ? null
        : formatReviewProduct(recorded * reviewDecimalScale - product),
  }
}

export function reviewArithmetic(values: ReviewSaleValues): string | null {
  return reviewSaleReconciliation(values)?.calculated ?? null
}
