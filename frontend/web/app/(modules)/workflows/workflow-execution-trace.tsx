"use client"

import { useMemo, useState } from "react"
import { ArrowUp, Check, CircleDot, Clock, GitBranch, ListChecks, Play, Webhook, X } from "lucide-react"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
  type ProcessStatus,
  type ProcessTone,
} from "@lumiere/ui/components/process-tree"
import {
  ProcessTimeline,
  ProcessViewToggle,
  type ProcessTimelineRow,
  type ProcessViewMode,
} from "@lumiere/ui/components/process-timeline"
import { executionTrace, type ExecutionInput } from "./workflow-execution-model"

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
})

function marker(label: string): {
  Icon: typeof Play
  tone: ProcessTone
  status: ProcessStatus
  segmentLabel: string
} {
  switch (label) {
    case "Run started":
      return { Icon: Play, tone: "info", status: "done", segmentLabel: "Started" }
    case "Approved":
    case "Task completed":
    case "Purchase order confirmed":
    case "All parallel tasks completed":
      return { Icon: Check, tone: "success", status: "done", segmentLabel: "Completed" }
    case "Condition checked":
    case "Condition matched":
    case "Condition did not match":
      return { Icon: GitBranch, tone: "category-7", status: "done", segmentLabel: "Condition" }
    case "Parallel tasks started":
      return { Icon: ListChecks, tone: "category-3", status: "done", segmentLabel: "Parallel branch" }
    case "Webhook delivered":
      return { Icon: Webhook, tone: "success", status: "done", segmentLabel: "Webhook" }
    case "Task escalated":
      return { Icon: ArrowUp, tone: "warning", status: "attention", segmentLabel: "Escalated" }
    case "Rejected":
    case "Run cancelled":
    case "Permission denied":
      return { Icon: X, tone: "destructive", status: "failed", segmentLabel: "Stopped" }
    case "Delay elapsed":
      return { Icon: Clock, tone: "warning", status: "done", segmentLabel: "Timer" }
    default:
      return { Icon: CircleDot, tone: "neutral", status: "done", segmentLabel: "Transition" }
  }
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0s"
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function WorkflowExecutionTrace({ versionName, ...input }: ExecutionInput & { versionName: string }) {
  const { entries, partial, waiting } = executionTrace(input)
  const [view, setView] = useState<ProcessViewMode>("tree")

  const timeline = useMemo(() => {
    const dated = entries.map((entry) => entry.at?.getTime() ?? null)
    const validTimes = dated.filter((value): value is number => value != null)
    const hasSpan = validTimes.length >= 2 && Math.max(...validTimes) > Math.min(...validTimes)
    const minTime = hasSpan ? Math.min(...validTimes) : 0
    const maxTime = hasSpan ? Math.max(...validTimes) : Math.max(entries.length, 1)
    const totalRange = Math.max(1, maxTime - minTime)

    const rows: ProcessTimelineRow[] = entries.map((entry, index) => {
      const meta = marker(entry.summary)
      const startPercent = hasSpan && entry.at
        ? ((entry.at.getTime() - minTime) / totalRange) * 84
        : (index / Math.max(entries.length + (waiting ? 1 : 0), 1)) * 84
      const nextTime = hasSpan
        ? dated.slice(index + 1).find((value): value is number => value != null)
        : undefined
      const endPercent = hasSpan && nextTime != null
        ? ((nextTime - minTime) / totalRange) * 84
        : Math.min(92, startPercent + Math.max(10, 84 / Math.max(entries.length + (waiting ? 1 : 0), 1)))
      const route = [entry.from, entry.to].filter(Boolean).join(" → ")

      return {
        id: `entry-${index}`,
        title: entry.summary,
        detail: route || (entry.at ? dateFormat.format(entry.at) : undefined),
        status: meta.status,
        segments: [
          {
            id: `seg-${index}`,
            startPercent,
            widthPercent: Math.max(6, endPercent - startPercent),
            tone: meta.tone,
            label: meta.segmentLabel,
          },
        ],
      }
    })

    if (waiting) {
      rows.push({
        id: "waiting-active",
        title: waiting.name,
        detail: waiting.status,
        status: waiting.status.startsWith("Waiting") ? "running" : "attention",
        statusLabel: waiting.status.startsWith("Waiting") ? undefined : "Waiting",
        segments: [
          {
            id: "seg-waiting",
            startPercent: entries.length > 0 ? 84 : 0,
            widthPercent: entries.length > 0 ? 16 : 100,
            tone: "warning",
            label: waiting.status,
          },
        ],
      })
    }

    const ticks = hasSpan
      ? [
          "0s",
          formatDuration(totalRange * 0.25),
          formatDuration(totalRange * 0.5),
          formatDuration(totalRange * 0.75),
          waiting ? "Now" : formatDuration(totalRange),
        ]
      : ["Start", "Progress", waiting ? "Now" : "End"]

    return {
      rows,
      ticks,
      elapsedLabel: hasSpan ? formatDuration(totalRange) : `${entries.length} step${entries.length === 1 ? "" : "s"}`,
    }
  }, [entries, waiting])

  const groupStatus: ProcessStatus = waiting
    ? "running"
    : partial
      ? "unavailable"
      : entries.some((entry) => marker(entry.summary).status === "failed")
        ? "failed"
        : entries.length > 0
          ? "done"
          : "idle"

  const groupStatusLabel = waiting
    ? waiting.status
    : partial
      ? "Partial"
      : groupStatus === "failed"
        ? "Stopped"
        : groupStatus === "done"
          ? "Completed"
          : "No steps"

  const branchSummary = waiting
    ? `${entries.length} recorded · ${waiting.status}: ${waiting.name}`
    : `${entries.length} recorded step${entries.length === 1 ? "" : "s"} · Times in UTC`

  return (
    <section aria-label="Execution path" className="min-w-0">
      <ProcessCard>
        <ProcessGroup
          monogram="W"
          tone={waiting ? "warning" : groupStatus === "failed" ? "destructive" : "category-3"}
          title="Execution path"
          summary={versionName ? `${versionName} · Times in UTC` : "Times in UTC"}
          status={groupStatus}
          statusLabel={groupStatusLabel}
          defaultOpen
          bodyClassName="space-y-3"
        >
          {partial && (
            <p className="text-xs text-muted-foreground" role="status">
              {entries.length
                ? "Only part of this version’s history is available."
                : "No recorded steps are available for this version."}
            </p>
          )}

          {(entries.length > 0 || waiting) && (
            <ProcessBranch
              title={versionName || "Workflow run"}
              summary={branchSummary}
              bodyMode={view === "tree" ? "tree" : "custom"}
              actions={
                timeline.rows.length > 0 ? (
                  <ProcessViewToggle
                    value={view}
                    onValueChange={setView}
                    testId="workflow-execution-view-toggle"
                  />
                ) : undefined
              }
            >
              {view === "tree" ? (
                <>
                  {entries.map((entry, index) => {
                    const { Icon, tone, status } = marker(entry.summary)
                    const route = [entry.from, entry.to].filter(Boolean).join(" → ")
                    const timestamp = entry.at ? (
                      <time
                        className="tabular-nums"
                        dateTime={entry.at.toISOString()}
                      >
                        {dateFormat.format(entry.at)}
                      </time>
                    ) : null
                    const detail = (
                      <span className="inline-flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        {entry.gap && <span>Earlier steps unavailable</span>}
                        {route && <span>{route}</span>}
                        {timestamp}
                      </span>
                    )

                    return (
                      <ProcessStep
                        key={index}
                        icon={<Icon />}
                        iconTone={tone}
                        title={entry.summary}
                        detail={detail}
                        status={status}
                      />
                    )
                  })}
                  {waiting && (
                    <ProcessStep
                      icon={<Clock />}
                      iconTone="warning"
                      title={waiting.name}
                      detail={waiting.status}
                      status={waiting.status.startsWith("Waiting") ? "running" : "attention"}
                      statusLabel={waiting.status.startsWith("Waiting") ? undefined : "Waiting"}
                      active
                    />
                  )}
                </>
              ) : (
                <ProcessTimeline
                  rows={timeline.rows}
                  ticks={timeline.ticks}
                  elapsedLabel={timeline.elapsedLabel}
                  branchColumnLabel="Step"
                  ariaLabel="Workflow execution timeline"
                  legend={[
                    { label: "Started", tone: "info" },
                    { label: "Condition", tone: "category-7" },
                    { label: "Parallel", tone: "category-3" },
                    { label: "Waiting / Escalated", tone: "warning" },
                    { label: "Completed", tone: "success" },
                    { label: "Stopped", tone: "destructive" },
                  ]}
                />
              )}
            </ProcessBranch>
          )}
        </ProcessGroup>
      </ProcessCard>
    </section>
  )
}
