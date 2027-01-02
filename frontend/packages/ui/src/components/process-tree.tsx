"use client"

import * as React from "react"
import Link from "next/link"
import { Check, GitBranch } from "lucide-react"

import { cn } from "../lib/utils"

export type ProcessTone =
  | "neutral"
  | "primary"
  | "success"
  | "warning"
  | "info"
  | "destructive"
  | "category-1"
  | "category-2"
  | "category-3"
  | "category-4"
  | "category-5"
  | "category-6"
  | "category-7"

export type ProcessStatus =
  | "done"
  | "running"
  | "attention"
  | "blocked"
  | "failed"
  | "idle"
  | "unavailable"

const TONE_SURFACE_CLASS: Record<ProcessTone, string> = {
  neutral: "bg-muted text-muted-foreground",
  primary: "bg-primary/14 text-primary",
  success: "bg-success/14 text-success",
  warning: "bg-warning/15 text-warning",
  info: "bg-info/14 text-info",
  destructive: "bg-destructive/14 text-destructive",
  "category-1": "bg-category-1/15 text-category-1",
  "category-2": "bg-category-2/15 text-category-2",
  "category-3": "bg-category-3/15 text-category-3",
  "category-4": "bg-category-4/15 text-category-4",
  "category-5": "bg-category-5/15 text-category-5",
  "category-6": "bg-category-6/15 text-category-6",
  "category-7": "bg-category-7/15 text-category-7",
}

function useControllableOpen(
  controlledOpen: boolean | undefined,
  defaultOpen: boolean,
  onOpenChange?: (open: boolean) => void,
) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen)
  const isControlled = controlledOpen !== undefined
  const open = isControlled ? controlledOpen : uncontrolledOpen

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next)
      onOpenChange?.(next)
    },
    [isControlled, onOpenChange],
  )

  return [open, setOpen] as const
}

export interface ProcessSectionProps {
  title?: React.ReactNode
  meta?: React.ReactNode
  actions?: React.ReactNode
  className?: string
  testId?: string
  children: React.ReactNode
}

/**
 * Optional section wrapper pairing a quiet heading + right-side meta/actions
 * with one or more `ProcessCard` surfaces.
 */
export function ProcessSection({
  title,
  meta,
  actions,
  className,
  testId,
  children,
}: ProcessSectionProps) {
  return (
    <div data-slot="process-section" data-testid={testId} className={cn("space-y-2.5 min-w-0", className)}>
      {(title || meta || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5 min-w-0">
            {title && (
              <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                {title}
              </h3>
            )}
            {meta && <span className="text-xs text-muted-foreground">{meta}</span>}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </div>
  )
}

export interface ProcessCardProps extends React.ComponentProps<"div"> {
  testId?: string
}

/**
 * Unified Quiet-Precision surface containing one or more `ProcessGroup` rows
 * separated by subtle hairlines instead of nested card borders.
 */
export function ProcessCard({ className, testId, ...props }: ProcessCardProps) {
  return (
    <div
      data-slot="process-card"
      data-testid={testId}
      className={cn(
        "ui-surface ui-process-card min-w-0 overflow-hidden rounded-(--panel-radius) border border-border bg-card text-card-foreground divide-y divide-divider",
        className,
      )}
      {...props}
    />
  )
}

export interface ProcessStatusBadgeProps {
  status: ProcessStatus
  label?: string
  className?: string
  testId?: string
}

/**
 * Standardized right-rail status indicator for `ProcessGroup` and `ProcessStep`.
 * Only renders `done` when backed by verified authoritative state.
 */
export function ProcessStatusBadge({
  status,
  label,
  className,
  testId,
}: ProcessStatusBadgeProps) {
  if (status === "done") {
    return (
      <span
        data-slot="process-status"
        data-status="done"
        data-testid={testId}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full bg-success/14 px-2.5 py-0.5 text-xs font-medium text-success",
          className,
        )}
      >
        <Check className="size-3 shrink-0" aria-hidden="true" />
        <span>{label ?? "Done"}</span>
      </span>
    )
  }

  if (status === "running") {
    return (
      <span
        data-slot="process-status"
        data-status="running"
        data-testid={testId}
        className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground", className)}
      >
        {label ? <span>{label}</span> : <span className="sr-only">Running</span>}
        <svg
          className="size-4 shrink-0 motion-safe:animate-spin"
          viewBox="0 0 16 16"
          fill="none"
          aria-hidden="true"
        >
          <circle cx="8" cy="8" r="6" className="stroke-border" strokeWidth="2" />
          <path
            d="M14 8a6 6 0 0 0-6-6"
            className="stroke-info"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </span>
    )
  }

  if (status === "attention") {
    return (
      <span
        data-slot="process-status"
        data-status="attention"
        data-testid={testId}
        className={cn(
          "inline-flex shrink-0 items-center rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-medium text-warning",
          className,
        )}
      >
        {label ?? "Review"}
      </span>
    )
  }

  if (status === "blocked" || status === "failed") {
    return (
      <span
        data-slot="process-status"
        data-status={status}
        data-testid={testId}
        className={cn(
          "inline-flex shrink-0 items-center rounded-full bg-destructive/14 px-2.5 py-0.5 text-xs font-medium text-destructive",
          className,
        )}
      >
        {label ?? (status === "failed" ? "Failed" : "Blocked")}
      </span>
    )
  }

  if (status === "unavailable") {
    return (
      <span
        data-slot="process-status"
        data-status="unavailable"
        data-testid={testId}
        className={cn(
          "inline-flex shrink-0 items-center rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-muted-foreground",
          className,
        )}
      >
        {label ?? "Unavailable"}
      </span>
    )
  }

  return (
    <span
      data-slot="process-status"
      data-status="idle"
      data-testid={testId}
      className={cn("inline-flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground", className)}
    >
      <span className="size-2 shrink-0 rounded-full border border-border" aria-hidden="true" />
      <span>{label ?? "Queued"}</span>
    </span>
  )
}

export interface ProcessGroupProps {
  /** Short 1-2 character squircle monogram (e.g. "A", "AI", "12"). */
  monogram?: string
  /** Optional leading icon instead of a text monogram. */
  icon?: React.ReactNode
  tone?: ProcessTone
  title: React.ReactNode
  /** Inline muted status summary displayed directly beside the title. */
  summary?: React.ReactNode
  /** Optional right-rail status badge on the group header itself. */
  status?: ProcessStatus
  statusLabel?: string
  /** Sibling quick-action buttons/links aligned on the right edge (never nested inside the toggle button). */
  actions?: React.ReactNode
  collapsible?: boolean
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  className?: string
  bodyClassName?: string
  testId?: string
  children?: React.ReactNode
}

/**
 * Top-level entity/module/period row inside a `ProcessCard`.
 * Idle groups stay compact on one row; active groups expand to reveal `ProcessBranch` trees.
 */
export function ProcessGroup({
  monogram,
  icon,
  tone = "neutral",
  title,
  summary,
  status,
  statusLabel,
  actions,
  collapsible,
  defaultOpen = true,
  open: controlledOpen,
  onOpenChange,
  className,
  bodyClassName,
  testId,
  children,
}: ProcessGroupProps) {
  const hasBody = React.Children.count(children) > 0
  const isCollapsible = collapsible ?? hasBody
  const [open, setOpen] = useControllableOpen(controlledOpen, defaultOpen, onOpenChange)
  const contentId = React.useId()

  const leadingBadge = (monogram || icon) && (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold [&_svg:not([class*='size-'])]:size-3.5",
        TONE_SURFACE_CLASS[tone],
      )}
    >
      {icon ?? monogram}
    </span>
  )

  const labelBlock = (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-start">
      <span className="text-sm font-semibold text-foreground break-words">{title}</span>
      {summary != null && summary !== "" && (
        <span className="text-xs text-muted-foreground break-words">{summary}</span>
      )}
    </span>
  )

  return (
    <div data-slot="process-group" data-testid={testId} className={cn("min-w-0", className)}>
      <div className="flex min-w-0 items-center justify-between gap-3 px-(--panel-padding) py-3">
        {isCollapsible && hasBody ? (
          <button
            type="button"
            data-slot="process-group-trigger"
            aria-expanded={open}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
            className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md text-start transition-colors hover:bg-muted/45 -mx-1.5 -my-1 px-1.5 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          >
            {leadingBadge}
            {labelBlock}
          </button>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {leadingBadge}
            {labelBlock}
          </div>
        )}

        {(status || actions) && (
          <div className="flex shrink-0 items-center gap-2">
            {status && <ProcessStatusBadge status={status} label={statusLabel} />}
            {actions}
          </div>
        )}
      </div>

      {hasBody && (!isCollapsible || open) && (
        <div
          id={contentId}
          data-slot="process-group-body"
          className={cn("px-(--panel-padding) pb-(--panel-padding) pt-0", bodyClassName)}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export interface ProcessBranchProps {
  /** Branch icon (defaults to a subtle `GitBranch`). */
  icon?: React.ReactNode
  title: React.ReactNode
  /** Aggregate progress summary (e.g. "2 of 4 ready, still open: Bank rec, VAT"). */
  summary?: React.ReactNode
  /** Right-aligned header controls (e.g. `ProcessViewToggle`, Sync/Stop buttons). */
  actions?: React.ReactNode
  /**
   * `"tree"` (default) wraps `children` in a semantic `<ul role="list">` with curved connectors.
   * `"custom"` renders `children` directly (useful when toggling to `<ProcessTimeline />`).
   */
  bodyMode?: "tree" | "custom"
  className?: string
  testId?: string
  children: React.ReactNode
}

/**
 * Indented workflow/orchestration branch inside a `ProcessGroup` (or standalone in a `ProcessCard`).
 */
export function ProcessBranch({
  icon,
  title,
  summary,
  actions,
  bodyMode = "tree",
  className,
  testId,
  children,
}: ProcessBranchProps) {
  return (
    <div
      data-slot="process-branch"
      data-testid={testId}
      className={cn("min-w-0 ps-0 @min-[28rem]/process-card:ps-[2.125rem]", className)}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1.5 py-1.5">
        <div className="flex min-w-0 flex-1 items-start gap-2">
          <span
            aria-hidden="true"
            className="mt-0.5 inline-flex shrink-0 items-center text-muted-foreground [&_svg:not([class*='size-'])]:size-3.5"
          >
            {icon ?? <GitBranch />}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <span className="text-sm font-medium leading-snug text-foreground break-words">
              {title}
            </span>
            {summary != null && summary !== "" && (
              <span className="text-xs leading-snug text-muted-foreground break-words">
                {summary}
              </span>
            )}
          </div>
        </div>
        {actions && <div className="flex shrink-0 items-center gap-1.5">{actions}</div>}
      </div>

      {bodyMode === "tree" ? (
        <ul role="list" className="ui-process-tree-list mt-1">
          {children}
        </ul>
      ) : (
        <div className="mt-2 min-w-0">{children}</div>
      )}
    </div>
  )
}

export interface ProcessStepProps {
  icon?: React.ReactNode
  iconTone?: ProcessTone
  title: React.ReactNode
  /** Inline muted live activity or sub-status shown beside the step title. */
  detail?: React.ReactNode
  status: ProcessStatus
  statusLabel?: string
  /** Optional sibling controls aligned next to the status rail. */
  actions?: React.ReactNode
  /** Link-out target when this step navigates to another record/module rather than expanding inline. */
  href?: string
  /** Optional click handler for non-drawer actions (e.g. opening a dialog or switching a tab). */
  onClick?: () => void
  /** Optional inline expandable drawer content rendered directly under the step row. */
  children?: React.ReactNode
  /** When false, renders `children` inline without a toggle button (useful for read-only review panels). */
  collapsible?: boolean
  defaultOpen?: boolean
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** Highlights the currently active step subtly. */
  active?: boolean
  /** Optional raw domain status preserved on `data-status` for test/analytics selectors. */
  dataStatus?: string
  /** Optional extra `data-*` attributes forwarded to the `<li>` element. */
  dataAttributes?: Record<`data-${string}`, string | undefined>
  className?: string
  drawerClassName?: string
  testId?: string
}

/**
 * Single child step connected to its parent `ProcessBranch` via curved tree rails.
 * Supports both inline expandable drawers (`children`) and link-out navigation (`href`).
 */
export function ProcessStep({
  icon,
  iconTone = "neutral",
  title,
  detail,
  status,
  statusLabel,
  actions,
  href,
  onClick,
  children,
  collapsible = true,
  defaultOpen = false,
  open: controlledOpen,
  onOpenChange,
  active = false,
  dataStatus,
  dataAttributes,
  className,
  drawerClassName,
  testId,
}: ProcessStepProps) {
  const hasDrawer = React.Children.count(children) > 0
  const isCollapsibleDrawer = hasDrawer && collapsible
  const [open, setOpen] = useControllableOpen(controlledOpen, defaultOpen, onOpenChange)
  const drawerId = React.useId()

  const mainContent = (
    <>
      {icon && (
        <span
          aria-hidden="true"
          className={cn(
            "mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-md [&_svg:not([class*='size-'])]:size-3.5",
            TONE_SURFACE_CLASS[iconTone],
          )}
        >
          {icon}
        </span>
      )}
      <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5 gap-y-0.5 text-start">
        <span className="text-sm font-medium leading-snug text-foreground break-words">{title}</span>
        {detail != null && detail !== "" && (
          <span className="text-xs leading-snug text-muted-foreground break-words">{detail}</span>
        )}
      </span>
    </>
  )

  const rowShellClass = cn(
    "flex min-w-0 items-start justify-between gap-3 rounded-md px-2 py-1.5 transition-colors",
    (active || (isCollapsibleDrawer && open)) && "bg-primary/6",
  )

  const triggerClass =
    "flex min-w-0 flex-1 items-start gap-2.5 rounded-md text-start transition-colors hover:bg-muted/45 -mx-1.5 -my-1 px-1.5 py-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"

  let primaryNode: React.ReactNode
  if (isCollapsibleDrawer) {
    primaryNode = (
      <button
        type="button"
        data-slot="process-step-trigger"
        aria-expanded={open}
        aria-controls={drawerId}
        aria-current={active ? "step" : undefined}
        onClick={() => {
          setOpen(!open)
          onClick?.()
        }}
        className={triggerClass}
      >
        {mainContent}
      </button>
    )
  } else if (href) {
    primaryNode = (
      <Link
        href={href}
        data-slot="process-step-trigger"
        aria-current={active ? "step" : undefined}
        onClick={onClick}
        className={triggerClass}
      >
        {mainContent}
      </Link>
    )
  } else if (onClick) {
    primaryNode = (
      <button
        type="button"
        data-slot="process-step-trigger"
        aria-current={active ? "step" : undefined}
        onClick={onClick}
        className={triggerClass}
      >
        {mainContent}
      </button>
    )
  } else {
    primaryNode = (
      <div
        aria-current={active ? "step" : undefined}
        className="flex min-w-0 flex-1 items-start gap-2.5"
      >
        {mainContent}
      </div>
    )
  }

  return (
    <li
      data-slot="process-step"
      data-status={dataStatus ?? status}
      data-testid={testId}
      {...dataAttributes}
      className={cn("ui-process-tree-item min-w-0", className)}
    >
      <div className={rowShellClass}>
        {primaryNode}
        <div className="mt-0.5 flex shrink-0 items-center gap-2.5">
          {actions}
          <span
            className={cn(
              "inline-flex justify-end",
              actions && "@min-[28rem]/process-card:min-w-[4.75rem]",
            )}
          >
            <ProcessStatusBadge status={status} label={statusLabel} />
          </span>
        </div>
      </div>

      {hasDrawer && (!isCollapsibleDrawer || open) && (
        <div
          id={drawerId}
          data-slot="process-step-drawer"
          className={cn(
            "ms-2 mt-1.5 mb-2 overflow-x-auto rounded-(--panel-radius) border border-border bg-muted/30 p-3 text-xs space-y-2.5",
            drawerClassName,
          )}
        >
          {children}
        </div>
      )}
    </li>
  )
}
