import assert from "node:assert/strict"
import test from "node:test"
import { symbolicExpenseFixture, syntheticActor } from "../../../tests/symbolic-expense-fixture"
import { privateReview, reviewRequest } from "./symbolic-expense-model"
import { readInbox, readOffer } from "./symbolic-expense-proposals"

const scope = { actor: syntheticActor, organizationId: 1, companyId: 1 }
const period = { month: "2026-03", timezone: "Europe/Paris" }

test("only the manually selected month, timezone and company go in the request", () => {
  assert.deepEqual(reviewRequest(scope, period), { companyId: 1, date: "2026-03-01", timezone: "Europe/Paris" })
  for (const month of ["", "2026-00", "2026-13", "2026-3", "2026-03-01"]) {
    assert.equal(reviewRequest(scope, { ...period, month }), null)
  }
  assert.equal(reviewRequest(scope, { ...period, timezone: "Unknown/Place" }), null)
  assert.equal(reviewRequest({ ...scope, companyId: 2 ** 53 }, period), null)
  assert.equal(reviewRequest({ ...scope, actor: "unknown" }, period), null)
})

test("preserves the approved text and notices while dropping private record locators", () => {
  const fixture = symbolicExpenseFixture()
  const preview = privateReview(fixture, scope, period)
  assert.equal(preview?.summary, fixture.summary)
  assert.deepEqual(preview?.caveats, fixture.source.caveats)
  assert.doesNotMatch(JSON.stringify(preview), /generatedBy|9007199254740993|sheetId/)
})

test("a stale or incomplete private response never becomes a preview", () => {
  const fixture = symbolicExpenseFixture()
  for (const other of [{ actor: "cd".repeat(32) }, { organizationId: 2 }, { companyId: 2 }]) {
    assert.equal(privateReview(fixture, { ...scope, ...other }, period), null)
  }
  for (const other of [{ month: "2026-02" }, { timezone: "UTC" }]) {
    assert.equal(privateReview(fixture, scope, { ...period, ...other }), null)
  }
  for (const invalid of [
    null, { ...fixture, design: "unexpected" }, { ...fixture, summary: "" },
    { ...fixture, source: { ...fixture.source, caveats: [] } },
    { ...fixture, source: { ...fixture.source, schemaVersion: 2 } },
    { ...fixture, source: { ...fixture.source, sourceWatermark: {} } },
    { ...fixture, source: { ...fixture.source, generatedAt: "2026-04-04T09:00:01.000Z" } },
  ]) assert.equal(privateReview(invalid, scope, period), null)
})

test("the private inbox accepts only this company and reviewed, unbound layouts with unique exact IDs", () => {
  const item = {
    proposalId: "18446744073709551615", designDigest: "ab".repeat(32),
    blocks: ["receipts", "posting", "count_and_total"], clientId: "synthetic-client", status: "pending",
  }
  const list = { companyId: 1, canRun: false, proposals: [item] }
  assert.deepEqual(readInbox(list, scope), list)
  assert.deepEqual(readInbox({ ...list, proposals: [] }, scope)?.proposals, [])
  assert.equal(readInbox(list, { ...scope, companyId: 2 }), null)
  for (const changes of [
    { proposalId: "0" }, { proposalId: "01" }, { proposalId: 42 }, { proposalId: "18446744073709551616" },
    { proposalId: "bogus" }, { clientId: "private\nclient" }, { status: "declined" },
    { blocks: ["posting", "posting", "receipts"] }, { blocks: ["posting", "receipts", "private"] },
    { designDigest: "partial" }, { summary: "Unexpected private content" },
  ]) assert.equal(readInbox({ ...list, proposals: [{ ...item, ...changes }] }, scope), null)
  assert.equal(readInbox({ ...list, proposals: [item, item] }, scope), null)
  const proposals = Array.from({ length: 51 }, (_, n) => ({ ...item, proposalId: String(n + 1) }))
  assert.equal(readInbox({ ...list, proposals }, scope), null)
  assert.equal(readInbox({ ...list, canRun: "yes" }, scope), null)
})

test("a run offer requires two distinct UUIDv4 identifiers and carries no business data", () => {
  const offer = { requestId: "4ac51530-c4e8-47d2-8b5a-b2b9f1ee0900", nonce: "f3bc47b7-d117-4b79-ac1d-c252866e91ac" }
  assert.deepEqual(readOffer(offer), offer)
  for (const invalid of [
    null, { requestId: offer.requestId }, { ...offer, nonce: offer.requestId },
    { ...offer, nonce: "invalid" }, { ...offer, date: "2026-03-01" },
    { ...offer, requestId: "4ac51530-c4e8-17d2-8b5a-b2b9f1ee0900" },
  ]) assert.equal(readOffer(invalid), null)
})
