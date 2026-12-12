import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { validateMidmarketCapture, validateMidmarketPair } from "../validate-midmarket-acceptance.mjs"

const script = fileURLToPath(new URL("../validate-midmarket-acceptance.mjs", import.meta.url))
const template = fileURLToPath(new URL("./fixtures/midmarket-acceptance.json", import.meta.url))
const example = JSON.parse(readFileSync(template, "utf8"))
const commit = "b".repeat(40)

// Simulate normalized readbacks in memory. These never constitute a tenant rehearsal.
function simulated(journey = "fresh", runId = `test-${journey}`) {
  const capture = structuredClone(example)
  Object.assign(capture.run, {
    source: "isolated",
    isolatedTenantAcknowledged: true,
    journey,
    runId,
    databaseRef: `test-db-${journey}`,
    commit,
    servedCommit: commit,
    moduleVersion: "wasm-1",
    contractVersion: "contract-1",
  })
  for (const section of Object.values(capture)) {
    if (section.runId === example.run.runId) section.runId = runId
  }
  return capture
}

test("reconciles persisted IDs, drawer and variance independently of read order", () => {
  const c = simulated()
  c.register.afterReconnect.payments.reverse()
  c.production.attempts.reverse()
  c.production.attempts[1].orderId = c.production.cancelledOrderId = c.access.manager.recordId = "9999"
  assert.deepEqual(validateMidmarketCapture(c), {
    journey: "fresh",
    commit,
    expectedCash: 32000,
    variance: -1000,
  })
})

for (const [name, corrupt, error] of [
  ["wrong build served", (c) => (c.run.servedCommit = "a".repeat(40)), /commits/],
  ["unconfirmed isolation", (c) => (c.run.isolatedTenantAcknowledged = false), /isolatedTenant/],
  ["lossy numeric ID", (c) => (c.subject.companyId = Number(c.subject.companyId)), /u64/],
  ["overflowing record ID", (c) => (c.close.draftId = "18446744073709551616"), /u64/],
  ["reused operating company", (c) => (c.sibling.companyId = c.subject.companyId), /separate company/],
  [
    "control in same organization",
    (c) => (c.control.organizationId = c.subject.organizationId),
    /separate organization/,
  ],
  ["foreign session", (c) => (c.register.companyId = c.sibling.companyId), /register.companyId/],
  ["mixed runs", (c) => (c.access.runId = "another"), /access.runId/],
  ["incorrect opening", (c) => c.subject.opening.receivables++, /subject.opening.receivables/],
  ["unexpected posting", (c) => c.subject.final.debits++, /subject.final.debits/],
  ["sibling movement", (c) => c.sibling.final.stock--, /sibling.final.stock/],
  ["control posting", (c) => c.control.final.credits++, /control.final.credits/],
  ["duplicated checkout", (c) => c.register.afterReconnect.sessionOrderIds.push("888"), /checkout retry/],
  ["replaced checkout key", (c) => (c.register.afterReconnect.retryReference = "another"), /retryReference/],
  ["recreated payment", (c) => (c.register.afterReconnect.payments[0].id = "555"), /payment identity/],
  ["pending wallet", (c) => (c.register.afterReconnect.payments[1].status = "Pending"), /wallet.status/],
  ["wallet in drawer", (c) => (c.register.afterReconnect.cashEntries = 30000), /cashEntries/],
  ["incorrect variance", (c) => (c.register.closeAudit.variance = 1000), /closeAudit.variance/],
  ["overbooking", (c) => (c.production.attempts[1].state = "reserved"), /production.other/],
  ["retry reserved twice", (c) => (c.production.afterRetry.reserved = 120), /afterRetry.reserved/],
  ["unreleased stock", (c) => (c.production.afterCancellation.available = 40), /afterCancellation.available/],
  [
    "second consumption",
    (c) => (c.production.afterConsumptionReplay.quantity = -20),
    /afterConsumptionReplay.quantity/,
  ],
  ["work double counted", (c) => (c.capacity.afterTime.remaining = 2), /afterTime.remaining/],
  [
    "stale forecast",
    (c) => (c.capacity.afterLeaveCancellation.forecast = 8),
    /afterLeaveCancellation.forecast/,
  ],
  ["false completion", (c) => (c.export.status = "applied"), /export.status/],
  ["invented receipt", (c) => (c.export.resultRef = "stub-114"), /export.resultRef/],
  ["missing result field", (c) => delete c.export.resultRef, /export.resultRef/],
  ["API bypass", (c) => (c.close.blockedApi.state = "Closed"), /blockedApi.state/],
  ["unrelated UI blocker", (c) => (c.close.blockedUi.draftId = "999"), /blockedUi.draftId/],
  ["duplicate close", (c) => c.close.afterReplay.closeEvents++, /afterReplay.closeEvents/],
  ["backdated posting", (c) => (c.close.afterReplay.backdatedPosted = true), /backdatedPosted/],
  ["same actor", (c) => (c.access.viewer.actor = c.access.reviewer.actor), /distinct actor/],
  ["unrelated denial", (c) => (c.access.viewer.recordId = "321"), /viewer.recordId/],
  ["exposed balances", (c) => (c.access.external.allowed = true), /external.allowed/],
]) {
  test(`rejects ${name}`, () => {
    const c = simulated()
    corrupt(c)
    assert.throws(() => validateMidmarketCapture(c), error)
  })
}

test("requires independent journeys on the same release", () => {
  const fresh = simulated()
  const upgrade = simulated("upgrade")
  assert.throws(() => validateMidmarketPair(fresh, fresh), /second.run.journey/)
  assert.throws(() => validateMidmarketPair(fresh, simulated("upgrade", fresh.run.runId)), /independent runs/)
  upgrade.run.contractVersion = "contract-2"
  assert.throws(() => validateMidmarketPair(fresh, upgrade), /second.run.contractVersion/)
  upgrade.run.contractVersion = fresh.run.contractVersion
  upgrade.run.databaseRef = fresh.run.databaseRef
  assert.throws(() => validateMidmarketPair(fresh, upgrade), /separate databases/)
})

test("CLI rejects synthetic examples and checks both input files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "midmarket-test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const run = (...paths) => spawnSync(process.execPath, [script, ...paths], { encoding: "utf8" })
  assert.equal(run().status, 2)
  const rejected = run(template)
  assert.equal(rejected.status, 1)
  assert.match(rejected.stderr, /run.source/)
  const paths = ["fresh", "upgrade"].map((journey) => {
    const path = join(dir, `${journey}.json`)
    writeFileSync(path, JSON.stringify(simulated(journey)))
    return path
  })
  const result = run(...paths)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(
    JSON.parse(result.stdout).results.map((row) => row.journey),
    ["fresh", "upgrade"],
  )
  writeFileSync(paths[1], "{")
  assert.equal(run(...paths).status, 1)
})
