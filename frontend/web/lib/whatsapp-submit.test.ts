import { test } from "node:test"
import assert from "node:assert/strict"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import type { HistoryItem, Proposal } from "../app/(modules)/messages/whatsapp-history-types"
import { attendanceDefaults, expenseDefaults, historyCurrencyMatches, historyMarker, inHistoryScope, paymentDefaults, saveHistoryEntry } from "./whatsapp-submit"

const proposal: Proposal = {
  module: "payment", title: "Check in 10:00", notes: "", date: "2026-05-04", time: "10:00", amount: "123.40",
  currency: "RWF", quantity: "5", item: "", store: "Downtown", contactId: "123", reference: "A-12",
}
const item: HistoryItem = {
  id: "72", organizationId: "1", companyId: "2", actorId: "abc", status: "approved",
  proposal, source: "Managers", timestamp: "04/05/26, 10:00", sender: "Ann", text: "untrusted",
  occurrence: 1, attachment: null, importedAt: "", importedBy: "", reviewedBy: null, reason: "", revision: 3, appliedId: null,
}
const scope = { module: "payment" as const, ids: ["72"], organizationId: 1n, companyId: 2n, identity: "0xABC", allowed: true }

test("scope binds to the sole active report, viewer, company, permissions and destination", () => {
  assert.ok(inHistoryScope(item, scope))
  for (const change of [{ ids: [] }, { ids: ["72", "72"] }, { ids: ["73"] }, { companyId: 3n },
    { organizationId: 2n }, { identity: "other" }, { identity: null }, { allowed: false }, { module: "expense" as const }]) {
    assert.equal(inHistoryScope(item, { ...scope, ...change }), false)
  }
  assert.equal(inHistoryScope({ ...item, status: "rejected" }, scope), false)
})

test("payment and expense defaults cannot pick employees, counterparties, journals or convert money", () => {
  const options = [{ value: "700", label: "RWF — Rwandan franc" }]
  const defaults = paymentDefaults(proposal, options)
  assert.deepEqual(defaults, {
    amount: "123.40", date: proposal.date, ref: "A-12", currencyId: "700",
    partnerId: "", partnerType: "", paymentType: "", journalId: "",
  })
  assert.equal(paymentDefaults(proposal, [...options, ...options]).currencyId, "")
  const currencies = new Map([["700", "RWF"], ["701", "USD"]])
  assert.equal(historyCurrencyMatches(proposal, 700n, currencies), true)
  assert.equal(historyCurrencyMatches(proposal, 701n, currencies), false)
  assert.equal(historyCurrencyMatches(proposal, 702n, currencies), false)
  assert.equal(paymentDefaults({ ...proposal, currency: "USD" }, options).currencyId, "")
  assert.equal(paymentDefaults({ ...proposal, amount: "999999999999999.99" }, options).amount, "")
  assert.deepEqual(expenseDefaults(proposal), {
    employeeId: "", pricelistId: "", date: proposal.date, name: proposal.title,
    description: "", totalAmount: "123.40", quantity: "1",
  })
})

test("attendance only fills an explicit direction in local time and never selects an employee", () => {
  assert.deepEqual(attendanceDefaults(proposal), { employeeId: "", source: "import", checkIn: "2026-05-04T10:00", checkOut: "" })
  assert.equal(attendanceDefaults({ ...proposal, title: "Clocked out" }).checkOut, "2026-05-04T10:00")
  for (const change of [{ time: "" }, { date: "2026-02-31" }, { title: "Absent" }, { title: "Check in or check out" }, { title: "Attendance" }]) {
    const defaults = attendanceDefaults({ ...proposal, ...change })
    assert.equal(defaults.checkIn + defaults.checkOut, "")
  }
})

const date = stbTimestampFromDate(new Date("2026-05-04T00:00:00Z"))
const payment = {
  idempotencyKey: "create-payment:" + historyMarker(item), companyId: 2n, paymentType: { tag: "InBound" as const },
  partnerType: { tag: "Customer" as const }, partnerId: 88n, amount: 123.4, currencyId: 700n, date, journalId: 99n,
  ref: proposal.reference, memo: undefined,
}
const row = { ...payment, id: 9007199254740993n, organizationId: 1n, createUid: { __identity__: "0xABC" } }
function harness() {
  const calls: string[] = []
  const options: Parameters<typeof saveHistoryEntry>[0] = {
    item, target: { module: "payment", params: payment }, current: i => inHistoryScope(i, scope),
    read: async () => { calls.push("read"); return calls.includes("create") ? [row] : [] },
    verify: async () => { calls.push("verify") }, create: async () => { calls.push("create") },
    receipt: async (_, id) => { calls.push("link-" + id) },
  }
  return { calls, options }
}

test("payment receipt requires precisely one matching new row and preserves u64 IDs", async () => {
  const { calls, options } = harness()
  assert.equal(await saveHistoryEntry(options), true)
  assert.deepEqual(calls, ["read", "verify", "create", "read", "link-9007199254740993"])
  for (const result of [[row, row], [], [{ ...row, companyId: 3n }], [{ ...row, amount: 3 }], [{ ...row, id: 0n }],
    [{ ...row, createUid: "another" }], [{ ...row, partnerId: 3n }], [{ ...row, ref: "ABC" }]]) {
    const h = harness()
    h.options.read = async () => h.calls.includes("create") ? result : []
    assert.equal(await saveHistoryEntry(h.options), false)
    assert.deepEqual(h.calls, ["verify", "create"])
  }
  const unchanged = harness()
  unchanged.options.read = async () => [row]
  assert.equal(await saveHistoryEntry(unchanged.options), false)
})

test("changes during preflight abort the command and receipt failures never replay it", async () => {
  const stale = harness()
  stale.options.verify = async () => { throw new Error("changed") }
  await assert.rejects(saveHistoryEntry(stale.options), /changed/)
  assert.deepEqual(stale.calls, ["read"])
  const switched = harness()
  switched.options.current = () => !switched.calls.includes("verify")
  await assert.rejects(saveHistoryEntry(switched.options))
  assert.deepEqual(switched.calls, ["read", "verify"])
  const lost = harness()
  lost.options.receipt = async () => { throw new Error("offline") }
  assert.equal(await saveHistoryEntry(lost.options), false)
  assert.deepEqual(lost.calls, ["read", "verify", "create", "read"])
})

test("attendance receipt checks the marker, employee and punch, refusing existing source or overlapping start", async () => {
  const { calls, options } = harness()
  options.item = { ...item, proposal: { ...proposal, module: "attendance" } }
  options.current = i => inHistoryScope(i, { ...scope, module: "attendance" })
  const punch = { source: "whatsapp-history:72", checkIn: date, employeeId: 10n }
  options.target = { module: "attendance", params: punch }
  const saved = { ...punch, id: 3n, organizationId: 1n, companyId: 2n, checkOut: null }
  options.read = async () => calls.includes("create") ? [saved] : []
  assert.equal(await saveHistoryEntry(options), true)
  assert.deepEqual(calls, ["verify", "create", "link-3"])
  for (const conflict of [{ ...saved, employeeId: 11n }, { ...saved, source: "manual" }]) {
    options.read = async () => [conflict]
    await assert.rejects(saveHistoryEntry(options), /already exists/)
  }
  assert.deepEqual(calls, ["verify", "create", "link-3"])
})
