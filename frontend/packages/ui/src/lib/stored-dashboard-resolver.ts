import { moduleHistoryTimestampMs } from "./module-history-filter"
import { isHistoryDate } from "@lumiere/erp-shared/history-period"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { normalizeDashboardModel, resolveDashboardModelResourceKey, tableNameForResourceKey } from "@lumiere/stdb/stored-dashboard-model-registry"
import { i18n as uiI18n } from "@lumiere/i18n"
import type { DashboardWidget, DiagnosticWidget, GridWidth } from "./dashboard-types"
import {
  SHOP_SALES_MODEL,
  chartRecordGroups,
  resolveStoredDashboardDrillTarget,
  type ChartDrillScope,
  type StoredDashboardDrillTarget,
} from "./stored-dashboard-drill-target"

type DashboardRecord = { [key: string]: unknown }

export type StoredDashboardDataSources = Record<string, Record<string, unknown>[]>

export type StoredDashboardSourceStatus =
  | "loading"
  | "ready"
  | "empty"
  | "denied"
  | "unavailable"
  | "partial"

export interface StoredDashboardSourceState {
  status: StoredDashboardSourceStatus
  rowCount: number
  message?: string
}

export type StoredDashboardSourceStates = Record<string, StoredDashboardSourceState>

export interface StoredDashboardResolverOptions {
  startMs?: number
  endMs?: number
  timeZone?: string
  sourceStates?: StoredDashboardSourceStates
  shopSalesFilters?: { shop: string; productKey: string }
  customDimensions?: StoredDashboardCustomDimensions
  drillScope?: ChartDrillScope
  onDrillTarget?: (target: StoredDashboardDrillTarget) => void
}

export type StoredDashboardCustomDimensions = Record<string, {
  fields: readonly string[]
  state: StoredDashboardSourceState
}>

export type StoredDashboardResolutionState =
  | "ready"
  | "empty"
  | "invalid-definition"
  | "denied"
  | "unavailable"
  | "partial"

export type StoredDashboardResolutionIssueKind =
  | "invalid-definition"
  | "source-loading"
  | "source-denied"
  | "source-unavailable"
  | "source-partial"
  | "missing-timestamp"
  | "missing-measure"

export interface StoredDashboardResolutionIssue {
  kind: StoredDashboardResolutionIssueKind
  widgetId: string
  model: string
  message: string
  rejectedRows?: number
}

export interface StoredDashboardResolution {
  widgets: DashboardWidget[]
  state: StoredDashboardResolutionState
  issues: StoredDashboardResolutionIssue[]
  sourceStates: StoredDashboardSourceStates
}

export interface StoredDashboardExportGate {
  allowed: boolean
  reason?: string
}

function scalarField(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if ("tag" in obj && typeof obj.tag === "string") return obj.tag
    if ("some" in obj) return scalarField(obj.some)
  }
  return String(value)
}

function snakeToCamel(key: string): string {
  return key.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
}

function rowField(row: Record<string, unknown>, key: string): unknown {
  if (key in row) return row[key]
  const camel = snakeToCamel(key)
  if (camel in row) return row[camel]
  return undefined
}

function isRecord(value: unknown): value is DashboardRecord {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

type DiagnosticCode = DiagnosticWidget["data"]["code"]
interface ResolutionFailure {
  code: DiagnosticCode
  message: string
  rejectedRows?: number
}
type ParseResult<T> =
  | { ok: true; value: T }
  | ({ ok: false } & ResolutionFailure)

const DOMAIN_OPERATORS = new Set(["$in", "$ne", "$gte", "$lte", "$gt", "$lt"])

function applyDomain(
  rows: Record<string, unknown>[],
  domain?: string | null,
): ParseResult<Record<string, unknown>[]> {
  if (!domain?.trim()) return { ok: true, value: rows }

  let parsed: unknown
  try {
    parsed = JSON.parse(domain)
  } catch {
    return { ok: false, code: "invalid-filter", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.thisWidgetHasAnInvalidPersistedFilter.message") } }
  }
  if (!isRecord(parsed)) {
    return { ok: false, code: "invalid-filter", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.thisWidgetHasAnInvalidPersistedFilter.message") } }
  }

  for (const [field, expected] of Object.entries(parsed)) {
    if (!field.trim()) return { ok: false, code: "invalid-filter", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.thisWidgetHasAnInvalidPersistedFilter.message") } }
    if (!isRecord(expected)) continue
    const entries = Object.entries(expected)
    if (entries.length === 0) {
      return { ok: false, code: "invalid-filter", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.message", { defaultValue: "The filter for {{field}} has no operator.", field: field }) } }
    }
    for (const [operator, operand] of entries) {
      if (!DOMAIN_OPERATORS.has(operator)) {
        return { ok: false, code: "invalid-operator", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.messagethisWidgetUsesAnUnsupportedFilterOperator", { defaultValue: "This widget uses an unsupported filter operator: {{operator}}.", operator: operator }) } }
      }
      if (operator === "$in" && !Array.isArray(operand)) {
        return { ok: false, code: "invalid-filter", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.messagetheInFilterForFieldMustUse", { defaultValue: "The $in filter for {{field}} must use an array.", field: field }) } }
      }
      if (
        ["$gte", "$lte", "$gt", "$lt"].includes(operator) &&
        !Number.isFinite(Number(operand))
      ) {
        return {
          ok: false,
          code: "invalid-filter",
          get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyDomain.messagethisWidgetHasANonNumericOperandFor", { defaultValue: "This widget has a non-numeric operand for {{operator}}.", operator: operator }) },
        }
      }
    }
  }

  return {
    ok: true,
    value: rows.filter((row) =>
      Object.entries(parsed).every(([key, expected]) => {
        const actual = scalarField(rowField(row, key))
        if (isRecord(expected)) {
          return Object.entries(expected).every(([operator, operand]) => {
            if (operator === "$in") {
              return (operand as unknown[]).map((value) => String(value)).includes(actual)
            }
            if (operator === "$ne") {
              return actual.toLowerCase() !== String(operand).toLowerCase()
            }
            const actualNumber = Number(actual)
            const operandNumber = Number(operand)
            if (!Number.isFinite(actualNumber) || !Number.isFinite(operandNumber)) return false
            if (operator === "$gte") return actualNumber >= operandNumber
            if (operator === "$lte") return actualNumber <= operandNumber
            if (operator === "$gt") return actualNumber > operandNumber
            return actualNumber < operandNumber
          })
        }
        return actual.toLowerCase() === String(expected).toLowerCase()
      }),
    ),
  }
}

interface StoredDashboardBindingV1 {
  version: 1
  timeField: string | null
  measureField: string | null
  /** Optional for measures whose currency is not stored in currency_id. */
  currencyField?: string | null
  missingTimestampPolicy: "reject"
  missingMeasurePolicy: "reject"
}

function parseBinding(raw: unknown): ParseResult<StoredDashboardBindingV1 | null> {
  const encoded = scalarField(raw).trim()
  if (!encoded) return { ok: true, value: null }
  try {
    const parsed = JSON.parse(encoded) as Partial<StoredDashboardBindingV1>
    if (
      parsed.version !== 1 ||
      (parsed.timeField != null && typeof parsed.timeField !== "string") ||
      (parsed.measureField != null && typeof parsed.measureField !== "string") ||
      (parsed.currencyField != null && typeof parsed.currencyField !== "string") ||
      parsed.missingTimestampPolicy !== "reject" ||
      parsed.missingMeasurePolicy !== "reject"
    ) {
      throw new Error("invalid binding")
    }
    return {
      ok: true,
      value: {
        version: 1,
        timeField: parsed.timeField?.trim() || null,
        measureField: parsed.measureField?.trim() || null,
        currencyField: parsed.currencyField?.trim() || null,
        missingTimestampPolicy: "reject",
        missingMeasurePolicy: "reject",
      },
    }
  } catch {
    return {
      ok: false,
      code: "invalid-binding",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.parseBinding.thisWidgetHasAnInvalidTimeOr.message") },
    }
  }
}

interface SortOrder {
  field: string
  direction: "asc" | "desc"
}

function parseSortOrder(raw: unknown): ParseResult<SortOrder | null> {
  if (raw == null || raw === "") return { ok: true, value: null }
  if (typeof raw !== "string" || !raw.trim()) {
    return { ok: false, code: "invalid-sort", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.parseSortOrder.theWidgetSortOrderMustBeA.message") } }
  }
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!isRecord(parsed) || Object.keys(parsed).length !== 1) {
      return { ok: false, code: "invalid-sort", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.parseSortOrder.theWidgetSortOrderMustContainOne.message") } }
    }
    const [field, direction] = Object.entries(parsed)[0]!
    const normalized = String(direction).toLowerCase()
    if (!field.trim() || (normalized !== "asc" && normalized !== "desc")) {
      return { ok: false, code: "invalid-sort", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.parseSortOrder.theWidgetSortDirectionMustBeAsc.message") } }
    }
    return { ok: true, value: { field, direction: normalized } }
  } catch {
    return { ok: false, code: "invalid-sort", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.parseSortOrder.theWidgetSortOrderIsNotValid.message") } }
  }
}

function sortRowsByField(
  rows: Record<string, unknown>[],
  sortOrder: SortOrder,
): Record<string, unknown>[] {
  return [...rows].sort((a, b) => {
    const av = rowField(a, sortOrder.field)
    const bv = rowField(b, sortOrder.field)
    const an = Number(av)
    const bn = Number(bv)
    const comparison =
      Number.isFinite(an) && Number.isFinite(bn)
        ? an - bn
        : scalarField(av).localeCompare(scalarField(bv))
    return sortOrder.direction === "asc" ? comparison : -comparison
  })
}

function timestampToMs(raw: unknown): number | null {
  if (raw !== null && typeof raw === "object" && "toDate" in raw && typeof raw.toDate === "function") {
    return moduleHistoryTimestampMs(raw.toDate())
  }
  // Preserve the legacy bare-microsecond representation; typed STDB timestamps
  // and date strings have explicit units and support pre-1970 dates without guessing.
  const legacyNumeric = typeof raw === "number" || typeof raw === "bigint" ||
    (typeof raw === "string" && /^-?\d+(?:\.\d+)?$/.test(raw))
  return moduleHistoryTimestampMs(raw, "UTC", legacyNumeric && Math.abs(Number(raw)) > 1e15 ? "microseconds" : "milliseconds")
}

function applyTimeRange(
  rows: Record<string, unknown>[],
  timeField: string | null,
  startMs?: number,
  endMs?: number,
  timeZone = "UTC",
): ParseResult<Record<string, unknown>[]> {
  if (startMs == null && endMs == null) return { ok: true, value: rows }
  if (!timeField) {
    return {
      ok: false,
      code: "missing-time-field",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyTimeRange.thisWidgetDoesNotDeclareATime.message") },
    }
  }
  // A Shop Sales date is a calendar day. Cache local midnight across all products on that day.
  const dates = new Map<string, number | null>()
  const timestamps = rows.map((row) => {
    const raw = rowField(row, timeField)
    if (!isHistoryDate(raw)) return timestampToMs(raw)
    if (!dates.has(raw)) {
      try {
        dates.set(raw, moduleHistoryTimestampMs(raw, timeZone))
      } catch {
        dates.set(raw, null)
      }
    }
    return dates.get(raw)
  })
  const rejectedRows = timestamps.filter((value) => value == null).length
  if (rejectedRows > 0) {
    return {
      ok: false,
      code: "invalid-timestamp",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyTimeRange.message", { defaultValue: "This widget has incomplete timestamp data in {{timeField}}.", timeField: timeField }) },
      rejectedRows,
    }
  }
  return {
    ok: true,
    value: rows.filter((_row, index) => {
      const timestamp = timestamps[index]!
      if (startMs != null && timestamp < startMs) return false
      if (endMs != null && timestamp >= endMs) return false
      return true
    }),
  }
}

const AGGREGATIONS = new Set(["count", "sum", "average", "avg", "min", "max"])

function normalizeAggregation(raw: unknown): ParseResult<string> {
  const aggregation = String(raw ?? "count").toLowerCase()
  return AGGREGATIONS.has(aggregation)
    ? { ok: true, value: aggregation }
    : { ok: false, code: "invalid-aggregation", get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.normalizeAggregation.message", { defaultValue: "The aggregation {{aggregation}} is not supported.", aggregation: aggregation }) } }
}

function applyMeasureCompleteness(
  rows: Record<string, unknown>[],
  field: string,
  aggregation: string,
  binding: StoredDashboardBindingV1 | null,
): ParseResult<Record<string, unknown>[]> {
  if (aggregation === "count") return { ok: true, value: rows }
  if (!binding?.measureField || binding.measureField !== field) {
    return {
      ok: false,
      code: "missing-measure",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyMeasureCompleteness.thisWidgetDoesNotDeclareTheMeasure.message") },
    }
  }
  if (rows.length === 0 && aggregation !== "sum") {
    return {
      ok: false,
      code: "missing-measure",
      message: `There are no observations to calculate ${aggregation} for ${field}.`,
    }
  }
  const rejectedRows = rows.filter((row) => {
    const encoded = scalarField(rowField(row, field)).trim()
    return encoded === "" || !Number.isFinite(Number(encoded))
  }).length
  if (rejectedRows > 0) {
    return {
      ok: false,
      code: "missing-measure",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.applyMeasureCompleteness.message", { defaultValue: "This widget has incomplete numeric data in {{field}}.", field: field }) },
      rejectedRows,
    }
  }
  return { ok: true, value: rows }
}

function aggregateValue(
  rows: Record<string, unknown>[],
  field: string,
  aggregation: string,
): number {
  if (aggregation === "count") return rows.length
  const values = rows.map((row) => Number(scalarField(rowField(row, field))))
  if (values.length === 0) return aggregation === "sum" ? 0 : Number.NaN
  if (aggregation === "sum") return values.reduce((sum, value) => sum + value, 0)
  if (aggregation === "average" || aggregation === "avg") {
    return values.reduce((sum, value) => sum + value, 0) / values.length
  }
  if (aggregation === "min") return Math.min(...values)
  return Math.max(...values)
}

const CURRENCY_SOURCE_KEYS = ["currency", "currencies", "res_currency"]

function modelTable(model: string): string {
  const resource = resolveDashboardModelResourceKey(model)
  return resource ? tableNameForResourceKey(resource) : normalizeDashboardModel(model)
}

function monetaryMeasure(model: string, field: string, binding: StoredDashboardBindingV1 | null): boolean {
  if (binding?.currencyField) return true
  const key = field.replace(/_/g, "").toLowerCase()
  // unit_amount on timesheets is a duration, not money.
  if (key !== "unitamount" && /amount|revenue|price|balance|cost/.test(key) && !key.endsWith("id")) return true
  if (["debit", "credit", "debitcurrency", "creditcurrency", "margin", "wage", "salary", "fee"].includes(key)) return true
  return modelTable(model) === "stock_quant" && ["value", "cost"].includes(key)
}

function defaultCurrencyField(model: string, field: string): string {
  const normalizedModel = modelTable(model)
  const key = field.replace(/_/g, "").toLowerCase()
  if (["opportunity", "crm_opportunity", "crm_lead"].includes(normalizedModel)) return "company_currency_id"
  if (["account_move_line", "account_move_lines"].includes(normalizedModel) &&
    ["debit", "credit", "balance", "amountresidual"].includes(key)) return "company_currency_id"
  if (["account_move", "account_moves"].includes(normalizedModel) &&
    key.endsWith("signed") && key !== "amounttotalincurrencysigned") return "company_currency_id"
  return "currency_id"
}

interface MonetaryGroup {
  code: string
  decimals: number
  amounts: bigint[]
}

function monetaryKpiValue(
  rows: DashboardRecord[],
  model: string,
  field: string,
  aggregation: string,
  binding: StoredDashboardBindingV1 | null,
  currencies: DashboardRecord[],
): ParseResult<string> {
  const fail = (message: string): ParseResult<string> => ({ ok: false, code: "missing-measure", message })
  // No rows establish no monetary unit. An empty sum is a bare zero, never an invented $0.
  if (rows.length === 0) return aggregation === "sum"
    ? { ok: true, value: "0" }
    : fail(`There are no observations to calculate ${aggregation} for ${field}.`)
  const currencyField = binding?.currencyField ?? defaultCurrencyField(model, field)
  const catalog = new Map<string, DashboardRecord | null>()
  for (const currency of currencies) {
    const id = parseStrictU64(currency.id)?.toString()
    if (id) catalog.set(id, catalog.has(id) ? null : currency)
  }
  const groups = new Map<string, MonetaryGroup>()
  for (const row of rows) {
    const parsedId = parseStrictU64(rowField(row, currencyField))
    if (!parsedId) return fail(`The currency in ${currencyField} is unavailable. This monetary total cannot be verified.`)
    const id = parsedId.toString()
    const currency = catalog.get(id)
    if (!currency) return fail(`Currency #${id} is unavailable or ambiguous. This monetary total cannot be verified.`)
    const code = scalarField(currency.code).trim().toUpperCase()
    const decimals = rowField(currency, "decimal_places")
    if (!/^[A-Z]{3}$/.test(code) || typeof decimals !== "number" || !Number.isInteger(decimals) || decimals < 0 || decimals > 6) {
      return fail(`The code or precision of currency #${id} is unavailable. This monetary total cannot be verified.`)
    }
    const encoded = scalarField(rowField(row, field)).trim()
    if (!/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(encoded)) return fail(`This widget has incomplete monetary data in ${field}.`)
    const scaled = Number(encoded) * 10 ** decimals
    const rounded = Math.round(scaled)
    if (!Number.isSafeInteger(rounded) || Math.abs(scaled - rounded) >= 0.000001 || (rounded === 0 && Number(encoded) !== 0)) {
      return fail(`The amount in ${field} cannot be represented safely in currency #${id}.`)
    }
    const group: MonetaryGroup = groups.get(id) ?? { code, decimals, amounts: [] }
    group.amounts.push(BigInt(rounded))
    groups.set(id, group)
  }
  const values: string[] = []
  for (const [id, group] of [...groups.entries()].sort(([a], [b]) => BigInt(a) < BigInt(b) ? -1 : 1)) {
    let minor = group.amounts.reduce((sum, amount) => sum + amount, 0n)
    if (aggregation === "min") minor = group.amounts.reduce((min, amount) => amount < min ? amount : min)
    if (aggregation === "max") minor = group.amounts.reduce((max, amount) => amount > max ? amount : max)
    if (minor > BigInt(Number.MAX_SAFE_INTEGER) || minor < BigInt(Number.MIN_SAFE_INTEGER)) return fail("This monetary total exceeds the supported precision.")
    const amount = Number(minor) / (aggregation === "avg" || aggregation === "average" ? group.amounts.length : 1) / 10 ** group.decimals
    const formatted = new Intl.NumberFormat(undefined, {
      style: "currency", currency: group.code, currencyDisplay: "code",
      minimumFractionDigits: group.decimals, maximumFractionDigits: group.decimals,
    }).format(amount)
    values.push(groups.size > 1 ? `${formatted} (#${id})` : formatted)
  }
  return { ok: true, value: values.join(" · ") }
}

function gridWidthFromColumns(width: number): GridWidth {
  if (width >= 10) return "full"
  if (width >= 8) return "2/3"
  if (width >= 6) return "1/2"
  return "1/3"
}

function widgetTypeTag(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return value
  if (typeof value === "object" && !Array.isArray(value) && "tag" in value) {
    return String((value as { tag: string }).tag)
  }
  return String(value)
}

const CHART_COLORS = ["#6366f1", "#8b5cf6", "#22c55e", "#f59e0b", "#ef4444", "#06b6d4"]

function diagnosticWidget(
  widgetId: string,
  title: string,
  width: GridWidth,
  failure: ResolutionFailure,
): DiagnosticWidget {
  return {
    id: widgetId,
    type: "diagnostic",
    title,
    width,
    data: {
      code: failure.code,
      message: failure.message,
      ...(failure.rejectedRows == null ? {} : { rejectedRows: failure.rejectedRows }),
    },
  }
}

function failureIssue(
  widgetId: string,
  model: string,
  failure: ResolutionFailure,
): StoredDashboardResolutionIssue {
  const kind = failure.code === "invalid-timestamp"
    ? "missing-timestamp"
    : failure.code === "missing-measure"
      ? "missing-measure"
      : "invalid-definition"
  return {
    kind,
    widgetId,
    model,
    message: failure.message,
    ...(failure.rejectedRows == null ? {} : { rejectedRows: failure.rejectedRows }),
  }
}

function sourceIssue(
  widgetId: string,
  model: string,
  state: StoredDashboardSourceState,
): StoredDashboardResolutionIssue | null {
  if (state.status === "loading") {
    return { kind: "source-loading", widgetId, model, message: state.message ?? uiI18n.t("common.dashboard.sourceLoading", { defaultValue: "Source {{model}} is loading.", model: model }) }
  }
  if (state.status === "denied") {
    return { kind: "source-denied", widgetId, model, message: state.message ?? uiI18n.t("common.dashboard.sourceDenied", { defaultValue: "Access to source {{model}} was denied.", model: model }) }
  }
  if (state.status === "unavailable") {
    return { kind: "source-unavailable", widgetId, model, message: state.message ?? uiI18n.t("common.dashboard.sourceUnavailable", { defaultValue: "Source {{model}} is unavailable.", model: model }) }
  }
  if (state.status === "partial") {
    return { kind: "source-partial", widgetId, model, message: state.message ?? uiI18n.t("common.dashboard.sourcePartial", { defaultValue: "Source {{model}} is partial.", model: model }) }
  }
  return null
}

function resolutionState(
  widgets: DashboardWidget[],
  issues: StoredDashboardResolutionIssue[],
  hasSourceRows: boolean,
): StoredDashboardResolutionState {
  if (issues.some((issue) => issue.kind === "invalid-definition")) return "invalid-definition"
  const denied = issues.some((issue) => issue.kind === "source-denied")
  const unavailable = issues.some((issue) => issue.kind === "source-unavailable")
  const incomplete = issues.some((issue) =>
    issue.kind === "source-partial" ||
    issue.kind === "missing-timestamp" ||
    issue.kind === "missing-measure" ||
    issue.kind === "source-loading",
  )
  if (widgets.length > 0 && (denied || unavailable || incomplete)) return "partial"
  if (denied) return "denied"
  if (unavailable || issues.some((issue) => issue.kind === "source-loading")) return "unavailable"
  if (incomplete) return "partial"
  return hasSourceRows ? "ready" : "empty"
}

export function resolveStoredDashboard(
  widgetRows: Record<string, unknown>[],
  widgetIds: Array<bigint | number>,
  dataSources: StoredDashboardDataSources,
  options?: StoredDashboardResolverOptions,
): StoredDashboardResolution {
  const idSet = new Set(widgetIds.map((id) => String(id)))
  const storedWidgets = widgetRows
    .filter((row) => idSet.has(String(row.id ?? "")))
    .filter((row) => row.isActive !== false && row.is_active !== false)
    .sort((a, b) => {
      const ay = Number(a.positionY ?? a.position_y ?? 0)
      const by = Number(b.positionY ?? b.position_y ?? 0)
      if (ay !== by) return ay - by
      const ax = Number(a.positionX ?? a.position_x ?? 0)
      const bx = Number(b.positionX ?? b.position_x ?? 0)
      return ax - bx
    })

  const widgets: DashboardWidget[] = []
  const issues: StoredDashboardResolutionIssue[] = []
  const usedSourceStates: StoredDashboardSourceStates = {}
  let hasSourceRows = false

  storedWidgets.forEach((row, index) => {
    const widgetId = String(row.id ?? index)
    const model = String(row.model ?? "").trim()
    const title = String(row.name ?? uiI18n.t("common.dashboard.widgetFallback", { defaultValue: "Widget" }))
    const width = gridWidthFromColumns(Number(row.width ?? 6))
    const pushDiagnostic = (failure: ResolutionFailure) => {
      widgets.push(diagnosticWidget(widgetId, title, width, failure))
      issues.push(failureIssue(widgetId, model, failure))
    }

    if (!model) {
      pushDiagnostic({
        code: "missing-model",
        get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.resolveStoredDashboard.theWidgetHasNoDataSource.message") },
      })
      return
    }

    const rawRows = dataSources[model] ?? []
    const shopSales = model === SHOP_SALES_MODEL
    const scope = options?.drillScope
    const state = options?.sourceStates?.[model] ?? {
      status: rawRows.length === 0 ? "empty" : "ready",
      rowCount: rawRows.length,
    }
    const denied = state.status === "denied" || (shopSales && scope && (
      !scope.identity || !scope.canRead("sales")
      || rawRows.some((sale) => String(sale.companyId ?? sale.company_id) !== scope.companyId)
    ))
    // A cached result cannot authorize either a total or the count of hidden rows.
    const visibleState: StoredDashboardSourceState = denied
      ? { status: "denied", rowCount: 0, message: shopSales ? undefined : state.message }
      : state
    usedSourceStates[model] = visibleState
    const currentSourceIssue = sourceIssue(widgetId, model, visibleState)
    if (currentSourceIssue) issues.push(currentSourceIssue)
    if (denied || state.status === "loading" || state.status === "unavailable") return
    if (shopSales && state.status === "partial") return
    const filters = shopSales && options?.shopSalesFilters
    const eligible = filters ? rawRows.filter((sale) =>
      (!filters.shop || sale.shop === filters.shop) &&
      (!filters.productKey || sale.productKey === filters.productKey),
    ) : rawRows
    if (!shopSales) hasSourceRows ||= rawRows.length > 0
    const bindingResult = parseBinding(row.configuration)
    if (!bindingResult.ok) {
      pushDiagnostic(bindingResult)
      return
    }
    const binding = bindingResult.value

    const domainResult = applyDomain(eligible, (row.domain as string | null | undefined) ?? null)
    if (!domainResult.ok) {
      pushDiagnostic(domainResult)
      return
    }

    const timeResult = applyTimeRange(
      domainResult.value,
      binding?.timeField ?? null,
      options?.startMs,
      options?.endMs,
      options?.timeZone,
    )
    if (!timeResult.ok) {
      pushDiagnostic(timeResult)
      return
    }

    const sortResult = parseSortOrder(row.sortOrder ?? row.sort_order)
    if (!sortResult.ok) {
      pushDiagnostic(sortResult)
      return
    }

    const fields = Array.isArray(row.fields) ? row.fields.map((field) => String(field)) : []
    const primaryField = fields[0] ?? "id"
    const groupBy = String(row.groupBy ?? row.group_by ?? "")
    const aggregationResult = normalizeAggregation(row.aggregation)
    if (!aggregationResult.ok) {
      pushDiagnostic(aggregationResult)
      return
    }
    const measureResult = applyMeasureCompleteness(
      timeResult.value,
      primaryField,
      aggregationResult.value,
      binding,
    )
    if (!measureResult.ok) {
      pushDiagnostic(measureResult)
      return
    }

    const sourceRows = measureResult.value
    if (shopSales) hasSourceRows ||= sourceRows.length > 0
    const chartType = String(row.chartType ?? row.chart_type ?? "bar").toLowerCase()
    const widgetType = widgetTypeTag(row.widgetType ?? row.widget_type)

    if (widgetType === "Kpi") {
      const aggregation = aggregationResult.value
      let value: string
      // This source is already verified as whole RWF. It has no tenant currency_id to resolve.
      const rwf = model === SHOP_SALES_MODEL && primaryField === "amount_rwf" && aggregation !== "count"
      if (!rwf && aggregation !== "count" && monetaryMeasure(model, primaryField, binding)) {
        const currencyKey = CURRENCY_SOURCE_KEYS.find((key) => Object.hasOwn(dataSources, key)) ?? "currency"
        const currencyState = options?.sourceStates?.[currencyKey]
        if (currencyState) {
          usedSourceStates[currencyKey] = currencyState
          const issue = sourceIssue(widgetId, currencyKey, currencyState)
          if (issue) {
            issues.push(issue)
            if (currencyState.status === "partial") pushDiagnostic({ code: "missing-measure", message: issue.message })
            return
          }
        }
        const result = monetaryKpiValue(sourceRows, model, primaryField, aggregation, binding, dataSources[currencyKey] ?? [])
        if (!result.ok) {
          pushDiagnostic(result)
          return
        }
        value = result.value
      } else {
        const number = aggregateValue(sourceRows, primaryField, aggregation)
        if (!Number.isFinite(number)) {
          pushDiagnostic({ code: "missing-measure", message: "This aggregate exceeds the supported numeric range." })
          return
        }
        value = rwf ? `RWF ${number.toLocaleString()}` : number.toLocaleString()
      }
      widgets.push({
        id: widgetId,
        type: "kpi",
        title,
        width,
        data: {
          value,
          label: title,
        },
      })
      return
    }

    if (widgetType === "Chart") {
      if (!groupBy) {
        pushDiagnostic({
          code: "missing-group-by",
          get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.resolveStoredDashboard.aChartWidgetRequiresAGroupByField.message") },
        })
        return
      }
      if (groupBy.startsWith("custom:")) {
        const dimensions = options?.customDimensions?.[model]
        if (dimensions && dimensions.state.status !== "ready" && dimensions.state.status !== "empty") {
          const issue = sourceIssue(widgetId, model, dimensions.state)
          if (issue) issues.push(issue)
          return
        }
        if (aggregationResult.value !== "count" || !dimensions?.fields.includes(groupBy)) {
          issues.push({
            kind: "source-unavailable",
            widgetId,
            model,
            message: "The chart’s custom Sales field is unavailable.",
          })
          return
        }
      }
      const groups = new Map<string, Record<string, unknown>[]>()
      for (const sourceRow of sourceRows) {
        const rawKey = rowField(sourceRow, groupBy)
        const timestamp = binding?.timeField === groupBy ? timestampToMs(rawKey) : null
        const key = timestamp == null
          ? scalarField(rawKey) || "—"
          : new Date(timestamp).toISOString().slice(0, 10)
        const bucket = groups.get(key) ?? []
        bucket.push(sourceRow)
        groups.set(key, bucket)
      }
      const groupedValues = [...groups.entries()].map(([name, grouped]) => ({
        name,
        value: aggregateValue(grouped, primaryField, aggregationResult.value),
      }))
      if (sortResult.value?.field === groupBy) {
        groupedValues.sort((a, b) =>
          sortResult.value!.direction === "asc"
            ? a.name.localeCompare(b.name)
            : b.name.localeCompare(a.name),
        )
      } else if (sortResult.value?.field === "value") {
        groupedValues.sort((a, b) =>
          sortResult.value!.direction === "asc" ? a.value - b.value : b.value - a.value,
        )
      } else {
        groupedValues.sort((a, b) => b.value - a.value)
      }
      const entries = groupedValues.slice(0, Number(row.limit ?? 12))
      const categories = entries.map((entry) => entry.name)
      const drillModel = modelTable(model)
      const sourceRecords = scope && state.status === "ready"
        ? chartRecordGroups(drillModel, groupBy,
            shopSales ? groupedValues.map((entry) => entry.name) : categories, groups, scope)
        : undefined
      if (shopSales && sourceRecords) {
        sourceRecords.scopeKey = JSON.stringify([sourceRecords.scopeKey, options?.startMs, options?.endMs, filters])
        sourceRecords.shopSales = {
          visibleGroups: categories.length,
          ...(primaryField === "amount_rwf" && aggregationResult.value === "sum"
            ? { totalRwf: groupedValues.reduce((sum, group) => sum + group.value, 0) }
            : {}),
        }
      }
      // An ordinary category link cannot express a time range or a saved domain.
      // Keep those groups in the exact record inspector instead of opening a broader list.
      const direct = state.status === "ready" && (!scope || !!sourceRecords) &&
        options?.startMs == null && options?.endMs == null && !row.domain &&
        categories.every((value) => resolveStoredDashboardDrillTarget(drillModel, groupBy, value))
      const onDrill = direct && options?.onDrillTarget
        ? (value: string) => {
            if (!categories.includes(value)) return
            const target = resolveStoredDashboardDrillTarget(drillModel, groupBy, value)
            if (target) options.onDrillTarget?.(scope
              ? { ...target, href: target.href + `&companyId=${scope.companyId}` }
              : target)
          }
        : undefined

      if (chartType === "pie" || chartType === "donut") {
        widgets.push({
          id: widgetId,
          type: "donut-chart",
          sourceRecords,
          title,
          width,
          data: {
            segments: entries.map((entry, colorIndex) => ({
              name: entry.name,
              value: entry.value,
              color: CHART_COLORS[colorIndex % CHART_COLORS.length],
            })),
            onSegmentClick: onDrill,
          },
        })
        return
      }
      if (chartType === "line" || chartType === "area") {
        widgets.push({
          id: widgetId,
          type: chartType === "area" ? "area-chart" : "line-chart",
          sourceRecords,
          title,
          width,
          data: {
            xAxisKey: "category",
            onCategoryClick: onDrill,
            series: [{ name: primaryField, color: CHART_COLORS[0] }],
            values: entries.map((entry) => ({ category: entry.name, [primaryField]: entry.value })),
          },
        })
        return
      }
      if (chartType !== "bar") {
        pushDiagnostic({
          code: "invalid-chart-type",
          get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.resolveStoredDashboard.message", { defaultValue: "The chart type {{chartType}} is not supported.", chartType: chartType }) },
        })
        return
      }
      widgets.push({
        id: widgetId,
        type: "bar-chart",
        sourceRecords,
        title,
        width,
        data: {
          categoryKey: "category",
          layout: "horizontal",
          series: [{ name: "Value", color: CHART_COLORS[0] }],
          values: entries.map((entry) => ({ category: entry.name, Value: entry.value })),
          onCategoryClick: onDrill,
        },
      })
      return
    }

    if (widgetType === "Table" || widgetType === "List") {
      const limit = Number(row.limit ?? 10)
      const displayFields = fields.length > 0 ? fields : ["name"]
      const orderedRows = sortResult.value ? sortRowsByField(sourceRows, sortResult.value) : sourceRows
      widgets.push({
        id: widgetId,
        type: "table",
        title,
        width,
        data: {
          columns: displayFields.map((field) => ({ key: snakeToCamel(field), label: field.replace(/_/g, " ") })),
          rows: orderedRows.slice(0, limit).map((sourceRow) => {
            const output: Record<string, string | number> = {}
            for (const field of displayFields) {
              const raw = rowField(sourceRow, field)
              output[snakeToCamel(field)] = typeof raw === "number" ? raw : scalarField(raw) || "—"
            }
            return output
          }),
        },
      })
      return
    }

    pushDiagnostic({
      code: "invalid-widget-type",
      get message() { return uiI18n.t("common.builtIn.storedDashboardResolver.resolveStoredDashboard.messagetheWidgetTypeValue1IsNotSupported", { defaultValue: "The widget type {{value1}} is not supported.", value1: widgetType || uiI18n.t("common.dashboard.emptyWidgetType", { defaultValue: "(empty)" }) }) },
    })
  })

  return {
    widgets,
    issues,
    sourceStates: usedSourceStates,
    state: resolutionState(widgets, issues, hasSourceRows),
  }
}

/** Compatibility helper that preserves safe diagnostic cards. */
export function resolveStoredDashboardWidgets(
  widgetRows: Record<string, unknown>[],
  widgetIds: Array<bigint | number>,
  dataSources: StoredDashboardDataSources,
  options?: StoredDashboardResolverOptions,
): DashboardWidget[] {
  return resolveStoredDashboard(widgetRows, widgetIds, dataSources, options).widgets
}

export function storedDashboardExportGate(
  resolution: StoredDashboardResolution,
): StoredDashboardExportGate {
  if (resolution.state === "ready" || resolution.state === "empty") return { allowed: true }
  return {
    allowed: false,
    reason: resolution.issues[0]?.message ?? uiI18n.t("common.dashboard.exportBlocked", { defaultValue: "Dashboard export is blocked while data is {{state}}.", state: resolution.state }),
  }
}

export function widgetModelsForDashboard(
  dashboard: Record<string, unknown>,
  widgetRows: Record<string, unknown>[],
): string[] {
  const widgetIds = (dashboard.widgetIds ?? dashboard.widget_ids) as Array<bigint | number> | undefined
  if (!widgetIds?.length) return []

  const idSet = new Set(widgetIds.map((id) => String(id)))
  const models = new Set<string>()
  for (const row of widgetRows) {
    if (!idSet.has(String(row.id ?? ""))) continue
    const model = String(row.model ?? "").trim()
    if (model) models.add(model)
  }
  return [...models]
}
