"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  Background,
  Controls,
  MarkerType,
  Position,
  ReactFlow,
  type Node,
  type XYPosition,
} from "@xyflow/react"
import type { BuilderDraft } from "@lumiere/query-hooks/hooks/workflow-builder"
import { Button } from "@lumiere/ui/components/button"
import { placeRecordGraphNodes } from "../../../lib/record-graph/record-graph-model"
import { workflowVersionGraph } from "./workflow-version-graph"
import "@xyflow/react/dist/style.css"

type Positions = Map<string, XYPosition>

function publishedLayout(draft: BuilderDraft) {
  const graph = workflowVersionGraph(
    1,
    draft.nodes.map((n) => ({ workflowVersionId: 1, nodeKey: n.key, kind: n.kind })),
    draft.edges.map((e) => ({
      workflowVersionId: 1,
      edgeKey: e.key,
      fromNodeKey: e.source,
      toNodeKey: e.target,
    })),
  )
  const placed = placeRecordGraphNodes(
    graph.nodes.map((n) => ({ id: n.key, title: n.name, column: n.column })),
  )
  return new Map(placed.map(({ node, position }) => [node.id, position]))
}

// Isolate layout from graph edits and never store ERP names or branch values.
function readPositions(scope: string): Positions {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(scope) ?? "null")
    if (
      Array.isArray(saved) &&
      saved.length <= 64 &&
      saved.every(
        (item) =>
          Array.isArray(item) &&
          typeof item[0] === "string" &&
          Number.isFinite(item[1]?.x) &&
          Number.isFinite(item[1]?.y),
      )
    ) {
      return new Map(saved)
    }
  } catch {
    /* Storage is optional in private windows. */
  }
  return new Map()
}

interface Props {
  draft: BuilderDraft
  scope: string
  active: string
  select: (key: string) => void
  connect: (source: string, target: string) => void
}

export default function BuilderCanvas({ scope, draft, active, select, connect }: Props) {
  const { t } = useTranslation()
  const [positions, setPositions] = useState(() => readPositions(scope))
  const [fit, setFit] = useState(0)
  const layout = publishedLayout(draft)
  const saveLayout = (next: Positions) => {
    setPositions(next)
    try {
      localStorage.setItem(scope, JSON.stringify([...next].filter(([key]) => layout.has(key))))
    } catch {
      /* Use memory only. */
    }
  }
  const nodes: Node[] = draft.nodes.map((n) => ({
    id: n.key,
    type: n.kind === "Start" ? "input" : n.kind === "End" ? "output" : "default",
    position: positions.get(n.key) ?? layout.get(n.key) ?? { x: 0, y: 0 },
    targetPosition: Position.Left,
    sourcePosition: Position.Right,
    selected: n.key === active,
    style: {
      width: 170,
      borderRadius: 10,
      borderColor: n.key === active ? "var(--primary)" : "var(--border)",
      background: "var(--card)",
      color: "var(--card-foreground)",
    },
    data: {
      label: (
        <span className="block text-start">
          <span className="text-[11px] text-muted-foreground">
            {t(`workflows.builder.${n.kind}`)}
            {n.kind === "Timer" ? ` · ${n.delaySeconds}s` : ""}
          </span>
          <span className="block truncate text-sm font-medium">{n.name}</span>
        </span>
      ),
    },
  }))
  return (
    <div className="relative h-[420px] min-w-0 overflow-hidden rounded-(--panel-radius) border bg-muted/20">
      <ReactFlow
        key={fit}
        nodes={nodes}
        edges={draft.edges.map((edge) => ({
          id: edge.key,
          source: edge.source,
          target: edge.target,
          label: edge.signal || edge.state || t("workflows.builder.fallback"),
          markerEnd: { type: MarkerType.ArrowClosed },
          type: "smoothstep",
        }))}
        onNodeClick={(_, node) => select(node.id)}
        onEdgeClick={(_, edge) => select(edge.source)}
        onNodesChange={(changes) => {
          const next = new Map(positions)
          let changed = false
          let done = false
          for (const change of changes) {
            if (change.type === "position" && change.position) {
              changed = true
              next.set(change.id, change.position)
              if (!change.dragging) done = true
            }
          }
          if (done) saveLayout(next)
          else if (changed) setPositions(next)
        }}
        onConnect={({ source, target }) => connect(source, target)}
        fitView
        minZoom={0.1}
        maxZoom={1.6}
        deleteKeyCode={null}
        nodesFocusable
        edgesFocusable={false}
        panOnScroll={false}
        aria-label={t("workflows.builder.title")}
      >
        <Background />
        <Controls showInteractive={false} />
      </ReactFlow>
      <Button
        size="sm"
        variant="outline"
        type="button"
        className="absolute end-3 top-3 z-10"
        onClick={() => {
          saveLayout(new Map())
          setFit(fit + 1)
        }}
      >
        {t("workflows.builder.layout")}
      </Button>
    </div>
  )
}
