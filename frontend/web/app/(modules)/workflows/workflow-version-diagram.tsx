"use client"

import { useId, useMemo, useState } from "react"
import { Workflow } from "lucide-react"
import type { TFunction } from "i18next"
import { skipToken, useQuery } from "@tanstack/react-query"
import { Button } from "@lumiere/ui"
import type { WorkflowEdgeReadRow, WorkflowNodeReadRow } from "@lumiere/query-hooks/hooks/workflows"
import type { ModuleDataState } from "@lumiere/ui/lib/module-data-state"
import { RecordGraph, type RecordGraphEdge, type RecordGraphNode } from "@/lib/record-graph/record-graph"
import { workflowVersionGraph } from "./workflow-version-graph"
import { readWorkflowSimulationTrace, type WorkflowSimulationReference } from "./workflow-simulation-trace"

interface WorkflowVersionDiagramProps {
  versionId: string
  workflowNodes: readonly WorkflowNodeReadRow[]
  workflowEdges: readonly WorkflowEdgeReadRow[]
  state: ModuleDataState
  expanded: boolean
  onExpandedChange: (open: boolean) => void
  outdated: boolean
  simulation: WorkflowSimulationReference | null
  traceScope: string | null
  visitedNodes?: ReadonlySet<string>
  t: TFunction
}

function kindLabel(kind: string): string {
  return kind.replace(/([a-z])([A-Z])/g, "$1 $2")
}

export function WorkflowVersionDiagram({
  versionId,
  workflowNodes,
  workflowEdges,
  state,
  simulation,
  expanded,
  onExpandedChange,
  outdated,
  traceScope,
  visitedNodes,
  t,
}: WorkflowVersionDiagramProps) {
  const diagramId = useId()
  const [selected, setSelected] = useState<{ type: "node" | "edge"; key: string } | null>(null)
  const { isPending, isError, isSuccess, data, refetch } = useQuery({
    queryKey: ["workflow-simulation-trace", traceScope, versionId, simulation?.key, simulation?.revision],
    queryFn: simulation && state.status === "ready"
      ? ({ signal }) => readWorkflowSimulationTrace(versionId, simulation, signal)
      : skipToken,
    retry: false,
    gcTime: 0,
  })
  const trace = isSuccess ? data : undefined
  const visited = trace?.nodes ?? visitedNodes
  const graph = useMemo(
    () => workflowVersionGraph(versionId, workflowNodes, workflowEdges),
    [versionId, workflowNodes, workflowEdges],
  )
  const nodes = useMemo<RecordGraphNode[]>(
    () => graph.nodes.map((node) => ({
      id: node.key,
      title: node.name,
      subtitle: visited?.has(node.key)
        ? [kindLabel(node.kind), t("workflows.diagram.visited", { defaultValue: "Visited" })].filter(Boolean).join(" · ")
        : kindLabel(node.kind),
      column: node.column,
      tone: visited ? (visited.has(node.key) ? "positive" : "muted") : undefined,
    })),
    [graph.nodes, t, visited],
  )
  const edges = useMemo<RecordGraphEdge[]>(
    () => graph.edges.map(({ key, source, target, signal, hasCondition }) => ({
      id: key,
      source,
      target,
      label: signal ?? (hasCondition ? t("workflows.diagram.conditional", { defaultValue: "Conditional" }) : undefined),
      tone: trace ? (trace.edges.has(key) ? "positive" : "muted") : undefined,
    })),
    [graph.edges, t, trace],
  )

  if (state.status === "loading") {
    return <p role="status">{t("workflows.diagram.loading", { defaultValue: "Loading diagram…" })}</p>
  }
  if (state.status !== "ready") {
    return (
      <div className="space-y-2">
        <p role="status">
          {t("workflows.diagram.unavailable", { defaultValue: "The workflow diagram is unavailable." })}
        </p>
        {state.onRetry ? (
          <Button size="sm" variant="outline" onClick={state.onRetry}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        ) : null}
      </div>
    )
  }
  if (!nodes.length) {
    return (
      <p className="text-muted-foreground">
        {t("workflows.diagram.empty", { defaultValue: "This version has no workflow steps." })}
      </p>
    )
  }

  const lastStep = graph.nodes.find((node) => node.key === trace?.lastNodeKey)
  const step = selected?.type === "node" ? graph.nodes.find((node) => node.key === selected.key) : null
  const transition = selected?.type === "edge" ? graph.edges.find((edge) => edge.key === selected.key) : null
  const nodeLabel = (key: string) => graph.nodes.find((node) => node.key === key)?.name ?? key

  return (
    <div className="min-w-0 space-y-3" data-testid="workflow-version-diagram">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          type="button"
          size="sm"
          aria-controls={expanded ? diagramId : undefined}
          aria-expanded={expanded}
          data-testid="workflow-version-diagram-toggle"
          onClick={() => onExpandedChange(!expanded)}
        >
          <Workflow aria-hidden />
          {expanded ? t("workflows.diagram.hide") : t("workflows.diagram.view")}
        </Button>
        {lastStep && (
          <span className="min-w-0 break-words text-sm font-medium">
            {t("workflows.diagram.lastStep", { name: lastStep.name })}
          </span>
        )}
      </div>
      {outdated && <p role="status" className="text-sm text-muted-foreground">{t("workflows.diagram.outdatedTrace")}</p>}
      {simulation && isPending ? (
        <p role="status">{t("workflows.diagram.traceLoading", { defaultValue: "Loading simulation path…" })}</p>
      ) : null}
      {simulation && isError ? (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status">
            {t("workflows.diagram.traceUnavailable", { defaultValue: "The simulation path is unavailable." })}
          </p>
          <Button size="sm" variant="outline" onClick={() => { void refetch() }}>
            {t("common.retry", { defaultValue: "Retry" })}
          </Button>
        </div>
      ) : null}
      {trace ? (
        <p role="status" data-testid="workflow-simulation-path">
          {t("workflows.diagram.traceReady", {
            defaultValue: "Simulation highlighted {{steps}} steps and {{transitions}} transitions.",
            steps: trace.nodes.size,
            transitions: trace.edges.size,
          })}
        </p>
      ) : null}
      {expanded && (
        <div id={diagramId} className="min-w-0 space-y-3">
          <RecordGraph
            ariaLabel={t("workflows.diagram.label", { defaultValue: "Workflow version diagram" })}
            nodes={nodes}
            edges={edges}
            selectedNodeId={step?.key}
            selectedEdgeId={transition?.key}
            onSelectNode={(key) => setSelected({ type: "node", key })}
            onSelectEdge={(key) => setSelected({ type: "edge", key })}
          />
          {step || transition ? (
            <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 rounded-(--panel-radius) border p-(--panel-padding) break-words">
              <dt className="text-muted-foreground">{t("workflows.diagram.key", { defaultValue: "Key" })}</dt>
              <dd>{step?.key ?? transition?.key}</dd>
              {step ? (
                <>
                  <dt className="text-muted-foreground">{t("workflows.diagram.step", { defaultValue: "Step" })}</dt>
                  <dd>{step.name}</dd>
                  {step.kind ? (
                    <>
                      <dt className="text-muted-foreground">{t("workflows.diagram.kind", { defaultValue: "Type" })}</dt>
                      <dd>{kindLabel(step.kind)}</dd>
                    </>
                  ) : null}
                  {step.split && step.split !== "None" ? (
                    <>
                      <dt className="text-muted-foreground">{t("workflows.diagram.split", { defaultValue: "Split" })}</dt>
                      <dd>{step.split}</dd>
                    </>
                  ) : null}
                  {step.join && step.join !== "None" ? (
                    <>
                      <dt className="text-muted-foreground">{t("workflows.diagram.join", { defaultValue: "Join" })}</dt>
                      <dd>{step.join}</dd>
                    </>
                  ) : null}
                </>
              ) : transition ? (
                <>
                  <dt className="text-muted-foreground">{t("workflows.diagram.from", { defaultValue: "From" })}</dt>
                  <dd>{nodeLabel(transition.source)}</dd>
                  <dt className="text-muted-foreground">{t("workflows.diagram.to", { defaultValue: "To" })}</dt>
                  <dd>{nodeLabel(transition.target)}</dd>
                  {transition.signal ? (
                    <>
                      <dt className="text-muted-foreground">{t("workflows.diagram.signal", { defaultValue: "Signal" })}</dt>
                      <dd>{transition.signal}</dd>
                    </>
                  ) : null}
                  {transition.hasCondition ? (
                    <>
                      <dt className="text-muted-foreground">{t("workflows.diagram.condition", { defaultValue: "Condition" })}</dt>
                      <dd>{t("workflows.diagram.conditionConfigured", { defaultValue: "Configured" })}</dd>
                    </>
                  ) : null}
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
      )}
    </div>
  )
}
