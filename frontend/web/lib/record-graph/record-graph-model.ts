type RecordGraphTone = "neutral" | "positive" | "warning" | "danger" | "muted";

export interface RecordGraphNode {
  id: string;
  title: string;
  subtitle?: string;
  column: number;
  tone?: RecordGraphTone;
}

export interface RecordGraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  tone?: RecordGraphTone;
}

export interface RecordGraphProps {
  nodes: readonly RecordGraphNode[];
  edges: readonly RecordGraphEdge[];
  ariaLabel: string;
  selectedNodeId?: string | null;
  onSelectNode?: (id: string) => void;
  selectedEdgeId?: string | null;
  onSelectEdge?: (id: string) => void;
}

export function getVisibleRecordGraph(
  nodes: readonly RecordGraphNode[],
  edges: readonly RecordGraphEdge[],
) {
  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  return {
    nodesById,
    edges: edges.filter(
      (edge) => nodesById.has(edge.source) && nodesById.has(edge.target),
    ),
  };
}

export function placeRecordGraphNodes(nodes: readonly RecordGraphNode[]) {
  const rowsByColumn = new Map<number, number>();
  return nodes.map((node) => {
    const row = rowsByColumn.get(node.column) ?? 0;
    rowsByColumn.set(node.column, row + 1);
    return {
      node,
      position: { x: node.column * 300, y: row * 104 },
    };
  });
}
