"use client"

import { useId, useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import type { HistoryBounds } from "@lumiere/erp-shared/history-period"
import { Button, Input, Label, DashboardWidgetRenderer, resolveStoredDashboard } from "@lumiere/ui"
import { Checkbox } from "@lumiere/ui/components/checkbox"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lumiere/ui/components/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import {
  QUERY_RESOURCE_KEYS,
  RESOURCE_REGISTRY,
} from "@lumiere/stdb/generated/query-registry"
import {
  useAddWidgetToDashboard,
  useCreateDashboardWidget,
} from "@lumiere/query-hooks/hooks/reports"
import { SHOP_SALES_MODEL } from "@lumiere/ui/lib/stored-dashboard-drill-target"
import { useDashboardDrill } from "@/hooks/use-dashboard-drill"
import { useStoredDashboardDataSources } from "@/hooks/use-stored-dashboard-data-sources"
import { Plus, Save, Trash2 } from "lucide-react"
import { queryBuilderSourceState } from "./query-builder-source-state"
import type { QueryBuilderDraft } from "./query-builder-definition"
import {
  humanize,
  buildQueryBuilderDomain,
  discoverQueryBuilderFields,
  storedDashboardBindingConfiguration,
  type QueryBuilderFilterOp,
  type QueryBuilderFilterRow,
} from "./query-builder-semantics"

export type QueryBuilderStatus = {
  kind: "ok" | "error"
  message: string
  href?: string
}

export type QueryBuilderProps = {
  organizationId: bigint
  companyId?: bigint
  dashboards: readonly { id: string | number | bigint; name?: string }[]
  status: QueryBuilderStatus | null
  onStatusChange: (status: QueryBuilderStatus | null) => void
  /** Remount the editor for a new request; initial settings never replace dirty edits. */
  initialDraft?: QueryBuilderDraft
  initialKind?: WidgetKind
  initialModel?: string
  pageTitle?: string
  historyBounds?: HistoryBounds | null
  timeZone?: string
  onCreated?: (widgetId: string) => void | Promise<void>
}

type WidgetKind = "kpi" | "chart" | "table"
const FILTER_OPS: Array<{ value: QueryBuilderFilterOp; label: string }> = [
  { value: "eq", label: "=" },
  { value: "ne", label: "≠" },
  { value: "gt", label: ">" },
  { value: "gte", label: "≥" },
  { value: "lt", label: "<" },
  { value: "lte", label: "≤" },
  { value: "in", label: "in (comma-separated)" },
]

const AGGREGATIONS = ["count", "sum", "avg", "min", "max"] as const
const CHART_TYPES = ["bar", "line", "area", "pie"] as const

/** Tables that make no sense as self-serve widget sources. */
const EXCLUDED_TABLES = new Set(["field_permission", "ai_reducer_allowlist", "record_custom_field_value"])

export function QueryBuilder({
  organizationId,
  companyId,
  dashboards,
  status,
  onStatusChange,
  initialDraft,
  initialModel,
  initialKind,
  pageTitle,
  historyBounds,
  timeZone,
  onCreated,
}: QueryBuilderProps) {
  const { t } = useTranslation()
  const id = useId()
  const { identity } = useErpSession()

  const [model, setModel] = useState(() => initialDraft?.model ?? (
    initialModel && !EXCLUDED_TABLES.has(initialModel) &&
      QUERY_RESOURCE_KEYS.some(key => RESOURCE_REGISTRY[key]?.table === initialModel)
      ? initialModel : ""
  ))
  const [widgetKind, setWidgetKind] = useState<WidgetKind>(initialDraft?.kind ?? initialKind ?? "chart")
  const [aggregation, setAggregation] = useState<string>(initialDraft?.aggregation ?? "count")
  const [aggField, setAggField] = useState(initialDraft?.measureField ?? "")
  const [groupBy, setGroupBy] = useState(initialDraft?.groupBy ?? "")
  const [chartType, setChartType] = useState<string>(initialDraft?.chartType ?? "bar")
  const [displayFields, setDisplayFields] = useState<string[]>(initialDraft?.fields ?? [])
  const [filters, setFilters] = useState<QueryBuilderFilterRow[]>(initialDraft?.filters ?? [])
  const [timeField, setTimeField] = useState(initialDraft?.timeField ?? "")
  const [sortField, setSortField] = useState(initialDraft?.sortField ?? "")
  const [sortDir, setSortDir] = useState<"asc" | "desc">(initialDraft?.sortDirection ?? "desc")
  const [limit, setLimit] = useState(initialDraft?.limit ?? "10")
  const [name, setName] = useState(initialDraft?.name ?? "")
  const [attachDashboardId, setAttachDashboardId] = useState("")
  const saveAttemptRef = useRef<{ fingerprint: string; requestId: string } | null>(null)
  const savingRef = useRef(false)
  const [isSaving, setIsSaving] = useState(false)

  const createWidget = useCreateDashboardWidget(organizationId)
  const addWidgetToDashboard = useAddWidgetToDashboard(organizationId)

  const modelOptions = useMemo(
    () =>
      [...new Set(
        QUERY_RESOURCE_KEYS.map((key) => RESOURCE_REGISTRY[key]?.table ?? "")
          .filter((table) => table && !EXCLUDED_TABLES.has(table)),
      )]
        .sort()
        .map((table) => ({ value: table, label: humanize(table) })),
    [],
  )

  const models = useMemo(() => (model ? [model] : []), [model])
  const modelTriggerRef = useRef<HTMLButtonElement>(null)
  const { dataSources, sourceStates, customDimensions, canReadShopSales, saleOrderCustomFields = [], isRefreshing, retry } =
    useStoredDashboardDataSources(organizationId, models, {
      companyId: companyId?.toString(),
      identity: identity ?? undefined,
      includeSaleOrderCustomFields: true,
    })
  const rows = useMemo(() => (model ? dataSources[model] ?? [] : []), [dataSources, model])
  const sourceState = queryBuilderSourceState(
    model,
    sourceStates[model],
    isRefreshing,
  )
  const sourceMessage = model ? sourceStates[model]?.message : undefined

  const fields = useMemo(() => discoverQueryBuilderFields(rows), [rows])
  const groupFields = aggregation === "count"
    ? [...fields, ...saleOrderCustomFields.map(({ key, label }) => ({ field: key, label }))]
    : fields
  const numericFields = useMemo(() => fields.filter((field) => field.kind === "measure"), [fields])
  const timestampFields = useMemo(
    () => fields.filter((field) => field.kind === "timestamp"),
    [fields],
  )

  const domain = useMemo(() => buildQueryBuilderDomain(filters), [filters])

  const sortOrder = useMemo(() => {
    if (!sortField) return undefined
    return JSON.stringify({ [sortField]: sortDir })
  }, [sortField, sortDir])

  const widgetFields = useMemo(() => {
    if (widgetKind === "table") return displayFields
    if (aggregation !== "count" && aggField) return [aggField]
    return []
  }, [widgetKind, displayFields, aggregation, aggField])

  const bindingConfiguration = useMemo(
    () => storedDashboardBindingConfiguration(timeField, aggregation === "count" ? "" : aggField),
    [timeField, aggregation, aggField],
  )

  const { drillScope } = useDashboardDrill(identity, organizationId.toString(), companyId?.toString())
  const previewResolution = useMemo(() => {
    if (!model || historyBounds === null) return null
    if (widgetKind === "chart" && !groupBy) return null
    if (widgetKind === "table" && displayFields.length === 0) return null

    const syntheticRow: Record<string, unknown> = {
      id: 0,
      name: name.trim() || t("reports.queryBuilder.preview"),
      widgetType: widgetKind === "kpi" ? "Kpi" : widgetKind === "chart" ? "Chart" : "Table",
      model,
      fields: widgetFields,
      groupBy: groupBy || undefined,
      aggregation,
      chartType: widgetKind === "chart" ? chartType : undefined,
      configuration: bindingConfiguration,
      domain,
      sortOrder,
      limit: Number(limit) > 0 ? Number(limit) : 10,
      width: 12,
      positionX: 0,
      positionY: 0,
      isActive: true,
    }

    return resolveStoredDashboard([syntheticRow], [0], dataSources, {
      drillScope: model === SHOP_SALES_MODEL ? drillScope : undefined,
      sourceStates,
      customDimensions,
      timeZone,
      startMs: historyBounds?.startMs ?? undefined,
      endMs: historyBounds?.endMs ?? undefined,
    })
  }, [
    model,
    widgetKind,
    groupBy,
    displayFields,
    name,
    widgetFields,
    aggregation,
    chartType,
    bindingConfiguration,
    domain,
    sortOrder,
    limit,
    dataSources,
    sourceStates,
    customDimensions,
    historyBounds,
    timeZone,
    drillScope,
    t,
  ])

  const previewWidget = previewResolution?.widgets[0] ?? null

  const canSave = Boolean(
    name.trim() &&
    previewWidget &&
    (aggregation === "count" || Boolean(aggField)) &&
    (sourceState === "ready" || sourceState === "empty") &&
    (previewResolution?.state === "ready" || previewResolution?.state === "empty") &&
    !createWidget.isPending && !isSaving,
  )

  const handleModelChange = (next: string) => {
    setModel(next)
    setAggField("")
    setGroupBy("")
    setDisplayFields([])
    setFilters([])
    setTimeField("")
    setSortField("")
    if (next === SHOP_SALES_MODEL) {
      setName(t("reports.chartRecords.daily"))
      setWidgetKind("chart")
      setChartType("bar")
      setAggregation("sum")
      setAggField("amount_rwf")
      setGroupBy("day_product")
      setTimeField("sale_date")
      setSortField("day_product")
      setSortDir("desc")
    } else if (model === SHOP_SALES_MODEL) {
      setAggregation("count")
      setName("")
    }
    onStatusChange(null)
  }

  const toggleDisplayField = (field: string) => {
    setDisplayFields((prev) =>
      prev.includes(field) ? prev.filter((f) => f !== field) : [...prev, field],
    )
  }

  const handleSourceRetry = async () => {
    await retry()
    modelTriggerRef.current?.focus()
  }

  const handleSave = async () => {
    if (!canSave || savingRef.current) return
    savingRef.current = true
    setIsSaving(true)
    onStatusChange(null)
    const widgetInput = {
      name: name.trim(),
      companyId: companyId?.toString() ?? "",
      widgetType: widgetKind,
      dataSource: model,
      fields: widgetFields,
      domain,
      groupBy: groupBy || undefined,
      aggregation,
      config: bindingConfiguration,
      chartType: widgetKind === "chart" ? chartType : undefined,
      sortOrder,
      limit,
      width: 6,
      height: 300,
    }
    const fingerprint = JSON.stringify(widgetInput)
    const priorAttempt = saveAttemptRef.current
    const requestId =
      priorAttempt?.fingerprint === fingerprint
        ? priorAttempt.requestId
        : globalThis.crypto.randomUUID()
    saveAttemptRef.current = { fingerprint, requestId }

    try {
      const created = await createWidget.mutateAsync({
        ...widgetInput,
        creationRequestId: requestId,
      })

      if (onCreated) {
        await onCreated(String(created.ref.id))
        saveAttemptRef.current = null
        return
      }

      if (attachDashboardId) {
        const attached = await addWidgetToDashboard.mutateAsync({
          dashboardId: attachDashboardId,
          widgetId: created.ref.id,
        })
        saveAttemptRef.current = null
        onStatusChange({
          kind: "ok",
          message: t("reports.queryBuilder.savedAttached", { name: name.trim() }),
          href: attached.ref.href,
        })
        return
      }
      saveAttemptRef.current = null
      onStatusChange({
        kind: "ok",
        message: t("reports.queryBuilder.saved", { name: name.trim() }),
        href: created.ref.href,
      })
    } catch (e) {
      onStatusChange({ kind: "error", message: e instanceof Error ? e.message : String(e) })
    } finally {
      savingRef.current = false
      setIsSaving(false)
    }
  }

  return (
    <div className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,30rem),1fr))] gap-4" data-testid="query-builder">
      <Card>
        <CardHeader>
          <CardTitle>{t("reports.queryBuilder.title")}</CardTitle>
          <CardDescription>{t("reports.queryBuilder.description")}</CardDescription>
        </CardHeader>
        <CardContent className="@container/query-form min-w-0 space-y-4">
          <div className="grid min-w-0 gap-4 @min-[26rem]/query-form:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-model`}>{t("reports.queryBuilder.model")}</Label>
              <Select value={model} onValueChange={handleModelChange}>
                <SelectTrigger id={`${id}-model`} ref={modelTriggerRef} data-testid="qb-model">
                  <SelectValue placeholder={t("reports.queryBuilder.modelPlaceholder")} />
                </SelectTrigger>
                <SelectContent className="max-h-72">
                  {canReadShopSales && (
                    <SelectItem value={SHOP_SALES_MODEL}>{t("reports.chartRecords.daily")}</SelectItem>
                  )}
                  {modelOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {sourceState === "loading" ? (
                <p
                  className="text-xs text-muted-foreground"
                  role="status"
                  data-testid="qb-source-loading"
                >
                  {t("common.loading", "Loading…")}
                </p>
              ) : sourceState === "refreshing" ? (
                <p
                  className="text-xs text-muted-foreground"
                  role="status"
                  data-testid="qb-source-refreshing"
                >
                  {t("reports.queryBuilder.sourceRefreshing")}
                </p>
              ) : sourceState === "denied" || sourceState === "error" || sourceState === "unavailable" ? (
                <div
                  className="space-y-2 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm"
                  role="alert"
                  data-testid={sourceState === "denied" ? "qb-source-denied" : "qb-source-error"}
                >
                  <p>
                    {sourceState === "denied"
                      ? t("reports.queryBuilder.sourceDenied")
                      : sourceMessage ?? t("reports.queryBuilder.sourceError")}
                  </p>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => void handleSourceRetry()}
                    data-testid="qb-source-retry"
                  >
                    {t("reports.queryBuilder.retrySource")}
                  </Button>
                </div>
              ) : sourceState === "partial" ? (
                <p
                  className="text-xs text-destructive"
                  role="alert"
                  data-testid={`qb-source-${sourceState}`}
                >
                  {sourceMessage ?? t(`reports.queryBuilder.sourceStates.${sourceState}`)}
                </p>
              ) : sourceState === "empty" || sourceState === "ready" ? (
                <p
                  className="text-xs text-muted-foreground"
                  role="status"
                  data-testid="qb-source-row-count"
                >
                  {t("reports.queryBuilder.rowsLoaded", { count: rows.length })}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${id}-widget-type`}>{t("reports.queryBuilder.widgetType")}</Label>
              <Select value={widgetKind} onValueChange={(v) => setWidgetKind(v as WidgetKind)}>
                <SelectTrigger id={`${id}-widget-type`} data-testid="qb-widget-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="kpi">{t("reports.queryBuilder.widgetTypes.kpi")}</SelectItem>
                  <SelectItem value="chart">{t("reports.queryBuilder.widgetTypes.chart")}</SelectItem>
                  <SelectItem value="table">{t("reports.queryBuilder.widgetTypes.table")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          {widgetKind !== "table" ? (
            <div className="grid min-w-0 gap-4 @min-[26rem]/query-form:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-aggregation`}>{t("reports.queryBuilder.aggregation")}</Label>
                <Select value={aggregation} onValueChange={(value) => {
                  setAggregation(value)
                  if (value !== "count" && groupBy.startsWith("custom:")) setGroupBy("")
                }}>
                  <SelectTrigger id={`${id}-aggregation`} data-testid="qb-aggregation">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {AGGREGATIONS.map((agg) => (
                      <SelectItem key={agg} value={agg}>
                        {agg}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {aggregation !== "count" ? (
                <div className="space-y-1.5">
                  <Label htmlFor={`${id}-agg-field`}>{t("reports.queryBuilder.aggregationField")}</Label>
                  <Select value={aggField} onValueChange={setAggField}>
                    <SelectTrigger id={`${id}-agg-field`} data-testid="qb-agg-field">
                      <SelectValue placeholder="—" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {numericFields.map((f) => (
                        <SelectItem key={f.field} value={f.field}>
                          {f.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor={`${id}-time-field`}>{t("reports.queryBuilder.timeField")}</Label>
            <Select
              value={timeField || "__none__"}
              onValueChange={(value) => setTimeField(value === "__none__" ? "" : value)}
            >
              <SelectTrigger id={`${id}-time-field`} data-testid="qb-time-field">
                <SelectValue />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                <SelectItem value="__none__">{t("reports.queryBuilder.timeFieldNone")}</SelectItem>
                {timestampFields.map((field) => (
                  <SelectItem key={field.field} value={field.field}>
                    {field.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t("reports.queryBuilder.timeFieldDescription")}
            </p>
          </div>

          {widgetKind === "chart" ? (
            <div className="grid min-w-0 gap-4 @min-[26rem]/query-form:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-group-by`}>{t("reports.queryBuilder.groupBy")}</Label>
                <Select value={groupBy} onValueChange={setGroupBy}>
                  <SelectTrigger id={`${id}-group-by`} data-testid="qb-group-by">
                    <SelectValue placeholder="—" />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {groupFields.map((f) => (
                      <SelectItem key={f.field} value={f.field}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-chart-type`}>{t("reports.queryBuilder.chartType")}</Label>
                <Select value={chartType} onValueChange={setChartType}>
                  <SelectTrigger id={`${id}-chart-type`} data-testid="qb-chart-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {CHART_TYPES.map((type) => (
                      <SelectItem key={type} value={type}>
                        {humanize(type)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          ) : null}

          {widgetKind === "table" && fields.length > 0 ? (
            <div className="space-y-1.5">
              <p id={`${id}-display-fields`} className="text-sm font-medium">{t("reports.queryBuilder.displayFields")}</p>
              <div role="group" aria-labelledby={`${id}-display-fields`} className="grid max-h-48 gap-1.5 overflow-y-auto rounded-md border p-3 @min-[26rem]/query-form:grid-cols-2">
                {fields.map((f) => (
                  <label key={f.field} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={displayFields.includes(f.field)}
                      onCheckedChange={() => toggleDisplayField(f.field)}
                    />
                    {f.label}
                  </label>
                ))}
              </div>
            </div>
          ) : null}

          <div className="@container/filters space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium">{t("reports.queryBuilder.filters")}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1"
                disabled={fields.length === 0}
                onClick={() => setFilters((prev) => [...prev, { field: "", op: "eq", value: "" }])}
              >
                <Plus className="h-3.5 w-3.5" />
                {t("reports.queryBuilder.addFilter")}
              </Button>
            </div>
            {filters.map((filter, index) => (
              <div
                key={index}
                className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-end gap-2 @xl/filters:grid-cols-[minmax(0,1fr)_10rem_minmax(0,1fr)_auto]"
                data-testid="qb-filter-row"
              >
                <div className="min-w-0 space-y-1.5 col-span-2 @xl/filters:col-span-1">
                  <Label htmlFor={`${id}-filter-${index}-field`}>{t("reports.queryBuilder.filterField")}</Label>
                  <Select
                    value={filter.field}
                    onValueChange={(v) =>
                      setFilters((prev) => prev.map((f, i) => (i === index ? { ...f, field: v } : f)))
                    }
                  >
                    <SelectTrigger id={`${id}-filter-${index}-field`}>
                      <SelectValue placeholder="—" />
                    </SelectTrigger>
                    <SelectContent className="max-h-72">
                      {fields.map((f) => (
                        <SelectItem key={f.field} value={f.field}>
                          {f.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-1.5 col-span-2 @xl/filters:col-span-1">
                  <Label htmlFor={`${id}-filter-${index}-operator`}>{t("reports.queryBuilder.filterOperator")}</Label>
                  <Select
                    value={filter.op}
                    onValueChange={(v) =>
                      setFilters((prev) =>
                        prev.map((f, i) =>
                          i === index ? { ...f, op: v as QueryBuilderFilterOp } : f,
                        ),
                      )
                    }
                  >
                    <SelectTrigger id={`${id}-filter-${index}-operator`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {FILTER_OPS.map((op) => (
                        <SelectItem key={op.value} value={op.value}>
                          {op.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor={`${id}-filter-${index}-value`}>{t("reports.queryBuilder.filterValue")}</Label>
                  <Input
                    id={`${id}-filter-${index}-value`}
                    className="min-w-0"
                    value={filter.value}
                    onChange={(e) =>
                      setFilters((prev) =>
                        prev.map((f, i) => (i === index ? { ...f, value: e.target.value } : f)),
                      )
                    }
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("reports.queryBuilder.removeFilter")}
                  onClick={() => setFilters((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>

          {widgetKind !== "kpi" ? (
            <div className="grid min-w-0 gap-4 @min-[28rem]/query-form:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-sort-field`}>{t("reports.queryBuilder.sortBy")}</Label>
                <Select
                  value={sortField || "__none__"}
                  onValueChange={(v) => setSortField(v === "__none__" ? "" : v)}
                >
                  <SelectTrigger id={`${id}-sort-field`} data-testid="qb-sort-field">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    <SelectItem value="__none__">{t("reports.queryBuilder.sortNone")}</SelectItem>
                    {widgetKind === "chart" ? (
                      <SelectItem value="value">Value</SelectItem>
                    ) : null}
                    {fields.map((f) => (
                      <SelectItem key={f.field} value={f.field}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-sort-direction`}>{t("reports.queryBuilder.sortDirection")}</Label>
                <Select value={sortDir} onValueChange={(v) => setSortDir(v as "asc" | "desc")}>
                  <SelectTrigger id={`${id}-sort-direction`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asc">Ascending</SelectItem>
                    <SelectItem value="desc">Descending</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-limit`}>{t("reports.queryBuilder.limit")}</Label>
                <Input
                  id={`${id}-limit`}
                  type="number"
                  min={1}
                  max={100}
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                />
              </div>
            </div>
          ) : null}

          <div className="space-y-4 border-t pt-4">
            <div className="grid min-w-0 gap-4 @min-[26rem]/query-form:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>{t("reports.queryBuilder.widgetName")}</Label>
                <Input
                  id={`${id}-name`}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t("reports.queryBuilder.widgetNamePlaceholder")}
                  data-testid="qb-name"
                />
              </div>
              {!onCreated && <div className="space-y-1.5">
                <Label htmlFor={`${id}-attach-dashboard`}>{t("reports.queryBuilder.attachDashboard")}</Label>
                <Select
                  value={attachDashboardId || "__none__"}
                  onValueChange={(v) => setAttachDashboardId(v === "__none__" ? "" : v)}
                >
                  <SelectTrigger id={`${id}-attach-dashboard`} data-testid="qb-attach-dashboard">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    <SelectItem value="__none__">{t("reports.queryBuilder.attachNone")}</SelectItem>
                    {dashboards.map((dashboard) => (
                      <SelectItem key={String(dashboard.id)} value={String(dashboard.id)}>
                        {String(dashboard.name ?? dashboard.id)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>}
            </div>
            <Button
              type="button"
              className="gap-2"
              disabled={!canSave}
              onClick={() => void handleSave()}
              data-testid="qb-save"
            >
              <Save className="h-4 w-4" />
              {onCreated ? t("pageComposition.saveAndAdd", { defaultValue: "Save and add to page" }) : t("reports.queryBuilder.save")}
            </Button>
            {pageTitle && <p className="text-xs text-muted-foreground">{t("pageComposition.addingTo", { defaultValue: "Adding to {{page}}", page: pageTitle })}</p>}
            {status ? (
              <p
                role={status.kind === "ok" ? "status" : "alert"}
                className={
                  status.kind === "ok" ? "text-sm text-emerald-600" : "text-sm text-destructive"
                }
              >
                {status.href ? (
                  <a className="underline" href={status.href} data-testid="qb-result-link">
                    {status.message}
                  </a>
                ) : (
                  status.message
                )}
              </p>
            ) : null}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("reports.queryBuilder.preview")}</CardTitle>
        </CardHeader>
        <CardContent>
          {historyBounds === null ? (
            <p className="text-sm text-muted-foreground" role="status">
              {t("pageComposition.invalidPeriod", { defaultValue: "Choose a valid page date range to display this widget." })}
            </p>
          ) : sourceState === "loading" ? (
            <p
              className="text-sm text-muted-foreground"
              role="status"
              data-testid="qb-preview-loading"
            >
              {t("common.loading", "Loading…")}
            </p>
          ) : sourceState === "refreshing" ? (
            <p
              className="text-sm text-muted-foreground"
              role="status"
              data-testid="qb-preview-refreshing"
            >
              {t("reports.queryBuilder.sourceRefreshing")}
            </p>
          ) : sourceState === "error" ? (
            <p className="text-sm text-muted-foreground" data-testid="qb-preview-unavailable">
              {t("reports.queryBuilder.previewUnavailable")}
            </p>
          ) : sourceState === "empty" ? (
            <p
              className="text-sm text-muted-foreground"
              data-testid="qb-preview-empty"
            >
              {t("reports.queryBuilder.previewNoRows")}
            </p>
          ) : sourceState === "denied" || sourceState === "unavailable" || sourceState === "partial" ? (
            <p className="text-sm text-destructive" role="alert" data-testid={`qb-preview-${sourceState}`}>
              {sourceMessage ?? t(`reports.queryBuilder.sourceStates.${sourceState}`)}
            </p>
          ) : previewResolution?.issues[0] ? (
            <p className="text-sm text-destructive" role="alert">{previewResolution.issues[0].message}</p>
          ) : previewWidget ? (
            <div className="grid grid-cols-1 gap-4">
              <DashboardWidgetRenderer
                widget={previewWidget}
                widthClass="col-span-1"
                testId="qb-preview-widget"
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t("reports.queryBuilder.previewEmpty")}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
