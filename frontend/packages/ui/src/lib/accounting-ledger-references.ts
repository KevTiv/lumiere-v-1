import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import type { RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { getRowField, unwrapEntityValue } from "./entity-row-values"

function text(value: unknown): string | undefined {
  const raw = unwrapEntityValue(value)
  return typeof raw === "string" ? raw.trim() || undefined : undefined
}

/** An external reference has its own field, independent of the entry number. */
export function ledgerReference(
  reference: unknown,
  legacyReference?: unknown,
): string | undefined {
  return text(reference) ?? text(legacyReference)
}

/** Use the exact authorized product catalog row; duplicate IDs are ambiguous. */
export function ledgerProductSkus(
  products: readonly RowValueMap[],
  organizationId: bigint,
): ReadonlyMap<string, string> {
  const skus = new Map<string, string>()
  const seen = new Set<string>()
  for (const product of products) {
    const id = parseStrictU64(product.id)?.toString()
    if (
      !id ||
      id === "0" ||
      parseStrictU64(getRowField(product, "organizationId")) !== organizationId
    )
      continue
    const sku = text(getRowField(product, "defaultCode"))
    if (seen.has(id)) skus.delete(id)
    else if (sku && !/^HIST-/i.test(sku)) skus.set(id, sku)
    seen.add(id)
  }
  return skus
}

/** Resolve only a product explicitly saved on this line. */
export function ledgerProductSku(
  productId: unknown,
  skus?: ReadonlyMap<string, string>,
) {
  const id = parseStrictU64(productId)?.toString()
  if (!id) return undefined
  const sku = skus?.get(id)
  return sku
    ? { sku, href: moduleTabHref("products", "products", { id }) }
    : undefined
}
