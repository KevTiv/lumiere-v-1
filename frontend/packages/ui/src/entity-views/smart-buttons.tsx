"use client"

import Link from "next/link"
import type { ReactNode } from "react"

import { cn } from "../lib/utils"

export interface SmartButton {
  id: string
  label: string
  /** Related-record count or a read status. `hideWhenZero` hides only a verified numeric zero. */
  count: number | string
  icon?: ReactNode
  /** Where the button goes; give `onClick` instead for something that stays on the page. */
  href?: string
  onClick?: () => void
  /** Hide rather than show "0" for relations that most records never have. */
  hideWhenZero?: boolean
}

export interface SmartButtonsProps {
  buttons: ReadonlyArray<SmartButton>
  /** Prefix for test ids: `{prefix}-{id}`. */
  testIdPrefix: string
  className?: string
}

const buttonClass =
  "inline-flex min-h-(--control-height) min-w-0 max-w-full items-center gap-1.5 rounded-(--control-radius) bg-muted/50 px-2 py-(--control-padding-y) text-start text-sm [overflow-wrap:anywhere] transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"

/**
 * A row of related-record buttons for a record's header ("2 Invoices", "1 Delivery"), each taking
 * you to those records. Presentation only: callers count and link.
 */
export function SmartButtons({ buttons, testIdPrefix, className }: SmartButtonsProps) {
  const shown = buttons.filter((button) => !(button.hideWhenZero && button.count === 0))
  if (shown.length === 0) return null

  return (
    <div className={cn("flex flex-wrap gap-2", className)} data-testid={`${testIdPrefix}-smart-buttons`}>
      {shown.map((button) => {
        const content = (
          <>
            {button.icon ? <span className="shrink-0 text-muted-foreground [&>svg]:size-4">{button.icon}</span> : null}
            <span className="font-semibold tabular-nums">{button.count}</span>
            <span className="text-muted-foreground">{button.label}</span>
          </>
        )
        const testId = `${testIdPrefix}-smart-${button.id}`
        return button.href ? (
          <Link key={button.id} href={button.href} className={buttonClass} data-testid={testId}>
            {content}
          </Link>
        ) : (
          <button
            key={button.id}
            type="button"
            className={buttonClass}
            onClick={button.onClick}
            data-testid={testId}
          >
            {content}
          </button>
        )
      })}
    </div>
  )
}
