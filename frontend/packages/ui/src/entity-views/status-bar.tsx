"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import { Check } from "lucide-react"

import { cn } from "../lib/utils"
import { Badge } from "../components/badge"
import { ExplainPopover } from "../components/contextual-help"
import type { BadgeVariant } from "../lib/entity-view-types"

export interface StatusBarStep {
  id: string
  label: string
  /** Optional plain-language explanation of what this stage represents. */
  description?: string
}

export interface StatusBarProps {
  /** The stages a record moves through, in order. */
  steps: ReadonlyArray<StatusBarStep>
  /** Id of the stage the record is in. A value outside `steps` leaves every stage upcoming. */
  current: string
  /**
   * A state outside the normal flow (cancelled, rejected). Stages are muted and this is shown
   * after them instead of a current stage.
   */
  terminal?: { label: string; variant?: BadgeVariant }
  className?: string
}

/**
 * The stages of a record as a connected lifecycle rail: finished ones are ticked, the current
 * one is highlighted, and the rest are muted. Preserves all data-testid & data-state contracts.
 */
export function StatusBar({ steps, current, terminal, className }: StatusBarProps) {
  useTranslation()
  const currentIndex = terminal ? -1 : steps.findIndex((step) => step.id === current)

  return (
    <ol
      aria-label={i18n.t("settings.import.status")}
      data-testid="status-bar"
      className={cn(
        "inline-flex max-w-full flex-wrap items-center gap-1 text-xs [overflow-wrap:anywhere]",
        className,
      )}
    >
      {steps.map((step, index) => {
        const state =
          currentIndex === -1 ? "upcoming" : index < currentIndex ? "done" : index === currentIndex ? "current" : "upcoming"
        return (
          <li
            key={step.id}
            data-testid={`status-bar-step-${step.id}`}
            data-state={state}
            aria-current={state === "current" ? "step" : undefined}
            className="inline-flex min-w-0 max-w-full items-center gap-1"
          >
            {index > 0 ? (
              <span
                aria-hidden="true"
                className={cn(
                  "h-[1.5px] min-w-4 flex-1 transition-colors",
                  state === "done" || state === "current" ? "bg-primary" : "bg-divider",
                )}
              />
            ) : null}
            <span
              className={cn(
                "inline-flex min-w-0 items-center gap-1.5 rounded-(--control-radius) px-2 py-1 font-medium transition-colors",
                state === "current" && "bg-primary text-primary-foreground",
                state === "done" && "text-primary",
                state === "upcoming" && "text-muted-foreground",
              )}
            >
              {state === "done" ? (
                <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
                  <Check className="size-3" aria-hidden="true" />
                </span>
              ) : state === "current" ? (
                <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] border-primary bg-card ring-3 ring-primary/20">
                  <span className="size-2 rounded-full bg-primary" aria-hidden="true" />
                </span>
              ) : (
                <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full border-[1.5px] border-ctl-border bg-card" aria-hidden="true" />
              )}
              <span>{step.label}</span>
              {step.description ? (
                <ExplainPopover
                  title={step.label}
                  description={step.description}
                  icon="info"
                />
              ) : null}
            </span>
          </li>
        )
      })}
      {terminal ? (
        <li data-testid="status-bar-terminal" aria-current="step" className="ml-2 shrink-0">
          <Badge variant={terminal.variant ?? "destructive"} className="px-2 py-0.5 text-xs">
            {terminal.label}
          </Badge>
        </li>
      ) : null}
    </ol>
  )
}
