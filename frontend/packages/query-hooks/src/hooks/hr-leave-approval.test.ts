import assert from "node:assert/strict"
import test from "node:test"

import { AmbiguousOperationEffectError } from "./operation-effect"
import {
  cancellableLeaveId,
  cancellationReason,
  hrLeaveStateTag,
  resolveLeaveStateEffect,
  type HrLeaveEffectProjection,
} from "./hr-leave-approval"

const row = (
  id: bigint,
  organizationId: bigint,
  companyId: bigint,
  state: unknown,
): HrLeaveEffectProjection => ({ id, organizationId, companyId, state })

const APPROVED = ["ValidatedOne", "Validated"] as const

test("normalises SATS enum shapes", () => {
  assert.equal(hrLeaveStateTag("Confirm"), "Confirm")
  assert.equal(hrLeaveStateTag({ tag: "ValidatedOne" }), "ValidatedOne")
  assert.equal(hrLeaveStateTag({ refused: [] }), "Refused")
  assert.equal(hrLeaveStateTag({ validated_one: [] }), "ValidatedOne")
  assert.equal(hrLeaveStateTag(null), "")
})

test("ambiguous projections and display wording cannot approve or cancel a leave", () => {
  for (const state of [{ tag: "Validated", Draft: [] }, { validated: [1] }, "Validé", "Validated!"]) {
    const leave = { ...row(5n, 1n, 3n, state), numberOfDays: 2 }
    assert.equal(hrLeaveStateTag(state), "")
    assert.equal(resolveLeaveStateEffect([leave], 1n, 3n, 5n, APPROVED), null)
    assert.equal(cancellableLeaveId(leave, 1n, 3n), undefined)
  }
})

test("resolves the exact leave in an expected state", () => {
  const rows = [row(4n, 1n, 3n, { tag: "Confirm" }), row(5n, 1n, 3n, { tag: "Validated" })]
  assert.deepEqual(resolveLeaveStateEffect(rows, 1n, 3n, 5n, APPROVED), { resource: "leave-requests", id: "5" })
  assert.deepEqual(resolveLeaveStateEffect([row(5n, 1n, 3n, "ValidatedOne")], 1n, 3n, 5n, APPROVED), {
    resource: "leave-requests",
    id: "5",
  })
})

test("accepts snake_case projection rows", () => {
  assert.deepEqual(
    resolveLeaveStateEffect([{ id: "5", organization_id: "1", company_id: "3", state: { tag: "Refused" } }], 1n, 3n, 5n, ["Refused"]),
    { resource: "leave-requests", id: "5" },
  )
})

test("returns null for the wrong state, e.g. approval routed to review", () => {
  assert.equal(resolveLeaveStateEffect([row(5n, 1n, 3n, { tag: "Confirm" })], 1n, 3n, 5n, APPROVED), null)
})

test("returns null for a missing leave or another organization or company", () => {
  assert.equal(resolveLeaveStateEffect([row(6n, 1n, 3n, "Validated")], 1n, 3n, 5n, APPROVED), null)
  assert.equal(resolveLeaveStateEffect([row(5n, 2n, 3n, "Validated")], 1n, 3n, 5n, APPROVED), null)
  assert.equal(resolveLeaveStateEffect([row(5n, 1n, 4n, "Validated")], 1n, 3n, 5n, APPROVED), null)
})

test("throws on duplicate leave ids", () => {
  assert.throws(
    () => resolveLeaveStateEffect([row(5n, 1n, 3n, "Validated"), row(5n, 1n, 3n, "Validated")], 1n, 3n, 5n, APPROVED),
    AmbiguousOperationEffectError,
  )
})

test("reset readback requires the saved request to be in draft", () => {
  const draft = resolveLeaveStateEffect([row(5n, 1n, 3n, { draft: [] })], 1n, 3n, 5n, ["Draft"])
  assert.deepEqual(draft, { resource: "leave-requests", id: "5" })
  for (const state of ["Validated", "ValidatedOne", "Confirm", "Refused"]) {
    assert.equal(resolveLeaveStateEffect([row(5n, 1n, 3n, state)], 1n, 3n, 5n, ["Draft"]), null)
  }
})

test("only a scoped single-approval request can open the cancellation form", () => {
  const id = 9007199254740993n
  const approved = { ...row(id, 1n, 3n, { tag: "Validated" }), numberOfDays: 5 }
  assert.equal(cancellableLeaveId(approved, 1n, 3n), id)
  assert.equal(cancellableLeaveId(approved, 1n, 4n), undefined)
  assert.equal(cancellableLeaveId(approved, 2n, 3n), undefined)
  for (const state of ["Draft", "Confirm", "ValidatedOne", "Cancelled", "Refused"]) {
    assert.equal(cancellableLeaveId({ ...approved, state }, 1n, 3n), undefined)
  }
  for (const numberOfDays of [undefined, 0, 5.1, NaN, -1, Infinity]) {
    assert.equal(cancellableLeaveId({ ...approved, numberOfDays }, 1n, 3n), undefined)
  }
  assert.equal(cancellableLeaveId({ ...approved, second_approver_id: "actor" }, 1n, 3n), undefined)
  assert.equal(cancellableLeaveId({ ...approved, deletedAt: 1n }, 1n, 3n), undefined)
})

test("cancellation requires a bounded nonblank reason and exact terminal readback", () => {
  assert.equal(cancellationReason("  rescheduled  "), "rescheduled")
  assert.equal(cancellationReason("   "), undefined)
  assert.equal(cancellationReason("😀".repeat(500)), "😀".repeat(500))
  assert.equal(cancellationReason("x".repeat(501)), undefined)
  const cancelled = row(5n, 1n, 3n, { cancelled: [] })
  assert.deepEqual(resolveLeaveStateEffect([cancelled], 1n, 3n, 5n, ["Cancelled"]), {
    resource: "leave-requests", id: "5",
  })
  for (const state of ["Refused", "Draft", "Validated", "ValidatedOne", "Confirm"]) {
    assert.equal(resolveLeaveStateEffect([{ ...cancelled, state }], 1n, 3n, 5n, ["Cancelled"]), null)
  }
  assert.equal(resolveLeaveStateEffect([{ ...cancelled, deleted_at: 1n }], 1n, 3n, 5n, ["Cancelled"]), null)
})

test("wire option wrappers distinguish absent approvals and deletions from present ones", () => {
  const request = { ...row(5n, 1n, 3n, "Validated"), numberOfDays: 2, secondApproverId: { none: [] }, deletedAt: { None: [] } }
  assert.equal(cancellableLeaveId(request, 1n, 3n), 5n)
  assert.equal(cancellableLeaveId({ ...request, secondApproverId: { some: ["actor"] } }, 1n, 3n), undefined)
  assert.equal(cancellableLeaveId({ ...request, deletedAt: { some: 1n } }, 1n, 3n), undefined)
  assert.equal(cancellableLeaveId({ ...request, deletedAt: { none: [1n] } }, 1n, 3n), undefined)
  assert.ok(resolveLeaveStateEffect([{ ...request, state: "Cancelled" }], 1n, 3n, 5n, ["Cancelled"]))
})
