import { preparedPreview, readPreparedCsv, validateSourceMetadata } from "./local-import-preview"

// Bounded reference import. Parent links require the normal reference review.
const REQUIRED = ["name", "usage", "active", "is_scrap"]
const OPTIONAL = ["complete_name", "barcode", "metadata"]

export function previewPreparedLocations(csv: string) {
  const matrix = readPreparedCsv(csv, "location", REQUIRED, OPTIONAL)
  return preparedPreview("stock_location", matrix, REQUIRED, (value, error) => {
    if (!["internal", "customer", "supplier", "transit"].includes(value.usage)) error("usage", "Choose internal, customer, supplier or transit.")
    for (const field of ["active", "is_scrap"]) if (!["true", "false"].includes(value[field])) error(field, "Use true or false explicitly.")
    validateSourceMetadata(value.metadata, error)
  })
}
