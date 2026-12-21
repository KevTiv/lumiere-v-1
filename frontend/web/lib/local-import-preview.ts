import { assertCsvSafeForAi, parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import type {
  ImportAnalyzeResponse,
  ImportPreviewError,
  ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"

export const sourceEvidenceColumns = [
  "_source_file",
  "_source_row",
  "_source_sha256",
  "_review_item_id",
  "_review_revision",
  "_review_reason",
] as const

type Matrix = ReturnType<typeof parseCsvText>
type RowError = (field: string, message: string, requiresCorrection?: boolean) => void
type Validator = (row: Record<string, string>, error: RowError) => void

export function validLocalHeaders(headers: string[], allowedFields: readonly string[]): boolean {
  const allowed = new Set([...allowedFields, ...sourceEvidenceColumns])
  return new Set(headers).size === headers.length && headers.every((header) => allowed.has(header))
}

export function readPreparedCsv(
  csv: string,
  name: "contact" | "product" | "location",
  required: string[],
  optional: string[],
): Matrix {
  const parsed = parseCsvText(csv)
  if (!parsed.rows.length) throw new Error(`The ${name} file has no data rows.`)
  if (!validLocalHeaders(parsed.headers, [...required, ...optional])) {
    const hint =
      name === "contact"
        ? "Unknown headers and parent links require source review."
        : "Unknown or duplicate headers cannot be imported."
    throw new Error(`Use unique, exact ${name} CSV headers. ${hint}`)
  }
  const missing = required.filter((header) => !parsed.headers.includes(header))
  if (missing.length) throw new Error(`Required ${name} columns are missing: ${missing.join(", ")}`)
  return parsed
}

/** Scan the full matrix once. Only the remote gateway needs request batching. */
export function localPreview(entity: string, { headers, rows }: Matrix, validate: Validator) {
  const report = assertCsvSafeForAi(headers, rows)
  const validation_errors: ImportPreviewError[] = []
  const values = rows.map((row, row_index) => {
    const value = Object.fromEntries(headers.map((field, i) => [field, row[i] ?? ""]))
    const error: RowError = (field, message, requiresCorrection) => {
      validation_errors.push({
        row_index,
        field,
        message,
        severity: "error",
        ...(requiresCorrection && { requires_correction: true }),
      })
    }
    if (row.length !== headers.length)
      error("row", "The number of values must equal the number of headers.", true)
    validate(value, error)
    return value
  })
  const preview: ImportPreviewResponse = {
    target_entity: entity,
    rows: values,
    validation_errors,
    safety: {
      findings: report.findings,
      blocked_cell_count: report.blockedCellCount,
      is_safe_for_ai: report.isSafeForAi,
    },
    warnings: [],
  }
  return { preview, mapping: Object.fromEntries(headers.map((field) => [field, field])) }
}

export function preparedPreview(entity: string, matrix: Matrix, required: string[], validate: Validator) {
  const { headers, rows } = matrix
  const result = localPreview(entity, matrix, (value, error) => {
    for (const field of required) {
      if (!value[field]?.trim()) error(field, "Enter an explicit value or save this row for review.")
    }
    validate(value, error)
  })
  const analysis: ImportAnalyzeResponse = {
    target_entity: entity,
    mappings: headers.map((field) => ({
      source_column: field,
      target_field: field,
      confidence: 1,
      required: required.includes(field),
    })),
    unmapped_source_columns: [],
    unmapped_target_fields: [],
    metadata_suggestions: [],
    structure: {
      column_count: headers.length,
      sample_row_count: rows.length,
      duplicate_headers: [],
      empty_columns: [],
      delimiter_hint: ",",
    },
    safety: result.preview.safety,
    warnings: [],
  }
  return { ...result, analysis }
}

export function validateSourceMetadata(value: string | undefined, error: RowError) {
  if (!value) return
  try {
    const metadata: unknown = JSON.parse(value)
    if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) return
  } catch {
    // Invalid JSON and a non-object both require the same correction.
  }
  error("metadata", "Use a JSON object for source metadata.")
}
