import { parseScopedSavedImportTask, type ChatImportTask } from "./chat-import-task"
import { openChangesetQuestions, readChangeset, type Changeset, type Group, type PreviewScope } from "./changeset-review/model"
import { importTaskHref, pendingImportReviews } from "./import-task-navigation"

export type ImportReviewBriefScope = Pick<PreviewScope, "identity" | "organizationId" | "companyId">

const groupLimit = 6
const briefQuestion = /^(?:(?:what (?:should|do) i review next)|(?:show (?:me )?(?:the )?(?:next|remaining|unresolved) (?:import )?(?:review groups?|decisions?)))(?: (?:for|in|on) (?:(?:this|the|my) )?(?:saved )?import(?: task| review)?)?[.!?]*$/i

/** Match only an explicit read request; never resolve an unspecified task by recency. */
export function isImportReviewBriefQuestion(text: string, hasTask: boolean) {
  const question = text.trim()
  return briefQuestion.test(question) && (hasTask || /\bimport\b/i.test(question))
}

type BriefItem = { href: string; rowCount: number }
type ComparisonQuestion = BriefItem & Pick<Group, "id" | "record" | "adapter" | "reason" | "holds" | "blocker">
type SourceQueue = BriefItem & { id: string; title: string; reason: "source_review_required" }
type Section<T> = { groups: T[]; groupCount: number; rowCount: number }

export type ImportReviewBrief =
  | { kind: "denied" }
  | { kind: "unavailable" }
  | { kind: "not_prepared"; status: ChatImportTask["status"]; href: string }
  | {
      kind: "ready"
      coverageComplete?: boolean
      href: string
      sourceRows: number
      pending: Section<SourceQueue>
      comparison: Section<ComparisonQuestion> | "unavailable"
    }

function sourceQueues(task: ChatImportTask, companyId: number): Section<SourceQueue> {
  const pending = pendingImportReviews(task.reviews)
  return {
    groupCount: pending.length,
    rowCount: pending.reduce((total, { pending }) => total + pending, 0),
    groups: pending.slice(0, groupLimit).map(({ id, title, pending }) => ({
      id, title, rowCount: pending, reason: "source_review_required",
      href: importTaskHref({
        taskId: task.requestId, companyId, view: "decisions", reviewId: id, reviewFilter: "needs_review",
      }),
    })),
  }
}

/** Project the exact questions in the review owner's Conflicts tab, not a second issue classifier. */
export function comparisonQuestions(data: Changeset, companyId: number): Section<ComparisonQuestion> {
  const questions = openChangesetQuestions(data.groups, data.review)
  const affected = new Set<string>()
  const groups = questions.map((group) => {
    const sources = new Set(group.sources.map(({ batchId, itemId }) => `${batchId}/${itemId}`))
    for (const id of sources) affected.add(id)
    return { group, rowCount: sources.size }
  })
  return {
    groupCount: groups.length,
    rowCount: affected.size,
    groups: groups.slice(0, groupLimit).map(({ group, rowCount }) => ({
      id: group.id, record: group.record, adapter: group.adapter,
      reason: group.reason, holds: group.holds, blocker: group.blocker, rowCount,
      href: importTaskHref({
        taskId: data.taskId,
        companyId,
        view: "decisions",
        changesetFocus: { groupId: group.id, revision: data.revision },
      }),
    })),
  }
}

/** Authorize the exact saved task, then use the same read as Decisions. No decisions or model calls. */
export async function readImportReviewBrief(
  fetcher: typeof fetch,
  scope: ImportReviewBriefScope,
  taskId: string,
  signal: AbortSignal,
): Promise<ImportReviewBrief> {
  if (!scope.identity || !Number.isSafeInteger(scope.organizationId) || scope.organizationId < 1 ||
      !Number.isSafeInteger(scope.companyId) || scope.companyId < 1 || !/^[a-f0-9]{32}$/.test(taskId))
    return { kind: "unavailable" }

  const response = await fetcher(`/api/import-tasks/${taskId}?companyId=${scope.companyId}`, {
    method: "GET", cache: "no-store", signal,
  })
  if (response.status === 401 || response.status === 403 || response.status === 404)
    return { kind: "denied" }
  if (!response.ok) return { kind: "unavailable" }
  const task = parseScopedSavedImportTask(await response.json(), scope, taskId)
  if (!task.handoff?.canReview) return { kind: "denied" }
  if (task.status !== "needs_review" || task.decision.selectedOptionId !== "prepare_import" || !task.reviews.length)
    return {
      kind: "not_prepared", status: task.status,
      href: importTaskHref({ taskId, companyId: scope.companyId, view: "sources" }),
    }

  const reviewIds = task.reviews.map(({ id }) => id)
  if (new Set(reviewIds).size !== reviewIds.length ||
    task.reviews.some(({ total, pending, confirmed, excluded }) => total !== pending + confirmed + excluded))
    return { kind: "unavailable" }

  // The comparison excludes excluded rows; it cannot have evidence without any active rows.
  const preview = task.reviews.some(({ pending, confirmed }) => pending + confirmed > 0)
    ? await readChangeset(fetcher, { ...scope, taskId, reviewIds, grantRevision: task.handoff.revision }, signal)
    : undefined
  if (preview === "denied" ||
      (preview && preview !== "unavailable" && preview.organizationId !== String(scope.organizationId)))
    return { kind: "denied" }
  return {
    kind: "ready",
    href: importTaskHref({ taskId, companyId: scope.companyId, view: "decisions" }),
    coverageComplete: task.coverage?.complete,
    sourceRows: task.reviews.reduce((total, batch) => total + batch.total, 0),
    pending: sourceQueues(task, scope.companyId),
    comparison: preview === "unavailable" ? preview :
      preview ? comparisonQuestions(preview, scope.companyId) : { groups: [], groupCount: 0, rowCount: 0 },
  }
}
