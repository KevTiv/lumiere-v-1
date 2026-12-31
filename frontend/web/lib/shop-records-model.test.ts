import assert from "node:assert/strict"
import test from "node:test"
import { buildShopRecords, parseShopRecords, shopRecordRole, type ShopRecord, type ShopRecordsInput } from "./shop-records-model"

const now = new Date("2026-12-28T12:00:00Z")
const at = (date: string) => ({ microsSinceUnixEpoch: BigInt(Date.parse(date)) * 1000n })
const report = (shop: string, start: string, end: string) => JSON.stringify({ resolved_location: shop, reporting_period: { start, end } })
let nextId = 0
const note = (shop: string, date: string, label: string, amount: number, extra: Partial<ShopRecord> = {}): ShopRecord =>
  ({ id: String(++nextId), kind: "settlement_note", label, category: null, method: null, shop, from: date, through: date, amount, confirmed: false, ...extra })
const expense = (shop: string, date: string, label: string, amount: number, category: string | null = null) =>
  note(shop, date, label, amount, { kind: "expense", category })

function input(sales: ReadonlyArray<[shop: string, date: string, amount: number, state?: string]>, records: readonly ShopRecord[], extra: Partial<ShopRecordsInput> = {}): ShopRecordsInput {
  return {
    companyId: 7,
    state: { status: "ready" },
    accounts: [{ id: 1n, internalGroup: "Income", name: "Shop sales" }, { id: 2n, internalGroup: "Expense", name: "Electricity expense" }, { id: 3n, internalGroup: "Other", name: "Clearing" }],
    moves: sales.map(([shop, date, , state], index) => ({ id: BigInt(index + 1), companyId: 7n, state: state ?? "Posted", date: at(date), companyCurrencyId: 1n, metadata: report(shop, date, date) })),
    lines: sales.flatMap(([, , amount], index) => [
      { id: BigInt(index * 2 + 1), companyId: 7n, moveId: BigInt(index + 1), accountId: 1n, balance: -amount },
      { id: BigInt(index * 2 + 2), companyId: 7n, moveId: BigInt(index + 1), accountId: 3n, balance: amount },
    ]),
    source: { records, balances: [], customerSales: [] },
    ...extra,
  } as unknown as ShopRecordsInput
}

test("the amount due and its MoMo transfer are the same money", () => {
  const { total } = buildShopRecords(input([["ZINIA", "2024-06-20", 151_900]], [
    note("ZINIA", "2024-06-20", "VERSEMENT | 151900", 151_900),
    note("ZINIA", "2024-06-20", "MOMO HQ | 151900", 151_900, { method: "mobile_money" }),
  ]), "all", now).value!
  assert.equal(total.momo, 151_900)
  assert.equal(total.cash, 0)
})

test("money with no stated method is assumed to be cash, and every franc of sales is explained", () => {
  const { total } = buildShopRecords(input([["NYABUGOGO", "2024-03-31", 1000]], [
    note("NYABUGOGO", "2024-03-31", "VESEMENT | 900", 900),
    note("NYABUGOGO", "2024-03-31", "MOMO HQ | 500", 500),
    note("NYABUGOGO", "2024-03-31", "BK | 100", 100, { kind: "note" }),
    note("NYABUGOGO", "2024-03-31", "VERSEMENT HQ | 50", 50),
    note("NYABUGOGO", "2024-03-31", "DIFFERENCE | 20", 20, { kind: "note" }),
    expense("NYABUGOGO", "2024-03-31", "ESSANCE | 70", 70, "fuel"),
    note("NYABUGOGO", "2024-03-31", "DEPANSE | 30", 30, { kind: "note" }),
  ]), "all", now).value!
  assert.deepEqual(total, { sales: 1000, momo: 500, bank: 100, cash: 280, assumedCash: 280, expenses: 100, credit: 0, difference: 20 })
})

test("credit and goods sent to customers or other shops are not cash or costs", () => {
  const isParty = (name: string) => ["ST FAMILLE", "KICUKIRO"].includes(name)
  const role = (label: string, kind = "expense") => shopRecordRole({ kind, label, method: null }, isParty)
  assert.equal(role("CREDIT BOSS | 10380", "note"), "credit")
  assert.equal(role("LEMIGO(148.9KGS) | 744500"), "credit")
  assert.equal(role("ST FAMILLE | 141440"), "credit")
  assert.equal(role("KICUKIRO | 309760"), "credit")
  assert.equal(role("UMURIRO | 1100"), "expense")
  assert.equal(role("CHARGE MTN | 500"), "expense")
  assert.equal(role("VERSEMENT CASH | 100", "settlement_note"), "cash")
  assert.equal(role("OFFICE VERSEMENT | 100", "settlement_note"), "handover")
  assert.equal(role("RETOUR | 211520", "note"), null)
})

test("only posted reports count, and repeated copies of a line count once", () => {
  const value = buildShopRecords(input([["ZINIA", "2024-05-01", 100], ["ZINIA", "2024-05-02", 100, "Draft"], ["ZINIA", "2024-05-03", 100]], [
    note("ZINIA", "2024-05-01", "MOMO ZINIA | 100", 100, { confirmed: true }), note("ZINIA", "2024-05-01", "MOMO ZINIA | 100", 100),
    note("ZINIA", "2024-05-02", "MOMO ZINIA | 100", 100), note("ZINIA", "2024-04-30", "MOMO ZINIA | 777", 777),
  ]), "all", now).value!
  assert.equal(value.total.momo, 100)
  // The third report has no payment note, so it is reported as uncovered instead of as cash.
  assert.deepEqual([value.covered, value.periods, value.total.sales, value.confirmedShare], [1, 2, 100, 1])
})

test("months and shops add up to the total, and the period limits both", () => {
  const source = input([["ZINIA", "2023-05-01", 100], ["KICUKIRO", "2024-05-01", 40]], [
    note("ZINIA", "2023-05-01", "MOMO | 100", 100), note("KICUKIRO", "2024-05-01", "VERSEMENT | 40", 40)])
  const all = buildShopRecords(source, "all", now).value!
  for (const parts of [all.months, all.shops]) {
    assert.equal(parts.reduce((sum, part) => sum + part.sales, 0), 140)
    assert.equal(parts.reduce((sum, part) => sum + part.cash, 0), 40)
  }
  const year = buildShopRecords(source, { kind: "custom", from: "2024-01-01", through: "2024-12-31" }, now).value!
  assert.deepEqual([year.total.sales, year.shops.map((shop) => shop.name)], [40, ["KICUKIRO"]])
})

test("electricity already in the ledger is not repeated from the reports", () => {
  const base = input([["ZINIA", "2024-05-01", 100]], [
    note("ZINIA", "2024-05-01", "VERSEMENT | 70", 70), expense("ZINIA", "2024-05-01", "UMURIRO | 20", 20, "electricity"), expense("ZINIA", "2024-05-01", "ESSANCE | 10", 10, "fuel")])
  const names = (value: ShopRecordsInput) => buildShopRecords(value, "all", now).value!.expenses.map(({ name, amount }) => [name, amount])
  assert.deepEqual(names(base), [["electricity", 20], ["fuel", 10]])
  const ledger = { id: 90n, companyId: 7n, state: "Posted", date: at("2024-05-01"), companyCurrencyId: 1n, metadata: null }
  const cost = { id: 91n, companyId: 7n, moveId: 90n, accountId: 2n, balance: 20 }
  assert.deepEqual(names({ ...base, moves: [...base.moves, ledger], lines: [...base.lines, cost] } as unknown as ShopRecordsInput), [["Electricity expense", 20], ["fuel", 10]])
})

test("balances come from the latest snapshot; shops' own balances are left out", () => {
  const balance = (id: string, kind: string, party: string, amount: number, asOf = "2023-01-14") => ({ id, kind, party, amount, asOf })
  const { balances } = buildShopRecords(input([], [], { source: { records: [], customerSales: [], balances: [
    balance("1", "Customer", "BOSS", 10), balance("2", "Older customer", "TV1", 30), balance("3", "Supplier", "EASYHATH", 50),
    balance("4", "Internal shop", "ZINIA", 99), balance("5", "Customer", "BOSS", 7, "2022-01-01")] } }), "all", now).value!
  assert.deepEqual(balances!.customers.map(({ name, amount }) => [name, amount]), [["TV1", 30], ["BOSS", 10]])
  assert.deepEqual(balances!.suppliers.map(({ name }) => name), ["EASYHATH"])
})

test("a hidden ledger field gives no figure", () => {
  const base = input([["ZINIA", "2024-05-01", 100]], [])
  assert.equal(buildShopRecords({ ...base, accounts: [] }, "all", now).value, null)
})

test("responses for another company are refused and unusable figures are skipped", () => {
  const wire = { organizationId: "7", companyId: "11", balances: [{ id: "2", kind: "Supplier", party: null, label: "LOYER KIMIRONKO — 2023-01-14", asOf: "2023-01-14", amount: "600000" }], customerSales: [],
    records: [{ id: "1", kind: "note", label: "x", shop: "ZINIA", from: "2024-01-01", through: "2024-01-01", amount: "?" }] }
  const parsed = parseShopRecords(wire, { organizationId: 7, companyId: 11 })
  assert.deepEqual(parsed.records, [])
  assert.equal(parsed.balances[0]!.party, "LOYER KIMIRONKO")
  assert.throws(() => parseShopRecords(wire, { organizationId: 7, companyId: 12 }))
})
