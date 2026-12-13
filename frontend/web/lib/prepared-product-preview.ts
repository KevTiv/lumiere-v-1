import { preparedPreview, readPreparedCsv } from "./local-import-preview"
import { isExplicitProductPrice } from "./guided-import-request"

// Exact headers read by import_product_csv. Do not infer names, units or prices.
const REQUIRED = ["name", "category_id", "uom_id", "uom_po_id", "sale_price", "cost_price", "active"]
const OPTIONAL = ["internal_reference", "barcode", "type_field", "description", "volume", "weight", "can_be_sold", "can_be_purchased", "metadata"]
export type ProductImportReference = { id: unknown; organizationId?: unknown }

export function previewPreparedProducts(args: { csv: string; organizationId: number; categories: readonly ProductImportReference[]; uoms: readonly ProductImportReference[] }) {
  const matrix = readPreparedCsv(args.csv, "product", REQUIRED, OPTIONAL)
  const categoryIds = new Set(args.categories.filter(row => String(row.organizationId) === String(args.organizationId)).map(row => String(row.id)))
  const uomIds = new Set(args.uoms.filter(row => String(row.organizationId) === String(args.organizationId)).map(row => String(row.id)))
  return preparedPreview("product", matrix, REQUIRED, (value, error) => {
    for (const field of matrix.headers) value[field] = value[field].trim()
    for (const field of ["sale_price", "cost_price"]) if (!isExplicitProductPrice(value[field])) error(field, "Enter a nonnegative price in the company currency per stored unit. Unknown is not zero.")
    if (!categoryIds.has(value.category_id)) error("category_id", "Choose a loaded category from this organization.")
    for (const field of ["uom_id", "uom_po_id"]) if (!uomIds.has(value[field])) error(field, "Choose a loaded unit from this organization.")
    for (const field of ["active", "can_be_sold", "can_be_purchased"]) if (field in value && !["true", "false"].includes(value[field])) error(field, "Use true or false explicitly.")
    for (const field of ["weight", "volume"]) if (field in value && !isExplicitProductPrice(value[field])) error(field, "Use an explicit nonnegative number.")
    if (value.type_field && !["product", "service", "consumable"].includes(value.type_field)) error("type_field", "Use product, service or consumable.")
  })
}
