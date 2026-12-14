import assert from "node:assert/strict"
import test from "node:test"

import { classifyHttpFailure, toWorkflowError, workflowErrorFromResponse, WorkflowError } from "./errors"

test("statuses map onto the taxonomy", () => {
  assert.equal(classifyHttpFailure(403, "x"), "permission_denied")
  assert.equal(classifyHttpFailure(404, "x"), "not_found")
  assert.equal(classifyHttpFailure(422, "x"), "validation")
  assert.equal(classifyHttpFailure(409, "Order is locked"), "conflict")
  assert.equal(classifyHttpFailure(409, "Picking already validated"), "already_applied")
  for (let status = 500; status <= 599; status++) {
    assert.equal(classifyHttpFailure(status, "x"), "outcome_unknown")
    const error = workflowErrorFromResponse(status, "x", "fallback")
    assert.equal(error.retryable, false)
    assert.equal(toWorkflowError(error, { idempotent: true }).retryable, true)
  }
  assert.equal(classifyHttpFailure(600, "x"), "server_failure")
})

test("response bodies surface the server message", () => {
  const json = workflowErrorFromResponse(422, '{"error":"Order has expired"}', "fallback")
  assert.equal(json.message, "Order has expired")
  assert.equal(json.kind, "validation")
  assert.equal(workflowErrorFromResponse(500, "", "fallback").message, "fallback")
  assert.equal(workflowErrorFromResponse(422, "plain text", "fallback").message, "plain text")
})

test("operation codes survive translated wording and override legacy replay phrases", () => {
  for (const [status, code, error] of [
    [422, "already_applied", "Le paiement a déjà été comptabilisé"],
    [409, "stale_revision", "Deze versie is verouderd"],
    [422, "approval_required", "Requires approval for an already posted invoice"],
    [422, "validation", "Unknown field: already confirmed"],
    [422, "permission_denied", "Refusé"],
    [422, "not_found", "Introuvable"],
    [409, "conflict", "This customer already confirmed another order"],
  ] as const) {
    const failure = workflowErrorFromResponse(status, JSON.stringify({ code, error }), "fallback")
    assert.equal(failure.message, error)
    assert.equal(failure.status, status)
    assert.equal(failure.kind, code)
    assert.equal(failure.needsReadback, code === "already_applied")
    assert.equal(failure.viewIsStale, ["stale_revision", "conflict", "not_found"].includes(code))
    assert.equal(failure.retryable, false)
  }
  const legacy = workflowErrorFromResponse(422, '{"error":"Invoice already posted"}', "fallback")
  assert.equal(legacy.kind, "already_applied")
})

test("invalid codes use the status alone and cannot authorize a retry", () => {
  for (const code of [null, {}, false, ["already_applied"], "ALREADY_APPLIED", "future", "retryable_transport"]) {
    const body = JSON.stringify({ code, error: "Invoice already posted" })
    assert.equal(workflowErrorFromResponse(422, body, "fallback").kind, "validation")
    assert.equal(workflowErrorFromResponse(409, body, "fallback").kind, "conflict")
  }
  for (const body of [
    "",
    "null",
    '{"details":{"code":"already_applied","error":"Invoice already posted"}}',
    '{"code":"validation","error":"Invoice already posted"',
  ]) {
    assert.equal(workflowErrorFromResponse(422, body, "Invoice already posted").kind, "validation")
  }
})

test("codes cannot override permission, resource, precondition or dispatch status", () => {
  for (const code of ["already_applied", "approval_required", "validation", "retryable_transport"]) {
    const body = JSON.stringify({ code, error: "Order already confirmed" })
    for (const status of [401, 403, 404, 410, 412, 429, 500, 503]) {
      const error = workflowErrorFromResponse(status, body, "failure")
      assert.equal(error.kind, classifyHttpFailure(status, "failure"))
      assert.equal(error.retryable, false)
    }
  }
})

test("a dropped connection is outcome_unknown unless the write is idempotent", () => {
  const dropped = new TypeError("fetch failed")
  assert.equal(toWorkflowError(dropped).kind, "outcome_unknown")
  assert.ok(toWorkflowError(dropped).needsReadback)
  assert.equal(toWorkflowError(dropped, { idempotent: true }).kind, "retryable_transport")
  assert.ok(toWorkflowError(dropped, { idempotent: true }).retryable)
})

test("workflow errors pass through unchanged", () => {
  const original = new WorkflowError("conflict", "x", { status: 409 })
  assert.equal(toWorkflowError(original), original)
  const unresolved = new WorkflowError("outcome_unknown", "canonical effect unresolved")
  assert.equal(toWorkflowError(unresolved, { idempotent: true }), unresolved)
})

test("real reducer rejections arrive as 422 and stay plain rejections, not conflicts or replays", () => {
  const rejections = [
    "Picking must be assigned before validation",
    "Sale order is locked",
    "No lines to invoice on this sale order",
    "Insufficient available quantity for product 4 (need 10, available 6)",
    "Cannot deliver more than on-hand for product 4 (have 6, need 10)",
    "Only draft or sent orders can receive new lines",
    "Sale order must be confirmed before invoicing",
    "Reference already exists for this payment account",
  ]
  for (const message of rejections) assert.equal(classifyHttpFailure(422, message), "validation", message)
})

test("a 422 that says the thing was already done is an already-applied replay", () => {
  for (const message of ["Payment is already posted", "Order already confirmed", "Picking already validated"]) {
    assert.equal(classifyHttpFailure(422, message), "already_applied", message)
    assert.ok(workflowErrorFromResponse(422, message, "x").needsReadback, message)
  }
})

test("a server rejection refreshes the view, a client-side check does not", () => {
  const server = workflowErrorFromResponse(422, '{"error":"Picking must be assigned before validation"}', "x")
  assert.equal(server.kind, "validation")
  assert.ok(server.rejectedByServer)
  assert.ok(server.needsRefresh)

  const client = new WorkflowError("validation", "companyId is required")
  assert.ok(!client.rejectedByServer)
  assert.ok(!client.needsRefresh)

  // Permission denial is definite; server faults require canonical reconciliation.
  assert.ok(!workflowErrorFromResponse(403, "permission denied", "x").needsRefresh)
  assert.ok(workflowErrorFromResponse(500, "boom", "x").needsRefresh)
})
