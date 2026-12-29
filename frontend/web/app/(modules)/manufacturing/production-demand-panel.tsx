"use client"

import dynamic from "next/dynamic"
import Link from "next/link"
import { useMemo, useState } from "react"
import { moduleTabHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { usePermission, useRBAC } from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { OrderLinks } from "./production-order-links"
import { ErpDataGrid } from "@lumiere/ui/entity-views/erp-data-grid"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope,
} from "../inventory/use-availability-source"
import { productionDemand } from "./manufacturing-material-stock"

const StockAvailabilityPanel = dynamic(() =>
  import("../inventory/stock-availability-panel").then((module) => module.StockAvailabilityPanel),
)

export function ProductionDemandPanel({ scope }: { scope: AvailabilityScope }) {
  const { t, i18n } = useTranslation()
  const canOpenStock = usePermission("module:inventory", "read").allowed
  const { permissionsReady, checkPermission } = useRBAC()
  const canCompare =
    canOpenStock &&
    permissionsReady &&
    ["product", "uom", "stock_quant", "stock_move", "stock_picking", "stock_location", "warehouse"].every(
      (resource) => checkPermission(resource, "read").allowed,
    )
  const [selectedStock, setSelectedStock] = useState<string>()
  const orders = useAvailabilitySource("mrp-productions", scope)
  const boms = useAvailabilitySource("mrp-boms", scope)
  const lines = useAvailabilitySource("mrp-bom-lines", scope)
  const products = useAvailabilitySource("products", scope)
  const quants = useAvailabilitySource("stock-quants", scope)
  const units = useAvailabilitySource("uoms", scope)
  const queries = [orders, boms, lines, products, quants, units]
  const { organizationId, companyId } = scope
  const state = availabilitySourceState(queries)
  const demand = useMemo(
    () =>
      state.status === "ready" && orders.data && boms.data && lines.data && quants.data && products.data
        ? productionDemand(
            orders.data.rows,
            {
              boms: boms.data.rows,
              lines: lines.data.rows,
              quants: quants.data.rows,
              products: products.data.rows,
            },
            organizationId,
            companyId,
          )
        : null,
    [state.status, orders.data, boms.data, lines.data, quants.data, products.data, organizationId, companyId],
  )
  const selected =
    canCompare && demand?.rows.find(({ stock }) => stock && stock.id === selectedStock && stock.shortage > 0)
  const unitNames = useMemo(
    () =>
      new Map(
        units.data?.rows.flatMap((unit) => {
          const label = unit.symbol || unit.name
          return parseStrictU64(unit.organizationId) === organizationId && typeof label === "string"
            ? [[String(unit.id), label] as const]
            : []
        }),
      ),
    [units.data, organizationId],
  )
  const locale = formattingLocale(i18n.language)
  const format = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 })
  const title = t("operationalWorkspaces.p2.manufacturing.title", { defaultValue: "Shared material demand" })
  const unknown = t("manufacturing.page.materialStock.unknown")
  return (
    <section
      className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm"
      aria-label={title}
      aria-busy={state.status === "loading"}
      data-testid="manufacturing-material-demand"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {state.status === "ready" && (
          <Button
            size="sm"
            variant="outline"
            type="button"
            onClick={() =>
              queries.forEach((query) => {
                void query.refetch()
              })
            }
          >
            {t("common.refresh")}
          </Button>
        )}
      </div>
      {state.status !== "ready" ? (
        state.status === "loading" ? (
          <Skeleton className="h-20 w-full" aria-label={title} />
        ) : (
          <ModuleDataNotice state={state} />
        )
      ) : !demand ? (
        <p role="status">{t("manufacturing.page.materialStock.unavailable")}</p>
      ) : (
        <>
          <p className="text-muted-foreground">
            {t("operationalWorkspaces.p2.manufacturing.scope", {
              defaultValue:
                "Open orders before consumption, grouped by source. Each component balance is counted once.",
            })}
            {" · "}
            {new Date(Math.min(...queries.map((query) => query.dataUpdatedAt))).toLocaleString(locale)}
          </p>
          {demand.unverified.length > 0 && (
            <div className="space-y-1 rounded-md bg-muted p-2" role="status">
              {t("operationalWorkspaces.p2.manufacturing.review", {
                defaultValue:
                  "Excluded from totals. Check the bill of materials, units, tracking and movements on these orders.",
              })}
              <OrderLinks tab="materials" ids={demand.unverified} />
            </div>
          )}
          {demand.rows.length > 0 ? (
            <ErpDataGrid
              rows={demand.rows}
              getRowId={({ productId, locationId, uomId }) => `${locationId}:${productId}:${uomId}`}
              viewportLabel={title}
              pagination
              columns={[
                {
                  id: "component",
                  header: t("manufacturing.manufacturingOrders.columns.productId"),
                  kind: "identity",
                  render: ({ product, stock }) =>
                    stock && canOpenStock ? (
                      <Link
                        className="font-medium text-primary hover:underline"
                        prefetch={false}
                        href={`${moduleTabHref("inventory", "stock", { id: stock.id })}&companyId=${companyId}`}
                      >
                        {product}
                      </Link>
                    ) : (
                      product
                    ),
                },
                {
                  id: "source",
                  header: t("operationalWorkspaces.p2.manufacturing.source", {
                    defaultValue: "Source location",
                  }),
                  render: ({ locationId }) => `#${locationId}`,
                },
                {
                  id: "unit",
                  header: t("manufacturing.page.stockMoves.unit"),
                  render: ({ uomId }) => unitNames.get(uomId) || `#${uomId}`,
                },
                {
                  id: "required",
                  header: t("manufacturing.page.materialStock.required"),
                  kind: "quantity",
                  render: ({ required }) => format.format(required),
                },
                {
                  id: "available",
                  header: t("manufacturing.page.materialStock.available"),
                  kind: "quantity",
                  render: ({ stock }) => (stock ? format.format(stock.available) : unknown),
                },
                {
                  id: "shortage",
                  header: t("manufacturing.page.materialStock.shortage"),
                  kind: "quantity",
                  render: ({ stock }) =>
                    stock ? (
                      <span className={stock.shortage > 0 ? "font-semibold text-destructive" : ""}>
                        {format.format(stock.shortage)}
                      </span>
                    ) : (
                      unknown
                    ),
                },
                {
                  id: "orders",
                  header: t("operationalWorkspaces.p2.manufacturing.orders", {
                    defaultValue: "Affected orders",
                  }),
                  render: ({ orderIds, stock }) => (
                    <div className="space-y-1">
                      <OrderLinks tab="materials" ids={orderIds} />
                      {canCompare && stock && stock.shortage > 0 && (
                        <Button
                          size="sm"
                          variant="outline"
                          type="button"
                          aria-expanded={selectedStock === stock.id}
                          onClick={() => setSelectedStock(selectedStock === stock.id ? undefined : stock.id)}
                        >
                          {t("operationalWorkspaces.reviewDraft.materials")}
                        </Button>
                      )}
                    </div>
                  ),
                },
              ]}
            />
          ) : (
            !demand.unverified.length && (
              <p role="status">
                {t("operationalWorkspaces.p2.manufacturing.empty", {
                  defaultValue: "No open orders awaiting material consumption.",
                })}
              </p>
            )
          )}
          {selected && selected.stock && (
            <div className="space-y-2">
              <p>{t("operationalWorkspaces.reviewDraft.materialsHint")}</p>
              <OrderLinks tab="materials" ids={selected.orderIds} />
              <StockAvailabilityPanel
                key={`${organizationId}/${companyId}/${selected.stock.id}/${selected.required}`}
                scope={scope}
                focus={{ kind: "stock", id: selected.stock.id }}
                componentDemand={selected}
              />
            </div>
          )}
        </>
      )}
    </section>
  )
}
