"use client"
import { reportsWorkspace } from "@/lib/finance-workspace-tools"
import { buildWidgets, generateReport, missingRequirements } from "@lumiere/ui/lib/workspace-access"

import { ErpModalBody, ErpModalContent, ErpModalHeader, ModalStack } from "@lumiere/ui/components/erp-modal"
import { usePersonalDashboard } from "@/hooks/use-personal-dashboard"
import { useShopSalesFilters } from "@/hooks/use-shop-sales-filters"
import { SHOP_SALES_MODEL } from "@lumiere/ui/lib/stored-dashboard-drill-target"
import { DashboardAudiencePreview } from "./dashboard-audience-preview"
import { publishedDashboard, dashboardAudience, parseDashboardAudience } from "@/lib/dashboard-publication"
import { DashboardLayoutEditor } from "./dashboard-layout-editor"
import { useDashboardDrill } from "@/hooks/use-dashboard-drill"
import { useCompanyHandoff } from "@/lib/use-company-handoff"
import { serializeHistoryPeriod, type HistoryPeriod } from "@lumiere/erp-shared/history-period"
import { HistoryPeriodSelect } from "@lumiere/ui/components/history-period-select"
import { useCurrencyFormat } from "@lumiere/ui"
import { mergeModuleStates, moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { applyPeriodReportFormContext, periodReportContextState, periodReportFormDefaults, readPeriodReportContext, reportMatchesPeriodContext } from "@lumiere/ui/lib/period-report-context"
import { ModuleInsights } from "../../../components/module-insights"
import { useModulePageComposition } from "@/lib/module-page-composition"
import { useErpSession } from "@lumiere/erp-session"
import { mapDashboardWidgets, withDashboardSections } from "@lumiere/ui/lib/dashboard-sections"

import { useEffect, useMemo, useState, useRef, useCallback } from "react"
import { useRouter, useSearchParams } from "next/navigation"
import { templateEditorForm } from "./template-editor-config"
import { TemplateLayoutPreview } from "./template-layout-editor"
import { currentReportTemplate, reportTemplateEditValues, type ReportTemplateEditValues } from "@lumiere/query-hooks/hooks/report-template-effect"
import { toast } from "sonner"
import { useTranslation } from "@lumiere/i18n"
import {
  ModuleView,
  FormModal,
  CsvImportModal,
  newFinancialReportForm,
  newReportTemplateForm,
  newScheduledReportForm,
  newAnalyticsMetricForm,
  updateMetricValuesForm,
  recordScheduledRunForm,
  newDashboardForm,
  newDashboardWidgetForm,
  addWidgetToDashboardForm,
  updateWidgetLayoutForm,
  shareDashboardForm,
  updateFinancialReportForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  mergeFieldDefaultValues,
  StoredDashboardView,
  widgetModelsForDashboard,
  resolveStoredDashboard,
  storedDashboardExportGate,
  exportDashboardToPng,
  reportExportSourceProvenance,
  timeRangeToMs,
  Button,
  Dialog,
  DialogTitle,
  DialogDescription,
  financialReportsTableConfig,
  reportTemplatesTableConfig,
  analyticsMetricsTableConfig,
  trialBalancesTableConfig,
  scheduledReportsTableConfig,
  dashboardsTableConfig,
  dashboardWidgetsTableConfig,
  csvImportForm,
} from "@lumiere/ui"
import { EntityLabelsProvider, labelsFromRows } from "@lumiere/ui"
import type { EntityTableConfig, EntityViewConfig, FormConfig } from "@lumiere/ui"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import { reportsModuleConfig } from "@/lib/module-dashboard-configs"
import { useReportsModuleSubscription } from "@/lib/module-subscription-hooks"
import {
  useFinancialReports,
  useTrialBalances,
  useReportTemplates,
  useScheduledReports,
  useAnalyticsMetrics,
  useCreateFinancialReportFlow,
  useGenerateFinancialReport,
  useExportFinancialReport,
  useArchiveFinancialReport,
  useDeleteFinancialReport,
  useCreateReportTemplate,
  useCreateScheduledReport,
  useCreateAnalyticsMetric,
  useUpdateReportTemplate,
  useUpdateMetricValues,
  useRecordReportRun,
  useReportsCsvImportMutations,
  useUpdateFinancialReport,
  useCreateDashboard,
  useCreateDashboardWidget,
  useAddWidgetToDashboard,
  useUpdateWidgetLayout,
  useShareDashboard,
  useDashboards,
  useDashboardWidgets,
} from "@lumiere/query-hooks/hooks/reports"
import type {
  AnalyticsMetric,
  Dashboard,
  DashboardWidget,
  FinancialReport,
  ReportTemplate,
  ScheduledReport,
  TrialBalance,
} from "@lumiere/query-hooks/hooks/reports"
import {
  toCreateAnalyticsMetricPayload,
  toCreateDashboardPayload,
  toCreateDashboardWidgetPayload,
  toCreateFinancialReportPayload,
  toCreateReportTemplatePayload,
  toCreateScheduledReportPayload,
  toUpdateFinancialReportFormPayload,
} from "@/lib/reports-module-form-payloads"
import { hasValidOrganizationId, orgBigInts } from "@/lib/org-scoped"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import {
  useAccountAccounts,
  useAccountBankStatements,
  useAccountMoveLines,
  useAccountMoves,
  useAccountPayments,
} from "@lumiere/query-hooks/hooks/accounting"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { formatChartValue, type ChartValueFormat } from "@lumiere/ui/lib/chart-format"
import { singleCurrencyId } from "../accounting/accounting-dashboard-charts"
import { cashRunway, expenseBreakdown, profitAndLossByMonth } from "./finance-dashboard-charts"
import { useAccountPeriods } from "@lumiere/query-hooks/hooks/accounting/fiscal-periods"
import { useStoredDashboardDataSources } from "@/hooks/use-stored-dashboard-data-sources"
import { usesSalesCustomDimension } from "@/lib/sale-order-custom-fields"
import {
  companyRowsToSelectOptions,
  currencyOptionsFromRows,
} from "@/lib/form-lookup"
import {
  Archive,
  FileDown,
  FileSpreadsheet,
  FileText,
  Trash2,
  RefreshCw,
  Pencil,
  Gauge,
  PlayCircle,
  Upload,
  Share2,
  Plus,
  Grid3X3,
  Eye,
  Download,
  MessageSquare,
} from "lucide-react"
import { buildEntitySelection } from "@lumiere/query-hooks/ai-ui-context"
import { useOpenErpAiChat } from "@/lib/erp-ai-context"
import { PivotExplorer } from "./pivot-explorer"
import { VatReportPanel } from "./vat-report-panel"
import { StatementsPanel } from "./statements-panel"
import { QueryBuilder, type QueryBuilderStatus } from "./query-builder"
import { InsightLibraryDialog } from "./insight-library-dialog"
import { OwnerReportsPanel } from "./owner-reports-panel"
import { ReportComposerPanel } from "../ai-harness/report-composer-panel"
import { ReportAnalysisPanel } from "../ai-harness/report-analysis-panel"
import { FinanceReviewPanel } from "../ai-harness/finance-review-panel"
import { savedLifecycleRun } from "../ai-harness/run-lifecycle"
import { ReportPeriodNotice } from "./report-period-notice"
import { useRBAC } from "@/lib/rbac-context"
import { ReportAuthoringPreview } from "./report-authoring-preview"
import { reportAuthoringKind, enhanceWidgetAuthoringForm } from "./report-authoring-model"
import { enhanceMetricForm } from "./metric-authoring"
import { MetricAuthoringPreview } from "./metric-authoring-preview"
import { EntityView } from "@lumiere/ui/entity-views/entity-view"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { AgingReportView, REPORT_CHOICES, ReportStart, ReportResult } from "./report-workspace"
import { reportState } from "@lumiere/erp-shared/state-registry"
import { agingKindForReportType, reportWorkspaceHref, scopedReports, selectedReport, reportCanDownload, reportCanChange, reportStateValue } from "./report-workspace-model"
import { statementKindForReportType } from "@lumiere/query-hooks/hooks/read-ui-rows"
import { formatStatementAmount } from "./statement-tree"
import { dashboardRecordIdInCompany, dashboardUsesWidget } from "@/lib/dashboard-record-scope"

export { REPORTS_UI_REDUCERS } from "@/lib/reports-ui-reducers"

type DashboardRecord = { [key: string]: unknown }

interface ReportsClientProps {
  initialReports?: FinancialReport[]
  initialBalances?: TrialBalance[]
  initialReportTemplates?: ReportTemplate[]
  initialScheduledReports?: ScheduledReport[]
  initialAnalyticsMetrics?: AnalyticsMetric[]
  initialDashboards?: Dashboard[]
  initialDashboardWidgets?: DashboardWidget[]
  organizationId?: number
}

type ReportsClientLoadedProps = Omit<ReportsClientProps, "organizationId"> & {
  organizationId: number
}

export function ReportsClient(props: ReportsClientProps) {
  const switchingCompany = useCompanyHandoff()
  if (switchingCompany) {
    return (
      <PageSkeleton
        kind="workspace"
        className="p-(--panel-padding)"
        aria-label="Switching operating company…"
      />
    )
  }
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />
  }
  return <ReportsClientLoaded {...props} organizationId={props.organizationId} />
}

function ReportsClientLoaded({
  initialReports,
  initialBalances,
  initialReportTemplates,
  initialScheduledReports,
  initialAnalyticsMetrics,
  initialDashboards,
  initialDashboardWidgets,
  organizationId,
}: ReportsClientLoadedProps) {
  useReportsModuleSubscription()
  const router = useRouter()
  const { t } = useTranslation()
  const { identity } = useErpSession()
  const pageComposition = useModulePageComposition()
  const reportOverviewRef = useRef<HTMLDetailsElement>(null)
  const pendingPageRequest = pageComposition?.pending
  useEffect(() => {
    if (pendingPageRequest?.moduleId === "reports" && (!pendingPageRequest.pageId || pendingPageRequest.pageId === "dashboard") && reportOverviewRef.current) reportOverviewRef.current.open = true
  }, [pendingPageRequest])
  const moduleConfig = useMemo(() => reportsModuleConfig(t), [t])
  /** BigInt organization id for React Query keys (matches `@lumiere/query-hooks` `organizationId` param). */
  const { orgId } = orgBigInts(organizationId)
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId)
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  const searchParams = useSearchParams()
  const savedAiRun = useMemo(() => {
    const params = new URLSearchParams(searchParams?.toString())
    // The company handoff drops companyId from the URL once that company is active.
    if (!params.has("companyId") && operatingCompanyId) params.set("companyId", String(operatingCompanyId))
    return savedLifecycleRun(params)
  }, [searchParams, operatingCompanyId])
  const periodRequested = searchParams?.get("source") === "period-close"
  const periodContext = useMemo(() => readPeriodReportContext(searchParams ?? new URLSearchParams()), [searchParams])
  const [quickActionForm, setQuickActionForm] = useState<{ form: FormConfig; action: string; reportType?: string } | null>(null)
  const [assistantPrompt, setAssistantPrompt] = useState<string | undefined>()
  const [selectedReportId, setSelectedReportId] = useState<string | null>(null)
  const [editTemplateOpen, setEditTemplateOpen] = useState(false)
  const [editTemplateId, setEditTemplateId] = useState<string | null>(null)
  const [editTemplateInitial, setEditTemplateInitial] = useState<ReportTemplateEditValues | null>(null)
  const [metricValuesOpen, setMetricValuesOpen] = useState(false)
  const [metricValuesId, setMetricValuesId] = useState<string | null>(null)
  const [recordRunOpen, setRecordRunOpen] = useState(false)
  const [recordRunScheduledId, setRecordRunScheduledId] = useState<string | null>(null)
  const [csvKind, setCsvKind] = useState<"report_template" | "analytics_metric" | null>(null)
  useEffect(() => { setSelectedReportId(null); setQuickActionForm(null) }, [orgId, operatingCompanyId, currentUser?.id, periodContext?.periodId, periodContext?.reportType, periodContext?.dateFrom, periodContext?.dateTo])

  // Dashboard modal states
  const [editReportOpen, setEditReportOpen] = useState(false)
  const [editReportId, setEditReportId] = useState<string | null>(null)
  const [createDashboardOpen, setCreateDashboardOpen] = useState(false)
  const [createWidgetOpen, setCreateWidgetOpen] = useState(false)
  const [addWidgetOpen, setAddWidgetOpen] = useState(false)
  const [selectedDashboardId, setSelectedDashboardId] = useState<string | null>(null)
  const [shareDashboardOpen, setShareDashboardOpen] = useState(false)
  const [shareDashboardId, setShareDashboardId] = useState<string | null>(null)
  const [updateLayoutOpen, setUpdateLayoutOpen] = useState(false)
  const [updateLayoutWidgetId, setUpdateLayoutWidgetId] = useState<string | null>(null)
  const [viewDashboardId, setViewDashboardId] = useState<string | null>(null)
  const [viewDashboardRange, setViewDashboardRange] = useState<HistoryPeriod>("all")
  const [queryBuilderStatus, setQueryBuilderStatus] = useState<QueryBuilderStatus | null>(null)
  const [insightDetails, setInsightDetails] = useState<{ id: string; scopeKey: string } | null>(null)
  const openErpAiChat = useOpenErpAiChat()
  const dashboardDrill = useDashboardDrill(identity, orgId.toString(), operatingCompanyId?.toString())

  const reportsQuery = useFinancialReports(orgId, initialReports)
  const { data: reportsRaw = [] } = reportsQuery
  const trialBalancesQuery = useTrialBalances(orgId, initialBalances)
  const { data: trialBalances = [] } = trialBalancesQuery
  const periodsQuery = useAccountPeriods(orgId, { enabled: periodRequested })
  const reportTemplatesQuery = useReportTemplates(orgId, initialReportTemplates)
  const { data: reportTemplates = [] } = reportTemplatesQuery
  const scheduledReportsQuery = useScheduledReports(orgId, initialScheduledReports)
  const { data: scheduledReports = [] } = scheduledReportsQuery
  const analyticsMetricsQuery = useAnalyticsMetrics(orgId, initialAnalyticsMetrics)
  const { data: analyticsMetrics = [] } = analyticsMetricsQuery
  const dashboardsQuery = useDashboards(orgId, initialDashboards)
  const { data: dashboards = [] } = dashboardsQuery
  const dashboardWidgetsQuery = useDashboardWidgets(orgId, initialDashboardWidgets)
  const { data: dashboardWidgets = [] } = dashboardWidgetsQuery
  const insightScope = useMemo(
    () => ({ organizationId: orgId.toString(), companyId: operatingCompanyId?.toString() ?? "" }),
    [orgId, operatingCompanyId],
  )
  const insightScopeKey = `${identity ?? ""}:${insightScope.organizationId}:${insightScope.companyId}`
  useEffect(() => {
    setViewDashboardId(null)
    setShareDashboardOpen(false)
    setShareDashboardId(null)
    setAddWidgetOpen(false)
    setUpdateLayoutOpen(false)
  }, [insightScopeKey])
  const canReadInsights = permissionsReady !== false &&
    Boolean(identity && operatingCompanyId) &&
    checkPermission("dashboard_widget", "read").allowed &&
    moduleQueryState(dashboardWidgetsQuery).status === "ready"
  const insightDashboardState: ModuleDataState = checkPermission("dashboard", "read").allowed
    ? moduleQueryState(dashboardsQuery)
    : { status: "denied" }
  const selectedInsight = canReadInsights && insightDetails?.scopeKey === insightScopeKey
    ? dashboardWidgets.find((widget) => dashboardRecordIdInCompany(widget, insightScope) === insightDetails.id)
    : undefined
  const insightDashboards = selectedInsight && insightDashboardState.status === "ready"
    ? dashboards.filter((dashboard) => dashboardRecordIdInCompany(dashboard, insightScope) !== null)
    : []
  const { data: companies = [] } = useCompanies(organizationId, organizationId > 0)
  const accountAccountsQuery = useAccountAccounts(orgId)
  const { data: accountAccounts = [] } = accountAccountsQuery
  const currenciesQuery = useCurrencies()
  const { data: currencies = [] } = currenciesQuery
  const periodState = periodReportContextState(periodContext, { organizationId: orgId, companyId: operatingCompanyId, periods: periodsQuery.data ?? [], periodState: moduleQueryState(periodsQuery), reportState: moduleQueryState(reportsQuery) })
  const validPeriodContext = periodRequested && periodState.status === "ready" ? periodContext : null
  const accountMovesQuery = useAccountMoves(orgId, { enabled: organizationId > 0 })
  const { data: accountMoves = [] } = accountMovesQuery
  const accountMoveLinesQuery = useAccountMoveLines(orgId, { enabled: organizationId > 0 })
  const { data: accountMoveLines = [] } = accountMoveLinesQuery
  const bankStatementsQuery = useAccountBankStatements(orgId, { enabled: organizationId > 0 })
  const { data: bankStatements = [] } = bankStatementsQuery
  const { data: accountPayments = [] } = useAccountPayments(orgId, { enabled: organizationId > 0 })

  const entityLabels = useMemo(() => ({ reportTemplateId: labelsFromRows(reportTemplates) }), [reportTemplates])

  const reports = useMemo(
    () =>
      scopedReports(reportsRaw, orgId, operatingCompanyId).filter((report) => !periodRequested || Boolean(validPeriodContext && reportMatchesPeriodContext(report, validPeriodContext))).map((r) => ({
        ...r,
        state: reportStateValue(r.state),
      })),
    [reportsRaw, periodRequested, validPeriodContext, orgId, operatingCompanyId],
  )

  const openReport = useCallback((id: string) => {
    router.push(reportWorkspaceHref(searchParams?.toString() ?? "", id), { scroll: false })
  }, [router, searchParams])
  const routeReportId = searchParams?.get("report") ?? null
  const openedReport = selectedReport(reports, routeReportId)
  const [reportActionError, setReportActionError] = useState<string | null>(null)
  useEffect(() => setReportActionError(null), [routeReportId, operatingCompanyId, orgId, currentUser?.id])

  const reportActionScope = `${orgId}:${operatingCompanyId}:${currentUser?.id ?? ""}:${periodContext?.periodId ?? "all"}:${periodContext?.reportType ?? "all"}:${periodContext?.dateFrom ?? ""}:${periodContext?.dateTo ?? ""}`
  const canGenerateReport = permissionsReady !== false && Boolean(currentUser?.id && operatingCompanyId)
    && !missingRequirements(generateReport.requires, checkPermission).length
  const reportActionLive = useRef({ scope: reportActionScope, allowed: true })
  useEffect(() => () => { reportActionLive.current.allowed = false }, [])
  reportActionLive.current = { scope: reportActionScope, allowed: canGenerateReport && moduleQueryState(reportsQuery).status === "ready" && (!periodRequested || periodState.status === "ready") }
  const createFinancialReportFlow = useCreateFinancialReportFlow(orgId, operatingCompanyId, { scopeKey: reportActionScope, mayDispatch: () => reportActionLive.current.scope === reportActionScope && reportActionLive.current.allowed })
  const generateFinancialReport = useGenerateFinancialReport(orgId, operatingCompanyId)
  const exportFinancialReport = useExportFinancialReport(orgId, operatingCompanyId)
  const archiveFinancialReport = useArchiveFinancialReport(orgId, operatingCompanyId)
  const deleteFinancialReport = useDeleteFinancialReport(orgId, operatingCompanyId)
  const createReportTemplate = useCreateReportTemplate(orgId)
  const createScheduledReport = useCreateScheduledReport(orgId)
  const createAnalyticsMetric = useCreateAnalyticsMetric(orgId)
  const updateReportTemplate = useUpdateReportTemplate(orgId, operatingCompanyId)
  const updateMetricValues = useUpdateMetricValues(orgId, operatingCompanyId)
  const recordReportRun = useRecordReportRun(orgId)
  const csvImports = useReportsCsvImportMutations(orgId)
  const importReportTemplateCsv = csvImports.importReportTemplate
  const importAnalyticsMetricCsv = csvImports.importAnalyticsMetric

  // Dashboard hooks (6 missing reducers)
  const updateFinancialReport = useUpdateFinancialReport(orgId, operatingCompanyId)
  const createDashboard = useCreateDashboard(orgId)
  const createDashboardWidget = useCreateDashboardWidget(orgId)
  const addWidgetToDashboard = useAddWidgetToDashboard(orgId)
  const updateWidgetLayout = useUpdateWidgetLayout(orgId, operatingCompanyId)
  const shareDashboard = useShareDashboard(orgId)

  const templateSelectOptions = useMemo(
    () =>
      reportTemplates.map((row) => ({
        value: String(row.id ?? ""),
        label: String(row.name ?? row.id),
      })),
    [reportTemplates],
  )

  const scopedWidgets = useMemo(() => canReadInsights
    ? dashboardWidgets.filter((row) => dashboardRecordIdInCompany(row, insightScope) !== null) as unknown as DashboardRecord[]
    : [], [canReadInsights, dashboardWidgets, insightScope])
  const scopedDashboards = useMemo(() => insightDashboardState.status === "ready"
    ? dashboards.filter((row) => dashboardRecordIdInCompany(row, insightScope) !== null) as unknown as DashboardRecord[]
    : [], [insightDashboardState.status, dashboards, insightScope])
  const sharing = scopedDashboards.find((row) => String(row.id) === shareDashboardId)
  const currentAudience = sharing && dashboardAudience(sharing)
  const canWriteDashboard = checkPermission("dashboard", "write").allowed
  const attachableDashboards = useMemo(() => canWriteDashboard
    ? scopedDashboards.filter((row) => dashboardAudience(row)).map((row) => ({
      id: String(row.id), name: String(row.name ?? row.id),
    }))
    : [], [canWriteDashboard, scopedDashboards])
  const widgetSelectOptions = useMemo(
    () =>
      scopedWidgets.map((row) => ({
        value: String(row.id ?? ""),
        label: `${String(row.name ?? row.id)} (id ${String(row.id)})`,
      })),
    [scopedWidgets],
  )

  const viewDashboard = scopedDashboards.find((row) => String(row.id) === viewDashboardId) ?? null
  const layout = useMemo(() => viewDashboard ? publishedDashboard(viewDashboard, scopedWidgets) : null,
    [viewDashboard, scopedWidgets])
  const personal = usePersonalDashboard(
    canReadInsights && checkPermission("module:reports", "read").allowed,
    { ...insightScope, identity: identity ?? "" },
    viewDashboardId, layout,
  )
  const dashboardRows = personal.display?.widgets ?? []
  const reloadDashboard = async () => {
    const result = await dashboardsQuery.refetch()
    if (result.error || !viewDashboardId) return null
    const row = result.data?.find((item) => dashboardRecordIdInCompany(item, insightScope) === viewDashboardId)
    return row ? publishedDashboard(row, scopedWidgets) : null
  }

  const viewDashboardModels = useMemo(() => {
    if (!viewDashboard) return []
    return widgetModelsForDashboard(
      viewDashboard,
      dashboardRows,
    )
  }, [viewDashboard, dashboardRows])

  const customGroupSelected = dashboardRows.some((widget) =>
    ((viewDashboard?.widgetIds ?? viewDashboard?.widget_ids) as Array<unknown> | undefined)
      ?.some((id) => String(id) === String(widget.id))
    && usesSalesCustomDimension(widget),
  )
  const {
    canReadShopSales,
    dataSources: storedDashboardDataSources,
    sourceStates: storedDashboardSourceStates,
    customDimensions: storedDashboardCustomDimensions,
    isLoading: storedDashboardLoading,
    isRefreshing: storedDashboardRefreshing,
    issue: storedDashboardIssue,
    retry: retryStoredDashboard,
  } = useStoredDashboardDataSources(orgId, viewDashboardModels, {
    companyId: operatingCompanyId?.toString(),
    identity: identity ?? undefined,
    enabled: Boolean(viewDashboard && canReadInsights),
    includeSaleOrderCustomFields: customGroupSelected,
  })

  const shopSales = useShopSalesFilters(
    `${insightScopeKey}:${viewDashboardId}`, storedDashboardDataSources, storedDashboardSourceStates, canReadShopSales,
  )
  const dashboardTimeZone = useMemo(() => {
    const requested = searchParams?.get("periodTimeZone") ?? "UTC"
    try {
      return new Intl.DateTimeFormat("en", { timeZone: requested }).resolvedOptions().timeZone
    } catch { return "UTC" }
  }, [searchParams])
  const viewDashboardTimeRange = useMemo(
    () => (viewDashboardRange === "all" ? undefined : timeRangeToMs(viewDashboardRange, new Date(), dashboardTimeZone)),
    [viewDashboardRange, dashboardTimeZone],
  )

  const storedDashboardResolution = useMemo(() => {
    if (!viewDashboard) return null
    const widgetIds = (viewDashboard.widgetIds ?? viewDashboard.widget_ids) as
      | Array<bigint | number>
      | undefined
    return resolveStoredDashboard(
      dashboardRows,
      widgetIds ?? [],
      storedDashboardDataSources,
      {
        ...(viewDashboardTimeRange ?? {}),
        sourceStates: storedDashboardSourceStates,
        shopSalesFilters: shopSales.filters,
        timeZone: dashboardTimeZone,
        customDimensions: storedDashboardCustomDimensions,
        ...dashboardDrill,
      },
    )
  }, [viewDashboard, dashboardRows, shopSales.filters, dashboardTimeZone, storedDashboardDataSources, storedDashboardSourceStates, storedDashboardCustomDimensions, viewDashboardTimeRange, dashboardDrill])

  const incompleteLayout = layout && !layout.complete && Boolean(
    ((viewDashboard?.widgetIds ?? viewDashboard?.widget_ids) as unknown[] | undefined)?.length,
  )
  const storedDashboardExport = useMemo(
    () => storedDashboardResolution && layout?.complete
      ? storedDashboardExportGate(storedDashboardResolution)
      : { allowed: false, reason: incompleteLayout ? t("reports.placement.incomplete") : undefined },
    [storedDashboardResolution, layout?.complete, incompleteLayout, t],
  )

  const storedDashboardRef = useRef<HTMLDivElement>(null)
  const exportWidgets = useMemo(() => dashboardRows.map((widget) =>
    widget.model === SHOP_SALES_MODEL && shopSales.filters
      ? { ...widget, domain: JSON.stringify({ saved: widget.domain ?? null, selection: shopSales.filters }) }
      : widget,
  ), [dashboardRows, shopSales.filters])
  const storedDashboardProvenance = useMemo(() => {
    if (!viewDashboard) return undefined
    return reportExportSourceProvenance({
      organizationId: orgId,
      companyId: (viewDashboard.companyId ?? viewDashboard.company_id ?? operatingCompanyId ?? "") as string | number | bigint,
      dashboardId: (viewDashboard.id ?? "") as string | number | bigint,
      model: [...viewDashboardModels].sort().join(","),
      domain: JSON.stringify(
        exportWidgets
          .map((widget) => ({ id: String(widget.id ?? ""), domain: widget.domain ?? null, configuration: widget.configuration ?? null })),
      ),
      ...(viewDashboardTimeRange ?? {}),
      timeZone: dashboardTimeZone, period: serializeHistoryPeriod(viewDashboardRange), endExclusive: true,
    })
  }, [exportWidgets, dashboardTimeZone, operatingCompanyId, orgId, viewDashboard, viewDashboardModels, viewDashboardTimeRange, viewDashboardRange])
  const handleStoredDashboardExport = useCallback(async () => {
    if (
      !storedDashboardRef.current
      || !viewDashboard
      || storedDashboardLoading
      || storedDashboardRefreshing
      || !storedDashboardExport.allowed
    ) return
    await exportDashboardToPng(
      storedDashboardRef.current,
      String(viewDashboard.name ?? "dashboard"),
      storedDashboardProvenance,
    )
  }, [viewDashboard, storedDashboardLoading, storedDashboardRefreshing, storedDashboardExport.allowed, storedDashboardProvenance])

  const addWidgetFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(addWidgetToDashboardForm(t), {
        widgetId: widgetSelectOptions.length > 0
          ? widgetSelectOptions
          : [{ value: "", label: t("reports.forms.addWidgetToDashboard.fields.widgetId"), disabled: true }],
      }),
    [t, widgetSelectOptions],
  )

  const companySelectOptions = useMemo(
    () => companyRowsToSelectOptions(companies as Record<string, unknown>[]),
    [companies],
  )

  const currencySelectOptions = useMemo(
    () => currencyOptionsFromRows(currencies),
    [currencies],
  )

  const reportTypeSelectOptions = useMemo(
    () =>
      REPORT_CHOICES.map((type) => ({
        value: type,
        label: t(`reports.forms.generateReport.fields.reportTypes.${type}`),
      })),
    [t],
  )

  const scheduledReportFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newScheduledReportForm(t), {
          reportTemplateId: templateSelectOptions,
          companyId: companySelectOptions,
        }),
        { companyId: operatingCompanyId != null ? String(operatingCompanyId) : "" },
      ),
    [t, templateSelectOptions, companySelectOptions, operatingCompanyId],
  )

  const financialReportFormConfig = useMemo(
    () => {
      const form = mergeSelectOptionsForFields(newFinancialReportForm(t), {
        reportType: reportTypeSelectOptions,
        currencyId: currencySelectOptions,
      })
      if (!validPeriodContext) return form
      const contextual = mergeFieldDefaultValues(form, periodReportFormDefaults(validPeriodContext))
      return { ...contextual, description: t("reports.forms.generateReport.lockedPeriodHint", { defaultValue: "The report type, dates, and posted-entry basis are fixed by the selected accounting period. Return to period close to choose another period." }), sections: contextual.sections.map((section) => ({ ...section, fields: section.fields.map((field) => ["dateFrom", "dateTo", "reportType", "targetMove"].includes(field.name) ? { ...field, disabled: true } : field) })) }
    },
    [t, reportTypeSelectOptions, currencySelectOptions, validPeriodContext],
  )

  const reportTemplateFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newReportTemplateForm(t), {
          companyId: companySelectOptions,
        }),
        { companyId: operatingCompanyId != null ? String(operatingCompanyId) : "" },
      ),
    [t, companySelectOptions, operatingCompanyId],
  )

  const analyticsMetricFormConfig = useMemo(
    () =>
      enhanceMetricForm(mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newAnalyticsMetricForm(t), {
          companyId: companySelectOptions,
        }),
        { companyId: operatingCompanyId != null ? String(operatingCompanyId) : "" },
      ), t),
    [t, companySelectOptions, operatingCompanyId],
  )

  const dashboardFormConfig = useMemo(
    () =>
      mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newDashboardForm(t), {
          companyId: companySelectOptions,
        }),
        { companyId: operatingCompanyId != null ? String(operatingCompanyId) : "" },
      ),
    [t, companySelectOptions, operatingCompanyId],
  )

  const dashboardWidgetFormConfig = useMemo(
    () =>
      enhanceWidgetAuthoringForm(mergeFieldDefaultValues(
        mergeSelectOptionsForFields(newDashboardWidgetForm(t), {
          companyId: companySelectOptions,
        }),
        { companyId: operatingCompanyId != null ? String(operatingCompanyId) : "" },
      ), t),
    [t, companySelectOptions, operatingCompanyId],
  )

  const filteredTrialBalances = useMemo(() => {
    const matchingReportIds = new Set(reports.map((report) => String(report.id)))
    return trialBalances.filter((row) => (!periodRequested || matchingReportIds.has(String(row.reportId))) && (selectedReportId == null || String(row.reportId) === selectedReportId))
  }, [trialBalances, selectedReportId, reports, periodRequested])

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null
    if (csvKind === "report_template") {
      return csvImportForm(t, t("reports.csvImport.templateTitle"))
    }
    return csvImportForm(t, t("reports.csvImport.metricTitle"))
  }, [csvKind, t])

  const financialReportsEntityConfig = useMemo((): EntityViewConfig => {
    const base = financialReportsTableConfig(t)
    const view = base.view as EntityTableConfig
    const exportGroup = { id: "reports-export", label: t("common.export", { defaultValue: "Export" }) }
    const manageGroup = { id: "reports-manage", label: "Manage" }
    const columns = view.columns.map((column) => column.key === "name" ? { ...column, render: (_value: unknown, row: EntityRow) => <Button variant="link" className="h-auto max-w-full whitespace-normal p-0 text-left" onClick={(event) => { event.stopPropagation(); openReport(String(row.id)) }}>{String(row.name ?? row.id)}</Button> } : column)
    return {
      ...base,
      view: {
        ...view,
        columns,
        actions: [
          {
            id: "open-report",
            label: t("reports.workspace.open"),
            variant: "default",
            icon: Eye,
            requiresSelection: true,
            selection: "single",
            onClick: (rows) => { if (rows[0]?.id != null) openReport(String(rows[0].id)) },
          },
          {
            id: "exp-pdf",
            toolbarGroup: exportGroup,
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.exportPdf"),
            icon: FileDown,
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some(reportCanDownload),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.exportPdf") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportCanDownload(r)) {
                  await exportFinancialReport.mutateAsync({
                    reportId: r.id as string | number | bigint,
                    exportFormat: "pdf",
                  })
                }
              }
            },
          },
          {
            id: "exp-xlsx",
            toolbarGroup: exportGroup,
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.exportXlsx"),
            icon: FileSpreadsheet,
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some(reportCanDownload),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.exportXlsx") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportCanDownload(r)) {
                  await exportFinancialReport.mutateAsync({
                    reportId: r.id as string | number | bigint,
                    exportFormat: "xlsx",
                  })
                }
              }
            },
          },
          {
            id: "exp-csv",
            toolbarGroup: exportGroup,
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.exportCsv"),
            icon: FileText,
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some(reportCanDownload),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.exportCsv") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportCanDownload(r)) {
                  await exportFinancialReport.mutateAsync({
                    reportId: r.id as string | number | bigint,
                    exportFormat: "csv",
                  })
                }
              }
            },
          },
          {
            id: "regen",
            toolbarGroup: manageGroup,
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.regenerate"),
            confirm: {
              title: t("reports.actions.regenerate"),
              description: (rows) => `Regenerate ${rows.filter(row => String(row.state) === "draft").length} of ${rows.length} selected reports?`,
              confirmLabel: t("reports.actions.regenerate"),
              cancelLabel: t("common.cancel"),
            },
            icon: RefreshCw,
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => reportState.id(row.state) === "Draft"),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.regenerate") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportState.id(r.state) === "Draft") {
                  await generateFinancialReport.mutateAsync(r.id as string | number | bigint)
                }
              }
            },
          },
          {
            id: "arch",
            toolbarGroup: manageGroup,
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.archive"),
            confirm: {
              title: t("reports.actions.archive"),
              description: (rows) => `Archive ${rows.filter(row => String(row.state) === "exported").length} of ${rows.length} selected reports?`,
              confirmLabel: t("reports.actions.archive"),
              cancelLabel: t("common.cancel"),
            },
            icon: Archive,
            requiresSelection: true,
            selection: "multiple",
            isApplicable: (rows) => rows.some((row) => reportState.id(row.state) === "Exported"),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.archive") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportState.id(r.state) === "Exported") {
                  await archiveFinancialReport.mutateAsync(r.id as string | number | bigint)
                }
              }
            },
          },
          {
            id: "del",
            toolbarGroup: manageGroup,
            permission: { resource: "financial_report", action: "delete" },
            label: t("reports.actions.delete"),
            confirm: {
              title: t("reports.actions.delete"),
              description: (rows) => `Delete ${rows.filter(row => String(row.state) !== "archived").length} of ${rows.length} selected reports?`,
              confirmLabel: t("reports.actions.delete"),
              cancelLabel: t("common.cancel"),
            },
            icon: Trash2,
            requiresSelection: true,
            selection: "multiple",
            variant: "destructive",
            isApplicable: (rows) => rows.some(reportCanChange),
            successMessage: t("common.actionCompleted", { action: t("reports.actions.delete") }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (reportCanChange(r)) {
                  await deleteFinancialReport.mutateAsync(r.id as string | number | bigint)
                }
              }
            },
          },
          {
            id: "edit",
            permission: { resource: "financial_report", action: "write" },
            label: t("reports.actions.edit"),
            icon: Pencil,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setEditReportId(String(first.id))
              setEditReportOpen(true)
            },
          },
          {
            id: "ask-ai",
            label: "Ask AI",
            icon: MessageSquare,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              openErpAiChat({
                selection: buildEntitySelection({
                  activeTab: "reports",
                  entityType: "financial_report",
                  row: first,
                }),
              })
            },
          },
        ],
      },
    }
  }, [
    t,
    exportFinancialReport,
    generateFinancialReport,
    archiveFinancialReport,
    deleteFinancialReport,
    openErpAiChat,
    openReport,
  ])

  const reportTemplatesEntityConfig = useMemo((): EntityViewConfig => {
    const tab = moduleConfig.tabs.find((x) => x.id === "report-templates")
    const base = tab?.entityConfig
    if (!base) return reportTemplatesTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "imp-tpl-csv",
            permission: { resource: "report_template", action: "create" },
            label: t("reports.toolbar.importTemplateCsv"),
            icon: Upload,
            onClick: (_rows) => setCsvKind("report_template"),
          },
          {
            id: "edit-tpl",
            permission: { resource: "report_template", action: "write" },
            label: t("reports.actions.editTemplate"),
            icon: Pencil,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              try {
                if (operatingCompanyId == null || operatingCompanyId <= 0n) throw new Error("Select a company before editing a template")
                const row = currentReportTemplate(reportTemplates, orgId, operatingCompanyId, BigInt(String(first.id)))
                if (!row) throw new Error("Report template is no longer available")
                setEditTemplateInitial(reportTemplateEditValues(row))
                setEditTemplateId(String(first.id))
                setEditTemplateOpen(true)
              } catch (error) {
                toast.error(error instanceof Error ? error.message : "Unable to open report template")
              }
            },
          },
        ],
      },
    }
  }, [moduleConfig.tabs, t, reportTemplates, orgId, operatingCompanyId])

  const analyticsMetricsEntityConfig = useMemo((): EntityViewConfig => {
    const tab = moduleConfig.tabs.find((x) => x.id === "analytics-metrics")
    const base = tab?.entityConfig
    if (!base) return analyticsMetricsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "imp-metric-csv",
            permission: { resource: "analytics_metric", action: "create" },
            label: t("reports.toolbar.importMetricCsv"),
            icon: Upload,
            onClick: (_rows) => setCsvKind("analytics_metric"),
          },
          {
            id: "upd-metric",
            permission: { resource: "analytics_metric", action: "write" },
            label: t("reports.actions.refreshMetric"),
            icon: Gauge,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setMetricValuesId(String(first.id))
              setMetricValuesOpen(true)
            },
          },
        ],
      },
    }
  }, [moduleConfig.tabs, t])

  const scheduledReportsEntityConfig = useMemo((): EntityViewConfig => {
    const tab = moduleConfig.tabs.find((x) => x.id === "scheduled-reports")
    const base = tab?.entityConfig ?? scheduledReportsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "record-run",
            permission: { resource: "scheduled_report", action: "write" },
            label: t("reports.actions.recordRun"),
            icon: PlayCircle,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setRecordRunScheduledId(String(first.id))
              setRecordRunOpen(true)
            },
          },
        ],
      },
    }
  }, [moduleConfig.tabs, t])

  const trialBalanceEntityConfig = useMemo((): EntityViewConfig => {
    const base = trialBalancesTableConfig(t)
    return {
      ...base,
      description: selectedReportId
        ? t("reports.trialBalance.filteredHint", { id: selectedReportId })
        : t("reports.trialBalance.selectReportHint"),
    }
  }, [t, selectedReportId])

  const dashboardsEntityConfig = useMemo((): EntityViewConfig => {
    const base = dashboardsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "view-dashboard",
            label: t("reports.actions.viewDashboard"),
            icon: Eye,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setViewDashboardId(String(first.id))
            },
          },
          {
            id: "add-widget",
            permission: { resource: "dashboard", action: "write" },
            isApplicable: ([row]) => canReadInsights && Boolean(row && dashboardRecordIdInCompany(row, insightScope) && dashboardAudience(row)),
            label: t("reports.actions.addWidget"),
            icon: Plus,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setSelectedDashboardId(String(first.id))
              setAddWidgetOpen(true)
            },
          },
          {
            id: "share-dashboard",
            permission: { resource: "dashboard", action: "write" },
            isApplicable: ([row]) => Boolean(row && dashboardRecordIdInCompany(row, insightScope) && dashboardAudience(row)),
            label: t("reports.actions.shareDashboard"),
            icon: Share2,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setShareDashboardId(String(first.id))
              setShareDashboardOpen(true)
            },
          },
        ],
      },
    }
  }, [t, canReadInsights, insightScope])

  const dashboardWidgetsEntityConfig = useMemo((): EntityViewConfig => {
    const base = dashboardWidgetsTableConfig(t)
    const view = base.view as EntityTableConfig
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: "where-used",
            label: t("reports.insightLibrary.whereUsed"),
            icon: Eye,
            permission: { resource: "dashboard_widget", action: "read" },
            requiresSelection: true,
            isApplicable: ([row]) => canReadInsights && Boolean(row && dashboardRecordIdInCompany(row, insightScope)),
            onClick: ([row]) => {
              const id = row && dashboardRecordIdInCompany(row, insightScope)
              if (!canReadInsights || !id) return
              setInsightDetails({ id, scopeKey: insightScopeKey })
            },
          },
          {
            id: "update-layout",
            permission: { resource: "dashboard_widget", action: "write" },
            isApplicable: ([row]) => canReadInsights && insightDashboardState.status === "ready"
              && Boolean(row && dashboardRecordIdInCompany(row, insightScope))
              && !dashboards.some((dashboard) => dashboardUsesWidget(dashboard, String(row?.id))),
            label: t("reports.actions.updateLayout"),
            icon: Grid3X3,
            requiresSelection: true,
            onClick: (rows) => {
              const first = rows[0]
              if (!first?.id) return
              setUpdateLayoutWidgetId(String(first.id))
              setUpdateLayoutOpen(true)
            },
          },
        ],
      },
    }
  }, [t, canReadInsights, insightScope, insightScopeKey, insightDashboardState.status, dashboards])

  const { locale } = useCurrencyFormat()
  const reportOutputConfig = useMemo((): EntityViewConfig => {
    const base = trialBalancesTableConfig(t)
    const view = base.view as EntityTableConfig
    const codes = moduleQueryState(currenciesQuery).status === "ready" ? currencyCodeMap(currencies) : new Map<string, string>()
    return { ...base, title: t("reports.workspace.accountTotals"), description: t("reports.workspace.outputHint"), view: { ...view, emptyMessage: t("reports.workspace.emptyOutput"), columns: view.columns.map((column) => column.type === "currency" ? {
      ...column,
      // Never relabel another currency's amounts with the operating-company default.
      render: (value, row) => typeof value === "number" ? formatStatementAmount(value, locale, codes.get(String(row.currencyId ?? row.currency_id))) : "—",
    } : column) } }
  }, [t, locale, currencies, currenciesQuery])
  const liveSections = useMemo(() => {
    const generated = reports.filter((r) => reportState.id(r.state) === "Generated").length
    const exported = reports.filter((r) => reportState.id(r.state) === "Exported").length

    const now = new Date()
    const chartSourceState = mergeModuleStates([moduleQueryState(accountAccountsQuery), moduleQueryState(accountMovesQuery), moduleQueryState(accountMoveLinesQuery), moduleQueryState(currenciesQuery)])
    const runwaySourceState = mergeModuleStates([chartSourceState, moduleQueryState(bankStatementsQuery)])
    const chartAccounts = accountAccounts.filter((account) => account.companyId === operatingCompanyId)
    const chartLines = accountMoveLines.filter((line) => line.companyId === operatingCompanyId)
    const chartMoves = accountMoves.filter((move) => move.companyId === operatingCompanyId)
    const chartBankStatements = bankStatements.filter((statement) => statement.companyId === operatingCompanyId)
    const accountsById = new Map(chartAccounts.map((account) => [String(account.id), account]))
    const companyCurrencyId = singleCurrencyId(
      chartMoves.map((move) => ({ currencyId: move.companyCurrencyId })),
      companies.find((company) => company.id === operatingCompanyId)?.currencyId,
    )
    const companyCurrencyCode = companyCurrencyId ? currencyCodeMap(currencies).get(companyCurrencyId) : undefined
    const money: ChartValueFormat = companyCurrencyCode ? { kind: "currency", currency: companyCurrencyCode } : { kind: "number" }
    const ninetyDays = 90 * 86_400_000
    const currentWindow = { startMs: now.getTime() - ninetyDays, endMs: now.getTime() }
    const previousWindow = { startMs: now.getTime() - 2 * ninetyDays, endMs: now.getTime() - ninetyDays - 1 }

    return mapDashboardWidgets(moduleConfig, (w) => {
        if (["rep-pl-trend", "rep-expense-breakdown"].includes(w.id) && (chartSourceState.status !== "ready" || !companyCurrencyCode)) {
          return { ...w, type: "diagnostic", data: { code: "missing-measure", message: chartSourceState.status !== "ready" ? "Financial source data is not ready. Refresh before interpreting this chart." : "Select a company with a known reporting currency to view this aggregate." } }
        }
        if (w.type === "combo-chart" && w.id === "rep-pl-trend") {
          return {
            ...w,
            data: { ...w.data, values: profitAndLossByMonth(chartLines, accountsById, now, 12, locale), valueFormat: money },
          }
        }
        if (w.type === "radial-gauge" && w.id === "rep-cash-runway") {
          if (runwaySourceState.status !== "ready" || !companyCurrencyCode) {
            return { ...w, type: "diagnostic", data: { code: "missing-measure", message: runwaySourceState.status !== "ready" ? "Financial source data is not ready. Refresh before interpreting this chart." : "Select a company with a known reporting currency to view this aggregate." } }
          }
          const runway = cashRunway(chartBankStatements, chartLines, accountsById, now, companyCurrencyId ?? undefined)
          if (!runway) {
            return { ...w, type: "diagnostic", data: { code: "missing-measure", message: "Cash runway is unavailable until reconciled bank balances and verified cash-flow evidence are connected." } }
          }
          if (runway.months === null) {
            const cashPositive = runway.cashBalance > 0
            return {
              ...w,
              data: {
                ...w.data,
                value: cashPositive ? 12 : 0,
                max: 12,
                display: cashPositive ? "∞" : "0.0",
                label: cashPositive ? "net cash positive" : "months of runway",
                tone: cashPositive ? "success" : "destructive",
                stats: [
                  { label: "Cash", value: formatChartValue(runway.cashBalance, money, locale) },
                  { label: "Net flow / mo", value: formatChartValue(-runway.monthlyNetBurn, money, locale) },
                  { label: "Outflows (90d)", value: formatChartValue(runway.outflows90d, money, locale) },
                ],
              },
            }
          }
          const tone = runway.months < 3 ? "destructive" : runway.months < 6 ? "warning" : "success"
          return {
            ...w,
            data: {
              ...w.data,
              value: Math.min(runway.months, 12),
              max: 12,
              display: runway.months >= 12 ? "12+" : runway.months.toFixed(1),
              label: "months of runway",
              tone,
              stats: [
                { label: "Cash", value: formatChartValue(runway.cashBalance, money, locale) },
                { label: "Net burn / mo", value: formatChartValue(runway.monthlyNetBurn, money, locale) },
                { label: "Outflows (90d)", value: formatChartValue(runway.outflows90d, money, locale) },
              ],
            },
          }
        }
        if (w.type === "ranked-bars" && w.id === "rep-expense-breakdown") {
          return {
            ...w,
            data: {
              ...w.data,
              items: expenseBreakdown(chartLines, accountsById, currentWindow, previousWindow),
              valueFormat: money,
              changeLabel: "vs prior 90 days",
            },
          }
        }
        if (w.type === "stat-cards") {
          return {
            ...w,
            data: {
              stats: [
                {
                  label: t("reports.dashboard.kpis.totalReports"),
                  value: String(reports.length),
                  icon: "BarChart2",
                },
                {
                  label: t("reports.dashboard.kpis.generated"),
                  value: String(generated),
                  icon: "CheckCircle",
                },
                {
                  label: t("reports.dashboard.kpis.exported"),
                  value: String(exported),
                  icon: "Download",
                },
                {
                  label: t("reports.dashboard.kpis.trialLines"),
                  value: String(trialBalances.length),
                  icon: "Scale",
                },
                {
                  label: t("reports.dashboard.kpis.templates"),
                  value: String(reportTemplates.length),
                  icon: "template",
                },
                {
                  label: t("reports.dashboard.kpis.scheduled"),
                  value: String(scheduledReports.length),
                  icon: "Calendar",
                },
                {
                  label: t("reports.dashboard.kpis.metrics"),
                  value: String(analyticsMetrics.length),
                  icon: "gauge",
                },
              ],
            },
          }
        }
        if (w.type === "quick-actions") {
          const handlers: Record<string, () => void> = {
            generate_report: () =>
              setQuickActionForm({ form: financialReportFormConfig, action: "generateReport" }),
            new_template: () =>
              setQuickActionForm({ form: reportTemplateFormConfig, action: "createReportTemplate" }),
            schedule_report: () =>
              setQuickActionForm({
                form: scheduledReportFormConfig,
                action: "createScheduledReport",
              }),
            new_metric: () =>
              setQuickActionForm({ form: analyticsMetricFormConfig, action: "createAnalyticsMetric" }),
            new_dashboard: () => setCreateDashboardOpen(true),
            new_widget: () => setCreateWidgetOpen(true),
          }
          return {
            ...w,
            data: {
              ...w.data,
              actions: w.data.actions.map((a) => ({
                ...a,
                onClick:
                  handlers[a.id] ??
                  (() => {
                    console.warn(`Unhandled quick action: ${a.id}`)
                    toast.error(`Unhandled quick action: ${a.id}`)
                  }),
              })),
            },
          }
        }
        return w
          })
  }, [
    locale,
    reports,
    accountAccounts,
    accountAccountsQuery,
    accountMoves,
    accountMovesQuery,
    accountMoveLines,
    accountMoveLinesQuery,
    bankStatements,
    bankStatementsQuery,
    companies,
    currenciesQuery,
    accountPayments,
    currencies,
    trialBalances,
    reportTemplates,
    scheduledReports,
    analyticsMetrics,
    moduleConfig,
    operatingCompanyId,
    t,
    scheduledReportFormConfig,
    financialReportFormConfig,
    reportTemplateFormConfig,
    analyticsMetricFormConfig,
  ])

  const config = useMemo(() => {
    const defaultCompanyId =
      operatingCompanyId != null && operatingCompanyId > 0n
        ? Number(operatingCompanyId)
        : undefined
    const baseTabs = withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
      if (tab.id === "dashboard") return { ...tab, label: t("reports.workspace.catalog") }
      if (tab.id === "reports") return routeReportId ? { ...tab, type: "custom" as const, customContent: (
        <ReportResult report={openedReport} sourceState={moduleQueryState(reportsQuery)} actionError={reportActionError}
          companyLabel={companySelectOptions.find((option) => option.value === String(operatingCompanyId))?.label ?? t("reports.workspace.unknown")}
          currencyLabel={moduleQueryState(currenciesQuery).status === "ready" ? currencySelectOptions.find((option) => option.value === String(openedReport?.resultCurrencyId ?? openedReport?.currencyId))?.label ?? t("reports.workspace.unknown") : t("reports.workspace.unknown")}
          onBack={() => router.push(reportWorkspaceHref(searchParams?.toString() ?? ""), { scroll: false })}
          actions={openedReport && checkPermission("financial_report", "write").allowed ? <>
            {reportCanDownload(openedReport) && (["pdf", "xlsx", "csv"] as const).map((format) => <Button key={format} variant="outline" disabled={exportFinancialReport.isPending || generateFinancialReport.isPending} onClick={() => { setReportActionError(null); void exportFinancialReport.mutateAsync({ reportId: String(openedReport.id), exportFormat: format }).catch((error: unknown) => setReportActionError(error instanceof Error ? error.message : t("reports.workspace.actionFailed"))) }}>{t(`reports.actions.${format === "pdf" ? "exportPdf" : format === "xlsx" ? "exportXlsx" : "exportCsv"}`)}</Button>)}
            {reportCanChange(openedReport) && <Button variant="outline" disabled={exportFinancialReport.isPending || generateFinancialReport.isPending} onClick={() => { setReportActionError(null); void generateFinancialReport.mutateAsync(String(openedReport.id)).catch((error: unknown) => setReportActionError(error instanceof Error ? error.message : t("reports.workspace.actionFailed"))) }}>{t("reports.actions.regenerate")}</Button>}
          </> : null}>
          {openedReport && statementKindForReportType(openedReport.reportType)
            ? <StatementsPanel key={String(openedReport.id)} organizationId={orgId} financialReports={[openedReport]} hideSelector currencyCode={moduleQueryState(currenciesQuery).status === "ready" ? currencyCodeMap(currencies).get(String(openedReport.resultCurrencyId ?? openedReport.currencyId)) : undefined} />
            : openedReport && agingKindForReportType(openedReport.reportType)
              ? <AgingReportView key={String(openedReport.id)} report={openedReport} currencyCode={moduleQueryState(currenciesQuery).status === "ready" ? currencyCodeMap(currencies).get(String(openedReport.resultCurrencyId ?? openedReport.currencyId)) : undefined} />
              : <><ModuleDataNotice state={moduleQueryState(trialBalancesQuery)} />{trialBalancesQuery.isLoading && <p role="status">{t("common.loading")}</p>}{moduleQueryState(trialBalancesQuery).status === "ready" && <EntityView config={reportOutputConfig} data={scopedReports(trialBalances, orgId, operatingCompanyId).filter((row) => String(row.reportId) === String(openedReport?.id))} />}</>}
        </ReportResult>
      ) } : { ...tab, entityConfig: financialReportsEntityConfig,
        createPermission: { resource: "financial_report", action: "create" as const },
        createForm: canGenerateReport ? financialReportFormConfig : undefined }
      if (tab.id === "trial-balance") return { ...tab, entityConfig: trialBalanceEntityConfig }
      if (tab.id === "report-templates") return { ...tab, entityConfig: reportTemplatesEntityConfig, createPermission: { resource: "report_template", action: "create" as const }, createForm: reportTemplateFormConfig }
      if (tab.id === "analytics-metrics") return { ...tab, entityConfig: analyticsMetricsEntityConfig, createPermission: { resource: "analytics_metric", action: "create" as const }, createForm: analyticsMetricFormConfig }
      if (tab.id === "scheduled-reports") {
        return {
          ...tab,
          entityConfig: scheduledReportsEntityConfig,
          createPermission: { resource: "scheduled_report", action: "create" as const }, createForm: scheduledReportFormConfig,
        }
      }
      if (tab.id === "dashboards") return { ...tab, entityConfig: dashboardsEntityConfig, createPermission: { resource: "dashboard", action: "create" as const }, createForm: dashboardFormConfig }
      if (tab.id === "dashboard-widgets") return { ...tab, entityConfig: dashboardWidgetsEntityConfig, createPermission: { resource: "dashboard_widget", action: "create" as const }, createForm: dashboardWidgetFormConfig }
      if (tab.id === "owner-reports") {
        return {
          ...tab,
          type: "custom" as const,
          customContent: (
            <OwnerReportsPanel
              organizationId={orgId}
              companies={companies}
              currencies={moduleQueryState(currenciesQuery).status === "ready" ? currencies : undefined}
              defaultCompanyId={defaultCompanyId}
            />
          ),
        }
      }
      if (tab.id === "pivot-explorer") {
        return {
          ...tab,
          type: "custom" as const,
          customContent: (
            <PivotExplorer
              key={String(operatingCompanyId)}
              organizationId={orgId}
              companyId={operatingCompanyId}
              financialReports={reports}
              trialBalances={scopedReports(trialBalances, orgId, operatingCompanyId)}
              reportsState={moduleQueryState(reportsQuery)}
              balancesState={moduleQueryState(trialBalancesQuery)}
            />
          ),
        }
      }
      if (tab.id === "statements") {
        return {
          ...tab,
          type: "custom" as const,
          customContent: (
            <StatementsPanel
              organizationId={orgId}
              financialReports={reports as Record<string, unknown>[]}
            />
          ),
        }
      }
      if (tab.id === "vat-report") {
        const company = companies.find((row) => String(row.id) === String(operatingCompanyId))
        const companyRecord = company as { addressCountryCode?: unknown; countryCode?: unknown } | undefined
        const companyCountryCode =
          typeof companyRecord?.addressCountryCode === "string"
            ? companyRecord.addressCountryCode
            : typeof companyRecord?.countryCode === "string"
              ? companyRecord.countryCode
              : undefined
        return {
          ...tab,
          type: "custom" as const,
          customContent: (
            <VatReportPanel
              key={validPeriodContext ? `${validPeriodContext.organizationId}:${validPeriodContext.companyId}:${validPeriodContext.periodId}` : `vat:${orgId}:${operatingCompanyId}`}
              organizationId={orgId}
              companyId={operatingCompanyId}
              companyCurrencyId={company?.currencyId?.toString()}
              companyCountryCode={companyCountryCode}
              financialReports={reports as Record<string, unknown>[]}
              periodContext={validPeriodContext ?? undefined}
              sourceState={moduleQueryState(reportsQuery)}
            />
          ),
        }
      }
      if (tab.id === "query-builder") {
        if (missingRequirements(buildWidgets.requires, checkPermission).length) return {
          ...tab, type: "custom" as const,
          customContent: <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">Building widgets requires permission to read and create reusable widgets. See My access for details.</p>,
        }
        return {
          ...tab,
          type: "custom" as const,
          customContent: (
            <QueryBuilder
              organizationId={orgId}
              companyId={operatingCompanyId}
              dashboards={attachableDashboards}
              status={queryBuilderStatus}
              onStatusChange={setQueryBuilderStatus}
            />
          ),
        }
      }
      return tab
    })

    const aiReportTabs = [
      {
        id: "report-composer",
        label: t("aiHarness.tabs.reportComposer"),
        type: "custom" as const,
        customContent: (
          <ReportComposerPanel
            organizationId={orgId}
            companies={companies as unknown as Record<string, unknown>[]}
            defaultCompanyId={defaultCompanyId}
          />
        ),
      },
      {
        id: "report-analysis",
        label: t("aiHarness.reportAnalysis.title"),
        type: "custom" as const,
        customContent: (
          <ReportAnalysisPanel
            organizationId={orgId}
            companies={companies as unknown as Record<string, unknown>[]}
            defaultCompanyId={defaultCompanyId}
            savedRun={savedAiRun}
            runHrefBase="/reports"
            historyHref="/settings?section=ai-runs"
          />
        ),
      },
      {
        id: "finance-reviews",
        label: t("aiHarness.finance.title"),
        type: "custom" as const,
        customContent: (
          <FinanceReviewPanel
            organizationId={orgId}
            companies={companies as unknown as Record<string, unknown>[]}
            defaultCompanyId={defaultCompanyId}
            savedRun={savedAiRun}
            runHrefBase="/reports"
          />
        ),
      },
    ]

    const baseWorkspaceNav = moduleConfig.workspaceNav
    const workspaceNav = baseWorkspaceNav
      ? {
          ...baseWorkspaceNav,
          workspaces: [
            ...baseWorkspaceNav.workspaces,
            {
              id: "ai-analysis",
              label: t("reports.workspace.aiAnalysis", { defaultValue: "AI reviews" }),
              tabIds: ["report-composer", "report-analysis", "finance-reviews"],
            },
          ],
        }
      : undefined

    return {
      ...moduleConfig,
      workspaceNav,
      tabs: [...baseTabs, ...aiReportTabs],
    }
  }, [
      liveSections,
      moduleConfig,
      financialReportsEntityConfig,
      financialReportFormConfig,
      validPeriodContext,
      reportsQuery,
      trialBalanceEntityConfig,
      reportTemplatesEntityConfig,
      analyticsMetricsEntityConfig,
      scheduledReportsEntityConfig,
      dashboardsEntityConfig,
      dashboardWidgetsEntityConfig,
      dashboardFormConfig,
      dashboardWidgetFormConfig,
      scheduledReportFormConfig,
      reportTemplateFormConfig,
      analyticsMetricFormConfig,
      reports,
      trialBalances,
      attachableDashboards,
      queryBuilderStatus,
      companies,
      operatingCompanyId,
      orgId,
      savedAiRun,
      t,
      routeReportId, openedReport, companySelectOptions, currencySelectOptions, router, searchParams, checkPermission, canGenerateReport, exportFinancialReport, generateFinancialReport, trialBalancesQuery, currencies, currenciesQuery, reportOutputConfig, reportActionError
    ],
  )

  const renderAuthoringPreview = (values: FormValues, formConfig: FormConfig) => {
    if (formConfig.id === "new-analytics-metric") return <MetricAuthoringPreview values={values} config={formConfig} />
    if (!reportAuthoringKind(formConfig.id)) return null
    return <ReportAuthoringPreview values={values} config={formConfig} organizationId={orgId} companyLabel={companySelectOptions.find((option) => option.value === String(operatingCompanyId ?? ""))?.label} />
  }

  const data = useMemo(
    () => ({
      reports: reports as unknown as Record<string, unknown>[],
      "trial-balance": filteredTrialBalances as unknown as Record<string, unknown>[],
      "report-templates": reportTemplates as unknown as Record<string, unknown>[],
      "scheduled-reports": scheduledReports as unknown as Record<string, unknown>[],
      "analytics-metrics": analyticsMetrics as unknown as Record<string, unknown>[],
      dashboards: scopedDashboards,
      "dashboard-widgets": scopedWidgets,
    }),
    [reports, filteredTrialBalances, reportTemplates, scheduledReports, analyticsMetrics, scopedDashboards, scopedWidgets],
  )

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    const source = action === "createReportTemplate" ? reportTemplatesQuery
      : action === "createScheduledReport" ? scheduledReportsQuery
      : action === "createAnalyticsMetric" ? analyticsMetricsQuery
      : action === "createDashboard" ? dashboardsQuery
      : action === "createDashboardWidget" ? dashboardWidgetsQuery : null
    if (source && moduleQueryState(source).status !== "ready") throw new Error(t("reports.forms.sourceUnavailable", { defaultValue: "Required report records could not be verified. Retry their source list before saving. Your entries are retained." }))
    if (action === "createReport" || action === "generateReport") {
      if (reportActionLive.current.scope !== reportActionScope || !reportActionLive.current.allowed) throw new Error("Report access or data changed. Review My access and reload the report list.")
      if (moduleQueryState(currenciesQuery).status !== "ready") throw new Error(t("reports.workspace.currencyUnavailable"))
      if (periodRequested && (!validPeriodContext || validPeriodContext.reportType !== "trial-balance")) throw new Error("The selected period report context is not ready for trial balance generation")
      const created = await createFinancialReportFlow.mutateAsync(toCreateFinancialReportPayload(validPeriodContext ? applyPeriodReportFormContext(formData, validPeriodContext) : formData))
      if (reportActionLive.current.scope === reportActionScope && reportActionLive.current.allowed) openReport(created.id)
    } else if (action === "createReportTemplate") {
      await createReportTemplate.mutateAsync(toCreateReportTemplatePayload(formData))
    } else if (action === "createScheduledReport") {
      if (moduleQueryState(reportTemplatesQuery).status !== "ready") throw new Error(t("reports.forms.scheduledReport.sourceUnavailable", { defaultValue: "Report templates could not be verified. Retry Report templates before saving this schedule. Your entries are retained." }))
      await createScheduledReport.mutateAsync(toCreateScheduledReportPayload(formData))
    } else if (action === "createAnalyticsMetric") {
      await createAnalyticsMetric.mutateAsync(toCreateAnalyticsMetricPayload(formData))
    } else if (action === "createDashboard") {
      await createDashboard.mutateAsync(toCreateDashboardPayload(formData))
      setCreateDashboardOpen(false)
    } else if (action === "createDashboardWidget") {
      await createDashboardWidget.mutateAsync({
        ...toCreateDashboardWidgetPayload(formData),
        creationRequestId: globalThis.crypto.randomUUID(),
      })
      setCreateWidgetOpen(false)
    } else {
      throw new Error(t("reports.forms.unsupportedAction", { defaultValue: "This form action is unavailable. Close and reopen the form before trying again." }))
    }
  }

  const isFormMutationPending =
    createFinancialReportFlow.isPending ||
    generateFinancialReport.isPending ||
    exportFinancialReport.isPending ||
    archiveFinancialReport.isPending ||
    deleteFinancialReport.isPending ||
    createReportTemplate.isPending ||
    createScheduledReport.isPending ||
    createAnalyticsMetric.isPending ||
    updateReportTemplate.isPending ||
    updateMetricValues.isPending ||
    recordReportRun.isPending ||
    updateFinancialReport.isPending ||
    createDashboard.isPending ||
    createDashboardWidget.isPending ||
    addWidgetToDashboard.isPending ||
    updateWidgetLayout.isPending ||
    shareDashboard.isPending ||
    importReportTemplateCsv.isPending ||
    importAnalyticsMetricCsv.isPending

  const quickActionConfig = quickActionForm?.action === "createReport" || quickActionForm?.action === "generateReport" ? mergeFieldDefaultValues(financialReportFormConfig, validPeriodContext ? periodReportFormDefaults(validPeriodContext) : { reportType: quickActionForm?.reportType ?? "trialBalance" })
    : quickActionForm?.action === "createReportTemplate" ? reportTemplateFormConfig
    : quickActionForm?.action === "createScheduledReport" ? scheduledReportFormConfig
    : quickActionForm?.action === "createAnalyticsMetric" ? analyticsMetricFormConfig
    : quickActionForm?.form ?? financialReportFormConfig
  const quickActionSource = quickActionForm?.action === "createReportTemplate" ? moduleQueryState(reportTemplatesQuery)
    : quickActionForm?.action === "createScheduledReport" ? mergeModuleStates([moduleQueryState(scheduledReportsQuery), moduleQueryState(reportTemplatesQuery)])
    : quickActionForm?.action === "createAnalyticsMetric" ? moduleQueryState(analyticsMetricsQuery)
    : mergeModuleStates([moduleQueryState(reportsQuery), moduleQueryState(currenciesQuery)])
  const quickActionBlocked = quickActionForm != null && quickActionSource.status !== "ready"

  // The actor is part of ModuleView's scope key. Mounting its interactive state
  // before initial authorization resolves would discard selections and drafts
  // as soon as that key acquires the actor, even though the session did not change.
  if (permissionsReady === false || !currentUser?.id) {
    return (
      <PageSkeleton
        kind="workspace"
        className="p-(--panel-padding)"
        aria-label={t("common.loading", { defaultValue: "Loading…" })}
      />
    )
  }

  if (periodRequested && periodState.status !== "ready") return <ReportPeriodNotice state={periodState} context={periodContext} />

  return (
    <EntityLabelsProvider value={entityLabels}>
      {validPeriodContext ? <ReportPeriodNotice state={periodState} context={validPeriodContext} /> : null}
      <ModuleView
        workspaceTools={reportsWorkspace({ organizationId, companyId: operatingCompanyId }, !periodRequested && moduleQueryState(reportsQuery).status === "ready" && reports.every(report => report.state) ? {
          drafts: reports.filter(report => report.state === "draft").length,
          generated: reports.filter(report => report.state === "generated").length,
        } : {})}
        key={reportActionScope}
        assistantFormBlocked={quickActionForm !== null || editReportOpen || editTemplateOpen || metricValuesOpen || recordRunOpen || createDashboardOpen || createWidgetOpen || addWidgetOpen || Boolean(selectedInsight)}
        onAssistantFormScopeChange={() => { setQuickActionForm(null); setAssistantPrompt(undefined) }}
        assistantCreate={{
          tabIds: ["reports"],
          open: (_tabId, prompt) => {
            if (missingRequirements(generateReport.requires, checkPermission).length) return "denied"
            const state = moduleQueryState(reportsQuery)
            if (state.status === "loading") return "loading"
            if (state.status !== "ready" || !operatingCompanyId || !currentUser?.id) return "unavailable"
            setQuickActionForm({ form: financialReportFormConfig, action: "generateReport" })
            setAssistantPrompt(prompt)
            return "opened"
          },
        }}
        config={config}
        dashboardCompositionOwned
        dashboardContent={<ReportStart reportTypes={validPeriodContext ? ["trialBalance"] : undefined} canGenerate={canGenerateReport} sourceState={moduleQueryState(reportsQuery)} onGenerate={(reportType) => setQuickActionForm({ form: financialReportFormConfig, action: "generateReport", reportType })}><details ref={reportOverviewRef} open><summary className="cursor-pointer py-3 text-sm font-medium">{t("reports.workspace.overview")}</summary><ModuleInsights hideTitle input={{ module: "reports", organizationId, companyId: operatingCompanyId ?? 0n, records: { rows: reports, state: moduleQueryState(reportsQuery) }, currencies: { rows: currencies, state: moduleQueryState(currenciesQuery) } }} sections={liveSections.filter((section) => section.id !== "rep-quick-actions-section")} domainSections={liveSections.filter((section) => section.id === "rep-finance")} /></details></ReportStart>}
        data={data}
        dataState={{ reports: moduleQueryState(reportsQuery), "trial-balance": mergeModuleStates([moduleQueryState(reportsQuery), moduleQueryState(trialBalancesQuery)]), "vat-report": moduleQueryState(reportsQuery), "report-templates": moduleQueryState(reportTemplatesQuery), "scheduled-reports": moduleQueryState(scheduledReportsQuery), "analytics-metrics": moduleQueryState(analyticsMetricsQuery), dashboards: moduleQueryState(dashboardsQuery), "dashboard-widgets": moduleQueryState(dashboardWidgetsQuery) }}
        onFormSubmit={handleFormSubmit}
        renderCreatePreview={(_tabId, values, formConfig) => renderAuthoringPreview(values, formConfig)}
        isPending={isFormMutationPending}
        onRowClick={(tabId, row) => {
          if (tabId === "reports") {
            const id = row.id
            setSelectedReportId(id != null ? String(id) : null)
          }
        }}
      />
      <FormModal
        open={quickActionForm !== null}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionConfig}
        draftKey={`company:${operatingCompanyId}`}
        aiAssist={assistantPrompt ? { companyId: Number(operatingCompanyId), entityType: "financial_report", initialPrompt: assistantPrompt } : undefined}
        submissionDisabled={quickActionBlocked}
        submitError={quickActionBlocked ? t("reports.forms.sourceUnavailable", { defaultValue: "Required report records could not be verified. Retry their source list before saving. Your entries are retained." }) : null}
        formLeadingActions={quickActionBlocked && "onRetry" in quickActionSource && quickActionSource.onRetry ? <Button type="button" variant="outline" onClick={quickActionSource.onRetry}>{t("common.retry", { defaultValue: "Retry" })}</Button> : undefined}
        renderPreview={(values) => renderAuthoringPreview(values, quickActionConfig)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (quickActionForm) {
            await handleFormSubmit("dashboard", quickActionForm.action, formData)
            setQuickActionForm(null)
          }
        }}
      />
      <FormModal
        open={editTemplateOpen}
        onOpenChange={(open) => {
          if (!open) {
            setEditTemplateOpen(false)
            setEditTemplateId(null)
            setEditTemplateInitial(null)
          }
        }}
        key={`template-editor-${editTemplateId ?? "closed"}`}
        config={templateEditorForm(t, editTemplateInitial ?? { orientation: "Portrait" }, updateReportTemplate.isPending)}
        renderPreview={(values) => <TemplateLayoutPreview values={values} />}
        showSubmitSuccessToast={false}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (editTemplateId == null || !editTemplateInitial) throw new Error("No template selected")
          await updateReportTemplate.mutateAsync({
            expected: editTemplateInitial,
            templateId: editTemplateId,
            params: {
              orientation: String(formData.orientation ?? editTemplateInitial.orientation),
              paperFormat:
                formData.paperFormat != null && String(formData.paperFormat).trim() !== ""
                  ? String(formData.paperFormat).trim()
                  : undefined,
              templateContent:
                formData.templateContent != null && String(formData.templateContent) !== ""
                  ? String(formData.templateContent)
                  : undefined,
            },
          })
          toast.success(t("reports.layout.saved", { defaultValue: "Template layout saved" }))
        }}
      />
      <FormModal
        open={metricValuesOpen}
        onOpenChange={(open) => {
          if (!open) {
            setMetricValuesOpen(false)
            setMetricValuesId(null)
          }
        }}
        config={updateMetricValuesForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (metricValuesId == null) throw new Error(t("reports.forms.selectedRecordUnavailable", { defaultValue: "The selected record is unavailable. Close and reopen this form." }))
          const cv = Number(formData.currentValue)
          if (!Number.isFinite(cv)) throw new Error("Invalid current value")
          const pvRaw = formData.previousValue
          const pv =
            pvRaw != null && String(pvRaw).trim() !== ""
              ? Number(pvRaw)
              : undefined
          await updateMetricValues.mutateAsync({
            metricId: metricValuesId,
            params: {
              currentValue: cv,
              previousValue: pv !== undefined && Number.isFinite(pv) ? pv : undefined,
            },
          })
        }}
      />
      <FormModal
        open={recordRunOpen}
        onOpenChange={(open) => {
          if (!open) {
            setRecordRunOpen(false)
            setRecordRunScheduledId(null)
          }
        }}
        config={recordScheduledRunForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (recordRunScheduledId == null) throw new Error(t("reports.forms.selectedRecordUnavailable", { defaultValue: "The selected record is unavailable. Close and reopen this form." }))
          const raw = formData.nextRun
          if (raw == null || String(raw).trim() === "") {
            throw new Error("Next run is required")
          }
          await recordReportRun.mutateAsync({
            reportId: recordRunScheduledId,
            nextRun: raw as string | number | Date,
          })
          setRecordRunOpen(false)
          setRecordRunScheduledId(null)
        }}
      />
      {csvKind && csvFormConfig ? (
        <CsvImportModal
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={csvKind === "report_template" ? "report_template" : "analytics_metric"}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === "report_template") {
              await importReportTemplateCsv.mutateAsync(text)
            } else {
              await importAnalyticsMetricCsv.mutateAsync(text)
            }
          }}
        />
      ) : null}

      {/* Update Financial Report Modal */}
      <FormModal
        open={editReportOpen}
        onOpenChange={(open) => {
          if (!open) {
            setEditReportOpen(false)
            setEditReportId(null)
          }
        }}
        config={updateFinancialReportForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (editReportId == null) return
          await updateFinancialReport.mutateAsync({
            reportId: editReportId,
            patch: toUpdateFinancialReportFormPayload(formData),
          })
          setEditReportOpen(false)
          setEditReportId(null)
        }}
      />

      {/* Create Dashboard Modal */}
      <FormModal
        open={createDashboardOpen}
        onOpenChange={(open) => !open && setCreateDashboardOpen(false)}
        config={dashboardFormConfig}
        renderPreview={(values) => renderAuthoringPreview(values, dashboardFormConfig)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          await handleFormSubmit("dashboard", "createDashboard", formData)
        }}
      />

      {/* Create Dashboard Widget Modal */}
      <FormModal
        open={createWidgetOpen}
        onOpenChange={(open) => !open && setCreateWidgetOpen(false)}
        config={dashboardWidgetFormConfig}
        renderPreview={(values) => renderAuthoringPreview(values, dashboardWidgetFormConfig)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          await handleFormSubmit("dashboard", "createDashboardWidget", formData)
        }}
      />

      {/* Add Widget to Dashboard Modal */}
      <FormModal
        open={addWidgetOpen}
        onOpenChange={(open) => {
          if (!open) {
            setAddWidgetOpen(false)
            setSelectedDashboardId(null)
          }
        }}
        config={addWidgetFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (selectedDashboardId == null) return
          const widgetId = String(formData.widgetId)
          await addWidgetToDashboard.mutateAsync({
            dashboardId: selectedDashboardId,
            widgetId,
          })
          setAddWidgetOpen(false)
          setSelectedDashboardId(null)
        }}
      />

      <FormModal
        open={updateLayoutOpen}
        onOpenChange={(open) => {
          if (!open) {
            setUpdateLayoutOpen(false)
            setUpdateLayoutWidgetId(null)
          }
        }}
        config={updateWidgetLayoutForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (updateLayoutWidgetId == null) return
          await updateWidgetLayout.mutateAsync({
            widgetId: updateLayoutWidgetId,
            layout: {
              x: Number(formData.x ?? 0),
              y: Number(formData.y ?? 0),
              width: formData.width ?? "4",
              height: Number(formData.height ?? 200),
            },
          })
          setUpdateLayoutOpen(false)
          setUpdateLayoutWidgetId(null)
        }}
      />

      {/* Share Dashboard Modal */}
      <FormModal
        open={shareDashboardOpen && !!currentAudience && canWriteDashboard}
        onOpenChange={(open) => {
          if (!open) {
            setShareDashboardOpen(false)
            setShareDashboardId(null)
          }
        }}
        config={{
          ...mergeFieldDefaultValues(shareDashboardForm(t), {
            userId: currentAudience?.expectedUsers.join(", ") ?? "",
            teamId: currentAudience?.expectedGroups.join(", ") ?? "",
          }),
          description: t("reports.placement.shareHint"),
          submitLabel: t("reports.placement.replace"),
        }}
        renderPreview={(values) => {
          const next = parseDashboardAudience(values.userId, values.teamId)
          if (!next || !currentAudience) return <p role="alert">{t("reports.placement.invalidAudience")}</p>
          return <DashboardAudiencePreview current={currentAudience} next={next} />
        }}
        isPending={isFormMutationPending}
        onSubmit={async (formData) => {
          if (shareDashboardId == null || !currentAudience || !canWriteDashboard) return
          const next = parseDashboardAudience(formData.userId, formData.teamId)
          if (!next) throw new Error(t("reports.placement.invalidAudience"))
          const result = await dashboardsQuery.refetch()
          const fresh = result.data?.find((row) => dashboardRecordIdInCompany(row, insightScope) === shareDashboardId)
          if (result.error || !fresh || JSON.stringify(dashboardAudience(fresh)) !== JSON.stringify(currentAudience)) {
            throw new Error(t("reports.placement.reviewLatest"))
          }
          await shareDashboard.mutateAsync({
            dashboardId: shareDashboardId,
            params: {
              shareWith: next.expectedUsers,
              shareWithGroups: next.expectedGroups,
            },
          })
          setShareDashboardOpen(false)
          setShareDashboardId(null)
        }}
      />

      {selectedInsight && operatingCompanyId ? (
        <InsightLibraryDialog
          key={`${insightScopeKey}:${selectedInsight.id}`}
          organizationId={orgId}
          companyId={operatingCompanyId}
          widget={selectedInsight}
          dashboards={insightDashboards}
          dashboardState={insightDashboardState}
          canDuplicate={checkPermission("dashboard_widget", "create").allowed}
          canAttach={checkPermission("dashboard", "write").allowed}
          onClose={() => setInsightDetails(null)}
          onOpenDashboard={(id) => {
            setInsightDetails(null)
            setViewDashboardRange("all")
            setViewDashboardId(id)
          }}
        />
      ) : null}

      <Dialog
        open={viewDashboardId != null}
        onOpenChange={(open) => {
          if (!open) {
            setViewDashboardId(null)
            setViewDashboardRange("all")
          }
        }}
      >
        <ErpModalContent size="review">
          <ErpModalHeader>
            <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 space-y-1">
                <DialogTitle>{String(viewDashboard?.name ?? t("reports.dashboards.title"))}</DialogTitle>
                {viewDashboard?.description ? (
                  <DialogDescription>{String(viewDashboard.description)}</DialogDescription>
                ) : null}
              </div>
              {viewDashboard ? (
                <div className="flex flex-wrap items-center gap-2">
                  <div data-testid="stored-dashboard-time-range">
                    <HistoryPeriodSelect value={viewDashboardRange} onChange={setViewDashboardRange} timeZone={dashboardTimeZone} enableShortcuts />
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-2"
                    data-testid="stored-dashboard-export"
                    onClick={() => void handleStoredDashboardExport()}
                    disabled={
                      storedDashboardLoading
                      || storedDashboardRefreshing
                      || !storedDashboardExport.allowed
                    }
                    title={storedDashboardExport.reason}
                  >
                    <Download className="h-4 w-4" />
                    {t("reports.actions.exportDashboard")}
                  </Button>
                </div>
              ) : null}
            </div>
          </ErpModalHeader>
          <ErpModalBody>
            {viewDashboard ? (
              storedDashboardLoading ? (
                <p
                  role="status"
                  className="text-sm text-muted-foreground"
                  data-testid="stored-dashboard-loading"
                >
                  {t("common.loading", "Loading…")}
                </p>
              ) : (
                <ModalStack spacing="compact">
                  {storedDashboardRefreshing ? (
                    <p
                      role="status"
                      className="text-sm text-muted-foreground"
                      data-testid="stored-dashboard-refreshing"
                    >
                      {t("reports.dashboards.sourceRefreshing")}
                    </p>
                  ) : null}
                  {storedDashboardIssue ? (
                    <div
                      role="alert"
                      className="space-y-3 rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-(--panel-padding) py-(--item-padding) text-sm"
                      data-testid={
                        storedDashboardIssue.kind === "denied"
                          ? "stored-dashboard-denied"
                          : "stored-dashboard-error"
                      }
                    >
                      <p>
                        {storedDashboardIssue.kind === "denied"
                          ? t("reports.dashboards.sourceDenied")
                          : t("reports.dashboards.sourceError")}
                      </p>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => void retryStoredDashboard()}
                        data-testid="stored-dashboard-retry"
                      >
                        {t("reports.dashboards.retrySource")}
                      </Button>
                    </div>
                  ) : null}
                  {incompleteLayout && (
                    <p role="alert" data-testid="stored-dashboard-incomplete">
                      {t("reports.placement.incomplete")}
                    </p>
                  )}
                  {!storedDashboardExport.allowed && storedDashboardExport.reason ? (
                    <p
                      role="status"
                      data-testid="stored-dashboard-export-blocked"
                      className="rounded-(--panel-radius) border border-warning/35 bg-warning/8 px-3 py-2 text-sm text-foreground"
                    >
                      {storedDashboardExport.reason}
                    </p>
                  ) : null}
                  {layout && viewDashboardId && operatingCompanyId && storedDashboardExport.allowed && (
                    <DashboardLayoutEditor
                      key={`${insightScopeKey}:${viewDashboardId}`}
                      organizationId={orgId}
                      companyId={operatingCompanyId}
                      dashboardId={viewDashboardId}
                      layout={layout}
                      canPublish={canWriteDashboard}
                      personal={personal}
                      reload={reloadDashboard}
                    />
                  )}
                  {shopSales.controls}
                  <StoredDashboardView
                    ref={storedDashboardRef}
                    dashboard={viewDashboard}
                    widgets={exportWidgets}
                    dataSources={storedDashboardDataSources}
                    sourceStates={storedDashboardSourceStates}
                    resolution={storedDashboardResolution ?? undefined}
                    timeRange={viewDashboardTimeRange}
                    organizationId={orgId}
                  />
                </ModalStack>
              )
            ) : null}
          </ErpModalBody>
        </ErpModalContent>
      </Dialog>
    </EntityLabelsProvider>
  )
}
