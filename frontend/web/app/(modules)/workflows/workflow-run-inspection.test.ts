import assert from "node:assert/strict"
import test from "node:test"
import {
  activeRunTarget,
  deliveryCancelTarget,
  deliveryProblem,
  inRunScope,
  pendingTimerTarget,
  runDecisions,
  runRows,
  subjectHref,
} from "./workflow-run-inspection"

const scope = { organizationId: "7", companyId: "12" }
const run = { ...scope, id: "9007199254740993", state: { tag: "Active" }, workflowVersionId: 2, revision: "4" }
const detail = { ...scope, id: 1, instanceId: run.id }
const timer = {
  ...detail,
  status: { Pending: [] },
  dueAt: { microsSinceUnixEpoch: "1700000000000000" },
  instanceActive: true,
  instanceRevision: "4",
  revision: 0,
}

test("only exact organization, company and run combinations can enter a timeline", () => {
  assert.equal(inRunScope(run, 7, 12), true)
  assert.equal(inRunScope(run, 7, null), false)
  assert.equal(inRunScope({ ...run, companyId: null }, 7, 12), false)
  assert.deepEqual(
    runRows(run, [
      detail,
      { ...detail, companyId: 13 },
      { ...detail, organizationId: "8" },
      { ...detail, instanceId: Number(run.id) },
      { ...detail, instanceId: "9007199254740992" },
    ]),
    [detail],
  )
})

test("timeline preserves all authorized steps in descending event order and redacts free text", () => {
  const historical = Array.from({ length: 14 }, (_, i) => ({
    ...detail,
    id: i + 1,
    workflowVersionId: 1,
    nextNodeKey: "old",
    reason: "secret",
    domainReceipt: "secret",
  }))
  const event = {
    ...detail,
    id: "18446744073709551615",
    workflow_version_id: 2,
    prior_node_key: "order",
    next_node_key: "notify",
    result_token_id: 3,
    authorization_outcome: { Denied: [] },
    commandKindTag: "ActionResult",
    hasDomainReceipt: true,
    recordedAt: { microsSinceUnixEpoch: 1_700_000_000_000_000 },
  }
  const { decisions, visited, tokenNodes } = runDecisions(run, [...historical, event])
  assert.equal(decisions.length, 15)
  assert.equal(decisions[0]?.id, 18446744073709551615n)
  assert.equal(decisions[0]?.when?.toISOString(), "2023-11-14T22:13:20.000Z")
  assert.equal(decisions[0]?.denied, true)
  assert.equal(decisions[0]?.hasReceipt, true)
  assert.equal(decisions[1]?.hasReceipt, true)
  assert.deepEqual([...visited], ["order", "notify"])
  assert.equal(tokenNodes.get("3"), "notify")
  assert.equal(JSON.stringify(decisions, (_, v) => (typeof v === "bigint" ? String(v) : v)).includes("secret"), false)
})

test("timer controls require a pending timer and preserve revision zero and native IDs", () => {
  const pending = pendingTimerTarget({ ...timer, id: run.id }, 12)
  assert.deepEqual(pending?.params, { companyId: 12n, timerId: 9007199254740993n, expectedTimerRevision: 0n })
  assert.equal(pending?.instanceRevision, 4n)
  assert.equal(pending?.due?.toISOString(), "2023-11-14T22:13:20.000Z")
  assert.equal(pendingTimerTarget({ ...timer, instanceRevision: 0 }, 12)?.instanceRevision, undefined)
  assert.equal(pendingTimerTarget({ ...timer, instanceActive: false }, 12)?.instanceRevision, undefined)
  assert.equal(pendingTimerTarget({ ...timer, revision: undefined }, 12), null)
  assert.equal(pendingTimerTarget({ ...timer, status: "Fired" }, 12), null)
  assert.equal(pendingTimerTarget(timer, 13), null)
  assert.equal(pendingTimerTarget({ ...timer, id: Number(run.id) }, 12), null)
})

test("run cancellation requires an active exact revision and active company", () => {
  assert.deepEqual(activeRunTarget(run, 12), { companyId: 12n, instanceId: 9007199254740993n, expectedRevision: 4n })
  assert.equal(activeRunTarget({ ...run, state: "Completed" }, 12), null)
  assert.equal(activeRunTarget({ ...run, revision: 0 }, 12), null)
  assert.equal(activeRunTarget(run, 13), null)
})

test("ambiguous and final deliveries expose step/attempt/receipt evidence and enforce revision + non-idempotent guards", () => {
  const ambiguous = deliveryProblem({
    ...detail,
    status: "ReconciliationRequired",
    deliveryGuarantee: "NonIdempotent",
    errorSummary: "webhook request failed: secret",
    queueJobId: 51,
    queueStatus: "DeadLettered",
    queueRevision: 2,
    revision: 1,
    attemptCount: 1,
    maxAttempts: 1,
    stepName: "Wire Transfer",
    nodeKey: "wire_transfer",
    attempts: [
      {
        id: 10,
        attemptKind: "OutboxReconciliationRequired",
        objectRevision: 1,
        queueJobId: 51,
        errorCategory: "Final lease expired without delivery confirmation",
        hasResponseFingerprint: false,
        recordedAt: { microsSinceUnixEpoch: 1_700_000_000_000_000 },
      },
    ],
    receipts: [
      {
        kind: "OutboxResult",
        objectRevision: 1,
        queueJobId: 51,
        hasQueueEffectReceipt: false,
        createdAt: { microsSinceUnixEpoch: 1_700_000_000_000_000 },
      },
    ],
  })
  assert.equal(ambiguous?.reconciliation, true)
  assert.equal(ambiguous?.nonIdempotent, true)
  assert.equal(ambiguous?.canRetry, false)
  assert.equal(ambiguous?.canCancel, true)
  assert.equal(ambiguous?.job, "51")
  assert.equal(ambiguous?.step, "Wire Transfer")
  assert.equal(ambiguous?.attempts.length, 1)
  assert.equal(ambiguous?.attempts[0]?.attemptKind, "OutboxReconciliationRequired")
  assert.equal(ambiguous?.receipts.length, 1)
  assert.equal(ambiguous?.receipts[0]?.kind, "OutboxResult")
  assert.equal(
    JSON.stringify(ambiguous, (_, v) => (typeof v === "bigint" ? String(v) : v)).includes("secret"),
    false,
  )

  const deadRow = {
    ...detail,
    status: { DeadLettered: [] },
    deliveryGuarantee: { ExternallyIdempotent: [] },
    errorSummary: "Webhook HTTP 503",
    queueJobId: 77,
    queueStatus: "DeadLettered",
    queueRevision: 4,
    revision: 3,
    attemptCount: 3,
    maxAttempts: 3,
  }
  const dead = deliveryProblem(deadRow)
  assert.equal(dead?.http, "503")
  assert.equal(dead?.reconciliation, false)
  assert.equal(dead?.canRetry, true)
  assert.equal(dead?.canCancel, true)
  assert.deepEqual(deliveryCancelTarget(deadRow, 12), {
    companyId: 12n,
    outboxId: 1n,
    expectedOutboxRevision: 3n,
    expectedQueueRevision: 4n,
  })
  assert.equal(deliveryCancelTarget(deadRow, 13), null)
  assert.equal(deliveryCancelTarget({ ...deadRow, queueStatus: "Cancelled" }, 12), null)
  assert.equal(deliveryCancelTarget({ ...deadRow, queueRevision: undefined }, 12), null)
  assert.equal(deliveryProblem({ ...detail, status: "Completed" }), null)
  assert.equal(deliveryProblem({ ...detail, status: "AwaitingDelivery" }), null)
})

test("only supported ERP models resolve to an exact record link", () => {
  assert.equal(subjectHref("stock_picking", 9007199254740993n), "/inventory?tab=transfers&filter=id%3A9007199254740993")
  assert.equal(subjectHref("custom", 123n), null)
})
