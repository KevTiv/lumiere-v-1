"use client"

import { useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { SHOP_SALES_MODEL } from "@lumiere/ui/lib/stored-dashboard-drill-target"
import type {
  StoredDashboardDataSources,
  StoredDashboardSourceStates,
} from "@lumiere/ui/lib/stored-dashboard-resolver"

const empty = { shop: "", productKey: "" }

/** Choices and predicates stay scoped to the current authorized fetch. Persisted
 * widget filters narrow this selection further in the common resolver. */
export function useShopSalesFilters(
  scope: string,
  data: StoredDashboardDataSources,
  states: StoredDashboardSourceStates,
  allowed: boolean,
) {
  const { t } = useTranslation()
  const [selection, setSelection] = useState({ scope, ...empty })
  const rows =
    allowed && states[SHOP_SALES_MODEL]?.status === "ready" ? data[SHOP_SALES_MODEL] : undefined
  const choices = useMemo(() => {
    const shops = new Set<string>()
    const products = new Map<string, string>()
    for (const row of rows ?? []) {
      if (typeof row.shop === "string") shops.add(row.shop)
      if (typeof row.productKey === "string" && typeof row.product === "string")
        products.set(row.productKey, row.product)
    }
    return {
      shops: [...shops].sort(),
      products: [...products].sort((a, b) => a[1].localeCompare(b[1])),
    }
  }, [rows])
  const filters = useMemo(() => {
    if (!rows || selection.scope !== scope || (!selection.shop && !selection.productKey))
      return undefined
    return { shop: selection.shop, productKey: selection.productKey }
  }, [rows, scope, selection])
  const { shop, productKey } = filters ?? empty
  const controls = rows?.length ? (
    <fieldset
      className="flex flex-wrap items-end gap-3 rounded-lg border p-3 text-sm"
      data-testid="shop-sales-filters"
    >
      <legend className="px-1 font-medium">{t("reports.placement.filters")}</legend>
      <label className="grid min-w-0 flex-1 gap-1">
        {t("reports.placement.shop")}
        <select
          className="h-9 min-w-32 rounded-md border bg-background px-2"
          value={shop}
          onChange={(event) => setSelection({ scope, shop: event.target.value, productKey })}
        >
          <option value="">{t("reports.placement.allShops")}</option>
          {shop && !choices.shops.includes(shop) && (
            <option value={shop}>{t("reports.placement.unavailable")}</option>
          )}
          {choices.shops.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <label className="grid min-w-0 flex-1 gap-1">
        {t("reports.placement.product")}
        <select
          className="h-9 min-w-32 rounded-md border bg-background px-2"
          value={productKey}
          onChange={(event) => setSelection({ scope, shop, productKey: event.target.value })}
        >
          <option value="">{t("reports.placement.allProducts")}</option>
          {productKey && !choices.products.some(([id]) => id === productKey) && (
            <option value={productKey}>{t("reports.placement.unavailable")}</option>
          )}
          {choices.products.map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={!filters}
        onClick={() => setSelection({ scope, ...empty })}
      >
        {t("reports.placement.reset")}
      </Button>
      <p className="basis-full text-xs text-muted-foreground">
        {t("reports.placement.filtersNote")}
      </p>
    </fieldset>
  ) : null
  return { controls, filters }
}
