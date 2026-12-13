import { assertCsvSafeForAi } from "@lumiere/erp-shared/csv-import-safety"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import type { SubmittedRowEntity } from "@lumiere/query-hooks/hooks/csv-import-request"
import { preparationTargetFields } from "./import-preparation-editor"

const evidence = [
  "_source_file",
  "_source_row",
  "_source_sha256",
  "_review_item_id",
  "_review_revision",
  "_review_reason",
]

/** Confirmed rows already have field names. Keep the approved mapping and
 * revision intact through preview, without sending the file to AI again. */
export function previewSubmittedReview(
  entity: SubmittedRowEntity,
  { headers, rows }: { headers: string[]; rows: string[][] },
) {
  const allowed = new Set([...preparationTargetFields[entity], ...evidence])
  if (
    !rows.length ||
    rows.length > 1000 ||
    headers.some((header) => !allowed.has(header)) ||
    new Set(headers).size !== headers.length ||
    evidence.some((key) => !headers.includes(key))
  ) {
    throw new Error(
      "Reopen the saved review and check the destination fields and source evidence.",
    )
  }
  const safety: ImportPreviewResponse["safety"] = {
    findings: [],
    blocked_cell_count: 0,
    is_safe_for_ai: true,
  }
  for (let start = 0; start < rows.length; start += 50) {
    safety.findings.push(
      ...assertCsvSafeForAi(headers, rows.slice(start, start + 50)).findings,
    )
  }
  const preview: ImportPreviewResponse = {
    target_entity: entity,
    safety,
    validation_errors: [],
    warnings: [],
    rows: rows.map((row) =>
      Object.fromEntries(headers.map((key, index) => [key, row[index] ?? ""])),
    ),
  }
  for (const [row_index, row] of rows.entries()) {
    for (const [index, field] of headers.entries()) {
      const value = row[index]?.trim()
      if (!value) continue
      const invalidId =
        field.endsWith("_id") &&
        (!/^[1-9]\d{0,19}$/.test(value) || BigInt(value) >= 2n ** 64n)
      const invalidDate =
        (field === "date" || field.startsWith("date_")) &&
        !/^-?\d{1,18}$/.test(value)
      if (invalidId || invalidDate) {
        preview.validation_errors.push({
          field,
          row_index,
          severity: "error",
          requires_correction: true,
          message: invalidId
            ? "Confirm a positive record ID in the source review."
            : "Check the date in the source review. The importer requires UTC microseconds.",
        })
      }
    }
  }
  return {
    preview,
    mapping: Object.fromEntries(headers.map((header) => [header, header])),
  }
}
