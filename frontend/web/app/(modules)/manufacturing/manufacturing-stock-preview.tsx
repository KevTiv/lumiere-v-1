"use client"

import Link from "next/link"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { apiFetch, rqBigIntKey } from "@lumiere/query-hooks/http"
import { Button } from "@lumiere/ui/components/button"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@lumiere/ui/components/table"
import { moduleQueryState, mergeModuleStates } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useCheckMoAvailability, type MrpProduction } from "@lumiere/query-hooks/hooks/manufacturing"
import { usePermission } from "@lumiere/ui/lib/rbac-context"
import { productionPlanningState } from "./manufacturing-order"
import type { Product, Uom } from "@lumiere/stdb/types"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { fetchStoredDashboardResource } from "@/hooks/stored-dashboard-resource"
import { materialStockPreview } from "./manufacturing-material-stock"

type Scope = { organizationId: bigint; companyId: bigint }

/** Require complete cursor reads. A later page could contain a second matching stock record. */
function useStockSource(
  resource: "mrp-boms" | "mrp-bom-lines" | "stock-quants",
  { organizationId, companyId, enabled }: Scope & { enabled: boolean },
) {
  const { identity } = useErpSession()
  return useQuery({
    queryKey: [resource, rqBigIntKey(organizationId), "material-stock", identity, String(companyId)],
    queryFn: async ({ signal }) => {
      const result = await fetchStoredDashboardResource(apiFetch, resource, {
        companyId: String(companyId),
        signal,
      })
      return result.complete ? result.rows : null
    },
    enabled,
    retry: false,
  })
}

export function ManufacturingStockPreview({
  order,
  organizationId,
  companyId,
  products,
  units,
  canOpenStock,
}: Scope & {
  order: MrpProduction
  products: readonly Product[]
  units: readonly Uom[]
  canOpenStock: boolean
}) {
  const { t, i18n } = useTranslation()
  const reserve = useCheckMoAvailability(organizationId, companyId)
  const canWriteOrder = usePermission("mrp_production", "write").allowed
  const canReserveStock = usePermission("stock_quant", "write").allowed
  const held = order.reservationState === "reserved"
  const scope = { organizationId, companyId, enabled: !held && Boolean(parseStrictU64(order.bomId)) }
  const eligible = scope.enabled && order.reservationState === "none" && canWriteOrder && canReserveStock &&
    productionPlanningState(order.state) === "open" &&
    parseStrictU64(order.companyId) === companyId && parseStrictU64(order.organizationId) === organizationId
  const boms = useStockSource("mrp-boms", scope)
  const lines = useStockSource("mrp-bom-lines", scope)
  const quants = useStockSource("stock-quants", scope)
  const queries = [boms, lines, quants]
  const state = mergeModuleStates(
    queries.map((query) => moduleQueryState({ ...query, data: query.data ?? undefined })),
  )
  const refreshing = queries.some((query) => query.isFetching)
  const preview =
    scope.enabled && !refreshing && state.status === "ready" && boms.data && lines.data && quants.data
      ? materialStockPreview(
          order,
          { boms: boms.data, lines: lines.data, quants: quants.data, products },
          organizationId,
          companyId,
        )
      : null
  const format = new Intl.NumberFormat(formattingLocale(i18n.language), { maximumSignificantDigits: 17 })
  const unitNames = new Map(
    units
      .filter((unit) => String(unit.organizationId) === String(organizationId))
      .map((unit) => [String(unit.id), unit.symbol || unit.name]),
  )
  const title = t("manufacturing.page.materialStock.title")
  if (held) {
    return (
      <section className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="manufacturing-material-stock">
        <h2 className="font-semibold">{title}</h2>
        <p role="status" className="text-sm text-success">{t("manufacturing.page.materialStock.reserved")}</p>
      </section>
    )
  }
  const refresh = () => {
    for (const query of queries) void query.refetch()
  }
  return (
    <section className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="manufacturing-material-stock">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {eligible && (
          <Button size="sm" disabled={reserve.isPending} onClick={() => reserve.mutate(order.id)}>
            {t("manufacturing.page.materialStock.reserve")}
          </Button>
        )}
        {scope.enabled && state.status === "ready" && (
          <Button size="sm" variant="outline" disabled={refreshing} onClick={refresh}>
            {t("common.refresh")}
          </Button>
        )}
      </div>
      {reserve.error && <p role="alert" className="text-sm text-destructive">{reserve.error.message}</p>}
      {reserve.isSuccess && (
        <p role="status" className="text-sm text-muted-foreground">{t("manufacturing.page.materialStock.recheck")}</p>
      )}
      <ModuleDataNotice state={state} />
      {(state.status === "loading" || refreshing) && <Skeleton className="h-20 w-full" aria-label={title} />}
      {state.status === "ready" &&
        !refreshing &&
        (!preview ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("manufacturing.page.materialStock.unavailable")}
          </p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {t("manufacturing.page.materialStock.hint", { id: String(order.locationSrcId) })}
            </p>
            <Table viewportLabel={title}>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("manufacturing.manufacturingOrders.columns.productId")}</TableHead>
                  <TableHead>{t("manufacturing.page.stockMoves.unit")}</TableHead>
                  <TableHead className="text-right">
                    {t("manufacturing.page.materialStock.required")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("manufacturing.page.materialStock.available")}
                  </TableHead>
                  <TableHead className="text-right">
                    {t("manufacturing.page.materialStock.shortage")}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {preview.map(({ productId, product, uomId, required, stock }) => (
                  <TableRow key={productId} data-testid={`manufacturing-component-${productId}`}>
                    <TableCell>
                      {stock && canOpenStock ? (
                        <Link
                          className="font-medium text-primary hover:underline"
                          href={`${moduleTabHref("inventory", "stock", { id: stock.id })}&companyId=${companyId}`}
                        >
                          {product}
                        </Link>
                      ) : (
                        product
                      )}
                    </TableCell>
                    <TableCell>{unitNames.get(uomId) || `#${uomId}`}</TableCell>
                    <TableCell className="text-right tabular-nums">{format.format(required)}</TableCell>
                    {stock ? (
                      <>
                        <TableCell className="text-right tabular-nums">
                          {format.format(stock.available)}
                        </TableCell>
                        <TableCell
                          className={`text-right tabular-nums ${stock.shortage > 0 ? "font-medium text-destructive" : ""}`}
                        >
                          {format.format(stock.shortage)}
                        </TableCell>
                      </>
                    ) : (
                      <TableCell colSpan={2} className="text-right text-muted-foreground">
                        {t("manufacturing.page.materialStock.unknown")}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </>
        ))}
    </section>
  )
}
