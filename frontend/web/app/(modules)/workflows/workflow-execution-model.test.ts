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

const check = makeStep("Condition", "check")
const send = makeStep("External", "send")
const route = { ...decision, commandKindTag: "Branch", priorNodeKey: "check", nextNodeKey: "send" }

test("shows recorded condition outcomes, including false, and handles older routes without a result", () => {
  const input = {
    ...base, design: { ...design, steps: [check, send] }, instance: { ...instance, revision: 2 },
    events: [{ ...start, next_node_key: "check" }, route],
  }
  const result = executionTrace(input)
  assert.equal(result.entries[1].summary, "Condition matched")
  assert.deepEqual(result.waiting, { name: send.name, status: "Awaiting webhook delivery" })
  const shared = { ...input, design: { ...design, steps: [{ ...check, reject_to: "send" }, send] } }
  assert.equal(executionTrace(shared).entries[1].summary, "Condition checked")
  const recorded = (value: boolean) => executionTrace({
    ...shared, events: [input.events[0], { ...route, condition_result: { some: value } }],
  })
  assert.equal(recorded(false).entries[1].summary, "Condition did not match")
  assert.equal(recorded(true).entries[1].summary, "Condition matched")
})

test("uses redacted receipt flags for external and purchase actions without exposing delivery data", () => {
  const event = {
    ...timer, commandKind: "ActionResult", priorNodeKey: send.key, nextNodeKey: "end",
    actionKey: "workflow.record_reference", reason: "private response",
  }
  const input = { ...base, design: { ...design, steps: [check, send] } }
  const delivered = executionTrace({ ...input, events: [{ ...event, hasDomainReceipt: true }] })
  assert.equal(delivered.entries[0].summary, "Webhook delivered")
  assert.doesNotMatch(JSON.stringify(delivered), /private/)
  assert.equal(executionTrace({ ...input, events: [event] }).entries[0].summary, "Action result recorded")
  const denied = { ...event, hasDomainReceipt: true, authorizationOutcome: { tag: "Denied" } }
  assert.equal(executionTrace({ ...input, events: [denied] }).entries[0].summary, "Permission denied")
  const purchase = { ...event, has_domain_receipt: true, actionKey: "confirm_purchase_order", priorNodeKey: "confirm" }
  assert.equal(executionTrace({ ...base, events: [purchase] }).entries[0].summary, "Purchase order confirmed")
})

const parallel = { ...makeStep("Task", "review"), role_id: 3, parallel_role_ids: [4, 9] }
const split = [2, 0, 1].map(i => ({ ...route, priorNodeKey: "start", nextNodeKey: `review:role:${i}` }))
const parallelInput = {
  ...base, design: { ...design, steps: [parallel, send] },
  instance: { ...instance, revision: 2, activeTokenCount: 3 },
  events: [{ ...start, next_node_key: "start" }, ...split],
}

test("groups one fork revision and follows individual arrivals until the final task releases the join", () => {
  const fork = executionTrace(parallelInput)
  assert.equal(fork.partial, false)
  assert.equal(fork.entries.length, 2)
  assert.equal(fork.entries[1].summary, "Parallel tasks started")
  assert.equal(fork.waiting?.status, "Awaiting 3 parallel tasks")
  const first = {
    ...decision, priorRevision: 2, nextRevision: 3, priorNodeKey: "review:role:2", nextNodeKey: undefined,
  }
  const intermediate = { ...parallelInput, instance: { ...instance, activeTokenCount: 2 }, events: [...parallelInput.events, first] }
  const joined = executionTrace(intermediate)
  assert.equal(joined.entries[2].from, "Review record · Task 3 of 3")
  assert.equal(joined.entries[2].summary, "Task completed")
  assert.equal(joined.waiting?.status, "Awaiting 2 parallel tasks")
  const second = { ...first, priorRevision: 3, nextRevision: 4, priorNodeKey: "review:role:0", nextNodeKey: "review:join" }
  const last = { ...route, priorRevision: 4, nextRevision: 5, priorNodeKey: "review:role:1" }
  const complete = executionTrace({
    ...parallelInput, instance: { ...instance, revision: 5 }, events: [...intermediate.events, second, last],
  })
  assert.equal(complete.partial, false)
  assert.equal(complete.entries[3].to, "Wait for all tasks")
  assert.equal(complete.entries[4].summary, "All parallel tasks completed")
  assert.equal(complete.waiting?.status, "Awaiting webhook delivery")
  assert.doesNotMatch(JSON.stringify(complete), /:role:|:join/)
})

test("partial and contradictory forks never establish a current parallel wait", () => {
  const [begin, one, two, three] = parallelInput.events
  for (const events of [
    [begin, one], [begin, one, two, two], [begin, one, two, { ...three, companyId: 99 }],
    [begin, one, two, { ...three, conditionResult: false }],
  ]) {
    const trace = executionTrace({ ...parallelInput, events })
    assert.equal(trace.partial, true)
    assert.equal(trace.waiting, null)
  }
})

test("a condition feeding a fork preserves the condition outcome once", () => {
  const trace = executionTrace({
    ...parallelInput, design: { ...design, steps: [check, parallel] },
    events: [{ ...start, next_node_key: "check" }, ...split.map(row => ({ ...row, priorNodeKey: "check", conditionResult: true }))],
  })
  assert.deepEqual(trace.entries.map(e => e.summary), ["Run started", "Condition matched"])
  assert.equal(trace.entries[1].to, "Review record · 3 parallel tasks")
})

test("the join of one parallel group can start the next group without inventing a missing revision", () => {
  const second = { ...parallel, key: "stock", name: "Check stock", parallel_role_ids: [4] }
  const arrivals = [0, 1, 2].map(i => ({
    ...decision, priorRevision: i + 2, nextRevision: i + 3, priorNodeKey: `review:role:${i}`,
    nextNodeKey: i === 2 ? "review:join" : undefined, commandKindTag: i === 2 ? "Branch" : "HumanDecision",
  }))
  const tasks = [0, 1].map(i => ({
    ...route, priorRevision: 5, nextRevision: 6, priorNodeKey: "review:join", nextNodeKey: `stock:role:${i}`,
  }))
  const result = executionTrace({
    ...base, design: { ...design, steps: [parallel, second] },
    instance: { ...instance, revision: 6, activeTokenCount: 2 },
    events: [...parallelInput.events, ...arrivals, ...tasks],
  })
  assert.equal(result.partial, false)
  assert.equal(result.entries[4].summary, "All parallel tasks completed")
  assert.equal(result.entries[5].from, "Wait for all tasks")
  assert.equal(result.entries[5].summary, "Parallel tasks started")
  assert.deepEqual(result.waiting, { name: second.name, status: "Awaiting 2 parallel tasks" })
})

test("a successful webhook can release a parallel group", () => {
  const result = executionTrace({
    ...parallelInput, design: { ...design, steps: [send, parallel] },
    events: [{ ...start, next_node_key: "send" }, ...split.map(row => ({
      ...row, priorNodeKey: "send", action_key: "workflow.record_reference", hasDomainReceipt: true,
    }))],
  })
  assert.deepEqual(result.entries.map(e => e.summary), ["Run started", "Webhook delivered"])
  assert.equal(result.waiting?.status, "Awaiting 3 parallel tasks")
})

test("an escalation timer keeps the review open", () => {
  const review = { ...steps[0], escalation_role_id: 3, escalate_after_minutes: 20 }
  const trace = executionTrace({
    ...base, instance: { ...instance, revision: 2 }, design: { ...design, steps: [review] },
    events: [start, { ...decision, commandKindTag: "Timer", nextNodeKey: "review" }],
  })
  assert.equal(trace.entries[1].summary, "Task escalated")
  assert.equal(trace.waiting?.status, "Awaiting approval")
})
