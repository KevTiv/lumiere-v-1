"use client"

import { useState } from "react"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useTranslation } from "@lumiere/i18n"
import { useRejectTimesheets, useReviewedTimesheetCommand, useValidateTimesheets } from "@lumiere/query-hooks/hooks/projects"
import { FormModal, type EntityRow, type FormConfig, type FormField } from "@lumiere/ui"
import {
  runSubmissionCommand, SubmissionReviewContent, useSubmissionReviews, type SubmissionReviewData,
} from "../../../components/submission-review"
import {
  correctionTasks, currentTimesheets, reviewedTimesheets, timesheetCorrection, timesheetInputs, type TimesheetAction,
} from "./timesheet-review"

export interface TimesheetSelection {
  scopeKey: string
  action: TimesheetAction
  rows: EntityRow[]
  source: "timesheets" | "timesheet-review"
}

interface Props extends TimesheetSelection {
  organizationId: bigint
  companyId: bigint
  tasks: readonly EntityRow[]
  approvals: readonly EntityRow[]
  currentRows: readonly EntityRow[]
  online: boolean
  onClose: () => void
}

export function TimesheetReviewDialog(props: Props) {
  const { t } = useTranslation()
  const { action, rows, companyId, organizationId, onClose } = props
  const queries = useSubmissionReviews(rows.map(row => ({
    kind: "timesheet", subjectId: row.id, companyId, organizationId,
  })))
  const failed = queries.some(query => query.isError)
  const reviews = queries.flatMap(query => query.data ? [query.data] : [])
  const loading = reviews.length !== rows.length && queries.some(query => query.isLoading)
  const lines = reviewedTimesheets(action, rows, reviews, props)
  const missingComparison = action !== "resubmit" && reviews.some(review =>
    review.resubmitted && (review.lines.length !== 1 || review.lines[0]?.recordId !== review.subjectId),
  )
  if (failed || !lines || missingComparison) {
    return <FormModal open onOpenChange={open => !open && onClose()} draft={false}
      config={{ id: "timesheet-review", title: t(`projects.timesheets.${action}`), sections: [] }}
      initialState={loading && !failed ? { status: "loading" } : {
        status: "error", message: t(failed || action === "resubmit" ? "common.submissionReview.unavailable" : "projects.timesheets.stale"),
      }} />
  }
  return <ReviewForm {...props} reviews={reviews} busy={queries.some(query => query.isFetching)} />
}

// Mount only when every selected entry has an authorized review. Keep those
// exact versions pinned even if a background invalidation replaces the cache.
function ReviewForm(props: Props & { reviews: SubmissionReviewData[]; busy: boolean }) {
  const { t } = useTranslation()
  const { action, rows, companyId, organizationId, onClose, online, busy } = props
  const [reviews] = useState(props.reviews)
  const stale = !currentTimesheets(action, rows, props.currentRows, props) || reviews.some((review, index) =>
    review.revision !== props.reviews[index]?.revision || review.rejectionId !== props.reviews[index]?.rejectionId,
  )
  const validate = useValidateTimesheets(organizationId)
  const reject = useRejectTimesheets(organizationId)
  const guarded = useReviewedTimesheetCommand(organizationId)
  const correction = action === "resubmit"
  const first = rows[0]!
  const original = timesheetInputs(first)
  const tasks = correctionTasks(props.tasks, first, props)
  const rejection = correction && props.approvals.find(row =>
    String(row.id) === reviews[0]?.rejectionId &&
    parseStrictU64(getRowField(row, "timesheetId")) === parseStrictU64(first.id) &&
    row.decision === "rejected",
  )
  const title = t(`projects.timesheets.${action}`)
  const fields: FormField[] = []
  if (correction) {
    fields.push({
      id: "unitAmount", name: "unitAmount", type: "number", label: t("projects.timesheets.columns.unitAmount"),
      required: true, defaultValue: original.unitAmount, width: "full",
    })
    if (original.date) fields.push({
      id: "date", name: "date", type: "date", label: t("projects.timesheets.columns.date"),
      defaultValue: original.date, required: true, width: "full", timeZone: "UTC",
    })
    if (tasks.length || original.taskId) fields.push({
      id: "taskId", name: "taskId", type: "select", label: t("projects.timesheets.columns.taskId"),
      defaultValue: "keep", width: "full",
      options: [
        { value: "keep", label: t("projects.timesheets.unchangedTask") },
        { value: "clear", label: t("projects.timesheets.clearTask") },
        ...tasks,
      ],
    })
  } else if (action === "reject") {
    fields.push({ id: "reason", name: "reason", type: "textarea", label: t("projects.timesheets.reason"), required: true, width: "full" })
  }
  const config: FormConfig = {
    id: correction ? "projects-resubmit-timesheet" : `projects-${action}-timesheets`,
    title, submitLabel: title,
    description: correction ? t("projects.timesheets.resubmitHelp") : undefined,
    sections: fields.length ? [{ id: "decision", fields }] : [],
  }

  return <FormModal
    open config={config} draft={false} onOpenChange={open => !open && onClose()}
    submissionDisabled={busy || stale || !online}
    submitError={stale ? t("projects.timesheets.stale") : null}
    submitSuccessMessage={t(correction ? "projects.timesheets.resubmitted" : action === "validate" ? "projects.timesheets.validated" : "projects.timesheets.rejected")}
    renderPreview={() => <div className="space-y-4">
      {rows.map((row, index) => {
        const { unitAmount, taskId, date } = timesheetInputs(row)
        const task = tasks.find(item => item.value === taskId)
        const summary = [
          date,
          taskId && (task?.label ?? "#" + taskId),
          unitAmount != null && `${t("projects.timesheets.columns.unitAmount")} ${unitAmount}`,
        ].filter(Boolean).join(" · ")
        return <section key={String(row.id)} className="min-w-0 space-y-2 break-words text-sm">
          <h3 className="font-semibold">{t("projects.timesheets.entry", { id: String(row.id) })}{typeof row.name === "string" && ` · ${row.name}`}</h3>
          {summary && <p className="text-muted-foreground">{summary}</p>}
          {rejection && typeof rejection.reason === "string" && <p>{t("projects.timesheets.previousReason")} · {rejection.reason}</p>}
          {!correction && <SubmissionReviewContent data={reviews[index]} />}
        </section>
      })}
    </div>}
    onSubmit={async values => {
      const lines = reviewedTimesheets(action, rows, reviews, props)
      if (!lines || stale || busy || !online) throw new Error(t("projects.timesheets.stale"))
      const timesheetIds = lines.map(line => line.subjectId)
      if (correction) {
        const payload = timesheetCorrection(reviews[0]!, values, first, tasks)
        if (!payload) throw new Error(t("projects.timesheets.resubmitHelp"))
        await guarded.mutateAsync({
          companyId, timesheetIds, status: "draft",
          submit: () => runSubmissionCommand({ command: "resubmit_timesheet", organizationId, companyId, payload }),
        })
        return
      }
      const reason = String(values.reason ?? "").trim()
      if (action === "reject" && !reason) throw new Error(t("projects.timesheets.reason"))
      if (reviews.some(review => review.resubmitted)) {
        await guarded.mutateAsync({
          companyId, timesheetIds, status: action === "reject" ? "rejected" : "validated",
          submit: () => runSubmissionCommand({
            command: "decide_timesheet_submissions", organizationId, companyId,
            payload: { decision: action, lines, ...(action === "reject" && { reason }) },
          }),
        })
      } else if (action === "reject") {
        await reject.mutateAsync({ companyId, timesheetIds, reason })
      } else {
        await validate.mutateAsync({ companyId, timesheetIds })
      }
    }}
  />
}
