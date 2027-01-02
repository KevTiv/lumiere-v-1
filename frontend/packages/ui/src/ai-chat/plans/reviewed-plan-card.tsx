"use client"

import { useState } from "react"
import {
  AlertTriangle,
  ExternalLink,
  FileSearch,
  GitFork,
  PencilLine,
  RefreshCw,
  ShieldAlert,
  Wallet,
  XCircle,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessStatus,
  type ProcessTone,
} from "../../components/process-tree"
import {
  deriveReviewedPlanViewModel,
  type PlanStatus,
  type PlanStepCardItem,
  type ReviewedPlanCardData,
  type StepStatus,
} from "./reviewed-plan-view-model"

export interface ReviewedPlanCardProps {
  plan: ReviewedPlanCardData
  busy?: boolean
  onSelectChoice?: (stepId: string, candidateId: string) => Promise<void> | void
  onApproveStep?: (
    stepId: string,
    escalationApprover?: string,
  ) => Promise<void> | void
  onExecuteStep?: () => Promise<void> | void
  onReconcileStep?: (stepId: string) => Promise<void> | void
  onCancelPlan?: (reason: string) => Promise<void> | void
  className?: string
}

function mapPlanStatus(status: PlanStatus): ProcessStatus {
  switch (status) {
    case "completed":
      return "done"
    case "executing":
      return "running"
    case "awaiting_disambiguation":
    case "awaiting_approval":
    case "approved":
    case "paused":
      return "attention"
    case "reconciliation_required":
    case "blocked":
      return "blocked"
    case "cancelled":
      return "failed"
    default:
      return "idle"
  }
}

function mapStepStatus(status: StepStatus): ProcessStatus {
  switch (status) {
    case "completed":
      return "done"
    case "executing":
      return "running"
    case "awaiting_disambiguation":
    case "awaiting_approval":
    case "approved":
    case "under_review":
      return "attention"
    case "approval_invalidated":
    case "reconciliation_required":
    case "blocked":
      return "blocked"
    case "cancelled":
      return "failed"
    default:
      return "idle"
  }
}

function stepStatusLabel(status: StepStatus): string {
  switch (status) {
    case "completed":
      return "Verified"
    case "executing":
      return "Running"
    case "awaiting_disambiguation":
      return "Choose"
    case "awaiting_approval":
      return "Approve"
    case "approved":
      return "Approved"
    case "under_review":
      return "Review"
    case "approval_invalidated":
      return "Re-approve"
    case "reconciliation_required":
      return "Reconcile"
    case "blocked":
      return "Blocked"
    case "cancelled":
      return "Cancelled"
    default:
      return "Pending"
  }
}

function stepKindVisual(kind: PlanStepCardItem["kind"]): {
  icon: React.ReactNode
  tone: ProcessTone
} {
  switch (kind) {
    case "read":
      return { icon: <FileSearch />, tone: "category-1" }
    case "disambiguate":
      return { icon: <GitFork />, tone: "warning" }
    case "charge":
      return { icon: <Wallet />, tone: "category-5" }
    default:
      return { icon: <PencilLine />, tone: "category-3" }
  }
}

export function ReviewedPlanCard({
  plan,
  busy = false,
  onSelectChoice,
  onApproveStep,
  onExecuteStep,
  onReconcileStep,
  onCancelPlan,
  className,
}: ReviewedPlanCardProps) {
  const vm = deriveReviewedPlanViewModel(plan)
  const [escalationApprover, setEscalationApprover] = useState("")
  const [stepOpenOverrides, setStepOpenOverrides] = useState<Record<string, boolean>>({})

  const openStepTitles = plan.steps
    .filter((step) => step.status !== "completed" && step.status !== "cancelled")
    .map((step) => step.title)

  const branchSummary =
    openStepTitles.length > 0
      ? `${vm.completedCount} of ${vm.totalCount} verified, still open: ${openStepTitles.join(", ")}`
      : `${vm.completedCount} of ${vm.totalCount} verified`

  const hasFooterActions = Boolean(
    vm.canCancelPlan ||
      (vm.canReconcileActiveStep && vm.activeStep) ||
      (vm.canApproveActiveStep && vm.activeStep) ||
      vm.canExecuteActiveStep,
  )

  return (
    <section aria-label={plan.title} className={cn("min-w-0", className)}>
      <ProcessCard>
        <ProcessGroup
          monogram="AI"
          tone={plan.status === "completed" ? "success" : "category-3"}
          title={plan.title}
          summary={`${vm.flowLabel} · Step ${Math.min(vm.completedCount + 1, vm.totalCount)} of ${vm.totalCount} · Checkpoint #${plan.checkpointSequence}`}
          status={mapPlanStatus(plan.status)}
          statusLabel={vm.statusLabel}
          defaultOpen
          bodyClassName="space-y-3"
        >
          {vm.staleApprovalBanner ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-(--panel-radius) bg-warning/10 p-2.5 text-xs text-warning"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{vm.staleApprovalBanner}</span>
            </div>
          ) : null}

          {vm.reconciliationBanner ? (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-(--panel-radius) bg-destructive/10 p-2.5 text-xs text-destructive"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{vm.reconciliationBanner}</span>
            </div>
          ) : null}

          {vm.cancellationBanner ? (
            <div className="flex items-start gap-2 rounded-(--panel-radius) bg-muted/50 p-2.5 text-xs text-muted-foreground">
              <XCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{vm.cancellationBanner}</span>
            </div>
          ) : null}

          <ProcessBranch title={plan.summary} summary={branchSummary}>
            {plan.steps.map((step) => {
              const isActive = vm.activeStep?.stepId === step.stepId
              const visual = stepKindVisual(step.kind)
              const detailParts = [
                step.affectedRecordCount === 1
                  ? "1 record"
                  : `${step.affectedRecordCount} records`,
                step.monetaryLabel,
                step.stockLabel,
              ].filter((part): part is string => Boolean(part))
              const inlineDetail =
                detailParts.length > 0 ? (
                  <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                    {detailParts.map((part, idx) => (
                      <span key={`${step.stepId}-meta-${idx}`} className="whitespace-nowrap">
                        {idx > 0 ? `· ${part}` : part}
                      </span>
                    ))}
                  </span>
                ) : (
                  step.description
                )
              const shouldAutoOpen = isActive || Boolean(step.budgetWarning)
              const isOpen = stepOpenOverrides[step.stepId] ?? shouldAutoOpen

              return (
                <ProcessStep
                  key={step.stepId}
                  icon={visual.icon}
                  iconTone={step.status === "completed" ? "success" : visual.tone}
                  title={`${step.stepIndex + 1}. ${step.title}`}
                  detail={inlineDetail || step.description}
                  status={mapStepStatus(step.status)}
                  statusLabel={stepStatusLabel(step.status)}
                  active={isActive}
                  open={isOpen}
                  onOpenChange={(nextOpen) =>
                    setStepOpenOverrides((prev) => ({ ...prev, [step.stepId]: nextOpen }))
                  }
                >
                  <p className="text-muted-foreground">{step.description}</p>

                  {step.requiredPermissions.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5 text-xs text-muted-foreground">
                      {step.requiredPermissions.map((perm) => (
                        <span
                          key={perm}
                          className="rounded border border-border bg-card px-1.5 py-0.5 font-mono text-xs"
                        >
                          {perm}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  {step.budgetWarning ? (
                    <p className="rounded bg-warning/10 px-2 py-1 text-xs text-warning">
                      {step.budgetWarning}
                    </p>
                  ) : null}

                  {isActive &&
                  step.status === "awaiting_disambiguation" &&
                  step.candidates.length > 0 ? (
                    <div className="space-y-1.5 pt-1">
                      {step.disambiguationPrompt ? (
                        <p className="font-medium text-foreground">
                          {step.disambiguationPrompt}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap gap-1.5">
                        {step.candidates.map((candidate) => (
                          <Button
                            key={candidate.candidateId}
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-auto max-w-full whitespace-normal py-1.5 text-left"
                            disabled={busy || !onSelectChoice}
                            onClick={() =>
                              onSelectChoice?.(step.stepId, candidate.candidateId)
                            }
                          >
                            {candidate.label}
                            {candidate.reference ? ` (${candidate.reference})` : ""}
                          </Button>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {step.recordLinks.length > 0 ? (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {step.recordLinks.map((link) => (
                        <a
                          key={`${link.module}:${link.entityType}:${link.recordId}`}
                          href={link.href}
                          className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                        >
                          <span>{link.label}</span>
                          <ExternalLink className="size-3.5" aria-hidden="true" />
                        </a>
                      ))}
                    </div>
                  ) : null}
                </ProcessStep>
              )
            })}
          </ProcessBranch>

          {vm.requiresEscalationInput ? (
            <div className="space-y-1 pt-1">
              <label
                htmlFor={`plan-escalation-${plan.planId}`}
                className="block text-xs font-medium"
              >
                Escalation approver identity (required over budget)
              </label>
              <Input
                id={`plan-escalation-${plan.planId}`}
                type="text"
                value={escalationApprover}
                onChange={(event) => setEscalationApprover(event.target.value)}
                placeholder="e.g. controller-dave"
                className="text-xs"
              />
            </div>
          ) : null}
        </ProcessGroup>

        {hasFooterActions ? (
          <footer className="flex flex-wrap items-center justify-end gap-2 px-(--panel-padding) py-2.5 bg-muted/20">
            {vm.canCancelPlan ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || !onCancelPlan}
                onClick={() => onCancelPlan?.("cancelled by user")}
              >
                Cancel plan
              </Button>
            ) : null}

            {vm.canReconcileActiveStep && vm.activeStep ? (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={busy || !onReconcileStep}
                onClick={() => onReconcileStep?.(vm.activeStep!.stepId)}
              >
                <RefreshCw className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                Verify receipt
              </Button>
            ) : null}

            {vm.canApproveActiveStep && vm.activeStep ? (
              <Button
                type="button"
                size="sm"
                disabled={
                  busy ||
                  !onApproveStep ||
                  (vm.requiresEscalationInput && !escalationApprover.trim())
                }
                onClick={() =>
                  onApproveStep?.(
                    vm.activeStep!.stepId,
                    vm.requiresEscalationInput
                      ? escalationApprover.trim()
                      : undefined,
                  )
                }
              >
                Approve step
              </Button>
            ) : null}

            {vm.canExecuteActiveStep ? (
              <Button
                type="button"
                size="sm"
                disabled={busy || !onExecuteStep}
                onClick={() => onExecuteStep?.()}
              >
                Run approved step
              </Button>
            ) : null}
          </footer>
        ) : null}
      </ProcessCard>
    </section>
  )
}
