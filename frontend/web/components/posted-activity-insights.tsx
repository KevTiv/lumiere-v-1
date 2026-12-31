"use client"

import { useMemo, type ReactNode } from "react"
import Link from "next/link"
import { ArrowUpRight } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { useAccountAccounts, useAccountAnalyticAccounts, useAccountMoveLines, useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { Button } from "@lumiere/ui/components/button"
import type { AreaChartWidget, BarChartWidget } from "@lumiere/ui/lib/dashboard-types"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { DashboardWidgetRenderer } from "../../packages/ui/src/pages/dashboard-widget-renderer"
import { useHistoryPeriod } from "../lib/use-history-period"
import { buildPostedActivity, type PostedActivityTotals } from "../lib/posted-activity-model"

interface PostedActivityInsightsProps {
  organizationId: number
  companyId: number | bigint
  /** Sales shows income only; costs belong to Accounting and Overview. */
  salesOnly?: boolean
}

/** Posted ledger sales and costs, which include history imported as journal entries. */
export function PostedActivityInsights({ organizationId, companyId, salesOnly = false }: PostedActivityInsightsProps) {
  const { t } = useTranslation()
  const [period, , invalidPeriod] = useHistoryPeriod()
  const orgId = BigInt(organizationId)
  const moves = moduleCollection(useAccountMoves(orgId))
  const lines = moduleCollection(useAccountMoveLines(orgId))
  const accounts = moduleCollection(useAccountAccounts(orgId))
  const shops = moduleCollection(useAccountAnalyticAccounts(orgId))
  const currencies = useCurrencies()
  const state = mergeModuleStates([moves.state, lines.state, accounts.state])
  const model = useMemo(
    () => buildPostedActivity({
      companyId, state: { status: state.status }, moves: moves.rows, lines: lines.rows, accounts: accounts.rows, shops: shops.rows,
    }, period),
    [companyId, state.status, moves.rows, lines.rows, accounts.rows, shops.rows, period],
  )
  const text = (key: string, options?: { count: number }) => t(`postedActivity.${key}`, options)

  // The page already explains an invalid period; people without ledger access keep their usual page.
  if (invalidPeriod || state.status === "denied" || state.status === "loading") return null
  const value = model.value
  if (value && !value.hasActivity) return null

  const title = text(salesOnly ? "salesTitle" : "title")
  const heading = <div className="space-y-1">
    <h2 id="posted-activity-title" className="scroll-mt-24 text-base font-semibold tracking-tight">{title}</h2>
    <p className={workspaceStyles.sectionDescription}>{text("description")}</p>
  </div>
  if (!value) return <section aria-labelledby="posted-activity-title" className="space-y-3" data-testid="posted-activity">
    {heading}
    <div role="alert" className="flex flex-col items-start gap-3 rounded-(--panel-radius) border border-dashed px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
      <p>{text("unavailable")}</p>
      {"onRetry" in state && state.onRetry && <Button variant="outline" onClick={state.onRetry}>{t("common.retry")}</Button>}
    </div>
  </section>

  const currency = currencyCodeMap(currencies.data ?? []).get(value.currencyId) ?? ""
  const money = (amount: number) => /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code" }).format(amount)
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)
  const salesLabel = text("sales")
  const costsLabel = text("costs")
  const series = [
    { name: salesLabel, color: "hsl(var(--chart-1))" },
    ...(salesOnly ? [] : [{ name: costsLabel, color: "hsl(var(--chart-2))" }]),
  ]
  const amounts = (row: PostedActivityTotals) => ({ [salesLabel]: row.sales, ...(salesOnly ? {} : { [costsLabel]: row.costs }) })
  const shopRows = value.shops.filter((shop) => !salesOnly || shop.sales !== 0).map((shop) => ({ ...shop, label: shop.name ?? text("unassigned") }))
  const trend: AreaChartWidget = {
    id: "posted-activity-trend", type: "area-chart", width: "full", useCard: false, title: text("trend"),
    data: { xAxisKey: "period", series, values: value.months.map((month) => ({ period: month.label, ...amounts(month) })) },
  }
  const byShop: BarChartWidget = {
    id: "posted-activity-shops", type: "bar-chart", width: "full", useCard: false, title: text("byShop"),
    data: { categoryKey: "shop", layout: "horizontal", series, values: shopRows.map((shop) => ({ shop: shop.label, ...amounts(shop) })) },
  }

  const metric = (label: string, amount: number, hint: string, footer?: ReactNode) => (
    <div className="min-w-0 space-y-1 p-(--panel-padding)">
      <h3 className="text-xs font-semibold leading-5 text-muted-foreground">{label}</h3>
      <p className={`${workspaceStyles.metricValue} break-words text-(length:--metric-size) leading-tight`}>{money(amount)}</p>
      <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
      {footer}
    </div>
  )
  const chart = (widget: AreaChartWidget | BarChartWidget, hint: string, firstColumn: string, rows: ReadonlyArray<PostedActivityTotals & { key: string; label: string }>) => (
    <section className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding)`} aria-label={widget.title} data-testid={widget.id}>
      <DashboardWidgetRenderer widget={widget} widthClass="min-w-0" emptyMessage={text("emptyPeriod")} />
      <p className="my-3 text-xs leading-5 text-muted-foreground">{hint}</p>
      {rows.length > 0 && <details>
        <summary className="w-fit cursor-pointer rounded-sm text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:py-3">{t("moduleInsights.viewData")}</summary>
        <div className="max-h-80 overflow-auto">
          <table className="w-full min-w-72 text-xs tabular-nums">
            <caption className="sr-only">{widget.title}</caption>
            <thead><tr className="border-b">
              <th scope="col" className="py-3 pr-3 text-left font-medium">{firstColumn}</th>
              <th scope="col" className="py-3 text-right font-medium">{salesLabel}</th>
              {!salesOnly && <th scope="col" className="py-3 pl-3 text-right font-medium">{costsLabel}</th>}
            </tr></thead>
            <tbody>{rows.map((row) => <tr key={row.key} className="border-b last:border-0">
              <th scope="row" className="py-3 pr-3 text-left font-normal">{row.label}</th>
              <td className="py-3 text-right">{money(row.sales)}</td>
              {!salesOnly && <td className="py-3 pl-3 text-right">{money(row.costs)}</td>}
            </tr>)}</tbody>
          </table>
        </div>
      </details>}
    </section>
  )

  return <section aria-labelledby="posted-activity-title" className="min-w-0 space-y-(--section-gap)" data-testid="posted-activity">
    {heading}
    <div className={`${workspaceStyles.surface} grid min-w-0 divide-y sm:divide-x sm:divide-y-0 ${salesOnly ? "sm:grid-cols-2" : "sm:grid-cols-3"}`}>
      {metric(salesLabel, value.posted.sales, text("salesHint"))}
      {!salesOnly && metric(costsLabel, value.posted.costs, text("costsHint"))}
      {metric(text("drafts"), value.drafts.sales, text("draftsHint", { count: value.drafts.entries }),
        value.drafts.entries > 0 && <Link className="inline-flex items-center gap-1 rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11" href="/accounting?tab=journal-entries">
          {text("reviewDrafts")}<ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>)}
    </div>
    <div className={`grid min-w-0 gap-(--section-gap) ${shopRows.length > 0 ? "xl:grid-cols-2" : ""}`}>
      {chart(trend, text("trendHint"), t("common.historyPeriod.label"), value.months.map((month) => ({ ...month, key: String(month.startMs) })))}
      {shopRows.length > 0 && chart(byShop, text("byShopHint"), text("shop"), shopRows.map((shop) => ({ ...shop, key: shop.id || "unassigned" })))}
    </div>
  </section>
}
