import assert from "node:assert/strict";
import { test } from "node:test";
import {
  branchNodes,
  getRecordGraphBranch,
  getRecordGraphPath,
  GRAPH_BRANCH_SIZE,
  getVisibleRecordGraph,
  placeRecordGraphNodes,
  type RecordGraphNode,
} from "./record-graph-model";

const nodes: RecordGraphNode[] = [
  { id: "order:9007199254740993", title: "Sales order", column: 0 },
  { id: "delivery:2", title: "First delivery", column: 1 },
  { id: "delivery:3", title: "Backorder", column: 1 },
];

test("keeps stable positions for added records and preserves IDs as strings", () => {
  const before = placeRecordGraphNodes(nodes.slice(0, 2));
  const after = placeRecordGraphNodes(nodes);

  assert.deepEqual(after.slice(0, 2), before);
  assert.equal(after[0]?.node.id, "order:9007199254740993");
  assert.equal(after[1]?.position.x, after[2]?.position.x);
  assert.ok(after[1]!.position.y < after[2]!.position.y);
});

test("drops relationships when either endpoint is absent from the source projection", () => {
  const edges = [
    { id: "visible", source: nodes[0]!.id, target: nodes[1]!.id },
    { id: "missing target", source: nodes[0]!.id, target: "invoice:4" },
    { id: "missing source", source: "order:5", target: nodes[1]!.id },
  ];

  const graph = getVisibleRecordGraph(nodes, edges);
  assert.deepEqual(graph.edges, [edges[0]]);
  assert.equal(graph.nodesById.get(nodes[0]!.id), nodes[0]);
});

test("follows the invoice and payment path without crossing into fulfillment", () => {
  const graph = getVisibleRecordGraph(
    [
      ...nodes,
      { id: "invoice", title: "Invoice", column: 1 },
      { id: "payment", title: "Payment", column: 2 },
    ],
    [
      { id: "ship", source: nodes[0]!.id, target: nodes[1]!.id },
      { id: "bill", source: nodes[0]!.id, target: "invoice" },
      { id: "pay", source: "invoice", target: "payment" },
      { id: "hidden", source: "invoice", target: "restricted" },
    ],
  );
  for (const path of [
    getRecordGraphPath(graph, "invoice"),
    getRecordGraphPath(graph, null, "pay"),
  ]) {
    assert.deepEqual(
      path?.nodeIds,
      new Set([nodes[0]!.id, "invoice", "payment"]),
    );
    assert.deepEqual(path?.edgeIds, new Set(["bill", "pay"]));
  }
  assert.equal(getRecordGraphPath(graph, "restricted"), null);
  assert.equal(getRecordGraphPath(graph, null, "hidden"), null);
  assert.equal(getRecordGraphBranch(graph), null);
});

test("handles workflow loops and highlights one transition among parallel edges", () => {
  const graph = getVisibleRecordGraph(nodes, [
    { id: "approve", source: nodes[0]!.id, target: nodes[1]!.id },
    { id: "reject", source: nodes[0]!.id, target: nodes[1]!.id },
    { id: "retry", source: nodes[1]!.id, target: nodes[1]!.id },
  ]);
  assert.deepEqual(
    getRecordGraphPath(graph, null, "approve")?.edgeIds,
    new Set(["approve", "retry"]),
  );
});

test("pages visible connections around a selected record without mutating its projection", () => {
  const root = nodes[0]!;
  const children = Array.from({ length: 120 }, (_, i) => ({
    id: String(i),
    title: String(i),
    column: 3,
  }));
  const edges = children.map(({ id }) => ({
    id: "to-" + id,
    source: root.id,
    target: id,
  }));
  const graph = getVisibleRecordGraph([root, ...children], edges);
  const branch = getRecordGraphBranch(graph, null, "to-119")!;
  assert.equal(branch.links[0]?.id, "to-119");
  assert.equal(branch.anchor, root);
  const page = branchNodes(
    graph,
    branch.anchor,
    branch.links.slice(0, GRAPH_BRANCH_SIZE),
  );
  assert.equal(page.length, GRAPH_BRANCH_SIZE + 1);
  assert.equal(page[1]?.column, 2);
  assert.equal(children[119]?.column, 3);
  assert.deepEqual(getRecordGraphBranch(graph, "119")?.links, [edges[119]]);
});
