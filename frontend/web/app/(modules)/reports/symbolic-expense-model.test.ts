import assert from "node:assert/strict"
import test from "node:test"
import { symbolicExpenseFixture, syntheticActor } from "../../../tests/symbolic-expense-fixture"
import { privateReview, reviewRequest } from "./symbolic-expense-model"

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
