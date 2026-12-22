import assert from "node:assert/strict"
import test from "node:test"
import {
  groupsForTab,
  previewScopeKey,
  readChangeset,
  restoreCheckpoint,
  sourceHref,
  type Changeset,
  type PreviewScope,
} from "./model"
import { holdLabel, reviewLabels } from "./labels"

const scope: PreviewScope = {
  identity: "user",
  organizationId: 1,
  companyId: 7,
  taskId: "a".repeat(32),
  grantRevision: 1,
  reviewIds: ["5"],
}
const data: Changeset = {
  version: 1,
  taskId: scope.taskId,
  companyId: "7",
  revision: "b".repeat(64),
  groups: [
    {
      adapter: "journal",
      id: "c".repeat(64),
      kind: "link",
      reason: "journal_match",
      holds: [],
      record: "Store · 2024-04-24",
      targetId: "10",
      sources: [{ batchId: "5", itemId: "18", row: 25 }],
      changes: [{ field: "amount", before: "44891", after: "44891", base: null }],
    },
    {
      adapter: "shop_sale",
      id: "d".repeat(64),
      kind: "held",
      reason: "needs_evidence",
      holds: ["missing_date"],
      record: "Store · WINGS",
      targetId: null,
      sources: [{ batchId: "5", itemId: "21", row: 28 }],
      changes: [{ field: "product", before: null, after: "WINGS", base: null }],
    },
  ],
}

function request(body: unknown, status = 200) {
  const { signal } = new AbortController()
  return readChangeset(
    async (input, init) => {
      assert.equal(input, "/api/import-tasks/" + scope.taskId + "/changeset?company_id=7")
      assert.equal(init?.method, "GET")
      assert.equal(init?.cache, "no-store")
      assert.equal(init?.signal, signal)
      assert.equal(init?.body, undefined)
      return Response.json(body, { status })
    },
    scope,
    signal,
  )
}

test("read-only API accepts v1 and rejects malformed, repeated or out-of-scope groups", async () => {
  assert.deepEqual(await request(data), data)
  assert.equal(await request(data, 403), "denied")
  assert.equal(await request(data, 404), "unavailable")
  assert.equal(await request({ ...data, version: 2 }), "unavailable")
  assert.equal(await request({ ...data, revision: "" }), "unavailable")
  assert.equal(await request({ ...data, taskId: "f".repeat(32) }), "denied")
  assert.equal(await request({ ...data, companyId: "3" }), "denied")
  assert.equal(await request({ ...data, groups: [...data.groups, data.groups[0]] }), "unavailable")
  assert.equal(
    await request({
      ...data,
      groups: [{ ...data.groups[0], sources: [{ batchId: "6", itemId: "1", row: 2 }] }],
    }),
    "denied",
  )
})

test("links are rebuilt from current review membership, checkpoint cannot inject data or decisions", () => {
  assert.match(sourceHref(scope, "5")!, /sourceReview=5&sourceReviewCompany=7/)
  assert.equal(sourceHref(scope, "6"), undefined)
  for (const change of [
    { companyId: 9 },
    { taskId: "c".repeat(32) },
    { organizationId: 2 },
    { identity: "user2" },
    { grantRevision: 2 },
  ]) {
    assert.notEqual(previewScopeKey(scope), previewScopeKey({ ...scope, ...change }))
  }
  const first = restoreCheckpoint(data, null)
  assert.equal(first.tab, "conflicts")
  const selection = { ...first, tab: "changes", selected: data.groups[0].id, sourcesOpen: true }
  const raw = JSON.stringify({ ...selection, decisions: ["approve"], href: "untrusted" })
  assert.deepEqual(restoreCheckpoint(data, raw), selection)
  assert.deepEqual(restoreCheckpoint(data, "{"), first)
  assert.deepEqual(
    restoreCheckpoint(data, JSON.stringify({ ...selection, revision: "e".repeat(64) })),
    first,
  )
})

test("held groups get attention and local search and staging never change source records", () => {
  const state = restoreCheckpoint(data, null)
  const [link, held] = data.groups
  assert.deepEqual(groupsForTab(data.groups, state, {}, ""), [held])
  assert.deepEqual(groupsForTab(data.groups, { ...state, tab: "changes" }, {}, "wings"), [held])
  assert.deepEqual(
    groupsForTab(
      data.groups,
      { ...state, tab: "staged" },
      { [link.id]: "linkExisting", [held.id]: "keepErp" },
      "",
    ),
    [link],
  )
})

test("localized hold labels separate field and reason, including private language variants", () => {
  for (const language of ["en", "fr", "rw-x-fr", "sw"]) {
    const label = reviewLabels(language)
    assert.equal(
      holdLabel("missing_unit_price", label),
      label("unitPrice") + " · " + label("missing"),
    )
    assert.equal(holdLabel("future_unknown", label), label("needs_evidence"))
  }
})

test("one journal decision retains its sale details, separate updates and ambiguous references", async () => {
  const [link, held] = data.groups
  const sale = { ...held, sources: link.sources, kind: "add", reason: "new_fact", holds: [] }
  const combined = await request({ ...data, groups: [sale, link] })
  assert.ok(typeof combined !== "string")
  assert.equal(combined.groups.length, 1)
  assert.deepEqual(combined.groups[0].saleLines, [sale])
  assert.equal(
    groupsForTab(
      combined.groups,
      { tab: "changes", sourcesOpen: false, revision: combined.revision },
      {},
      "wings",
    ).length,
    1,
  )
  const ambiguous = await request({
    ...data,
    groups: [sale, link, { ...link, id: "3".repeat(64), targetId: "51" }],
  })
  assert.ok(typeof ambiguous !== "string")
  assert.equal(ambiguous.groups.length, 3)
  const update = await request({
    ...data,
    groups: [{ ...sale, kind: "update", reason: "source_changed" }, link],
  })
  assert.ok(typeof update !== "string")
  assert.equal(update.groups.length, 2)
})
