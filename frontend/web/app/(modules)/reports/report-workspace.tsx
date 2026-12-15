"use client"

import { ChevronRight } from "lucide-react"
import type { ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { reportState } from "@lumiere/erp-shared/state-registry"
import { reportLabels } from "@lumiere/i18n/state-labels"
import { reportBasisKey, reportPeriod, reportTag, reportDisplayName, type ReportRow } from "./report-workspace-model"

export const REPORT_CHOICES = ["trialBalance", "profitAndLoss", "balanceSheet", "cashFlow", "generalLedger"] as const

export function ReportStart({ onGenerate, canGenerate, sourceState, reportTypes = REPORT_CHOICES, children }: {
  onGenerate: (type: string) => void
  canGenerate: boolean
  sourceState: ModuleDataState
  reportTypes?: readonly string[]
  children?: ReactNode
}) {
  const { t } = useTranslation()
  return <section className="space-y-(--group-gap)" data-testid="report-start">
    <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
      <div><h2 className="text-xl font-semibold">{t("reports.workspace.run")}</h2><p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t("reports.workspace.runHint")}</p></div>
    </div>
    <ModuleDataNotice state={sourceState} />
    {sourceState.status === "loading" && <p role="status">{t("common.loading")}</p>}
    <div className="grid gap-x-8 sm:grid-cols-2" aria-label={t("reports.workspace.reportTypes")}>
      {reportTypes.map((type) => (
        <div key={type} className="min-w-0 border-b py-3">
          <h3 className="font-medium">
            {canGenerate ? <button
              type="button"
              className="inline-flex min-h-8 max-w-full items-center gap-1 rounded-sm text-left text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 pointer-coarse:min-h-11"
              disabled={sourceState.status !== "ready"}
              onClick={() => onGenerate(type)}
            >
              {t(`reports.forms.generateReport.fields.reportTypes.${type}`)}
              <ChevronRight className="size-3.5 shrink-0" aria-hidden="true" />
            </button> : t(`reports.forms.generateReport.fields.reportTypes.${type}`)}
          </h3>
          <p className="mt-1 text-sm text-muted-foreground">{t(`reports.workspace.descriptions.${type}`)}</p>
        </div>
      ))}
    </div>
    {!canGenerate && <p className="text-sm text-muted-foreground">{t("reports.workspace.readOnly")}</p>}
    {children}
  </section>
}

export function ReportResult({ report, sourceState, companyLabel, currencyLabel, onBack, actions, actionError, children }: {
  report: ReportRow | null
  sourceState: ModuleDataState
  companyLabel: string
  currencyLabel: string
  onBack: () => void
  actions?: ReactNode
  actionError?: string | null
  children?: ReactNode
}) {
  const { t, i18n } = useTranslation()
  const state = reportState.id(report?.state)
  return <section className="space-y-5" data-testid="report-result">
    <Button variant="outline" onClick={onBack}>{t("reports.workspace.back")}</Button>
    <ModuleDataNotice state={sourceState} />
    {sourceState.status === "loading" && <p role="status">{t("common.loading")}</p>}
    {sourceState.status === "ready" && !report ? <p role="status">{t("reports.workspace.unavailable")}</p> : null}
    {sourceState.status === "ready" && report ? <>
      <div className="flex flex-wrap items-start justify-between gap-4 border-b pb-5">
        <div className="min-w-0"><h2 className="text-xl font-semibold [overflow-wrap:anywhere]">{reportDisplayName(report, t("reports.workspace.unknown"))}</h2><p className="mt-1 text-sm text-muted-foreground">{state ? reportLabels.label(state, t) : t("reports.workspace.unknown")}</p></div>
        <div className="flex flex-wrap gap-2 print:hidden">{actions}</div>
      </div>
      <dl className="grid gap-4 border-b pb-5 text-sm sm:grid-cols-2 lg:grid-cols-4">
        {[
          [t("reports.workspace.company"), companyLabel],
          [t("reports.workspace.period"), reportPeriod(report, i18n.language) ?? t("reports.workspace.unknown")],
          [t("reports.workspace.currency"), currencyLabel],
          [t("reports.workspace.basis"), t(reportBasisKey(report))],
          [t("reports.workspace.comparison"), t(`reports.forms.generateReport.fields.comparisonOptions.${({ none: "none", previousperiod: "previousPeriod", previousyear: "previousYear" } as Record<string, string>)[reportTag(report.comparisonMode)] ?? "unknown"}`, { defaultValue: t("reports.workspace.unknown") })],
        ].map(([label, value]) => <div key={label} className="min-w-0"><dt className="text-muted-foreground">{label}</dt><dd className="mt-1 break-words font-medium">{value}</dd></div>)}
      </dl>
      {actionError && <p role="alert" className="text-sm text-destructive">{actionError}</p>}
      {state === "Draft" ? <p role="status" className="text-sm text-muted-foreground">{t("reports.workspace.draft")}</p> : children}
    </> : null}
  </section>
}
