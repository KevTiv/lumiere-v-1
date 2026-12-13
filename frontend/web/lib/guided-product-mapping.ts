import type { ColumnMappingMap, ImportMappingChoice } from "@lumiere/erp-shared/csv-import-transform"
import { isProductSkuField } from "@lumiere/erp-shared/product-matching"
import type {
  ImportAnalyzeResponse,
  ImportPreviewResponse,
} from "@lumiere/query-hooks/hooks/ai-import-mapping"

export const productPriceFields = ["sale_price", "cost_price"] as const

export function isExplicitProductPrice(value: string): boolean {
  return /^\d{1,12}(?:\.\d{1,6})?$/.test(value.trim())
}

function nativePriceField(target: string): string {
  return target === "list_price" ? "sale_price" : target
}

export function nativePriceChoices(choices?: ImportMappingChoice[]) {
  return choices?.map((choice) => ({
    ...choice,
    candidate_fields: choice.candidate_fields.map(nativePriceField),
  }))
}

/** The gateway exposes list_price only. Let the operator choose a separate cost column. */
export function guidedPriceAnalysis(analysis: ImportAnalyzeResponse): ImportAnalyzeResponse {
  if (analysis.target_entity !== "product") return analysis
  const mappings = analysis.mappings.map((item) => ({
    ...item,
    target_field: nativePriceField(item.target_field),
  }))
  const mapped = new Set(mappings.map((item) => item.target_field))
  const fields = new Set([...analysis.unmapped_target_fields.map(nativePriceField), ...productPriceFields])
  return {
    ...analysis,
    mappings,
    unmapped_target_fields: [...fields].filter((field) => !mapped.has(field)),
    mapping_choices: nativePriceChoices(analysis.mapping_choices),
  }
}

export function nativePriceMapping(entity: string, mapping: ColumnMappingMap): ColumnMappingMap {
  if (entity !== "product") return mapping
  return Object.fromEntries(
    Object.entries(mapping).map(([source, target]) => [source, nativePriceField(target)]),
  )
}

/** Keep all source cells in the gateway safety scan. Validate the unsupported cost locally. */
export function gatewayPriceMapping(entity: string, mapping: ColumnMappingMap): ColumnMappingMap {
  if (entity !== "product") return mapping
  return Object.fromEntries(
    Object.entries(mapping).map(([source, target]) => [
      source,
      target === "sale_price" ? "list_price" : target === "cost_price" ? "__skip__" : target,
    ]),
  )
}

export function nativeProductMapping(mapping: ColumnMappingMap): ColumnMappingMap {
  const native = nativePriceMapping("product", mapping)
  const sources = Object.keys(native).filter((key) => isProductSkuField(native[key]))
  if (sources.length > 1) throw new Error("Map only one source column to the product SKU.")
  if (sources.length) native[sources[0]] = "internal_reference"
  return native
}

export function productPriceColumns(headers: string[], mapping: ColumnMappingMap) {
  return productPriceFields.map((field) => {
    const sources = Object.keys(mapping).filter((key) => nativePriceField(mapping[key]) === field)
    const index = headers.indexOf(sources[0])
    if (sources.length !== 1 || index < 0 || headers.lastIndexOf(sources[0]) !== index) {
      throw new Error("Map one distinct source column each to sale_price and cost_price.")
    }
    return { field, index }
  })
}

/** Preserve the source's exact decimal text instead of round-tripping a gateway float. */
export function addProductPricePreview(
  result: ImportPreviewResponse,
  rows: string[][],
  columns: ReturnType<typeof productPriceColumns>,
) {
  for (const error of result.validation_errors) error.field = nativePriceField(error.field)
  result.rows.forEach((value, row_index) => {
    delete value.list_price
    for (const { field, index } of columns) {
      const raw = rows[row_index][index]?.trim() ?? ""
      value[field] = raw
      if (!isExplicitProductPrice(raw))
        result.validation_errors.push({
          field,
          row_index,
          severity: "error",
          requires_correction: true,
          message: "Enter an explicit nonnegative price per stored unit. Unknown is not zero.",
        })
    }
  })
}
