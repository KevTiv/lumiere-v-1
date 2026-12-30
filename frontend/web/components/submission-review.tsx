"use client"

import { useQueries, useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { parseRecordId } from "@lumiere/erp-shared/u64"
import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch } from "../lib/api-fetch"

interface Scope {
  organizationId: unknown
  companyId: unknown
}

interface ReviewRequest extends Scope {
  kind: "timesheet" | "leave" | "expense"
  subjectId: unknown
}

type FieldValue = string | number | null | string[]
interface SubmissionLine {
  recordId: string
  previousContainerId: string
  submittedAt: string
  previousSubmittedAt: string
  reopened: boolean
  reason?: string | null
  fields: Array<{ field: string; before: FieldValue; after: FieldValue }>
}

export interface SubmissionReviewData {
  organizationId: string
  companyId: string
  kind: ReviewRequest["kind"]
  subjectId: string
  state: string
  revision: string | null
  rejectionId: string | null
  canCorrect: boolean
  resubmitted: boolean
  lines: SubmissionLine[]
}

function id(value: unknown) {
  return parseRecordId(value)?.toString() ?? ""
}

export async function fetchSubmissionReview(request: ReviewRequest, signal?: AbortSignal): Promise<SubmissionReviewData> {
  const scope = {
    kind: request.kind, organizationId: id(request.organizationId),
    companyId: id(request.companyId), subjectId: id(request.subjectId),
  }
  if (Object.values(scope).includes("")) throw new Error("Missing submission scope")
  const response = await apiFetch(`/api/submissions?${new URLSearchParams(scope)}`, { cache: "no-store", signal })
  if (!response.ok) throw new Error("Submission review unavailable")
  const data: SubmissionReviewData = await response.json()
  if (data?.kind !== scope.kind || data.organizationId !== scope.organizationId || data.companyId !== scope.companyId
    || data.subjectId !== scope.subjectId || !Array.isArray(data.lines) || typeof data.state !== "string"
    || !(data.revision === null || (data.revision && id(data.revision) === data.revision))) {
    throw new Error("Invalid submission review")
  }
  return data
}

export async function runSubmissionCommand({ command, organizationId, companyId, payload }: Scope & {
  command: "resubmit_leave" | "decide_leave_submission" | "resubmit_timesheet" | "decide_timesheet_submissions"
  payload: object
}): Promise<void> {
  const response = await apiFetch("/api/submissions", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ command, organizationId: id(organizationId), companyId: id(companyId), payload }),
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.error === "string" ? body.error : "Submission changed or unavailable")
  }
}

function useReviewOptions(enabled: boolean) {
  const session = useErpSession()
  const { currentUser, permissionsReady, roles, policies } = useRBAC()
  const ready = enabled && session.activeCompanyReady && permissionsReady && !!session.identity && currentUser?.id === session.identity
  const access = JSON.stringify([session.identity, roles, policies])
  return (request: ReviewRequest) => {
    const org = id(request.organizationId)
    const company = id(request.companyId)
    const subject = id(request.subjectId)
    const scoped = ready && !!subject && !!org && !!company && org === id(session.organizationId) && company === id(session.activeCompanyId)
    return {
      queryKey: ["submission-review", org, company, access, request.kind, subject, scoped],
      queryFn: ({ signal }: { signal: AbortSignal }) => fetchSubmissionReview(request, signal),
      enabled: scoped, retry: false, gcTime: 0, staleTime: 0,
      refetchOnWindowFocus: false, refetchOnReconnect: false,
    }
  }
}

export function useSubmissionReview(request: ReviewRequest, enabled = true) {
  const options = useReviewOptions(enabled)
  return useQuery(options(request))
}

export function useSubmissionReviews(requests: readonly ReviewRequest[], enabled = true) {
  const options = useReviewOptions(enabled)
  return useQueries({ queries: requests.map(options) })
}

function timestamp(micros: string, locale: string, time = false) {
  if (!/^-?\d+$/.test(micros)) return "—"
  const date = new Date(Number(BigInt(micros) / 1000n))
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(locale, {
    dateStyle: "medium", ...(time ? { timeStyle: "short", timeZone: undefined } : { timeZone: "UTC" }),
  })
}

export function SubmissionReviewContent({ data }: { data?: SubmissionReviewData | null }) {
  const { t, i18n } = useTranslation()
  if (!data?.resubmitted || !data.lines.length) return null
  function display(field: string, value: FieldValue): string | null {
    if (value === null) return null
    if (Array.isArray(value)) return value.map(value => "#" + value).join(", ") || null
    if (typeof value === "number") return value.toLocaleString(i18n.language, { maximumSignificantDigits: 17 })
    if (["date", "date_from", "date_to"].includes(field)) return timestamp(value, i18n.language)
    if (field.endsWith("_id")) return "#" + value
    return t(`common.submissionReview.${value}`, { defaultValue: value })
  }
  return <section className="min-w-0 space-y-3 rounded-(--panel-radius) border border-divider p-(--panel-padding)" data-testid="submission-review">
    <h3 className="text-sm font-semibold">{t("common.submissionReview.title")}</h3>
    {data.lines.map(line => <div key={line.recordId} className="space-y-2 text-sm">
      {data.kind === "expense" && <p className="font-medium">{t("common.submissionReview.expense", { id: line.recordId, report: line.previousContainerId })}</p>}
      {line.reason && <p className="break-words">{t("projects.timesheets.previousReason")} · {line.reason}</p>}
      {line.reopened && <p>{t("common.submissionReview.reopened")}</p>}
      {line.fields.length === 0 ? <p className="text-muted-foreground">{t("common.submissionReview.unchanged")}</p> :
        <HistoryFieldDiff
          beforeLabel={t("common.submissionReview.before", { date: timestamp(line.previousSubmittedAt, i18n.language, true) })}
          afterLabel={t("common.submissionReview.after", { date: timestamp(line.submittedAt, i18n.language, true) })}
          fields={line.fields.map(({ field, before, after }) => ({
            id: field, label: t(`common.submissionReview.${field === "unit_amount" && data.kind === "timesheet" ? "hours" : field}`),
            before: { kind: "value", value: display(field, before) },
            after: { kind: "value", value: display(field, after) },
          }))}
        />}
    </div>)}
  </section>
}

export function SubmissionReview(request: ReviewRequest) {
  const query = useSubmissionReview(request)
  const { t } = useTranslation()
  if (query.isError) return <p role="alert" className="text-sm text-destructive">{t("common.submissionReview.unavailable")}</p>
  if (query.isLoading) return <p role="status">{t("common.loading")}</p>
  return <SubmissionReviewContent data={query.data} />
}
