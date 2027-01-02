"use client"

import { useId, useState } from "react"
import { Activity, GitBranch, HelpCircle } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from "@lumiere/ui/components/process-tree"
import { RecordGraph, type RecordGraphNode } from "@/lib/record-graph/record-graph"
import { eventKindLabel, questionStatusLabel, runStatusLabel } from "./enum-labels"
import type { RunLifecycleView } from "./run-lifecycle"
import { recordedRunLineage } from "./run-lineage"

export function RunLineagePanel({
  data,
  onOpenRun,
  onCompareRun,
}: {
  data: RunLifecycleView
  onOpenRun: (id: number) => void
  onCompareRun?: (id: number) => void
}) {
  const { t } = useTranslation()
  const activityId = useId()
  const [open, setOpen] = useState(false)
  const [displayMode, setDisplayMode] = useState<"graph" | "tree">("graph")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const items = recordedRunLineage(data)
  if (!items.length) return null

  const title = t("aiHarness.runLineage.title")
  const rootId = `run:${data.runId}`
  const nodes: RecordGraphNode[] = [{
    id: rootId,
    title: t("aiHarness.runLifecycle.runNumber", { id: data.runId }),
    subtitle: runStatusLabel(t, data.state),
    column: 0,
  }, ...items.map((item): RecordGraphNode => {
    if (item.kind === "followUp") return {
      id: item.id,
      title: t("aiHarness.runLifecycle.runNumber", { id: item.runId }),
      subtitle: t("aiHarness.runLineage.promotedFollowUp"),
      column: 2,
    }
    if (item.kind === "question") return {
      id: item.id,
      title: `${t("aiHarness.runLifecycle.fields.question")} #${item.data.id}`,
      subtitle: questionStatusLabel(t, item.data.status),
      column: 1,
      tone: item.data.required ? "warning" : "neutral",
    }
    return {
      id: item.id,
      title: eventKindLabel(t, item.data.eventKind),
      subtitle: item.data.cursor == null ? undefined : t("aiHarness.runLifecycle.cursor", { cursor: item.data.cursor }),
      column: 1,
    }
  })]
  const selected = items.find((item) => item.id === selectedId)
  const edges = items.map((item) => ({ id: item.id, source: rootId, target: item.id }))

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-expanded={open}
        aria-controls={open ? activityId : undefined}
        data-testid="run-activity-toggle"
        onClick={() => setOpen((value) => !value)}
      >
        <GitBranch aria-hidden />
        {t("aiHarness.runLineage.activity")}
      </Button>
      {open && (
        <div id={activityId} className="min-w-0 w-full space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("aiHarness.runLineage.description")}</p>
            <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5 text-xs" role="group" aria-label={title}>
              <button
                type="button"
                aria-pressed={displayMode === "graph"}
                onClick={() => setDisplayMode("graph")}
                className={`min-h-6 rounded-sm px-2.5 py-0.5 font-medium transition-colors ${displayMode === "graph" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
              >
                Graph
              </button>
              <button
                type="button"
                aria-pressed={displayMode === "tree"}
                onClick={() => setDisplayMode("tree")}
                className={`min-h-6 rounded-sm px-2.5 py-0.5 font-medium transition-colors ${displayMode === "tree" ? "bg-card text-foreground shadow-2xs" : "text-muted-foreground hover:text-foreground"}`}
              >
                Tree
              </button>
            </div>
          </div>

          {displayMode === "tree" ? (
            <ProcessCard>
              <ProcessGroup
                monogram="AI"
                tone="category-3"
                title={t("aiHarness.runLifecycle.runNumber", { id: data.runId })}
                summary={runStatusLabel(t, data.state)}
                defaultOpen
              >
                <ProcessBranch title={title} summary={`${items.length} recorded`}>
                  {items.map((item) => {
                    if (item.kind === "followUp") {
                      return (
                        <ProcessStep
                          key={item.id}
                          icon={<GitBranch />}
                          iconTone="category-1"
                          title={t("aiHarness.runLifecycle.runNumber", { id: item.runId })}
                          detail={t("aiHarness.runLineage.promotedFollowUp")}
                          status="done"
                          statusLabel="Follow-up"
                          actions={
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button type="button" size="sm" variant="outline" onClick={() => onOpenRun(item.runId)}>
                                {t("aiHarness.runLineage.openFollowUp")}
                              </Button>
                              {onCompareRun && (
                                <Button type="button" size="sm" variant="outline" onClick={() => onCompareRun(item.runId)}>
                                  {t("aiHarness.runLifecycle.commands.compare")}
                                </Button>
                              )}
                            </div>
                          }
                        />
                      )
                    }
                    if (item.kind === "question") {
                      return (
                        <ProcessStep
                          key={item.id}
                          icon={<HelpCircle />}
                          iconTone={item.data.required ? "warning" : "neutral"}
                          title={`${t("aiHarness.runLifecycle.fields.question")} #${item.data.id}`}
                          detail={t("aiHarness.runLifecycle.questionStatus", {
                            status: questionStatusLabel(t, item.data.status),
                            revision: item.data.revision,
                            answered: "",
                          })}
                          status={item.data.required ? "attention" : "done"}
                          statusLabel={questionStatusLabel(t, item.data.status)}
                        />
                      )
                    }
                    return (
                      <ProcessStep
                        key={item.id}
                        icon={<Activity />}
                        iconTone="info"
                        title={eventKindLabel(t, item.data.eventKind)}
                        detail={[
                          item.data.cursor == null ? undefined : t("aiHarness.runLifecycle.cursor", { cursor: item.data.cursor }),
                          item.data.createdAt,
                        ].filter(Boolean).join(" · ")}
                        status="done"
                      />
                    )
                  })}
                </ProcessBranch>
              </ProcessGroup>
            </ProcessCard>
          ) : (
            <>
              <RecordGraph
                ariaLabel={title}
                nodes={nodes}
                edges={edges}
                selectedNodeId={selectedId}
                onSelectNode={setSelectedId}
              />
              {selected?.kind === "followUp" && (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={() => onOpenRun(selected.runId)}>
                    {t("aiHarness.runLineage.openFollowUp")}
                  </Button>
                  {onCompareRun && (
                    <Button type="button" size="sm" variant="outline" onClick={() => onCompareRun(selected.runId)}>
                      {t("aiHarness.runLifecycle.commands.compare")}
                    </Button>
                  )}
                </div>
              )}
              {selected?.kind === "event" && selected.data.createdAt && (
                <p className="text-sm text-muted-foreground">{selected.data.createdAt}</p>
              )}
              {selected?.kind === "question" && (
                <p className="text-sm text-muted-foreground">
                  {t("aiHarness.runLifecycle.questionStatus", {
                    status: questionStatusLabel(t, selected.data.status),
                    revision: selected.data.revision,
                    answered: "",
                  })}
                </p>
              )}
            </>
          )}
          {data.truncated && <p className="text-sm text-muted-foreground">{t("aiHarness.runLineage.partial")}</p>}
        </div>
      )}
    </>
  )
}
