import {
  clearActivePlanPointer,
  loadActivePlanPointer,
  saveActivePlanPointer,
  type StorageLike,
} from "./plan-storage"
import type {
  AuthoritativeRecordLink,
  PlanActorScope,
  ResumePlanResult,
  ReviewedPlan,
  ReviewedPlanActionPayload,
  ReviewedPlanActionResponse,
  ReviewedPlanStep,
  StepEstimate,
  StepExecutionOutcome,
} from "./types"

export interface ReviewedPlanTransport {
  sendAction(
    companyId: number,
    planId: string,
    action: ReviewedPlanActionPayload,
  ): Promise<ReviewedPlanActionResponse>
}

export interface StepEstimateSummary {
  affectedSummary: string
  monetarySummary?: string
  stockSummary?: string
  permissionLabels: string[]
  budgetWarning?: string
}

export function formatMinorAmount(amountMinor: number, currency: string): string {
  const major = amountMinor / 100
  return `${major.toFixed(2)} ${currency}`
}

export function summarizeStepEstimate(estimate: StepEstimate): StepEstimateSummary {
  const affectedSummary =
    estimate.affectedRecordCount === 1
      ? "1 record affected"
      : `${estimate.affectedRecordCount} records affected`

  const monetarySummary = estimate.monetaryImpact
    ? `${estimate.monetaryImpact.direction === "credit" ? "+" : estimate.monetaryImpact.direction === "debit" || estimate.monetaryImpact.direction === "charge" ? "-" : ""}${formatMinorAmount(estimate.monetaryImpact.amountMinor, estimate.monetaryImpact.currency)}`
    : undefined

  const stockSummary = estimate.stockImpact
    ? `${estimate.stockImpact.quantityDelta > 0 ? "+" : ""}${estimate.stockImpact.quantityDelta} ${estimate.stockImpact.unit} (WH #${estimate.stockImpact.warehouseId})`
    : undefined

  const permissionLabels = estimate.requiredPermissions.map(
    (perm) => `${perm.resource}:${perm.action}`,
  )

  let budgetWarning: string | undefined
  if (estimate.budgetConstraint) {
    const amountMinor = estimate.monetaryImpact?.amountMinor ?? 0
    const projected = estimate.budgetConstraint.committedMinor + amountMinor
    if (projected > estimate.budgetConstraint.limitMinor) {
      const role = estimate.budgetConstraint.escalationRole
        ? ` (${estimate.budgetConstraint.escalationRole} escalation required)`
        : " (escalation required)"
      budgetWarning = `Exceeds ${estimate.budgetConstraint.budgetKey} limit: ${formatMinorAmount(projected, estimate.budgetConstraint.currency)} / ${formatMinorAmount(estimate.budgetConstraint.limitMinor, estimate.budgetConstraint.currency)}${role}`
    }
  }

  return {
    affectedSummary,
    monetarySummary,
    stockSummary,
    permissionLabels,
    budgetWarning,
  }
}

export function isPlanOverBudget(step: ReviewedPlanStep): boolean {
  const budget = step.estimate.budgetConstraint
  if (!budget) return false
  const amountMinor = step.estimate.monetaryImpact?.amountMinor ?? 0
  return budget.committedMinor + amountMinor > budget.limitMinor
}

export function collectAuthoritativeLinks(
  plan: ReviewedPlan,
): AuthoritativeRecordLink[] {
  return plan.steps.flatMap((step) => step.recordLinks)
}

export function buildRecordLinkHref(
  moduleName: string,
  entityType: string,
  recordId: number,
): string {
  const key = `${moduleName}:${entityType}`
  switch (key) {
    case "sales:sale_order":
      return `/sales/orders/${recordId}`
    case "purchasing:purchase_order":
      return `/purchasing/orders/${recordId}`
    case "purchasing:purchase_requisition":
      return `/purchasing/requisitions/${recordId}`
    case "inventory:stock_picking":
      return `/inventory/transfers/${recordId}`
    case "inventory:inventory_exception":
      return `/inventory/exceptions/${recordId}`
    case "inventory:stock_quant":
      return `/inventory/stock/${recordId}`
    case "inventory:inventory_adjustment":
      return `/inventory/adjustments/${recordId}`
    case "accounting:account_move":
      return `/accounting/invoices/${recordId}`
    case "accounting:vendor_bill":
      return `/accounting/bills/${recordId}`
    case "accounting:account_payment":
      return `/accounting/payments/${recordId}`
    case "expenses:hr_expense_sheet":
      return `/expenses/sheets/${recordId}`
    case "expenses:hr_expense":
      return `/expenses/${recordId}`
    case "reports:financial_report":
      return `/reports/financial/${recordId}`
    case "reports:ai_agent_run":
      return `/ai-harness/runs/${recordId}`
    default:
      return `/${moduleName}/${entityType}/${recordId}`
  }
}

/**
 * Browser-close resilient coordinator for AI-01 / AI-02 persisted multi-step plans.
 *
 * - Persists a scoped plan pointer (`organizationId:companyId:actorIdentity`) so
 *   reloading after browser close restores the exact pending/approved step.
 * - On transport failure during execution (lost HTTP response), keeps the step's
 *   deterministic `requestKey` persisted and relies on `resumeSavedPlan` / `reconcileStep`
 *   to verify authoritative receipts instead of blindly re-issuing a write.
 */
export class ReviewedPlanClient {
  constructor(
    private readonly transport: ReviewedPlanTransport,
    private readonly storage: StorageLike,
  ) {}

  rememberPlan(plan: ReviewedPlan): void {
    const scope: PlanActorScope = {
      organizationId: plan.organizationId,
      companyId: plan.companyId,
      actorIdentity: plan.actorIdentity,
    }
    if (plan.status === "completed" || plan.status === "cancelled") {
      clearActivePlanPointer(this.storage, scope)
      return
    }
    const activeStep = plan.steps[plan.currentStepIndex]
    saveActivePlanPointer(this.storage, {
      planId: plan.planId,
      organizationId: plan.organizationId,
      companyId: plan.companyId,
      actorIdentity: plan.actorIdentity,
      flow: plan.flow,
      lastKnownSequence: plan.lineage.sequence,
      lastPendingRequestKey: activeStep?.requestKey,
      savedAtMs: Date.now(),
    })
  }

  async resumeSavedPlan(scope: PlanActorScope): Promise<ResumePlanResult | null> {
    const pointer = loadActivePlanPointer(this.storage, scope)
    if (!pointer) return null
    const response = await this.transport.sendAction(
      scope.companyId,
      pointer.planId,
      { kind: "resume" },
    )
    if (response.kind !== "resumed") {
      throw new Error("Unexpected response kind while resuming persisted plan")
    }
    this.assertPlanScope(response.result.plan, scope)
    this.rememberPlan(response.result.plan)
    return response.result
  }

  async selectChoice(
    scope: PlanActorScope,
    planId: string,
    stepId: string,
    candidateId: string,
  ): Promise<ReviewedPlan> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "select_choice",
      step_id: stepId,
      candidate_id: candidateId,
    })
    if (response.kind !== "plan") {
      throw new Error("Unexpected response kind after selecting disambiguation choice")
    }
    this.assertPlanScope(response.plan, scope)
    this.rememberPlan(response.plan)
    return response.plan
  }

  async approveStep(
    scope: PlanActorScope,
    planId: string,
    stepId: string,
    escalationApprover?: string,
  ): Promise<ReviewedPlan> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "approve_step",
      step_id: stepId,
      ...(escalationApprover ? { escalation_approver: escalationApprover } : {}),
    })
    if (response.kind !== "plan") {
      throw new Error("Unexpected response kind after approving plan step")
    }
    this.assertPlanScope(response.plan, scope)
    this.rememberPlan(response.plan)
    return response.plan
  }

  async executeStep(
    scope: PlanActorScope,
    planId: string,
  ): Promise<StepExecutionOutcome> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "execute_step",
    })
    if (response.kind !== "execution") {
      throw new Error("Unexpected response kind after executing plan step")
    }
    this.assertPlanScope(response.result.plan, scope)
    this.rememberPlan(response.result.plan)
    return response.result
  }

  async reconcileStep(
    scope: PlanActorScope,
    planId: string,
    stepId: string,
  ): Promise<StepExecutionOutcome> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "reconcile_step",
      step_id: stepId,
    })
    if (response.kind !== "execution") {
      throw new Error("Unexpected response kind after reconciling plan step")
    }
    this.assertPlanScope(response.result.plan, scope)
    this.rememberPlan(response.result.plan)
    return response.result
  }

  async pausePlan(scope: PlanActorScope, planId: string): Promise<ReviewedPlan> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "pause",
    })
    if (response.kind !== "plan") {
      throw new Error("Unexpected response kind after pausing plan")
    }
    this.assertPlanScope(response.plan, scope)
    this.rememberPlan(response.plan)
    return response.plan
  }

  async cancelPlan(
    scope: PlanActorScope,
    planId: string,
    reason: string,
  ): Promise<ReviewedPlan> {
    const response = await this.transport.sendAction(scope.companyId, planId, {
      kind: "cancel",
      reason,
    })
    if (response.kind !== "plan") {
      throw new Error("Unexpected response kind after cancelling plan")
    }
    this.assertPlanScope(response.plan, scope)
    this.rememberPlan(response.plan)
    return response.plan
  }

  private assertPlanScope(plan: ReviewedPlan, scope: PlanActorScope): void {
    if (
      plan.organizationId !== scope.organizationId ||
      plan.companyId !== scope.companyId ||
      plan.actorIdentity !== scope.actorIdentity
    ) {
      throw new Error(
        "Persisted plan scope mismatch: refusing to load a plan from another company or user",
      )
    }
  }
}
