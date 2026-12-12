"use client";

import { useMemo } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import { useTranslation } from "@lumiere/i18n";
import { cn } from "@lumiere/ui/lib/utils";
import {
  placeRecordGraphNodes,
  type RecordGraphNode,
  type RecordGraphProps,
} from "./record-graph-model";
import "@xyflow/react/dist/style.css";

type GraphNode = Node<
  { record: RecordGraphNode; activate?: () => void; active: boolean },
  "record"
>;

const toneColor = {
  neutral: "hsl(var(--muted-foreground))",
  positive: "hsl(var(--chart-1))",
  warning: "hsl(var(--chart-2))",
  danger: "hsl(var(--destructive))",
  muted: "hsl(var(--border))",
};

function RecordNode({
  data: { record, activate, active },
}: NodeProps<GraphNode>) {
  const card = cn(
    "flex h-[68px] w-[216px] min-w-0 flex-col justify-center rounded-lg border border-s-4 bg-card px-3 text-start text-card-foreground shadow-sm",
    active && "ring-2 ring-ring",
  );
  const style = { borderInlineStartColor: toneColor[record.tone ?? "neutral"] };
  const content = (
    <>
      <span
        className="w-full truncate text-sm font-medium"
        title={record.title}
      >
        {record.title}
      </span>
      {record.subtitle && (
        <span
          className="w-full truncate text-xs text-muted-foreground"
          title={record.subtitle}
        >
          {record.subtitle}
        </span>
      )}
    </>
  );
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        isConnectable={false}
        className="opacity-0"
      />
      {activate ? (
        <button
          type="button"
          onClick={activate}
          aria-pressed={active}
          className={cn(
            card,
            "nodrag nopan hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          )}
          style={style}
        >
          {content}
        </button>
      ) : (
        <div className={card} style={style}>
          {content}
        </div>
      )}
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={false}
        className="opacity-0"
      />
    </>
  );
}

const nodeTypes = { record: RecordNode } satisfies NodeTypes;

export default function RecordGraphCanvas({
  nodes,
  edges,
  ariaLabel,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
}: RecordGraphProps) {
  const { t } = useTranslation();
  const positions = useMemo(() => placeRecordGraphNodes(nodes), [nodes]);
  const flowNodes = useMemo<GraphNode[]>(
    () =>
      positions.map(({ node, position }) => ({
        id: node.id,
        type: "record",
        position,
        width: 216,
        height: 68,
        data: {
          record: node,
          active: selectedNodeId === node.id,
          activate: onSelectNode ? () => onSelectNode(node.id) : undefined,
        },
      })),
    [positions, selectedNodeId, onSelectNode],
  );
  const flowEdges = useMemo<Edge[]>(
    () =>
      edges.map((edge) => {
        const selected = edge.id === selectedEdgeId;
        const color = selected
          ? toneColor.positive
          : toneColor[edge.tone ?? "neutral"];
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          label: edge.label,
          type: "smoothstep",
          style: { stroke: color, strokeWidth: selected ? 2.5 : 1.5 },
          markerEnd: { type: MarkerType.ArrowClosed, color },
          labelStyle: { fill: "hsl(var(--foreground))", fontSize: 11 },
          labelBgStyle: { fill: "hsl(var(--background))" },
          focusable: false,
        };
      }),
    [edges, selectedEdgeId],
  );

  return (
    <div className="h-96 min-w-0 overflow-hidden rounded-lg border bg-muted/20">
      <ReactFlow
        aria-label={ariaLabel}
        nodes={flowNodes}
        edges={flowEdges}
        nodeTypes={nodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        deleteKeyCode={null}
        onEdgeClick={
          onSelectEdge ? (_, edge) => onSelectEdge(edge.id) : undefined
        }
        zoomOnScroll={false}
        fitView
        fitViewOptions={{ padding: 0.18, maxZoom: 1.15 }}
        minZoom={0.1}
        ariaLabelConfig={{
          "controls.ariaLabel": t("recordGraph.view"),
          "controls.zoomIn.ariaLabel": t("recordGraph.zoomIn"),
          "controls.zoomOut.ariaLabel": t("recordGraph.zoomOut"),
          "controls.fitView.ariaLabel": t("recordGraph.fit"),
        }}
        proOptions={{ hideAttribution: true }}
        className="[--xy-controls-button-background-color-default:hsl(var(--card))] [--xy-controls-button-background-color-hover-default:hsl(var(--muted))] [--xy-controls-button-border-color-default:hsl(var(--border))] [--xy-controls-button-color-default:hsl(var(--foreground))]"
      >
        <Background gap={20} color="hsl(var(--border))" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
