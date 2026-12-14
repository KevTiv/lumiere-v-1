import { createCsvImportRequest, supportsTrackedCsvImport } from "@lumiere/query-hooks/hooks/csv-import-request"
import { buildMappedImportCsv } from "./import-spreadsheet-file"
import { parseCsvText } from "@lumiere/erp-shared/csv-import-safety"
import { isCustomImportMappingTarget } from "@lumiere/erp-shared/csv-import-transform"

import { catalogSku, isProductSkuField } from "@lumiere/erp-shared/product-matching"
import { scopedContactCsv } from "./contact-import-scope"
import { isExplicitProductPrice, nativeProductMapping, productPriceColumns, productPriceFields } from "./guided-product-mapping"

// UI aliases map to the job tables returned by the existing import API.
const JOB_TABLES: Record<string, string> = {
  account: "account_account", analytic_account: "account_analytic_account", bom: "mrp_bom", bom_line: "mrp_bom_line",
  budget: "crossovered_budget", budget_line: "crossovered_budget_lines", expense: "hr_expense", expense_sheet: "hr_expense_sheet",
  knowledge_category: "knowledge_article_category", lot: "stock_production_lot", manufacturing_order: "mrp_production",
  project: "project_project", supplier_info: "product_supplier_info", task: "project_task", tax_rate: "account_tax",
  timesheet: "project_timesheet", workcenter: "mrp_workcenter",
}
export function trackedImportEntity(entity: string): string { return JOB_TABLES[entity] ?? entity }
export function standardImportMapping(mapping: Record<string, string>) {
  return Object.fromEntries(Object.entries(mapping).filter(([, key]) => !isCustomImportMappingTarget(key)))
}

export function guidedCustomColumns(headers: readonly string[], mapping: Record<string, string>) {
  return headers.flatMap((header, index) => {
    const key = mapping[header]
    return key && isCustomImportMappingTarget(key) ? [{ header, index, key }] : []
  })
}

/** Scoped source evidence follows each mapped row and cannot be remapped. */
export function buildGuidedImportCsv(
  headers: string[],
  rows: string[][],
  mapping: Record<string, string>,
  skipped: Set<number>,
  reviewTaskId?: string,
  targetEntity?: string,
): string {
  const customColumns = guidedCustomColumns(headers, mapping)
  if (new Set(customColumns.map(({ key }) => key)).size !== customColumns.length)
    throw new Error("Map only one source column to each custom field.")
  if (!reviewTaskId) {
    if (targetEntity !== "product") return buildMappedImportCsv(headers, rows, mapping, skipped)
    const native = nativeProductMapping(mapping)
    productPriceColumns(headers, native)
    return buildMappedImportCsv(headers, rows, native, skipped)
  }
  const evidence = ["_review_item_id", "_review_revision"]
  if (evidence.some((key) => !headers.includes(key)))
    throw new Error("The saved review row evidence is unavailable. Open the confirmed source again.")
  const fields = Object.fromEntries(
    Object.entries(mapping).filter(([source, target]) => !evidence.includes(source) && !evidence.includes(target.toLowerCase())),
  )
  for (const field of evidence) fields[field] = field
  return buildMappedImportCsv(headers, rows, fields, skipped)
}

export function guidedImportRequest(args: { organizationId: bigint; companyId: number; entity: string; csv: string; fileName: string; sourceAdmissionId?: string; reviewTaskId?: string; companies: readonly { id: unknown; currencyId?: unknown }[] }) {
  const entity = trackedImportEntity(args.entity)
  if (entity === "account_move" || entity === "account_move_line") throw new Error("Use Accounting to import complete journal entries with their lines.")
  if (!supportsTrackedCsvImport(entity)) throw new Error("This import type cannot be submitted from this workspace yet.")
  const company = args.companies.find(row => String(row.id) === String(args.companyId))
  if (!company) throw new Error("The operating company must be loaded before importing.")
  const currencyId = entity === "product" ? String(company.currencyId ?? "") : undefined
  if (currencyId !== undefined && !/^[1-9]\d*$/.test(currencyId)) throw new Error("Configure the operating company’s currency before importing products.")
  if (entity === "product") {
    const parsed = parseCsvText(args.csv)
    if (parsed.headers.some(field => field === "list_price" || (isProductSkuField(field) && field !== "internal_reference"))) {
      throw new Error("Use native product fields for the approved source.")
    }
    const skuIndex = parsed.headers.indexOf("internal_reference")
    const seen = new Set<string>()
    for (const row of parsed.rows) {
      const sku = catalogSku(row[skuIndex])
      if (sku === null || (sku && seen.has(sku))) throw new Error("Review invalid or repeated product SKUs before importing.")
      if (sku) seen.add(sku)
    }
    const prices = productPriceFields.map(key => parsed.headers.indexOf(key))
    if (prices.some(index => index < 0) || parsed.rows.some(row => prices.some(index => !isExplicitProductPrice(row[index] ?? "")))) {
      throw new Error("Enter an explicit sale price and cost price for every product. Save unknown prices for review.")
    }
  }
  const csv = entity === "contact" ? scopedContactCsv(args.csv, args.companyId, !!args.reviewTaskId) : args.csv
  return createCsvImportRequest(args.organizationId, entity, csv, args.fileName, { companyId: args.companyId, sourceAdmissionId: args.sourceAdmissionId, reviewTaskId: args.reviewTaskId, ...(currencyId === undefined ? {} : { currencyId }) })
}
