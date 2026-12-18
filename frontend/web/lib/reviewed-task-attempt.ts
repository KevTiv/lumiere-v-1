import { OperationRequestError } from "@lumiere/api-client"
import { recheckHumanTaskCommandEffect } from "@lumiere/query-hooks/hooks/approvals"
import {
  humanTaskClaimExpectation, humanTaskDecisionExpectation, newHumanTaskAttempt,
  type HumanTaskCommandAttempt,
} from "@lumiere/query-hooks/hooks/human-task-command"
import type { ApprovalSource } from "@lumiere/query-hooks/hooks/approval-controls"
import type { WorkBoardScope } from "@lumiere/query-hooks/hooks/work-board-model"
import { z } from "zod"
import type { ModuleAction, ModuleReview } from "./reviewed-module-actions"

type Context = {
  scope: WorkBoardScope
  id: bigint
  action: ModuleAction
  conversationKey?: string | null
  permitted: () => boolean
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">
}
type TaskProof = { attempt: HumanTaskCommandAttempt; reviewedSource: ApprovalSource }

const positive = z.number().int().positive().safe()
const saved = z.object({
  conversationKey: z.string().min(1),
  taskId: positive,
  revision: positive,
  instanceRevision: positive,
  decision: z.enum(["Approve", "Reject", "Complete"]).nullable(),
  reviewedSource: z.object({
    id: z.string().regex(/^[1-9]\d{0,19}$/),
    instanceId: z.string().regex(/^[1-9]\d{0,19}$/),
    model: z.string().min(1),
    revisionHash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
  }),
  attempt: z.object({ idempotencyKey: z.string().min(1), correlationId: z.string().min(1) }),
})

function receiptKey({ action, scope, id, conversationKey, permitted }: Context) {
  if (!permitted() || !conversationKey || action.resource !== "workflow-human-tasks") {
    throw new Error("Reopen the workflow task in an authorized conversation.")
  }
  return JSON.stringify(["reviewed-workflow", scope.actorIdentity, scope.organizationId, scope.companyId, String(id)])
}

const submitted = new WeakSet<ModuleReview>()

/** Save only the direct actor's command identity and immutable source binding. No titles or comments. */
export async function submitTaskOnce(
  context: Context,
  review: ModuleReview,
  dispatch: (proof: TaskProof) => Promise<void>,
) {
  const { action, storage, id, scope, conversationKey, permitted } = context
  const key = receiptKey(context)
  if (review.action !== action || review.id !== id || !review.task ||
      JSON.stringify(review.scope) !== JSON.stringify(scope) || submitted.has(review) || storage.getItem(key) !== null) {
    throw new Error("Review this task again to check the original receipt.")
  }
  const proof = {
    attempt: newHumanTaskAttempt(action.decision ? "decision" : "claim"),
    reviewedSource: review.task.source,
  }
  const raw = JSON.stringify(saved.parse({
    ...proof, conversationKey, taskId: Number(id), decision: action.decision ?? null,
    revision: review.task.revision, instanceRevision: review.task.instanceRevision,
  }))
  storage.setItem(key, raw)
  submitted.add(review)
  try {
    await dispatch(proof)
  } catch (cause) {
    if (cause instanceof OperationRequestError && cause.retry !== "reconcile") {
      if (storage.getItem(key) === raw) storage.removeItem(key)
      throw cause
    }
    throw new Error("The workflow outcome is unconfirmed. Review this task to check its receipt without resending.", { cause })
  }
  if (!permitted() || storage.getItem(key) !== raw) throw new Error("The workflow review changed. Check the original receipt.")
  storage.removeItem(key)
}

/** A reconnect or lost response can only look up this attempt, never dispatch it again. */
export async function recoverTaskReceipt(context: Context, check = recheckHumanTaskCommandEffect) {
  const { action, storage, id, scope, conversationKey, permitted } = context
  const key = receiptKey(context)
  const raw = storage.getItem(key)
  if (raw === null) return false
  const prior = saved.parse(JSON.parse(raw))
  if (prior.conversationKey !== conversationKey || String(prior.taskId) !== String(id) ||
      prior.decision !== (action.decision ?? null)) {
    throw new Error("Review the original action in its original conversation to check the receipt.")
  }
  const input = {
    companyId: scope.companyId, taskId: prior.taskId,
    attempt: prior.attempt, reviewedSource: prior.reviewedSource,
  }
  const expected = prior.decision
    ? await humanTaskDecisionExpectation(scope, {
      ...input, expectedTaskRevision: prior.revision, expectedInstanceRevision: prior.instanceRevision,
      decision: { tag: prior.decision },
    })
    : await humanTaskClaimExpectation(scope, { ...input, expectedRevision: prior.revision })
  if (!permitted()) throw new Error("Your workflow access changed.")
  const { effect } = await check(scope, expected)
  if (!permitted() || effect?.resource !== "workflow-human-tasks" || effect.id !== String(id) ||
      storage.getItem(key) !== raw) {
    throw new Error("The original workflow outcome is still unconfirmed. No command was resent.")
  }
  storage.removeItem(key)
  return true
}
