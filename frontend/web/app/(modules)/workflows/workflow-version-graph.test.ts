import assert from "node:assert/strict"
import test from "node:test"
import { changeRows, previewDraft } from "./builder-preview"
import { proposalHref, suggestProposal } from "./workflow-proposal"
import { builderRevisions, type BuilderRevision } from "@lumiere/query-hooks/hooks/workflow-builder"
import { connectionAllowed, decodeDraft, prepareDraft, removeNode, templateDraft, validateDraft } from "./builder-graph"

import { readSimulation, saveSimulation, simulationScope } from "./workflow-simulation-bookmark"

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

const label = (kind: string) => kind

test("chat templates prefill bounded unsaved graphs without accepting commands or IDs", () => {
  const params = new URLSearchParams("template=wait&model=stock_picking&delaySeconds=90&workflowVersionId=22")
  const automatic = templateDraft("wait", "new", label, params)
  assert.equal(automatic.model, "stock_picking")
  assert.equal(automatic.nodes[1]?.delaySeconds, 90)
  assert.equal(validateDraft(automatic)?.reason, "title")
  assert.equal(validateDraft({ ...automatic, name: "Arrival" }), null)
  assert.equal(
    templateDraft("wait", "new", label, new URLSearchParams("model=unknown&delaySeconds=-1")).nodes[1]
      ?.delaySeconds,
    3600,
  )
  assert.equal(templateDraft("state", "new", label, params).edges[1]?.state, "draft")
  assert.equal(
    templateDraft("state", "new", label, new URLSearchParams("state=Purchase")).edges[1]?.state,
    "Purchase",
  )
  assert.equal(
    templateDraft("state", "new", label, new URLSearchParams("model=account_payment&state=bad")).edges[1]
      ?.state,
    "NotPaid",
  )
})

test("manual paths require distinct signals and reject cycles, invalid ports and orphans", () => {
  const draft = { ...templateDraft("signal", "new", label), name: "Collect documents" }
  assert.equal(validateDraft(draft), null)
  assert.equal(connectionAllowed(draft, "done", "check"), false)
  assert.equal(connectionAllowed(draft, "check", "start"), false)
  assert.equal(connectionAllowed(draft, "check", "check"), false)
  assert.equal(connectionAllowed(draft, "start", "done"), true)
  const removed = removeNode(draft, "check")
  assert.equal(removed.edges.length, 0)
  assert.equal(validateDraft(removed)?.reason, "missing")
  const duplicate = { ...draft.edges[0]!, key: "duplicate" }
  assert.equal(validateDraft({ ...draft, edges: [...draft.edges, duplicate] })?.reason, "signal")
  const next = { ...draft.nodes[1]!, key: "next" }
  const cycle = {
    ...draft,
    nodes: [...draft.nodes, next],
    edges: [
      ...draft.edges,
      { ...duplicate, source: "check", target: "next" },
      { ...duplicate, key: "back", source: "next", target: "check" },
    ],
  }
  assert.equal(validateDraft(cycle)?.reason, "connection")
})

test("automatic decisions place the only fallback after status guards", () => {
  const draft = { ...templateDraft("state", "new", label), name: "  Check shipment  " }
  const reversed = prepareDraft({ ...draft, edges: [...draft.edges].reverse() })
  assert.equal(validateDraft(reversed), null)
  assert.equal(reversed.name, "Check shipment")
  assert.deepEqual(
    reversed.edges.filter((e) => e.source === "check").map((e) => e.state),
    ["Draft", ""],
  )
  assert.equal(
    validateDraft({ ...draft, edges: draft.edges.map((e) => ({ ...e, state: "" })) })?.reason,
    "branch",
  )
  assert.equal(
    validateDraft({ ...draft, edges: draft.edges.map((e) => (e.state ? { ...e, state: "invalid" } : e)) })
      ?.reason,
    "state",
  )
})

const ref: BuilderRevision = {
  versionId: "8",
  revision: "9",
  workflowId: "11",
  workflowKey: "watch",
  model: "purchase_order",
  name: "Watch",
}
const marker = JSON.stringify({ builder_version: 1, builder_revision: 9, execution_mode: "automatic_v1" })
test("only exact company, organization and builder revisions can be reopened", () => {
  const workflow = { id: 11, workflowKey: "watch", model: "purchase_order", companyId: 5, organizationId: 3 }
  const version = {
    id: 8,
    draftRevision: 9,
    name: "Watch",
    workflowId: 11,
    metadata: marker,
    status: "Draft",
    companyId: 5,
    organizationId: 3,
  }
  const rows = [
    version,
    { ...version, id: 12, companyId: 9 },
    { ...version, id: 10, organizationId: 17 },
    { ...version, id: 14, draftRevision: 13 },
    { ...version, id: 18, status: "Published" },
    { ...version, id: 19, metadata: "invalid" },
  ]
  assert.deepEqual(builderRevisions([workflow], rows, 3n, 5), [ref])
  for (const status of [{ Draft: [] }, { tag: "Draft" }]) {
    assert.deepEqual(builderRevisions([workflow], [{ ...version, status }], 3n, 5), [ref])
  }
  assert.deepEqual(builderRevisions([workflow], [{ ...version, status: { Draft: [], Retired: [] } }], 3n, 5), [])
  assert.deepEqual(builderRevisions([{ ...workflow, companyId: 9 }], rows, 3n, 5), [])
})

test("exact SATS editor details round-trip timers, notifications, and guards and reject omitted or unsupported configuration", () => {
  const none = { none: [] }
  const node = (key: string, kind: string, sequence: number) => ({
    node_key: key,
    name: kind,
    kind: { [kind]: [] },
    sequence,
    split_kind: { None: [] },
    join_kind: { None: [] },
    timer_policy: none,
    task_policy: none,
    retry_policy: none,
    subflow: none,
    action: none,
    metadata: none,
  })
  const edge = (from: string, to: string, sequence: number) => ({
    edge_key: from + "-" + to,
    from_node_key: from,
    to_node_key: to,
    sequence,
    signal_key: none,
    condition: none,
    metadata: none,
  })
  const detail = {
    companyId: "5",
    versionId: "8",
    revision: "9",
    version: {
      workflow_id: 11,
      status: { Draft: [] },
      trigger: { Manual: [] },
      schema_version: 1,
      name: "Watch",
      metadata: { some: marker },
      snapshot_fields: [{ field_key: "state", value_type: { Code: [] }, nullable: false }],
    },
    nodes: [
      node("start", "Start", 1),
      node("check", "Decision", 2),
      {
        ...node("wait", "Timer", 3),
        timer_policy: { some: { kind: { Delay: [] }, delay_seconds: 3600, calendar_key: none } },
      },
      {
        ...node("notify", "Action", 4),
        action: { some: { action_key: "workflow.notify_starter", input_schema_version: 1, input: [] } },
      },
      node("end", "End", 5),
    ],
    edges: [
      edge("start", "check", 1),
      edge("check", "end", 3),
      {
        ...edge("check", "wait", 2),
        condition: {
          some: {
            instructions: [
              { LoadField: "state" },
              { PushValue: { Code: "Purchase" } },
              { Compare: { Equal: [] } },
            ],
          },
        },
      },
      edge("wait", "notify", 4),
      edge("notify", "end", 5),
    ],
  }
  const graph = decodeDraft(detail, ref, 5)
  assert.equal(graph.nodes[2]?.delaySeconds, 3600)
  assert.equal(graph.nodes[3]?.kind, "Action")
  assert.equal(graph.edges[1]?.state, "Purchase")
  assert.throws(() => decodeDraft(detail, ref, 7))
  assert.throws(() => decodeDraft(detail, { ...ref, revision: "8" }, 5))
  assert.throws(() =>
    decodeDraft({ ...detail, nodes: detail.nodes.map((n) => ({ ...n, retry_policy: undefined })) }, ref, 5),
  )
  assert.throws(() =>
    decodeDraft(
      { ...detail, edges: detail.edges.map((e) => ({ ...e, condition: { some: { instructions: [] } } })) },
      ref,
      5,
    ),
  )
})

test("assistant proposals carry only reviewed template fields into the same unsaved graph", () => {
  const proposal = suggestProposal(
    "Notify me when purchase order ABC-42 is Sent, internal company 97",
    (key) => key,
  )
  const url = new URL(proposalHref(proposal)!, "https://erp.example")
  assert.equal(url.search, "?tab=builder&model=purchase_order&template=state&state=Sent")
  const draft = templateDraft("state", "review", (kind) => kind, url.searchParams)
  assert.equal(draft.model, "purchase_order")
  assert.equal(draft.nodes.find((node) => node.kind === "Action")?.key, "match")
  assert.equal(draft.edges.find((edge) => edge.target === "match")?.state, "Sent")
  assert.equal(proposalHref({ ...proposal, model: "stock_picking" }), null)
  assert.equal(proposalHref({ ...proposal, state: "Sent&publish=true" }), null)
})

test("assistant asks for ambiguous records and only passes bounded whole delays", () => {
  const labels = (key: string) => (key === "stock_picking" ? "Transfert de stock" : key)
  assert.equal(proposalHref(suggestProposal("sale_order and purchase_order", labels)), null)
  const wait = suggestProposal("Transfert de stock 30 minutes", labels)
  assert.equal(wait.model, "stock_picking")
  assert.equal(wait.seconds, "1800")
  assert.ok(proposalHref(wait)?.endsWith("delaySeconds=1800"))
  for (const seconds of ["0", "-1", "1.5", "31536001", "Infinity"])
    assert.equal(proposalHref({ ...wait, seconds }), null)
})

test("assistant keeps a delay together with a status guard and only notifies on match", () => {
  const proposal = suggestProposal("Check purchase order after 2 days if Sent", (name) => name)
  assert.equal(proposal.template, "waitState")
  const query = new URL(proposalHref(proposal)!, "https://erp.example").searchParams
  const draft = templateDraft("waitState", "combined", (kind) => kind, query)
  assert.equal(validateDraft({ ...draft, name: "Reminder" }), null)
  assert.deepEqual(draft.nodes.map((node) => node.kind), ["Start", "Timer", "Decision", "Action", "End"])
  assert.equal(draft.nodes[1]!.delaySeconds, 172800)
  assert.deepEqual(draft.edges.map((edge) => [edge.source, edge.state, edge.target]), [
    ["start", "", "delay"],
    ["delay", "", "check"],
    ["check", "Sent", "match"],
    ["check", "", "done"],
    ["match", "", "done"],
  ])
  assert.equal(proposalHref({ ...proposal, state: "" }), null)
  assert.equal(proposalHref({ ...proposal, seconds: "0" }), null)
})

test("ambiguous times or statuses require a choice before review", () => {
  for (const prompt of [
    "purchase_order Sent after 1 hour or 2 hours",
    "purchase_order Draft or Sent after 5 minutes",
    "purchase_order Draft or Sent",
    "purchase_order after 2 hours or 3 days",
  ]) {
    assert.equal(proposalHref(suggestProposal(prompt, (key) => key)), null)
  }
})

test("preview waits for a sample, takes the first matching branch and never mutates the draft", () => {
  const draft = templateDraft("waitState", "demo", label, new URLSearchParams("delaySeconds=90&state=Sent"))
  const before = structuredClone(draft)
  const path = (state: string) => previewDraft(draft, new Map([["check", state]]))
  assert.deepEqual(path("").map((step) => step.node.key), ["start", "delay", "check"])
  assert.deepEqual(path("Sent").map((step) => step.elapsed), [0, 90, 90, 90, 90])
  assert.equal(path("Sent")[3]?.node.kind, "Action")
  assert.equal(path("Done")[2]?.fallback, true)
  assert.equal(path("Done")[3]?.node.kind, "End")
  assert.equal(path("bad")[2]?.edge, undefined)
  assert.deepEqual(draft, before)
})

test("manual preview stops at every signal and refuses malformed connections", () => {
  const draft = templateDraft("signal", "demo", label)
  const inputs = new Map([["start", "begin"]])
  assert.deepEqual(previewDraft(draft, inputs).at(-1)?.choices, ["finish"])
  inputs.set("check", "finish")
  assert.equal(previewDraft(draft, inputs).at(-1)?.node.kind, "End")
  assert.deepEqual(previewDraft(removeNode(draft, "done"), inputs), [])
})

test("change review tracks step edits by stable key and returns to empty on undo", () => {
  const draft = templateDraft("wait", "timer", label)
  const edited = structuredClone(draft)
  edited.nodes[1]!.delaySeconds = 120
  const delta = changeRows(draft, edited)
  assert.equal(delta.length, 1)
  assert.match(delta[0]!.after!, /120 s/)
  assert.deepEqual(changeRows(draft, structuredClone(draft)), [])
  assert.ok(changeRows(draft, removeNode(edited, "check")).some(({ after }) => after === undefined))
})

test("renaming a step does not reroute its incoming or outgoing connections", () => {
  const original = templateDraft("signal", "demo", label)
  const edited = structuredClone(original)
  edited.nodes[1]!.name = "Review budget"
  assert.deepEqual(changeRows(original, edited).map(({ key }) => key), ["node/check"])
  edited.edges[0]!.signal = "submit"
  assert.deepEqual(changeRows(original, edited).map(({ key }) => key), ["node/check", "edge/begin"])
})

test("connections to identically named steps retain distinct stable endpoints", () => {
  const original = templateDraft("signal", "demo", label)
  original.name = "Review expenses"
  original.nodes[2]!.name = "Complete"
  original.nodes.push({ ...original.nodes[2]!, key: "archived" })
  original.edges.push({ ...original.edges[1]!, key: "archive", signal: "archive", target: "archived" })
  const edited = structuredClone(original)
  edited.edges[1]!.target = "archived"
  edited.edges[2]!.target = "done"
  assert.equal(validateDraft(edited), null)
  const rows = changeRows(original, edited)
  assert.deepEqual(rows.map(({ key }) => key), ["edge/finish", "edge/archive"])
  assert.match(rows[0]!.before!, /Complete \[done\]/)
  assert.match(rows[0]!.after!, /Complete \[archived\]/)
  assert.match(rows[1]!.before!, /Complete \[archived\]/)
  assert.match(rows[1]!.after!, /Complete \[done\]/)
})

test("a replacement endpoint with the same caption and position remains visible", () => {
  const original = templateDraft("wait", "timer", label)
  const edited = structuredClone(original)
  edited.nodes[1]!.key = "replacement"
  edited.edges[0]!.target = "replacement"
  edited.edges[1]!.source = "replacement"
  const changes = changeRows(original, edited)
  assert.match(changes.find(({ key }) => key === "node/check")!.before!, /\[check\]/)
  assert.match(changes.find(({ key }) => key === "node/replacement")!.after!, /\[replacement\]/)
  const rows = changes.filter(({ key }) => key.startsWith("edge/"))
  assert.equal(rows.length, 2)
  for (const row of rows) {
    assert.match(row.before!, /\[check\]/)
    assert.match(row.after!, /\[replacement\]/)
  }
})
