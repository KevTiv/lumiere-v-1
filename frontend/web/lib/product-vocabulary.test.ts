import test from "node:test"
import assert from "node:assert/strict"
import {
  findProductTerm,
  prepareVocabularyChange,
  publishProductTerm,
  readProductVocabulary,
  readProductVocabularyHistory,
} from "./product-vocabulary"

const scope = { organizationId: 7, companyId: 4097, identity: "reviewer" }
const entry = { term: "Poulet entier", productId: "9007199254740993", label: "Whole chicken" }
const saved = { organizationId: "7", companyId: "4097", revision: 1, entries: [entry] }
const edit = {
  companyId: 4097,
  expectedRevision: 0,
  requestId: "a".repeat(32),
  term: entry.term,
  productId: entry.productId,
  reason: "Verified on source",
}

test("complete normalized terms preserve sizes, qualifiers, punctuation and accents", () => {
  assert.deepEqual(findProductTerm([entry], "  POULET   ENTIER "), entry)
  assert.equal(findProductTerm([entry], "Poulet entier 1kg"), undefined)
  assert.equal(findProductTerm([entry], "Poulet-entier"), undefined)
  assert.equal(findProductTerm([entry], "Poulet éntier"), undefined)
  assert.ok(findProductTerm([{ ...entry, term: "Café" }], "Cafe\u0301"))
})

test("reads pin scope and reject normalized collisions, masked labels and unsafe IDs", async () => {
  const data = await readProductVocabulary(async (url, init) => {
    assert.equal(url, "/api/import-product-vocabulary?companyId=4097")
    assert.equal(init?.cache, "no-store")
    return Response.json(saved)
  }, scope)
  assert.deepEqual(data, saved)
  for (const unsafe of [
    { companyId: "4098" },
    { organizationId: "9" },
    { entries: [entry, { ...entry, term: "POULET ENTIER" }] },
    { entries: [{ ...entry, label: "" }] },
    { entries: [{ ...entry, productId: "18446744073709551616" }] },
  ])
    await assert.rejects(
      readProductVocabulary(async () => Response.json({ ...saved, ...unsafe }), scope),
    )
})

test("changes require exact company, audit note, request identity and explicit revocation", async () => {
  for (const invalid of [
    { term: "unknown" },
    { term: "œ".repeat(81) },
    { productId: undefined },
    { reason: " " },
    { term: "foo\nbar" },
    { requestId: "bad" },
  ])
    assert.equal(prepareVocabularyChange({ ...edit, ...invalid }), undefined)
  let calls = 0
  await assert.rejects(
    publishProductTerm(
      async () => {
        calls++
        return Response.json(saved)
      },
      scope,
      { ...edit, companyId: 5 },
    ),
  )
  assert.equal(calls, 0)
  const result = await publishProductTerm(
    async (url, init) => {
      assert.equal(url, "/api/import-product-vocabulary")
      assert.equal(init?.method, "POST")
      assert.deepEqual(JSON.parse(String(init?.body)), edit)
      return Response.json(saved)
    },
    scope,
    edit,
  )
  assert.equal(result.entries[0]?.productId, entry.productId)
  const revoked = await publishProductTerm(
    async () => Response.json({ ...saved, revision: 2, entries: [] }),
    scope,
    { ...edit, expectedRevision: 1, productId: null },
  )
  assert.deepEqual(revoked.entries, [])
})

test("stale, mismatched and denied publications never confirm a save", async () => {
  for (const response of [
    new Response(null, { status: 403 }),
    new Response(null, { status: 409 }),
    Response.json({ ...saved, revision: 0 }),
    Response.json({ ...saved, entries: [] }),
    Response.json({ ...saved, entries: [{ ...entry, productId: "32" }] }),
  ])
    await assert.rejects(publishProductTerm(async () => response, scope, edit))
})

test("history is scoped, ordered, revision-pinned and reports only active pairs", async () => {
  const published = {
    ...entry,
    reason: "Verified",
    actor: "owner",
    createdAt: "2026-01-08T12:00:00Z",
    action: "publish",
    revision: 1,
  }
  const first = {
    organizationId: "7",
    companyId: "4097",
    revision: 3,
    nextBeforeRevision: 2,
    changes: [
      { ...published, revision: 3 },
      { ...published, revision: 2, action: "revoke" },
    ],
    usage: [{ term: entry.term, productId: entry.productId, reviewRows: 7, draftRows: 2 }],
  }
  const dictionary = { ...saved, revision: 3 }
  const page = await readProductVocabularyHistory(
    async (url, init) => {
      assert.equal(url, "/api/import-product-vocabulary/history?companyId=4097")
      assert.equal(init?.cache, "no-store")
      return Response.json(first)
    },
    scope,
    dictionary,
    null,
  )
  assert.equal(page.usage[0]?.draftRows, 2)
  const next = await readProductVocabularyHistory(
    async (url) => {
      assert.equal(url, "/api/import-product-vocabulary/history?companyId=4097&beforeRevision=2")
      return Response.json({ ...first, changes: [published], usage: [], nextBeforeRevision: null })
    },
    scope,
    dictionary,
    page.nextBeforeRevision,
  )
  assert.equal(next.changes[0]?.revision, 1)
  for (const delta of [
    { companyId: "4098" },
    { organizationId: "8" },
    { revision: 4 },
    { nextBeforeRevision: 3 },
    { changes: [published] },
    { usage: [] },
    { usage: [{ ...first.usage[0], draftRows: 9 }] },
    { usage: [{ ...first.usage[0], productId: "99" }] },
    { usage: [...first.usage, ...first.usage] },
  ])
    await assert.rejects(
      readProductVocabularyHistory(
        async () => Response.json({ ...first, ...delta }),
        scope,
        dictionary,
        null,
      ),
    )
})
