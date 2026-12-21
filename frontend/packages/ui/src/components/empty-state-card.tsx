import type { ReactNode } from "react"
import { Sparkles } from "lucide-react"

import { cn } from "@lumiere/ui/lib/utils"
import { workspaceStyles } from "../lib/workspace-styles"
import { Button } from "./button"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "./empty"

export interface EmptyStateCardAction {
  label: string
  onClick: () => void
  icon?: ReactNode
  disabled?: boolean
  testId?: string
}

export interface EmptyStateCardAssistantAction {
  label?: string
  onClick: () => void
  testId?: string
}

export interface EmptyStateCardProps {
  icon?: ReactNode
  title: ReactNode
  description?: ReactNode
  /** The one thing to do next. */
  primaryAction?: EmptyStateCardAction
  /** A lesser alternative, e.g. "Import CSV". */
  secondaryAction?: EmptyStateCardAction
  /** Subtle assistant shortcut rendered below the primary/secondary CTAs. */
  assistantAction?: EmptyStateCardAssistantAction
  /** Optional guided lifecycle stages shown as a compact flow preview (e.g. PO -> Receipt -> Bill). */
  workflowSteps?: readonly string[]
  /** "Learn how" line shown under the buttons. */
  hint?: ReactNode
  /** Shown instead of the buttons when the user may not create records. */
  readOnlyMessage?: ReactNode
  /** Smaller padding and type for sub-tabs and side panels. */
  compact?: boolean
  className?: string
  "data-testid"?: string
}

/** Onboarding empty state: icon, why it matters, and what to do first. */
export function EmptyStateCard({
  icon,
  title,
  description,
  primaryAction,
  secondaryAction,
  assistantAction,
  workflowSteps,
  hint,
  readOnlyMessage,
  compact = false,
  className,
  "data-testid": testId,
}: EmptyStateCardProps) {
  const hasButtons = primaryAction != null || secondaryAction != null
  return (
    <Empty
      className={cn("border-0", compact ? "gap-(--item-padding) py-(--group-gap)" : "py-[calc(2*var(--group-gap))]", className)}
      data-testid={testId}
      data-compact={compact || undefined}
    >
      <EmptyHeader>
        {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
        <EmptyTitle className={compact ? undefined : "text-base"}>{title}</EmptyTitle>
        {description ? <EmptyDescription>{description}</EmptyDescription> : null}
      </EmptyHeader>
      {hasButtons || assistantAction || workflowSteps?.length || hint || readOnlyMessage ? (
        <EmptyContent>
          {workflowSteps && workflowSteps.length > 0 ? (
            <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs text-muted-foreground">
              {workflowSteps.map((step, index) => (
                <span key={step} className="inline-flex items-center gap-1.5">
                  <span className="rounded-sm bg-muted px-2 py-0.5 font-medium text-muted-foreground">
                    {step}
                  </span>
                  {index < workflowSteps.length - 1 ? <span aria-hidden="true">→</span> : null}
                </span>
              ))}
            </div>
          ) : null}
          {hasButtons ? (
            <div className={cn(workspaceStyles.actions, "w-full justify-center")}>
              {primaryAction ? (
                <Button
                  size="sm"
                  disabled={primaryAction.disabled}
                  onClick={primaryAction.onClick}
                  data-testid={primaryAction.testId ?? "entity-empty-cta"}
                >
                  {primaryAction.icon}
                  {primaryAction.label}
                </Button>
              ) : null}
              {secondaryAction ? (
                <Button
                  size="sm"
                  variant={primaryAction ? "ghost" : "outline"}
                  disabled={secondaryAction.disabled}
                  onClick={secondaryAction.onClick}
                  data-testid={secondaryAction.testId ?? "entity-empty-secondary-cta"}
                >
                  {secondaryAction.icon}
                  {secondaryAction.label}
                </Button>
              ) : null}
            </div>
          ) : null}
          {assistantAction ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={assistantAction.onClick}
              className="h-auto px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
              data-testid={assistantAction.testId ?? "entity-empty-assistant-cta"}
            >
              <Sparkles className="size-3.5" aria-hidden="true" />
              <span>{assistantAction.label ?? "Or let the assistant draft one"}</span>
            </Button>
          ) : null}
          {readOnlyMessage && !primaryAction ? (
            <p className="text-xs text-muted-foreground" data-testid="entity-empty-read-only">
              {readOnlyMessage}
            </p>
          ) : null}
          {hint ? (
            <p className="text-xs text-muted-foreground" data-testid="entity-empty-hint">
              {hint}
            </p>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  )
}
