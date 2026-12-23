import { z } from "zod"
import type { ChangeSet } from "../offline-change-set"
import { canStage, type Changeset, type Group } from "./model"

// Store references only. The saved task owns the diff and its authority.
// A scope digest binds the viewer, company, organization, grants and batches
// without writing their raw identifiers or a copy of the workbook to storage.
type Producer = "manual_review" | "workflow_review"
type Envelope = Pick<
  ChangeSet<Producer>,
  | "deviceId"
  | "idempotencyKey"
  | "createdAt"
  | "opType"
  | "targetId"
  | "baseRevision"
  | "requestReview"
  | "payload"
>
const nonce = z.string().uuid()
const hash = z.string().regex(/^[0-9a-f]{64}$/)
const maxGroups = 2000
const maxAge = 8 * 60 * 60 * 1000
const draft = z
  .object({
    version: z.literal(1),
    scope: z.string().regex(/^changeset:[0-9a-f]{64}$/),
    deviceId: nonce,
    idempotencyKey: nonce,
    createdAt: z.string().datetime(),
    opType: z.enum(["manual_review", "workflow_review"]),
    targetId: z.string().regex(/^[0-9a-f]{32}$/),
    baseRevision: hash,
    reviewVersion: z.number().int().safe().nonnegative(),
    requestReview: z.literal(true),
    payload: z.string().max(140_000),
  })
  .strict()
const members = z.array(hash).min(1).max(maxGroups)

function available(data: Changeset) {
  const review = data.review
  if (!review || review.status !== "draft" || !data.organizationId) return []
  const omitted = new Set([...review.staged, ...review.excluded])
  return data.groups.filter(
    (g) =>
      !omitted.has(g.id) &&
      !g.dependencies?.some((id) => omitted.has(id)) &&
      g.blocker !== "already_verified" &&
      (canStage(g) || g.kind === "held" || g.kind === "conflict"),
  )
}

function rule(group: Group) {
  const measure = (field: "unit" | "currency") =>
    group.changes.find((change) => change.field === field)?.after
  return JSON.stringify([
    group.adapter,
    group.kind,
    group.reason,
    group.blocker,
    [...group.holds].sort(),
    measure("unit"),
    measure("currency"),
    [...new Set(group.sources.map((s) => s.batchId))].sort(),
  ])
}

// The workflow is a fixed selection rule on this authorized snapshot. It
// cannot supply arbitrary fields or transfer a decision between groups.
export function proposalGroups(
  data: Changeset,
  current?: string,
  producer: Producer = "manual_review",
) {
  const rows = available(data)
  const selected = rows.find((g) => g.id === current)
  if (!selected) return []
  if (producer === "manual_review") return [selected]
  const criteria = rule(selected)
  const related = rows.filter((group) => group.id !== selected.id && rule(group) === criteria)
  return related.length && related.length < maxGroups ? [selected, ...related] : []
}

export function prepareProposal(
  data: Changeset,
  scope: string,
  deviceId: string,
  current: string,
  opType: Producer,
) {
  const rows = proposalGroups(data, current, opType)
  if (!rows.length || !data.review) return
  const projected = {
    opType,
    targetId: data.taskId,
    baseRevision: data.revision,
    requestReview: true,
    deviceId,
    idempotencyKey: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    payload: JSON.stringify(rows.map((g) => g.id)),
  } satisfies Envelope
  const parsed = draft.safeParse({
    ...projected,
    version: 1,
    scope,
    reviewVersion: data.review.version,
  })
  if (parsed.success) return JSON.stringify(parsed.data)
}

// Re-resolve every member on a live saved comparison, including the complete
// workflow membership. Never dispatch, stage, or replay the offline intent.
export function restoreProposal(
  data: Changeset,
  scope: string,
  deviceId: string,
  raw: string,
): Group[] | undefined {
  if (raw.length > 150_000) return
  try {
    const saved = draft.parse(JSON.parse(raw))
    const age = Date.now() - Date.parse(saved.createdAt)
    if (
      !Number.isFinite(age) ||
      age < 0 ||
      age > maxAge ||
      saved.scope !== scope ||
      saved.deviceId !== deviceId ||
      saved.targetId !== data.taskId ||
      saved.baseRevision !== data.revision ||
      saved.reviewVersion !== data.review?.version
    )
      return
    const ids = members.parse(JSON.parse(saved.payload))
    if (new Set(ids).size !== ids.length) return
    const rows = proposalGroups(data, ids[0], saved.opType)
    if (rows.length === ids.length && rows.every((g, i) => g.id === ids[i])) return rows
  } catch {
    // Invalid local state can never create a new command.
    return
  }
}
