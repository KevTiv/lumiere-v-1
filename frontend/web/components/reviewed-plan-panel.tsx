"use client"

import { useState } from "react"
import { AlertTriangle, RefreshCw } from "lucide-react"

import { ReviewedPlanCard } from "@/components/ai-chat/plans/reviewed-plan-card"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import {
  extractReviewedPlanFromResponse,
  useReviewedPlanAction,
  useReviewedPlans,
  type ReviewedPlanActionPayload,
  type ReviewedPlanDto,
} from "@lumiere/query-hooks/hooks/reviewed-plans"

import {
  formatFlowBadgeLabel,
  mapReviewedPlanToCardData,
} from "@/lib/document-triage-model"

export interface ReviewedPlanPanelProps {
  /** Single-plan mode: renders this specific plan and notifies caller on updates. */
  plan?: ReviewedPlanDto | null
  onPlanChange?: (plan: ReviewedPlanDto) => void
  /** List mode: loads and displays the actor's active reviewed plans for this company. */
  companyId?: number | null
  /** Optional section heading override in list mode. */
  title?: string
  /** Optional callback fired when any plan reaches terminal "completed" state. */
  onCompleted?: (plan: ReviewedPlanDto) => void
  className?: string
}

interface SinglePlanRunnerProps {
  plan: ReviewedPlanDto
  onPlanChange?: (plan: ReviewedPlanDto) => void
  onCompleted?: (plan: ReviewedPlanDto) => void
}

function SinglePlanRunner({
  plan,
  onPlanChange,
  onCompleted,
}: SinglePlanRunnerProps) {
  const actionMutation = useReviewedPlanAction()
  const [actionError, setActionError] = useState<string | null>(null)
  const [statusNote, setStatusNote] = useState<string | null>(null)

  const dispatchAction = async (action: ReviewedPlanActionPayload) => {
    setActionError(null)
    setStatusNote(null)
    try {
      const response = await actionMutation.mutateAsync({
        companyId: plan.companyId,
        planId: plan.planId,
        action,
      })
      const updated = extractReviewedPlanFromResponse(response)
      onPlanChange?.(updated)

      if (response.kind === "resumed") {
        if (response.result.staleApprovalReason) {
          setStatusNote(response.result.staleApprovalReason)
        } else if (response.result.recoveredStepIds.length > 0) {
          setStatusNote(
            `Recovered ${response.result.recoveredStepIds.length} completed step(s) from verified receipts.`,
          )
        }
      } else if (response.kind === "execution") {
        if (response.result.outcome === "recovered_from_receipt") {
          setStatusNote("Step outcome was recovered from an authoritative receipt.")
        } else if (
          response.result.outcome === "blocked" ||
          response.result.outcome === "stale_approval_blocked" ||
          response.result.outcome === "reconciliation_required"
        ) {
          setActionError(response.result.reason)
        }
      }

      if (updated.status === "completed") {
        onCompleted?.(updated)
      }
    } catch (error) {
      setActionError(
        error instanceof Error
          ? error.message
          : "Unable to update the reviewed plan.",
      )
    }
  }

  const cardData = mapReviewedPlanToCardData(plan)
  const isTerminal = plan.status === "completed" || plan.status === "cancelled"

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-(--panel-radius) border border-border bg-card px-(--panel-pad) py-(--row-pad)">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span className="inline-flex items-center rounded-(--control-radius) border border-border bg-muted px-2 py-0.5 font-medium text-foreground">
            {formatFlowBadgeLabel(plan.flow)}
          </span>
          <span className="font-mono text-foreground">{plan.planId}</span>
        </div>
        {!isTerminal ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={actionMutation.isPending}
            onClick={() => void dispatchAction({ kind: "resume" })}
          >
            <RefreshCw
              className={cn(
                "mr-1.5 h-3.5 w-3.5",
                actionMutation.isPending && "animate-spin",
              )}
            />
            Sync checkpoint
          </Button>
        ) : null}
      </div>

      {actionError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-(--panel-radius) border border-destructive bg-destructive/10 p-(--panel-pad) text-xs text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{actionError}</span>
        </div>
      ) : null}

      {statusNote ? (
        <div
          role="status"
          className="rounded-(--panel-radius) border border-info bg-info/10 p-(--panel-pad) text-xs text-info"
        >
          {statusNote}
        </div>
      ) : null}

      <ReviewedPlanCard
        plan={cardData}
        busy={actionMutation.isPending}
        onSelectChoice={(stepId, candidateId) =>
          dispatchAction({
            kind: "select_choice",
            step_id: stepId,
            candidate_id: candidateId,
          })
        }
        onApproveStep={(stepId, escalationApprover) =>
          dispatchAction({
            kind: "approve_step",
            step_id: stepId,
            ...(escalationApprover
              ? { escalation_approver: escalationApprover }
              : {}),
          })
        }
        onExecuteStep={() => {
          const activeStep = plan.steps[plan.currentStepIndex]
          if (!activeStep) return
          return dispatchAction({
            kind: "execute_step",
            step_id: activeStep.stepId,
          })
        }}
        onReconcileStep={(stepId) =>
          dispatchAction({
            kind: "reconcile_step",
            step_id: stepId,
          })
        }
        onCancelPlan={(reason) =>
          dispatchAction({
            kind: "cancel",
            reason,
          })
        }
      />
    </div>
  )
}

export function ReviewedPlanPanel({
  plan,
  onPlanChange,
  companyId,
  title = "Reviewed plans",
  onCompleted,
  className,
}: ReviewedPlanPanelProps) {
  const isSingleMode = plan !== undefined
  const plansQuery = useReviewedPlans(companyId, !isSingleMode)
  const [localOverrides, setLocalOverrides] = useState<
    Record<string, ReviewedPlanDto>
  >({})

  if (isSingleMode) {
    if (!plan) return null
    return (
      <div className={cn("min-w-0", className)} data-testid="reviewed-plan-panel">
        <SinglePlanRunner
          plan={plan}
          onPlanChange={onPlanChange}
          onCompleted={onCompleted}
        />
      </div>
    )
  }

  const validCompany =
    typeof companyId === "number" &&
    Number.isSafeInteger(companyId) &&
    companyId > 0

  if (!validCompany) {
    return (
      <section
        className={cn(
          "rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-sm text-muted-foreground",
          className,
        )}
        data-testid="reviewed-plan-panel"
      >
        Select an active operating company to view your reviewed plans.
      </section>
    )
  }

  const plans = (plansQuery.data ?? []).map(
    (item) => localOverrides[item.planId] ?? item,
  )

  return (
    <section
      aria-label={title}
      className={cn(
        "min-w-0 space-y-4 rounded-(--panel-radius) border border-border bg-card p-(--panel-pad) text-card-foreground",
        className,
      )}
      data-testid="reviewed-plan-panel"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
        <div className="space-y-0.5">
          <h2 className="text-base font-semibold text-foreground">{title}</h2>
          <p className="text-xs text-muted-foreground">
            Review, approve, execute, and verify persisted multi-step ERP plans.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={plansQuery.isFetching}
          onClick={() => void plansQuery.refetch()}
        >
          <RefreshCw
            className={cn(
              "mr-1.5 h-3.5 w-3.5",
              plansQuery.isFetching && "animate-spin",
            )}
          />
          Refresh
        </Button>
      </header>

      {plansQuery.isLoading ? (
        <div
          role="status"
          className="rounded-(--panel-radius) border border-border bg-muted/40 p-(--panel-pad) text-sm text-muted-foreground"
        >
          Loading reviewed plans…
        </div>
      ) : plansQuery.isError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-(--panel-radius) border border-destructive bg-destructive/10 p-(--panel-pad) text-sm text-destructive"
        >
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>
            {plansQuery.error instanceof Error
              ? plansQuery.error.message
              : "Failed to load reviewed plans."}
          </span>
        </div>
      ) : plans.length === 0 ? (
        <div className="rounded-(--panel-radius) border border-border bg-muted/30 p-(--panel-pad) text-sm text-muted-foreground">
          No active reviewed plans for this company yet.
        </div>
      ) : (
        <div className="space-y-4">
          {plans.map((item) => (
            <SinglePlanRunner
              key={item.planId}
              plan={item}
              onPlanChange={(updated) => {
                setLocalOverrides((prev) => ({
                  ...prev,
                  [updated.planId]: updated,
                }))
                onPlanChange?.(updated)
              }}
              onCompleted={onCompleted}
            />
          ))}
        </div>
      )}
    </section>
  )
}
