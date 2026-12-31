"use client"

import { useMemo, type ReactNode } from "react"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useAccountAccounts, useAccountMoveLines, useAccountMoves } from "@lumiere/query-hooks/hooks/accounting"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { Button } from "@lumiere/ui/components/button"
import type { BarChartWidget, RankedBarsWidget } from "@lumiere/ui/lib/dashboard-types"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { mergeModuleStates, moduleCollection } from "@lumiere/ui/lib/module-data-state"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { DashboardWidgetRenderer } from "../../packages/ui/src/pages/dashboard-widget-renderer"
import { apiFetch } from "../lib/api-fetch"
import { buildShopRecords, parseShopRecords, type ShopMoney, type ShopRecords } from "../lib/shop-records-model"
import { useHistoryPeriod } from "../lib/use-history-period"

const NO_RECORDS: ShopRecords = { records: [], balances: [], customerSales: [] }

/** Null when this person may not read imported source records. */
async function readShopRecords(organizationId: number, companyId: number | bigint, signal: AbortSignal): Promise<ShopRecords | null> {
  const response = await apiFetch(`/api/history/source/shop-records?companyId=${companyId}`, { signal, cache: "no-store" })
  if (response.status === 401 || response.status === 403) return null
  if (!response.ok) throw new Error("Shop records are unavailable")
  return parseShopRecords(await response.json(), { organizationId, companyId })
}

/** How the money from imported shop sales moved, read from the shops' own reports. */
export function ShopRecordsInsights({ organizationId, companyId }: { organizationId: number; companyId: number | bigint }) {
  const { t } = useTranslation()
  const { identity, activeCompanyReady } = useErpSession()
  const [period, , invalidPeriod] = useHistoryPeriod()
  const orgId = BigInt(organizationId)
  const moves = moduleCollection(useAccountMoves(orgId))
  const lines = moduleCollection(useAccountMoveLines(orgId))
  const accounts = moduleCollection(useAccountAccounts(orgId))
  const currencies = useCurrencies()
  const state = mergeModuleStates([moves.state, lines.state, accounts.state])
  const source = useQuery({
    queryKey: ["shop-records", identity, organizationId, String(companyId)],
    queryFn: ({ signal }) => readShopRecords(organizationId, companyId, signal),
    enabled: Boolean(identity) && activeCompanyReady === true && companyId > 0,
    retry: false,
  })
  const model = useMemo(
    () => buildShopRecords({
      companyId, state: { status: state.status }, moves: moves.rows, lines: lines.rows, accounts: accounts.rows,
      source: source.data ?? NO_RECORDS,
    }, period),
    [companyId, state.status, moves.rows, lines.rows, accounts.rows, source.data, period],
  )
  const text = (key: string, options?: { [name: string]: string | number }) => t(`shopRecords.${key}`, options)

  // Posted activity above already reports ledger access and read problems.
  const value = model.value
  if (invalidPeriod || !value || source.data === null || source.isPending) return null
  const heading = <div className="space-y-1">
    <h2 id="shop-records-title" className="scroll-mt-24 text-base font-semibold tracking-tight">{text("title")}</h2>
    <p className={workspaceStyles.sectionDescription}>{text("description")}</p>
  </div>
  if (source.isError) {
    // Companies that never imported shop reports have nothing to miss here.
    if (value.periods === 0) return null
    return <section aria-labelledby="shop-records-title" className="space-y-3" data-testid="shop-records">
      {heading}
      <div role="alert" className="flex flex-col items-start gap-3 rounded-(--panel-radius) border border-dashed px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
        <p>{text("unavailable")}</p>
        <Button variant="outline" onClick={() => void source.refetch()}>{t("common.retry")}</Button>
      </div>
    </section>
  }
  if (value.covered === 0 && !value.balances && value.customerSales.length === 0) return null

  const currency = currencyCodeMap(currencies.data ?? []).get(value.currencyId) ?? ""
  const known = /^[A-Z]{3}$/.test(currency)
  const money = (amount: number) => known
    ? new Intl.NumberFormat(undefined, { style: "currency", currency, currencyDisplay: "code" }).format(amount)
    : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 }).format(amount)
  const valueFormat = known ? { kind: "currency" as const, currency } : { kind: "number" as const }
  const percent = (part: number, whole: number) => new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 }).format(whole === 0 ? 0 : part / whole)
  const day = (date: string) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: "UTC" }).format(Date.parse(date))

  const { total } = value
  const labels = { momo: text("momo"), bank: text("bank"), cash: text("cash") }
  const series = [
    { name: labels.momo, color: "hsl(var(--chart-1))" },
    { name: labels.bank, color: "hsl(var(--chart-2))" },
    { name: labels.cash, color: "hsl(var(--chart-3))" },
  ]
  const received = (row: ShopMoney) => ({ [labels.momo]: row.momo, [labels.bank]: row.bank, [labels.cash]: row.cash })
  const trend: BarChartWidget = {
    id: "shop-records-trend", type: "bar-chart", width: "full", useCard: false, title: text("trend"),
    data: { categoryKey: "period", stacked: true, series, values: value.months.map((month) => ({ period: month.label, ...received(month) })) },
  }
  const byShop: BarChartWidget = {
    id: "shop-records-shops", type: "bar-chart", width: "full", useCard: false, title: text("byShop"),
    data: { categoryKey: "shop", stacked: true, layout: "horizontal", series, values: value.shops.map((shop) => ({ shop: shop.name, ...received(shop) })) },
  }
  const ranked = (id: string, title: string, items: ReadonlyArray<{ label: string; value: number; hint?: string }>): RankedBarsWidget => ({
    id, type: "ranked-bars", width: "full", useCard: false, title,
    data: { items: [...items], valueFormat, maxItems: 8 },
  })
  const share = (label: string, amount: number) => ({ label, value: amount, hint: percent(amount, total.sales) })
  const destinations = ranked("shop-records-destinations", text("destinations"), [
    share(labels.momo, total.momo), share(labels.bank, total.bank), share(labels.cash, total.cash),
    share(text("expenses"), total.expenses), share(text("credit"), total.credit), share(text("difference"), total.difference),
  ])
  const expenses = ranked("shop-records-expenses", text("expensesByType"), value.expenses.map((expense) => ({
    label: expense.key ? text(`expenseTypes.${expense.key}`) : expense.name, value: expense.amount,
  })))

  const metric = (label: string, amount: number, hint: string) => (
    <div className="min-w-0 space-y-1 p-(--panel-padding)">
      <h3 className="text-xs font-semibold leading-5 text-muted-foreground">{label}</h3>
      <p className={`${workspaceStyles.metricValue} break-words text-(length:--metric-size) leading-tight`}>{money(amount)}</p>
      <p className="text-xs leading-5 text-muted-foreground">{hint}</p>
    </div>
  )
  const panel = (widget: BarChartWidget | RankedBarsWidget, hint: string, table?: ReactNode) => (
    <section className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding)`} aria-label={widget.title} data-testid={widget.id}>
      <DashboardWidgetRenderer widget={widget} widthClass="min-w-0" emptyMessage={text("emptyPeriod")} />
      <p className="my-3 text-xs leading-5 text-muted-foreground">{hint}</p>
      {table}
    </section>
  )
  const table = (title: string, firstColumn: string, rows: ReadonlyArray<ShopMoney & { key: string; label: string }>) => rows.length > 0 && <details>
    <summary className="w-fit cursor-pointer rounded-sm text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:py-3">{t("moduleInsights.viewData")}</summary>
    <div className="max-h-80 overflow-auto">
      <table className="w-full min-w-96 text-xs tabular-nums">
        <caption className="sr-only">{title}</caption>
        <thead><tr className="border-b">
          <th scope="col" className="py-3 pr-3 text-left font-medium">{firstColumn}</th>
          {[labels.momo, labels.bank, labels.cash].map((label) => <th key={label} scope="col" className="py-3 pl-3 text-right font-medium">{label}</th>)}
        </tr></thead>
        <tbody>{rows.map((row) => <tr key={row.key} className="border-b last:border-0">
          <th scope="row" className="py-3 pr-3 text-left font-normal">{row.label}</th>
          {[row.momo, row.bank, row.cash].map((amount, index) => <td key={index} className="py-3 pl-3 text-right">{money(amount)}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </details>
  const parties = (id: string, title: string, rows: ReadonlyArray<{ id: string; name: string; amount: number }>, hint: string) => rows.length > 0 && (
    <section className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding)`} aria-label={title} data-testid={id}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className={workspaceStyles.sectionTitle}>{title}</h3>
        <p className="text-sm font-semibold tabular-nums">{money(rows.reduce((sum, row) => sum + row.amount, 0))}</p>
      </div>
      <p className="mt-1 mb-3 text-xs leading-5 text-muted-foreground">{hint}</p>
      <ul className="max-h-80 divide-y overflow-auto text-sm">{rows.map((row) => <li key={row.id} className="flex justify-between gap-3 py-2">
        <span className="min-w-0 break-words">{row.name}</span><span className="shrink-0 tabular-nums">{money(row.amount)}</span>
      </li>)}</ul>
    </section>
  )
  const weeks = value.customerSales
  const weekFrom = weeks.reduce((first, sale) => !first || sale.from < first ? sale.from : first, "")
  const weekThrough = weeks.reduce((last, sale) => sale.through > last ? sale.through : last, "")

  return <section aria-labelledby="shop-records-title" className="min-w-0 space-y-(--section-gap)" data-testid="shop-records">
    {heading}
    {value.periods > 0 && <>
      <div className={`${workspaceStyles.surface} grid min-w-0 divide-y sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 xl:divide-x`}>
        {metric(labels.momo, total.momo, text("ofSales", { share: percent(total.momo, total.sales) }))}
        {metric(labels.bank, total.bank, text("ofSales", { share: percent(total.bank, total.sales) }))}
        {metric(labels.cash, total.cash, text("cashHint", { amount: money(total.assumedCash) }))}
        {metric(text("expenses"), total.expenses, text("expensesHint"))}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {text("coverage", { covered: value.covered, periods: value.periods })}
        {value.confirmedShare !== null && <> {text("reviewed", { share: percent(value.confirmedShare, 1) })}</>}
      </p>
      <div className="grid min-w-0 gap-(--section-gap) xl:grid-cols-2">
        {panel(trend, text("trendHint"), table(trend.title, t("common.historyPeriod.label"), value.months.map((month) => ({ ...month, key: String(month.startMs) }))))}
        {panel(byShop, text("byShopHint"), table(byShop.title, text("shop"), value.shops.map((shop) => ({ ...shop, key: shop.name, label: shop.name }))))}
        {panel(destinations, text("destinationsHint"))}
        {panel(expenses, text("expensesByTypeHint"))}
      </div>
    </>}
    <div className="grid min-w-0 gap-(--section-gap) xl:grid-cols-2">
      {value.balances && parties("shop-records-customers", text("customers"), value.balances.customers, text("balanceHint", { date: day(value.balances.asOf) }))}
      {value.balances && parties("shop-records-suppliers", text("suppliers"), value.balances.suppliers, text("balanceHint", { date: day(value.balances.asOf) }))}
      {weeks.length > 0 && parties("shop-records-customer-sales", text("customerSales"), weeks.map((sale) => ({ id: sale.id, name: sale.customer, amount: sale.amount })),
        text("customerSalesHint", { from: day(weekFrom), through: day(weekThrough) }))}
    </div>
  </section>
}
