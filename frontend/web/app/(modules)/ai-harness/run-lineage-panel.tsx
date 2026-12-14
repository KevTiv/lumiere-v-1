"use client"

import { useId, useState } from "react"
import { GitBranch } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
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
          <p className="text-sm text-muted-foreground">{t("aiHarness.runLineage.description")}</p>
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
          {data.truncated && <p className="text-sm text-muted-foreground">{t("aiHarness.runLineage.partial")}</p>}
        </div>
      )}
    </>
  )
}
