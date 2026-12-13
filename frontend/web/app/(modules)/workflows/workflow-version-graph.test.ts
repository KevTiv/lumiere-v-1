import assert from "node:assert/strict"
import test from "node:test"
import { instanceStateTag, versionStatusTag } from "../../../lib/workflow-enum"
import { readSimulation, saveSimulation, simulationScope } from "./workflow-simulation-bookmark"

import {
  currentWorkflowChoice,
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

test("shows the last step reached by sequence even when a simulation revisits an earlier node", () => {
  const trace = workflowSimulationPath([
    { sequence: 1, kind: "NodeEntered", nodeKey: "start" },
    { sequence: 5, kind: "NodeEntered", nodeKey: "start" },
    { sequence: 3, kind: "NodeEntered", nodeKey: "review" },
    { sequence: 6, kind: "EdgeEvaluated", nodeKey: "approve" },
  ])
  assert.equal(trace.lastNodeKey, "start")
  assert.equal(workflowSimulationPath([]).lastNodeKey, undefined)
})

test("the simulation bookmark is isolated by actor, organization, company and version", () => {
  const scope = simulationScope("owner", 1, 4097, "9")
  assert.ok(scope)
  assert.equal(simulationScope(null, 1, 4097, "9"), null)
  assert.equal(simulationScope("owner", 1, null, "9"), null)
  const rows = new Map<string, string>()
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: (key: string) => rows.get(key),
    setItem: (key: string, value: string) => rows.set(key, value),
    removeItem: (key: string) => rows.delete(key),
  } })
  try {
    const reference = { key: "sim-1234567890123", revision: "12" }
    const result = { ...reference, sampleInputs: "not retained" }
    saveSimulation(scope, result)
    assert.equal(rows.get(scope), JSON.stringify(reference))
    assert.deepEqual(readSimulation(scope), reference)
    assert.equal(readSimulation(simulationScope("member", 1, 4097, "9")), null)
    assert.equal(readSimulation(simulationScope("owner", 2, 4097, "9")), null)
    assert.equal(readSimulation(simulationScope("owner", 1, 4098, "9")), null)
    assert.equal(readSimulation(simulationScope("owner", 1, 4097, "10")), null)
    rows.set(scope, '{"key":"other","revision":"12"}')
    assert.equal(readSimulation(scope), null)
    saveSimulation(scope, null)
    assert.equal(rows.size, 0)
  } finally {
    if (original) Object.defineProperty(globalThis, "sessionStorage", original)
    else Reflect.deleteProperty(globalThis, "sessionStorage")
  }
})

test("workflow actions recognize only registered wire states and their own legacy aliases", () => {
  assert.equal(instanceStateTag({ tag: "Active" }), "Active")
  assert.equal(instanceStateTag({ Complete: [] }), "Completed")
  assert.equal(instanceStateTag("Exception"), "Failed")
  assert.equal(instanceStateTag("Published"), "")
  assert.equal(instanceStateTag({ Active: [], Completed: [] }), "")
  assert.equal(instanceStateTag("Actif"), "")
  assert.equal(versionStatusTag({ draft: [] }), "Draft")
  assert.equal(versionStatusTag({ tag: "Published" }), "Published")
  assert.equal(versionStatusTag({ Published: [], Draft: [] }), "")
  assert.equal(versionStatusTag("Complete"), "")
})

test("a workflow choice is pinned to the current graph, instance revision and live options", () => {
  const selection = { value: "approve", versionId: 7n, revision: 3n }
  const options = ["approve", "reject"]
  assert.equal(currentWorkflowChoice(selection, 7n, 3n, options), "approve")
  assert.equal(currentWorkflowChoice(selection, 7n, 4n, options), "")
  assert.equal(currentWorkflowChoice(selection, 8n, 3n, options), "")
  assert.equal(currentWorkflowChoice(selection, 7n, 3n, ["reject"]), "")
  assert.equal(currentWorkflowChoice(null, 7n, 3n, options), "")
  assert.equal(currentWorkflowChoice(selection, 7n, undefined, options), "")
})
