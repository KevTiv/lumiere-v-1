"use client"

import { useEffect, useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowUpRight, ChartNoAxesCombined } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { HistoryPeriodSelect } from "@lumiere/ui/components/history-period-select"
import { serializeHistoryPeriod } from "@lumiere/erp-shared/history-period"
import { useHistoryPeriod } from "../lib/use-history-period"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { Button } from "@lumiere/ui/components/button"
import { useCurrencyText } from "@lumiere/ui/lib/currency-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import type { DashboardSection, AreaChartWidget, BarChartWidget } from "@lumiere/ui/lib/dashboard-types"
import { createPageContentSection } from "@lumiere/ui/lib/page-composition"
import { reportExportSourceProvenance } from "@lumiere/ui/lib/report-export-provenance"
import { DashboardGrid } from "../../packages/ui/src/pages/dashboard-grid"
import { ModulePageComposition } from "@lumiere/ui/pages/page-composition-host"
import { DashboardWidgetRenderer } from "../../packages/ui/src/pages/dashboard-widget-renderer"
import { buildModuleInsights, insightDefinitions, insightRecordHref, type ModuleInsightInput } from "../lib/module-insights-model"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"

function SourceNotice({ state }: { state: ModuleDataState }) {
  const { t } = useTranslation()
  return <div role={state.status === "error" ? "alert" : "status"} className="flex min-h-24 flex-col items-start justify-center gap-3 rounded-(--panel-radius) border border-dashed px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
    <p>{t(`moduleInsights.source.${state.status === "ready" ? "partial" : state.status}`)}</p>
    {"onRetry" in state && state.onRetry && <Button variant="outline" onClick={state.onRetry}>{t("common.retry")}</Button>}
  </div>
}

/** One composition for module dashboards; figures are derived only from explicit read projections. */
export interface InsightPeriodRange { startMs: number; endMs: number }
interface ModuleInsightsProps {
  input: ModuleInsightInput
  sections?: DashboardSection[]
  /** Vetted, currency-guarded domain chart sections to render beneath the shared trend/state charts. */
  domainSections?: DashboardSection[]
  now?: Date
  onPeriodRangeChange?: (range: InsightPeriodRange) => void
  actionReadback?: ReactNode
  /** Omit the top-level heading when an enclosing container already titles this section. */
  hideTitle?: boolean
}

export function CompanyModuleInsights(props: ModuleInsightsProps) {
  const { input } = props
  const organizationId = Number(input.organizationId)
  const companies = useCompanies(organizationId, input.module !== "reports" && Number.isSafeInteger(organizationId) && organizationId > 0)
  const companyCurrencyId = companies.data?.find((company) => String(company.id) === String(input.companyId))?.currencyId
  return <ModuleInsights {...props} input={{ ...input, companyCurrencyId: input.companyCurrencyId ?? companyCurrencyId }} />
}

export function ModuleInsights({ input, sections = [], domainSections = [], now, onPeriodRangeChange, actionReadback, hideTitle }: ModuleInsightsProps) {
  // A company switch remounts controls instead of retaining an old company's currency or queue.
  return <ScopedModuleInsights key={`${input.module}:${input.organizationId}:${input.companyId}`} input={input} sections={sections} domainSections={domainSections} now={now} onPeriodRangeChange={onPeriodRangeChange} actionReadback={actionReadback} hideTitle={hideTitle} />
}

function ScopedModuleInsights({ input, sections = [], domainSections = [], now, onPeriodRangeChange, actionReadback, hideTitle }: ModuleInsightsProps) {
  const { t } = useTranslation()
  const [period, setPeriod, invalidPeriod] = useHistoryPeriod()
  const [comparePrevious, setComparePrevious] = useState(false)
  const [currencyId, setCurrencyId] = useState<string>()
  const [queueKey, setQueueKey] = useState<string>()
  const model = useMemo(() => buildModuleInsights(invalidPeriod ? { ...input, records: { rows: [], state: { status: "partial" } } } : input, period, currencyId, now), [input, period, currencyId, now, invalidPeriod])
  const isComparing = comparePrevious && period !== "all" && model.previousBounds?.startMs != null && model.previousBounds.endMs != null
  useEffect(() => { onPeriodRangeChange?.({ startMs: model.startMs, endMs: model.endMs }) }, [model.startMs, model.endMs, onPeriodRangeChange])
  const label = (key: string) => t(`moduleInsights.modules.${input.module}.${key}`)
  const status = (key: string) => t(`moduleInsights.states.${key}`)
  const moneyText = useCurrencyText()
  const money = (value: number) => moneyText(value, model.currency?.label ?? "", model.currency?.decimals ?? undefined)
  const formatValue = (value: number) => model.monetary ? money(value) : new Intl.NumberFormat().format(value)
  const date = (value: number) => new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeZone: model.timeZone }).format(value)
  const unit = model.monetary ? (model.currency?.label ?? t("moduleInsights.unknownCurrency")) : t("moduleInsights.records")
  const sectionId = (key: string) => `${input.module}-insights-${key}`
  const quickSections = sections
    .map((section) => ({
      ...section,
      widgets: section.widgets.filter((widget) => widget.type === "quick-actions" && widget.data.actions.length > 0),
    }))
    .filter((section) => section.widgets.length)
  const curatedDomainSections = domainSections.filter((section) => section.widgets.length > 0)
  const hasCompanyForecast = quickSections.some((section) => section.widgets.some((widget) => widget.type === "quick-actions" && widget.data.actions.some((action) => action.id === "create_forecast_snapshot")))
  const selectedQueue = model.queues.value?.find((queue) => queue.key === queueKey)
  const shownQueue = selectedQueue ?? model.queues.value?.[0]
  const trend: AreaChartWidget = { id: sectionId("trend"), title: `${label("trend")} · ${unit}`, type: "area-chart", width: "full", useCard: false, data: { xAxisKey: "month", allowDecimals: model.monetary ? undefined : false, series: [{ name: label("measure"), color: "hsl(var(--chart-1))" }], values: (model.period.value?.months ?? []).map((point) => ({ month: point.label, [label("measure")]: point.value })) } }
  const breakdown: BarChartWidget = { id: sectionId("states"), title: label("distribution"), type: "bar-chart", width: "full", useCard: false, data: { categoryKey: "state", layout: "horizontal", allowDecimals: false, series: [{ name: t("moduleInsights.records"), color: "hsl(var(--chart-1))" }], values: (model.counts.value?.states ?? []).map((point) => ({ state: status(point.status), [t("moduleInsights.records")]: point.count })) } }
  const previous = (value: number | null | undefined) => value == null ? null : <p className={isComparing ? "rounded-sm bg-muted/60 px-1.5 py-0.5 text-xs font-medium leading-5 tabular-nums text-foreground ring-1 ring-border/60" : "text-xs leading-5 text-muted-foreground"}>{t("moduleInsights.previous")}: {new Intl.NumberFormat().format(value)}</p>
  const metric = (key: string, state: ModuleDataState, value: number | undefined, hint: ReactNode, monetary = false) => <div key={key} className="min-w-0 space-y-0.5 px-4 py-2.5 [overflow-wrap:anywhere]" data-testid={sectionId(key)}>
    <h3 className="text-xs font-semibold leading-5 text-muted-foreground">{label(key)}</h3>
    {state.status === "ready" && value !== undefined ? <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5"><p className={`${workspaceStyles.metricValue} min-w-0 text-xl leading-6`}>{monetary ? formatValue(value) : new Intl.NumberFormat().format(value)}</p>{hint}</div> : <SourceNotice state={state} />}
  </div>
  const tableHead = (first: string, second: string) => <thead><tr className="border-b"><th scope="col" className="py-3 pr-3 text-left font-medium">{first}</th><th scope="col" className="py-3 text-right font-medium">{second}</th></tr></thead>
  const chart = (widget: AreaChartWidget | BarChartWidget, state: ModuleDataState, hint: string, table: ReactNode, current = false) => <section className={`${workspaceStyles.surface} min-w-0 p-(--panel-padding) sm:p-5`} aria-label={widget.title} data-testid={widget.id}>
    <p className="mb-3 text-xs leading-5 text-muted-foreground">{hint}</p>
    {state.status === "ready" ? <>
      <DashboardWidgetRenderer widget={widget} widthClass="min-w-0" emptyMessage={t("moduleInsights.zero")} exportProvenance={reportExportSourceProvenance({ organizationId: input.organizationId, companyId: input.companyId, dashboardId: `${input.module}-overview`, widgetId: widget.id, model: model.definition.model, domain: JSON.stringify({ currencyId: model.monetary ? model.selectedId : null, basis: current ? "current-record-states" : "current-eligible-records-by-creation-or-order-date", eligibleStates: current ? model.definition.states : model.definition.eligible, dateField: current ? null : model.definition.dateField, measure: current || !model.monetary ? "count" : input.module === "crm" ? "expectedRevenue" : input.module === "expenses" ? "totalAmount" : "amountTotal" }), groupBy: current ? "state" : model.period.value?.months[0]?.unit, timeZone: model.timeZone, period: current ? undefined : serializeHistoryPeriod(period), dateField: current ? undefined : model.definition.dateField, endExclusive: !current, startMs: current ? model.asOfMs : model.bounds.startMs ?? undefined, endMs: current ? model.asOfMs : model.bounds.endMs ?? undefined })} />
      <details><summary className="flex pointer-coarse:min-h-11 w-fit cursor-pointer items-center rounded-sm text-xs font-medium focus-visible:outline-2 focus-visible:outline-ring">{t("moduleInsights.viewData")}</summary><div className="max-h-80 overflow-auto"><table className="w-full min-w-72 text-xs tabular-nums"><caption className="sr-only">{widget.title}</caption>{table}</table></div></details>
    </> : <><h3 className={`${workspaceStyles.sectionTitle} mb-3`}>{widget.title}</h3><SourceNotice state={state} /></>}
  </section>
  const browseHref = `/${input.module}?tab=${insightDefinitions[input.module].tab}&period=${encodeURIComponent(serializeHistoryPeriod(period))}&periodTimeZone=${encodeURIComponent(model.timeZone)}&filter=${encodeURIComponent(`companyId:${String(input.companyId)}`)}${model.monetary && model.selectedId ? `&filter=${encodeURIComponent(`${input.module === "crm" ? "companyCurrencyId" : "currencyId"}:${model.selectedId}`)}` : ""}`
  const linkClass = "inline-flex max-w-full min-h-8 py-1 [overflow-wrap:anywhere] pointer-coarse:min-h-11 items-center justify-between gap-2 rounded-md border border-ctl-border bg-card px-2.5 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
  const metricCards = [
    { key: "currentValue", content: metric("currentValue", model.totals.state, model.totals.value?.amount, <p className="text-xs leading-5 text-muted-foreground">{t("moduleInsights.currentHint")}</p>, true) },
    { key: "currentCount", content: metric("currentCount", model.counts.state, model.counts.value?.current, <p className="text-xs leading-5 text-muted-foreground">{t("moduleInsights.currentHint")}</p>) },
    { key: "periodValue", content: metric("periodValue", model.period.state, model.period.value?.current, model.period.value && model.period.value.previous != null && <div className={isComparing ? "space-y-0.5 rounded-sm bg-muted/60 px-2 py-1 text-xs leading-5 tabular-nums text-foreground ring-1 ring-border/60" : "space-y-1 text-xs leading-5 text-muted-foreground"}><p className={isComparing ? "font-medium" : undefined}>{model.period.value.percent === null ? t("moduleInsights.noBaseline") : `${model.period.value.percent > 0 ? "+" : ""}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(model.period.value.percent)}% ${t("moduleInsights.vsPrevious")}`}</p><p className={isComparing ? "text-muted-foreground" : undefined}>{t("moduleInsights.previous")}: {formatValue(model.period.value.previous)}</p></div>, true) },
    { key: "periodCount", content: metric("periodCount", model.periodCounts.state, model.periodCounts.value?.current, previous(model.periodCounts.value?.previous)) },
  ]
  const interval = model.period.value?.months[0]?.unit
  const trendHint = interval ? `${label("trendHint")} ${t(`moduleInsights.interval.${interval}`)}` : label("trendHint")
  const trendContent = chart(trend, model.period.state, trendHint, <>{tableHead(t("common.historyPeriod.label", { defaultValue: "Date range" }), label("measure"))}<tbody>{model.period.value?.months.map((point) => <tr key={point.startMs} className="border-b last:border-0"><th scope="row" className="py-3 pr-3 text-left font-normal">{point.label}</th><td className="py-3 text-right">{formatValue(point.value)}</td></tr>)}</tbody></>)
  const breakdownContent = chart(breakdown, model.counts.state, t("moduleInsights.distributionHint"), <>{tableHead(t("moduleInsights.state"), t("moduleInsights.records"))}<tbody>{model.counts.value?.states.map((point) => <tr key={point.status} className="border-b last:border-0"><th scope="row" className="py-3 pr-3 text-left font-normal">{status(point.status)}</th><td className="py-3 text-right">{point.count}</td></tr>)}</tbody></>, true)
  const actionsContent = (
    <div id={sectionId("actions")} className="scroll-mt-24 space-y-5">
      {quickSections.length > 0 && (
        <div className="space-y-2">
          <DashboardGrid sections={quickSections} />
          {hasCompanyForecast && <p className="text-xs leading-5 text-muted-foreground">{t("moduleInsights.forecastHint")}</p>}
        </div>
      )}
      {actionReadback}
      <section aria-labelledby={sectionId("queues")} className="space-y-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={sectionId("queues")} className="text-base font-semibold tracking-tight">{t("moduleInsights.actions")}</h2>
            {model.queues.value && (
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" title={t("moduleInsights.queueHint")}>
                <span className="size-1.5 rounded-full bg-success" aria-hidden="true" />Live
              </span>
            )}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">{t("moduleInsights.queueHint")}</p>
        </div>
        {model.queues.value ? (
          <div className={workspaceStyles.surface}>
            <div
              role="group"
              aria-labelledby={sectionId("queues")}
              className="flex flex-wrap border-b border-divider px-2"
            >
              {model.queues.value.map((queue) => {
                const selected = shownQueue?.key === queue.key
                return (
                  <Button
                    key={queue.key}
                    type="button"
                    variant="ghost"
                    data-active={selected || undefined}
                    aria-pressed={selected}
                    aria-controls={sectionId("queue-records")}
                    data-testid={sectionId(`queue-${queue.key}`)}
                    onClick={() => setQueueKey(queue.key)}
                    className={`${workspaceStyles.tabTrigger} justify-start gap-2 text-start hover:bg-transparent aria-pressed:bg-transparent`}
                  >
                    <span className="min-w-0 [overflow-wrap:anywhere]">{status(queue.key)}</span>
                    <span className="min-w-5 shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-center text-xs font-semibold tabular-nums group-aria-pressed/button:bg-primary/15 group-aria-pressed/button:text-primary">
                      {queue.records.length}
                    </span>
                  </Button>
                )
              })}
            </div>
            <div
              id={sectionId("queue-records")}
              role="region"
              aria-label={shownQueue ? status(shownQueue.key) : t("moduleInsights.actions")}
              data-testid={sectionId("queue-records")}
              className="px-4 pb-2 pt-3"
            >
              <p className="mb-1 text-xs leading-5 text-muted-foreground">{t("moduleInsights.firstFive")}</p>
              {shownQueue?.records.length ? (
                <ul className="divide-y divide-divider">
                  {shownQueue.records.slice(0, 5).map((record) => (
                    <li key={record.id}>
                      <Link
                        className="flex min-h-9 items-center justify-between gap-2 py-2 text-sm font-medium hover:text-primary focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-11"
                        href={insightRecordHref(input.module, record.id)}
                      >
                        <span className="min-w-0 [overflow-wrap:anywhere]">{record.name}</span>
                        <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-3 text-sm text-muted-foreground">{t("moduleInsights.queueEmpty")}</p>
              )}
            </div>
          </div>
        ) : <SourceNotice state={model.queues.state} />}
        <div className="flex flex-wrap gap-2">
          <Link className={linkClass} href={browseHref}>
            {model.monetary && !model.selectedId ? t("moduleInsights.browseRecords") : label("browse")}
            <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
          </Link>
          {model.definition.more.map((tab) => (
            <Link key={tab} className={linkClass} href={`/${input.module}?tab=${tab}`}>
              {t(`moduleInsights.workspaces.${tab === "operations" && input.module === "expenses" ? "captureReceipt" : tab}`)}
              <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          ))}
        </div>
        {input.module === "sales" && (
          <details>
            <summary className="flex pointer-coarse:min-h-11 w-fit cursor-pointer items-center rounded-sm text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">
              {t("moduleInsights.moreQueues")}
            </summary>
            <nav aria-label={t("moduleInsights.moreQueues")} className="flex flex-wrap gap-2 pt-2">
              {[
                ["credit_holds", "creditHolds"], ["returns_receive", "returnsToReceive"], ["open_deliveries", "openDeliveries"],
                ["commissions_to_accrue", "commissionsToAccrue"], ["commissions_accrued", "commissionsAccrued"], ["commissions_settled", "commissionsSettled"],
              ].map(([queue, key]) => (
                <Link key={queue} className={linkClass} href={`/sales?tab=ops&queue=${queue}`}>
                  {t(`sales.dashboard.queues.${key}`)}
                  <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" />
                </Link>
              ))}
            </nav>
          </details>
        )}
      </section>
    </div>
  )
  const recentContent = <section aria-labelledby={sectionId("recent")} className={`${workspaceStyles.surface} min-w-0 space-y-3 p-(--panel-padding) sm:p-5`}><h2 id={sectionId("recent")} className={workspaceStyles.sectionTitle}>{t("moduleInsights.recent")}</h2><p className="text-xs text-muted-foreground">{t("moduleInsights.recentHint")}</p>{model.recent.value ? <ul className="divide-y">{model.recent.value.length ? model.recent.value.map((record) => <li key={record.id}><Link className="flex pointer-coarse:min-h-11 flex-wrap items-center justify-between gap-2 rounded-sm py-3 text-sm hover:text-primary focus-visible:outline-2 focus-visible:outline-ring" href={insightRecordHref(input.module, record.id)}><span className="min-w-0 break-words">{record.name}</span><span className="text-xs text-muted-foreground">{status(record.status)} · {date(record.time)}</span></Link></li>) : <li className="py-3 text-sm text-muted-foreground">{t("moduleInsights.queueEmpty")}</li>}</ul> : <SourceNotice state={model.recent.state} />}</section>
  const compositionSections: DashboardSection[] = [
    ...metricCards.map(({ key, content }) => createPageContentSection({ id: sectionId(key), title: label(key), kind: "kpi", content: <div className={workspaceStyles.surface}>{content}</div>, width: "1/4" })),
    createPageContentSection({ id: sectionId("trend"), title: trend.title, kind: "chart", content: trendContent, width: "1/2" }),
    createPageContentSection({ id: sectionId("states"), title: breakdown.title, kind: "chart", content: breakdownContent, width: "1/2" }),
    ...curatedDomainSections,
    createPageContentSection({ id: sectionId("actions"), title: t("moduleInsights.actions"), content: actionsContent }),
    createPageContentSection({ id: sectionId("recent"), title: t("moduleInsights.recent"), kind: "table", content: recentContent }),
  ]
  return <div className="@container/insights min-w-0 space-y-6 [&_button]:pointer-coarse:min-h-11 [&_button]:pointer-coarse:min-w-11" data-testid={`module-insights-${input.module}`}>
    <section
      id={hideTitle ? sectionId("overview") : undefined}
      aria-labelledby={hideTitle ? undefined : sectionId("overview")}
      aria-label={hideTitle ? label("title") : undefined}
      className={hideTitle ? "scroll-mt-24 space-y-3" : "space-y-3"}
    >
      <div className="flex flex-wrap items-center justify-between gap-3"><div className="min-w-0 space-y-0.5">{!hideTitle && <h2 id={sectionId("overview")} className="flex scroll-mt-24 items-center gap-2 text-base font-semibold tracking-tight"><ChartNoAxesCombined aria-hidden="true" className="size-4 text-primary" />{label("title")}</h2>}<p className={workspaceStyles.sectionDescription}>{label("description")}</p></div>
        <div className="flex flex-wrap items-center gap-2">{model.monetary && <Select
          value={model.selectedId || "__none__"}
          onValueChange={(nextValue) => {
            setCurrencyId(nextValue === "__none__" ? undefined : nextValue)
            setQueueKey(undefined)
          }}
        >
          <SelectTrigger
            aria-label={t("moduleInsights.currency")}
            className="h-8 w-auto min-w-[7.5rem] rounded-md border-ctl-border bg-card px-2.5 text-sm font-medium"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {!model.currency && (
              <SelectItem value={model.selectedId || "__none__"}>
                {t("moduleInsights.unknownCurrency")}
              </SelectItem>
            )}
            {model.currencies.map((currency) => (
              <SelectItem key={currency.id} value={String(currency.id)}>
                {currency.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>}
          <HistoryPeriodSelect value={period} onChange={setPeriod} timeZone={model.timeZone} label={t("moduleInsights.period")} enableShortcuts showCompare compare={comparePrevious} onCompareChange={setComparePrevious} />
        </div>
      </div>
      {invalidPeriod && <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-destructive"><p>{t("common.historyPeriod.invalidLink", { defaultValue: "This link has an invalid date range. Choose a valid period to inspect records." })}</p><Button type="button" variant="outline" size="sm" onClick={() => setPeriod("all")}>{t("common.historyPeriod.clear", { defaultValue: "Clear date range" })}</Button></div>}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
        <span>{model.bounds.startMs == null || model.bounds.endMs == null
          ? t("common.historyPeriod.all", { defaultValue: "All history" })
          : `${date(model.bounds.startMs)} – ${date(model.bounds.endMs - 1)}`}
          {model.previousBounds?.startMs != null && model.previousBounds.endMs != null && <> · {t("moduleInsights.comparedWith")} {date(model.previousBounds.startMs)} – {date(model.previousBounds.endMs - 1)}</>}
          {` · ${model.timeZone}`}
        </span>
        <details className="inline-block">
          <summary className="cursor-pointer list-none font-medium text-muted-foreground underline decoration-dotted underline-offset-4 hover:text-foreground">
            {t("moduleInsights.basisLabel", { defaultValue: "Calculation basis" })}
          </summary>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">{label("basis")}</p>
        </details>
      </div>
      {isComparing && model.previousBounds?.startMs != null && model.previousBounds.endMs != null && (
        <div
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-(--panel-radius) border border-border bg-muted/40 px-3 py-1.5 text-xs leading-5 text-muted-foreground"
          data-testid={sectionId("compare-summary")}
        >
          <span className="font-medium text-foreground">
            {t("common.historyPeriod.comparingPrevious", { defaultValue: "Comparing against previous equivalent window" })}
          </span>
          <span className="tabular-nums">
            {date(model.previousBounds.startMs)} – {date(model.previousBounds.endMs - 1)}
          </span>
          {model.period.state.status === "ready" && model.period.value && model.period.value.previous != null && (
            <span className="tabular-nums text-foreground">
              {label("periodValue")}:{" "}
              {model.period.value.percent === null
                ? t("moduleInsights.noBaseline")
                : `${model.period.value.percent > 0 ? "+" : ""}${new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(model.period.value.percent)}% (${t("moduleInsights.previous")}: ${formatValue(model.period.value.previous)})`}
            </span>
          )}
          {model.periodCounts.state.status === "ready" && model.periodCounts.value && model.periodCounts.value.previous != null && (
            <span className="tabular-nums text-foreground">
              {label("periodCount")}: {t("moduleInsights.previous")}: {new Intl.NumberFormat().format(model.periodCounts.value.previous)}
            </span>
          )}
        </div>
      )}
    </section>
    <ModulePageComposition moduleId={input.module} pageId="dashboard" title={label("title")} sections={compositionSections} sourceModel={insightDefinitions[input.module].model}
      historyBounds={invalidPeriod ? null : model.bounds}
      savedWidgetScopeNote={t("pageComposition.savedWidgetScope", { defaultValue: "Saved widgets follow the operating company and date range, with their own model, date field and filters. Currency and queue selections above apply to the built-in insights." })}
    >
      <div className="space-y-5">
        <nav aria-label={t("moduleInsights.sections")} className="flex flex-wrap gap-1.5">{["overview", "insights", "actions"].map((key) => <a className="inline-flex h-7 items-center rounded-sm px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground" key={key} href={`#${sectionId(key)}`}>{t(`moduleInsights.${key}`)}</a>)}</nav>
        <div className={`${workspaceStyles.surface} grid min-w-0 grid-cols-1 divide-y divide-divider @min-[34rem]/insights:grid-cols-2 @min-[34rem]/insights:divide-y-0 @min-[64rem]/insights:grid-cols-4 @min-[34rem]/insights:[&>div:nth-child(-n+2)]:border-b @min-[64rem]/insights:[&>div:nth-child(-n+2)]:border-b-0 @min-[34rem]/insights:[&>div:nth-child(even)]:border-s @min-[64rem]/insights:[&>div:nth-child(3)]:border-s`}>
          {metricCards.map(({ content }) => content)}
        </div>
        <section aria-labelledby={sectionId("insights")} className="space-y-4">
          <h2 id={sectionId("insights")} className="scroll-mt-24 text-base font-semibold tracking-tight">{t("moduleInsights.insights")}</h2>
          <div className="grid min-w-0 gap-5 @min-[60rem]/insights:grid-cols-2">{trendContent}{breakdownContent}</div>
          {curatedDomainSections.length > 0 && <DashboardGrid sections={curatedDomainSections} />}
        </section>
        {actionsContent}
        {recentContent}
      </div>
    </ModulePageComposition>
  </div>
}
