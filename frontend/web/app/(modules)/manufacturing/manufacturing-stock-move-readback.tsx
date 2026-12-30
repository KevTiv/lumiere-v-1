"use client"

import { manufacturingOrderState } from "@lumiere/erp-shared/state-registry"
import Link from "next/link"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useStockMoves, useUoms } from "@lumiere/query-hooks/hooks/inventory"
import type { MrpProduction } from "@lumiere/query-hooks/hooks/manufacturing"
import { useTranslation } from "@lumiere/i18n"
import type { Product, StockMove } from "@lumiere/stdb/types"
import { usePermission } from "@lumiere/ui"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { ErpDataGrid, type ErpGridColumn } from "@lumiere/ui/entity-views/erp-data-grid"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { productionPlanningState } from "./manufacturing-order"
import { ManufacturingStockPreview } from "./manufacturing-stock-preview"
import { readManufacturingStockMoves } from "./manufacturing-stock-moves"

type MoveRow = { id: string; kind: "material" | "output"; move: StockMove }

export function ManufacturingStockMoveReadback({
  order,
  organizationId,
  companyId,
  products,
}: {
  order: MrpProduction
  organizationId: bigint
  companyId: bigint
  products: readonly Product[]
}) {
  const { t } = useTranslation()
  const canOpenStock = usePermission("module:inventory", "read").allowed
  const state = manufacturingOrderState.id(order.state)
  const unconsumed = (state === "Draft" || productionPlanningState(state) === "open")
    && parseStrictU64(order.moveRawCount) === 0n && Array.isArray(order.moveRawIds) && order.moveRawIds.length === 0
  const stockMovesQuery = useStockMoves(organizationId, undefined, companyId > 0n, companyId)
  const stockMoves = moduleCollection(stockMovesQuery)
  const uoms = moduleCollection(useUoms(organizationId))
  const displayProduct = ({ move }: MoveRow) => {
    const id = parseStrictU64(move.productId)
    if (id == null) return "—"
    return products.find((product) => parseStrictU64(product.id) === id)?.name ?? `#${id}`
  }
  const displayUnit = ({ move }: MoveRow) => {
    const id = parseStrictU64(move.productUom)
    if (id == null) return "—"
    return uoms.rows.find((uom) => parseStrictU64(uom.id) === id)?.name ?? `#${id}`
  }
  const readback = stockMoves.state.status === "ready"
    ? readManufacturingStockMoves(order, stockMoves.rows, organizationId, companyId)
    : null
  const title = t("manufacturing.page.stockMoves.title", { defaultValue: "Recorded stock movements" })
  const columns: ErpGridColumn<MoveRow>[] = [
    {
      id: "move",
      header: t("manufacturing.page.stockMoves.move", { defaultValue: "Stock move" }),
      kind: "identity",
      render: ({ id, move }) => canOpenStock ? (
        <Link
          className="text-sm font-medium text-primary hover:underline"
          href={`${moduleTabHref("inventory", "stock-moves", { id })}&companyId=${companyId}`}
          data-testid={`manufacturing-recorded-move-${id}`}
        >
          {move.name || `#${id}`}
        </Link>
      ) : move.name || `#${id}`,
    },
    {
      id: "kind",
      header: t("manufacturing.page.stockMoves.kind", { defaultValue: "Movement" }),
      kind: "status",
      render: ({ kind }) => kind === "material"
        ? t("manufacturing.page.stockMoves.material", { defaultValue: "Material consumed" })
        : t("manufacturing.page.stockMoves.output", { defaultValue: "Output received" }),
    },
    {
      id: "product",
      header: t("manufacturing.manufacturingOrders.columns.productId"),
      kind: "description",
      textValue: displayProduct,
      render: displayProduct,
    },
    {
      id: "quantity",
      header: t("manufacturing.page.stockMoves.quantity", { defaultValue: "Recorded quantity" }),
      kind: "quantity",
      render: ({ move }) => move.quantityDone ?? "—",
    },
    {
      id: "unit",
      header: t("manufacturing.page.stockMoves.unit", { defaultValue: "Unit" }),
      render: displayUnit,
    },
  ]
  return (
    <div className="min-w-0 space-y-4">
      {unconsumed && (
        <ManufacturingStockPreview
          key={String(order.id)}
          order={order}
          organizationId={organizationId}
          companyId={companyId}
          products={products}
          units={uoms.rows}
          canOpenStock={canOpenStock}
        />
      )}
      <section className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="manufacturing-recorded-stock-moves">
        <h2 className="font-semibold">{title}</h2>
        <ModuleDataNotice state={stockMoves.state} />
        {stockMoves.state.status === "loading" && <Skeleton className="h-24 w-full" aria-label={title} />}
        {readback?.status === "unavailable" && (
          <ModuleDataNotice state={{
            status: "error",
            message: t("manufacturing.page.stockMoves.unavailable", { defaultValue: "Some recorded movements could not be verified for this order." }),
            onRetry: () => { void stockMovesQuery.refetch() },
          }} />
        )}
        {readback?.status === "ready" && (
          <ErpDataGrid
            rows={readback.rows}
            columns={columns}
            viewportLabel={title}
            getRowId={(row) => row.id}
            emptyState={
              <p className="text-sm text-muted-foreground">
                {t("manufacturing.page.stockMoves.empty", { defaultValue: "No material or output stock movements have been recorded for this order." })}
              </p>
            }
          />
        )}
      </section>
    </div>
  )
}
