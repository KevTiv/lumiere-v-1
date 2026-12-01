import assert from "node:assert/strict"
import test from "node:test"

import { assignedImportReviews } from "./assigned-import-reviews"

const requestId = "a".repeat(32)
const identity = "ab".repeat(32)
const otherReviewer = "cd".repeat(32)
const scope = { identity, organizationId: 8001, companyId: 9001 }
const task = {
  requestId,
  companyId: "9001",
  status: "needs_review" as const,
  handoff: {
    creator: otherReviewer,
    recipient: identity,
    revision: 1,
    canManage: false,
    canReview: true,
  },
  files: [{ fileName: "warehouse.csv", ordinal: 0, sha256: "e".repeat(64), size: 12 }],
  reviews: [
    { id: "70", title: "Complete group", targetEntity: "source_observation", total: 1, pending: 0, confirmed: 1, excluded: 0 },
    { id: "71", title: "Dated inventory counts", targetEntity: "source_observation", total: 2, pending: 1, confirmed: 1, excluded: 0 },
  ],
}

test("projects the first unresolved group once with the canonical saved task link", () => {
  const [review, ...duplicates] = assignedImportReviews([task, task], scope)
  assert.deepEqual(duplicates, [])
  assert.equal(review?.title, "Dated inventory counts")
  assert.equal(review?.pending, 1)
  assert.equal(review?.href,
    `/settings?section=imports&importTask=${requestId}&importCompany=9001&importView=decisions&sourceReviewFilter=needs_review&sourceReview=71&sourceReviewCompany=9001#import-task`)
})

test("hides completed, revoked, reassigned, creator-owned and wrong-company cases", () => {
  const hidden = [
    { ...task, handoff: { ...task.handoff, recipient: null } },
    { ...task, handoff: { ...task.handoff, recipient: otherReviewer } },
    { ...task, handoff: { ...task.handoff, canReview: false } },
    { ...task, handoff: { ...task.handoff, canManage: true } },
    { ...task, reviews: [task.reviews[0]!] },
    { ...task, status: "inspection_ready" as const },
    { ...task, companyId: "9002" },
  ]
  for (const candidate of hidden) assert.deepEqual(assignedImportReviews([candidate], scope), [])
  assert.deepEqual(assignedImportReviews([task], { ...scope, identity: otherReviewer }), [])
  assert.deepEqual(assignedImportReviews([task], { ...scope, companyId: 9002 }), [])
})
