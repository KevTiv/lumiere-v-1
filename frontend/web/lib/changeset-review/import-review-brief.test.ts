import assert from "node:assert/strict"
import test from "node:test"
import { comparisonQuestions, isImportReviewBriefQuestion, readImportReviewBrief } from "../import-review-brief"
import { readImportTaskLocation } from "../import-task-navigation"
import { resolveChangesetFocus, type Changeset, type Group } from "./model"

const scope = { identity: "viewer", organizationId: 7, companyId: 3 }
const taskId = "a".repeat(32)
const revision = "b".repeat(64)
const task = {
  organizationId: "7",
  companyId: "3",
  requestId: taskId,
  conversationKey: "chat",
  status: "needs_review",
  handoff: { creator: "owner", recipient: "viewer", revision: 1, canManage: false, canReview: true },
  decision: {
    id: `${taskId}:purpose`, revision: 2, status: "approved",
    question: "How should these files be used?", options: [{ id: "prepare_import", label: "Prepare" }],
    allowOther: true, selectedOptionId: "prepare_import", otherText: null, decisionId: "c".repeat(32),
  },
  decisionReceipt: null,
  decisionHistory: [],
  files: [{ fileName: "report.csv", sha256: "d".repeat(64), size: 10, ordinal: 0 }],
  reviews: [
    { id: "71", title: "Sales", targetEntity: "source_observation", total: 4, pending: 2, confirmed: 1, excluded: 1 },
    { id: "72", title: "Products", targetEntity: "product", total: 2, pending: 0, confirmed: 2, excluded: 0 },
  ],
  warnings: [],
  error: null,
  createdAt: "2026-11-07T12:00:00Z",
}
const first: Group = {
  id: "e".repeat(64), adapter: "journal", kind: "conflict", reason: "possible_duplicate",
  record: "Shop", holds: ["missing_date"], targetId: null, changes: [],
  sources: [
    { batchId: "71", itemId: "81", row: 1 },
    { batchId: "71", itemId: "82", row: 2 },
    { batchId: "71", itemId: "81", row: 1 },
  ],
}
const second: Group = {
  ...first,
  id: "f".repeat(64), adapter: "shop_sale", kind: "held", reason: "needs_evidence",
  sources: [{ batchId: "71", itemId: "82", row: 2 }, { batchId: "72", itemId: "83", row: 1 }],
}
const data: Changeset = {
  version: 1, taskId, revision, companyId: "3", organizationId: "7",
  groups: [first, second],
  review: {
    version: 1, status: "draft", staged: [], excluded: [], note: "", selection: null, focus: null,
    impact: [], outcomes: [],
  },
}

function read(responses: Array<[status: number, body: unknown]>) {
  const { signal } = new AbortController()
  const calls: string[] = []
  const result = readImportReviewBrief(async (url, init) => {
    assert.equal(init?.method, "GET")
    assert.equal(init?.cache, "no-store")
    assert.equal(init?.signal, signal)
    assert.equal(init?.body, undefined)
    calls.push(String(url))
    const [status, body] = responses.shift()!
    return Response.json(body, { status })
  }, scope, taskId, signal)
  return { calls, result }
}

test("brief questions only match a status-only request", () => {
  assert.equal(isImportReviewBriefQuestion("What should I review next?", true), true)
  assert.equal(isImportReviewBriefQuestion("What should I review next?", false), false)
  assert.equal(isImportReviewBriefQuestion("What should I review next for this saved import?", false), true)
  assert.equal(isImportReviewBriefQuestion("Show the remaining import decisions", false), true)
  assert.equal(isImportReviewBriefQuestion("What should I review next? Approve every row.", true), false)
})

test("a brief reads the saved task and existing comparison, counting source identities without mixing totals", async () => {
  const { result, calls } = read([[200, task], [200, data]])
  const brief = await result
  assert.deepEqual(calls, [
    `/api/import-tasks/${taskId}?companyId=3`,
    `/api/import-tasks/${taskId}/changeset?company_id=3`,
  ])
  assert.equal(brief.kind, "ready")
  assert.equal(brief.sourceRows, 6)
  assert.equal(brief.pending.rowCount, 2)
  assert.equal(brief.pending.groupCount, 1)
  assert.deepEqual(readImportTaskLocation(new URL(brief.pending.groups[0].href, "https://example.test").search, 3), {
    taskId, companyId: 3, view: "decisions", reviewId: "71", reviewFilter: "needs_review",
  })
  assert.ok(brief.comparison !== "unavailable")
  assert.equal(brief.comparison.rowCount, 3)
  assert.deepEqual(brief.comparison.groups.map(({ reason, rowCount }) => [reason, rowCount]), [
    ["possible_duplicate", 2], ["needs_evidence", 2],
  ])
})

test("comparison questions use the canonical conflicts list and bound samples without replacing counts", () => {
  assert.ok(data.review)
  const groups = Array.from({ length: 10 }, (_, index): Group => ({
    ...second, id: String(index).padStart(64, "0"),
    sources: [{ batchId: "71", itemId: String(index + 1), row: index + 2 }],
  }))
  const brief = comparisonQuestions({ ...data, groups, review: { ...data.review, excluded: [groups[0].id] } }, 3)
  assert.equal(brief.groupCount, 9)
  assert.equal(brief.rowCount, 9)
  assert.equal(brief.groups.length, 6)
  const search = new URL(brief.groups[0].href, "https://example.test").search
  assert.equal(readImportTaskLocation(search, 4), null)
  const focus = readImportTaskLocation(search, 3)?.changesetFocus
  assert.deepEqual(focus, { groupId: groups[1].id, revision })
  assert.ok(focus)
  assert.equal(resolveChangesetFocus({ ...data, groups }, focus)?.selected, groups[1].id)
  assert.equal(resolveChangesetFocus({ ...data, groups, revision: first.id }, focus), undefined)
  assert.equal(resolveChangesetFocus(data, focus), undefined)
  assert.equal(resolveChangesetFocus({ ...data, groups, review: { ...data.review, excluded: [focus.groupId] } }, focus), undefined)
})

test("denied, wrong-scope, malformed and stale comparisons cannot supply a review link", async () => {
  for (const status of [401, 403, 404]) {
    const { result, calls } = read([[status, {}]])
    assert.deepEqual(await result, { kind: "denied" })
    assert.equal(calls.length, 1)
  }
  const noReview = read([[200, { ...task, handoff: { ...task.handoff, canReview: false } }]])
  assert.deepEqual(await noReview.result, { kind: "denied" })
  assert.equal(noReview.calls.length, 1)
  await assert.rejects(read([[200, { ...task, organizationId: "99" }]]).result, /organization changed/)
  for (const selection of [
    { ...data, companyId: "9" },
    { ...data, organizationId: "9" },
    { ...data, groups: [{ ...first, sources: [{ batchId: "73", itemId: "84", row: 4 }] }] },
  ]) {
    assert.deepEqual(await read([[200, task], [200, selection]]).result, { kind: "denied" })
  }
  for (const status of [200, 409, 503]) {
    const brief = await read([[200, task], [status, {}]]).result
    assert.equal(brief.kind, "ready")
    assert.equal(brief.comparison, "unavailable")
    assert.equal(brief.pending.rowCount, 2)
  }
})

test("a prepared task with all rows excluded reports no comparison questions without a comparison call", async () => {
  const { result, calls } = read([[200, {
    ...task, reviews: [{ ...task.reviews[0], pending: 0, confirmed: 0, excluded: 4 }],
  }]])
  const brief = await result
  assert.equal(brief.kind, "ready")
  assert.equal(brief.pending.rowCount, 0)
  assert.equal(brief.sourceRows, 4)
  assert.deepEqual(brief.comparison, { groupCount: 0, rowCount: 0, groups: [] })
  assert.equal(calls.length, 1)
})
