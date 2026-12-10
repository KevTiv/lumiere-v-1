import assert from "node:assert/strict";
import { test } from "node:test";
import {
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
