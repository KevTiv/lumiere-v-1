import type { RowValueMap } from "./row-values"

/** Both native product.code and product.default_code reserve SKUs independently. */
const skuFields = ["internalReference", "internal_reference", "defaultCode", "default_code", "code", "sku"]

export function isProductSkuField(field: string): boolean {
  return skuFields.includes(field)
}

/** Mirrors CatalogSkus::claim. Empty means omitted. Null means invalid. */
export function catalogSku(value: unknown): string | null {
  if (value == null) return ""
  if (typeof value !== "string") return null
  const key = value.trim().toUpperCase()
  if (key === "UNKNOWN" || /^(?:HIST|FIXTURE)(?:$|[-_: ])/.test(key) || /\p{Cc}/u.test(key)) return null
  if (new TextEncoder().encode(value.trim()).length > 160) return null
  return key
}

export function productSkus(row: RowValueMap) {
  const keys = new Set<string>()
  let invalid = false
  for (const field of skuFields) {
    const key = catalogSku(row[field])
    if (key === null) invalid = true
    else if (key) keys.add(key)
  }
  return { keys, invalid }
}
