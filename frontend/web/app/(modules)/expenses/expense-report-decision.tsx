"use client"

import { useEffect, useRef, useState } from "react"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { companyWorkflowRows } from "./expense-workflow-model"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Textarea } from "@lumiere/ui/components/textarea"
import { Dialog, DialogDescription, DialogTitle } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalFooter, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { useApproveExpenseSheet, useRefuseExpenseSheet, useSubmitExpenseSheet } from "@lumiere/query-hooks/hooks/expenses"
import { expenseSheetState } from "@lumiere/erp-shared/state-registry"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { SubmissionReviewContent, useSubmissionReview } from "../../../components/submission-review"
import type { ExpenseWorkflowRow } from "./expense-workflow-model"

export type ExpenseReportDecision = "submit" | "approve" | "refuse"

/** One confirmation owner for list, report page and inbox. Failed requests retain the reason. */
export function useExpenseReportDecision(orgId: bigint, companyId: bigint, enabled = true) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady, currentUser } = useRBAC()
  const actor = currentUser?.id
  const can = (kind: ExpenseReportDecision) => permissionsReady !== false && checkPermission("hr_expense_sheet", kind === "submit" ? "update" : "approve").allowed
  const [selection, setSelection] = useState<{ actor: typeof actor; kind: ExpenseReportDecision; rows: ExpenseWorkflowRow[]; index: number } | null>(null)
  const [reason, setReason] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const inFlight = useRef(false)
  const submit = useSubmitExpenseSheet(orgId, companyId)
  const approve = useApproveExpenseSheet(orgId, companyId)
  const refuse = useRefuseExpenseSheet(orgId)
  const authorized = !selection || (selection.actor === actor && can(selection.kind))
  useEffect(() => { setSelection(null); setReason(""); setError(null) }, [orgId, companyId, actor, enabled, authorized])

  const row = selection?.rows[selection.index]
  const active = selection && row && enabled && authorized && companyWorkflowRows([row], orgId, companyId).length === 1
    ? { ...selection, row } : null
  const reviewing = active?.kind === "approve" || active?.kind === "refuse"
  const review = useSubmissionReview({ kind: "expense", subjectId: active?.row.id, organizationId: orgId, companyId }, reviewing)
  const stale = Boolean(review.data && expenseSheetState.id(review.data.state) !== "Submitted")
  const unavailable = review.isError || review.isEnabled === false
  const reviewReady = !reviewing || Boolean(review.data && !stale && !unavailable && !review.isFetching)

  // Review selected reports one at a time so each decision sees its own evidence.
  const openReports = (kind: ExpenseReportDecision, rows: readonly ExpenseWorkflowRow[]) => {
    if (!enabled || !can(kind) || inFlight.current) return
    if (!rows.length || companyWorkflowRows(rows, orgId, companyId).length !== rows.length) {
      setError(t("expenses.workflowUi.selectionUnavailable"))
      return
    }
    const unique = new Map<string, ExpenseWorkflowRow>()
    for (const report of rows) {
      const id = parseRecordId(report.id)
      if (!id || expenseSheetState.id(report.state) !== (kind === "submit" ? "Draft" : "Submitted")) {
        setError(t("expenses.workflowUi.selectionUnavailable"))
        return
      }
      unique.set(String(id), report)
    }
    setError(null); setReason(""); setSelection({ actor, kind, rows: [...unique.values()], index: 0 })
  }
  const open = (kind: ExpenseReportDecision, row: ExpenseWorkflowRow) => openReports(kind, [row])
  const openApprovals = (rows: readonly ExpenseWorkflowRow[]) => openReports("approve", rows)
  const close = () => { if (!inFlight.current) { setSelection(null); setReason("") } }
  const confirm = async () => {
    if (!active || !reviewReady || inFlight.current) return
    if (active.kind === "refuse" && !reason.trim()) {
      setError(t("expenses.workflow.refuseReasonRequired", { defaultValue: "Enter a reason before refusing this report." })); return
    }
    inFlight.current = true; setPending(true); setError(null)
    try {
      const sheetId = String(active.row.id)
      if (active.kind === "submit") await submit.mutateAsync(sheetId)
      else if (active.kind === "approve") await approve.mutateAsync(sheetId)
      else await refuse.mutateAsync({ sheetId, params: { reason: reason.trim() } })
      setSelection(current => current && current.index + 1 < current.rows.length
        ? { ...current, index: current.index + 1 } : null)
      setReason("")
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("expenses.workflow.financeFailed"))
    } finally { inFlight.current = false; setPending(false) }
  }
  const label = active ? t(`expenses.workflow.${active.kind === "submit" ? "submitReport" : active.kind === "approve" ? "approveReport" : "refuseReport"}`) : ""
  const comparison = !reviewing ? null : unavailable || stale ? (
    <div role="alert">
      <p>{t(stale ? "expenses.workflowUi.selectionUnavailable" : "common.submissionReview.unavailable")}</p>
      {review.isError && <Button size="sm" variant="outline" disabled={review.isFetching}
        onClick={() => { void review.refetch() }}>{t("common.retry")}</Button>}
    </div>
  ) : !review.data ? <p role="status">{t("common.loading")}</p>
    : review.data.resubmitted ? <SubmissionReviewContent data={review.data} /> : null
  const modal = <Dialog open={active !== null && enabled} onOpenChange={open => { if (!open) close() }}>
    <ErpModalContent size={reviewing && review.data?.resubmitted ? "record" : "confirmation"} data-testid="expense-report-confirm">
      <ErpModalHeader><DialogTitle>{label}{active && active.rows.length > 1 ? ` · ${active.index + 1}/${active.rows.length}` : ""}</DialogTitle>
        <DialogDescription>{String(active?.row.name ?? "")} · {active ? t(`expenses.workflowUi.${active.kind}Effect`) : ""}</DialogDescription>
      </ErpModalHeader>
      {error || comparison || active?.kind === "refuse" ? (
        <ErpModalBody key={String(active?.row.id)} spacing="compact">
          {comparison}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {active?.kind === "refuse" && <div className="space-y-2">
            <label htmlFor="expense-report-refuse-reason">{t("expenses.workflow.refuseReason")}</label>
            <Textarea id="expense-report-refuse-reason" data-testid="expense-report-refuse-reason" value={reason}
              onChange={event => setReason(event.target.value)} required disabled={pending} aria-invalid={Boolean(error) && !reason.trim()} />
          </div>}
        </ErpModalBody>
      ) : null}
      <ErpModalFooter>
        <Button variant="outline" disabled={pending} onClick={close}>{t("common.cancel")}</Button>
        <Button variant={active?.kind === "refuse" ? "destructive" : "default"} disabled={pending || !active || !reviewReady}
          onClick={() => { void confirm() }}>{pending ? t("common.loading") : label}</Button>
      </ErpModalFooter>
    </ErpModalContent>
  </Dialog>
  return { open, openApprovals, modal, isPending: pending, error, can }
}
