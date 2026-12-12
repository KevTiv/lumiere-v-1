#!/usr/bin/env node

// Compare normalized, scoped readbacks with independent Wave 1 controls.
// No credentials, writes, network access or ERP implementation imports.
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"

const opening = {
  subject: { stock: 100, debits: 500000, credits: 500000, receivables: 120000, payables: 80000 },
  sibling: { stock: 17, debits: 81000, credits: 81000, receivables: 9000, payables: 7000 },
  control: { stock: 29, debits: 41000, credits: 41000, receivables: 6000, payables: 2000 },
}
// One posted 1,000 RWF accrual outside receivables and payables. This fixture precedes Wave 1B.
const subjectFinal = { stock: 40, debits: 501000, credits: 501000, receivables: 120000, payables: 80000 }

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function fields(row, expected, path) {
  for (const [key, value] of Object.entries(expected)) {
    check(row?.[key] === value, `${path}.${key} differs from control`)
  }
}

function recordId(value, path) {
  check(
    typeof value === "string" && /^[1-9]\d{0,19}$/.test(value) && BigInt(value) <= 18446744073709551615n,
    `${path} must be a positive u64 string`,
  )
}

function checkScopes(capture) {
  const { subject, sibling, control, run } = capture
  for (const [name, expected] of Object.entries(opening)) {
    const company = capture[name]
    for (const key of ["organizationId", "companyId", "locationId"]) {
      recordId(company?.[key], `${name}.${key}`)
    }
    fields(company.opening, expected, `${name}.opening`)
    fields(company.final, name === "subject" ? subjectFinal : expected, `${name}.final`)
  }
  check(
    subject.organizationId === sibling.organizationId &&
      subject.companyId !== sibling.companyId &&
      subject.locationId !== sibling.locationId,
    "sibling must use a separate company and location in the subject organization",
  )
  check(control.organizationId !== subject.organizationId, "control must use a separate organization")
  const scope = { runId: run.runId, organizationId: subject.organizationId, companyId: subject.companyId }
  for (const name of ["register", "production", "capacity", "export", "close", "access"]) {
    fields(capture[name], scope, name)
  }
}

function checkRegister({ register }) {
  const { sessionId, checkout, afterReconnect: saved } = register
  recordId(sessionId, "register.sessionId")
  recordId(checkout?.orderId, "checkout.orderId")
  check(
    typeof checkout.reference === "string" &&
      /^pos:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(checkout.reference),
    "checkout.reference must include the original key",
  )
  fields(
    saved,
    { retryReference: checkout.reference, posReference: checkout.reference },
    "register.afterReconnect",
  )
  fields(register, { currency: "RWF", openingCash: 20000 }, "register")
  check(
    Array.isArray(saved?.sessionOrderIds) &&
      saved.sessionOrderIds.length === 1 &&
      saved.sessionOrderIds[0] === checkout.orderId,
    "checkout retry changed the order",
  )
  check(
    Array.isArray(checkout.paymentIds) &&
      checkout.paymentIds.length === 2 &&
      Array.isArray(saved.payments) &&
      saved.payments.length === 2,
    "checkout requires exactly two payment rows before and after retry",
  )
  const ids = new Set(checkout.paymentIds)
  for (const [method, amount] of [
    ["cash", 12000],
    ["wallet", 18000],
  ]) {
    const row = saved.payments.find((p) => p?.method === method)
    recordId(row?.id, `payment.${method}.id`)
    check(ids.delete(row.id), "payment identity changed or was duplicated")
    fields(row, { sessionId, orderId: checkout.orderId, status: "Done", amount }, `payment.${method}`)
  }
  fields(
    saved,
    { amountTotal: 30000, amountReturn: 0, cashEntries: 12000, countedCash: 31000 },
    "register.afterReconnect",
  )
  const expectedCash = register.openingCash + saved.cashEntries
  const variance = saved.countedCash - expectedCash
  fields(
    register.closeAudit,
    { sessionId, state: "Closed", expectedBalance: expectedCash, variance },
    "register.closeAudit",
  )
  return { expectedCash, variance }
}

function checkProduction({ production, subject }) {
  fields(production, { locationId: subject.locationId }, "production")
  recordId(production.quantId, "production.quantId")
  const { attempts } = production
  check(Array.isArray(attempts) && attempts.length === 2, "two competing orders required")
  const winner = attempts.find((row) => row?.state === "reserved")
  const other = attempts.find((row) => row?.state === "short")
  fields(winner, { required: 60 }, "production.winner")
  fields(other, { required: 60, shortage: 20 }, "production.other")
  recordId(winner.orderId, "production.winner.orderId")
  recordId(other.orderId, "production.other.orderId")
  check(winner.orderId !== other.orderId, "competing orders must be distinct")
  fields(production, { cancelledOrderId: winner.orderId, consumedOrderId: other.orderId }, "production")
  fields(production.afterRetry, { quantity: 100, reserved: 60, available: 40 }, "production.afterRetry")
  fields(
    production.afterCancellation,
    { quantity: 100, reserved: 0, available: 100 },
    "production.afterCancellation",
  )
  fields(
    production.afterConsumptionReplay,
    { quantity: 40, reserved: 0, available: 40 },
    "production.afterConsumptionReplay",
  )
}

function checkCapacity({ capacity }) {
  for (const key of ["employeeId", "allocationId", "leaveId", "timesheetId"]) {
    recordId(capacity[key], `capacity.${key}`)
  }
  fields(
    capacity,
    { calendarHours: 40, approvedLeaveHours: 8, committedHours: 24, workedOnAllocation: 6 },
    "capacity",
  )
  fields(capacity.beforeTime, { remaining: 8, forecast: 8 }, "capacity.beforeTime")
  fields(capacity.afterTime, { remaining: 8, forecast: 8 }, "capacity.afterTime")
  fields(capacity.afterLeaveCancellation, { remaining: 16, forecast: 16 }, "capacity.afterLeaveCancellation")
}

function checkAccess({ access, subject, register, production, close }) {
  const actors = new Set()
  for (const [role, action, recordId, allowed] of [
    ["owner", "balances", subject.companyId, true],
    ["manager", "cancel_reservation", production.cancelledOrderId, true],
    ["reviewer", "close", close.periodId, true],
    ["operator", "checkout", register.checkout.orderId, true],
    ["viewer", "close", close.periodId, false],
    ["external", "balances", subject.companyId, false],
  ]) {
    fields(access[role], { action, recordId, allowed }, `access.${role}`)
    const actor = access[role].actor
    check(
      typeof actor === "string" && actor.trim() && !actors.has(actor.trim()),
      `access.${role} needs a distinct actor`,
    )
    actors.add(actor.trim())
  }
}

export function validateMidmarketCapture(capture) {
  const run = capture?.run
  fields(run, { fixture: "midmarket-rwf-v1", source: "isolated", isolatedTenantAcknowledged: true }, "run")
  check(["fresh", "upgrade"].includes(run.journey), "run.journey must be fresh or upgrade")
  check(
    typeof run.commit === "string" &&
      /^[0-9a-f]{40}$/.test(run.commit) &&
      run.commit !== "0".repeat(40) &&
      run.commit === run.servedCommit,
    "expected and served commits must match",
  )
  for (const key of ["runId", "databaseRef", "moduleVersion", "contractVersion"]) {
    check(
      typeof run[key] === "string" &&
        run[key] &&
        run[key].trim() === run[key] &&
        !run[key].startsWith("example-"),
      `run.${key} required`,
    )
  }
  checkScopes(capture)
  const drawer = checkRegister(capture)
  checkProduction(capture)
  checkCapacity(capture)
  recordId(capture.export.intentId, "export.intentId")
  fields(
    capture.export,
    {
      status: "unavailable",
      lastError: "provider_unavailable",
      attemptCount: 0,
      resultRef: null,
      appliedAt: null,
    },
    "export",
  )
  const { close } = capture
  recordId(close.periodId, "close.periodId")
  recordId(close.draftId, "close.draftId")
  for (const path of ["blockedApi", "blockedUi"]) {
    fields(close[path], { state: "Open", outcome: "blocked", draftId: close.draftId }, `close.${path}`)
  }
  fields(
    close.afterResolution,
    { state: "Closed", draftState: "Posted", closeEvents: 1 },
    "close.afterResolution",
  )
  fields(close.afterReplay, { state: "Closed", closeEvents: 1, backdatedPosted: false }, "close.afterReplay")
  checkAccess(capture)
  return { journey: run.journey, commit: run.commit, ...drawer }
}

export function validateMidmarketPair(fresh, upgrade) {
  const results = [fresh, upgrade].map(validateMidmarketCapture)
  fields(fresh.run, { journey: "fresh" }, "first.run")
  const { commit, contractVersion, moduleVersion } = fresh.run
  fields(upgrade.run, { journey: "upgrade", commit, contractVersion, moduleVersion }, "second.run")
  check(fresh.run.runId !== upgrade.run.runId, "journeys require independent runs")
  check(fresh.run.databaseRef !== upgrade.run.databaseRef, "journeys require separate databases")
  return results
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2)
  if (paths.length < 1 || paths.length > 2) {
    console.error("Usage: node scripts/validate-midmarket-acceptance.mjs <capture.json> [upgrade.json]")
    process.exitCode = 2
  } else {
    try {
      const captures = paths.map((path) => JSON.parse(readFileSync(path, "utf8")))
      const results =
        paths.length === 1 ? [validateMidmarketCapture(captures[0])] : validateMidmarketPair(...captures)
      console.log(JSON.stringify({ checked: "midmarket-rwf-v1", results }))
    } catch (error) {
      console.error(error instanceof SyntaxError ? "Invalid capture JSON" : error.message)
      process.exitCode = 1
    }
  }
}
