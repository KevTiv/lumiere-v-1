import assert from "node:assert/strict"
import test from "node:test"
import type { Changeset, Group, Review } from "./model"
import { prepareProposal, proposalGroups, restoreProposal } from "./proposals"

const scope = "changeset:" + "e".repeat(64)
const device = crypto.randomUUID()
const review: Review = {
  version: 4,
  status: "draft",
  selection: null,
  focus: null,
  note: "Private note",
  staged: [],
  excluded: [],
  outcomes: [],
  impact: [],
}
const group: Group = {
  id: "b".repeat(64),
  record: "Confidential customer",
  adapter: "customer_summary",
  kind: "add",
  reason: "new_fact",
  holds: [],
  eligible: true,
  targetId: null,
  sources: [{ batchId: "1", itemId: "4", row: 6 }],
  changes: [
    { field: "unit", before: null, after: "kg", base: null },
    { field: "currency", before: null, after: "RWF", base: null },
    { field: "amount", before: null, after: "9356375", base: null },
  ],
}
const second: Group = { ...group, id: "c".repeat(64) }
const data: Changeset = {
  version: 1,
  organizationId: "7",
  companyId: "4097",
  taskId: "a".repeat(32),
  revision: "f".repeat(64),
  review,
  groups: [group, second],
}

test("a manual draft contains only opaque references and opens a current server diff", () => {
  const raw = prepareProposal(data, scope, device, group.id, "manual_review")
  assert.ok(raw)
  for (const field of [
    "Confidential",
    "Private",
    "amount",
    "RWF",
    "companyId",
    "actorIdentity",
    "metadata",
  ])
    assert.ok(!raw.includes(field))
  const restored = restoreProposal(data, scope, device, raw)
  assert.equal(restored?.length, 1)
  assert.equal(restored?.[0], group)
  assert.equal(prepareProposal(data, scope, device, "d".repeat(64), "manual_review"), undefined)
  assert.deepEqual(review.staged, [])
})

test("workflow proposals preserve a single operation, reason, measure, scope and complete membership", () => {
  const other: Group[] = [
    { ...group, id: "1".repeat(64), changes: [] },
    { ...group, id: "2".repeat(64), adapter: "period_sale" },
    { ...group, id: "3".repeat(64), sources: [{ batchId: "2", itemId: "4", row: 6 }] },
    { ...group, id: "4".repeat(64), reason: "possible_duplicate", kind: "conflict" },
  ]
  const all = { ...data, groups: [...data.groups, ...other] }
  const raw = prepareProposal(all, scope, device, second.id, "workflow_review")
  assert.ok(raw)
  assert.deepEqual(restoreProposal(all, scope, device, raw), [second, group])
  assert.equal(restoreProposal({ ...data, groups: [second] }, scope, device, raw), undefined)
  assert.equal(
    restoreProposal(
      { ...data, groups: [...data.groups, { ...group, id: "0".repeat(64) }] },
      scope,
      device,
      raw,
    ),
    undefined,
  )
  assert.deepEqual(
    proposalGroups({ ...data, review: { ...review, staged: [group.id] } }, group.id),
    [],
  )
  assert.deepEqual(
    proposalGroups({ ...data, review: { ...review, excluded: [group.id] } }, group.id),
    [],
  )
})

test("offline restore fails closed on a different device, task, grant, revision, review, hold or approval", () => {
  const raw = prepareProposal(data, scope, device, group.id, "manual_review")
  assert.ok(raw)
  assert.equal(restoreProposal(data, scope, crypto.randomUUID(), raw), undefined)
  assert.equal(restoreProposal(data, "changeset:" + "9".repeat(64), device, raw), undefined)
  const changed: Changeset[] = [
    { ...data, taskId: "9".repeat(32) },
    { ...data, revision: "9".repeat(64) },
    { ...data, review: undefined },
    { ...data, review: { ...review, status: "approved" } },
    { ...data, review: { ...review, version: 5 } },
    { ...data, groups: [{ ...group, blocker: "already_verified" }] },
  ]
  for (const current of changed)
    assert.equal(restoreProposal(current, scope, device, raw), undefined)
})

test("no automatic replay, write payloads, duplicate groups or expired proposals", () => {
  const raw = prepareProposal(data, scope, device, group.id, "manual_review")
  assert.ok(raw)
  const original = JSON.parse(raw)
  assert.equal(original.requestReview, true)
  for (const patch of [
    { requestReview: false },
    { opType: "merge" },
    { action: "stage" },
    { amount: "10" },
    { metadata: "note" },
    { payload: JSON.stringify([group.id, group.id]) },
    { payload: JSON.stringify([group.id, second.id]) },
    { createdAt: new Date(0).toISOString() },
  ]) {
    assert.equal(
      restoreProposal(data, scope, device, JSON.stringify({ ...original, ...patch })),
      undefined,
    )
  }
  assert.equal(restoreProposal(data, scope, device, "{"), undefined)
  assert.equal(restoreProposal(data, scope, device, "x".repeat(150001)), undefined)
})
