"use client"

import { useMemo, useRef, useState } from "react"
import Link from "next/link"
import { expensePostingReviewHref } from "@lumiere/erp-shared/record-links"
import { useTranslation } from "@lumiere/i18n"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { cn } from "@lumiere/ui/lib/utils"
import { Button } from "@lumiere/ui/components/button"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { moduleCollection } from "@lumiere/ui/lib/module-data-state"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { currencyCodeMap } from "@lumiere/ui/lib/kpi-tiles"
import { useExpenseCardStatementUnmatched, useExpenseSheetsToApprove, useExpensesMissingReceipt, useExpenses, useMatchExpenseCardStatementLine } from "@lumiere/query-hooks/hooks/expenses"
import { useEmployees } from "@lumiere/query-hooks/hooks/hr"
import { useCurrencies } from "@lumiere/query-hooks/hooks/settings"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { ExpenseRecordPicker } from "./expense-record-picker"
import { useExpenseReportDecision } from "./expense-report-decision"
import {
  buildEmployeeNameMap,
  cardMatchCandidates,
  companyWorkflowRows,
  resolveInboxItemDisplay,
  workflowOptions,
  type ExpenseInboxQueue,
} from "./expense-workflow-model"

export function ExpensesInboxPanel({ organizationId, companyId, onOpenExpense }: {
  organizationId: number
  companyId: bigint
  onOpenExpense: (row: EntityRow) => void
}) {
  const { t, i18n } = useTranslation()
  const orgId = BigInt(organizationId)
  const [queue, setQueue] = useState<ExpenseInboxQueue>("to-approve")
  const [matchExpenseId, setMatchExpenseId] = useState<{ [statementId: string]: string }>({})
  const [status, setStatus] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const matching = useRef(false)
  const approvals = moduleCollection(useExpenseSheetsToApprove(orgId))
  const receipts = moduleCollection(useExpensesMissingReceipt(orgId))
  const cards = moduleCollection(useExpenseCardStatementUnmatched(orgId))
  const expenses = moduleCollection(useExpenses(orgId))
  const employees = moduleCollection(useEmployees(orgId))
  const currencies = moduleCollection(useCurrencies())
  const companies = moduleCollection(useCompanies(organizationId, organizationId > 0))
  const match = useMatchExpenseCardStatementLine(orgId)
  const selected = queue === "to-approve" ? approvals : queue === "missing-receipt" ? receipts : cards
  const rows = companyWorkflowRows(selected.rows, orgId, companyId)
  const companyExpenses = useMemo(
    () => companyWorkflowRows(expenses.rows, orgId, companyId),
    [expenses.rows, orgId, companyId],
  )
  const employeeNames = useMemo(
    () => buildEmployeeNameMap(employees.rows),
    [employees.rows],
  )
  const currencyCodes = useMemo(
    () => currencyCodeMap(currencies.rows),
    [currencies.rows],
  )
  const companyCurrencyCode = useMemo(() => {
    const company = (
      companies.rows as readonly { id?: unknown; currencyId?: unknown; currency_id?: unknown }[]
    ).find((row) => String(row.id ?? "") === String(companyId))
    const cid = company?.currencyId ?? company?.currency_id
    return cid != null ? currencyCodes.get(String(cid)) : undefined
  }, [companies.rows, companyId, currencyCodes])
  const ready = selected.state.status === "ready" && companyId > 0n
  const decision = useExpenseReportDecision(orgId, companyId, approvals.state.status === "ready")
  const queues: ExpenseInboxQueue[] = ["to-approve", "missing-receipt", "unmatched-card"]
  const labels = { "to-approve": "toApprove", "missing-receipt": "missingReceipt", "unmatched-card": "unmatchedCard" }
  const unknownEmployeeLabel = employees.state.status === "loading"
    ? t("common.loading")
    : t("expenses.inbox.employeeUnavailable", { defaultValue: "Employee unavailable" })
  const amountUnavailableLabel = t("expenses.workflowUi.amountUnavailable", { defaultValue: "Amount unavailable" })
  const dateUnavailableLabel = t("expenses.inbox.dateUnavailable", { defaultValue: "Date unavailable" })

  return <div className="space-y-4" data-testid="expenses-inbox-panel">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-base font-semibold">{t("expenses.inbox.title")}</h2>
      {companyId > 0n && <Link className="text-sm underline" href={expensePostingReviewHref(companyId)}>Monthly expense posting review</Link>}
    </div>
    <div role="group" aria-label={t("expenses.inbox.title")} className={workspaceStyles.workspaceNav}>
      {queues.map(id => <Button key={id} variant="ghost" size="sm" className={cn(workspaceStyles.workspaceLink, queue === id && workspaceStyles.workspaceLinkActive)} onClick={() => { setQueue(id); setStatus(null) }}
        data-testid={`expenses-inbox-${id}`} aria-pressed={queue === id}>{t(`expenses.inbox.${labels[id]}`)}</Button>)}
    </div>
    <ModuleDataNotice state={selected.state} />
    {selected.state.status === "loading" && <p role="status">{t("common.loading")}</p>}
    {status && <p role="status">{status}</p>}
    {decision.error && <p role="alert" className="text-destructive">{decision.error}</p>}
    {ready && rows.length === 0 && <p>{t("expenses.inbox.empty")}</p>}
    {ready && rows.map(row => {
      const id = String(row.id)
      const options = workflowOptions(cardMatchCandidates(companyExpenses, row))
      const summary = resolveInboxItemDisplay(queue, row, {
        employeeNames,
        currencyCodes,
        companyCurrencyCode,
        locale: i18n?.language,
        unknownEmployeeLabel,
        amountUnavailableLabel,
        dateUnavailableLabel,
        sheetExpenses: queue === "to-approve" ? companyExpenses : undefined,
      })
      return <div key={id} className="flex flex-wrap items-center justify-between gap-3 rounded-(--panel-radius) border p-(--panel-padding)" data-testid={`expenses-inbox-row-${id}`}>
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span className="font-medium [overflow-wrap:anywhere]">{summary.title}</span>
            <span className="font-semibold tabular-nums" data-testid={`expenses-inbox-row-amount-${id}`}>
              {summary.amountLabel}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-sm text-muted-foreground">
            {summary.employeeName ? (
              <span data-testid={`expenses-inbox-row-employee-${id}`}>
                <span className="sr-only">{t("expenses.inbox.employee", { defaultValue: "Employee" })}: </span>
                {summary.employeeName}
              </span>
            ) : null}
            <span data-testid={`expenses-inbox-row-date-${id}`}>
              <span className="sr-only">{t("expenses.inbox.date", { defaultValue: "Date" })}: </span>
              {summary.dateLabel}
            </span>
            {summary.secondaryLabel ? (
              <span className="[overflow-wrap:anywhere]">{summary.secondaryLabel}</span>
            ) : null}
          </div>
        </div>
        {queue === "to-approve" ? <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="link" render={<Link href={`/expenses/reports/${id}`} />} nativeButton={false}>{t("expenses.workflowUi.reviewReport")}</Button>
          <Button size="sm" variant="outline" disabled={decision.isPending || !decision.can("approve")} onClick={() => decision.open("approve", row)}>{t("expenses.workflow.approveReport")}</Button>
          <Button size="sm" variant="outline" disabled={decision.isPending || !decision.can("refuse")} onClick={() => decision.open("refuse", row)}>{t("expenses.workflow.refuseReport")}</Button>
        </div> : queue === "missing-receipt" ? <Button variant="outline" onClick={() => onOpenExpense(row)}>{t("expenses.workflowUi.attachReceipt")}</Button> : <div className="flex min-w-0 flex-wrap items-end gap-2">
          <ModuleDataNotice state={expenses.state} />
          <ExpenseRecordPicker label={t("expenses.workflowUi.expense")} value={matchExpenseId[id] ?? ""} options={options}
            onChange={value => setMatchExpenseId(current => ({ ...current, [id]: value }))} disabled={busy || expenses.state.status !== "ready"} />
          <Button disabled={busy || expenses.state.status !== "ready" || !options.some(option => option.value === matchExpenseId[id])}
            onClick={async () => {
              if (matching.current) return
              matching.current = true; setBusy(true); setStatus(null)
              try {
                await match.mutateAsync({ statementLineId: id, expenseId: matchExpenseId[id]! })
                setStatus(t("expenses.ops.matched")); setMatchExpenseId(current => ({ ...current, [id]: "" }))
              } catch (cause) { setStatus(cause instanceof Error ? cause.message : String(cause)) }
              finally { matching.current = false; setBusy(false) }
            }}>{t("expenses.ops.match")}</Button>
        </div>}
      </div>
    })}
    {decision.modal}
  </div>
}
