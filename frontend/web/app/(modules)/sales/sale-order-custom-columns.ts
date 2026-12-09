import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { getRowField } from "@lumiere/ui/lib/entity-row-values"
import type { EntityColumn, EntityFilter, EntityRow, EntityTableConfig } from "@lumiere/ui/lib/entity-view-types"
import type { SaleOrderCustomFields } from "@/lib/sale-order-custom-fields"

export const salesProjectedCustomFieldTypes = [
  "Text", "Textarea", "Number", "Date", "DateTime", "Time",
  "Select", "Radio", "Checkbox", "Switch",
] as const

// Keep the runtime list key so existing column preferences and labels can
// follow the same field when its value comes from the authoritative reader.
const tableKey = (key: string) => `metadata:${key}`

function choiceField(type: SaleOrderCustomFields["fields"][number]["type"]): boolean {
  return type === "Select" || type === "Radio"
}

export function orderCustomPivotGroups(fields: SaleOrderCustomFields["fields"]): string[] {
  return fields.filter((field) => choiceField(field.type)).map((field) => tableKey(field.key))
}

function companyOrderId(row: EntityRow, companyId: string): string | undefined {
  if (parseStrictU64(getRowField(row, "companyId"))?.toString() !== companyId) return undefined
  const id = parseStrictU64(getRowField(row, "id"))
  return id && id > 0n ? id.toString() : undefined
}

export function companySaleOrderIds(rows: readonly EntityRow[], companyId: string): string[] {
  const ids = new Set<string>()
  for (const row of rows) {
    const id = companyOrderId(row, companyId)
    if (id) ids.add(id)
  }
  return [...ids].sort()
}

export function orderCustomColumns(
  base: EntityTableConfig,
  fields: SaleOrderCustomFields["fields"],
): EntityTableConfig {
  if (fields.length === 0) return base

  const columns: EntityColumn[] = []
  const filters: EntityFilter[] = []
  const keys = new Set<string>()
  for (const field of fields) {
    const key = tableKey(field.key)
    if (keys.has(key)) continue
    keys.add(key)
    const options = field.options
    const type: EntityColumn["type"] = field.type === "Number" ? "number"
      : field.type === "Date" ? "date"
      : field.type === "DateTime" ? "datetime"
      : field.type === "Checkbox" || field.type === "Switch" ? "boolean"
      : "text"
    const choice = choiceField(field.type)
    const labels = choice ? new Map(options.map(({ value, label }) => [value, label])) : undefined
    columns.push({
      key,
      label: field.label,
      type,
      sortable: true,
      defaultHidden: !field.showInList,
      render: labels ? (value) => typeof value === "string" ? labels.get(value) ?? value : "—" : undefined,
    })
    if (choice && options.length > 0) {
      filters.push({ key, label: field.label, type: "select", options, faceted: true })
    }
  }
  return {
    ...base,
    columns: [...base.columns.filter((column) => !keys.has(column.key)), ...columns],
    ...(base.filters || filters.length > 0
      ? { filters: [...(base.filters ?? []).filter((filter) => !keys.has(filter.key)), ...filters] }
      : {}),
  }
}

export function rowsWithOrderCustomFields(
  rows: EntityRow[],
  companyId: string,
  projection: SaleOrderCustomFields,
): EntityRow[] {
  if (projection.values.length === 0) return rows

  const allowedFields = new Set(projection.fields.map((field) => field.key))
  const byOrder = new Map<string, Record<string, string | number | boolean | null>>()
  for (const value of projection.values) {
    if (!allowedFields.has(value.key)) continue
    let order = byOrder.get(value.recordId)
    if (!order) {
      order = {}
      byOrder.set(value.recordId, order)
    }
    order[tableKey(value.key)] = value.value
  }
  return rows.map((row) => {
    const id = companyOrderId(row, companyId)
    const values = id ? byOrder.get(id) : undefined
    return values ? { ...row, ...values } : row
  })
}
