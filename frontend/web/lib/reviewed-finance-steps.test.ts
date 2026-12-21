import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { financeSteps, ledgerSnapshot } from "./reviewed-finance-steps"
import { canReview, eligible, inspectModuleRecord, moduleActions, readModuleRecord, runModuleStep } from "./reviewed-module-actions"

const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
  scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }
const base = { organizationId: 7, companyId: 4, id: 21 }
const journal = { journalId: 8, currencyId: 6, partnerId: 17 }
const move = { ...base, ...journal, amountTotal: 75, amountResidual: 0 }
const lines = (parentState: string, moveId = 21) => [
  { ...base, moveId, id: 61, accountId: 101, debit: 75, credit: 0, parentState },
  { ...base, moveId, id: 62, accountId: 102, debit: 0, credit: 75, parentState },
]
const fiscal = { fiscalYearId: 1, dateFrom: 123, dateTo: 999 }
const expense = { employeeId: 11, currencyId: 6, totalAmount: 75, sheetId: null }
const payment = { ...journal, amount: 75, moveId: null, reversalMoveId: null, partnerType: "Supplier", paymentType: "OutBound" }
const posted = { id: 45, ...journal, companyId: 4, organizationId: 7, amountTotal: 75, amountResidual: 0,
  state: "Posted", postedBefore: true, moveType: "Entry" }
const paymentLines = lines("Posted", 45).map(line => ({
  ...line, ...journal, paymentId: 21, accountInternalType: line.debit ? "payable" : "Liquidity",
}))
type Row = Record<string, unknown>
const scenarios: [string, string, Row, Row, Row, Row][] = [
  ["Open fiscal period", "open_account_period", { companyId: 4, periodId: 21 }, fiscal, {}, { fiscalYearId: 2 }],
  ["Close fiscal period", "close_account_period", { companyId: 4, periodId: 21 }, fiscal, {}, { dateTo: 1000 }],
  ["Reopen closed fiscal period", "open_account_period", { companyId: 4, periodId: 21 }, fiscal, {}, { dateFrom: 456 }],
  ["Post balanced bank statement", "post_account_bank_statement", { companyId: 4, statementId: 21 },
    { ...journal, balanceStart: 10, balanceEnd: 121, balanceEndReal: 121, dateDone: null }, { dateDone: 999 }, { balanceEndReal: 117 }],
  ["Post vendor payment", "post_payment", { paymentId: 21 }, payment,
    { moveId: 45, paymentMove: { ...posted, lines: paymentLines } }, { moveId: 46 }],
  ["Submit expense to sheet", "submit_expense", { expenseId: 21, sheetId: 8 }, expense,
    { sheetId: 8, sheetVerified: true }, { sheetVerified: false }],
]
for (const [label, moveType] of [["Post journal entry", "Entry"], ["Post vendor bill", "InInvoice"], ["Post vendor credit", "InRefund"]]) {
  scenarios.push([label, "post_account_move", { moveId: 21 }, { ...move, moveType, lines: lines("Draft") },
    { lines: lines("Posted"), postedBefore: true },
    { lines: lines("Posted").map(line => ({ ...line, accountId: 1000 })) }])
}

test("all Finance steps have readback scenarios", () => {
  assert.deepEqual(financeSteps.map(action => action.label).sort(), scenarios.map(([label]) => label).sort())
})

for (const [label, operation, expected, before, effect, wrong] of scenarios) {
  test(label + " requires fresh access and the exact effect even on response loss", async t => {
    const action = moduleActions.find(item => item.label === label)!
    assert.ok(canReview(action, [action.module], () => true))
    assert.ok(!canReview(action, [action.module], (_, op) => op === "read"))
    for (const [cap, operation] of action.grants ?? [])
      assert.ok(!canReview(action, [action.module], (key, op) => key !== cap || op !== operation))
    const row = { ...base, ...before, state: action.from }
    const inspect = (extra: Row) => inspectModuleRecord(action, 21n, scope, { ...row, ...extra })
    const review = inspect({})
    assert.ok(eligible(review))
    const writes: unknown[] = []
    registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
    t.after(() => registerLumiereApiClient(null))
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      writes.push([String(url), JSON.parse(String(init?.body))])
      throw new Error("Response lost")
    })
    async function run(first: Row, last: Row) {
      let reads = 0
      return runModuleStep(review, "", () => true, async () => {},
        async () => inspect(reads++ ? { ...effect, state: action.to, ...last } : first), { sheetId: "8" })
    }
    await assert.rejects(run({ name: "Changed" }, {}), /changed/)
    assert.equal(writes.length, 0)
    await assert.rejects(run({}, wrong))
    assert.equal((await run({}, {})).value, action.to)
    assert.deepEqual(writes, Array(2).fill(["http://api.test/api/operations/erp." + operation, expected]))
  })
}

test("journal review rejects missing, duplicate, foreign, or unbalanced lines", () => {
  const [a, b] = lines("Draft")
  for (const invalid of [[], [a, b, a], [a, { ...b, credit: 74 }], [a, { ...b, companyId: 2 }],
    [a, { ...b, moveId: 44 }], [a, { ...b, parentState: "Posted" }], [a, { ...b, accountId: null }]]) {
    assert.equal(ledgerSnapshot({ ...move, state: "Draft" }, invalid, "draft"), undefined)
  }
})

test("payment readback resolves the exact posted journal and fails closed on company drift", async t => {
  const action = moduleActions.find(item => item.label === "Post vendor payment")!
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  let companyId = 4
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) => {
    if (String(url).includes("account-payments/21?"))
      return Response.json({ data: { ...base, ...payment, state: "Paid", moveId: 45 } })
    assert.match(String(url), /account-moves\/45\?companyId=4&includeRelations=true/)
    return Response.json({ data: { ...posted, companyId }, relations: { lines: paymentLines } })
  })
  const read = () => readModuleRecord(action, 21n, scope)
  assert.ok(action.verify!((await read()).row, payment, {}, scope))
  companyId = 6
  await assert.rejects(read(), /workspace/)
})

test("a balanced journal for a different payment, partner or amount cannot prove vendor posting", () => {
  const action = moduleActions.find(item => item.label === "Post vendor payment")!
  const verify = (lines: Row[], extra = {}) => action.verify!({
    ...base, ...payment, moveId: 45, paymentMove: { ...posted, lines }, ...extra,
  }, payment, {}, scope)
  const [debit, credit] = paymentLines
  assert.ok(verify([credit, debit]))
  for (const change of [{ paymentId: 22 }, { paymentId: "2 1" }, { paymentId: null },
    { partnerId: 18 }, { journalId: 9 }, { currencyId: 7 }, { accountId: credit.accountId },
    { accountInternalType: "receivable" }]) {
    assert.equal(verify([{ ...debit, ...change }, credit]), false)
  }
  assert.equal(verify([{ ...debit, debit: 74 }, { ...credit, credit: 74 }]), false)
  assert.equal(verify([debit, { ...credit, paymentId: 10 }]), false)
  assert.equal(verify(paymentLines, { reversalMoveId: 10 }), false)
  assert.equal(verify(paymentLines, { partnerType: "Customer" }), false)
})
