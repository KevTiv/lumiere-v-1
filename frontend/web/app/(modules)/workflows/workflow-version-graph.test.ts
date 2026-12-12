import assert from "node:assert/strict"
import test from "node:test"

import {
  workflowSimulationPath,
  workflowVersionGraph,
  workflowVersionSignals,
} from "./workflow-version-graph"

test("keeps the selected version's native steps and directs both branches into the join", () => {
  const version = "9007199254740993"
  const otherVersion = "9007199254740992"
  const nodes = [
    { workflowVersionId: version, nodeKey: "start", name: "Start", kind: "Start", sequence: 1 },
    { workflowVersionId: version, nodeKey: "branch", name: "Review", kind: { tag: "HumanTask" }, sequence: 2 },
    { workflow_version_id: version, node_key: "timer", kind: { Timer: [] }, sequence: 3 },
    { workflowVersionId: version, nodeKey: "done", kind: "End", sequence: 4, joinKind: "Or" },
    { workflowVersionId: otherVersion, nodeKey: "foreign", kind: "End" },
  ]
  const edges = [
    { workflowVersionId: version, edgeKey: "review", fromNodeKey: "start", toNodeKey: "branch" },
    { workflowVersionId: version, edgeKey: "approved", fromNodeKey: "branch", toNodeKey: "done", signalKey: { some: "approve" } },
    { workflowVersionId: version, edgeKey: "timeout", fromNodeKey: "branch", toNodeKey: "timer", signalKey: "expire" },
    { workflow_version_id: version, edge_key: "remind", from_node_key: "timer", to_node_key: "done" },
    { workflowVersionId: version, edgeKey: "missing", fromNodeKey: "start", toNodeKey: "foreign" },
    { workflowVersionId: otherVersion, edgeKey: "stale", fromNodeKey: "start", toNodeKey: "done", signalKey: "other" },
  ]

  const graph = workflowVersionGraph(version, nodes, edges)
  assert.deepEqual(graph.nodes.map(({ key, kind, column }) => [key, kind, column]), [
    ["start", "Start", 0],
    ["branch", "HumanTask", 1],
    ["timer", "Timer", 2],
    ["done", "End", 3],
  ])
  assert.deepEqual(graph.edges.map(({ key, signal }) => [key, signal]), [
    ["review", null],
    ["approved", "approve"],
    ["timeout", "expire"],
    ["remind", null],
  ])
  assert.deepEqual(workflowVersionSignals(version, edges), ["approve", "expire"])
  assert.deepEqual(workflowVersionGraph(Number(version), nodes, edges), {
    nodes: [],
    edges: [],
  })
})

test("keeps cyclic draft steps visible without walking the cycle", () => {
  const nodes = [
    { workflowVersionId: 7, nodeKey: "start", kind: "Start" },
    { workflowVersionId: 7, nodeKey: "review", kind: "HumanTask" },
  ]
  const edges = [
    { workflowVersionId: 7, edgeKey: "review", fromNodeKey: "start", toNodeKey: "review" },
    { workflowVersionId: 7, edgeKey: "retry", fromNodeKey: "review", toNodeKey: "review" },
  ]

  const graph = workflowVersionGraph("7", nodes, edges)
  assert.deepEqual(graph.nodes.map(({ key, column }) => [key, column]), [["start", 0], ["review", 1]])
  assert.deepEqual(graph.edges.map(({ key }) => key), ["review", "retry"])
})

test("highlights only the recorded transitions taken by each simulation", () => {
  for (const [taken, skipped] of [["approve", "reject"], ["reject", "approve"]]) {
    const path = workflowSimulationPath([
      { kind: "NodeEntered", nodeKey: "review" },
      { kind: { tag: "EdgeEvaluated" }, edgeKey: skipped },
      { kind: { EdgeTaken: [] }, edgeKey: taken },
      { kind: "NodeEntered", nodeKey: taken },
      { kind: "EndReached", nodeKey: taken },
    ])
    assert.deepEqual([...path.nodes], ["review", taken])
    assert.deepEqual([...path.edges], [taken])
  }
})
