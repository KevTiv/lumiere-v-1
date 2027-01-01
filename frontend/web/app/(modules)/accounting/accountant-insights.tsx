"use client"

import { Table, TableBody } from "@lumiere/ui/components/table"

import { useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowDownRight, ArrowUpRight, ChartNoAxesCombined, ChevronRight } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { ErpModal } from "@lumiere/ui/components/erp-modal"
import { useCurrencyText } from "@lumiere/ui/lib/currency-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { reportExportSourceProvenance } from "@lumiere/ui/lib/report-export-provenance"
import type { BarChartWidget, AreaChartWidget } from "@lumiere/ui/lib/dashboard-types"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { DashboardWidgetRenderer } from "../../../../packages/ui/src/pages/dashboard-widget-renderer"
import { buildAccountantInsights, type InsightAging, type InsightAgingSide, type InsightComparison } from "./accountant-insights-model"
import { serializeHistoryPeriod, type HistoryPeriod } from "@lumiere/erp-shared/history-period"
import { invoiceRecordPageHref } from "@lumiere/erp-shared/record-links"
import { HistoryPeriodSelect } from "@lumiere/ui/components/history-period-select"
import type { AccountantOverviewData, EmptyOverviewSources } from "./accountant-overview-model"
import { PaymentTimingPreview } from "./payment-timing-preview"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"

type ChartWidget = BarChartWidget | AreaChartWidget
function ReadNotice({ state }: { state: ModuleDataState }) {
  const { t } = useTranslation()
  const text = state.status === "loading" ? t("accounting.insights.loading") : state.status === "denied" ? t("accounting.insights.denied") : state.status === "partial" ? t("accounting.insights.partial") : t("accounting.insights.error")
  return <div role={state.status === "error" ? "alert" : "status"} className="flex min-h-24 flex-col items-start justify-center gap-3 rounded-(--panel-radius) border border-dashed px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
    <p>{text}</p>{"onRetry" in state && state.onRetry && <Button variant="outline" onClick={state.onRetry}>{t("accounting.insights.retry")}</Button>}
  </div>
}

export interface AccountantInsightsProps {
  data: AccountantOverviewData
  now?: Date
  historyPeriod: HistoryPeriod
  onHistoryPeriodChange: (period: HistoryPeriod) => void
  /** Panels built on these sources are folded, never removed: one click opens them. */
  empty?: EmptyOverviewSources
  /** Shown right under the period control, ahead of the folded panels. */
  activity?: ReactNode
  /** More panels without data, folded together with this page's own. */
  emptyPanels?: ReactNode
}
const NOTHING_EMPTY: EmptyOverviewSources = { documents: false, bank: false, budgets: false }

export function AccountantInsights({ data, now, historyPeriod, onHistoryPeriodChange, empty = NOTHING_EMPTY, activity, emptyPanels }: AccountantInsightsProps) {
  const { t } = useTranslation()
  const [currencyId, setCurrencyId] = useState<string>()
  const [agingSelection, setAgingSelection] = useState<{
    bucket: InsightAging["bucket"]
    side: InsightAgingSide
    scope: string
  }>()
  const [comparePrevious, setComparePrevious] = useState(false)
  const model = useMemo(() => buildAccountantInsights(data, historyPeriod, currencyId, now), [data, historyPeriod, currencyId, now])
  const isComparing = comparePrevious && historyPeriod !== "all" && model.previousStartMs !== null && model.startMs !== null
  const currency = model.currency
  const currencyLabel = currency ? `${currency.label} (#${currency.id})` : t("accounting.insights.currencyUnavailable")
  const moneyText = useCurrencyText()
  const money = (value: number) => moneyText(value, currency?.label ?? "", currency?.decimals ?? undefined)
  const date = (value: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: model.timeZone }).format(value)
  const month = (value: number) => model.buckets.find((bucket) => bucket.startMs === value)?.label ?? date(value)
  const periodLabel = model.startMs === null || model.endMs === null ? t("common.historyPeriod.all") : `${date(model.startMs)} – ${date(model.endMs - 1)}`
  const previousLabel = model.previousStartMs === null || model.startMs === null ? t("accounting.insights.allNoPrior") : `${t("accounting.insights.comparedWith")} ${date(model.previousStartMs)} – ${date(model.startMs - 1)}`
  const invoiceLabel = t("accounting.insights.invoices")
  const billLabel = t("accounting.insights.bills")
  const plannedLabel = t("accounting.insights.planned")
  const actualLabel = t("accounting.insights.actual")
  const series = [{ name: invoiceLabel, color: "hsl(var(--chart-1))" }, { name: billLabel, color: "hsl(var(--chart-2))" }]
  const agingNames = { current: t("accounting.insights.current"), "1-30": "1–30", "31-60": "31–60", "61-90": "61–90", "90+": "90+", undated: t("accounting.insights.undated") }
  const agingScope = `${data.organizationId}:${data.companyId}:${model.selectedId}`
  const agingDetail = agingSelection?.scope === agingScope
    ? model.aging.value?.find((point) => point.bucket === agingSelection.bucket)
    : undefined
  const agingSide = agingSelection?.side
  const agingSideNames = { invoices: invoiceLabel, bills: billLabel }

  function showAgingRecords(point: InsightAging, side: InsightAgingSide) {
    if (point.records[side].length > 0) setAgingSelection({ bucket: point.bucket, side, scope: agingScope })
  }

  function agingAmount(point: InsightAging, side: InsightAgingSide) {
    const formatted = money(point[side])
    return point.records[side].length > 0 ? (
      <button
        type="button"
        className="rounded-sm font-medium underline decoration-border underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
        aria-label={`${agingSideNames[side]} · ${agingNames[point.bucket]} · ${formatted}`}
        onClick={() => showAgingRecords(point, side)}
      >
        {formatted}
      </button>
    ) : formatted
  }

  function comparison(value: InsightComparison) {
    const Icon = (value.percent ?? 0) < 0 ? ArrowDownRight : ArrowUpRight
    return <div className={isComparing ? "mt-2 space-y-1 rounded-md bg-muted/50 px-2.5 py-1.5 text-xs leading-5 text-muted-foreground ring-1 ring-border/70" : "mt-2 space-y-1 text-xs leading-5 text-muted-foreground"}>
      <p className="flex flex-wrap items-center gap-x-1.5">{value.percent === null ? t("accounting.insights.noBaseline") : <><Icon className="size-3.5 shrink-0" aria-hidden="true" /><span className="font-medium tabular-nums text-foreground">{value.percent > 0 ? "+" : ""}{new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(value.percent)}%</span><span>{t("accounting.insights.vsPrevious")}</span></>}</p>
      <p className="tabular-nums">{value.previous === null ? t("accounting.insights.allNoPrior") : <>{t("accounting.insights.previous")}: {money(value.previous)}</>}</p>
    </div>
  }
  function metric(title: string, state: ModuleDataState, value: number | undefined, hint: ReactNode, testId: string) {
    return <div className="min-w-0 space-y-3 p-(--panel-padding)" data-testid={testId}>
      <h3 className="text-xs font-semibold leading-5 text-muted-foreground">{title}</h3>
      {state.status === "ready" && value !== undefined ? <><p className={`${workspaceStyles.metricValue} break-words text-(length:--metric-size) leading-tight`}>{money(value)}</p>{hint}</> : <ReadNotice state={state} />}
    </div>
  }
  const topBudgets = (model.budgets.value ?? []).slice(0, 8)
  const topBudgetNameCounts = new Map<string, number>()
  for (const item of topBudgets) {
    topBudgetNameCounts.set(item.name, (topBudgetNameCounts.get(item.name) ?? 0) + 1)
  }
  const budgetCategoryLabel = (item: { id: string; name: string }) =>
    (topBudgetNameCounts.get(item.name) ?? 0) > 1 ? `${item.name} (#${item.id})` : item.name

  function chart(widget: ChartWidget, state: ModuleDataState, hint: string, table: ReactNode, sourceModel = "account_move") {
    const title = `${widget.title} · ${currencyLabel}`
    const provenance = reportExportSourceProvenance({
      organizationId: data.organizationId, companyId: data.companyId, dashboardId: "accounting-financial-overview", widgetId: widget.id,
      timeZone: model.timeZone, period: widget.id === "insight-aging" ? "current" : serializeHistoryPeriod(historyPeriod),
      dateField: sourceModel === "account_bank_statement" ? "date (source calendar)" : sourceModel === "crossovered_budget" ? "dateFrom/dateTo (inclusive source-calendar overlap)" : widget.id === "insight-aging" ? "invoiceDateDue" : "invoiceDate ?? date (source calendar)",
      ...(widget.id === "insight-aging" ? {} : { endExclusive: true }),
      model: sourceModel, domain: JSON.stringify({ currencyId: model.selectedId, asOfMs: model.asOfMs, futurePostings: "excluded-from-history", undatedPostings: "historical-panel-unavailable", basis: sourceModel === "crossovered_budget" ? "whole-approved-budgets-overlapping-period" : sourceModel === "account_bank_statement" ? "latest-closing-balance-per-bank-journal-at-bucket-end" : widget.id === "insight-aging" ? "current-posted-invoice-and-bill-residuals" : "posted-invoice-and-bill-totals-including-tax", ...(sourceModel === "crossovered_budget" ? { limit: 8, order: "name", budgetIds: model.budgets.value?.slice(0, 8).map((item) => item.id) } : sourceModel === "account_bank_statement" ? { cancelledStatements: "excluded" } : { creditNotes: "excluded" }) }),
      groupBy: widget.id === "insight-trend" ? model.buckets[0]?.unit ?? "date" : widget.id === "insight-bank-balance" ? "adaptive-calendar-bucket" : widget.id === "insight-aging" ? "due-date-bucket" : "budget",
      startMs: widget.id === "insight-aging" ? undefined : model.startMs ?? undefined,
      endMs: widget.id === "insight-aging" ? undefined : model.endMs ?? undefined,
    })
    return <section className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding)`} aria-label={title} data-testid={widget.id}>
      <p className="mb-3 text-xs leading-5 text-muted-foreground">{hint}</p>
      <div id={widget.id} tabIndex={-1} className="scroll-mt-32">
        {state.status === "ready" ? <>
          <DashboardWidgetRenderer widget={{ ...widget, title, useCard: false }} widthClass="min-w-0" exportProvenance={provenance} emptyMessage={t(sourceModel === "crossovered_budget" && model.budgets.value?.length === 0 ? "accounting.insights.noBudgets" : "accounting.insights.zeroAmounts")} />
          {widget.data.series.length === 1 && <p className="mb-3 text-xs text-muted-foreground">{widget.data.series[0]!.name}</p>}
          {sourceModel === "crossovered_budget" && <ul className="mb-3 space-y-1 text-xs leading-5 text-muted-foreground">{topBudgets.map((item) => <li key={item.id} className="break-words">{budgetCategoryLabel(item)}</li>)}</ul>}
          {sourceModel === "crossovered_budget" && (model.budgets.value?.length ?? 0) > 8 && <p className="mb-3 text-xs text-muted-foreground">{t("accounting.insights.budgetChartLimit")}</p>}
          <details><summary className="flex w-fit cursor-pointer items-center rounded-sm text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring">{t("accounting.insights.viewData")}</summary>
            <div className="max-h-80 overflow-auto"><Table className="w-full min-w-[26rem] text-right text-xs tabular-nums"><caption className="sr-only">{title}</caption>{table}</Table></div>
          </details>
        </> : <><h3 className={`${workspaceStyles.sectionTitle} mb-3`}>{title}</h3><ReadNotice state={state} /></>}
      </div>
    </section>
  }
  const dayMetric = (title: string, value: number | null | undefined, hint: string, testId: string) => <div className="min-w-0 space-y-3 p-(--panel-padding)" data-testid={testId}>
    <h3 className="text-xs font-semibold leading-5 text-muted-foreground">{title}</h3>
    {model.turnover.state.status === "ready" && value !== undefined
      ? <><p className={`${workspaceStyles.metricValue} break-words text-(length:--metric-size) leading-tight`}>{value === null ? "—" : t("accounting.insights.daysValue", { count: Math.round(value) })}</p><p className="text-xs leading-5 text-muted-foreground">{model.days === null ? t("accounting.insights.allDuration") : value === null ? t("accounting.insights.noPostings") : hint}</p></>
      : <ReadNotice state={model.turnover.state} />}
  </div>
  const head = (first: string, left: string, right: string) => <thead><tr className="border-b"><th scope="col" className="py-3 pr-3 text-left font-medium">{first}</th><th scope="col" className="px-2 py-3 font-medium">{left}</th><th scope="col" className="pl-2 py-3 font-medium">{right}</th></tr></thead>
  const trend: AreaChartWidget = { id: "insight-trend", type: "area-chart", width: "full", title: t("accounting.insights.trendTitle"), data: { xAxisKey: "month", series, values: (model.period.value?.months ?? []).map((point) => ({ month: month(point.startMs), [invoiceLabel]: point.invoices, [billLabel]: point.bills })) } }
  const aging: BarChartWidget = {
    id: "insight-aging", type: "bar-chart", width: "full", title: t("accounting.insights.agingTitle"),
    data: {
      categoryKey: "bucket", layout: "horizontal", series,
      values: (model.aging.value ?? []).map((point) => ({
        bucket: agingNames[point.bucket], [invoiceLabel]: point.invoices, [billLabel]: point.bills,
      })),
      onSegmentClick: (name, category) => {
        const point = model.aging.value?.find(({ bucket }) => agingNames[bucket] === category)
        if (point) showAgingRecords(point, name === invoiceLabel ? "invoices" : "bills")
      },
    },
  }
  const balanceLabel = t("accounting.insights.bankBalance")
  const bankBalance: AreaChartWidget = { id: "insight-bank-balance", type: "area-chart", width: "full", title: t("accounting.insights.bankBalanceTitle"), data: { xAxisKey: "month", series: [{ name: balanceLabel, color: "hsl(var(--chart-1))" }], values: (model.cash.value?.months ?? []).flatMap((point) => point.balance === null ? [] : [{ month: point.label, [balanceLabel]: point.balance }]) } }
  const budgets: BarChartWidget = { id: "insight-budgets", type: "bar-chart", width: "full", title: t("accounting.insights.budgetTitle"), data: { categoryKey: "budget", series: [{ name: plannedLabel, color: "hsl(var(--chart-1))" }, { name: actualLabel, color: "hsl(var(--chart-2))" }], values: topBudgets.map((point) => ({ budget: budgetCategoryLabel(point), [plannedLabel]: point.planned, [actualLabel]: point.actual })) } }

  const cashEmpty = empty.documents && empty.bank
  const allEmpty = cashEmpty && empty.budgets
  const hasEmpty = empty.documents || empty.bank || empty.budgets
  const documentMetrics = (
      <div className={`${workspaceStyles.surface} grid min-w-0 divide-y sm:grid-cols-2 sm:divide-y-0 xl:grid-cols-4 [&>div]:sm:border-b [&>div]:xl:border-b-0 [&>div:nth-child(even)]:sm:border-l [&>div:nth-child(3)]:xl:border-l`}>
        {metric(t("accounting.insights.openInvoices"), model.balances.state, model.balances.value?.invoices, <p className="text-xs leading-5 text-muted-foreground">{t("accounting.insights.currentBalanceHint")}</p>, "insight-open-invoices")}
        {metric(t("accounting.insights.openBills"), model.balances.state, model.balances.value?.bills, <p className="text-xs leading-5 text-muted-foreground">{t("accounting.insights.currentBalanceHint")}</p>, "insight-open-bills")}
        {metric(t("accounting.insights.postedInvoices"), model.period.state, model.period.value?.invoices.current, model.period.value ? comparison(model.period.value.invoices) : null, "insight-posted-invoices")}
        {metric(t("accounting.insights.postedBills"), model.period.state, model.period.value?.bills.current, model.period.value ? comparison(model.period.value.bills) : null, "insight-posted-bills")}
      </div>
  )
  const cashMetrics = (
      <div className={`${workspaceStyles.surface} grid min-w-0 divide-y sm:grid-cols-3 sm:divide-y-0 [&>div:not(:first-child)]:sm:border-l`}>
        {metric(t("accounting.insights.cashPosition"), model.cash.state, model.cash.value?.position, model.cash.value ? <p className="text-xs leading-5 text-muted-foreground">{model.cash.value.accounts === 0 ? t("accounting.insights.noBankStatements") : t("accounting.insights.cashHint", { count: model.cash.value.accounts, date: date(model.cash.value.asOfMs) })}</p> : null, "insight-cash-position")}
        {dayMetric(t("accounting.insights.dso"), model.turnover.value?.dso, t("accounting.insights.dsoHint", { count: model.days ?? 0 }), "insight-dso")}
        {dayMetric(t("accounting.insights.dpo"), model.turnover.value?.dpo, t("accounting.insights.dpoHint", { count: model.days ?? 0 }), "insight-dpo")}
      </div>
  )
  const trendChart = chart(trend, model.period.state, t("accounting.insights.historyTrendHint"), <>{head(t("common.historyPeriod.label"), invoiceLabel, billLabel)}<TableBody>{model.period.value?.months.map((point) => <tr key={point.startMs} className="border-b last:border-0"><th scope="row" className="py-3 pr-3 text-left font-normal">{month(point.startMs)}</th><td className="px-2 py-3">{money(point.invoices)}</td><td className="pl-2 py-3">{money(point.bills)}</td></tr>)}</TableBody></>)
  const bankChart = chart(bankBalance, model.cash.state, t("accounting.insights.historyBankHint"), <>
        <thead><tr className="border-b"><th scope="col" className="py-3 pr-3 text-left font-medium">{t("common.historyPeriod.label")}</th><th scope="col" className="pl-2 py-3 font-medium">{balanceLabel}</th></tr></thead>
        <TableBody>{model.cash.value?.months.map((point) => <tr key={point.startMs} className="border-b last:border-0"><th scope="row" className="py-3 pr-3 text-left font-normal">{point.label}</th><td className="pl-2 py-3">{point.balance === null ? "—" : money(point.balance)}</td></tr>)}</TableBody></>, "account_bank_statement")
  const agingChart = chart(aging, model.aging.state, t("accounting.insights.agingHint"), <>
          {head(t("accounting.insights.daysOverdue"), invoiceLabel, billLabel)}
          <TableBody>{model.aging.value?.map((point) => (
            <tr key={point.bucket} className="border-b last:border-0">
              <th scope="row" className="py-3 pr-3 text-left font-normal">{agingNames[point.bucket]}</th>
              <td className="px-2 py-3">{agingAmount(point, "invoices")}</td>
              <td className="pl-2 py-3">{agingAmount(point, "bills")}</td>
            </tr>
          ))}</TableBody>
        </>)
  const budgetChart = chart(budgets, model.budgets.state, `${t("accounting.insights.budgetHint")} ${model.companyCurrencyId && model.companyCurrencyId !== model.selectedId ? t("accounting.insights.budgetCurrencyHint", { currency: model.currencies.find((item) => item.id === model.companyCurrencyId)?.label ?? `#${model.companyCurrencyId}` }) : ""}`, <>{head(t("accounting.insights.budget"), plannedLabel, actualLabel)}<TableBody>{model.budgets.value?.map((point) => <tr key={point.id} className="border-b last:border-0"><th scope="row" className="max-w-48 break-words py-3 pr-3 text-left font-normal">{point.name}</th><td className="px-2 py-3">{money(point.planned)}</td><td className="pl-2 py-3">{money(point.actual)}<span className="block text-muted-foreground">{t("accounting.insights.variance")}: {money(point.variance)}</span></td></tr>)}</TableBody></>, "crossovered_budget")
  const paymentTiming = <PaymentTimingPreview key={agingScope} model={model} money={money} date={date} />

  return <div className="min-w-0 space-y-5 [&_button]:min-h-11 pointer-coarse:[&_button]:min-w-11 pointer-coarse:[&_summary]:min-h-11" data-testid="accountant-insights">
    <section aria-labelledby="financial-overview-title" className="space-y-(--section-gap)">
      <div className="flex min-w-0 flex-col justify-between gap-(--section-gap) xl:flex-row xl:items-end">
        <div className="space-y-1"><h2 id="financial-overview-title" className="flex scroll-mt-24 items-center gap-2 text-base font-semibold tracking-tight"><ChartNoAxesCombined className="size-5 text-primary" aria-hidden="true" />{t("accounting.insights.title")}</h2><p className={workspaceStyles.sectionDescription}>{t("accounting.insights.description")}</p></div>
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <label className="min-w-0 space-y-1 text-xs font-medium"><span>{t("accounting.insights.currency")}</span><Select
            value={model.selectedId || "__none__"}
            onValueChange={(nextValue) => {
              setAgingSelection(undefined)
              setCurrencyId(nextValue === "__none__" ? undefined : nextValue)
            }}
          >
            <SelectTrigger
              className="h-11 w-full min-w-[9.5rem] rounded-md border border-input bg-background px-3 text-sm"
              aria-label={t("accounting.insights.currency")}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {!model.currency && (
                <SelectItem value={model.selectedId || "__none__"}>
                  {t("accounting.insights.currencyUnavailable")}
                </SelectItem>
              )}
              {model.currencies.map((item) => (
                <SelectItem key={item.id} value={String(item.id)}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select></label>
          <HistoryPeriodSelect value={historyPeriod} onChange={onHistoryPeriodChange} timeZone={model.timeZone} label={t("accounting.insights.period")} enableShortcuts showCompare compare={comparePrevious} onCompareChange={setComparePrevious} />
        </div>
      </div>
      <p className="text-xs leading-5 text-muted-foreground" data-testid="insights-period-label">{periodLabel} · {previousLabel}. {model.timeZone} ({t(data.timeZone !== model.timeZone ? "accounting.insights.timezoneFallback" : "accounting.insights.organizationTimezone")}). {t("accounting.insights.historyDatesHint")}</p>
      {isComparing && model.previousStartMs !== null && model.startMs !== null && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-(--panel-radius) border border-border bg-muted/40 px-3 py-2 text-xs leading-5 text-muted-foreground"
          data-testid="accountant-insights-compare-summary"
        >
          <span className="inline-flex items-center rounded-sm bg-card px-1.5 py-0.5 font-medium text-foreground ring-1 ring-border">
            {t("common.historyPeriod.comparingPrevious", { defaultValue: "Comparing against previous equivalent window" })}
          </span>
          <span className="font-medium tabular-nums text-foreground">
            {date(model.previousStartMs)} – {date(model.startMs - 1)}
          </span>
          {model.period.state.status === "ready" && model.period.value && (
            <>
              <span className="tabular-nums">
                {t("accounting.insights.postedInvoices")}:{" "}
                <strong className="font-medium text-foreground">
                  {model.period.value.invoices.percent === null
                    ? t("accounting.insights.noBaseline")
                    : `${model.period.value.invoices.percent > 0 ? "+" : ""}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(model.period.value.invoices.percent)}%`}
                </strong>
                {model.period.value.invoices.previous !== null && ` (${t("accounting.insights.previous")}: ${money(model.period.value.invoices.previous)})`}
              </span>
              <span className="tabular-nums">
                {t("accounting.insights.postedBills")}:{" "}
                <strong className="font-medium text-foreground">
                  {model.period.value.bills.percent === null
                    ? t("accounting.insights.noBaseline")
                    : `${model.period.value.bills.percent > 0 ? "+" : ""}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(model.period.value.bills.percent)}%`}
                </strong>
                {model.period.value.bills.previous !== null && ` (${t("accounting.insights.previous")}: ${money(model.period.value.bills.previous)})`}
              </span>
            </>
          )}
        </div>
      )}
      {!empty.documents && documentMetrics}
      {!cashEmpty && cashMetrics}
      {!empty.documents && <p className="text-xs leading-5 text-muted-foreground">{t("accounting.insights.basisHint")}</p>}
    </section>
    {activity}
    {!allEmpty && <section aria-labelledby="accounting-insights-title" className="space-y-(--section-gap)">
      <h2 id="accounting-insights-title" className="scroll-mt-24 text-base font-semibold tracking-tight">{t("accounting.insights.insightsTitle")}</h2>
      {!empty.documents && trendChart}
      {!empty.bank && bankChart}
      {!(empty.documents && empty.budgets) && <div className="grid min-w-0 gap-(--section-gap) xl:grid-cols-2">
        {!empty.documents && agingChart}
        {!empty.budgets && budgetChart}
      </div>}
      {!empty.documents && paymentTiming}
      <nav aria-label={t("accounting.insights.browse")} className="flex flex-wrap gap-2">
        {[{ tab: "invoices", label: t("accounting.insights.browseInvoices") }, { tab: "bills", label: t("accounting.insights.browseBills") }].map((item) => <Link key={item.tab} className="inline-flex min-h-(--control-height) items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring" href={`/accounting?tab=${item.tab}&filter=${encodeURIComponent(`currencyId:${model.selectedId}`)}`}>{item.label}<ArrowUpRight className="size-3.5" /></Link>)}
        <Link className="inline-flex min-h-(--control-height) items-center gap-2 rounded-md border px-3 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring" href="/accounting?tab=budgets">{t("accounting.insights.browseBudgets")}<ArrowUpRight className="size-3.5" /></Link>
      </nav>
    </section>}
    {hasEmpty && <details className="group rounded-(--panel-radius) border border-dashed" data-testid="overview-empty-panels">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 rounded-(--panel-radius) p-4 hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden="true" />
        <span className="text-sm font-medium">{t("shopRecords.emptyPanels")}</span>
        <span className="text-xs leading-5 text-muted-foreground">{t("shopRecords.emptyPanelsHint")}</span>
      </summary>
      <div className="space-y-(--section-gap) p-4 pt-0">
        {empty.documents && documentMetrics}
        {cashEmpty && cashMetrics}
        {empty.documents && trendChart}
        {empty.bank && bankChart}
        {(empty.documents || empty.budgets) && <div className="grid min-w-0 gap-(--section-gap) xl:grid-cols-2">
          {empty.documents && agingChart}
          {empty.budgets && budgetChart}
        </div>}
        {empty.documents && paymentTiming}
        {emptyPanels}
      </div>
    </details>}
    {agingDetail && agingSide && (
      <ErpModal
        open
        onOpenChange={(open) => { if (!open) setAgingSelection(undefined) }}
        size="review"
        title={`${agingSideNames[agingSide]} · ${agingNames[agingDetail.bucket]}`}
        description={`${date(model.asOfMs)} · ${money(agingDetail[agingSide])}`}
        contentProps={{ "data-testid": "accounting-aging-records" }}
      >
        <Table>
          {head(agingSideNames[agingSide], t("accounting.invoices.dueDate"), t(agingSide === "invoices" ? "accounting.insights.openInvoices" : "accounting.insights.openBills"))}
          <TableBody>
            {agingDetail.records[agingSide].map((record) => (
              <tr key={record.id} className="border-b last:border-0">
                <td className="py-2 pr-3">
                  <Link
                    href={invoiceRecordPageHref(record.id)}
                    className="rounded-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    {record.name ?? `#${record.id}`}
                  </Link>
                </td>
                <td className="px-2 py-2 text-right">{record.due === null ? "—" : date(record.due)}</td>
                <td className="py-2 pl-2 text-right tabular-nums">{money(record.residual)}</td>
              </tr>
            ))}
          </TableBody>
        </Table>
      </ErpModal>
    )}
  </div>
}
