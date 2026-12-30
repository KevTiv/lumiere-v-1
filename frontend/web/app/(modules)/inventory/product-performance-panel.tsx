"use client"

import { useId, useMemo, useState } from "react"
import { resolveHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { saleOrderRecordPageHref } from "@lumiere/erp-shared/record-links"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { Button } from "@lumiere/ui/components/button"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { NewTabLink } from "../../../components/new-tab-link"
import { useOperationalDay } from "../../../components/operational-followups"
import { productPerformance } from "./product-performance"
import { catalogueLabels } from "./stock-availability-selection"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope,
} from "./use-availability-source"

export function ProductPerformancePanel({
  scope,
  productId,
}: {
  scope: AvailabilityScope
  productId?: string
}) {
  const { t } = useTranslation()
  const id = useId()
  const [picked, setPicked] = useState("")
  const products = useAvailabilitySource("products", scope)
  const options = useMemo(
    () =>
      Array.from(catalogueLabels(products.data?.rows ?? [], scope, "product"), ([value, label]) => ({
        value,
        label,
      })),
    [products.data, scope],
  )
  const product = options.find((item) => item.value === (productId ?? picked))
  const state = availabilitySourceState([products])
  const title = t("operationalWorkspaces.availability.salesTitle", { defaultValue: "Sales history" })
  return (
    <section
      className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm [overflow-wrap:anywhere]"
      aria-label={title}
    >
      <h3 className={workspaceStyles.sectionTitle}>{title}</h3>
      {state.status === "loading" ? (
        <Skeleton className="h-16 w-full" aria-label={t("common.loading")} />
      ) : state.status !== "ready" ? (
        <ModuleDataNotice state={state} />
      ) : !options.length || (productId !== undefined && !product) ? (
        <p role="status">
          {t("operationalWorkspaces.availability.noProduct", {
            defaultValue: "No matching product in this catalogue.",
          })}
        </p>
      ) : (
        <>
          <label htmlFor={id}>
            {t("operationalWorkspaces.availability.product", { defaultValue: "Product" })}
          </label>
          <RecordPicker
            id={id}
            disabled={productId !== undefined}
            value={product?.value ?? ""}
            options={options}
            onChange={setPicked}
            placeholder={t("operationalWorkspaces.availability.chooseProduct", {
              defaultValue: "Choose product",
            })}
            searchPlaceholder={t("operationalWorkspaces.availability.search", { defaultValue: "Search…" })}
            emptyText={t("operationalWorkspaces.availability.noMatches", { defaultValue: "No matches" })}
          />
          {product && <SalesHistory scope={scope} productId={product.value} />}
        </>
      )}
    </section>
  )
}

function SalesHistory({ scope, productId }: { scope: AvailabilityScope; productId: string }) {
  const { t, i18n } = useTranslation()
  const today = useOperationalDay()
  const [period, setPeriod] = useState<"30d" | "90d" | "all">("90d")
  const orders = useAvailabilitySource("sale-orders", scope)
  const lines = useAvailabilitySource("sale-order-lines", scope)
  const units = useAvailabilitySource("uoms", scope)
  const currencies = useCurrencies()
  const sources = [orders, lines, units]
  const state = availabilitySourceState(sources)
  const history = useMemo(
    () =>
      state.status === "ready" && orders.data && lines.data
        ? productPerformance(
            scope,
            productId,
            orders.data.rows,
            lines.data.rows,
            resolveHistoryPeriod(period, { now: new Date(today), timeZone: "UTC" }),
          )
        : null,
    [scope, productId, orders.data, lines.data, period, today, state.status],
  )
  const reset = productId + period
  const sales = usePagedRows(history?.dated ?? [], reset, 5)
  const totals = usePagedRows(history?.totals ?? [], reset, 5)
  const unitLabels = useMemo(
    () => catalogueLabels(units.data?.rows ?? [], scope, "unit"),
    [units.data, scope],
  )
  const codes = useMemo(
    () => currencyCodeMap(currencies.isSuccess ? currencies.data : []),
    [currencies.data, currencies.isSuccess],
  )
  if (state.status === "loading") return <Skeleton className="h-16 w-full" aria-label={t("common.loading")} />
  if (state.status !== "ready" || !history) return <ModuleDataNotice state={state} />
  const format = new Intl.NumberFormat(formattingLocale(i18n.language), { maximumSignificantDigits: 12 })
  const measure = (row: (typeof history.totals)[number]) => {
    const currency =
      codes.get(row.currencyId) ??
      t("operationalWorkspaces.availability.currency", {
        defaultValue: "Currency #{{id}}",
        id: row.currencyId,
      })
    const unit =
      unitLabels.get(row.uomId) ??
      t("operationalWorkspaces.availability.unit", { defaultValue: "Unit #{{id}}", id: row.uomId })
    const variant = row.variantId
      ? t("operationalWorkspaces.availability.variant", { defaultValue: "Variant" }) +
        " #" +
        row.variantId +
        " · "
      : ""
    return (
      <span className="tabular-nums">
        {variant}
        {format.format(row.quantity)} {unit} · {format.format(row.subtotal / row.quantity)} {currency}/{unit}
      </span>
    )
  }
  const intervals = [
    ["30d", t("operationalWorkspaces.availability.month", { defaultValue: "30 days" })],
    ["90d", t("operationalWorkspaces.availability.quarter", { defaultValue: "90 days" })],
    ["all", t("operationalWorkspaces.availability.all", { defaultValue: "All dates" })],
  ] as const
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {intervals.map(([value, label]) => (
          <Button
            type="button"
            key={value}
            size="sm"
            aria-pressed={period === value}
            onClick={() => setPeriod(value)}
            variant={period === value ? "default" : "outline"}
          >
            {label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() =>
            sources.forEach((source) => {
              void source.refetch()
            })
          }
        >
          {t("operationalWorkspaces.availability.refresh", { defaultValue: "Refresh" })}
        </Button>
      </div>
      <p className={workspaceStyles.sectionDescription}>
        {t("operationalWorkspaces.availability.dated", {
          defaultValue: "Confirmed orders by order date · Read at {{time}} UTC",
          time: new Date(Math.min(...sources.map((source) => source.dataUpdatedAt)))
            .toISOString()
            .slice(0, 16)
            .replace("T", " "),
        })}
      </p>
      {history.partial ? (
        <p role="status">
          {t("operationalWorkspaces.availability.salesPartial", {
            defaultValue:
              "Some lines could not be verified. Only verified lines are shown. Totals are unavailable.",
          })}
        </p>
      ) : !sales.total ? (
        <p role="status">
          {t("operationalWorkspaces.availability.noSales", {
            defaultValue: "No confirmed sales in this period.",
          })}
        </p>
      ) : (
        <div className="space-y-1 rounded-(--panel-radius) bg-muted/50 p-(--panel-padding)">
          <h4 className="font-semibold">
            {t("operationalWorkspaces.availability.salesTotal", {
              defaultValue: "Ordered volume and weighted average net unit price",
            })}
          </h4>
          {totals.pageRows.map((total) => (
            <p key={[total.currencyId, total.uomId, total.variantId].join("/")}>{measure(total)}</p>
          ))}
          <TablePager {...totals} />
        </div>
      )}
      {sales.total > 0 && (
        <>
          <div className="divide-y">
            {sales.pageRows.map((line) => (
              <div
                key={line.id}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1"
              >
                <NewTabLink href={saleOrderRecordPageHref(line.orderId)}>
                  {line.date} · {line.reference} ·{" "}
                  {t("operationalWorkspaces.availability.line", {
                    defaultValue: "Line #{{id}}",
                    id: line.id,
                  })}
                </NewTabLink>
                {measure(line)}
              </div>
            ))}
            <TablePager {...sales} />
          </div>
          <p className={workspaceStyles.sectionDescription}>
            {t("operationalWorkspaces.availability.margin", {
              defaultValue:
                "Prices exclude tax and include discounts. Margin requires a verified historical unit cost and currency.",
            })}
          </p>
        </>
      )}
    </>
  )
}
