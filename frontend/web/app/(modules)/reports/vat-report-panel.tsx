"use client"

import { useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  useArchiveFinancialReport,
  useExportFinancialReport,
  useGenerateEuVatReport,
} from "@lumiere/query-hooks/hooks/reports"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import {
  EntityTable,
  useCurrencyFormat,
  vatReportsTableConfig,
  Button,
  Input,
  Label,
} from "@lumiere/ui"
import type { EntityTableConfig } from "@lumiere/ui"
import { Archive, FileDown, FileSpreadsheet, PlayCircle } from "lucide-react"
import { reportState } from "@lumiere/erp-shared/state-registry"
import { reportStateValue, reportTag, vatReportColumns, vatReportDates } from "./report-workspace-model"
import { formatStatementAmount } from "./statement-tree"
import { toast } from "sonner"
import { currencyOptionsFromRows } from "@/lib/form-lookup"
import type { PeriodReportContext } from "@lumiere/ui/lib/period-report-context"
import { moduleQueryState, type ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { DatePicker } from "@lumiere/ui/components/date-picker"

type VatReportPanelProps = {
  organizationId: bigint
  companyId?: bigint
  companyCurrencyId?: string
  companyCountryCode?: string
  financialReports: Record<string, unknown>[]
  periodContext?: PeriodReportContext
  sourceState?: ModuleDataState
}

function vatRowIsExportable(row: Record<string, unknown>): boolean {
  return reportState.id(row.state) === "Generated"
}

function vatRowIsArchivable(row: Record<string, unknown>): boolean {
  return reportState.id(row.state) === "Exported"
}

function mutationErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim() !== "" ? error.message : fallback
}

export function VatReportPanel({ organizationId, companyId, companyCurrencyId, companyCountryCode, financialReports, periodContext, sourceState }: VatReportPanelProps) {
  const { t } = useTranslation()
  const { locale: displayLocale } = useCurrencyFormat()
  const generateEuVatReport = useGenerateEuVatReport(organizationId, companyId)
  const exportFinancialReport = useExportFinancialReport(organizationId, companyId)
  const archiveFinancialReport = useArchiveFinancialReport(organizationId, companyId)
  const currenciesQuery = useCurrencies()
  const { data: currencies = [] } = currenciesQuery
  const currenciesReady = moduleQueryState(currenciesQuery).status === "ready"

  const defaultLocale = companyCountryCode?.trim().toUpperCase() || ""
  const [name, setName] = useState("VAT Return")
  const [dateFrom, setDateFrom] = useState(periodContext?.dateFrom.slice(0, 10) ?? "")
  const [dateTo, setDateTo] = useState(periodContext?.dateTo.slice(0, 10) ?? "")
  const [localeOverride, setLocaleOverride] = useState<string | null>(null)
  const locale = localeOverride ?? defaultLocale
  const [selectedCurrency, setCurrencyId] = useState("")
  const currencyOptions = useMemo(() => currencyOptionsFromRows(currencies), [currencies])
  const currencyId = currencyOptions.find(({ value }) => value === (selectedCurrency || companyCurrencyId))?.value
    ?? (currencyOptions.length === 1 ? currencyOptions[0]?.value : "") ?? ""

  const vatReports = useMemo(
    () =>
      financialReports
        .filter((row) => ["vatreturn", "euvatreturn"].includes(reportTag(row.reportType ?? row.report_type)))
        .map((row) => ({
          ...row,
          state: reportStateValue(row.state),
          ...vatReportColumns(row.reportData ?? row.report_data),
        })),
    [financialReports],
  )

  const tableConfig = useMemo((): EntityTableConfig => {
    const base = vatReportsTableConfig(t).view as EntityTableConfig
    const codes = currenciesReady ? currencyCodeMap(currencies) : new Map<string, string>()
    return {
      ...base,
      columns: base.columns.map((column) => column.type === "currency" ? {
        ...column,
        render: (value, row) => {
          if (typeof value !== "number") return "—"
          const code = codes.get(String(row.resultCurrencyId ?? row.result_currency_id ?? row.currencyId ?? row.currency_id))
          const amount = formatStatementAmount(value, displayLocale, code)
          return code ? `${amount} ${code}` : amount
        },
      } : column),
      actions: [
        {
          id: "vat-exp-pdf",
          label: t("reports.actions.exportPdf"),
          icon: FileDown,
          requiresSelection: true,
          selection: "multiple",
          isApplicable: (rows) => rows.some((row) => vatRowIsExportable(row)),
          onClick: (rows) => {
            for (const r of rows) {
              if (!vatRowIsExportable(r)) {
                toast.error(t("reports.vat.errors.exportBlocked"), {
                  description: t("reports.vat.errors.exportRequiresGenerated"),
                })
                continue
              }
              void exportFinancialReport
                .mutateAsync({
                  reportId: r.id as string | number | bigint,
                  exportFormat: "pdf",
                })
                .catch((e) => {
                  toast.error(t("reports.vat.errors.exportFailed"), {
                    description: mutationErrorMessage(e, t("common.error.generic")),
                  })
                })
            }
          },
        },
        {
          id: "vat-exp-xlsx",
          label: t("reports.actions.exportXlsx"),
          icon: FileSpreadsheet,
          requiresSelection: true,
          selection: "multiple",
          isApplicable: (rows) => rows.some((row) => vatRowIsExportable(row)),
          onClick: (rows) => {
            for (const r of rows) {
              if (!vatRowIsExportable(r)) {
                toast.error(t("reports.vat.errors.exportBlocked"), {
                  description: t("reports.vat.errors.exportRequiresGenerated"),
                })
                continue
              }
              void exportFinancialReport
                .mutateAsync({
                  reportId: r.id as string | number | bigint,
                  exportFormat: "xlsx",
                })
                .catch((e) => {
                  toast.error(t("reports.vat.errors.exportFailed"), {
                    description: mutationErrorMessage(e, t("common.error.generic")),
                  })
                })
            }
          },
        },
        {
          id: "vat-archive",
          label: t("reports.actions.archive"),
          icon: Archive,
          requiresSelection: true,
          selection: "multiple",
          isApplicable: (rows) => rows.some((row) => vatRowIsArchivable(row)),
          onClick: (rows) => {
            for (const r of rows) {
              if (reportState.id(r.state) === "Archived") {
                toast.error(t("reports.vat.errors.archiveBlocked"), {
                  description: t("reports.vat.errors.alreadyArchived"),
                })
                continue
              }
              if (!vatRowIsArchivable(r)) {
                toast.error(t("reports.vat.errors.archiveBlocked"), {
                  description: t("reports.vat.errors.archiveRequiresExported"),
                })
                continue
              }
              void archiveFinancialReport
                .mutateAsync(r.id as string | number | bigint)
                .catch((e) => {
                  toast.error(t("reports.vat.errors.archiveFailed"), {
                    description: mutationErrorMessage(e, t("common.error.generic")),
                  })
                })
            }
          },
        },
      ],
    }
  }, [t, exportFinancialReport, archiveFinancialReport, currenciesReady, currencies, displayLocale])

  return (
    <div className="space-y-(--group-gap) p-(--panel-padding)">
      <p className="text-sm text-muted-foreground">{t("reports.vat.description")}</p>

      <div className="grid gap-(--section-gap) md:grid-cols-2 lg:grid-cols-4">
        <div className="space-y-2">
          <Label>{t("reports.vat.name")}</Label>
          <Input value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label>{t("reports.vat.dateFrom")}</Label>
          <DatePicker value={dateFrom} disabled={Boolean(periodContext)} onChange={(value) => setDateFrom(value)} />
        </div>
        <div className="space-y-2">
          <Label>{t("reports.vat.dateTo")}</Label>
          <DatePicker value={dateTo} disabled={Boolean(periodContext)} onChange={(value) => setDateTo(value)} />
        </div>
        <div className="space-y-2">
          <Label>{t("reports.vat.locale")}</Label>
          <Input value={locale} onChange={(e) => setLocaleOverride(e.target.value)} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="vat-report-currency">Currency</Label>
          <Select value={currencyId} onValueChange={setCurrencyId}>
            <SelectTrigger id="vat-report-currency">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {currencyOptions.map((currency) => (
                <SelectItem key={currency.value} value={currency.value}>{currency.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <Button
        disabled={!companyId || !name.trim() || !dateFrom || !dateTo || !currenciesReady || !currencyId || generateEuVatReport.isPending || (sourceState != null && sourceState.status !== "ready") || Boolean(periodContext && (periodContext.organizationId !== String(organizationId) || periodContext.companyId !== String(companyId)))}
        data-testid="vat-report-generate"
        onClick={() =>
          void generateEuVatReport
            .mutateAsync({
              name,
              ...vatReportDates(dateFrom, dateTo, periodContext),
              currencyId: Number(currencyId),
              locale,
            })
            .catch((e) => {
              toast.error(t("reports.vat.errors.generateFailed"), {
                description: mutationErrorMessage(e, t("common.error.generic")),
              })
            })
        }
      >
        <PlayCircle className="mr-2 h-4 w-4" />
        {t("reports.vat.generate")}
      </Button>

      <EntityTable listId="vat-reports" config={tableConfig} data={vatReports} />
    </div>
  )
}
