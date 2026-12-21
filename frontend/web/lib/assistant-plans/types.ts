export type PlanFlowKind =
  | "cash_review"
  | "quote_to_payment"
  | "purchasing"
  | "stock_exception"
  | "expense_review"

export type PlanStatus =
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

export type StepKind = "read" | "disambiguate" | "write" | "charge"

export type StepStatus =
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

export type ImpactDirection = "debit" | "credit" | "charge" | "neutral"

export interface MonetaryImpact {
  amountMinor: number
  currency: string
  direction: ImpactDirection
}

export interface StockImpact {
  productId: number
  warehouseId: number
  quantityDelta: number
  unit: string
}

export interface RequiredPermission {
  resource: string
  action: string
}

export interface RecordSummary {
  entityType: string
  recordId: number
  label: string
}

export interface BudgetConstraint {
  budgetKey: string
  limitMinor: number
  committedMinor: number
  currency: string
  escalationRole?: string
}

export interface StepEstimate {
  affectedRecordCount: number
  affectedRecords: RecordSummary[]
  monetaryImpact?: MonetaryImpact
  stockImpact?: StockImpact
  requiredPermissions: RequiredPermission[]
  budgetConstraint?: BudgetConstraint
  estimatedAiUnits?: number
  priceSnapshotVersions: string[]
}

export interface ScopedCandidate {
  candidateId: string
  organizationId: number
  companyId: number
  entityType: string
  recordId: number
  label: string
  reference?: string
  subtitle?: string
}

export interface DisambiguationPrompt {
  promptKey: string
  fieldName: string
  prompt: string
  entityType: string
  candidates: ScopedCandidate[]
  selectedCandidateId?: string
}

export interface ApprovalSnapshot {
  approvedBy: string
  approvedAtMicros: number
  approvalFingerprint: string
  recordVersions: Record<string, string>
  quotedAmountMinor?: number
  quotedCurrency?: string
  priceSnapshotVersions: string[]
  permissionsFingerprint: string
  escalationApprovedBy?: string
}

export interface AuthoritativeRecordLink {
  module: string
  entityType: string
  recordId: number
  companyId: number
  label: string
  href: string
}

export type ReceiptOutcome =
  | { status: "verified" }
  | { status: "rejected"; reason: string }

export interface StepReceipt {
  requestKey: string
  organizationId: number
  companyId: number
  planId: string
  stepId: string
  actorIdentity: string
  commandName: string
  outcome: ReceiptOutcome
  verifiedAtMicros: number
  recordLinks: AuthoritativeRecordLink[]
  summary: string
  payloadHash: string
}

export interface ReviewedPlanStep {
  stepId: string
  stepIndex: number
  title: string
  description: string
  kind: StepKind
  nativeCommand?: string
  status: StepStatus
  estimate: StepEstimate
  disambiguation?: DisambiguationPrompt
  approval?: ApprovalSnapshot
  invalidationReason?: string
  blockReason?: string
  requestKey: string
  receipt?: StepReceipt
  recordLinks: AuthoritativeRecordLink[]
}

export interface PlanCheckpointLineage {
  sequence: number
  concurrencyVersion: number
  checkpointHash: string
  parentCheckpointHash?: string
  updatedAtMicros: number
}

export interface CancellationRecord {
  cancelledBy: string
  cancelledAtMicros: number
  reason: string
}

export interface ReviewedPlan {
  schemaVersion: number
  planId: string
  organizationId: number
  companyId: number
  runId: number
  flow: PlanFlowKind
  title: string
  summary: string
  actorIdentity: string
  status: PlanStatus
  currentStepIndex: number
  steps: ReviewedPlanStep[]
  lineage: PlanCheckpointLineage
  cancellation?: CancellationRecord
  createdAtMicros: number
  updatedAtMicros: number
}

export interface PlanActorScope {
  organizationId: number
  companyId: number
  actorIdentity: string
}

export type StepExecutionOutcome =
  | {
      outcome: "completed"
      plan: ReviewedPlan
      stepId: string
      recordLinks: AuthoritativeRecordLink[]
    }
  | {
      outcome: "recovered_from_receipt"
      plan: ReviewedPlan
      stepId: string
      receipt: StepReceipt
    }
  | {
      outcome: "stale_approval_blocked"
      plan: ReviewedPlan
      stepId: string
      reason: string
    }
  | {
      outcome: "reconciliation_required"
      plan: ReviewedPlan
      stepId: string
      reason: string
    }
  | {
      outcome: "blocked"
      plan: ReviewedPlan
      stepId: string
      reason: string
    }

export interface ResumePlanResult {
  plan: ReviewedPlan
  recoveredStepIds: string[]
  staleApprovalReason?: string
}

export type ReviewedPlanActionPayload =
  | { kind: "view" }
  | { kind: "resume" }
  | { kind: "select_choice"; step_id: string; candidate_id: string }
  | {
      kind: "approve_step"
      step_id: string
      escalation_approver?: string
    }
  | { kind: "execute_step" }
  | { kind: "reconcile_step"; step_id: string }
  | { kind: "pause" }
  | { kind: "cancel"; reason: string }

export type ReviewedPlanActionResponse =
  | { kind: "plan"; plan: ReviewedPlan }
  | { kind: "resumed"; result: ResumePlanResult }
  | { kind: "execution"; result: StepExecutionOutcome }
