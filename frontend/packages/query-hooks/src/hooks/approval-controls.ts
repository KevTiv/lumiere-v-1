import { parseRecordId } from "@lumiere/erp-shared/u64"
import type { HumanTaskRow } from "./approvals"
import { humanTaskStatus } from "@lumiere/erp-shared/state-registry"
export type ApprovalControlRow = {
  id: number | string
  companyId?: number
  company_id?: number
  revision?: number
  instanceRevision?: number
  instance_revision?: number
  status?: unknown
  assignment?: string | { tag?: string }
  actingForOptions?: Array<{ identityHex: string; label: string }>
  directlyEligible?: boolean
}

export type ApprovalSelection = {
  requestId: number
  companyId: number
  expectedTaskRevision: number
  expectedInstanceRevision: number
  actingFor?: string | null
}

export type ApprovalResubmissionSelection = Omit<ApprovalSelection, "actingFor"> & {
  expectedSubjectRevisionHash: string
}

type ApprovalResubmissionRow = ApprovalControlRow & {
  subjectRevisionHash?: string
  subject_revision_hash?: string
}

function positiveInteger(value: unknown, label: string): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`${label} is unavailable`)
  return number
}

export type ApprovalActorOption = { identityHex: string; label: string }

/** Accept canonical string, tagged SDK, and single-variant HTTP SQL enums. */
export function approvalTaskStatus(row: { status?: unknown }) {
  return humanTaskStatus.id(row.status)
}

function normalizedDelegates(row: ApprovalControlRow): ApprovalActorOption[] {
  const seen = new Set<string>()
  return (row.actingForOptions ?? []).flatMap((option) => {
    const identityHex = option.identityHex.trim().replace(/^0x/i, "").toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(identityHex) || seen.has(identityHex)) return []
    seen.add(identityHex)
    return [{ identityHex, label: option.label.trim() || identityHex }]
  })
}

export function approvalActorOptions(row: ApprovalControlRow): ApprovalActorOption[] {
  return normalizedDelegates(row)
}

/** Resolve a usable principal. Empty string means the current user; null means selection is required. */
export function resolveApprovalActor(row: ApprovalControlRow, requested?: string | null): string | null {
  const delegates = normalizedDelegates(row)
  if (requested != null) {
    const normalized = requested.trim().replace(/^0x/i, "").toLowerCase()
    if (normalized === "") return row.directlyEligible === true ? "" : null
    return delegates.some((option) => option.identityHex === normalized) ? normalized : null
  }
  if (row.directlyEligible === true) return ""
  return delegates.length === 1 ? delegates[0]!.identityHex : null
}

/** Preserve the revisions the operator reviewed; never silently approve a newer task. */
export function approvalSelection(row: ApprovalControlRow, operatingCompanyId: number, actingFor?: string | null): ApprovalSelection {
  const companyId = positiveInteger(row.companyId ?? row.company_id, "Approval company")
  if (companyId !== operatingCompanyId) throw new Error("Approval belongs to another company")
  const status = approvalTaskStatus(row)
  if (status !== "Open" && status !== "Claimed") throw new Error("Approval is no longer pending")
  const actor = resolveApprovalActor(row, actingFor)
  if (actor == null) throw new Error("Select an eligible approval principal")
  const principal = actor || null
  return {
    requestId: positiveInteger(row.id, "Approval task"),
    companyId,
    expectedTaskRevision: positiveInteger(row.revision, "Approval revision"),
    expectedInstanceRevision: positiveInteger(row.instanceRevision ?? row.instance_revision, "Workflow revision"),
    actingFor: principal,
  }
}

export function requireUnchangedApproval(selection: ApprovalSelection, current: ApprovalControlRow): void {
  const now = approvalSelection(current, selection.companyId, selection.actingFor)
  if (now.requestId !== selection.requestId || now.expectedTaskRevision !== selection.expectedTaskRevision ||
    now.expectedInstanceRevision !== selection.expectedInstanceRevision ||
    now.actingFor !== selection.actingFor) {
    throw new Error("Approval changed since it was reviewed; refresh the task")
  }
}

/** Recovery creates a new attempt from the cancelled revision the operator reviewed. */
export function approvalResubmissionSelection(
  row: ApprovalResubmissionRow,
  operatingCompanyId: number,
): ApprovalResubmissionSelection {
  const companyId = positiveInteger(row.companyId ?? row.company_id, "Approval company")
  if (companyId !== operatingCompanyId) throw new Error("Approval belongs to another company")
  if (approvalTaskStatus(row) !== "Cancelled") throw new Error("Only cancelled approvals can be resubmitted")
  const hash = row.subjectRevisionHash ?? row.subject_revision_hash
  if (typeof hash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(hash)) {
    throw new Error("Approval source revision is unavailable")
  }
  return {
    requestId: positiveInteger(row.id, "Approval task"),
    companyId,
    expectedTaskRevision: positiveInteger(row.revision, "Approval revision"),
    expectedInstanceRevision: positiveInteger(row.instanceRevision ?? row.instance_revision, "Workflow revision"),
    expectedSubjectRevisionHash: hash,
  }
}

export function requireUnchangedApprovalResubmission(
  selection: ApprovalResubmissionSelection,
  current: ApprovalResubmissionRow,
): void {
  const now = approvalResubmissionSelection(current, selection.companyId)
  if (now.requestId !== selection.requestId || now.expectedTaskRevision !== selection.expectedTaskRevision ||
    now.expectedInstanceRevision !== selection.expectedInstanceRevision ||
    now.expectedSubjectRevisionHash !== selection.expectedSubjectRevisionHash) {
    throw new Error("Approval changed since it was reviewed; refresh the task")
  }
}

/** Identity aliases from the board, inbox and summary must describe the same record. */
export function approvalRecordId(...values: unknown[]): bigint | undefined {
  const present = values.filter(value => value != null)
  const id = parseRecordId(present[0])
  return id && present.every(value => parseRecordId(value) === id) ? id : undefined
}

export function approvalSubject(row: HumanTaskRow) {
  const models = [row.subjectModel, row.subject_model, row.summary?.subjectModel, row.model].filter(value => value != null)
  const model = models[0]
  const id = approvalRecordId(row.subjectId, row.subject_id, row.summary?.subjectId, row.resId, row.res_id)
  if (!id || typeof model !== "string" || !model || models.some(value => value !== model)) return null
  return { model, id: String(id) }
}

export function approvalSource(row: HumanTaskRow) {
  const subject = approvalSubject(row)
  const instance = approvalRecordId(row.workflowInstanceId, row.workflow_instance_id)
  const hash = row.subjectRevisionHash ?? row.subject_revision_hash
  if (!subject || !instance || typeof hash !== "string" || !/^sha256:[0-9a-f]{64}$/.test(hash) ||
      (row.subject_revision_hash != null && row.subject_revision_hash !== hash)) return null
  return { ...subject, instanceId: String(instance), revisionHash: hash }
}

export type ApprovalSource = NonNullable<ReturnType<typeof approvalSource>>
