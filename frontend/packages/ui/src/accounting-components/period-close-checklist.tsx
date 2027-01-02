"use client"

import { accountMoveState, reportState } from "@lumiere/erp-shared/state-registry"
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button, buttonVariants } from "@/components/ui/button"
import {
  Calendar,
  Landmark,
  FileText,
  Receipt,
  Lock,
  ExternalLink,
} from "lucide-react"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessStatus,
  type ProcessTone,
} from "../components/process-tree"
import { useTranslation } from "@lumiere/i18n"
import { accountPeriodStateTag } from "@lumiere/erp-shared/accounting-create-params"
import { accountMoveHref, expensePostingReviewHref } from "@lumiere/erp-shared/record-links"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbEnumTag } from "../lib/accounting-move-utils"
import { mergeModuleStates, type ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "../pages/module-data-notice"
import { periodReportHref } from "../lib/period-report-context"
import { stbTimestampMicros, stbTimestampToExactIso } from "@lumiere/erp-shared/stb-timestamp"
import {
  Dialog,
  DialogDescription,
  DialogTitle,
} from "../components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"

type StepStatus = "done" | "pending" | "blocked"

type CloseStep = {
  id: string
  title: string
  description: string
  status: StepStatus
  tabId?: string
  href?: string
  icon: ReactNode
  sourceState?: ModuleDataState
}

type ScopedCount = {
  available: boolean
  count: number
  unknownCount: number
  records: CloseReviewRecord[]
}

type CloseReviewRecord = {
  id: string
  label: string
  date: string
  amount?: string
  statementId?: string
}

type PeriodCloseLookupRow = {
  readonly id?: unknown
  readonly companyId?: unknown
  readonly company_id?: unknown
  readonly statementId?: unknown
  readonly statement_id?: unknown
  readonly date?: unknown
  readonly dateFrom?: unknown
  readonly date_from?: unknown
  readonly dateTo?: unknown
  readonly date_to?: unknown
  readonly isReconciled?: unknown
  readonly is_reconciled?: unknown
}

function rowCompanyId(row: PeriodCloseLookupRow): string | null {
  return parseStrictU64(row.companyId ?? row.company_id)?.toString() ?? null
}

function rowId(row: PeriodCloseLookupRow, ...keys: (keyof PeriodCloseLookupRow)[]): string | null {
  for (const key of keys) {
    const id = parseStrictU64(row[key])
    if (id != null) return id.toString()
  }
  return null
}

function rowDate(value: unknown) {
  const micros = stbTimestampMicros(value)
  if (micros == null) return null
  const date = new Date(Number(micros / 1000n))
  return Number.isFinite(date.getTime())
    ? { display: date.toISOString().slice(0, 10), micros }
    : null
}

function rowIsReconciled(row: PeriodCloseLookupRow): boolean | null {
  const value = row.isReconciled ?? row.is_reconciled
  return typeof value === "boolean" ? value : null
}

function rowIdentityCounts(rows: readonly PeriodCloseLookupRow[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const row of rows) {
    const id = parseStrictU64(row.id)?.toString()
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1)
  }
  return counts
}

function isInPeriod(micros: bigint, range: { fromMicros: bigint; toMicros: bigint }): boolean {
  return micros >= range.fromMicros && micros <= range.toMicros
}

function reportCoversPeriod(
  row: PeriodCloseLookupRow,
  dateFrom: bigint,
  dateTo: bigint,
): boolean {
  const reportFrom = stbTimestampMicros(row.dateFrom ?? row.date_from)
  const reportTo = stbTimestampMicros(row.dateTo ?? row.date_to)
  return reportFrom === dateFrom && reportTo === dateTo
}

function reportTypeIsVat(row: Record<string, unknown>): boolean {
  const tag = stbEnumTag(row.reportType ?? row.report_type)
  return tag.toLowerCase().includes("vat")
}

function hasReportEvidence(row: Record<string, unknown>): boolean {
  const state = reportState.id(row.state)
  return state === "Generated" || state === "Exported" || state === "Archived"
}

export type PeriodCloseSource = "fiscalYears" | "accountPeriods" | "moves" | "bankStatements" | "bankStatementLines" | "financialReports"

function toProcessStatus(status: StepStatus): ProcessStatus {
  if (status === "done") return "done"
  if (status === "blocked") return "blocked"
  return "attention"
}

function stepStatusLabel(status: StepStatus, t: (key: string) => string): string {
  if (status === "done") return t("accounting.periodClose.status.done")
  if (status === "blocked") return t("accounting.periodClose.status.blocked")
  return t("accounting.periodClose.status.pending")
}

const STEP_TONES: Record<string, ProcessTone> = {
  "fiscal-calendar": "category-1",
  "bank-recon": "category-3",
  "draft-moves": "category-5",
  "trial-balance": "category-7",
  "vat-report": "category-2",
  "close-period": "primary",
}

export interface PeriodCloseChecklistProps {
  organizationId?: bigint
  companyId: bigint
  companyLabel?: string
  fiscalYears: Record<string, unknown>[]
  accountPeriods: Record<string, unknown>[]
  moves: Record<string, unknown>[]
  bankStatements: PeriodCloseLookupRow[]
  bankStatementLines: Record<string, unknown>[]
  financialReports: Record<string, unknown>[]
  sourceStates?: Partial<Record<PeriodCloseSource, ModuleDataState>>
  /** Only explicitly applicable report policies may block closing. VAT is not universal. */
  requiredReports?: readonly ("trial-balance" | "vat-report")[]
  onNavigateToTab: (tabId: string) => void
  dataState?: ModuleDataState
  onClosePeriod?: (periodId: bigint) => Promise<unknown>
  closePending?: boolean
  onInspectBankLine?: (statementId: string, lineId: string) => void
}

export function PeriodCloseChecklist({
  organizationId,
  companyId,
  companyLabel,
  fiscalYears,
  accountPeriods,
  moves,
  bankStatements,
  bankStatementLines,
  financialReports,
  sourceStates,
  requiredReports = [],
  onNavigateToTab,
  dataState = { status: "ready" },
  onClosePeriod,
  closePending = false,
  onInspectBankLine,
}: PeriodCloseChecklistProps) {
  const { t } = useTranslation()
  const [targetPeriodId, setTargetPeriodId] = useState("")
  const [reviewPeriodId, setReviewPeriodId] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)
  const [closeError, setCloseError] = useState<string | null>(null)
  const [stepOpenOverrides, setStepOpenOverrides] = useState<Record<string, boolean>>({})

  const [selectionCompany, setSelectionCompany] = useState(companyId)
  useEffect(() => {
    setTargetPeriodId("")
    setSelectionCompany(companyId)
    setReviewPeriodId(null)
    setCloseError(null)
  }, [companyId])
  const stateFor = (...keys: PeriodCloseSource[]) => mergeModuleStates(keys.map((key) => sourceStates?.[key] ?? { status: "ready" }))
  const fiscalSource = stateFor("fiscalYears", "accountPeriods")
  const movesSource = stateFor("moves")
  const bankSource = stateFor("bankStatements", "bankStatementLines")
  const reportsSource = stateFor("financialReports")

  const companyFiscalYears = useMemo(
    () =>
      fiscalSource.status !== "ready" ? [] : fiscalYears.filter(
        (fy) => rowCompanyId(fy) === String(companyId),
      ),
    [fiscalYears, companyId, fiscalSource.status],
  )

  const companyPeriods = useMemo(
    () =>
      fiscalSource.status !== "ready" ? [] : accountPeriods.filter(
        (p) => rowCompanyId(p) === String(companyId),
      ),
    [accountPeriods, companyId, fiscalSource.status],
  )

  const fiscalConfigured =
    dataState.status === "ready" && companyFiscalYears.length > 0 && companyPeriods.length > 0

  const targetPeriod = useMemo(
    () => {
      if (selectionCompany !== companyId || fiscalSource.status !== "ready") return null
      const matches = companyPeriods.filter((period) => String(period.id ?? "") === targetPeriodId)
      return matches.length === 1 ? matches[0]! : null
    },
    [companyPeriods, targetPeriodId, selectionCompany, companyId, fiscalSource.status],
  )

  const targetRange = useMemo(() => {
    if (!targetPeriod) return null
    const from = rowDate(targetPeriod.dateFrom ?? targetPeriod.date_from)
    const to = rowDate(targetPeriod.dateTo ?? targetPeriod.date_to)
    if (!from || !to || from.micros > to.micros) return null
    return {
      dateFrom: from.display,
      dateTo: to.display,
      fromMicros: from.micros,
      toMicros: to.micros,
    }
  }, [targetPeriod])

  const draftMoves = useMemo<ScopedCount>(() => {
    if (!targetRange || dataState.status !== "ready" || movesSource.status !== "ready")
      return { available: false, count: 0, unknownCount: 0, records: [] }
    let available = true
    let count = 0
    let unknownCount = 0
    const records: CloseReviewRecord[] = []
    const identities = rowIdentityCounts(moves)
    for (const move of moves) {
      const state = accountMoveState.id(move.state)
      if (state === "Posted" || state === "Cancelled") continue
      const moveCompanyId = rowCompanyId(move)
      if (moveCompanyId != null && moveCompanyId !== String(companyId)) continue
      const date = rowDate(move.date)
      if (date && !isInPeriod(date.micros, targetRange)) continue
      if (moveCompanyId == null) {
        available = false
        unknownCount += 1
        continue
      }
      if (!date) {
        available = false
        unknownCount += 1
        continue
      }
      const id = parseStrictU64(move.id)?.toString()
      if (!id || identities.get(id) !== 1 || state !== "Draft") {
        available = false
        unknownCount += 1
        continue
      }
      count += 1
      records.push({
        id,
        label: String(move.name ?? move.ref ?? id),
        date: date.display,
      })
    }
    return { available, count, unknownCount, records }
  }, [moves, companyId, targetRange, dataState.status, movesSource.status])

  const bankLines = useMemo<ScopedCount>(() => {
    if (!targetRange || dataState.status !== "ready" || bankSource.status !== "ready")
      return { available: false, count: 0, unknownCount: 0, records: [] }
    const statementsById = new Map<string, PeriodCloseLookupRow[]>()
    for (const statement of bankStatements) {
      const statementId = rowId(statement, "id")
      if (statementId == null) continue
      const matchingStatements = statementsById.get(statementId) ?? []
      matchingStatements.push(statement)
      statementsById.set(statementId, matchingStatements)
    }

    let available = true
    let count = 0
    let unknownCount = 0
    const records: CloseReviewRecord[] = []
    const identities = rowIdentityCounts(bankStatementLines)
    for (const line of bankStatementLines) {
      const reconciled = rowIsReconciled(line)
      if (reconciled === true) continue
      const date = rowDate(line.date)
      if (date && !isInPeriod(date.micros, targetRange)) continue
      const statementId = rowId(line, "statementId", "statement_id")
      const matchingStatements = statementId == null ? [] : (statementsById.get(statementId) ?? [])
      if (matchingStatements.length !== 1) {
        available = false
        unknownCount += 1
        continue
      }
      const statementCompanyId = rowCompanyId(matchingStatements[0])
      if (statementCompanyId == null) {
        available = false
        unknownCount += 1
        continue
      }
      if (statementCompanyId !== String(companyId)) continue
      if (!date) {
        available = false
        unknownCount += 1
        continue
      }
      const id = parseStrictU64(line.id)?.toString()
      const parentId = parseStrictU64(statementId)?.toString()
      const lineCompanyId = rowCompanyId(line)
      if (
        !id ||
        !parentId ||
        identities.get(id) !== 1 ||
        reconciled == null ||
        (lineCompanyId != null && lineCompanyId !== statementCompanyId)
      ) {
        available = false
        unknownCount += 1
        continue
      }
      count += 1
      records.push({
        id,
        statementId: parentId,
        label: String(line.name ?? line.paymentRef ?? line.payment_ref ?? id),
        date: date.display,
        amount: line.amount == null ? "—" : String(line.amount),
      })
    }
    return { available, count, unknownCount, records }
  }, [bankStatements, bankStatementLines, companyId, targetRange, dataState.status, bankSource.status])

  const periodReports = useMemo(() => {
    if (!targetRange || dataState.status !== "ready" || reportsSource.status !== "ready") return []
    return financialReports.filter(
      (report) =>
        rowCompanyId(report) === String(companyId) &&
        reportCoversPeriod(report, targetRange.fromMicros, targetRange.toMicros),
    )
  }, [financialReports, companyId, targetRange, reportsSource.status, dataState.status])

  const vatReady = useMemo(() => {
    return periodReports.some((r) => {
      if (!reportTypeIsVat(r)) return false
      return hasReportEvidence(r)
    })
  }, [periodReports])

  const trialBalanceReady = useMemo(() => {
    return periodReports.some((r) => {
      const tag = stbEnumTag(r.reportType ?? r.report_type)
      if (!tag.toLowerCase().includes("trial")) return false
      return hasReportEvidence(r)
    })
  }, [periodReports])

  const targetPeriodState = targetPeriod ? accountPeriodStateTag(targetPeriod) : ""
  const targetOpenPeriodCount = targetPeriodState === "Open" ? 1 : 0

  const steps: CloseStep[] = useMemo(() => {
    const fiscalStatus: StepStatus = fiscalSource.status !== "ready" ? "blocked" : fiscalConfigured ? "done" : "pending"
    const hasTargetPeriod = targetPeriod != null && targetRange != null
    const bankStatus: StepStatus = !fiscalConfigured || !hasTargetPeriod || !bankLines.available
      ? "blocked"
      : bankLines.count === 0
        ? "done"
        : "pending"
    const draftStatus: StepStatus = !fiscalConfigured || !hasTargetPeriod || !draftMoves.available
      ? "blocked"
      : draftMoves.count === 0
        ? "done"
        : "pending"
    const tbStatus: StepStatus = !fiscalConfigured || !hasTargetPeriod || reportsSource.status !== "ready"
      ? "blocked"
      : trialBalanceReady
        ? "done"
        : "pending"
    const vatStatus: StepStatus = !fiscalConfigured || !hasTargetPeriod || reportsSource.status !== "ready"
      ? "blocked"
      : vatReady
        ? "done"
        : "pending"
    const closeStatus: StepStatus =
      !fiscalConfigured || !hasTargetPeriod
        ? "blocked"
        : targetPeriodState === "Closed"
          ? "done"
          : !draftMoves.available || !bankLines.available || draftMoves.count > 0 || bankLines.count > 0 ||
              (requiredReports.includes("trial-balance") && !trialBalanceReady) ||
              (requiredReports.includes("vat-report") && !vatReady)
            ? "blocked"
            : targetPeriodState === "Open"
              ? "pending"
              : "blocked"

    return [
      {
        id: "fiscal-calendar",
        title: t("accounting.periodClose.steps.fiscalCalendar.title"),
        description: t("accounting.periodClose.steps.fiscalCalendar.description"),
        status: fiscalStatus,
        tabId: "fiscal-years",
        icon: <Calendar className="h-5 w-5" />,
        sourceState: fiscalSource,
      },
      {
        id: "bank-recon",
        title: t("accounting.periodClose.steps.bankRecon.title"),
        description: bankLines.available
          ? t("accounting.periodClose.steps.bankRecon.description", {
              count: bankLines.count,
            })
          : t("accounting.periodClose.steps.bankRecon.scopeUnavailable", {
              defaultValue: "Bank statement ownership cannot be resolved for this period.",
            }),
        status: bankStatus,
        tabId: "bank-statements",
        icon: <Landmark className="h-5 w-5" />,
        sourceState: bankSource,
      },
      {
        id: "draft-moves",
        title: t("accounting.periodClose.steps.draftMoves.title"),
        description: draftMoves.available
          ? t("accounting.periodClose.steps.draftMoves.description", {
              count: draftMoves.count,
            })
          : t("accounting.periodClose.steps.draftMoves.scopeUnavailable", {
              defaultValue: "Journal entry company or period ownership is unavailable.",
            }),
        status: draftStatus,
        tabId: "journal-entries",
        icon: <FileText className="h-5 w-5" />,
        sourceState: movesSource,
      },
      {
        id: "trial-balance",
        title: t("accounting.periodClose.steps.trialBalance.title"),
        description: t("accounting.periodClose.steps.trialBalance.description"),
        status: tbStatus,
        href: organizationId && targetRange && targetPeriod ? periodReportHref({ organizationId: String(organizationId), companyId: String(companyId), periodId: String(targetPeriod.id), dateFrom: stbTimestampToExactIso(targetPeriod.dateFrom ?? targetPeriod.date_from)!, dateTo: stbTimestampToExactIso(targetPeriod.dateTo ?? targetPeriod.date_to)!, reportType: "trial-balance" }) : "/reports?tab=trial-balance",
        icon: <FileText className="h-5 w-5" />,
        sourceState: reportsSource,
      },
      {
        id: "vat-report",
        title: t("accounting.periodClose.steps.vatReport.title"),
        description: t("accounting.periodClose.steps.vatReport.description"),
        status: vatStatus,
        href: organizationId && targetRange && targetPeriod ? periodReportHref({ organizationId: String(organizationId), companyId: String(companyId), periodId: String(targetPeriod.id), dateFrom: stbTimestampToExactIso(targetPeriod.dateFrom ?? targetPeriod.date_from)!, dateTo: stbTimestampToExactIso(targetPeriod.dateTo ?? targetPeriod.date_to)!, reportType: "vat-report" }) : "/reports?tab=reports",
        icon: <Receipt className="h-5 w-5" />,
        sourceState: reportsSource,
      },
      {
        id: "close-period",
        title: t("accounting.periodClose.steps.closePeriod.title"),
        description: targetPeriod
          ? t("accounting.periodClose.steps.closePeriod.description", {
              count: targetOpenPeriodCount,
            })
          : t("accounting.periodClose.steps.closePeriod.selectPeriod", {
              defaultValue: "Select an accounting period to review close readiness.",
            }),
        status: closeStatus,
        tabId: "account-periods",
        icon: <Lock className="h-5 w-5" />,
      },
    ]
  }, [
    fiscalConfigured,
    targetPeriod,
    targetRange,
    bankLines,
    draftMoves,
    trialBalanceReady,
    vatReady,
    targetOpenPeriodCount,
    targetPeriodState,
    t,
    fiscalSource,
    movesSource,
    bankSource,
    reportsSource,
    requiredReports,
    organizationId,
    companyId,
  ])

  const doneCount = steps.filter((s) => s.status === "done").length
  const periodName = String(targetPeriod?.name ?? targetPeriod?.code ?? targetPeriodId)
  const periodDates = targetRange ? `${targetRange.dateFrom} – ${targetRange.dateTo} (UTC)` : "—"
  const canClose =
    targetPeriodState === "Open" &&
    steps.find((step) => step.id === "close-period")?.status === "pending" &&
    targetRange != null &&
    dataState.status === "ready" &&
    parseStrictU64(targetPeriod?.id) != null &&
    onClosePeriod != null
  const closeSelectedPeriod = async () => {
    const periodId = parseStrictU64(targetPeriod?.id)
    if (
      !canClose ||
      periodId == null ||
      !onClosePeriod ||
      closing ||
      closePending ||
      reviewPeriodId !== targetPeriodId
    )
      return
    setClosing(true)
    setCloseError(null)
    try {
      await onClosePeriod(periodId)
      setReviewPeriodId(null)
    } catch (cause) {
      setCloseError(
        cause instanceof Error
          ? cause.message
          : t("accounting.periodClose.review.failed", {
              defaultValue:
                "The close result could not be confirmed. Refresh the period before you try again.",
            }),
      )
    } finally {
      setClosing(false)
    }
  }
  const reviewSummary = (
    <dl
      className="grid grid-cols-1 gap-3 text-sm sm:grid-cols-2"
      data-testid="period-close-summary"
    >
      <div>
        <dt className="text-muted-foreground">
          {t("accounting.periodClose.review.company", { defaultValue: "Company" })}
        </dt>
        <dd>{companyLabel || String(companyId)}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {t("accounting.periodClose.review.period", {
            defaultValue: "Selected period",
          })}
        </dt>
        <dd className="font-medium">{periodName}</dd>
        <dd>{periodDates}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {t("accounting.periodClose.review.state", {
            defaultValue: "Saved period state",
          })}
        </dt>
        <dd>{targetPeriodState || "—"}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {t("accounting.periodClose.review.drafts", {
            defaultValue: "Confirmed draft journal entries",
          })}
        </dt>
        <dd>{dataState.status === "ready" && movesSource.status === "ready" ? draftMoves.count : "—"}</dd>
      </div>
      <div>
        <dt className="text-muted-foreground">
          {t("accounting.periodClose.review.bankLines", {
            defaultValue: "Confirmed unreconciled bank lines",
          })}
        </dt>
        <dd>{dataState.status === "ready" && bankSource.status === "ready" ? bankLines.count : "—"}</dd>
      </div>
    </dl>
  )

  return (
    <div className="space-y-(--group-gap) p-1" data-testid="period-close-checklist">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold">{t("accounting.periodClose.title")}</h2>
          {companyId > 0n && (
            <a
              className="text-sm underline"
              href={expensePostingReviewHref(companyId, targetRange?.dateFrom.slice(0, 7))}
            >
              Monthly expense posting review
            </a>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{t("accounting.periodClose.description")}</p>
        <p className="text-sm text-muted-foreground mt-1">
          {t("accounting.periodClose.progress", {
            done: doneCount,
            total: steps.length,
          })}
        </p>
        <label className="mt-4 block max-w-sm text-sm font-medium" htmlFor="period-close-target">
          {t("accounting.periodClose.targetPeriod.label", {
            defaultValue: "Accounting period",
          })}
        </label>
        <Select
          value={selectionCompany === companyId ? targetPeriodId : ""}
          disabled={fiscalSource.status !== "ready"}
          onValueChange={(value) => {
            setTargetPeriodId(value)
            setReviewPeriodId(null)
            setCloseError(null)
          }}
        >
          <SelectTrigger
            id="period-close-target"
            data-testid="period-close-target"
            className="w-full max-w-sm"
          >
            <SelectValue
              placeholder={t("accounting.periodClose.targetPeriod.placeholder", {
                defaultValue: "Select a period to evaluate",
              })}
            />
          </SelectTrigger>
          <SelectContent>
            {companyPeriods.map((period) => (
              <SelectItem key={String(period.id)} value={String(period.id)}>
                {String(period.name ?? period.code ?? period.id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {targetRange ? (
          <p className="mt-2 text-sm text-muted-foreground" data-testid="period-close-range">
            {t("accounting.periodClose.exactPeriod", {
              defaultValue:
                "Reviewing company {{company}} · {{from}} to {{to}}. Report evidence must cover these exact dates.",
              company: String(companyId),
              from: targetRange.dateFrom,
              to: targetRange.dateTo,
            })}
          </p>
        ) : null}
      </div>

      {targetPeriod && targetRange ? (
        <Card data-testid="period-close-review">
          <CardHeader>
            <CardTitle>
              {t("accounting.periodClose.review.title", {
                defaultValue: "Review this period",
              })}
            </CardTitle>
            <CardDescription>
              {t("accounting.periodClose.review.advisory", {
                defaultValue:
                  "The server blocks closing for draft entries, unreconciled bank lines, and open POS sessions with sales in this period. Review POS settlement, inventory valuation, and payroll separately where applicable.",
              })}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-(--section-gap)">
            {reviewSummary}
            {dataState.status !== "ready" ? (
              <p role="alert">
                {t("accounting.periodClose.review.dataUnavailable", {
                  defaultValue:
                    "Period review data is incomplete or unavailable. Counts and close readiness cannot be confirmed.",
                })}
              </p>
            ) : null}
            <Button
              variant="outline"
              onClick={() => {
                setCloseError(null)
                setReviewPeriodId(targetPeriodId)
              }}
              disabled={closing || closePending}
            >
              {t("accounting.periodClose.review.open", {
                defaultValue: "Review close consequences",
              })}
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <ProcessCard>
        <ProcessGroup
          monogram={targetRange ? targetRange.dateFrom.slice(5, 7) : "P"}
          tone={
            targetPeriodState === "Closed" || doneCount === steps.length
              ? "success"
              : steps.some((step) => step.status === "blocked")
                ? "destructive"
                : "category-1"
          }
          title={targetPeriod ? periodName : t("accounting.periodClose.title")}
          summary={
            targetRange
              ? `${targetRange.dateFrom} – ${targetRange.dateTo} (UTC)`
              : t("accounting.periodClose.description")
          }
          status={targetPeriodState === "Closed" ? "done" : undefined}
          statusLabel={
            targetPeriodState === "Closed"
              ? t("accounting.periodClose.status.done")
              : undefined
          }
          defaultOpen
        >
          <ProcessBranch
            title={t("accounting.periodClose.title")}
            summary={(() => {
              const openTitles = steps
                .filter((step) => step.status !== "done")
                .map((step) => step.title)
              const progressText = t("accounting.periodClose.progress", {
                done: doneCount,
                total: steps.length,
              })
              return openTitles.length > 0
                ? `${progressText} · ${openTitles.join(", ")}`
                : progressText
            })()}
          >
            {steps.map((step) => {
              const hasSourceIssue = Boolean(
                step.sourceState && step.sourceState.status !== "ready",
              )
              const inspection =
                (step.id === "draft-moves" || step.id === "bank-recon") && targetRange
                  ? step.id === "draft-moves"
                    ? draftMoves
                    : bankLines
                  : null
              const hasInspectionContent = Boolean(
                inspection && (inspection.unknownCount > 0 || inspection.records.length > 0),
              )
              const hasDrawer = hasSourceIssue || hasInspectionContent
              const isOpen = stepOpenOverrides[step.id] ?? hasDrawer

              const stepAction = step.href ? (
                <a
                  href={step.href}
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("accounting.periodClose.goToStep")}
                  <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden="true" />
                </a>
              ) : step.tabId ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onNavigateToTab(step.tabId!)}
                >
                  {t("accounting.periodClose.goToStep")}
                </Button>
              ) : null

              return (
                <ProcessStep
                  key={step.id}
                  testId={`period-close-step-${step.id}`}
                  dataStatus={step.status}
                  icon={step.icon}
                  iconTone={STEP_TONES[step.id] ?? "neutral"}
                  title={step.title}
                  detail={step.description}
                  status={toProcessStatus(step.status)}
                  statusLabel={stepStatusLabel(step.status, t)}
                  actions={stepAction}
                  open={hasDrawer ? isOpen : undefined}
                  onOpenChange={
                    hasDrawer
                      ? (nextOpen) =>
                          setStepOpenOverrides((prev) => ({ ...prev, [step.id]: nextOpen }))
                      : undefined
                  }
                >
                  {hasDrawer ? (
                    <div className="space-y-3">
                      {hasSourceIssue && step.sourceState ? (
                        <div>
                          {step.sourceState.status === "loading" ? (
                            <p role="status" className="text-sm text-muted-foreground">
                              {t("accounting.periodClose.sourceLoading", {
                                defaultValue:
                                  "Loading the source records needed for this check.",
                              })}
                            </p>
                          ) : (
                            <ModuleDataNotice state={step.sourceState} />
                          )}
                        </div>
                      ) : null}

                      {inspection && hasInspectionContent ? (
                        <div
                          className="space-y-2"
                          data-testid={`period-close-records-${step.id}`}
                        >
                          {inspection.unknownCount > 0 ? (
                            <p role="alert" className="text-sm">
                              {t("accounting.periodClose.review.unverified", {
                                defaultValue:
                                  "Unverified records: {{count}}. Their scope, identity, or saved state cannot be verified. They are not counted as selected-period records.",
                                count: inspection.unknownCount,
                              })}
                            </p>
                          ) : null}
                          {inspection.records.length ? (
                            <Table aria-label={step.title}>
                              <TableHeader>
                                <TableRow>
                                  <TableHead>
                                    {t("accounting.periodClose.review.record", {
                                      defaultValue: "Exact record",
                                    })}
                                  </TableHead>
                                  <TableHead>
                                    {t("accounting.periodClose.review.date", {
                                      defaultValue: "Date (UTC)",
                                    })}
                                  </TableHead>
                                  {step.id === "bank-recon" ? (
                                    <TableHead>
                                      {t("accounting.periodClose.review.amount", {
                                        defaultValue: "Saved amount",
                                      })}
                                    </TableHead>
                                  ) : null}
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {inspection.records.map((record) => (
                                  <TableRow key={record.id} data-record-id={record.id}>
                                    <TableCell>
                                      {record.statementId ? (
                                        onInspectBankLine ? (
                                          <Button
                                            variant="link"
                                            size="sm"
                                            onClick={() =>
                                              onInspectBankLine(record.statementId!, record.id)
                                            }
                                          >
                                            {record.label} · #{record.id}
                                          </Button>
                                        ) : (
                                          <span>
                                            {record.label} · #{record.id}{" "}
                                            <span className="text-muted-foreground">
                                              (
                                              {t("accounting.periodClose.review.statement", {
                                                defaultValue: "Statement",
                                              })}{" "}
                                              #{record.statementId})
                                            </span>
                                          </span>
                                        )
                                      ) : (
                                        <a
                                          className="underline underline-offset-4"
                                          href={accountMoveHref(record.id)}
                                        >
                                          {record.label} · #{record.id}
                                        </a>
                                      )}
                                    </TableCell>
                                    <TableCell className="whitespace-nowrap">
                                      {record.date}
                                    </TableCell>
                                    {record.statementId ? (
                                      <TableCell className="tabular-nums">
                                        {record.amount}
                                      </TableCell>
                                    ) : null}
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </ProcessStep>
              )
            })}
          </ProcessBranch>
        </ProcessGroup>
      </ProcessCard>
      <Dialog
        open={reviewPeriodId != null && reviewPeriodId === targetPeriodId}
        onOpenChange={(open) => {
          if (!open && !closing && !closePending) setReviewPeriodId(null)
        }}
      >
        <ErpModalContent
          size="record"
          showCloseButton={!closing && !closePending}
        >
          <ErpModalHeader>
            <DialogTitle>
              {t("accounting.periodClose.review.title", {
                defaultValue: "Review this period",
              })}
            </DialogTitle>
            <DialogDescription>
              {t("accounting.periodClose.review.consequence", {
                defaultValue:
                  "Closing this period prevents new journal posting for dates in its range. It does not post drafts, reconcile bank lines, or generate reports.",
              })}
            </DialogDescription>
          </ErpModalHeader>
          <ErpModalBody>
            {reviewSummary}
            {draftMoves.count > 0 || bankLines.count > 0 ? (
              <p role="alert">
                {t("accounting.periodClose.review.outstanding", {
                  defaultValue:
                    "Resolve the listed draft entries and unreconciled bank lines before closing this period.",
                })}
              </p>
            ) : null}
            {!draftMoves.available || !bankLines.available ? (
              <p role="alert">
                {t("accounting.periodClose.review.unknown", {
                  defaultValue:
                    "Some record scope or source data cannot be verified. The checklist cannot confirm that this period is ready to close.",
                })}
              </p>
            ) : null}
            {closeError ? (
              <p role="alert" className="text-destructive">
                {closeError}
              </p>
            ) : null}
          </ErpModalBody>
          <ErpModalFooter>
            <Button
              variant="outline"
              disabled={closing || closePending}
              onClick={() => setReviewPeriodId(null)}
            >
              {t("accounting.periodClose.review.cancel", {
                defaultValue: "Return to checklist",
              })}
            </Button>
            {onClosePeriod ? (
              <Button
                disabled={!canClose || closing || closePending}
                onClick={() => {
                  void closeSelectedPeriod()
                }}
              >
                {t("accounting.periodClose.review.close", {
                  defaultValue: "Close selected period",
                })}
              </Button>
            ) : null}
          </ErpModalFooter>
        </ErpModalContent>
      </Dialog>
    </div>
  )
}
