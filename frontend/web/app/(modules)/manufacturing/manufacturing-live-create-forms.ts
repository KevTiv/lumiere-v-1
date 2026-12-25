import { optionalBigIntU64 } from "@lumiere/erp-shared/form-coercion"
import type { FormConfig, ModuleTab } from "@lumiere/ui"

type ManufacturingCreateForms = {
  orders: FormConfig
  boms: FormConfig
  workcenters: FormConfig
}

/** Keep selector options loaded at runtime when decorating manufacturing tabs. */
export function withManufacturingLiveCreateForm(tab: ModuleTab, forms: ManufacturingCreateForms): ModuleTab {
  if (tab.id === "orders") return { ...tab, createForm: forms.orders }
  if (tab.id === "boms") return { ...tab, createForm: forms.boms }
  if (tab.id === "workcenters") return { ...tab, createForm: forms.workcenters }
  return tab
}

type BomProduct = { id: string | number | bigint; name: string; uomId?: unknown }

/** Every row with a duplicate ID is ambiguous, including those without a usable unit. */
export function bomComponentOptions(products: readonly BomProduct[]) {
  const unique = new Map<string, BomProduct | null>()
  for (const product of products) {
    const id = String(product.id)
    unique.set(id, unique.has(id) ? null : product)
  }

  const options = []
  for (const [id, product] of unique) {
    if (!product) continue
    const uomId = optionalBigIntU64(product.uomId)
    if (uomId) options.push({ id, label: String(product.name), uomId: String(uomId) })
  }
  return options
}
