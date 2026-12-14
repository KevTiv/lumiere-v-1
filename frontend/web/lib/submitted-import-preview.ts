import { parseRecordId } from "@lumiere/erp-shared/u64"
import type { SubmittedRowEntity } from "@lumiere/query-hooks/hooks/csv-import-request"
import { preparationTargetFields } from "./import-preparation-editor"
import { localPreview, sourceEvidenceColumns, validLocalHeaders } from "./local-import-preview"

/** Keep the approved mapping and revision intact without sending the file to AI again. */
export function previewSubmittedReview(
  entity: SubmittedRowEntity,
  { headers, rows }: { headers: string[]; rows: string[][] },
) {
  if (
    !rows.length ||
    rows.length > 1000 ||
    !validLocalHeaders(headers, preparationTargetFields[entity]) ||
    sourceEvidenceColumns.some((key) => !headers.includes(key))
  ) {
    throw new Error(
      "Reopen the saved review and check the destination fields and source evidence.",
    )
  }
  return localPreview(entity, { headers, rows }, (row, error) => {
    for (const field of headers) {
      const value = row[field].trim()
      if (!value) continue
      if (field.endsWith("_id") && !parseRecordId(value)) {
        error(field, "Confirm a positive record ID in the source review.", true)
      }
      if ((field === "date" || field.startsWith("date_")) && !/^-?\d{1,18}$/.test(value)) {
        error(field, "Check the date in the source review. The importer requires UTC microseconds.", true)
      }
    }
  })
}
