import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { CreateInventoryAdjustmentParams } from "@lumiere/stdb/types"
import type { FormConfig, FormField, FormValues } from "@lumiere/ui/lib/form-types"
import { reportNotes, stockQuantity, type StockDraft } from "./whatsapp-stock"

type Row = { id: unknown; organizationId?: unknown; name?: unknown }
type Product = Row & { uomId?: unknown; active?: boolean; tracking?: string; type_?: string; type?: string }
type Location = Row & { companyId?: unknown; usage?: string; completeName?: string }
type Reason = Row & { code?: string; description?: string; isActive?: boolean }
type References = { products: readonly Product[]; locations: readonly Location[]; reasons: readonly Reason[] }

function choices({ item }: StockDraft, refs: References) {
  const available = (row: Row) => String(row.organizationId) === item.organizationId && !!parseStrictU64(row.id)
  return {
    products: refs.products.filter(row => available(row) && row.active !== false && !!parseStrictU64(row.uomId)
      && !["lot", "serial"].includes(row.tracking ?? "") && (row.type_ ?? row.type) !== "service"),
    locations: refs.locations.filter(row => available(row) && row.usage === "internal" && String(row.companyId) === item.companyId),
    reasons: refs.reasons.filter(row => available(row) && row.isActive === true),
  }
}

export function adjustmentReportForm(base: FormConfig, draft: StockDraft, refs: References, reasonLabel: string): FormConfig {
  const { products, locations, reasons } = choices(draft, refs)
  const p = draft.item.proposal
  function fieldFromReport(field: FormField): FormField {
    if (field.name === "name" && field.type === "text") return { ...field, defaultValue: p.title || p.item }
    if (field.name === "date" && field.type === "date") return { ...field, defaultValue: p.date }
    if (field.name === "reasonNotes" && field.type === "textarea") return { ...field, defaultValue: reportNotes(draft.item) }
    if (field.name === "inventoryQuantity" && field.type === "quantity") {
      return { ...field, defaultValue: stockQuantity(p.quantity, true) }
    }
    if (field.name === "productId" && field.type === "select") {
      const current = new Set(products.map(row => String(row.id)))
      return { ...field, defaultValue: undefined, options: field.options.filter(option => current.has(option.value)) }
    }
    if (field.name === "locationId" && field.type === "select") return {
      ...field, defaultValue: undefined, options: locations.map(row =>
        ({ value: String(row.id), label: String(row.completeName || row.name || row.id) })),
    }
    if (field.name === "reasonCode") return {
      type: "select", id: "reasonId", name: "reasonId", label: reasonLabel, required: true,
      options: reasons.map(row => ({ value: String(row.id), label: [row.code, row.description].filter(Boolean).join(" · ") || String(row.id) })),
    }
    return field
  }
  // The reducer derives current stock and valuation itself. Supply a single
  // physical count and a validated reason ID instead of the legacy code field.
  return { ...base, sections: base.sections.map(section => ({
    ...section, fields: section.fields
      .filter(field => !["countQty", "bookQuantity", "standardPrice"].includes(field.name))
      .map(fieldFromReport),
  })) }
}

export function adjustmentReportParams(
  fields: FormValues, draft: StockDraft, refs: References,
): CreateInventoryAdjustmentParams | undefined {
  const { products, locations, reasons } = choices(draft, refs)
  const product = products.find(row => String(row.id) === String(fields.productId))
  const productId = parseStrictU64(product?.id)
  const uomId = parseStrictU64(product?.uomId)
  const locationId = parseStrictU64(locations.find(row => String(row.id) === String(fields.locationId))?.id)
  const reasonId = parseStrictU64(reasons.find(row => String(row.id) === String(fields.reasonId))?.id)
  const quantityAfter = stockQuantity(fields.inventoryQuantity, true)
  const name = String(fields.name ?? "").trim()
  if (!name || !productId || !uomId || !locationId || !reasonId || quantityAfter == null) return
  return {
    name: name + " " + draft.reference, productId, locationId, quantityAfter, reasonId, uomId,
    adjustmentType: "quantity", inventoryId: undefined, lotId: undefined, packageId: undefined,
    reasonNotes: String(fields.reasonNotes ?? "").trim() || undefined,
    metadata: JSON.stringify({ source: "inventory-ui", date: fields.date || undefined }),
  }
}
