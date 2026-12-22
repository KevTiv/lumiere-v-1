"use client"

import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { toast } from "sonner"
import { useTranslation } from "@lumiere/i18n"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { fetchQueryList, rqBigIntKey } from "@lumiere/query-hooks/http"
import { useApproveLeave, useRefuseLeave, useResetLeaveToDraft, useSubmitLeave } from "@lumiere/query-hooks/hooks/hr"
import { resolveLeaveStateEffect } from "@lumiere/query-hooks/hooks/hr-leave-approval"
import { invalidateCapacity } from "@lumiere/query-hooks/hooks/capacity-refresh"
import { FormModal, mergeFieldDefaultValues, type FormConfig } from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import { ErpModal, ModalSection } from "@lumiere/ui/components/erp-modal"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { fetchSubmissionReview, runSubmissionCommand, SubmissionReviewContent, type SubmissionReviewData } from "../../../components/submission-review"
import { LeaveApprovalTimelinePanel } from "./hr-panels"
import { bindLeaveReview, correctionDefaults, leaveCorrection, leaveTarget, type LeaveAction } from "./leave-submission"

type Request = NonNullable<ReturnType<typeof bindLeaveReview>> & {
  row: EntityRow
  review: SubmissionReviewData
}
type Selection = { scope: string; action: LeaveAction; requests: Request[]; editing: boolean }
type Options = {
  organizationId: bigint
  companyId: bigint
  workspace: string
  ready: boolean
  canApprove: boolean
  canUpdate: boolean
  form: FormConfig
}

export function useLeaveSubmission({ organizationId, companyId, workspace, ready, canApprove, canUpdate, form }: Options) {
  const { t } = useTranslation()
  const client = useQueryClient()
  const submit = useSubmitLeave(organizationId, companyId)
  const approve = useApproveLeave(organizationId, companyId)
  const refuse = useRefuseLeave(organizationId, companyId)
  const reset = useResetLeaveToDraft(organizationId, companyId)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const operation = useRef<AbortController | null>(null)
  const scope = [workspace, ready, canApprove, canUpdate].join(":")
  useEffect(() => {
    setSelection(null)
    setPending(false)
    setError(undefined)
    return () => { operation.current?.abort(); operation.current = null }
  }, [scope])

  const labels = {
    submit: t("common.submit"), approve: t("hr.workflow.approve"),
    refuse: t("hr.workflow.refuse"), reset: t("hr.workflow.resetToDraft"),
  }
  const changed = t("hr.workflow.reviewChanged")
  const active = selection?.scope === scope ? selection : null
  const editing = active?.editing ? active.requests[0] : null
  const can = (action: LeaveAction, rows: EntityRow[]) => ready && !pending && !active && rows.length > 0
    && (action === "submit" || action === "reset" ? canUpdate : canApprove)
    && rows.every(row => !!leaveTarget(row, action, organizationId, companyId))
  const readRows = () => fetchQueryList("/api/query/leave-requests", t("common.recordsUnavailable"))
  const finish = (controller: AbortController) => {
    if (operation.current !== controller) return
    operation.current = null
    setPending(false)
  }

  const apply = async (item: Request, action: LeaveAction, correction?: ReturnType<typeof leaveCorrection>) => {
    try {
      if (!item.versioned) {
        await ({ submit, approve, refuse, reset })[action].mutateAsync(item.id.toString())
        return
      }
      await runSubmissionCommand({
        organizationId, companyId,
        command: action === "submit" ? "resubmit_leave" : "decide_leave_submission",
        payload: action === "submit" ? { ...item.payload, correction }
          : { ...item.payload, expectedState: item.state, decision: action },
      })
      // A guarded vote may have opened a workflow task without changing the leave.
      if (!resolveLeaveStateEffect(await readRows(), organizationId, companyId, item.id, item.expected)) {
        throw new Error(action === "approve" ? t("hr.workflow.pendingApproval") : changed)
      }
    } finally {
      const org = rqBigIntKey(organizationId)
      await Promise.all([
        client.invalidateQueries({ queryKey: ["submission-review", org, companyId.toString()] }),
        ...(item.versioned ? [
          ...["hr-leave-requests", "hr-leaves-to-approve", "hr-leave-allocations"].map(resource =>
            client.invalidateQueries({ queryKey: [resource, org] })),
          invalidateCapacity(client, organizationId, "schedule"),
        ] : []),
      ])
    }
  }

  const complete = (action: LeaveAction) => toast.success(action === "submit"
    ? t("hr.workflow.submitted") : t("common.actionCompleted", { action: labels[action] }))

  // Resolve the entire selection before writing anything. A returned request
  // opens a review with the immutable token that will accompany the decision.
  const open = async (action: LeaveAction, rows: EntityRow[]) => {
    if (operation.current || !can(action, rows)) return
    const controller = new AbortController()
    operation.current = controller
    setPending(true)
    setError(undefined)
    try {
      const seen = new Set<bigint>()
      const requests = await Promise.all(rows.map(async row => {
        const target = leaveTarget(row, action, organizationId, companyId)
        if (!target || seen.has(target.id)) throw new Error(changed)
        seen.add(target.id)
        const review = await fetchSubmissionReview({
          kind: "leave", subjectId: target.id, organizationId, companyId,
        }, controller.signal)
        const bound = bindLeaveReview(row, action, organizationId, companyId, review)
        if (!bound || (review.resubmitted && (action === "approve" || action === "refuse")
          && (review.lines.length !== 1 || review.lines[0]?.recordId !== target.id.toString()))) throw new Error(changed)
        return { row, review, ...bound }
      }))
      if (requests.some(request => request.needsReview)) {
        // The worklist can predate an edit. Refresh the displayed fields while
        // retaining the original token so a concurrent change fails closed.
        const current = await readRows()
        const remaining = new Map(requests.map(request => [request.id, request]))
        for (const row of current) {
          const id = parseRecordId(row.id)
          if (!id || !seen.has(id)) continue
          const request = remaining.get(id)
          if (!request || leaveTarget(row, action, organizationId, companyId)?.state !== request.state) throw new Error(changed)
          request.row = { ...row }
          remaining.delete(id)
        }
        if (remaining.size) throw new Error(changed)
        const editing = action === "submit" && requests.length === 1 && requests[0]?.review.canCorrect === true
        if (!controller.signal.aborted) setSelection({ scope, action, requests, editing })
        return
      }
      for (const request of requests) {
        if (controller.signal.aborted) return
        await apply(request, action)
      }
      if (!controller.signal.aborted) complete(action)
    } catch (cause) {
      if (!controller.signal.aborted) throw cause
    } finally { finish(controller) }
  }

  const close = () => { if (!operation.current) setSelection(null) }
  const confirm = async (fields?: EntityRow) => {
    if (!active || operation.current) return
    const correction = editing && fields ? leaveCorrection(editing.row, fields) : undefined
    if (editing && !correction) { setError(t("hr.workflow.invalidCorrection")); return }
    const controller = new AbortController()
    operation.current = controller
    setPending(true)
    setError(undefined)
    try {
      for (const [index, item] of active.requests.entries()) {
        if (controller.signal.aborted) return
        await apply(item, active.action, correction)
        // If a later request fails, a retry must skip already committed votes.
        if (!controller.signal.aborted && index + 1 < active.requests.length) {
          setSelection({ ...active, requests: active.requests.slice(index + 1) })
        }
      }
      if (!controller.signal.aborted) { setSelection(null); complete(active.action) }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : changed)
    } finally { finish(controller) }
  }

  const preview = active?.requests.map(item => (
    <ModalSection key={item.id.toString()}>
      <h3 className="text-sm font-semibold">{t("hr.workflow.currentRequest")} #{item.id.toString()}</h3>
      <SubmissionReviewContent data={item.review} />
      <LeaveApprovalTimelinePanel record={item.row} />
    </ModalSection>
  ))
  const modal = editing ? (
    <FormModal key={editing.payload.expectedRevision} open onOpenChange={close}
      draft={false} closeOnSubmit={false} isPending={pending} submitError={error}
      config={mergeFieldDefaultValues({
        ...form, id: "correct-leave", title: t("hr.workflow.correctAndSubmit"),
        description: t("hr.workflow.correctionHint"), submitLabel: t("hr.workflow.correctAndSubmit"),
        sections: form.sections.map(section => ({
          ...section, fields: section.fields
            .filter(field => ["leaveTypeId", "dateFrom", "dateTo", "numberOfDays"].includes(field.name))
            .map(field => field.type === "date" ? { ...field, timeZone: "UTC" } : field),
        })),
      }, correctionDefaults(editing.row))}
      renderPreview={() => <div className="space-y-3">{preview}</div>}
      onSubmit={confirm} />
  ) : active ? (
    <ErpModal open onOpenChange={close} size="record"
      title={t("hr.workflow.reviewChanges")} description={t("hr.workflow.awaiting")}
      actions={<>
        <Button variant="outline" disabled={pending} onClick={close}>{t("common.cancel")}</Button>
        <Button variant={active.action === "refuse" ? "destructive" : "default"} disabled={pending}
          onClick={() => void confirm()}>{pending ? t("hr.workflow.processing") : labels[active.action]}</Button>
      </>}>
      {preview}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </ErpModal>
  ) : null
  return { open, can, modal, pending, labels }
}
