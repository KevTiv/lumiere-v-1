import assert from "node:assert/strict"
import test from "node:test"

import { stdbBffCommandPost } from "@lumiere/stdb/commands"

import {
  type DeliveryForm,
  allowedDeliveryTypes,
  projectDeliveryEffect,
  projectDeliveryInput,
  projectDeliveryState,
} from "./project-delivery"

const scope = { organizationId: 7n, companyId: 8n }
const project = { ...scope, id: "41", active: true }
const all = allowedDeliveryTypes(() => true)
const form = {
  projectId: project.id,
  intentType: "calendar_sync",
  idempotencyKey: " release-1 ",
  summary: "Release",
  start: "2030-01-15T10:00:00Z",
  end: "2030-01-15T10:15:00Z",
}
const input = (changes: DeliveryForm & { provider?: string; payload?: string } = {}) =>
  projectDeliveryInput(scope, [project], all, { ...form, ...changes })

test("queueing requires both permissions and an active project in the selected scope", () => {
  assert.deepEqual(
    allowedDeliveryTypes((_, action) => action === "write"),
    [],
  )
  assert.deepEqual(
    allowedDeliveryTypes((_, action) => action === "create"),
    [],
  )
  for (const [resource, type] of [
    ["project_project", "calendar_sync"],
    ["hr_payroll", "payroll_export"],
    ["account_move", "e_invoice"],
  ]) {
    assert.deepEqual(
      allowedDeliveryTypes((r, action) => action === "create" || r === resource),
      [type],
    )
  }
  for (const wrong of [{ companyId: 9n }, { organizationId: 9n }, { active: false }, { id: 0n }]) {
    assert.throws(() => projectDeliveryInput(scope, [{ ...project, ...wrong }], all, form))
  }
  assert.throws(() => projectDeliveryInput(scope, [project], ["payroll_export"], form))
  for (const idempotencyKey of [" ", "a".repeat(129), "a\nb"]) {
    assert.throws(() => input({ idempotencyKey }))
  }
})

test("calendar command is flat and only emits the ordered, exact UTC event", () => {
  const values = input({ payload: "ignore", documentId: "unused" })
  const { urlPath, init } = stdbBffCommandPost("queue_project_delivery", values)
  assert.equal(urlPath, "/api/operations/erp.queue_project_delivery")
  assert.equal(values.projectId, 41n)
  assert.equal(values.idempotencyKey, "release-1")
  assert.deepEqual(JSON.parse(values.payload), { summary: form.summary, start: form.start, end: form.end })
  assert.deepEqual(Object.keys(JSON.parse(String(init.body))).sort(), [
    "companyId",
    "idempotencyKey",
    "intentType",
    "payload",
    "projectId",
  ])
  assert.equal(JSON.parse(String(init.body)).projectId, 41)
  assert.throws(
    () =>
      stdbBffCommandPost("queue_project_delivery", {
        ...values,
        projectId: 9007199254740993n,
      }),
    /MAX_SAFE_INTEGER/,
  )
  for (const start of [
    form.end,
    "2030-02-31T10:00:00Z",
    "2029-01-01T10:00:00+00:00",
    "2029-01-01T10:00:00.000Z",
  ]) {
    assert.throws(() => input({ start }))
  }
  for (const summary of [" ", "a".repeat(257), "line\nbreak"]) assert.throws(() => input({ summary }))
  assert.ok(input({ summary: "📆".repeat(256) }))
})

test("exports can only queue digests and opaque document IDs with the correct provider", () => {
  const doc = { documentId: "doc_v2-3.pdf", documentSha256: "a".repeat(64), intentType: "e_invoice" }
  for (const [intentType, provider] of [
    ["payroll_export", "payroll_bridge"],
    ["e_invoice", "einvoice_bridge"],
  ]) {
    assert.deepEqual(JSON.parse(input({ ...doc, intentType, provider: "untrusted" }).payload), {
      provider,
      document_id: doc.documentId,
      document_sha256: doc.documentSha256,
    })
  }
  for (const documentId of ["", ".", "..", "a".repeat(129), "https://example.test", "a/b"]) {
    assert.throws(() => input({ ...doc, documentId }))
  }
  for (const documentSha256 of ["", "A".repeat(64), "a".repeat(63), "g".repeat(64)]) {
    assert.throws(() => input({ ...doc, documentSha256 }))
  }
})

test("readback requires a unique scoped business key, project, operation and consistent status", () => {
  const expected = input()
  const queued = { ...scope, ...expected, id: "32", status: "delivery_queued", attemptCount: 0 }
  const claimed = { ...queued, status: "delivery_claimed", attemptCount: 1 }
  const verified = { ...claimed, status: "verified", appliedAt: { microsSinceUnixEpoch: "12" } }
  assert.equal(projectDeliveryState(queued, scope), "queued")
  assert.equal(projectDeliveryState(claimed, scope), "claimed")
  assert.equal(projectDeliveryState(verified, scope), "verified")
  for (const row of [queued, claimed, verified]) {
    assert.deepEqual(projectDeliveryEffect([row], scope, expected), {
      resource: "project-integration-intents",
      id: "32",
    })
  }
  assert.throws(() => projectDeliveryEffect([queued, verified], scope, expected))
  for (const change of [
    { companyId: 9n },
    { organizationId: 9n },
    { projectId: 1n },
    { idempotencyKey: "other" },
    { intentType: "e_invoice" },
    { status: "unavailable" },
    { status: "review_required" },
    { status: "applied" },
    { appliedAt: "invalid" },
    { appliedAt: 0 },
    { attemptCount: 2 },
    { attemptCount: 0 },
    { lastError: "timeout" },
    { resultRef: "stub:old" },
  ])
    assert.equal(projectDeliveryEffect([{ ...verified, ...change }], scope, expected), null)
})

test("raw SATS delivery options need the same evidence as decoded projections", () => {
  const expected = input()
  const queued = {
    ...scope,
    ...expected,
    id: "72",
    projectId: { some: [41] },
    status: "delivery_queued",
    attempt_count: 0,
    applied_at: { none: [] },
    last_error: { none: [] },
    result_ref: { None: [] },
  }
  assert.equal(projectDeliveryState(queued, scope), "queued")
  const verified = {
    ...queued,
    status: "verified",
    attempt_count: 1,
    applied_at: { Some: [{ microsSinceUnixEpoch: "12" }] },
  }
  assert.equal(projectDeliveryState(verified, scope), "verified")
  assert.equal(projectDeliveryEffect([verified], scope, expected)?.id, "72")
  assert.equal(projectDeliveryState({ ...verified, last_error: { some: "failed" } }, scope), "review")
  assert.equal(projectDeliveryState({ ...verified, applied_at: { none: [] } }, scope), "review")
})
