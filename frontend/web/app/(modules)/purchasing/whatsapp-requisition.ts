import type { FormConfig, FormField, FormValues } from "@lumiere/ui/lib/form-types"
import { reportNotes, stockQuantity, type StockDraft } from "../inventory/whatsapp-stock"

// The sender may be a staff member, not the vendor. Never infer a supplier,
// department, product or unit of measure from contact IDs or message text.
export function requisitionReportForm(base: FormConfig, draft: StockDraft): FormConfig {
  const { item } = draft
  function fieldFromReport(field: FormField): FormField {
    if (field.name === "origin" && field.type === "text") return { ...field, defaultValue: draft.reference, disabled: true }
    if (field.name === "description" && field.type === "textarea") return { ...field, defaultValue: reportNotes(item) }
    if (field.name === "orderingDate" && field.type === "date") return { ...field, defaultValue: item.proposal.date }
    if (field.name === "quantity" && field.type === "quantity") return { ...field, defaultValue: stockQuantity(item.proposal.quantity, false) }
    if (field.type === "select" && ["productId", "vendorId", "departmentId", "uomId"].includes(field.name)) {
      return { ...field, defaultValue: undefined }
    }
    return field
  }
  return { ...base, sections: base.sections.map(section => ({ ...section, fields: section.fields.map(fieldFromReport) })) }
}

export function requisitionReportValues(base: FormConfig, draft: StockDraft, fields: FormValues): FormValues | undefined {
  const quantity = stockQuantity(fields.quantity, false)
  if (!quantity) return
  const options = base.sections.flatMap(section => section.fields)
  for (const name of ["productId", "uomId", "vendorId", "departmentId"]) {
    if (!fields[name] && (name === "vendorId" || name === "departmentId")) continue
    const field = options.find(row => row.name === name)
    if (field?.type !== "select" || !field.options.some(row => row.value && !row.disabled && row.value === String(fields[name]))) return
  }
  return { ...fields, quantity, origin: draft.reference }
}
