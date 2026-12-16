import {
  humanTaskAssignment,
  humanTaskDecision,
  humanTaskStatus,
  type HumanTaskAssignmentId,
  type HumanTaskDecisionId,
  type HumanTaskStatusId,
} from "@lumiere/erp-shared/state-registry"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

import { AmbiguousOperationEffectError, type CanonicalRecordRef } from "./operation-effect"

type HumanTaskTag = HumanTaskStatusId | HumanTaskDecisionId | HumanTaskAssignmentId

type Tagged =
  | string
  | Readonly<{ tag?: string } & Partial<Record<HumanTaskTag, readonly unknown[]>>>
  | null
  | undefined

export type HumanTaskEffectProjection = {
  readonly id?: unknown
  readonly organizationId?: unknown
  readonly organization_id?: unknown
  readonly status?: Tagged
  readonly decision?: Tagged
  readonly assignment?: Tagged
  readonly revision?: unknown
  readonly claimedBy?: unknown
  readonly claimed_by?: unknown
  readonly decidedBy?: unknown
  readonly decided_by?: unknown
}

function exactTask(
  rows: readonly HumanTaskEffectProjection[],
  organizationId: bigint,
  taskId: bigint,
): HumanTaskEffectProjection | null {
  const matches = rows.filter((row) => parseStrictU64(row.id) === taskId)
  if (matches.length > 1) {
    throw new AmbiguousOperationEffectError(`Expected one human task, found ${matches.length}`)
  }
  const row = matches[0]
  if (!row || parseStrictU64(row.organizationId ?? row.organization_id) !== organizationId) return null
  return row
}

// The reducer records precisely one revision per claim, vote or decision.
// A later vote, a repeated read of the previous revision or an unsafe JS
// integer cannot certify the original operation.
function isNextRevision(value: unknown, expected: number): boolean {
  return Number.isSafeInteger(expected) && expected >= 0 && parseStrictU64(value) === BigInt(expected) + 1n
}

const ref = (taskId: bigint): CanonicalRecordRef => ({
  resource: "workflow-human-tasks",
  id: taskId.toString(),
})

/**
 * COV-21: a claim is proven when the exact task reads back Claimed, with a
 * claimant, at exactly the next revision.
 */
export function resolveHumanTaskClaimEffect(
  rows: readonly HumanTaskEffectProjection[],
  organizationId: bigint,
  taskId: bigint,
  expectedRevision: number,
): CanonicalRecordRef | null {
  const row = exactTask(rows, organizationId, taskId)
  if (!row) return null
  if (humanTaskStatus.id(row.status) !== "Claimed" || (row.claimedBy ?? row.claimed_by ?? null) == null) return null
  return isNextRevision(row.revision, expectedRevision) ? ref(taskId) : null
}

const TERMINAL_STATUS: Record<HumanTaskDecisionId, HumanTaskStatusId> = {
  Approve: "Approved",
  Reject: "Rejected",
  Complete: "Completed",
}

/**
 * COV-21: a decision is proven when the exact task reads back terminal with the
 * requested decision and a decider. An all-candidates task that recorded this
 * vote without reaching quorum stays open but advances its revision.
 */
export function resolveHumanTaskDecisionEffect(
  rows: readonly HumanTaskEffectProjection[],
  organizationId: bigint,
  taskId: bigint,
  decision: HumanTaskDecisionId,
  expectedTaskRevision: number,
): CanonicalRecordRef | null {
  const row = exactTask(rows, organizationId, taskId)
  if (!row || !isNextRevision(row.revision, expectedTaskRevision)) return null
  const status = humanTaskStatus.id(row.status)
  const decided =
    humanTaskDecision.id(row.decision) === decision &&
    status === TERMINAL_STATUS[decision] &&
    (row.decidedBy ?? row.decided_by ?? null) != null
  if (decided) return ref(taskId)
  const partialVote =
    humanTaskAssignment.id(row.assignment) === "AllCandidates" &&
    decision !== "Reject" &&
    (status === "Open" || status === "Claimed")
  return partialVote ? ref(taskId) : null
}
