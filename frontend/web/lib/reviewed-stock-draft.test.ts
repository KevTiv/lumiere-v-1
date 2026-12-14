import assert from "node:assert/strict"
import test from "node:test"
import {
  createReviewedStockDraft,
  readReviewedStockDraft,
  type ReviewedStockDraft,
} from "./reviewed-stock-draft"

const lookup = {
  organizationId: "4097",
  companyId: "4098",
  idempotencyKey: "65f9ec6e-1fe1-4fdb-a72a-fa4b0d1cb4fc",
}
const review: ReviewedStockDraft = {
  productId: "44",
  variantId: null,
  uomId: "51",
  locationId: "32",
  today: "2026-12-12",
  dueDate: "2026-12-15",
  quantity: 12,
  shortfall: 4,
  draftQuantity: 4,
  arrival: "2026-12-14",
  source: { kind: "purchase", offerId: "6", vendorId: "11", currencyId: "90", unitPrice: 28500, minimum: 1 },
}
const request = { ...lookup, review }
const result = { ...lookup, kind: "purchase", id: "18446744073709551615" }

test("only the confirmation writes, and readback preserves the exact draft id", async () => {
  const submitted = await createReviewedStockDraft(request, async (path, init) => {
    assert.equal(path, `/api/inventory/reviewed-stock-drafts/4098/${lookup.idempotencyKey}`)
    assert.equal(init?.method, "POST")
    assert.deepEqual(JSON.parse(String(init?.body)), { organizationId: lookup.organizationId, review })
    return Response.json(result)
  })
  const recovered = await readReviewedStockDraft(lookup, async (path, init) => {
    assert.equal(
      path,
      `/api/inventory/reviewed-stock-drafts/4098/${lookup.idempotencyKey}?organizationId=4097`,
    )
    assert.equal(init?.method, "GET")
    assert.equal(init.cache, "no-store")
    return Response.json(result)
  })
  assert.equal(submitted.id, result.id)
  assert.deepEqual(recovered, submitted)
  assert.equal(await readReviewedStockDraft(lookup, async () => Response.json(null)), null)
})

test("ambiguous response, unexpected kind or mismatched scope keeps the original key pending", async () => {
  for (const body of [
    null,
    {},
    ...[
      { organizationId: "1" },
      { companyId: "1" },
      { kind: "transfer" },
      { idempotencyKey: crypto.randomUUID() },
      { id: "18446744073709551616" },
    ].map((patch) => ({ ...result, ...patch })),
  ]) {
    await assert.rejects(
      createReviewedStockDraft(request, async () => Response.json(body)),
      { kind: "unknown" },
    )
  }
  await assert.rejects(
    createReviewedStockDraft(request, async () => {
      throw new Error("timeout")
    }),
    { kind: "unknown" },
  )
  await assert.rejects(
    createReviewedStockDraft(request, async () =>
      Response.json({ error: "stock_review_conflict" }, { status: 409 }),
    ),
    { kind: "invalid" },
  )
})

test("only a definitive rejection can send the operator back to review", async () => {
  await assert.rejects(
    createReviewedStockDraft(request, async () =>
      Response.json({ error: "stock_review_stale" }, { status: 409 }),
    ),
    { kind: "stale" },
  )
  await assert.rejects(
    readReviewedStockDraft(lookup, async () => new Response(null, { status: 403 })),
    { kind: "denied" },
  )
  for (const invalid of [
    { ...request, companyId: "0" },
    { ...request, idempotencyKey: "../other" },
    { ...request, review: { ...review, draftQuantity: 0 } },
  ]) {
    await assert.rejects(
      createReviewedStockDraft(invalid, async () => assert.fail("invalid request sent")),
      { kind: "invalid" },
    )
  }
})
