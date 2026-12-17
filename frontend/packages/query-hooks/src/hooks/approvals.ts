"use client"


import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { encodeIdentity, stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import {
  accountMoveHref,
  accountPaymentHref,
  expenseSheetHref,
  purchaseOrderHref,
  saleOrderHref,
} from "@lumiere/erp-shared/record-links"
import type { WorkflowHumanTaskDecision } from "@lumiere/stdb/types"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useRef } from "react"
import { decodeOperationDispatch, OperationRequestError } from "@lumiere/api-client"

import { apiFetch } from "../http"
import {
  executeOperationWithCanonicalReadback,
  requireResolvedOperationEffect,
  type CanonicalRecordRef,
} from "./operation-effect"
import {
  humanTaskClaimExpectation,
  humanTaskDecisionExpectation,
  humanTaskResubmissionExpectation,
  normalizeHumanTaskResubmissionReason,
  humanTaskCommandReadbackPath,
  newHumanTaskAttempt,
  resolveHumanTaskCommandEffect,
  type HumanTaskCommandAttempt,
  type HumanTaskCommandExpectation,
} from "./human-task-command"
import { parseWorkBoardPage, workBoardQueryKey, type WorkBoardScope } from "./work-board-model"

export { newHumanTaskAttempt } from "./human-task-command"
export type { HumanTaskCommandAttempt } from "./human-task-command"
import {
  resolveHumanTaskClaimEffect,
  resolveHumanTaskDecisionEffect,
  type HumanTaskEffectProjection,
} from "./human-task-effect"

import { approvalTaskStatus, approvalSelection, requireUnchangedApproval, type ApprovalSelection, type ApprovalSource } from "./approval-controls"
import { workflowDelegationMetadata } from "@lumiere/erp-shared/workflow-delegation"

import { responseErrorMessage as parseCallError } from "@lumiere/api-client/response-error"

function newIdempotencyKey(prefix: string): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return `${prefix}-${crypto.randomUUID()}`
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export type HumanTaskRow = {
  id: number | string
  organizationId?: number
  organization_id?: number
  companyId?: number
  company_id?: number
  workflowId?: number
  workflow_id?: number
  workflowVersionId?: number
  workflow_version_id?: number
  workflowInstanceId?: number
  workflow_instance_id?: number
  instanceRevision?: number
  instance_revision?: number
  stepName?: string
  nodeKey?: string
  node_key?: string
  kind?: string | { tag?: string }
  assignment?: string | { tag?: string }
  subjectModel?: string
  subject_model?: string
  subjectId?: number
  subject_id?: number
  paymentPosting?: boolean
  subjectRevisionHash?: string
  subject_revision_hash?: string
  status?: string | { tag?: string }
  revision?: number
  requireCommentOnReject?: boolean
  require_comment_on_reject?: boolean
  requestedBy?: unknown
  requested_by?: unknown
  actingForOptions?: Array<{ identityHex: string; label: string }>
  directlyEligible?: boolean
  claimedBy?: unknown
  claimed_by?: unknown
  decision?: string | { tag?: string } | null
  decisionComment?: string | null
  decision_comment?: string | null
  rejectReason?: string | null
  reject_reason?: string | null
  correlationId?: string
  correlation_id?: string
  summary?: {
    subjectModel?: unknown
    subjectId?: unknown
    nodeKey?: unknown
  }
  guardedAction?: { key?: unknown; schemaVersion?: number } | null
  guarded_action?: { key?: unknown; schemaVersion?: number } | null
  // Legacy aliases used by older panels
  model?: string
  resId?: number
  res_id?: number
  action?: string
  contextJson?: string | null
  context_json?: string | null
}

function taskStatusTag(row: HumanTaskRow): string {
  return approvalTaskStatus(row) ?? ""
}

export function humanTaskInboxQueryKey(organizationId: number, companyId?: number | null) {
  return ["workflow-human-tasks-inbox", String(organizationId), String(companyId ?? "")] as const
}

export async function fetchHumanTaskInboxRows(companyId?: number | null): Promise<HumanTaskRow[]> {
  const scope = companyId != null && companyId > 0 ? `?companyId=${companyId}` : ""
  const r = await apiFetch(`/api/query/workflow-human-tasks-inbox${scope}`)
  if (!r.ok) throw new Error(await parseCallError(r))
  const j = (await r.json()) as { data?: HumanTaskRow[] }
  return j.data ?? []
}

export function useHumanTaskInbox(
  organizationId: number,
  companyId?: number | null,
  enabled = true,
) {
  return useQuery({
    queryKey: humanTaskInboxQueryKey(organizationId, companyId),
    queryFn: async () => {
      const rows = await fetchHumanTaskInboxRows(companyId)
      if (companyId == null || companyId <= 0) return rows
      return rows.filter((row) => {
        const cid = Number(row.companyId ?? row.company_id ?? 0)
        return cid === companyId
      })
    },
    enabled: enabled && organizationId > 0,
    refetchInterval: 30_000,
  })
}

/** @deprecated Prefer useHumanTaskInbox — kept for shell badge compatibility. */
export function useApprovalInbox(organizationId: number, enabled = true) {
  return useHumanTaskInbox(organizationId, null, enabled)
}

export function useApprovalInboxCount(
  organizationId: number,
  companyId: number | null,
  enabled = true,
) {
  const scoped = enabled && companyId != null && companyId > 0
  const query = useHumanTaskInbox(organizationId, companyId, scoped)
  const open = (scoped && query.isSuccess ? query.data : []).filter((row) => {
    const status = taskStatusTag(row)
    return status === "Open" || status === "Claimed"
  })
  return {
    ...query,
    count: open.length,
  }
}

function invalidateHumanTaskQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: number,
) {
  void qc.invalidateQueries({ queryKey: ["workflow-human-tasks-inbox"] })
  void qc.invalidateQueries({ queryKey: ["workflow-human-tasks"] })
  void qc.invalidateQueries({ queryKey: ["workflow-human-task-events"] })
  void qc.invalidateQueries({ queryKey: ["workflow-instances"] })
  void qc.invalidateQueries({ queryKey: ["purchase-orders"] })
  void qc.invalidateQueries({ queryKey: ["sale-orders"] })
  void qc.invalidateQueries({ queryKey: ["account-moves"] })
  void qc.invalidateQueries({ queryKey: ["account-payments"] })
  void qc.invalidateQueries({ queryKey: ["ai-action-drafts"] })
  void qc.invalidateQueries({ queryKey: ["mail-messages"] })
  void qc.invalidateQueries({ queryKey: approvalInboxQueryKey(organizationId) })
}

/** Legacy alias used by older call sites. */
export function approvalInboxQueryKey(organizationId: number) {
  return humanTaskInboxQueryKey(organizationId, null)
}

/** Every-status task read (the inbox omits decided tasks) for exact effect readback. */
async function fetchHumanTaskRows(): Promise<HumanTaskEffectProjection[]> {
  const r = await apiFetch("/api/query/workflow-human-tasks")
  if (!r.ok) throw new Error(await parseCallError(r))
  const j = (await r.json()) as { data?: HumanTaskEffectProjection[] }
  return j.data ?? []
}

export type ClaimHumanTaskInput = {
  reviewedSource?: ApprovalSource
  companyId: number
  taskId: number
  expectedRevision: number
  actingFor?: unknown
  correlationId?: string
  attempt?: HumanTaskCommandAttempt
}

function commandAttempt(input: { attempt?: HumanTaskCommandAttempt; correlationId?: string }, kind: "claim" | "decision" | "resubmit") {
  if (input.attempt) return { ...input.attempt }
  const attempt = newHumanTaskAttempt(kind)
  return { ...attempt, correlationId: input.correlationId ?? attempt.correlationId }
}

/** A context switch may happen while hashing an attempt; never dispatch it as a new actor. */
function useHumanTaskContextGuard(organizationId: number, scope?: WorkBoardScope) {
  const key = JSON.stringify(scope ? workBoardQueryKey(scope) : [organizationId])
  const current = useRef({ key, active: true })
  current.current.key = key
  useEffect(() => {
    current.current.active = true
    return () => { current.current.active = false }
  }, [])
  return () => {
    if (!current.current.active || current.current.key !== key || (scope && scope.organizationId !== organizationId)) {
      throw new OperationRequestError({ code: "conflict", status: 409, retry: "never", message: "Workflow command context changed; reopen the task" })
    }
  }
}

/** Read-only receipt check using a frozen hash; no source title or decision comment is retained. */
export async function recheckHumanTaskCommandEffect(scope: WorkBoardScope, expected: HumanTaskCommandExpectation) {
  const response = await apiFetch(humanTaskCommandReadbackPath(scope, expected), { cache: "no-store" })
  if (!response.ok) throw new Error(await parseCallError(response))
  const payload: unknown = await response.json()
  const effect = resolveHumanTaskCommandEffect(payload, scope, expected)
  const visible = parseWorkBoardPage(payload, { ...scope, view: "eligible" }).data.some((row) => String(row.id) === expected.taskId)
  return { effect, visible }
}

async function readHumanTaskCommandEffect(scope: WorkBoardScope, expected: HumanTaskCommandExpectation) {
  return (await recheckHumanTaskCommandEffect(scope, expected)).effect
}

/** Read-only: checks the original frozen attempt and never sends a command. */
export async function recheckHumanTaskClaimEffect(scope: WorkBoardScope, input: ClaimHumanTaskInput) {
  return readHumanTaskCommandEffect(scope, await humanTaskClaimExpectation(scope, input))
}

/** Read-only: another reviewer's matching decision cannot confirm this attempt. */
export async function recheckHumanTaskDecisionEffect(scope: WorkBoardScope, input: DecideHumanTaskInput) {
  return readHumanTaskCommandEffect(scope, await humanTaskDecisionExpectation(scope, input))
}

export function useClaimHumanTask(organizationId: number, scope?: WorkBoardScope) {
  const qc = useQueryClient()
  const requireContext = useHumanTaskContextGuard(organizationId, scope)
  return useMutation<CanonicalRecordRef, Error, ClaimHumanTaskInput>({
    // A disconnected reviewer must check the receipt or review again. Never queue a write for reconnect.
    networkMode: "always",
    retry: false,
    mutationFn: async (supplied) => {
      const input = { ...supplied, attempt: commandAttempt(supplied, "claim") }
      const expected = scope ? await humanTaskClaimExpectation(scope, input) : null
      requireContext()
      const params = {
        companyId: input.companyId,
        taskId: input.taskId,
        expectedRevision: input.expectedRevision,
        actingFor: typeof input.actingFor === "string" ? encodeIdentity(input.actingFor) : input.actingFor ?? null,
        idempotencyKey: input.attempt.idempotencyKey,
        correlationId: input.attempt.correlationId,
      }
      const { urlPath, init } = stdbBffCommandPost("claim_workflow_human_task", { params: stdbParamsToJson(params, "ClaimWorkflowHumanTaskParams") })
      const dispatch = async () => {
        requireContext()
        return decodeOperationDispatch(await apiFetch(urlPath, init))
      }
      if (scope && expected) {
        return requireResolvedOperationEffect(await executeOperationWithCanonicalReadback({
          resolveBeforeDispatch: false,
          dispatch,
          resolveEffect: () => { requireContext(); return readHumanTaskCommandEffect(scope, expected) },
        })).ref
      }
      // Legacy inbox callers retain acknowledged-state readback. Never use
      // that weaker projection to reconcile an ambiguous dispatch.
      await dispatch()
      const effect = resolveHumanTaskClaimEffect(
        await fetchHumanTaskRows(),
        BigInt(organizationId),
        BigInt(input.taskId),
        input.expectedRevision,
      )
      if (!effect) throw new Error("Human task claim did not read back")
      return effect
    },
    onSettled: () => invalidateHumanTaskQueries(qc, organizationId),
  })
}

export type DecideHumanTaskInput = {
  reviewedSource?: ApprovalSource
  companyId: number
  taskId: number
  expectedTaskRevision: number
  expectedInstanceRevision: number
  decision: WorkflowHumanTaskDecision | { tag: "Approve" | "Reject" | "Complete" }
  actingFor?: unknown
  comment?: string | null
  correlationId?: string
  attempt?: HumanTaskCommandAttempt
}

export function useDecideHumanTask(organizationId: number, scope?: WorkBoardScope) {
  const qc = useQueryClient()
  const requireContext = useHumanTaskContextGuard(organizationId, scope)
  return useMutation<CanonicalRecordRef, Error, DecideHumanTaskInput>({
    // A disconnected reviewer must check the receipt or review again. Never queue a write for reconnect.
    networkMode: "always",
    retry: false,
    mutationFn: async (supplied) => {
      const input = { ...supplied, decision: { ...supplied.decision }, attempt: commandAttempt(supplied, "decision") }
      const expected = scope ? await humanTaskDecisionExpectation(scope, input) : null
      requireContext()
      const decision =
        typeof input.decision === "object" && input.decision && "tag" in input.decision
          ? input.decision
          : { tag: String(input.decision) }
      const params = {
        companyId: input.companyId,
        taskId: input.taskId,
        expectedTaskRevision: input.expectedTaskRevision,
        expectedInstanceRevision: input.expectedInstanceRevision,
        decision,
        actingFor: typeof input.actingFor === "string" ? encodeIdentity(input.actingFor) : input.actingFor ?? null,
        comment: input.comment ?? null,
        idempotencyKey: input.attempt.idempotencyKey,
        correlationId: input.attempt.correlationId,
        causationId: null,
      }
      const { urlPath, init } = stdbBffCommandPost("decide_workflow_human_task", { params: stdbParamsToJson(params, "DecideWorkflowHumanTaskParams") })
      const dispatch = async () => {
        requireContext()
        return decodeOperationDispatch(await apiFetch(urlPath, init))
      }
      if (scope && expected) {
        return requireResolvedOperationEffect(await executeOperationWithCanonicalReadback({
          resolveBeforeDispatch: false,
          dispatch,
          resolveEffect: () => { requireContext(); return readHumanTaskCommandEffect(scope, expected) },
        })).ref
      }
      await dispatch()
      const effect = resolveHumanTaskDecisionEffect(
        await fetchHumanTaskRows(),
        BigInt(organizationId),
        BigInt(input.taskId),
        decision.tag as "Approve" | "Reject" | "Complete",
        input.expectedTaskRevision,
      )
      if (!effect) throw new Error("Human task decision did not read back")
      return effect
    },
    onSettled: () => invalidateHumanTaskQueries(qc, organizationId),
  })
}

export type ResubmitHumanTaskInput = {
  companyId: number
  taskId: number
  expectedTaskRevision: number
  expectedInstanceRevision: number
  expectedSubjectRevisionHash: string
  reason: string
  attempt?: HumanTaskCommandAttempt
}

/** A new audited attempt; an uncertain response is reconciled without redispatch. */
export function useResubmitHumanTask(organizationId: number, scope: WorkBoardScope) {
  const qc = useQueryClient()
  const requireContext = useHumanTaskContextGuard(organizationId, scope)
  return useMutation<CanonicalRecordRef, Error, ResubmitHumanTaskInput>({
    mutationFn: async (supplied) => {
      const input = {
        ...supplied,
        reason: normalizeHumanTaskResubmissionReason(supplied.reason),
        attempt: commandAttempt(supplied, "resubmit"),
      }
      const expected = await humanTaskResubmissionExpectation(scope, input)
      requireContext()
      const { attempt, ...reviewed } = input
      const params = stdbParamsToJson({ ...reviewed, ...attempt }, "ResubmitWorkflowHumanTaskParams")
      const { urlPath, init } = stdbBffCommandPost("resubmit_workflow_human_task", { params })
      return requireResolvedOperationEffect(await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: () => {
          requireContext()
          return apiFetch(urlPath, init).then(decodeOperationDispatch)
        },
        resolveEffect: () => { requireContext(); return readHumanTaskCommandEffect(scope, expected) },
      })).ref
    },
    onSettled: () => invalidateHumanTaskQueries(qc, organizationId),
  })
}

export type CommentHumanTaskInput = {
  companyId: number
  taskId: number
  expectedRevision: number
  comment: string
  correlationId?: string
}

export function useCommentHumanTask(organizationId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: CommentHumanTaskInput) => {
      const params = {
        companyId: input.companyId,
        taskId: input.taskId,
        expectedRevision: input.expectedRevision,
        comment: input.comment,
        idempotencyKey: newIdempotencyKey("comment"),
        correlationId: input.correlationId ?? newIdempotencyKey("corr"),
      }
      const { urlPath, init } = stdbBffCommandPost("add_workflow_human_task_comment", { params: stdbParamsToJson(params, "AddWorkflowHumanTaskCommentParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallError(r))
    },
    onSuccess: () => invalidateHumanTaskQueries(qc, organizationId),
  })
}

/** Compatibility wrappers for sales/purchasing panels during cutover. */
export function useApproveApprovalRequest(organizationId: number, companyId: number) {
  const decide = useDecideHumanTask(organizationId)
  const inbox = useHumanTaskInbox(organizationId, companyId, organizationId > 0 && companyId > 0)
  return useMutation({
    mutationFn: async (input: number | ApprovalSelection) => {
      const taskId = typeof input === "number" ? input : input.requestId
      const row = (inbox.data ?? []).find((r) => Number(r.id) === taskId)
      if (!row) throw new Error("Human task not found in this company's inbox")
      const selected = typeof input === "number" ? approvalSelection(row, companyId) : input
      if (selected.companyId !== companyId) throw new Error("Approval belongs to another company")
      requireUnchangedApproval(selected, row)
      // The reducer accepts an unclaimed task. A single revision-bound decision
      // avoids claiming it with one request and guessing the next revision.
      await decide.mutateAsync({
        companyId,
        taskId,
        expectedTaskRevision: selected.expectedTaskRevision,
        expectedInstanceRevision: selected.expectedInstanceRevision,
        actingFor: selected.actingFor,
        decision: { tag: "Approve" },
      })
    },
  })
}

export function useRejectApprovalRequest(organizationId: number, companyId: number) {
  const decide = useDecideHumanTask(organizationId)
  const inbox = useHumanTaskInbox(organizationId, companyId, organizationId > 0 && companyId > 0)
  return useMutation({
    mutationFn: async (input: { requestId: number; reason: string; comment?: string; selection?: ApprovalSelection }) => {
      const row = (inbox.data ?? []).find((r) => Number(r.id) === input.requestId)
      if (!row) throw new Error("Human task not found in this company's inbox")
      const selected = input.selection ?? approvalSelection(row, companyId)
      if (selected.requestId !== input.requestId || selected.companyId !== companyId) throw new Error("Approval belongs to another task or company")
      requireUnchangedApproval(selected, row)
      await decide.mutateAsync({
        companyId,
        taskId: selected.requestId,
        expectedTaskRevision: selected.expectedTaskRevision,
        expectedInstanceRevision: selected.expectedInstanceRevision,
        actingFor: selected.actingFor,
        decision: { tag: "Reject" },
        comment: input.comment?.trim() || input.reason,
      })
    },
  })
}

export function useCreateWorkflowDelegation(organizationId: number, companyId: number) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (input: { principalIdentity: string; delegateIdentity: string; validFrom: string; validUntil: string; reason?: string }) => {
      if (companyId <= 0) throw new Error("Select an operating company")
      const metadata = workflowDelegationMetadata(input.validFrom, input.validUntil, input.reason ?? "")
      const params = stdbParamsToJson({
        principalIdentity: encodeIdentity(input.principalIdentity),
        delegateIdentity: encodeIdentity(input.delegateIdentity),
        isActive: true,
        metadata,
      }, "SetPurchaseApprovalDelegateParams")
      const { urlPath, init } = stdbBffCommandPost("set_purchase_approval_delegate", { companyId, params })
      const response = await apiFetch(urlPath, init)
      if (!response.ok) throw new Error(await parseCallError(response))
    },
    onSuccess: () => invalidateHumanTaskQueries(qc, organizationId),
  })
}

export function useCreateApprovalRule(_organizationId: number, _companyId?: number) {
  return useMutation({
    mutationFn: async () => {
      throw new Error(
        "Approval rules were replaced by published workflow versions; use the Workflows module",
      )
    },
  })
}

export function useApprovalRules(organizationId: number, enabled = true) {
  return useQuery({
    queryKey: ["approval-rules", String(organizationId)],
    queryFn: async () => [] as [],
    enabled: enabled && organizationId > 0,
  })
}

export type ApprovalRequestRow = HumanTaskRow
export type ApprovalRuleRow = Record<string, never>

export function approvalRecordHref(model?: string, resId?: number): string | undefined {
  if (!model || resId == null || resId <= 0) return undefined
  switch (model) {
    case "purchase_order":
      return purchaseOrderHref(resId)
    case "sale_order":
      return saleOrderHref(resId)
    case "account_move":
      return accountMoveHref(resId)
    case "account_payment":
      return accountPaymentHref(resId)
    case "ai_action_draft":
      return `/approvals?view=ai-drafts&draft=${resId}`
    case "hr_expense_sheet":
      return expenseSheetHref(resId)
    default:
      return undefined
  }
}

export function isAiDraftApprovalRequest(row: HumanTaskRow): boolean {
  const model = humanTaskSubjectModel(row) ?? row.model
  return model === "ai_action_draft"
}

export function useApprovalRequests(organizationId: number, enabled = true) {
  return useHumanTaskInbox(organizationId, null, enabled)
}

export async function fetchApprovalInboxRows(): Promise<HumanTaskRow[]> {
  return fetchHumanTaskInboxRows()
}

export async function fetchApprovalRequestRows(): Promise<HumanTaskRow[]> {
  const r = await apiFetch("/api/query/workflow-human-tasks")
  if (!r.ok) throw new Error(await parseCallError(r))
  const j = (await r.json()) as { data?: HumanTaskRow[] }
  return j.data ?? []
}

export function useExpenseSheetApprovalTimeline(
  organizationId: number,
  sheetId: number | string | undefined,
  enabled = true,
) {
  const query = useQuery({
    queryKey: ["workflow-human-tasks", String(organizationId), "expense", String(sheetId ?? "")],
    queryFn: fetchApprovalRequestRows,
    enabled: enabled && organizationId > 0 && sheetId != null,
    staleTime: 30_000,
  })
  const resId = sheetId != null ? Number(sheetId) : NaN
  const rows = (query.data ?? []).filter((row) => {
    const model = humanTaskSubjectModel(row) ?? row.model ?? ""
    const id = humanTaskSubjectId(row) ?? Number(row.resId ?? row.res_id ?? 0)
    return model === "hr_expense_sheet" && id === resId
  })
  return { ...query, rows }
}

export function humanTaskSubjectModel(row: HumanTaskRow): string | undefined {
  const fromSummary =
    typeof row.summary?.subjectModel === "string" ? row.summary.subjectModel : undefined
  return row.subjectModel ?? row.subject_model ?? fromSummary ?? row.model
}

export function humanTaskSubjectId(row: HumanTaskRow): number | undefined {
  const fromSummary =
    typeof row.summary?.subjectId === "number"
      ? row.summary.subjectId
      : typeof row.summary?.subjectId === "string"
        ? Number(row.summary.subjectId)
        : undefined
  const id = row.subjectId ?? row.subject_id ?? fromSummary ?? row.resId ?? row.res_id
  if (id == null) return undefined
  const n = Number(id)
  return Number.isFinite(n) && n > 0 ? n : undefined
}

export function humanTaskId(row: HumanTaskRow): number {
  return Number(row.id)
}

export function humanTaskRevision(row: HumanTaskRow): number {
  return Number(row.revision ?? 0)
}

export function humanTaskCompanyId(row: HumanTaskRow): number {
  return Number(row.companyId ?? row.company_id ?? 0)
}

export { taskStatusTag }
