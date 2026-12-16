"use client"

import { useEffect, useMemo, useState } from "react"
import { useSearchParams } from "next/navigation"
import { i18n, useTranslation } from "@lumiere/i18n"
import { Button, buttonVariants } from "@lumiere/ui/components/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@lumiere/ui/components/card"
import {
  Field,
  FieldGroup,
  FieldLabel,
} from "@lumiere/ui/components/field"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@lumiere/ui/components/input-group"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { Badge } from "@lumiere/ui/components/badge"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import { DashboardGrid, RankedBarList } from "@lumiere/ui"
import {
  AlertCircle,
  Building2,
  Clock,
  Eye,
  FileText,
  Download,
} from "lucide-react"

import type {
  DailyBusinessSummaryReportV1,
  LowStockReportV1,
  MarginSupplyScenario,
  MoneyAmount,
  ReportCatalogEntry,
  ReportPreview,
  StockMovementReportV1,
} from "@lumiere/erp-shared/report-schemas"
import { accountMoveHref, expenseSheetHref, moduleTabHref } from "@lumiere/erp-shared/record-links"
import { isReportPreviewAvailable } from "@lumiere/erp-shared/report-schemas"
import {
  exactReportId,
  useReportCatalog,
  useGeneratedOwnerReportHistory,
  useRerunOwnerReport,
  useReportPdf,
  useReportPreview,
  useCreateOwnerReportSchedule,
  useOwnerReportScheduleRecipients,
  useOwnerReportSchedulePreview,
  useOwnerReportSchedules,
  useRunOwnerReportSchedule,
  useUpdateOwnerReportSchedule,
} from "@lumiere/query-hooks/hooks/owner-reports"
import { downloadPivotTableXlsx } from "@lumiere/query-hooks/hooks/templates"
import {
  companyRowsToSelectOptions,
  type CompanyLookupRow,
} from "@/lib/form-lookup"
import { toast } from "sonner"
import {
  createMarginSupplyDashboard,
  DEFAULT_MARGIN_SUPPLY_SCENARIO_DRAFT,
  marginSupplyScenarioFromDraft,
  marginSupplyXlsxData,
  MARGIN_SUPPLY_SCENARIO_FIELDS,
} from "@/lib/margin-supply-outlook-config"
import { MarginSupplyScenarioImport } from "@/lib/margin-supply-scenario-import"
import type { ImportedMarginSupplyScenario } from "@/lib/margin-supply-scenario-csv"

interface OwnerReportsPanelProps {
  organizationId: bigint
  companies: readonly CompanyLookupRow[]
  defaultCompanyId?: number
}

function formatMoney(amount: MoneyAmount): string {
  const value = amount.minorUnits / 10 ** amount.scale
  return value.toLocaleString(undefined, {
    minimumFractionDigits: amount.scale,
    maximumFractionDigits: amount.scale,
  })
}

function moneyValue(amount: MoneyAmount): number {
  return amount.minorUnits / 10 ** amount.scale
}

function todayInputValue(): string {
  return new Date().toISOString().slice(0, 10)
}

function timezoneInputValue(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone
}

function downloadReportPdf(blob: Blob, reportKey: string) {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = `${reportKey}.pdf`
  anchor.click()
  URL.revokeObjectURL(url)
}

function ownerReportXlsxData(preview: ReportPreview): { title: string; headers: string[]; rows: (string | number)[][] } {
  if (preview.reportKey === "margin_supply_outlook_v1") return marginSupplyXlsxData(preview)
  if (preview.reportKey === "low_stock_v1") return { title: i18n.t("reports.ownerReportsPanel.lowStockReport"), headers: [i18n.t("reports.builtIn.marginSupplyOutlookConfig.createMarginSupplyDashboard.product.label"), i18n.t("demo.tables.products.columns.sku"), i18n.t("inventory.stockOnHand.columns.availableQuantity"), i18n.t("reports.ownerReportsPanel.reorderPoint"), i18n.t("reports.ownerReportsPanel.forecast")], rows: preview.report.lines.map((line) => [line.name, line.sku ?? "", line.available, line.reorderPoint, line.forecast]) }
  if (preview.reportKey === "stock_movement_v1") return { title: i18n.t("reports.ownerReportsPanel.stockMovementReport"), headers: [i18n.t("reports.builtIn.marginSupplyOutlookConfig.createMarginSupplyDashboard.product.label"), i18n.t("hr.attendance.columns.source"), i18n.t("reports.ownerReportsPanel.destination"), i18n.t("demo.forms.newOrder.fields.quantity"), i18n.t("crm.builtIn.moduleDashboardConfigs.crmDashboard.value.label")], rows: preview.report.lines.map((line) => [line.productName, line.sourceLocation, line.destinationLocation, line.quantity, line.valuationReference.minorUnits / 10 ** line.valuationReference.scale]) }
  if (preview.reportKey === "sales_by_product_v1") return { title: i18n.t("reports.ownerReportsPanel.salesByProduct"), headers: [i18n.t("reports.builtIn.marginSupplyOutlookConfig.createMarginSupplyDashboard.product.label"), i18n.t("demo.forms.newOrder.fields.quantity"), i18n.t("reports.ownerReportsPanel.grossSales"), i18n.t("reports.ownerReportsPanel.netSales"), i18n.t("moduleInsights.workspaces.returns"), i18n.t("reports.builtIn.marginSupplyOutlookConfig.createMarginSupplyDashboard.margin.label")], rows: preview.report.lines.map((line) => [line.productName, line.quantity, line.grossSales.minorUnits / 10 ** line.grossSales.scale, line.netSales.minorUnits / 10 ** line.netSales.scale, line.returns.minorUnits / 10 ** line.returns.scale, line.margin.minorUnits / 10 ** line.margin.scale]) }
  if (preview.reportKey === "purchase_spend_v1") return { title: i18n.t("reports.ownerReportsPanel.purchaseSpend"), headers: [i18n.t("accounting.forms.operationalPaymentTransaction.supplier"), i18n.t("reports.builtIn.marginSupplyOutlookConfig.createMarginSupplyDashboard.product.label"), i18n.t("demo.forms.newOrder.fields.quantity"), i18n.t("reports.ownerReportsPanel.spend")], rows: preview.report.lines.map((line) => [line.supplierName, line.productName, line.quantity, line.spend.minorUnits / 10 ** line.spend.scale]) }
  if (preview.reportKey === "payment_fee_summary_v1") return { title: i18n.t("reports.ownerReportsPanel.paymentFeeSummary"), headers: [i18n.t("reports.ownerReportsPanel.providerAccount"), i18n.t("reports.ownerReportsPanel.bearer"), i18n.t("reports.ownerReportsPanel.fee"), i18n.t("reports.ownerReports.columns.tax"), i18n.t("common.entityView.pivotTotal")], rows: preview.report.lines.map((line) => [line.providerAccount, line.bearer, line.amount.minorUnits / 10 ** line.amount.scale, line.tax.minorUnits / 10 ** line.tax.scale, line.total.minorUnits / 10 ** line.total.scale]) }
  if (preview.reportKey === "monthly_owner_report_v1") return { title: i18n.t("reports.ownerReportsPanel.monthlyOwnerReport"), headers: [i18n.t("reports.ownerReports.sections.sales"), i18n.t("reports.ownerReportsPanel.purchaseSpend2"), i18n.t("reports.ownerReportsPanel.paymentFees"), i18n.t("reports.ownerReportsPanel.stockMovementValue"), i18n.t("reports.ownerReportsPanel.stockMovementCount")], rows: [[preview.report.sales.minorUnits / 10 ** preview.report.sales.scale, preview.report.purchaseSpend.minorUnits / 10 ** preview.report.purchaseSpend.scale, preview.report.paymentFees.minorUnits / 10 ** preview.report.paymentFees.scale, preview.report.stockMovementValue.minorUnits / 10 ** preview.report.stockMovementValue.scale, preview.report.stockMovementCount]] }
  return { title: preview.reportKey, headers: [i18n.t("reports.ownerReportsPanel.generatedAt"), i18n.t("reports.ownerReports.watermarkTitle")], rows: [[preview.generatedAt, preview.watermark]] }
}

const OWNER_REPORT_DESCRIPTION_KEYS = {
  daily_business_summary_v1: "reports.ownerReportsPanel.catalogDescriptions.daily_business_summary_v1",
  cash_mobile_money_v1: "reports.ownerReportsPanel.catalogDescriptions.cash_mobile_money_v1",
  customer_balances_v1: "reports.ownerReportsPanel.catalogDescriptions.customer_balances_v1",
  supplier_payables_v1: "reports.ownerReportsPanel.catalogDescriptions.supplier_payables_v1",
  low_stock_v1: "reports.ownerReportsPanel.catalogDescriptions.low_stock_v1",
  stock_movement_v1: "reports.ownerReportsPanel.catalogDescriptions.stock_movement_v1",
  sales_by_product_v1: "reports.ownerReportsPanel.catalogDescriptions.sales_by_product_v1",
  purchase_spend_v1: "reports.ownerReportsPanel.catalogDescriptions.purchase_spend_v1",
  payment_fee_summary_v1: "reports.ownerReportsPanel.catalogDescriptions.payment_fee_summary_v1",
  monthly_owner_report_v1: "reports.ownerReportsPanel.catalogDescriptions.monthly_owner_report_v1",
  margin_supply_outlook_v1: "reports.ownerReportsPanel.catalogDescriptions.margin_supply_outlook_v1",
} as const

function ownerReportDescription(reportKey: string, fallback: string): string {
  return Object.hasOwn(OWNER_REPORT_DESCRIPTION_KEYS, reportKey) ? i18n.t(OWNER_REPORT_DESCRIPTION_KEYS[reportKey as keyof typeof OWNER_REPORT_DESCRIPTION_KEYS]) : fallback
}

const OWNER_REPORT_TITLE_KEYS = {
  low_stock_v1: "reports.ownerReportsPanel.catalog.low_stock_v1",
  stock_movement_v1: "reports.ownerReportsPanel.catalog.stock_movement_v1",
  sales_by_product_v1: "reports.ownerReportsPanel.catalog.sales_by_product_v1",
  purchase_spend_v1: "reports.ownerReportsPanel.catalog.purchase_spend_v1",
  payment_fee_summary_v1: "reports.ownerReportsPanel.catalog.payment_fee_summary_v1",
  monthly_owner_report_v1: "reports.ownerReportsPanel.catalog.monthly_owner_report_v1",
  daily_business_summary_v1: "reports.ownerReportsPanel.catalog.daily_business_summary_v1",
  cash_mobile_money_v1: "reports.ownerReportsPanel.catalog.cash_mobile_money_v1",
  customer_balances_v1: "reports.ownerReportsPanel.catalog.customer_balances_v1",
  supplier_payables_v1: "reports.ownerReportsPanel.catalog.supplier_payables_v1",
  margin_supply_outlook_v1: "reports.ownerReportsPanel.catalog.margin_supply_outlook_v1",
} as const

function ownerReportTitle(reportKey: string, fallback: string): string {
  return Object.hasOwn(OWNER_REPORT_TITLE_KEYS, reportKey) ? i18n.t(OWNER_REPORT_TITLE_KEYS[reportKey as keyof typeof OWNER_REPORT_TITLE_KEYS]) : fallback
}

export function OwnerReportsPanel({
  organizationId,
  companies,
  defaultCompanyId,
}: OwnerReportsPanelProps) {
  const { t } = useTranslation()
  const catalog = useReportCatalog(organizationId)
  const preview = useReportPreview(organizationId)
  const params = useSearchParams()
  const expenseReviewRequested = params?.get("ownerReportKey") === "expense_posting_review_v1"
  const preferredReportId = exactReportId(params?.get("ownerReportId") ?? undefined)
  const pinGeneratedReport = (id: string) => {
    const url = new URL(window.location.href)
    url.searchParams.set("ownerReportId", id)
    url.searchParams.set("ownerReportCompanyId", selectedCompanyId)
    window.history.replaceState(null, "", url)
  }
  const pdf = useReportPdf(pinGeneratedReport)
  const rerun = useRerunOwnerReport(pinGeneratedReport)
  const createSchedule = useCreateOwnerReportSchedule(organizationId)
  const updateSchedule = useUpdateOwnerReportSchedule()
  const runSchedule = useRunOwnerReportSchedule()
  const recipients = useOwnerReportScheduleRecipients(organizationId, !expenseReviewRequested)

  const companyOptions = useMemo(
    () => companyRowsToSelectOptions(companies),
    [companies],
  )

  const savedCompany = params?.get("ownerReportCompanyId")
  const pinnedCompany = preferredReportId && companyOptions.some(option => option.value === savedCompany) ? savedCompany : null
  const [companyChoice, setCompanyChoice] = useState<{ id: string; defaultId?: number } | null>(null)
  const selectedCompanyId = pinnedCompany ?? (companyChoice && companyChoice.defaultId === defaultCompanyId
    ? companyChoice.id : defaultCompanyId ? String(defaultCompanyId) : companyOptions[0]?.value ?? "")
  const requestedMonth = params?.get("reviewMonth")
  const [date, setDate] = useState(() => requestedMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(requestedMonth)
    ? requestedMonth + "-01" : todayInputValue())
  const [timezone] = useState(timezoneInputValue)
  const [scenarioDraft, setScenarioDraft] = useState(DEFAULT_MARGIN_SUPPLY_SCENARIO_DRAFT)
  const [importedScenario, setImportedScenario] = useState<ImportedMarginSupplyScenario | null>(null)
  const [loadedPreview, setActivePreview] = useState<{ requestedDate: string; preview: ReportPreview } | null>(null)
  const selectedCompanyNumber = Number(selectedCompanyId)
  const activePreview = loadedPreview?.preview.scope.companyId === selectedCompanyNumber
    && String(loadedPreview.preview.scope.organizationId) === String(organizationId) && loadedPreview.requestedDate === date
    ? loadedPreview.preview : null
  const schedulableReports = useMemo(() => (catalog.data?.reports ?? []).filter(entry =>
    !entry.manualOnly), [catalog.data?.reports])
  const schedules = useOwnerReportSchedules(
    organizationId,
    !expenseReviewRequested && Number.isFinite(selectedCompanyNumber) ? selectedCompanyNumber : undefined,
  )
  const [scheduledReportKey, setScheduledReportKey] = useState<string>("")
  const [scheduledFrequency, setScheduledFrequency] = useState<"daily" | "weekly" | "monthly">("daily")
  const [scheduledHour, setScheduledHour] = useState("8")
  const [scheduledMinute, setScheduledMinute] = useState("0")
  const [scheduledRecipients, setScheduledRecipients] = useState<string[]>([])
  const hour = Number(scheduledHour)
  const minute = Number(scheduledMinute)
  const validScheduleTime = scheduledHour.trim() !== "" && Number.isInteger(hour) && hour >= 0 && hour <= 23
    && scheduledMinute.trim() !== "" && Number.isInteger(minute) && minute >= 0 && minute <= 59
  const timing = { frequency: scheduledFrequency, hour, minute, timezone }
  const canPreviewSchedule = !expenseReviewRequested && selectedCompanyNumber > 0 && Boolean(scheduledReportKey) && validScheduleTime
  const schedulePreview = useOwnerReportSchedulePreview(organizationId, timing, canPreviewSchedule)
  const history = useGeneratedOwnerReportHistory(
    organizationId,
    Number.isFinite(selectedCompanyNumber) ? selectedCompanyNumber : undefined,
    preferredReportId,
  )

  useEffect(() => {
    if (!schedulableReports.some(entry => entry.key === scheduledReportKey)) {
      setScheduledReportKey(schedulableReports[0]?.key ?? "")
    }
  }, [schedulableReports, scheduledReportKey])

  useEffect(() => {
    if (scheduledRecipients.length || !recipients.data) return
    setScheduledRecipients(recipients.data.flatMap((recipient) => [recipient.userIdentity ?? recipient.user_identity].filter(Boolean) as string[]))
  }, [recipients.data, scheduledRecipients.length])

  useEffect(() => {
    if (!preview.error) return
    toast.error(t("reports.ownerReports.previewErrorTitle"), {
      description:
        preview.error instanceof Error
          ? preview.error.message
          : t("reports.ownerReports.previewErrorDescription"),
    })
  }, [preview.error, t])

  const handlePreview = async (entry: ReportCatalogEntry) => {
    setActivePreview(null)
    const companyId = Number(selectedCompanyId)
    if (!Number.isFinite(companyId) || companyId <= 0) {
      toast.error(t("reports.ownerReports.noCompanyTitle"), {
        description: t("reports.ownerReports.noCompanyDescription"),
      })
      return
    }
    let marginSupplyScenario: MarginSupplyScenario | undefined
    if (entry.key === "margin_supply_outlook_v1") {
      try {
        marginSupplyScenario = marginSupplyScenarioFromDraft(
          scenarioDraft,
          importedScenario?.provenance ?? { source: "manual" },
        )
      } catch (cause) {
        toast.error(t("reports.ownerReportsPanel.reviewTheScenarioAssumptions"), {
          description: cause instanceof Error ? cause.message : String(cause),
        })
        return
      }
    }
    preview.mutate({
      reportKey: entry.key,
      companyId,
      date,
      timezone,
      scenario: marginSupplyScenario,
    }, { onSuccess: result => setActivePreview({ requestedDate: date, preview: result }) })
  }

  const handlePdf = async () => {
    if (!activePreview) return
    try {
      const blob = await pdf.mutateAsync({
        reportKey: activePreview.reportKey, companyId: activePreview.scope.companyId, date: activePreview.scope.localDate,
        timezone: activePreview.scope.timezone,
        scenario: activePreview.reportKey === "margin_supply_outlook_v1" ? activePreview.report.scenario : undefined,
      })
      downloadReportPdf(blob, activePreview.reportKey)
      await history.refetch()
    } catch {
      toast.error("Could not generate the report PDF.")
    }
  }

  const handleRerun = async (id: string, reportKey: string) => {
    try {
      const blob = await rerun.mutateAsync(id)
      downloadReportPdf(blob, reportKey)
      await history.refetch()
    } catch {
      toast.error("Could not rerun this report with your current access.")
    }
  }

  const handleXlsx = async () => {
    if (!activePreview) return
    const { title, headers, rows } = ownerReportXlsxData(activePreview)
    await downloadPivotTableXlsx(title, headers, rows, `${activePreview.reportKey}.xlsx`)
  }

  const handleCreateSchedule = async () => {
    const companyId = Number(selectedCompanyId)
    if (!Number.isFinite(companyId) || companyId <= 0 || !scheduledReportKey || scheduledRecipients.length === 0) {
      toast.error(t("reports.ownerReportsPanel.chooseAReportAndAtLeastOneActiveRecipient"))
      return
    }
    if (!validScheduleTime || !schedulePreview.isSuccess) return
    const catalogEntry = schedulableReports.find((entry) => entry.key === scheduledReportKey)
    if (!catalogEntry) return
    try {
      await createSchedule.mutateAsync({
        name: `${catalogEntry?.title ?? scheduledReportKey} schedule`,
        companyId,
        reportKey: scheduledReportKey as ReportPreview["reportKey"],
        ...timing,
        recipientIdentities: scheduledRecipients,
        isActive: true,
      })
      await schedules.refetch()
    } catch {
      toast.error("Could not create the report schedule")
    }
  }

  if (catalog.isLoading) {
    return <OwnerReportsPanelSkeleton />
  }

  if (catalog.error) {
    return (
      <Alert variant="destructive">
        <AlertCircle />
        <AlertTitle>{t("reports.ownerReports.catalogErrorTitle")}</AlertTitle>
        <AlertDescription>
          {t("reports.ownerReports.catalogErrorDescription")}
        </AlertDescription>
      </Alert>
    )
  }

  const entries = (catalog.data?.reports ?? []).filter(entry => !expenseReviewRequested || entry.key === "expense_posting_review_v1")

  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div className="flex flex-col gap-1">
        <h2 className="text-xl font-semibold tracking-tight">
          {t("reports.ownerReports.title")}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t("reports.ownerReports.description")}
        </p>
        {expenseReviewRequested && <a className="w-fit text-sm underline" href="/reports?tab=owner-reports">All owner reports</a>}
      </div>

      <Card>
        <CardContent className="pt-4">
          <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <Field>
              <FieldLabel>{t("reports.ownerReports.companyLabel")}</FieldLabel>
              <Select
                value={selectedCompanyId}
                onValueChange={id => {
                  if (preferredReportId) {
                    const url = new URL(window.location.href)
                    url.searchParams.delete("ownerReportId")
                    url.searchParams.delete("ownerReportCompanyId")
                    window.history.replaceState(null, "", url)
                  }
                  setCompanyChoice({ id, defaultId: defaultCompanyId })
                }}
                disabled={companyOptions.length === 0}
              >
                <SelectTrigger>
                  <Building2 data-icon="inline-start" />
                  <SelectValue
                    placeholder={t("reports.ownerReports.companyPlaceholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {companyOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel>{t("reports.ownerReports.dateLabel")}</FieldLabel>
              <DatePicker value={date} onChange={setDate} />
            </Field>

            <Field>
              <FieldLabel>{t("reports.ownerReports.timezoneLabel")}</FieldLabel>
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <Clock />
                </InputGroupAddon>
                <InputGroupInput type="text" value={timezone} readOnly />
              </InputGroup>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      {!expenseReviewRequested && <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("reports.ownerReportsPanel.marginSupplyScenario")}</CardTitle>
          <CardDescription>{t("reports.ownerReportsPanel.userProvidedAssumptionsEnteredDirectlyOrImportedFromAControlledCSV")}</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {MARGIN_SUPPLY_SCENARIO_FIELDS.map((field) => (
              <Field key={field.key}>
                <FieldLabel>{field.label}</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    type="number"
                    min={field.min}
                    max={field.max}
                    step={field.step}
                    value={scenarioDraft[field.key]}
                    onChange={(event) => {
                      setImportedScenario(null)
                      setScenarioDraft((current) => ({
                        ...current,
                        [field.key]: event.target.value,
                      }))
                    }}
                  />
                </InputGroup>
              </Field>
            ))}
          </FieldGroup>
          {importedScenario ? (
            <p className="mt-4 text-xs text-muted-foreground" data-testid="margin-supply-scenario-provenance">
              {t("reports.ownerReportsPanel.scenarioSource")}{" "}{importedScenario.name} · {importedScenario.provenance.fileName} {" "}{t("reports.ownerReportsPanel.imported")}{" "}{new Date(importedScenario.provenance.importedAt).toLocaleString()} {" "}{t("reports.ownerReportsPanel.cSVRow")}{" "}{importedScenario.provenance.rowNumber}{t("reports.ownerReportsPanel.editingAFieldMarksItAsManualInput")}{" "}</p>
          ) : (
            <p className="mt-4 text-xs text-muted-foreground">{t("reports.ownerReportsPanel.scenarioSourceManualEntry")}</p>
          )}
          <MarginSupplyScenarioImport onApply={(scenario) => {
            setScenarioDraft(scenario.draft)
            setImportedScenario(scenario)
          }} />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("reports.ownerReportsPanel.scheduledDelivery")}</CardTitle>
          <CardDescription>{t("reports.ownerReportsPanel.pDFOnlyDeliveryCreatesAnInAppNotificationWithTheImmutable")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <FieldGroup className="grid grid-cols-1 gap-4 md:grid-cols-4">
            <Field><FieldLabel>{t("reports.statements.report")}</FieldLabel><Select value={scheduledReportKey} onValueChange={setScheduledReportKey}><SelectTrigger><SelectValue placeholder={t("reports.ownerReportsPanel.chooseReport")} /></SelectTrigger><SelectContent>{schedulableReports.map((entry) => <SelectItem key={entry.key} value={entry.key}>{ownerReportTitle(entry.key, entry.title)}</SelectItem>)}</SelectContent></Select></Field>
            <Field><FieldLabel>{t("subscriptions.lines.columns.recurringRuleType")}</FieldLabel><Select value={scheduledFrequency} onValueChange={(value) => setScheduledFrequency(value as "daily" | "weekly" | "monthly")}><SelectTrigger><SelectValue /></SelectTrigger><SelectContent><SelectItem value="daily">{t("reports.forms.scheduledReport.frequencies.daily")}</SelectItem><SelectItem value="weekly">{t("reports.forms.scheduledReport.frequencies.weekly")}</SelectItem><SelectItem value="monthly">{t("reports.forms.scheduledReport.frequencies.monthly")}</SelectItem></SelectContent></Select></Field>
            <Field><FieldLabel htmlFor="owner-report-schedule-hour">{t("reports.ownerReportsPanel.hour")}</FieldLabel><InputGroup><InputGroupInput id="owner-report-schedule-hour" type="number" min="0" max="23" value={scheduledHour} onChange={(event) => setScheduledHour(event.target.value)} /></InputGroup></Field>
            <Field><FieldLabel htmlFor="owner-report-schedule-minute">{t("reports.ownerReportsPanel.minute")}</FieldLabel><InputGroup><InputGroupInput id="owner-report-schedule-minute" type="number" min="0" max="59" value={scheduledMinute} onChange={(event) => setScheduledMinute(event.target.value)} /></InputGroup></Field>
          </FieldGroup>
          <Field><FieldLabel>{t("reports.forms.scheduledReport.fields.recipients")}</FieldLabel><div className="flex flex-wrap gap-3 text-sm">{recipients.data?.map((recipient) => { const identity = recipient.userIdentity ?? recipient.user_identity; if (!identity) return null; return <label key={identity} className="flex items-center gap-2"><input type="checkbox" checked={scheduledRecipients.includes(identity)} onChange={(event) => setScheduledRecipients((current) => event.target.checked ? [...current, identity] : current.filter((value) => value !== identity))} />{identity.slice(0, 16)}…</label> })}</div></Field>
          {schedulePreview.isError ? (
            <div role="alert" className="flex items-center gap-3 text-sm">
              <span>Could not preview the first delivery.</span>
              <Button size="sm" variant="outline" onClick={() => void schedulePreview.refetch()}>Retry</Button>
            </div>
          ) : schedulePreview.data ? (
            <p className="text-sm text-muted-foreground">
              First delivery if saved now is{" "}
              <time dateTime={schedulePreview.data.nextRun}>
                {new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(new Date(schedulePreview.data.nextRun))}
              </time>{" "}({timezone})
            </p>
          ) : canPreviewSchedule && schedulePreview.isPending ? <p role="status" className="text-sm">Checking the first delivery…</p> : null}
          <div><Button onClick={() => void handleCreateSchedule()} disabled={createSchedule.isPending || !validScheduleTime || !schedulePreview.isSuccess || scheduledRecipients.length === 0}>{t("accounting.amortization.form.submitLabel")}</Button></div>
          {(schedules.data?.schedules.length ?? 0) > 0 && <div className="flex flex-col gap-2 text-sm">{schedules.data?.schedules.map((schedule) => <div key={schedule.id} className="flex flex-wrap items-center justify-between gap-3 rounded border p-3"><span>{schedule.ownerReportKey} · {schedule.frequency} · {String(schedule.hour).padStart(2, "0")}:{String(schedule.minute).padStart(2, "0")} · {schedule.isActive ? t("reports.ownerReportsPanel.active") : t("reports.ownerReportsPanel.paused")}</span><div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => void updateSchedule.mutateAsync({ scheduleId: schedule.id, input: { isActive: !schedule.isActive } }).then(() => schedules.refetch())}>{schedule.isActive ? t("reports.ownerReportsPanel.pause") : t("aiHarness.runLifecycle.commands.resume")}</Button><Button size="sm" onClick={() => void runSchedule.mutateAsync(schedule.id).then(() => schedules.refetch())}>{t("reports.ownerReportsPanel.runNow")}</Button></div></div>)}</div>}
        </CardContent>
      </Card>

      </>}

      {entries.length === 0 ? (
        <Alert>
          <FileText />
          <AlertTitle>{t("reports.ownerReports.emptyCatalogTitle")}</AlertTitle>
          <AlertDescription>
            {t("reports.ownerReports.emptyCatalogDescription")}
          </AlertDescription>
        </Alert>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {entries.map((entry) => (
            <ReportCard
              key={entry.key}
              entry={entry}
              isPending={
                preview.isPending &&
                activePreview?.reportKey !== entry.key
              }
              onPreview={() => handlePreview(entry)}
            />
          ))}
        </div>
      )}

      {preview.isPending && !activePreview && (
        <div className="flex flex-col gap-4">
          <Skeleton className="h-40 w-full" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
      )}

      {activePreview && !preview.isPending && (
        <div className="flex flex-col gap-4"><div className="flex justify-end gap-2">{activePreview.reportKey !== "expense_posting_review_v1" && <Button size="sm" variant="outline" onClick={() => void handleXlsx()}>{t("reports.ownerReportsPanel.xLSX")}</Button>}<Button size="sm" onClick={() => void handlePdf()} disabled={pdf.isPending}><Download data-icon="inline-start" />{t("documents.forms.newDocument.fields.options.pdf")}</Button></div><ReportPreviewPanel preview={activePreview} /></div>
      )}

      {!history.isLoading && (history.data?.length ?? 0) > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("reports.ownerReportsPanel.generatedReportHistory")}</CardTitle>
            <CardDescription>{t("reports.ownerReportsPanel.immutableRenderProvenanceForThisCompany")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {history.data?.slice(0, 10).map(item => {
              const id = exactReportId(item.idText ?? item.id)
              return <div key={id ?? item.correlationId} className="flex items-center justify-between gap-3 rounded border p-3">
                <span>{item.reportKey} {t("reports.ownerReportsPanel.v")}{item.schemaVersion}</span>
                <div className="flex flex-wrap items-center gap-3">
                  <span className="text-muted-foreground">{item.generatedAt}</span>
                  {id && item.reportKey === "expense_posting_review_v1" && <Button size="sm" variant="outline" disabled={rerun.isPending}
                    onClick={() => void handleRerun(id, item.reportKey)}>Rerun for the same period</Button>}
                  {id && <a className={buttonVariants({ variant: "outline", size: "sm" })} href={`/api/reports/history/${id}/pdf`}>{t("documents.forms.newDocument.fields.options.pdf")}</a>}
                </div>
              </div>
            })}
          </CardContent>
        </Card>
      )}
    </div>
  )
}

interface ReportCardProps {
  entry: ReportCatalogEntry
  isPending: boolean
  onPreview: () => void
}

function ReportCard({ entry, isPending, onPreview }: ReportCardProps) {
  const { t } = useTranslation()
  const previewable = isReportPreviewAvailable(entry)

  return (
    <Card data-testid={`owner-report-card-${entry.key}`}>
      <CardHeader>
        <div className="flex items-start justify-between gap-2">
          <CardTitle className="text-base">{ownerReportTitle(entry.key, entry.title)}</CardTitle>
          <Badge variant={previewable ? "default" : "secondary"}>
            {t(`reports.ownerReports.availability.${entry.availability}`)}
          </Badge>
        </div>
        <CardDescription>{ownerReportDescription(entry.key, entry.description)}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-wrap gap-2">
          {entry.mandatorySections.map((section) => (
            <Badge key={section} variant="outline">
              {t(`reports.ownerReports.sections.${section}`, { defaultValue: section })}
            </Badge>
          ))}
        </div>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            {t("reports.ownerReports.maxWindowDays", {
              count: entry.maxWindowDays,
            })}
          </span>
          <Button
            size="sm"
            disabled={!previewable || isPending}
            onClick={onPreview}
          >
            <Eye data-icon="inline-start" />
            {t("reports.ownerReports.previewButton")}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

interface ReportPreviewPanelProps { preview: ReportPreview }

function ReportPreviewPanel({ preview }: ReportPreviewPanelProps) {
  const { t } = useTranslation()
  if (preview.reportKey !== "daily_business_summary_v1") {
    return <LedgerReportPreviewPanel preview={preview} />
  }
  const report = preview.report

  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div className="flex flex-col gap-1">
        <h3 className="text-lg font-semibold tracking-tight">
          {t("reports.ownerReports.previewTitle")}
        </h3>
        <p className="text-sm text-muted-foreground">
          {preview.reportKey} {" "}{t("reports.ownerReportsPanel.v")}{preview.schemaVersion}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <ScopeItem
          label={t("reports.ownerReports.scope.company")}
          value={String(preview.scope.companyId)}
        />
        <ScopeItem
          label={t("reports.ownerReports.scope.localDate")}
          value={preview.scope.localDate}
        />
        <ScopeItem
          label={t("reports.ownerReports.scope.timezone")}
          value={preview.scope.timezone}
        />
        <ScopeItem
          label={t("reports.ownerReports.cutoffLabel")}
          value={preview.scope.cutoffLabel}
        />
      </div>

      <Alert variant="destructive">
        <AlertCircle />
        <AlertTitle>{t("reports.ownerReports.watermarkTitle")}</AlertTitle>
        <AlertDescription>{preview.watermark}</AlertDescription>
      </Alert>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          label={t("reports.ownerReports.totals.salesGross")}
          value={formatMoney(report.totals.salesGross)}
        />
        <StatCard
          label={t("reports.ownerReports.totals.purchasesGross")}
          value={formatMoney(report.totals.purchasesGross)}
        />
        <StatCard
          label={t("reports.ownerReports.totals.receipts")}
          value={formatMoney(report.totals.receipts)}
        />
        <StatCard
          label={t("reports.ownerReports.totals.disbursements")}
          value={formatMoney(report.totals.disbursements)}
        />
        <StatCard
          label={t("reports.ownerReports.totals.feesAndTax")}
          value={formatMoney(report.totals.feesAndTax)}
        />
        <StatCard
          label={t("reports.ownerReports.totals.netCashFlow")}
          value={formatMoney(report.totals.netCashFlow)}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SummaryCard
          title={t("reports.ownerReports.sections.sales")}
          count={report.sales.orderCount}
          net={formatMoney(report.sales.net)}
          tax={formatMoney(report.sales.tax)}
          gross={formatMoney(report.sales.gross)}
        />
        <SummaryCard
          title={t("reports.ownerReports.sections.purchases")}
          count={report.purchases.orderCount}
          net={formatMoney(report.purchases.net)}
          tax={formatMoney(report.purchases.tax)}
          gross={formatMoney(report.purchases.gross)}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("reports.ownerReportsPanel.whereTheMoneyWent")}</CardTitle>
          <CardDescription>{t("reports.ownerReportsPanel.purchasesFeesAndFeeTaxForTheDayLargestFirst")}</CardDescription>
        </CardHeader>
        <CardContent>
          <RankedBarList
            items={[
              { label: t("reports.ownerReports.sections.purchases"), value: moneyValue(report.purchases.gross), hint: t("reports.ownerReports.ordersCount", { count: report.purchases.orderCount }) },
              { label: t("reports.ownerReports.columns.fees"), value: moneyValue(report.expensesAndFees.fees) },
              { label: t("reports.ownerReports.columns.tax"), value: moneyValue(report.expensesAndFees.tax) },
            ]}
            emptyLabel="No spending recorded for this day."
          />
        </CardContent>
      </Card>

      <ReceiptsCard receipts={report.receipts} />
      <ExpensesAndFeesCard expenses={report.expensesAndFees} />
      <StockAlertsCard alerts={report.stockAlerts} />
      <ExceptionsCard exceptions={report.exceptions} />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t("reports.ownerReports.caveatsTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex list-disc flex-col gap-2 pl-4 text-sm text-muted-foreground">
            {preview.caveats.map((caveat) => (
              <li key={caveat}>{caveat}</li>
            ))}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t("reports.ownerReports.sourceWatermarkTitle")}
          </CardTitle>
          <CardDescription>
            {t("reports.ownerReports.sourceWatermarkCutoff", {
              cutoff: preview.sourceWatermark.cutoffLabel,
            })}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <ScopeItem
              label={t("reports.ownerReports.scope.windowStartUtc")}
              value={preview.sourceWatermark.windowStartUtc}
            />
            <ScopeItem
              label={t("reports.ownerReports.scope.windowEndUtc")}
              value={preview.sourceWatermark.windowEndUtc}
            />
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-5">
            {preview.sourceWatermark.sourceRows.map((row) => (
              <div
                key={row.source}
                className="flex flex-col gap-1 rounded-lg border p-3"
              >
                <span className="text-xs font-medium uppercase text-muted-foreground">
                  {row.source}
                </span>
                <span className="text-lg font-semibold">{row.rows}</span>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  )
}

function ExpensePostingReviewPanel({ preview }: {
  preview: Extract<ReportPreview, { reportKey: "expense_posting_review_v1" }>
}) {
  const { report } = preview
  const companyParam = `&companyId=${preview.scope.companyId}`
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-lg font-semibold">Expense posting review</h3>
      <p>{preview.watermark}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Expenses reviewed" value={String(report.expenseCount)} />
        <StatCard label="Company-currency total" value={formatMoney(report.total)} />
        <StatCard label="Missing receipts" value={String(report.missingReceiptCount)} />
        <StatCard label="On hold" value={String(report.holdCount)} />
        <StatCard label="Linked to a posted entry" value={String(report.postedEvidenceCount)} />
        <StatCard label="Missing posting evidence" value={String(report.missingPostingCount)} />
      </div>
      {report.excludedOtherCurrencyCount > 0 && <p>Excluded from company-currency totals: {report.excludedOtherCurrencyCount} expenses in other currencies.</p>}
      {report.states.length > 0 && <table className="w-full text-left text-sm">
        <caption className="text-left font-medium">Expenses by workflow state</caption>
        <thead><tr><th>State</th><th>Expenses</th><th>Amount</th></tr></thead>
        <tbody>{report.states.map(row => <tr key={row.state}><td>{row.state}</td><td>{row.count}</td><td>{formatMoney(row.total)}</td></tr>)}</tbody>
      </table>}
      {report.evidence.length > 0 && <div className="overflow-x-auto"><table className="w-full text-left text-sm">
        <caption className="text-left font-medium">Supporting records</caption>
        <thead><tr><th>Expense</th><th>Sheet</th><th>Posted entry</th><th>State</th><th>Receipt exception</th><th>On hold</th></tr></thead>
        <tbody>{report.evidence.map(row => <tr key={row.expenseId}>
          <td><a className="underline" href={moduleTabHref("expenses", "expenses", { id: row.expenseId }) + companyParam}>{row.expenseId}</a></td>
          <td>{row.sheetId ? <a className="underline" href={expenseSheetHref(row.sheetId) + companyParam}>{row.sheetId}</a> : "—"}</td>
          <td>{row.postedMoveId ? <a className="underline" href={accountMoveHref(row.postedMoveId) + companyParam}>{row.postedMoveId}</a> : "—"}</td>
          <td>{row.state}</td><td>{row.missingReceipt ? "Missing receipt" : "None"}</td><td>{row.onHold ? "Yes" : "No"}</td>
        </tr>)}</tbody>
      </table></div>}
      {report.evidenceOmittedCount > 0 && <p>Additional records beyond the evidence limit: {report.evidenceOmittedCount}.</p>}
      <ReportMetadata preview={preview} />
    </div>
  )
}

function LedgerReportPreviewPanel({
  preview,
}: {
  preview: Exclude<ReportPreview, { reportKey: "daily_business_summary_v1" }>
}) {
  const { t } = useTranslation()
  if (preview.reportKey === "expense_posting_review_v1") {
    return <ExpensePostingReviewPanel preview={preview} />
  }
  if (preview.reportKey === "margin_supply_outlook_v1") {
    return <MarginSupplyOutlookCard preview={preview} />
  }
  if (preview.reportKey === "low_stock_v1") {
    return (
      <div className="flex flex-col gap-(--group-gap)">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">{t("reports.ownerReports.previewTitle")}</h3>
          <p className="text-sm text-muted-foreground">{preview.reportKey} {" "}{t("reports.ownerReportsPanel.v")}{preview.schemaVersion}</p>
        </div>
        <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("reports.ownerReports.watermarkTitle")}</AlertTitle><AlertDescription>{preview.watermark}</AlertDescription></Alert>
        <LowStockReportCard report={preview.report} />
        <ReportMetadata preview={preview} />
      </div>
    )
  }
  if (preview.reportKey === "stock_movement_v1") {
    return (
      <div className="flex flex-col gap-(--group-gap)">
        <div>
          <h3 className="text-lg font-semibold tracking-tight">{t("reports.ownerReports.previewTitle")}</h3>
          <p className="text-sm text-muted-foreground">{preview.reportKey} {" "}{t("reports.ownerReportsPanel.v")}{preview.schemaVersion}</p>
        </div>
        <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("reports.ownerReports.watermarkTitle")}</AlertTitle><AlertDescription>{preview.watermark}</AlertDescription></Alert>
        <StockMovementReportCard report={preview.report} />
        <ReportMetadata preview={preview} />
      </div>
    )
  }
  if (preview.reportKey === "sales_by_product_v1" || preview.reportKey === "purchase_spend_v1" || preview.reportKey === "payment_fee_summary_v1" || preview.reportKey === "monthly_owner_report_v1") {
    const values = preview.reportKey === "sales_by_product_v1" ? [["Gross sales", formatMoney(preview.report.grossSales)], ["Net sales", formatMoney(preview.report.netSales)], ["Margin", formatMoney(preview.report.margin)]] : preview.reportKey === "purchase_spend_v1" ? [["Purchase spend", formatMoney(preview.report.totalSpend)], ["Quantity purchased", preview.report.quantityPurchased.toLocaleString()]] : preview.reportKey === "payment_fee_summary_v1" ? [["Fee groups", String(preview.report.feeCount)], ["Total fees", formatMoney(preview.report.total)]] : [["Sales", formatMoney(preview.report.sales)], ["Purchase spend", formatMoney(preview.report.purchaseSpend)], ["Payment fees", formatMoney(preview.report.paymentFees)], ["Stock movement", formatMoney(preview.report.stockMovementValue)]]
    return <div className="flex flex-col gap-(--group-gap)"><div><h3 className="text-lg font-semibold tracking-tight">{t("reports.ownerReports.previewTitle")}</h3><p className="text-sm text-muted-foreground">{preview.reportKey} {" "}{t("reports.ownerReportsPanel.v")}{preview.schemaVersion}</p></div><Alert variant="destructive"><AlertCircle /><AlertTitle>{t("reports.ownerReports.watermarkTitle")}</AlertTitle><AlertDescription>{preview.watermark}</AlertDescription></Alert><div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">{values.map(([label, value]) => <StatCard key={label} label={label} value={value} />)}</div><ReportMetadata preview={preview} /></div>
  }
  const isCash = preview.reportKey === "cash_mobile_money_v1"
  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{t("reports.ownerReports.previewTitle")}</h3>
        <p className="text-sm text-muted-foreground">{preview.reportKey} {" "}{t("reports.ownerReportsPanel.v")}{preview.schemaVersion}</p>
      </div>
      <Alert variant="destructive"><AlertCircle /><AlertTitle>{t("reports.ownerReports.watermarkTitle")}</AlertTitle><AlertDescription>{preview.watermark}</AlertDescription></Alert>
      {preview.reportKey === "cash_mobile_money_v1" ? (
        <CashReportStats report={preview.report} />
      ) : preview.reportKey === "customer_balances_v1" ? (
        <CustomerBalanceStats report={preview.report} />
      ) : (
        <SupplierPayablesStats report={preview.report} />
      )}
      {preview.reportKey === "cash_mobile_money_v1" && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("reports.ownerReportsPanel.providers")}</CardTitle>
              <CardDescription>{t("reports.ownerReportsPanel.receiptsDisbursementsAndFeesGroupedByProvider")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              {preview.report.providers.map((provider) => (
                <div key={provider.provider} className="flex justify-between gap-4 rounded border p-3">
                  <span>{provider.provider}</span>
                  <span>{formatMoney(provider.net)}</span>
                </div>
              ))}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t("reports.ownerReportsPanel.unreconciled")}</CardTitle>
              <CardDescription>{t("reports.ownerReportsPanel.unreconciledPaymentCount", { count: preview.report.unreconciled.count })}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-sm">
              {preview.report.unreconciled.lines.length === 0 ? (
                <p className="text-muted-foreground">{t("reports.ownerReportsPanel.noUnreconciledPostedPaymentsAsOfTheCutoff")}</p>
              ) : (
                preview.report.unreconciled.lines.map((line) => (
                  <div key={line.paymentTransactionId} className="flex justify-between gap-4 rounded border p-3">
                    <span>{line.referenceMasked ?? t("reports.ownerReportsPanel.txn", { value1: line.paymentTransactionId })}</span>
                    <span>{formatMoney(line.amount)}</span>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </>
      )}
      {preview.reportKey !== "cash_mobile_money_v1" && preview.report.dueBuckets.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("reports.ownerReportsPanel.dueBuckets")}</CardTitle>
            <CardDescription>{t("reports.ownerReportsPanel.agingByInvoiceDueDateAsOfTheReportDate")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-sm">
            {preview.report.dueBuckets.map((bucket) => (
              <div key={bucket.bucket} className="flex justify-between gap-4 rounded border p-3">
                <span>{bucket.label}</span>
                <span>{formatMoney(bucket.amount)}</span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader><CardTitle className="text-base">{isCash ? t("accounting.accounts.coasTab") : t("reports.ownerReportsPanel.openItems")}</CardTitle></CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          {preview.reportKey === "cash_mobile_money_v1"
            ? preview.report.accounts.map((line) => (
                <div key={line.paymentAccountId} className="flex justify-between gap-4 rounded border p-3">
                  <span>{line.name} · {line.provider}</span>
                  <span>{formatMoney(line.closing)}</span>
                </div>
              ))
            : preview.report.lines.map((line) => (
                <div key={line.moveId} className="flex flex-col gap-1 rounded border p-3">
                  <div className="flex justify-between gap-4">
                    <span>{line.partnerDisplayName ?? t("accounting.generalLedgerView.partnerValue", { value1: line.partnerId ?? "-" })}</span>
                    <span>{formatMoney(line.residual)}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {line.dueDate ? <span>{t("accounting.overview.due")}{" "}{line.dueDate}</span> : null}
                    <span>{t("reports.ownerReportsPanel.original")}{" "}{formatMoney(line.originalAmount)}</span>
                    <span>{t("accounting.invoices.paymentStates.paid")}{" "}{formatMoney(line.paidAmount)}</span>
                    {line.isPartial ? <span>{t("accounting.invoices.paymentStates.partial")}</span> : null}
                    {line.lastPaymentDate ? <span>{t("reports.ownerReportsPanel.lastPayment")}{" "}{line.lastPaymentDate}</span> : null}
                  </div>
                </div>
              ))}
        </CardContent>
      </Card>
      <ReportMetadata preview={preview} />
    </div>
  )
}

function MarginSupplyOutlookCard({
  preview,
}: {
  preview: Extract<ReportPreview, { reportKey: "margin_supply_outlook_v1" }>
}) {
  const { t } = useTranslation()
  const dashboard = createMarginSupplyDashboard(preview)
  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div>
        <h3 className="text-lg font-semibold tracking-tight">{dashboard.title}</h3>
        <p className="text-sm text-muted-foreground">{dashboard.description}</p>
      </div>
      <Alert><AlertCircle /><AlertTitle>{t("reports.ownerReportsPanel.noAutomaticRepricing")}</AlertTitle><AlertDescription>{preview.watermark}{t("reports.ownerReportsPanel.reviewTheEvidenceBeforeChangingAnyCommercialOrSupplySetting")}</AlertDescription></Alert>
      <DashboardGrid
        sections={dashboard.sections}
        testId="margin-supply-outlook-dashboard"
        widgetTestIdPrefix="margin-supply"
      />
      <ReportMetadata preview={preview} />
    </div>
  )
}

function LowStockReportCard({ report }: { report: LowStockReportV1 }) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("financeReview.queues.lowStockProducts.title")}</CardTitle>
        <CardDescription>{t("reports.ownerReportsPanel.replenishmentAlertCount", { count: report.alertCount })}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {report.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("reports.ownerReportsPanel.noLowStockAlertsInTheCurrentSnapshot")}</p>
        ) : report.lines.map((line) => (
          <div key={line.productId} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
            <div>
              <p className="font-medium">{line.name}</p>
              <p className="text-sm text-muted-foreground">{line.sku ?? t("reports.ownerReportsPanel.product", { value1: line.productId })} · {line.supplierHint}</p>
            </div>
            <div className="flex items-center gap-2 text-sm">
              <Badge variant={line.available <= 0 ? "destructive" : "secondary"}>{t("inventory.stockOnHand.columns.availableQuantity")}{" "}{line.available}</Badge>
              <span className="text-muted-foreground">{t("reports.ownerReportsPanel.reorder")}{" "}{line.reorderPoint}</span>
              {line.outdatedQuant ? <Badge variant="outline">{t("reports.ownerReportsPanel.outdatedCount")}</Badge> : null}
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}

function StockMovementReportCard({ report }: { report: StockMovementReportV1 }) {
  const { t } = useTranslation()
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard label={t("reports.ownerReportsPanel.completedMoves")} value={String(report.movementCount)} />
        <StatCard label={t("reports.ownerReportsPanel.quantityMoved")} value={report.quantityMoved.toLocaleString()} />
        <StatCard label={t("reports.ownerReportsPanel.valuationReference")} value={formatMoney(report.valuationReference)} />
      </div>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("reports.ownerReportsPanel.movementDetail")}</CardTitle>
          <CardDescription>{t("reports.ownerReportsPanel.newestCompletedMovesInTheSelectedLocalDayWindow")}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {report.lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("reports.ownerReportsPanel.noCompletedStockMovementsInThisWindow")}</p>
          ) : report.lines.map((line) => (
            <div key={line.moveId} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <p className="font-medium">{line.productName}</p>
                <p className="text-sm text-muted-foreground">{line.sku ?? t("reports.ownerReportsPanel.product", { value1: line.productId })} · {line.sourceLocation} → {line.destinationLocation}</p>
                <p className="text-xs text-muted-foreground">{line.reference ?? t("reports.ownerReportsPanel.move", { value1: line.moveId })} · {line.movedAt ?? t("reports.ownerReportsPanel.completedDateUnavailable")}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <Badge variant="secondary">{t("accounting.forms.newInvoice.columns.qty")}{" "}{line.quantity.toLocaleString()}</Badge>
                <span className="text-muted-foreground">{t("crm.builtIn.moduleDashboardConfigs.crmDashboard.value.label")}{" "}{formatMoney(line.valuationReference)}</span>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  )
}

function CashReportStats({ report }: { report: Extract<ReportPreview, { reportKey: "cash_mobile_money_v1" }>['report'] }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {([['Opening', report.opening], ['Receipts', report.receipts], ['Disbursements', report.disbursements], ['Fees', report.fees], ['Closing', report.closing]] satisfies Array<[string, MoneyAmount]>).map(([label, value]) => (
        <StatCard key={label} label={label} value={formatMoney(value)} />
      ))}
    </div>
  )
}

function CustomerBalanceStats({
  report,
}: {
  report: Extract<ReportPreview, { reportKey: "customer_balances_v1" }>["report"]
}) {
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {([['Open', report.totalOpen], ['Overdue', report.overdue], ['Current', report.current]] satisfies Array<[string, MoneyAmount]>).map(
          ([label, value]) => (
            <StatCard key={label} label={label} value={formatMoney(value)} />
          ),
        )}
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        {([['Within limit', report.creditStatus.withinLimit], ['Over limit', report.creditStatus.overLimit], ['Unknown', report.creditStatus.unknown]] satisfies Array<[string, number]>).map(
          ([label, value]) => (
            <StatCard key={label} label={label} value={String(value)} />
          ),
        )}
      </div>
    </div>
  )
}

function SupplierPayablesStats({
  report,
}: {
  report: Extract<ReportPreview, { reportKey: "supplier_payables_v1" }>["report"]
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
      {([['Open', report.totalOpen], ['Overdue', report.overdue], ['Current', report.current], ['Paid', report.paidAmounts], ['Planned', report.plannedAmounts]] satisfies Array<[string, MoneyAmount]>).map(
        ([label, value]) => (
          <StatCard key={label} label={label} value={formatMoney(value)} />
        ),
      )}
    </div>
  )
}

function ReportMetadata({ preview }: { preview: ReportPreview }) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{t("reports.ownerReports.sourceWatermarkTitle")}</CardTitle>
        <CardDescription>
          {t("reports.ownerReports.sourceWatermarkCutoff", {
            cutoff: preview.sourceWatermark.cutoffLabel,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <ScopeItem
            label={t("reports.ownerReports.scope.windowStartUtc")}
            value={preview.sourceWatermark.windowStartUtc}
          />
          <ScopeItem
            label={t("reports.ownerReports.scope.windowEndUtc")}
            value={preview.sourceWatermark.windowEndUtc}
          />
        </div>
        <ul className="flex list-disc flex-col gap-2 pl-4 text-sm text-muted-foreground">
          {preview.caveats.map((caveat) => (
            <li key={caveat}>{caveat}</li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function ScopeItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border p-3">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <span className="text-sm font-medium">{value}</span>
    </div>
  )
}

function StatCard({ label, value }: { label: string; value: string }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-1 pt-4">
        <span className="text-xs font-medium text-muted-foreground">
          {label}
        </span>
        <span className="text-2xl font-semibold tracking-tight">{value}</span>
      </CardContent>
    </Card>
  )
}

function SummaryCard({
  title,
  count,
  net,
  tax,
  gross,
}: {
  title: string
  count: number
  net: string
  tax: string
  gross: string
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>
          {t("reports.ownerReports.ordersCount", { count })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-3 gap-2 text-center">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {t("reports.ownerReports.columns.net")}
            </span>
            <span className="font-medium">{net}</span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {t("reports.ownerReports.columns.tax")}
            </span>
            <span className="font-medium">{tax}</span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {t("reports.ownerReports.columns.gross")}
            </span>
            <span className="font-medium">{gross}</span>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function ReceiptsCard({
  receipts,
}: {
  receipts: DailyBusinessSummaryReportV1["receipts"]
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("reports.ownerReports.sections.receipts")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {t("reports.ownerReports.receipts.receiptCount", {
                count: receipts.receiptCount,
              })}
            </span>
            <span className="text-xl font-semibold">
              {formatMoney(receipts.receiptTotal)}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <span className="text-xs text-muted-foreground">
              {t("reports.ownerReports.receipts.disbursementCount", {
                count: receipts.disbursementCount,
              })}
            </span>
            <span className="text-xl font-semibold">
              {formatMoney(receipts.disbursementTotal)}
            </span>
          </div>
        </div>
      </CardContent>
    </Card>
  )
}

function ExpensesAndFeesCard({
  expenses,
}: {
  expenses: DailyBusinessSummaryReportV1["expensesAndFees"]
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("reports.ownerReports.sections.expensesAndFees")}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <StatItem
            label={t("reports.ownerReports.columns.fees")}
            value={formatMoney(expenses.fees)}
          />
          <StatItem
            label={t("reports.ownerReports.columns.tax")}
            value={formatMoney(expenses.tax)}
          />
          <StatItem
            label={t("reports.ownerReports.columns.total")}
            value={formatMoney(expenses.total)}
          />
          <StatItem
            label={t("reports.ownerReports.columns.feeCount")}
            value={String(expenses.feeCount)}
          />
        </div>
      </CardContent>
    </Card>
  )
}

function StockAlertsCard({
  alerts,
}: {
  alerts: DailyBusinessSummaryReportV1["stockAlerts"]
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("reports.ownerReports.sections.stockAlerts")}
        </CardTitle>
        <CardDescription>
          {t("reports.ownerReports.stockAlerts.count", {
            count: alerts.alertCount,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {alerts.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("reports.ownerReports.stockAlerts.empty")}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {alerts.lines.slice(0, 6).map((line) => (
              <div
                key={line.quantId}
                className="flex flex-col gap-1 rounded-lg border p-3"
              >
                <span className="text-xs text-muted-foreground">
                  {t("reports.ownerReports.stockAlerts.productId", {
                    id: line.productId,
                  })}
                </span>
                <div className="flex items-center gap-2">
                  <span className="font-medium">
                    {t("reports.ownerReports.stockAlerts.available", {
                      value: line.available,
                    })}
                  </span>
                  {line.outdated && (
                    <Badge variant="outline">
                      {t("reports.ownerReports.stockAlerts.outdated")}
                    </Badge>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function ExceptionsCard({
  exceptions,
}: {
  exceptions: DailyBusinessSummaryReportV1["exceptions"]
}) {
  const { t } = useTranslation()
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {t("reports.ownerReports.sections.exceptions")}
        </CardTitle>
        <CardDescription>
          {t("reports.ownerReports.exceptions.count", {
            count: exceptions.count,
          })}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {exceptions.lines.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t("reports.ownerReports.exceptions.empty")}
          </p>
        ) : (
          <ul className="flex list-disc flex-col gap-2 pl-4 text-sm">
            {exceptions.lines.slice(0, 10).map((line, index) => (
              <li key={`${line.code}-${line.sourceId}-${index}`}>
                <span className="font-medium">[{line.code}]</span>{" "}
                {line.message}
                <span className="text-muted-foreground">
                  {" "}
                  ({line.source} #{line.sourceId})
                </span>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}

function StatItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="font-semibold">{value}</span>
    </div>
  )
}

function OwnerReportsPanelSkeleton() {
  return (
    <div className="flex flex-col gap-(--group-gap)">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-24 w-full" />
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-48 w-full" />
      </div>
    </div>
  )
}
