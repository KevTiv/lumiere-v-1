"use client"

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage } from "@lumiere/api-client/response-error"

import { apiFetch } from "../http"

export type ReviewedPlanFlowKind =
  | "cash_review"
  | "quote_to_payment"
  | "purchasing"
  | "stock_exception"
  | "expense_review"
  | "document_triage"

export type ReviewedPlanStatus =
  | "draft"
  | "awaiting_disambiguation"
  | "awaiting_approval"
  | "approved"
  | "executing"
  | "paused"
  | "reconciliation_required"
  | "completed"
  | "cancelled"
  | "blocked"

export type ReviewedPlanStepKind = "read" | "disambiguate" | "write" | "charge"

export type ReviewedPlanStepStatus =
  | "pending"
  | "awaiting_disambiguation"
  | "awaiting_approval"
  | "approval_invalidated"
  | "approved"
  | "executing"
  | "under_review"
  | "reconciliation_required"
  | "completed"
  | "blocked"
  | "cancelled"

export type ReviewedPlanImpactDirection = "debit" | "credit" | "charge" | "neutral"

export interface ReviewedPlanMonetaryImpactDto {
  amountMinor: number
  currency: string
  direction: ReviewedPlanImpactDirection
}

export interface ReviewedPlanStockImpactDto {
  productId: number
  warehouseId: number
  quantityDelta: number
  unit: string
}

export interface ReviewedPlanRequiredPermissionDto {
  resource: string
  action: string
}

export interface ReviewedPlanRecordSummaryDto {
  entityType: string
  recordId: number
  label: string
}

export interface ReviewedPlanBudgetConstraintDto {
  budgetKey: string
  limitMinor: number
  committedMinor: number
  currency: string
  escalationRole?: string | null
}

export interface ReviewedPlanStepEstimateDto {
  affectedRecordCount: number
  affectedRecords?: ReviewedPlanRecordSummaryDto[]
  monetaryImpact?: ReviewedPlanMonetaryImpactDto | null
  stockImpact?: ReviewedPlanStockImpactDto | null
  requiredPermissions: ReviewedPlanRequiredPermissionDto[]
  budgetConstraint?: ReviewedPlanBudgetConstraintDto | null
  estimatedAiUnits?: number | null
  priceSnapshotVersions?: string[]
}

export interface ReviewedPlanScopedCandidateDto {
  candidateId: string
  organizationId: number
  companyId: number
  entityType: string
  recordId: number
  label: string
  reference?: string | null
  subtitle?: string | null
}

export interface ReviewedPlanDisambiguationPromptDto {
  promptKey: string
  fieldName: string
  prompt: string
  entityType: string
  candidates: ReviewedPlanScopedCandidateDto[]
  selectedCandidateId?: string | null
}

export interface ReviewedPlanApprovalSnapshotDto {
  approvedBy: string
  approvedAtMicros: number
  approvalFingerprint: string
  recordVersions: Record<string, string>
  quotedAmountMinor?: number | null
  quotedCurrency?: string | null
  priceSnapshotVersions?: string[]
  permissionsFingerprint: string
  escalationApprovedBy?: string | null
}

export interface ReviewedPlanRecordLinkDto {
  module: string
  entityType: string
  recordId: number
  companyId: number
  label: string
  href: string
}

export type ReviewedPlanReceiptOutcomeDto =
  | { status: "verified" }
  | { status: "rejected"; reason: string }

export interface ReviewedPlanStepReceiptDto {
  requestKey: string
  organizationId: number
  companyId: number
  planId: string
  stepId: string
  actorIdentity: string
  commandName: string
  outcome: ReviewedPlanReceiptOutcomeDto
  verifiedAtMicros: number
  recordLinks: ReviewedPlanRecordLinkDto[]
  summary: string
  payloadHash: string
}

export interface ReviewedPlanStepDto {
  stepId: string
  stepIndex: number
  title: string
  description: string
  kind: ReviewedPlanStepKind
  nativeCommand?: string | null
  commandParams?: unknown
  status: ReviewedPlanStepStatus
  estimate: ReviewedPlanStepEstimateDto
  disambiguation?: ReviewedPlanDisambiguationPromptDto | null
  approval?: ReviewedPlanApprovalSnapshotDto | null
  invalidationReason?: string | null
  blockReason?: string | null
  requestKey: string
  receipt?: ReviewedPlanStepReceiptDto | null
  recordLinks: ReviewedPlanRecordLinkDto[]
}

export interface ReviewedPlanCheckpointLineageDto {
  sequence: number
  concurrencyVersion: number
  checkpointHash: string
  parentCheckpointHash?: string | null
  updatedAtMicros: number
}

export interface ReviewedPlanCancellationDto {
  cancelledBy: string
  cancelledAtMicros: number
  reason: string
}

export interface ReviewedPlanDto {
  schemaVersion: number
  planId: string
  organizationId: number
  companyId: number
  runId: number
  flow: ReviewedPlanFlowKind
  title: string
  summary: string
  actorIdentity: string
  status: ReviewedPlanStatus
  currentStepIndex: number
  steps: ReviewedPlanStepDto[]
  lineage: ReviewedPlanCheckpointLineageDto
  cancellation?: ReviewedPlanCancellationDto | null
  createdAtMicros: number
  updatedAtMicros: number
}

export type ReviewedPlanActionPayload =
  | { kind: "view" }
  | { kind: "resume" }
  | { kind: "select_choice"; step_id: string; candidate_id: string }
  | { kind: "approve_step"; step_id: string; escalation_approver?: string }
  | { kind: "execute_step"; step_id: string }
  | { kind: "reconcile_step"; step_id: string }
  | { kind: "pause" }
  | { kind: "cancel"; reason: string }

export interface ReviewedPlanResumeResultDto {
  plan: ReviewedPlanDto
  recoveredStepIds: string[]
  staleApprovalReason?: string | null
}

export type ReviewedPlanStepExecutionOutcomeDto =
  | {
      outcome: "completed"
      plan: ReviewedPlanDto
      step_id?: string
      stepId?: string
      record_links?: ReviewedPlanRecordLinkDto[]
      recordLinks?: ReviewedPlanRecordLinkDto[]
    }
  | {
      outcome: "recovered_from_receipt"
      plan: ReviewedPlanDto
      step_id?: string
      stepId?: string
      receipt: ReviewedPlanStepReceiptDto
    }
  | {
      outcome: "stale_approval_blocked"
      plan: ReviewedPlanDto
      step_id?: string
      stepId?: string
      reason: string
    }
  | {
      outcome: "reconciliation_required"
      plan: ReviewedPlanDto
      step_id?: string
      stepId?: string
      reason: string
    }
  | {
      outcome: "blocked"
      plan: ReviewedPlanDto
      step_id?: string
      stepId?: string
      reason: string
    }

export type ReviewedPlanActionResponseDto =
  | { kind: "plan"; plan: ReviewedPlanDto }
  | { kind: "resumed"; result: ReviewedPlanResumeResultDto }
  | { kind: "execution"; result: ReviewedPlanStepExecutionOutcomeDto }

export interface CreateReviewedPlanInput {
  flow: ReviewedPlanFlowKind
  companyId: number
  [key: string]: unknown
}

export interface ReviewedPlanActionVariables {
  companyId: number
  planId: string
  action: ReviewedPlanActionPayload
}

export function reviewedPlansQueryKey(companyId: number) {
  return ["reviewed-plans", companyId] as const
}

export function extractReviewedPlanFromResponse(
  response: ReviewedPlanActionResponseDto,
): ReviewedPlanDto {
  if (response.kind === "plan") return response.plan
  return response.result.plan
}

function parsePlanListPayload(payload: unknown): ReviewedPlanDto[] {
  if (Array.isArray(payload)) return payload as ReviewedPlanDto[]
  if (payload && typeof payload === "object") {
    const obj = payload as { plans?: unknown; data?: unknown }
    if (Array.isArray(obj.plans)) return obj.plans as ReviewedPlanDto[]
    if (Array.isArray(obj.data)) return obj.data as ReviewedPlanDto[]
  }
  return []
}

export async function fetchReviewedPlans(companyId: number): Promise<ReviewedPlanDto[]> {
  const response = await apiFetch(
    `/api/ai/reviewed-plans?companyId=${encodeURIComponent(String(companyId))}`,
    { cache: "no-store" },
  )
  if (!response.ok) {
    throw new Error(await responseErrorMessage(response))
  }
  const payload = (await response.json()) as unknown
  return parsePlanListPayload(payload)
}

export function useReviewedPlans(companyId: number | null | undefined, enabled = true) {
  const validCompanyId =
    typeof companyId === "number" && Number.isSafeInteger(companyId) && companyId > 0
      ? companyId
      : null

  return useQuery<ReviewedPlanDto[]>({
    queryKey: reviewedPlansQueryKey(validCompanyId ?? 0),
    queryFn: () => fetchReviewedPlans(validCompanyId!),
    enabled: enabled && validCompanyId !== null,
    staleTime: 10_000,
  })
}

export function useCreateReviewedPlan() {
  const queryClient = useQueryClient()

  return useMutation<ReviewedPlanActionResponseDto, Error, CreateReviewedPlanInput>({
    mutationFn: async (input) => {
      const response = await apiFetch("/api/ai/reviewed-plans", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input),
        cache: "no-store",
      })
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response))
      }
      return (await response.json()) as ReviewedPlanActionResponseDto
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: reviewedPlansQueryKey(variables.companyId),
      })
    },
  })
}

export function useReviewedPlanAction() {
  const queryClient = useQueryClient()

  return useMutation<ReviewedPlanActionResponseDto, Error, ReviewedPlanActionVariables>({
    mutationFn: async (variables) => {
      const response = await apiFetch("/api/ai/reviewed-plans/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: variables.companyId,
          planId: variables.planId,
          action: variables.action,
        }),
        cache: "no-store",
      })
      if (!response.ok) {
        throw new Error(await responseErrorMessage(response))
      }
      return (await response.json()) as ReviewedPlanActionResponseDto
    },
    onSuccess: (_data, variables) => {
      void queryClient.invalidateQueries({
        queryKey: reviewedPlansQueryKey(variables.companyId),
      })
    },
  })
}
