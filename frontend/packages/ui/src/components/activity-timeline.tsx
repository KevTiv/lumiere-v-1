"use client"

import type { ComponentProps, ReactNode } from "react"
import { CircleDot, KeyRound, Pencil, Plus, Trash2, type LucideIcon } from "lucide-react"
import type { ActivityKind } from "../lib/audit-log-model"
import { cn } from "../lib/utils"

const KINDS: { readonly [Kind in ActivityKind]: { icon: LucideIcon; tone: string } } = {
  create: { icon: Plus, tone: "bg-success/10 text-success dark:bg-success/20" },
  update: { icon: Pencil, tone: "bg-warning/15 text-warning dark:bg-warning/20" },
  delete: { icon: Trash2, tone: "bg-destructive/10 text-destructive dark:bg-destructive/20" },
  session: { icon: KeyRound, tone: "bg-info/10 text-info dark:bg-info/20" },
  other: { icon: CircleDot, tone: "bg-muted text-muted-foreground" },
}

export function ActivityKindIcon({ kind, className }: { kind: ActivityKind; className?: string }) {
  const { icon: Icon, tone } = KINDS[kind]
  return (
    <span aria-hidden="true" data-activity-kind={kind} className={cn("flex size-7 shrink-0 items-center justify-center rounded-full", tone, className)}>
      <Icon className="size-3.5" />
    </span>
  )
}

/** Vertical event rail. Items connect with a dashed line and may open a new day. */
export function ActivityTimeline({ className, ...props }: ComponentProps<"ol">) {
  return <ol className={cn("min-w-0", className)} {...props} />
}

interface ActivityTimelineItemProps extends ComponentProps<"li"> {
  kind: ActivityKind
  /** Shown above the first event of each day. */
  day?: ReactNode
}

export function ActivityTimelineItem({ kind, day, className, children, ...props }: ActivityTimelineItemProps) {
  return (
    <li className={cn("group/activity min-w-0", className)} {...props}>
      {day && <p className="pb-3 text-xs font-medium text-muted-foreground group-not-first/activity:pt-2">{day}</p>}
      <div className="flex min-w-0 gap-3">
        <div className="flex shrink-0 flex-col items-center">
          <ActivityKindIcon kind={kind} />
          <span aria-hidden="true" className="my-1 w-0 flex-1 border-s border-dashed border-border group-last/activity:hidden" />
        </div>
        <div className="min-w-0 flex-1 pb-(--panel-padding)">{children}</div>
      </div>
    </li>
  )
}

/** Day headings for a newest-first list: a label only where the calendar day changes. */
export function dayHeading(current: Date | null, previous: Date | null | undefined, locale?: string): string | undefined {
  if (!current || (previous && previous.toDateString() === current.toDateString())) return undefined
  return current.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
}
