import { test } from "node:test"
import assert from "node:assert/strict"
import { makeStep, newDraft } from "./workflow-design"
import { executionTrace, type ExecutionInput } from "./workflow-execution-model"

const scope = { organizationId: 5, companyId: 9, workflowVersionId: 18 }
const instance = { ...scope, id: 21, revision: 3, state: { tag: "Active" }, activeTokenCount: 1 }
const steps = [makeStep("Approval", "review"), makeStep("Delay", "wait"), makeStep("Task", "follow")]
const design = { ...newDraft(), steps }
const edges = [
  { ...scope, fromNodeKey: "review", toNodeKey: "wait", signalKey: { some: "approved" } },
  { ...scope, fromNodeKey: "review", toNodeKey: "end", signalKey: "rejected" },
]
const start = {
  organization_id: "5", company_id: 9n, workflow_version_id: 18, instance_id: 21,
  command_kind: { Start: [] }, next_node_key: { some: "review" }, prior_revision: 0, next_revision: 1,
  recorded_at: { __timestamp_micros_since_unix_epoch__: 1772452800000000n },
}
const decision = {
  ...scope, instanceId: 21, commandKindTag: "HumanDecision", priorRevision: 1, nextRevision: 2,
  priorNodeKey: "review", nextNodeKey: "wait", reason: "a private comment", actor: "private actor id",
}
const timer = {
  ...scope, instanceId: 21, commandKind: { tag: "Timer" }, priorRevision: 2, nextRevision: 3,
  priorNodeKey: "wait", nextNodeKey: "follow", recordedAt: "2026-03-02T13:00:00Z",
}
const base: ExecutionInput = { design, instance, events: [timer, decision, start], nodes: [], edges }

test("orders real transitions and identifies the current step without displaying raw evidence", () => {
  const result = executionTrace(base)
  assert.equal(result.partial, false)
  assert.deepEqual(result.entries.map(e => e.summary), ["Run started", "Approved", "Delay elapsed"])
  assert.equal(result.entries[0].to, "Manager approval")
  assert.equal(result.entries[0].at?.toISOString(), "2026-03-02T12:00:00.000Z")
  assert.equal(result.entries[2].at?.toISOString(), "2026-03-02T13:00:00.000Z")
  assert.deepEqual(result.waiting, { status: "Awaiting completion", name: "Review record" })
  assert.doesNotMatch(JSON.stringify(result), /private/)
})

test("rejects foreign history, nodes and edges, marks gaps and avoids stale waiting claims", () => {
  const foreign = [
    { ...timer, instanceId: 8 }, { ...timer, workflowVersionId: 22 },
    { ...timer, companyId: 10 }, { ...timer, organizationId: 19 },
  ]
  const result = executionTrace({
    ...base, events: [decision, ...foreign], nodes: [{ ...scope, companyId: 10, nodeKey: "review", name: "foreign step" }],
    edges: [edges[0], { ...edges[1], workflowVersionId: 19 }],
  })
  assert.equal(result.entries.length, 1)
  assert.equal(result.entries[0].summary, "Decision recorded")
  assert.equal(result.entries[0].from, "Manager approval")
  assert.equal(result.entries[0].gap, true)
  assert.equal(result.partial, true)
  assert.equal(result.waiting, null)
  assert.equal(executionTrace({ ...base, events: [] }).entries.length, 0)
})

test("a shared destination is ambiguous and a terminal instance never appears to be waiting", () => {
  const input = {
    ...base, instance: { ...instance, revision: 2, state: "Completed" },
    events: [start, { ...decision, nextNodeKey: "end" }],
  }
  assert.equal(executionTrace(input).entries[1].summary, "Rejected")
  const ambiguous = executionTrace({ ...input, edges: [{ ...edges[0], toNodeKey: "end" }, edges[1]] })
  assert.equal(ambiguous.entries[1].summary, "Decision recorded")
  assert.equal(ambiguous.waiting, null)
  assert.equal(executionTrace({ ...base, instance: { ...instance, state: "Cancelled" } }).waiting, null)
})

test("a purchase confirmation requires an action receipt and uses the version's node label", () => {
  const result = {
    ...timer, priorNodeKey: "confirm", nextNodeKey: "end",
    commandKind: "ActionResult", actionKey: { some: "confirm_purchase_order" },
  }
  const input = { ...base, nodes: [{ ...scope, nodeKey: "confirm", name: "Confirm purchase order" }] }
  assert.equal(executionTrace({ ...input, events: [result] }).entries[0].summary, "Action result recorded")
  const [entry] = executionTrace({ ...input, events: [{ ...result, domainReceipt: "internal receipt" }] }).entries
  assert.equal(entry.summary, "Purchase order confirmed")
  assert.equal(entry.from, "Confirm purchase order")
})

test("uses the current revision for active approvals and timers, and handles conflicting evidence conservatively", () => {
  const prior = { ...base, instance: { ...instance, revision: 1 }, events: [start] }
  assert.equal(executionTrace(prior).waiting?.status, "Awaiting approval")
  const waiting = { ...base, instance: { ...instance, revision: 2 }, events: [start, decision] }
  assert.equal(executionTrace(waiting).waiting?.status, "Waiting for timer")
  const conflict = executionTrace({ ...waiting, events: [start, decision, { ...decision, nextNodeKey: "end" }] })
  assert.equal(conflict.waiting, null)
  assert.equal(conflict.partial, true)
})
