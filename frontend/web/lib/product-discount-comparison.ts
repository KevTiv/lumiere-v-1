const MAX_ID = 18_446_744_073_709_551_615n

export function comparisonProductIds(rows: readonly { id?: unknown }[]): string[] | null {
  if (rows.length < 2 || rows.length > 8) return null
  const ids = rows.map(row => {
    if (typeof row.id === "number" && Number.isSafeInteger(row.id)) return String(row.id)
    if (typeof row.id === "bigint" || typeof row.id === "string") return String(row.id)
    return ""
  })
  if (!ids.every(id => /^[1-9][0-9]{0,19}$/.test(id) && BigInt(id) <= MAX_ID)) return null
  return new Set(ids).size === ids.length ? ids : null
}

export type DiscountComparison =
  | { outcome: "winner"; product: { id: string; name: string } }
  | { outcome: "tie" | "unavailable" }

export function parseDiscountComparison(value: unknown, selectedIds: readonly string[]): DiscountComparison {
  if (value && typeof value === "object" && "outcome" in value) {
    if (value.outcome === "tie" || value.outcome === "unavailable") return { outcome: value.outcome }
    if (value.outcome === "winner" && "product" in value && value.product && typeof value.product === "object") {
      const { product } = value
      if ("id" in product && typeof product.id === "string" && selectedIds.includes(product.id)
        && "name" in product && typeof product.name === "string" && product.name.trim()) {
        return { outcome: "winner", product: { id: product.id, name: product.name } }
      }
    }
  }
  throw new Error("Unconfirmed product comparison")
}
