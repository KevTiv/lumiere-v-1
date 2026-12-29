import assert from "node:assert/strict"
import test from "node:test"
import { buildPostedActivity, shopMatcher, type PostedActivityInput } from "./posted-activity-model"

const now = new Date("2026-12-28T12:00:00Z")
const at = (date: string) => ({ microsSinceUnixEpoch: BigInt(Date.parse(date)) * 1000n })
const move = (id: bigint, name: string, state: string, date: string, extra = {}) =>
  ({ id, companyId: 7n, name, state, date: at(date), companyCurrencyId: 1n, ...extra })
const line = (id: bigint, moveId: bigint, accountId: bigint, balance: number, extra = {}) =>
  ({ id, companyId: 7n, moveId, accountId, balance, ...extra })

function input(extra: { [Key in keyof PostedActivityInput]?: unknown } = {}): PostedActivityInput {
  return {
    companyId: 7,
    state: { status: "ready" },
    accounts: [{ id: 1n, internalGroup: "Income" }, { id: 2n, internalGroup: { tag: "Expense" } }, { id: 3n, internalGroup: "Other" }],
    shops: [{ id: 10n, companyId: 7n, name: "Zinia" }, { id: 11n, companyId: 7n, name: "Kicukiro" }],
    moves: [
      move(1n, "Zinia shop sales 2024-05-02", "Posted", "2024-05-02"),
      move(2n, "Shop sales - KICUKIRO - 2023-07-11 (confirmed lines)", "Posted", "2023-07-17"),
      move(3n, "Kicukiro electricity 2024-05-02 · row 5257", "Posted", "2024-05-02"),
      move(4n, "Farm electricity", "Posted", "2024-06-01"),
      move(5n, "Zinia shop sales 2024-07-01", "Draft", "2024-07-01"),
      move(6n, "Zinia shop sales 2024-07-02", "Cancelled", "2024-07-02"),
      move(7n, "Zinia shop sales 2027-01-01", "Posted", "2027-01-01"),
    ],
    lines: [
      line(1n, 1n, 1n, -100.1), line(2n, 1n, 1n, -0.2), line(3n, 1n, 3n, 100.3),
      line(4n, 2n, 1n, -50), line(5n, 2n, 3n, 50),
      line(6n, 3n, 2n, 20), line(7n, 3n, 3n, -20),
      line(8n, 4n, 2n, 5), line(9n, 4n, 3n, -5),
      line(10n, 5n, 1n, -999), line(11n, 5n, 3n, 999),
      line(12n, 6n, 1n, -888), line(13n, 7n, 1n, -777),
    ],
    ...extra,
  } as PostedActivityInput
}

test("posted journal entries count as sales and costs; drafts stay separate", () => {
  const result = buildPostedActivity(input(), "all", now).value!
  // Cancelled and future-dated entries are in neither figure, and the sum is exact.
  assert.deepEqual(result.posted, { sales: 150.3, costs: 25, entries: 4 })
  assert.deepEqual(result.drafts, { sales: 999, costs: 0, entries: 1 })
  assert.equal(result.currencyId, "1")
})

test("months and shops each add up to the posted totals", () => {
  const { months, shops, posted } = buildPostedActivity(input(), "all", now).value!
  for (const parts of [months, shops]) {
    assert.equal(Number(parts.reduce((sum, part) => sum + part.sales, 0).toFixed(6)), posted.sales)
    assert.equal(parts.reduce((sum, part) => sum + part.costs, 0), posted.costs)
  }
  assert.deepEqual(shops.map(({ name, sales, costs }) => [name, sales, costs]), [
    ["Zinia", 100.3, 0], ["Kicukiro", 50, 20], [null, 0, 5],
  ])
})

test("all history stops at the last posted entry instead of trailing empty years", () => {
  const { months } = buildPostedActivity(input(), "all", now).value!
  assert.ok(months.at(-1)!.entries > 0)
  assert.ok(months.at(-1)!.startMs <= Date.parse("2024-06-01") && months[0]!.entries > 0)
  // The last entry still counts when it falls on today.
  const today = buildPostedActivity(input(), "all", new Date("2024-06-01T00:00:00Z")).value!
  assert.equal(today.months.reduce((sum, month) => sum + month.entries, 0), 4)
})

test("the selected period limits posted and draft figures", () => {
  const result = buildPostedActivity(input(), { kind: "custom", from: "2023-01-01", through: "2023-12-31" }, now).value!
  assert.deepEqual(result.posted, { sales: 50, costs: 0, entries: 1 })
  assert.equal(result.drafts.entries, 0)
  assert.equal(result.hasActivity, true)
})

test("refunds reduce sales and other companies are ignored", () => {
  const base = input()
  const result = buildPostedActivity(input({
    moves: [...base.moves, move(8n, "Zinia return", "Posted", "2024-05-03"), move(9n, "Zinia", "Posted", "2024-05-03", { companyId: 8n })],
    lines: [...base.lines, line(14n, 8n, 1n, 10.3), line(15n, 9n, 1n, -500, { companyId: 8n })],
  }), "all", now).value!
  assert.equal(result.posted.sales, 140)
})

test("incomplete sources are never reported as a lower total", () => {
  const partial = (extra: Parameters<typeof input>[0]) => buildPostedActivity(input(extra), "all", now)
  const base = input()
  for (const extra of [
    { accounts: base.accounts.slice(1) },
    { moves: base.moves.slice(1) },
    { accounts: [{ id: 1n }, ...base.accounts.slice(1)] },
    { lines: [line(1n, 1n, 1n, Number.NaN)] },
    { lines: [...base.lines, line(14n, 1n, 1n, -5, { companyId: undefined })] },
    { moves: base.moves.map((row, index) => index ? row : { ...row, companyCurrencyId: 2n }) },
  ]) assert.deepEqual(partial(extra), { state: { status: "partial" }, value: null })
  assert.deepEqual(partial({ state: { status: "denied" } }), { state: { status: "denied" }, value: null })
})

test("without shops the totals stand and there is no split", () => {
  const result = buildPostedActivity(input({ shops: [] }), "all", now).value!
  assert.equal(result.posted.sales, 150.3)
  assert.deepEqual(result.shops, [])
})

test("a shop needs a whole-name match and an unambiguous one", () => {
  const match = shopMatcher([
    { id: 1n, companyId: 7n, name: "Zinia" }, { id: 2n, companyId: 7n, name: "Zinia Market" }, { id: 3n, companyId: 7n, name: "Kigali (HQ)" },
  ] as PostedActivityInput["shops"])
  assert.equal(match("ZINIA shop sales"), "1")
  assert.equal(match("Zinia market shop sales"), "2")
  assert.equal(match("Sales - Kigali (HQ)"), "3")
  assert.equal(match("Zinias shop sales"), "")
  assert.equal(match("Transfer Zinia to Kigali (HQ)"), "")
})
