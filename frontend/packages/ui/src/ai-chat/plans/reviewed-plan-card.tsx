"use client"

import { useState } from "react"
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  ShieldAlert,
  XCircle,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  deriveReviewedPlanViewModel,
  type ReviewedPlanCardData,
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

const TONE_CLASSES = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-blue-500/10 text-blue-700 dark:text-blue-300",
  warning: "bg-amber-500/10 text-amber-700 dark:text-amber-300",
  danger: "bg-destructive/10 text-destructive",
  success: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
} as const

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

  return (
    <section
      aria-label={plan.title}
      className={cn(
        "rounded-lg border border-border bg-card p-4 text-card-foreground shadow-sm space-y-3",
        className,
      )}
    >
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="font-medium uppercase tracking-wide">
              {vm.flowLabel}
            </span>
            <span>·</span>
            <span>
              Step {Math.min(vm.completedCount + 1, vm.totalCount)} of{" "}
              {vm.totalCount}
            </span>
            <span>·</span>
            <span>Checkpoint #{plan.checkpointSequence}</span>
          </div>
          <h3 className="text-sm font-semibold">{plan.title}</h3>
          <p className="text-xs text-muted-foreground">{plan.summary}</p>
        </div>
        <span
          className={cn(
            "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
            TONE_CLASSES[vm.statusTone],
          )}
        >
          {vm.statusLabel}
        </span>
      </header>

      {vm.staleApprovalBanner ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-200"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{vm.staleApprovalBanner}</span>
        </div>
      ) : null}

      {vm.reconciliationBanner ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2.5 text-xs text-destructive"
        >
          <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{vm.reconciliationBanner}</span>
        </div>
      ) : null}

      {vm.cancellationBanner ? (
        <div className="flex items-start gap-2 rounded-md border border-border bg-muted/50 p-2.5 text-xs text-muted-foreground">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{vm.cancellationBanner}</span>
        </div>
      ) : null}

      <ol className="space-y-2">
        {plan.steps.map((step) => {
          const isActive = vm.activeStep?.stepId === step.stepId
          return (
            <li
              key={step.stepId}
              className={cn(
                "rounded-md border p-3 text-xs space-y-2",
                isActive ? "border-primary/50 bg-accent/20" : "border-border/70",
              )}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-1.5 font-medium">
                    {step.status === "completed" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                    ) : null}
                    <span>
                      {step.stepIndex + 1}. {step.title}
                    </span>
                  </div>
                  <p className="text-muted-foreground">{step.description}</p>
                </div>
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium">
                  {step.status.replaceAll("_", " ")}
                </span>
              </div>

              <div className="flex flex-wrap gap-1.5 text-[11px] text-muted-foreground">
                <span className="rounded bg-muted/70 px-1.5 py-0.5">
                  {step.affectedRecordCount === 1
                    ? "1 record"
                    : `${step.affectedRecordCount} records`}
                </span>
                {step.monetaryLabel ? (
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 font-medium text-foreground">
                    {step.monetaryLabel}
                  </span>
                ) : null}
                {step.stockLabel ? (
                  <span className="rounded bg-muted/70 px-1.5 py-0.5 font-medium text-foreground">
                    {step.stockLabel}
                  </span>
                ) : null}
                {step.requiredPermissions.map((perm) => (
                  <span
                    key={perm}
                    className="rounded border border-border px-1.5 py-0.5 font-mono text-[10px]"
                  >
                    {perm}
                  </span>
                ))}
              </div>

              {step.budgetWarning ? (
                <p className="rounded bg-amber-500/10 px-2 py-1 text-[11px] text-amber-800 dark:text-amber-200">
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
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                    >
                      <span>{link.label}</span>
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  ))}
                </div>
              ) : null}
            </li>
          )
        })}
      </ol>

      {vm.requiresEscalationInput ? (
        <div className="space-y-1">
          <label
            htmlFor={`plan-escalation-${plan.planId}`}
            className="block text-xs font-medium"
          >
            Escalation approver identity (required over budget)
          </label>
          <input
            id={`plan-escalation-${plan.planId}`}
            type="text"
            value={escalationApprover}
            onChange={(event) => setEscalationApprover(event.target.value)}
            placeholder="e.g. controller-dave"
            className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs"
          />
        </div>
      ) : null}

      <footer className="flex flex-wrap items-center justify-end gap-2 pt-1">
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
            <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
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
    </section>
  )
}
