import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { buildCanonicalCsv } from "@lumiere/erp-shared/csv-import-transform"
import { sha256Hex } from "./document-blob-upload"
import { sourceEvidenceColumns } from "./local-import-preview"
import type { ImportDuplicateRowState } from "./import-duplicate-detection"

const changed = "The reviewed products changed. Reopen the source and preview the approved rows again."

type ProductPreview = {
  taskId: string
  batchId: string
  companyId: number
  currencyId?: string
  fileName: string
  csv: string
  mapping: Record<string, string>
}

/** Includes every source hash, item revision and decision in the approved CSV. */
export function productPreviewDigest(input: ProductPreview) {
  const { taskId, batchId, companyId, currencyId, fileName, csv, mapping } = input
  const { headers, rows } = parseCsvText(csv)
  if (!currencyId || !/^[1-9]\d*$/.test(currencyId)) throw new Error("Load the company currency before previewing products.")
  if (!rows.length || rows.length > 1000 || new Set(headers).size !== headers.length ||
    sourceEvidenceColumns.some(key => !headers.includes(key)) ||
    rows.some(row => row.length !== headers.length || !/^[0-9a-f]{64}$/.test(row[headers.indexOf("_source_sha256")])) ||
    Object.keys(mapping).length !== headers.length || headers.some(key => mapping[key] !== key)) {
    throw new Error(changed)
  }
  return sha256Hex(new Blob([JSON.stringify([
    "product", taskId, batchId, companyId, currencyId, fileName, csv, headers.map(key => [key, mapping[key]]),
  ])]))
}

export function existingProduct({ match }: ImportDuplicateRowState) {
  return match.confidence === "exact" || (match.matchReason === "unverified" && match.matchField === "record")
}

export type ProductReview = {
  digest: string
  csv: string
  mapping: Record<string, string>
  duplicates: ImportDuplicateRowState[]
  current: () => boolean
}

/** Permit only the reviewed mapping and explicit skips. The server independently
 * checks the saved source revisions, approved values and existing claims. */
export async function assertReviewedProducts(
  input: Omit<ProductPreview, "csv" | "mapping"> & { csvData: string },
  review?: ProductReview,
) {
  if (!review) throw new Error(changed)
  const { csv, mapping, duplicates, digest } = review
  const { headers, rows } = parseCsvText(csv)
  const skipped = new Set<number>()
  for (const duplicate of duplicates) {
    if (duplicate.action === "skip") skipped.add(duplicate.rowIndex)
    else if (duplicate.action !== "import" || existingProduct(duplicate)) {
      throw new Error("Resolve duplicate rows and skip existing products before importing.")
    }
  }
  const selected = rows.filter((_, index) => !skipped.has(index))
  if (!selected.length || buildCanonicalCsv(headers, selected, mapping) !== input.csvData ||
    digest !== await productPreviewDigest({ ...input, csv, mapping })) throw new Error(changed)
}
