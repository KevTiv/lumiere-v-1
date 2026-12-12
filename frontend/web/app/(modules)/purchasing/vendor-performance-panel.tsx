"use client"

import { useId, useMemo, useState } from "react"
import { purchaseOrderRecordPageHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { NewTabLink } from "../../../components/new-tab-link"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope,
} from "../inventory/use-availability-source"
import { vendorPerformance, type PurchaseItem, type SourceLine } from "./vendor-performance"

type Labels = ReadonlyMap<string, string>
interface Props {
  scope: AvailabilityScope
  vendors: Labels
  products: Labels
  units: Labels
  currencies: Labels
}

export function VendorPerformancePanel({ scope, vendors, products, units, currencies }: Props) {
  const { t, i18n } = useTranslation()
  const { permissionsReady, checkPermission } = useRBAC()
  const pickerId = useId()
  const [selected, setSelected] = useState("")
  const orders = useAvailabilitySource("purchase-orders", scope)
  const lines = useAvailabilitySource("purchase-order-lines", scope)
  const state = availabilitySourceState([orders, lines])
  const canReadStock =
    permissionsReady === true &&
    ["module:inventory", "stock_move", "stock_picking"].every(
      (resource) => checkPermission(resource, "read").allowed,
    )
  const fetchReceipts = canReadStock && state.status === "ready" && !!lines.data?.rows.length
  const pickings = useAvailabilitySource("stock-pickings", scope, fetchReceipts)
  const moves = useAvailabilitySource("stock-moves", scope, fetchReceipts)
  const stockState = availabilitySourceState([moves, pickings])
  const verifiedStock = fetchReceipts && stockState.status === "ready"
  const performance = useMemo(
    () =>
      state.status === "ready" && orders.data && lines.data
        ? vendorPerformance({
            ...scope,
            orders: orders.data.rows,
            lines: lines.data.rows,
            receipts:
              verifiedStock && moves.data && pickings.data
                ? { moves: moves.data.rows, pickings: pickings.data.rows }
                : undefined,
          })
        : [],
    [scope, state.status, orders.data, lines.data, verifiedStock, pickings.data, moves.data],
  )
  const options = useMemo(
    () =>
      performance
        .map(({ vendorId }) => ({
          value: vendorId,
          label: vendors.get(vendorId) ?? t("operationalWorkspaces.purchasing.vendor") + " #" + vendorId,
        }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [performance, vendors, t],
  )
  const vendor = performance.find((row) => row.vendorId === (selected || options[0]?.value))
  const prices = usePagedRows(vendor?.changes ?? [], vendor?.vendorId, 5)
  const deliveries = usePagedRows(vendor?.deliveries ?? [], vendor?.vendorId, 5)
  if (state.status === "loading") return <Skeleton className="h-36 w-full" />
  if (state.status !== "ready") return <ModuleDataNotice state={state} />
  if (!options.length) return <p role="status">{t("operationalWorkspaces.purchasing.empty")}</p>

  const locale = formattingLocale(i18n.language)
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" })
  const formatDate = (day: string) => date.format(new Date(day))
  const amount = new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 6 })
  const delta = new Intl.NumberFormat(locale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 6,
    signDisplay: "exceptZero",
  })
  const item = ({ productId, unitId, variantId }: PurchaseItem) =>
    [
      products.get(productId) ?? t("operationalWorkspaces.purchasing.item", { id: productId }),
      variantId && t("operationalWorkspaces.purchasing.variant", { id: variantId }),
      units.get(unitId) ?? t("operationalWorkspaces.purchasing.unit", { id: unitId }),
    ]
      .filter(Boolean)
      .join(" · ")
  const source = ({ orderId, lineId, orderName }: SourceLine) => (
    <NewTabLink key={lineId} href={purchaseOrderRecordPageHref(orderId) + "?tab=lines"}>
      {t("operationalWorkspaces.purchasing.orderLine", { order: orderName, line: lineId })}
    </NewTabLink>
  )

  return (
    <div className="min-w-0 space-y-4 text-sm wrap-anywhere" data-testid="purchasing-vendor-performance">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 max-w-md flex-auto space-y-1">
          <label htmlFor={pickerId}>{t("operationalWorkspaces.purchasing.vendor")}</label>
          <RecordPicker
            id={pickerId}
            options={options}
            value={vendor?.vendorId ?? ""}
            onChange={setSelected}
            searchPlaceholder={t("operationalWorkspaces.availability.search")}
            emptyText={t("operationalWorkspaces.availability.noMatches")}
            placeholder={t("operationalWorkspaces.purchasing.choose")}
          />
        </div>
        <p className="pb-2 text-muted-foreground">{t("operationalWorkspaces.purchasing.scope")}</p>
      </div>
      {vendor && (
        <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,21rem),1fr))] gap-6">
          <section className="min-w-0 space-y-2">
            <h3 className="text-base font-semibold">{t("operationalWorkspaces.purchasing.prices")}</h3>
            <p className="text-muted-foreground">{t("operationalWorkspaces.purchasing.pricesHint")}</p>
            {!prices.total && <p>{t("operationalWorkspaces.purchasing.noPrices")}</p>}
            <ul className="divide-y">
              {prices.pageRows.map((change) => (
                <li
                  key={[change.productId, change.variantId, change.currencyId, change.unitId].join("/")}
                  className="space-y-1 py-3"
                >
                  <div className="flex flex-wrap justify-between gap-2 font-medium">
                    <span>
                      {item(change)} ·{" "}
                      {currencies.get(change.currencyId) ??
                        t("operationalWorkspaces.purchasing.currency", { id: change.currencyId })}
                    </span>
                    <span className="tabular-nums">
                      {t("operationalWorkspaces.purchasing.delta", {
                        amount: delta.format(change.difference),
                      })}
                    </span>
                  </div>
                  {[change.previous, change.current].map((point) => (
                    <div className="flex flex-wrap items-center gap-x-3" key={point.day}>
                      <time dateTime={point.day}>{formatDate(point.day)}</time>
                      <span className="tabular-nums">{amount.format(point.price)}</span>
                      {point.sources.map(source)}
                    </div>
                  ))}
                </li>
              ))}
            </ul>
            <TablePager {...prices} />
          </section>
          {canReadStock && (
            <section className="min-w-0 space-y-2">
              <h3 className="text-base font-semibold">{t("operationalWorkspaces.purchasing.delivery")}</h3>
              {stockState.status === "loading" ? (
                <Skeleton className="h-24 w-full" />
              ) : stockState.status !== "ready" ? (
                <ModuleDataNotice state={stockState} />
              ) : deliveries.total === 0 ? (
                <p>{t("operationalWorkspaces.purchasing.noReceipts")}</p>
              ) : (
                <>
                  <p className="text-muted-foreground">{t("operationalWorkspaces.purchasing.explain")}</p>
                  <p className="font-medium tabular-nums">
                    {t("operationalWorkspaces.purchasing.counts", {
                      onTime: vendor.deliveries.filter((delivery) => delivery.onTime).length,
                      eligible: deliveries.total,
                      total: vendor.lineCount,
                    })}
                  </p>
                  <ul className="divide-y">
                    {deliveries.pageRows.map((delivery) => (
                      <li key={delivery.lineId} className="space-y-1 py-3">
                        <div className="flex flex-wrap justify-between gap-2 font-medium">
                          <span>{item(delivery)}</span>
                          {delivery.onTime
                            ? t("operationalWorkspaces.purchasing.onTime")
                            : t("operationalWorkspaces.purchasing.late")}
                        </div>
                        <p>
                          {t("operationalWorkspaces.purchasing.timing", {
                            planned: formatDate(delivery.planned),
                            received: formatDate(delivery.received),
                          })}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-3">
                          {source(delivery)}
                          {delivery.receipts.map((receipt) => (
                            <NewTabLink
                              key={receipt.id}
                              href={stockTransferRecordPageHref(receipt.id, "operations")}
                            >
                              {t("operationalWorkspaces.purchasing.receipt", {
                                name: receipt.name,
                                day: formatDate(receipt.day),
                              })}
                            </NewTabLink>
                          ))}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <TablePager {...deliveries} />
                </>
              )}
            </section>
          )}
        </div>
      )}
    </div>
  )
}
