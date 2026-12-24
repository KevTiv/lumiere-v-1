import assert from "node:assert/strict"
import test from "node:test"
import {
  earlierActivity,
  groupsForTab,
  previewScopeKey,
  readChangeset,
  restoreCheckpoint,
  sourceHref,
  type Changeset,
  type PreviewScope,
} from "./model"
import { holdLabel, reviewLabels } from "./labels"
import { canWrite, disabledWriteAdapters, readyGroups, submitReview } from "./commands"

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

const [journal, held] = data.groups
const other = {
  ...journal,
  eligible: true,
  id: "e".repeat(64),
  targetId: "11",
  sources: [{ batchId: "5", itemId: "35", row: 30 }],
}
const live = {
  ...data,
  organizationId: "1",
  groups: [{ ...journal, eligible: true }, held, other],
  review: {
    status: "draft" as const,
    version: 3,
    staged: [],
    excluded: [other.id],
    note: "",
    selection: null,
    focus: journal.id,
    impact: [],
    outcomes: [],
  },
}

test("live review verifies tenant, membership, readiness, selection and impact before rendering", async () => {
  assert.deepEqual(await request(live), live)
  assert.equal(await request({ ...live, organizationId: undefined }), "denied")
  assert.equal(await request({ ...live, organizationId: "8" }), "denied")
  for (const patch of [
    { staged: [held.id] },
    { staged: [other.id] },
    { staged: [journal.id] },
    { staged: [journal.id, journal.id] },
    { status: "approved" },
    { excluded: ["1".repeat(64)] },
  ])
    assert.equal(await request({ ...live, review: { ...live.review, ...patch } }), "unavailable")
  const old = JSON.stringify({ ...restoreCheckpoint(data, null), reviewVersion: 2 })
  assert.equal(restoreCheckpoint(live, old).selected, journal.id)
})

test("bulk staging includes only ready nonexcluded journals and supplies an exact preview version", async () => {
  let payload
  const result = await submitReview(
    async (url, init) => {
      assert.equal(url, "/api/import-tasks/" + scope.taskId + "/changeset")
      assert.equal(init?.method, "POST")
      const { requestKey, ...rest } = JSON.parse(String(init?.body))
      assert.match(requestKey, /^[0-9a-f]{32}$/)
      payload = rest
      return new Response(null, { status: 409 })
    },
    scope,
    "erp",
    live,
    { action: "stageAll", note: "  Keep disputed days open  " },
  )
  assert.equal(result, "stale")
  assert.deepEqual(payload, {
    action: "stage",
    companyId: scope.companyId,
    revision: data.revision,
    version: 3,
    producer: "erp",
    staged: [journal.id],
    excluded: [other.id],
    focus: journal.id,
    note: "Keep disputed days open",
  })
})

test("no command for read-only, scope mismatch, overlong notes, blocked groups or replayed approvals", async () => {
  let requests = 0
  const fetcher = async () => {
    requests++
    return new Response(null, { status: 403 })
  }
  const action = { action: "stage" as const, note: "", groupId: journal.id }
  assert.equal(await submitReview(fetcher, scope, "erp", data, action), "invalid")
  assert.equal(
    await submitReview(fetcher, { ...scope, companyId: 99 }, "erp", live, action),
    "denied",
  )
  for (const groupId of [held.id, other.id, "0".repeat(64)]) {
    assert.equal(await submitReview(fetcher, scope, "erp", live, { ...action, groupId }), "invalid")
  }
  assert.equal(
    await submitReview(fetcher, scope, "erp", live, { ...action, note: "🍐".repeat(501) }),
    "invalid",
  )
  for (const status of ["draft", "verified", "stale", "partial", "cancelled"] as const) {
    const snapshot = {
      ...live,
      review: { ...live.review, status, staged: [journal.id], selection: "5".repeat(64) },
    }
    assert.equal(
      await submitReview(fetcher, scope, "erp", snapshot, { action: "merge" }),
      "invalid",
    )
    assert.equal(
      await submitReview(fetcher, scope, "erp", snapshot, { action: "approve", note: " " }),
      "invalid",
    )
  }
  assert.equal(requests, 0)
  assert.equal(
    await submitReview(fetcher, scope, "erp", live, { ...action, note: "🍐".repeat(500) }),
    "denied",
  )
  assert.equal(requests, 1)
})

test("linked sales keep their SKU and excluded dependencies never enter bulk staging", async () => {
  const sale = { ...held, sources: journal.sources, holds: [], kind: "link", reason: "prior_match" }
  const link = {
    ...journal,
    eligible: true,
    dependencies: [sale.id],
    products: [{ groupId: sale.id, productId: "301", name: "Chicken wings", sku: "WG-130" }],
  }
  const parsed = await request({
    ...live,
    groups: [link, sale, other],
    review: { ...live.review, excluded: [sale.id], focus: sale.id },
  })
  assert.ok(typeof parsed !== "string")
  assert.equal(parsed.groups.length, 2)
  const state = restoreCheckpoint(parsed, null)
  assert.equal(state.selected, link.id)
  assert.equal(groupsForTab(parsed.groups, state, {}, "wg-130")[0].id, journal.id)
  let staged: string[] = []
  const fetcher = async (_url: unknown, init?: RequestInit) => {
    staged = JSON.parse(String(init?.body)).staged
    return new Response(null, { status: 409 })
  }
  assert.equal(
    await submitReview(fetcher, scope, "erp", parsed, {
      action: "stage",
      groupId: link.id,
      note: "",
    }),
    "invalid",
  )
  assert.equal(
    await submitReview(fetcher, scope, "erp", parsed, { action: "stageAll", note: "" }),
    "stale",
  )
  assert.deepEqual(staged, [other.id])
})

test("terminal receipts remain available when a new comparison has no matching groups", async () => {
  const outcome = {
    groupId: journal.id,
    journalId: "123",
    status: "verified",
    recordIds: ["9"],
    reason: null,
  }
  const terminal = await request({
    ...live,
    groups: [],
    review: { ...live.review, status: "verified", staged: [journal.id], outcomes: [outcome] },
  })
  assert.ok(typeof terminal !== "string")
  assert.equal(restoreCheckpoint(terminal, null).tab, "activity")
  assert.deepEqual(terminal.review?.outcomes, [outcome])
})

test("pre-stage restrictions list only eligible operations for the current surface", () => {
  const period = {
    ...other,
    adapter: "period_sale" as const,
    kind: "add" as const,
    targetId: null,
    id: "f".repeat(64),
  }
  const preview: Changeset = {
    ...live,
    groups: [...live.groups, period],
    writeAccess: { erp: ["journal"], harness: ["period_sale"] },
  }
  assert.deepEqual(disabledWriteAdapters(preview, "erp"), ["period_sale"])
  assert.deepEqual(disabledWriteAdapters(preview, "harness"), ["journal"])
  assert.deepEqual(disabledWriteAdapters({ ...preview, writeAccess: {} }, "erp"), [
    "journal",
    "period_sale",
  ])
  assert.deepEqual(disabledWriteAdapters({ ...preview, review: undefined }, "erp"), [])
  assert.deepEqual(disabledWriteAdapters(live, "erp"), [])
})

test("SKU assignments stay separate and producer grants are checked before approval", async () => {
  const sku = {
    ...journal,
    adapter: "sku" as const,
    kind: "update" as const,
    reason: "new_fact" as const,
    eligible: true,
  }
  const effect = { adapter: "sku" as const, currency: null, amount: null, lines: 1, groups: 1 }
  const staged = {
    ...live.review,
    selection: "3".repeat(64),
    staged: [sku.id],
    effects: [effect],
    excluded: [],
  }
  const payload = { ...live, groups: [sku, other], review: staged, writeAccess: { erp: ["sku"] } }
  const parsed = await request(payload)
  assert.ok(typeof parsed !== "string" && parsed.review)
  assert.equal(canWrite(parsed, "erp"), true)
  assert.equal(canWrite(parsed, "harness"), false)
  assert.deepEqual(readyGroups(parsed.groups, parsed.review), [])
  assert.equal(
    await submitReview(async () => assert.fail("unreleased producer"), scope, "harness", parsed, {
      action: "approve",
      note: "Verified",
    }),
    "denied",
  )
  assert.equal(
    await submitReview(async () => assert.fail("mixed dispatch"), scope, "erp", parsed, {
      action: "stage",
      groupId: other.id,
      note: "",
    }),
    "invalid",
  )
  assert.equal(
    await request({
      ...payload,
      review: { ...staged, effects: [{ ...effect, adapter: "physical_count" }] },
    }),
    "unavailable",
  )
})

test("recovery submits only the original selection, even after the proposed group disappears", async () => {
  const review = {
    ...live.review,
    selection: "3".repeat(64),
    status: "stale" as const,
    canRecover: true,
  }
  const before = { ...live, groups: [], review }
  const after = {
    ...before,
    review: { ...review, version: 4, status: "verified", canRecover: false },
  }
  const result = await submitReview(
    async (_input, options) => {
      const body = JSON.parse(String(options?.body))
      assert.equal(body.action, "recover")
      assert.equal(body.selection, review.selection)
      assert.equal(body.staged, undefined)
      assert.equal(body.targetId, undefined)
      return Response.json(after)
    },
    scope,
    "erp",
    before,
    { action: "recover" },
  )
  assert.deepEqual(result, after)
})

test("activity pages reject old grants and non-contiguous history", async () => {
  const event = {
    version: 3,
    status: "draft",
    selection: null,
    at: "2026-04-24T11:00:00Z",
    focus: null,
    note: "Checked date",
    staged: 1,
    excluded: 0,
    verified: 0,
  }
  const page = {
    version: 1,
    organizationId: "1",
    companyId: "7",
    taskId: scope.taskId,
    grant: 2,
    activity: [event],
  }
  assert.deepEqual(await earlierActivity(async () => Response.json(page), scope, 4), [event])
  await assert.rejects(earlierActivity(async () => Response.json(page), scope, 5))
  await assert.rejects(earlierActivity(async () => Response.json({ ...page, grant: 3 }), scope, 4))
})

test("repeated report controls become one scoped recommendation without staging a sale", async () => {
  const rows = [4760, 4802].map((n) => ({ batchId: "5", itemId: String(n), row: n }))
  const reports = rows.map((r) => ({
    ...r,
    header: r.row - 24,
    amount: "84280",
    computed: "84280",
    currency: "RWF",
    holds: [],
  }))
  const duplicate = {
    ...journal,
    sources: [...rows, ...held.sources],
    reports,
    kind: "conflict",
    reason: "possible_duplicate",
    targetId: null,
  }
  const line = { ...held, kind: "add", reason: "new_fact", holds: [], targetId: null }
  const parsed = await request({
    ...live,
    groups: [duplicate, line],
    review: { ...live.review, excluded: [] },
  })
  assert.ok(typeof parsed !== "string")
  assert.equal(parsed.groups.length, 1)
  assert.equal(parsed.groups[0].saleLines?.length, 1)
  let body: { preferReport?: string; staged?: string[] } = {}
  const result = await submitReview(
    async (_url, init) => {
      body = JSON.parse(String(init?.body))
      return Response.json({
        ...parsed,
        review: { ...parsed.review, version: 4, recommendations: { [journal.id]: "4760" } },
      })
    },
    scope,
    "erp",
    parsed,
    { action: "recommend", itemId: "4760", groupId: journal.id, note: "Check header" },
  )
  assert.ok(typeof result !== "string")
  assert.equal(body.preferReport, "4760")
  assert.deepEqual(body.staged, [])
})
