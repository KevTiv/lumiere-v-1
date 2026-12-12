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

type VisibleGraph = ReturnType<typeof getVisibleRecordGraph>;

/** Walk in each direction separately so a common parent does not highlight siblings. */
export function getRecordGraphPath(
  graph: VisibleGraph,
  selectedNodeId?: string | null,
  selectedEdgeId?: string | null,
) {
  const edge = selectedEdgeId
    ? graph.edges.find((item) => item.id === selectedEdgeId)
    : undefined;
  const source = edge?.source ?? selectedNodeId;
  if (!source || !graph.nodesById.has(source)) return null;
  const target = edge?.target ?? source;
  const nodeIds = new Set([source, target]);
  const edgeIds = new Set(edge ? [edge.id] : []);

  function walk(
    start: string,
    from: "source" | "target",
    to: "source" | "target",
  ) {
    const links = new Map<string, RecordGraphEdge[]>();
    for (const link of graph.edges) {
      const bucket = links.get(link[from]);
      if (bucket) bucket.push(link);
      else links.set(link[from], [link]);
    }
    const visited = new Set([start]);
    for (const id of visited) {
      for (const link of links.get(id) ?? []) {
        edgeIds.add(link.id);
        nodeIds.add(link[to]);
        visited.add(link[to]);
      }
    }
  }

  walk(source, "target", "source");
  walk(target, "source", "target");
  return { nodeIds, edgeIds };
}

// Avoid fitting dozens of nodes into the fixed-height canvas at unreadable zoom.
export const GRAPH_BRANCH_SIZE = 6;

export function getRecordGraphBranch(
  graph: VisibleGraph,
  selectedNodeId?: string | null,
  selectedEdgeId?: string | null,
) {
  const counts = new Map<number, number>();
  for (const node of graph.nodesById.values()) {
    const count = (counts.get(node.column) ?? 0) + 1;
    counts.set(node.column, count);
    if (count > GRAPH_BRANCH_SIZE || counts.size > GRAPH_BRANCH_SIZE) break;
  }
  if (
    graph.nodesById.size <= 24 &&
    graph.edges.length <= 36 &&
    counts.size <= GRAPH_BRANCH_SIZE &&
    Math.max(...counts.values()) <= GRAPH_BRANCH_SIZE
  )
    return null;

  const selected = graph.edges.find((edge) => edge.id === selectedEdgeId);
  const anchor =
    graph.nodesById.get(selected?.source ?? selectedNodeId ?? "") ??
    graph.nodesById.values().next().value;
  if (!anchor) return null;
  const links = graph.edges.filter(
    (edge) =>
      edge !== selected &&
      (edge.source === anchor.id || edge.target === anchor.id),
  );
  if (selected) links.unshift(selected);
  return { anchor, links };
}

export function branchNodes(
  graph: VisibleGraph,
  anchor: RecordGraphNode,
  links: readonly RecordGraphEdge[],
) {
  const ids = new Set([anchor.id]);
  for (const link of links) {
    ids.add(link.source);
    ids.add(link.target);
  }
  return Array.from(ids, (id) => {
    const node = graph.nodesById.get(id)!;
    return { ...node, column: Math.sign(node.column - anchor.column) + 1 };
  });
}
