import assert from "node:assert/strict"
import test from "node:test"
import { posHourlySales, posSessionCoverage } from "./pos-hourly-sales"

const scope = { organizationId: 2n, companyId: 3n, sessionId: 4n, configId: 5n }
const ticket = {
  ...scope,
  id: 8n,
  amountTotal: 20,
  isPartiallyPaid: false,
  state: { tag: "Paid" },
  dateOrder: "2026-03-01T10:44:00Z",
}

test("paid tickets are counted once regardless of tender and grouped by UTC date and hour", () => {
  const buckets = posHourlySales(
    [
      { ...ticket, statementIds: [1, 2], amountPaid: 21, amountReturn: 1 },
      { ...ticket, id: 9, dateOrder: "2026-03-01T12:01:00+02:00", amountTotal: 11 },
      { ...ticket, id: 10, dateOrder: "2026-03-02T10:01:00Z" },
      { ...ticket, id: 11, state: "Cancelled" },
      { ...ticket, id: 13, state: { Cancel: [] } },
      { ...ticket, id: 12, isPartiallyPaid: true },
    ],
    scope,
  )
  assert.deepEqual(
    buckets?.map(({ hour, tickets, sales }) => [hour, tickets.length, sales]),
    [
      ["2026-03-01T10", 2, 31],
      ["2026-03-02T10", 1, 20],
    ],
  )
})

test("rejects mixed scope, unknown dates or duplicate tickets and suppresses incomplete money", () => {
  for (const change of [
    { sessionId: 5n },
    { configId: 4n },
    { companyId: 8n },
    { organizationId: 8n },
    { dateOrder: null },
    { state: null },
    { state: "Payé" },
    { state: { tag: "Paid", Draft: [] } },
  ]) {
    assert.equal(posHourlySales([{ ...ticket, ...change }], scope), null)
  }
  assert.equal(posHourlySales([ticket, ticket], scope), null)
  assert.equal(
    posHourlySales(
      [
        { ...ticket, amountTotal: null },
        { ...ticket, id: 9 },
      ],
      scope,
    )?.[0]?.sales,
    null,
  )
})

test("uses line references for basket size and checks exact IDs across archive pages", () => {
  const orders = [
    { ...ticket, lines: ["91", "92"] },
    {
      id: "9007199254740997",
      session_id: "4",
      organization_id: "2",
      company_id: "3",
      config_id: "5",
      date_order: {
        __timestamp_micros_since_unix_epoch__: String(Date.parse("2026-03-01T10:33:00Z") * 1000),
      },
      lines: [93],
      is_partially_paid: false,
      amount_total: 16,
      state: { Paid: [] },
    },
  ]
  assert.equal(posSessionCoverage(orders, ["9007199254740997", "8"], 2), true)
  assert.equal(posSessionCoverage(orders, ["9007199254740997", "9"], 2), false)
  assert.equal(posSessionCoverage(orders, ["8", "8"], 2), false)
  assert.equal(posSessionCoverage(orders, undefined, 2), false)
  assert.equal(posHourlySales(orders, scope)?.[0]?.lines, 3)
  assert.equal(posHourlySales([ticket], scope)?.[0]?.lines, null)
  assert.equal(posHourlySales([{ ...ticket, lines: [1, "1"] }], scope)?.[0]?.lines, null)
  assert.equal(posHourlySales([{ ...ticket, isPartiallyPaid: undefined }], scope), null)
})
