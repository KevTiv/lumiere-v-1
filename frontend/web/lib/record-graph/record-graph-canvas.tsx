"use client";

import { useEffect, useMemo, type RefCallback } from "react";
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeProps,
  type NodeTypes,
} from "@xyflow/react";
import { useTranslation } from "@lumiere/i18n";
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager";
import { cn } from "@lumiere/ui/lib/utils";
import {
  placeRecordGraphNodes,
  branchNodes,
  getRecordGraphBranch,
  getRecordGraphPath,
  GRAPH_BRANCH_SIZE,
  type getVisibleRecordGraph,
  type RecordGraphNode,
  type RecordGraphProps,
} from "./record-graph-model";
import "@xyflow/react/dist/style.css";

type CanvasProps = Omit<RecordGraphProps, "edges"> & {
  graph: ReturnType<typeof getVisibleRecordGraph>;
  nodeButtonRef?: RefCallback<HTMLButtonElement>;
};

type GraphNode = Node<
  {
    record: RecordGraphNode;
    activate?: () => void;
    active: boolean;
    unrelated: boolean;
    nodeButtonRef?: RefCallback<HTMLButtonElement>;
  },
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
  data: { record, activate, active, unrelated, nodeButtonRef },
}: NodeProps<GraphNode>) {
  const card = cn(
    "flex h-[68px] w-[216px] min-w-0 flex-col justify-center rounded-lg border border-s-4 bg-card px-3 text-start text-card-foreground shadow-sm",
    active && "ring-2 ring-ring",
    unrelated && "bg-muted/50 shadow-none",
  );
  const style = {
    borderInlineStartColor:
      toneColor[record.tone ?? (unrelated ? "muted" : "neutral")],
  };
  const content = (
    <>
      <span
        className="line-clamp-2 w-full break-words text-sm font-medium leading-4"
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
          ref={nodeButtonRef}
          value={record.id}
          type="button"
          onClick={activate}
          aria-pressed={active}
          className={cn(
            card,
            "nodrag nopan cursor-pointer hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring",
          )}
          // React Flow disables pointer events on the read-only wrapper.
          style={{ ...style, pointerEvents: "auto" }}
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

const fitOptions = { padding: 0.18, maxZoom: 1.15 };

// Refit on a pane resize or a change of layout, preserving zoom on selection.
function FitGraph({ layout }: { layout: string }) {
  const width = useStore((state) => state.width);
  const { fitView } = useReactFlow();
  useEffect(() => {
    if (width > 0) void fitView(fitOptions);
  }, [width, layout, fitView]);
  return null;
}

export default function RecordGraphCanvas({
  nodes,
  graph,
  nodeButtonRef,
  ariaLabel,
  selectedNodeId,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
}: CanvasProps) {
  const { t } = useTranslation();
  const path = useMemo(
    () => getRecordGraphPath(graph, selectedNodeId, selectedEdgeId),
    [graph, selectedNodeId, selectedEdgeId],
  );
  const branch = useMemo(
    () => getRecordGraphBranch(graph, selectedNodeId, selectedEdgeId),
    [graph, selectedNodeId, selectedEdgeId],
  );
  const pager = usePagedRows(
    branch?.links ?? [],
    selectedEdgeId ? "edge:" + selectedEdgeId : branch?.anchor.id,
    GRAPH_BRANCH_SIZE,
  );
  const diagramNodes = useMemo(
    () => (branch ? branchNodes(graph, branch.anchor, pager.pageRows) : nodes),
    [branch, graph, nodes, pager.pageRows],
  );

  const edges = branch ? pager.pageRows : graph.edges;
  const positions = useMemo(
    () => placeRecordGraphNodes(diagramNodes),
    [diagramNodes],
  );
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
          unrelated: !!path && !path.nodeIds.has(node.id),
          nodeButtonRef,
          activate: onSelectNode ? () => onSelectNode(node.id) : undefined,
        },
      })),
    [positions, selectedNodeId, onSelectNode, path, nodeButtonRef],
  );
  const flowEdges = useMemo<Edge[]>(
    () =>
      edges.map((edge): Edge => {
        const selected = edge.id === selectedEdgeId;
        const highlighted = path?.edgeIds.has(edge.id);
        const color = selected
          ? toneColor.positive
          : toneColor[edge.tone ?? "neutral"];
        return {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          label: edge.label,
          // Bézier branches separate at the source, keeping sibling labels clear.
          type: "default",
          style: {
            stroke: color,
            strokeWidth: selected ? 3 : highlighted ? 2.5 : 1.5,
            opacity: path && !highlighted ? 0.4 : 1,
          },
          markerEnd: { type: MarkerType.ArrowClosed, color },
          labelStyle: { fill: "hsl(var(--foreground))", fontSize: 11 },
          labelBgStyle: { fill: "hsl(var(--background))" },
          ariaLabel: [
            edge.label,
            t("recordGraph.relationship", {
              source: graph.nodesById.get(edge.source)?.title,
              target: graph.nodesById.get(edge.target)?.title,
            }),
          ]
            .filter(Boolean)
            .join(" · "),
          focusable: !!onSelectEdge,
          ariaRole: onSelectEdge ? "button" : "img",
          className: onSelectEdge
            ? "cursor-pointer [&:focus-visible>path:first-child]:stroke-[4]!"
            : undefined,
          domAttributes: onSelectEdge
            ? {
                "aria-pressed": selected,
                onKeyDown: (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  if (!event.repeat) onSelectEdge(edge.id);
                },
              }
            : undefined,
        };
      }),
    [edges, selectedEdgeId, onSelectEdge, path, t, graph],
  );

  return (
    <>
      {branch && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
          <p className="break-words">
            {t("recordGraph.branch", { title: branch.anchor.title })}
          </p>
          <TablePager {...pager} showRange={false} />
        </div>
      )}
      <div className="h-96 min-w-0 overflow-hidden rounded-(--panel-radius) border bg-muted/20">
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
          fitViewOptions={fitOptions}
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
          <FitGraph
            layout={diagramNodes.map((node) => node.column).join(",")}
          />
          <Background gap={20} color="hsl(var(--border))" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </>
  );
}
