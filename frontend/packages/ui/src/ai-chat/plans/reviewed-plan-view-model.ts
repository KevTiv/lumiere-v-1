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

export interface PlanRecordLink {
  module: string
  entityType: string
  recordId: number
  companyId: number
  label: string
  href: string
}

export interface PlanScopedCandidate {
  candidateId: string
  organizationId: number
  companyId: number
  entityType: string
  recordId: number
  label: string
  reference?: string
  subtitle?: string
}

export interface PlanStepCardItem {
  stepId: string
  stepIndex: number
  title: string
  description: string
  kind: "read" | "disambiguate" | "write" | "charge"
  status: StepStatus
  affectedRecordCount: number
  monetaryLabel?: string
  stockLabel?: string
  requiredPermissions: string[]
  budgetWarning?: string
  invalidationReason?: string
  blockReason?: string
  disambiguationPrompt?: string
  candidates: PlanScopedCandidate[]
  selectedCandidateId?: string
  requiresEscalationApprover: boolean
  recordLinks: PlanRecordLink[]
}

export interface ReviewedPlanCardData {
  planId: string
  flow: PlanFlowKind
  title: string
  summary: string
  status: PlanStatus
  currentStepIndex: number
  checkpointSequence: number
  cancellationReason?: string
  steps: PlanStepCardItem[]
}

export interface ReviewedPlanCardViewModel {
  flowLabel: string
  statusLabel: string
  statusTone: "neutral" | "info" | "warning" | "danger" | "success"
  completedCount: number
  totalCount: number
  activeStep?: PlanStepCardItem
  canApproveActiveStep: boolean
  canExecuteActiveStep: boolean
  canReconcileActiveStep: boolean
  canCancelPlan: boolean
  requiresEscalationInput: boolean
  reconciliationBanner?: string
  staleApprovalBanner?: string
  cancellationBanner?: string
  allRecordLinks: PlanRecordLink[]
}

const FLOW_LABELS: Record<PlanFlowKind, string> = {
  cash_review: "Cash Review",
  quote_to_payment: "Quote to Payment",
  purchasing: "Purchasing",
  stock_exception: "Stock Exception",
  expense_review: "Expense Review",
}

const STATUS_META: Record<
  PlanStatus,
  { label: string; tone: ReviewedPlanCardViewModel["statusTone"] }
> = {
  draft: { label: "Ready", tone: "neutral" },
  awaiting_disambiguation: { label: "Needs Selection", tone: "info" },
  awaiting_approval: { label: "Awaiting Approval", tone: "warning" },
  approved: { label: "Approved", tone: "info" },
  executing: { label: "Executing", tone: "info" },
  paused: { label: "Paused", tone: "neutral" },
  reconciliation_required: { label: "Reconciliation Required", tone: "danger" },
  completed: { label: "Completed", tone: "success" },
  cancelled: { label: "Cancelled", tone: "neutral" },
  blocked: { label: "Blocked", tone: "danger" },
}

export function deriveReviewedPlanViewModel(
  plan: ReviewedPlanCardData,
): ReviewedPlanCardViewModel {
  const statusMeta = STATUS_META[plan.status]
  const completedCount = plan.steps.filter(
    (step) => step.status === "completed",
  ).length
  const activeStep =
    plan.status === "completed" || plan.status === "cancelled"
      ? undefined
      : plan.steps[plan.currentStepIndex]

  const isTerminal =
    plan.status === "completed" || plan.status === "cancelled"
  const isReconciling =
    activeStep?.status === "reconciliation_required" ||
    activeStep?.status === "under_review"

  const canApproveActiveStep =
    !isTerminal &&
    !!activeStep &&
    (activeStep.status === "awaiting_approval" ||
      activeStep.status === "approval_invalidated")

  const canExecuteActiveStep =
    !isTerminal &&
    !!activeStep &&
    !isReconciling &&
    (activeStep.status === "approved" ||
      (activeStep.kind === "read" && activeStep.status === "pending"))

  const canReconcileActiveStep = !isTerminal && !!activeStep && isReconciling
  const canCancelPlan = !isTerminal

  const reconciliationBanner = isReconciling
    ? activeStep?.blockReason ??
      "The previous write outcome is uncertain. Verify the authoritative receipt before taking any further action."
    : undefined

  const staleApprovalBanner =
    activeStep?.status === "approval_invalidated"
      ? activeStep.invalidationReason ??
        "Underlying record state, price, or permissions changed since approval. Review and approve again."
      : undefined

  const cancellationBanner =
    plan.status === "cancelled"
      ? plan.cancellationReason
        ? `Cancelled: ${plan.cancellationReason}`
        : "Plan cancelled. No further steps will execute."
      : undefined

  const allRecordLinks = plan.steps.flatMap((step) => step.recordLinks)

  return {
    flowLabel: FLOW_LABELS[plan.flow],
    statusLabel: statusMeta.label,
    statusTone: statusMeta.tone,
    completedCount,
    totalCount: plan.steps.length,
    activeStep,
    canApproveActiveStep,
    canExecuteActiveStep,
    canReconcileActiveStep,
    canCancelPlan,
    requiresEscalationInput:
      canApproveActiveStep && Boolean(activeStep?.requiresEscalationApprover),
    reconciliationBanner,
    staleApprovalBanner,
    cancellationBanner,
    allRecordLinks,
  }
}
