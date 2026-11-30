import { personIdentity } from "../../../lib/authorized-people"
import type { ChatImportTask } from "../../../lib/chat-import-task"
import { importTaskHref, pendingImportReviews } from "../../../lib/import-task-navigation"
import type { SavedImportScope } from "../../../lib/use-saved-import-task"

type ImportTask = Pick<ChatImportTask, "companyId" | "requestId" | "status" | "handoff" | "files" | "reviews">

export function assignedImportReviews(tasks: readonly ImportTask[], scope: SavedImportScope) {
  const identity = personIdentity(scope.identity)
  if (!identity) return []

  const seen = new Set<string>()
  return tasks.flatMap(task => {
    if (task.companyId !== String(scope.companyId) || seen.has(task.requestId)) return []
    seen.add(task.requestId)
    if (task.status !== "needs_review" || task.handoff?.canManage !== false
      || !task.handoff.canReview || personIdentity(task.handoff.recipient) !== identity) return []

    const [review] = pendingImportReviews(task.reviews)
    if (!review) return []
    return [{
      id: task.requestId,
      title: review.title,
      fileName: task.files[0]?.fileName,
      fileCount: task.files.length,
      pending: review.pending,
      href: importTaskHref({
        taskId: task.requestId,
        companyId: scope.companyId,
        view: "decisions",
        reviewId: review.id,
        reviewFilter: "needs_review",
      }),
    }]
  })
}
