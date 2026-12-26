import assert from "node:assert/strict"
import test from "node:test"
import {
  importTaskHref,
  pendingImportReviews,
  readImportTaskLocation,
  withImportTaskLocation,
} from "./import-task-navigation"

const location = {
  taskId: "a".repeat(32),
  companyId: 3,
  view: "decisions" as const,
  reviewId: "71",
}

test("saved import links restore their task, company, review and view across conversations", () => {
  const href = importTaskHref(location)
  assert.equal(
    href,
    "/settings?section=imports&importTask=" +
      location.taskId +
      "&importCompany=3&importView=decisions&sourceReview=71&sourceReviewCompany=3#import-task",
  )
  assert.deepEqual(
    readImportTaskLocation(new URL(href, "https://example.com").search, 3),
    location,
  )
  assert.equal(
    readImportTaskLocation(new URL(href, "https://example.com").search, 4),
    null,
  )
})

test("task navigation preserves the workspace and removes an unrelated pinned source revision", () => {
  const previous = new URL(
    "https://example.com/settings?section=imports&filter=open&sourceReviewItem=12&sourceReviewRevision=4",
  )
  const next = withImportTaskLocation(previous, {
    ...location,
    view: "results",
  })
  assert.equal(next.searchParams.get("filter"), "open")
  assert.equal(next.searchParams.get("section"), "imports")
  assert.equal(next.searchParams.get("importView"), "results")
  assert.equal(next.searchParams.has("sourceReviewItem"), false)
  assert.equal(next.searchParams.has("sourceReviewRevision"), false)
  assert.equal(previous.searchParams.get("sourceReviewItem"), "12")
})

test("the trace tab restores inside the same company and task", () => {
  const trace = { ...location, view: "trace" as const }
  const search = new URL(importTaskHref(trace), "https://example.com").search
  assert.deepEqual(readImportTaskLocation(search, 3), trace)
  assert.equal(readImportTaskLocation(search, 4), null)
})

test("untrusted links cannot select another company, an invalid task, or an invalid review", () => {
  assert.equal(
    readImportTaskLocation("?importTask=../other&importCompany=3", 3),
    null,
  )
  assert.equal(
    readImportTaskLocation(
      "?importTask=" +
        location.taskId +
        "&importCompany=3&sourceReviewCompany=3&sourceReview=0",
      3,
    ),
    null,
  )
  assert.throws(
    () => importTaskHref({ ...location, companyId: 0 }),
    /valid saved import/,
  )
  assert.throws(
    () => importTaskHref({ ...location, taskId: "../other" }),
    /valid saved import/,
  )
})

test("held rows link only to a task-bound, unresolved review and keep its authoritative count", () => {
  const pending = { id: "71", title: "Products", pending: 23 }
  assert.deepEqual(pendingImportReviews([pending, { id: "72", title: "Contacts", pending: 0 }]), [pending])
  assert.deepEqual(pendingImportReviews(undefined), [])
  const target = { ...location, reviewId: pending.id, reviewFilter: "needs_review" as const }
  const url = new URL(importTaskHref(target), "https://example.com")
  assert.equal(url.searchParams.get("sourceReviewFilter"), "needs_review")
  assert.deepEqual(readImportTaskLocation(url.search, 3), target)
  assert.equal(readImportTaskLocation(url.search, 4), null)
  assert.equal(withImportTaskLocation(url, { ...location, view: "results" }).searchParams.has("sourceReviewFilter"), false)
  url.searchParams.set("sourceReviewCompany", "4")
  assert.equal(readImportTaskLocation(url.search, 3)?.reviewFilter, undefined)
})

test("a change-set link pins one comparison revision and group, and clears both on normal task navigation", () => {
  const focus = { groupId: "b".repeat(64), revision: "c".repeat(64) }
  const target = { taskId: location.taskId, companyId: 3, view: "decisions" as const, changesetFocus: focus }
  const url = new URL(importTaskHref(target), "https://example.com")
  assert.deepEqual(readImportTaskLocation(url.search, 3), target)
  assert.equal(readImportTaskLocation(url.search, 4), null)
  const next = withImportTaskLocation(url, location)
  assert.equal(next.searchParams.has("changesetGroup"), false)
  assert.equal(next.searchParams.has("changesetRevision"), false)
  url.searchParams.delete("changesetRevision")
  assert.equal(readImportTaskLocation(url.search, 3), null)
  url.searchParams.set("changesetRevision", focus.revision)
  url.searchParams.set("importView", "preview")
  assert.equal(readImportTaskLocation(url.search, 3), null)
  assert.throws(() => importTaskHref({ ...location, changesetFocus: focus }), /valid saved import/)
})
