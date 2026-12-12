"use client"

import { useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui"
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { Badge } from "@lumiere/ui/components/badge"
import { Alert, AlertDescription, AlertTitle } from "@lumiere/ui/components/alert"
import { Separator } from "@lumiere/ui/components/separator"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import {
  AlertCircle,
  Building2,
  FileText,
  PlayCircle,
  ShieldCheck,
} from "lucide-react"

import { useReportCatalog } from "@lumiere/query-hooks/hooks/owner-reports"
import { useAiReportComposer } from "@lumiere/query-hooks/hooks/ai-report-composer"
import type { DecisionOutcome } from "@lumiere/erp-shared/ai-policy-schemas"
import type { ReportComposerResult } from "@lumiere/erp-shared/ai-report-composer-schemas"
import { companyRowsToSelectOptions } from "@/lib/form-lookup"
import { zonedCalendarDay } from "@lumiere/erp-shared/calendar-timezone"
import { useCalendarTimezone } from "@/lib/use-calendar-timezone"

import { HarnessAuditTrailCard } from "./harness-audit-trail-card"
import { HarnessInspector } from "./harness-inspector"
import { policyOutcomeLabel, riskClassLabel } from "./enum-labels"

interface ReportComposerPanelProps {
  organizationId: bigint
  companies: Record<string, unknown>[]
  defaultCompanyId?: number
}

function decisionBadgeVariant(outcome: DecisionOutcome): "default" | "secondary" | "destructive" {
  switch (outcome) {
    case "allow":
      return "default"
    case "draft_only":
      return "secondary"
    case "deny":
      return "destructive"
    default:
      return "secondary"
  }
}

export function ReportComposerPanel({
  organizationId,
  companies,
  defaultCompanyId,
}: ReportComposerPanelProps) {
  const { t } = useTranslation()
  const catalog = useReportCatalog(organizationId)
  const compose = useAiReportComposer()
  const calendarTimezone = useCalendarTimezone()
  const timezone = calendarTimezone.timeZone

  const companyOptions = useMemo(
    () => companyRowsToSelectOptions(companies),
    [companies],
  )

  const [chosenCompanyId, setSelectedCompanyId] = useState<string | null>(null)
  const defaultCompany = companyOptions.find(({ value }) => value === String(defaultCompanyId))
  const selectedCompanyId = companyOptions.find(({ value }) => value === chosenCompanyId)?.value
    ?? defaultCompany?.value ?? companyOptions[0]?.value ?? ""
  const [selectedReportKey, setReportKey] = useState<string | null>(null)
  const [date, setDate] = useState("")
  useEffect(() => {
    if (calendarTimezone.ready) setDate((current) => current || zonedCalendarDay(new Date(), timezone))
  }, [calendarTimezone.ready, timezone])

  const reportOptions = useMemo(
    () =>
      (catalog.data?.reports ?? [])
        .filter((entry) => entry.availability === "preview")
        .map((entry) => ({ value: entry.key, label: entry.title })),
    [catalog.data],
  )

  const reportKey = reportOptions.some(({ value }) => value === selectedReportKey)
    ? selectedReportKey ?? ""
    : reportOptions.find(({ value }) => value === "daily_business_summary_v1")?.value ?? ""
  const catalogState = moduleQueryState({ ...catalog, data: catalog.data?.reports })

  const handleRun = () => {
    const companyId = Number(selectedCompanyId)
    if (!calendarTimezone.ready || !date || !reportKey || !Number.isFinite(companyId) || companyId <= 0) return
    compose.mutate({
      reportKey,
      companyId,
      date,
      timezone,
    })
  }

  if (catalogState.status === "loading") {
    return <ReportComposerPanelSkeleton />
  }
  if (catalogState.status !== "ready") {
    return <ModuleDataNotice state={{
      ...catalogState,
      message: t("aiHarness.reportComposer.catalogUnavailable", { defaultValue: "The report catalog could not be loaded." }),
    }} />
  }
  if (!reportOptions.length) {
    return <p role="status" className="rounded-md border p-(--panel-padding) text-sm">
      {t("aiHarness.reportComposer.catalogEmpty", { defaultValue: "No reports are available for composition." })}
    </p>
  }

  return (
    <div className="flex flex-col gap-(--group-gap)">
      <div className="flex flex-col gap-1">
        <div className="flex items-center gap-2">
          <h2 className="text-xl font-semibold tracking-tight">
            {t("aiHarness.reportComposer.title")}
          </h2>

        </div>
        <p className="text-sm text-muted-foreground">
          {t("aiHarness.ux.reportComposer.description", { defaultValue: "Choose a report, company and date to prepare an AI summary with the source figures you can review." })}
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {t("aiHarness.reportComposer.formTitle")}
          </CardTitle>
          <CardDescription>
            {t("aiHarness.reportComposer.formDescription")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] items-start gap-(--section-gap)">
            <Field>
              <FieldLabel htmlFor="report-composer-company">{t("aiHarness.reportComposer.companyLabel")}</FieldLabel>
              <Select
                value={selectedCompanyId}
                onValueChange={setSelectedCompanyId}
                disabled={companyOptions.length === 0}
              >
                <SelectTrigger id="report-composer-company" data-testid="report-composer-company-trigger">
                  <Building2 data-icon="inline-start" />
                  <SelectValue
                    placeholder={t("aiHarness.reportComposer.companyPlaceholder")}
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
              <FieldLabel htmlFor="report-composer-report">{t("aiHarness.reportComposer.reportLabel")}</FieldLabel>
              <Select
                value={reportKey}
                onValueChange={setReportKey}
                disabled={reportOptions.length === 0}
              >
                <SelectTrigger id="report-composer-report" data-testid="report-composer-report-trigger">
                  <FileText data-icon="inline-start" />
                  <SelectValue
                    placeholder={t("aiHarness.reportComposer.reportPlaceholder")}
                  />
                </SelectTrigger>
                <SelectContent>
                  {reportOptions.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field>
              <FieldLabel htmlFor="report-composer-date">{t("aiHarness.reportComposer.dateLabel")}</FieldLabel>
              <DatePicker id="report-composer-date" value={date} onChange={setDate} timeZone={timezone} />
            </Field>

            <Field>
              <dl className="min-w-0 space-y-1">
                <dt className="text-sm font-medium">{t("aiHarness.reportComposer.timezoneLabel")}</dt>
                <dd className="flex min-h-9 items-center text-sm [overflow-wrap:anywhere]">
                  {calendarTimezone.ready ? timezone : t("common.loading")}
                </dd>
              </dl>
              {calendarTimezone.ready && <p className="text-xs text-muted-foreground">{t(`calendar.workspace.timezoneSource.${calendarTimezone.source}`, { defaultValue: "Times shown in {{timezone}}", timezone })}</p>}
              {calendarTimezone.ready && calendarTimezone.fallbackReason && <p role="status" className="text-xs text-muted-foreground">{t(`calendar.workspace.timezoneFallback.${calendarTimezone.fallbackReason}`, { defaultValue: "The account timezone is unavailable. The labelled fallback timezone is in use." })}</p>}
            </Field>
          </FieldGroup>

          <Separator className="my-4" />

          <Button
            data-testid="report-composer-run"
            disabled={
              !calendarTimezone.ready || !date || !reportKey ||
              !selectedCompanyId ||
              compose.isPending
            }
            onClick={handleRun}
          >
            <PlayCircle data-icon="inline-start" />
            {t("aiHarness.reportComposer.runButton")}
          </Button>
        </CardContent>
      </Card>

      {compose.isPending && <ReportComposerPanelSkeleton />}

      {compose.error && !compose.isPending && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertTitle>{t("aiHarness.reportComposer.errorTitle")}</AlertTitle>
          <AlertDescription>
            {compose.error instanceof Error
              ? compose.error.message
              : t("aiHarness.reportComposer.errorDescription")}
          </AlertDescription>
        </Alert>
      )}

      {compose.data && !compose.isPending && (
        <div data-testid="report-composer-result">
          <ReportComposerResultView result={compose.data} />
        </div>
      )}
    </div>
  )
}

function ReportComposerResultView({ result }: { result: ReportComposerResult }) {
  const { t } = useTranslation()
  const { decision } = result.decision
  const summaryWithheld =
    result.summaryVerification.outcome === "requires_review" ||
    result.summaryVerification.outcome === "blocked"

  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <ShieldCheck />
            <CardTitle className="text-base">
              {t("aiHarness.reportComposer.decisionTitle")}
            </CardTitle>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-(--section-gap)">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={decisionBadgeVariant(decision.outcome)}>
              {policyOutcomeLabel(t, decision.outcome)}
            </Badge>

            {result.decision.privacy && (
              <Badge variant="outline">
                {t("aiHarness.reportComposer.rowsProcessed", {
                  count: result.decision.privacy.rowsProcessed,
                })}
              </Badge>
            )}
          </div>

          {decision.reasons.length > 0 && (
            <ul className="flex list-disc flex-col gap-1 pl-4 text-sm text-muted-foreground">
              {decision.reasons.map((reason) => (
                <li key={reason.code}>
                  {reason.message}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {decision.outcome === "allow" && (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t("aiHarness.reportComposer.summaryTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {summaryWithheld ? (
                <p className="text-sm leading-relaxed">
                  {t("aiHarness.reportComposer.summaryWithheld", {
                    defaultValue: "The summary is withheld pending verification. You can review the source figures below.",
                  })}
                </p>
              ) : (
                <p className="text-sm leading-relaxed">{result.summary}</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">
                {t("aiHarness.reportComposer.citationsTitle")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {result.citations.map((citation, index) => (
                  <div
                    key={`${citation.source}-${citation.label}-${index}`}
                    className="flex flex-col gap-1 rounded-lg border p-3"
                  >
                    <span className="text-xs font-medium uppercase text-muted-foreground">
                      {citation.source}
                    </span>
                    <span className="font-medium">{citation.label}</span>
                    <span className="text-sm text-muted-foreground">
                      {citation.valueMinorUnits}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </>
      )}

      <p className="text-sm leading-6 text-muted-foreground">{decision.outcome === "allow" ? t("aiHarness.ux.reportComposer.nextStep", { defaultValue: "Review the summary against its source figures before using it. To prepare a different report, change the scope above and run it explicitly." }) : t("aiHarness.ux.blockedNextStep", { defaultValue: "Review the explanation above before trying again. No result should be treated as approved while this check is blocked." })}</p>
      <HarnessInspector title={t("aiHarness.inspector.policy", { defaultValue: "Technical inspector: policy details" })}>
        <p className="text-sm">{t("aiHarness.reportComposer.description")}</p>
        <Badge variant="outline">{t("aiHarness.reportComposer.greenSkillBadge")}</Badge>
        {decision.risk ? <Badge variant="outline">{riskClassLabel(t, decision.risk)}</Badge> : null}
        {decision.reasons.map((reason) => <p key={reason.code} className="text-sm"><code>{reason.code}</code>{" "}{reason.message}</p>)}
      </HarnessInspector>
      <HarnessAuditTrailCard audit={result.audit} />
    </div>
  )
}

function ReportComposerPanelSkeleton() {
  return (
    <div className="flex flex-col gap-(--section-gap)">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="h-24 w-full" />
      <Skeleton className="h-48 w-full" />
    </div>
  )
}
