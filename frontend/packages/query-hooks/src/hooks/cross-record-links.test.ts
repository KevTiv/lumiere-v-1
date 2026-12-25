import assert from "node:assert/strict"
import test from "node:test"
import {
  expenseJournalLinks,
  expenseSheetJournalLinks,
  proposalOrderLinks,
  purchaseOrderLinks,
  subscriptionRecordLinks,
} from "./cross-record-links"

const scope = { organizationId: 1n, companyId: 2n }
const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, organizationId: "1", companyId: "2", state: "Paid", moveType: "OutInvoice", ...extra,
})

test("PO zero/one/many receipts and bills preserve every exact ID, excluding foreign scope/returns", () => {
  assert.deepEqual(purchaseOrderLinks(row("10", { invoiceIds: [] }), scope, [], []), { status: "ready", links: [] })
  const parent = row("10", { invoiceIds: ["20", "21"] })
  const result = purchaseOrderLinks(parent, scope, [
    row("30", { purchaseId: { some: "10" } }), row("31", { purchase_id: "10" }),
    row("32", { purchaseId: "10", isReturn: true }),
    row("33", { purchaseId: "10", state: { tag: "Cancelled" } }),
    row("34", { purchaseId: "11" }), row("35", { purchaseId: "10", companyId: "3" }),
  ], [row("20"), row("21")])
  assert.equal(result.status, "ready")
  assert.deepEqual(result.links.map((link) => [link.kind, link.id]), [["receipt", "30"], ["receipt", "31"], ["bill", "20"], ["bill", "21"]])
  assert.equal(purchaseOrderLinks(parent, scope, [], [row("20")]).status, "unavailable")
})

test("PO duplicate relation/target is an invariant failure, never first/latest", () => {
  assert.equal(purchaseOrderLinks(row("10", { invoiceIds: ["20", "20"] }), scope, [], [row("20")]).status, "invariant_failure")
  assert.equal(purchaseOrderLinks(row("10", { invoiceIds: ["20"] }), scope, [], [row("20"), row("20")]).status, "invariant_failure")
  assert.equal(purchaseOrderLinks(row("10", { invoiceIds: [] }), scope, [row("30", { purchaseId: "10" }), row("30", { purchaseId: "10" })], []).status, "invariant_failure")
  assert.equal(purchaseOrderLinks(row("10"), scope, [], []).status, "unavailable")
})

test("proposal 0..1 relation handles absent, exact large ID, unavailable scope and duplicate targets", () => {
  assert.deepEqual(proposalOrderLinks(row("10", { saleOrderId: { none: [] } }), scope, []), { status: "ready", links: [] })
  const id = "9007199254740993"
  const parent = row("10", { saleOrderId: { some: id } })
  assert.equal(proposalOrderLinks(parent, scope, [row(id)]).links[0]?.href, `/sales?tab=orders&filter=id%3A${id}`)
  assert.equal(proposalOrderLinks(parent, scope, []).status, "unavailable")
  assert.equal(proposalOrderLinks(parent, scope, [row(id, { organizationId: "3" })]).status, "unavailable")
  assert.equal(proposalOrderLinks(parent, scope, [row(id), row(id)]).status, "invariant_failure")
  assert.equal(proposalOrderLinks(row("10", { saleOrderId: "invalid" }), scope, []).status, "invariant_failure")
})

test("subscription uses billing-run FK and exact reconciled invoice IDs; 0..N is a list, not ambiguity", () => {
  const parent = row("10")
  assert.deepEqual(subscriptionRecordLinks(parent, scope, [], [], []), { status: "ready", links: [] })
  const runs = [row("1", { subscriptionId: "10", invoiceMoveId: "20" }), row("2", { subscriptionId: "10", invoiceMoveId: "21" }), row("3", { subscriptionId: "11", invoiceMoveId: "22" })]
  const result = subscriptionRecordLinks(parent, scope, runs, [row("20"), row("21"), row("22")], [
    row("30", { reconciledInvoiceIds: ["20", "21"] }), row("31", { reconciled_invoice_ids: ["21"] }),
    row("32", { reconciledInvoiceIds: ["22"] }), row("33", { reconciledInvoiceIds: ["20"], companyId: "3" }),
    row("34", { ref: "SUB10-PAY-20", partnerId: "1", reconciledInvoiceIds: [] }),
  ])
  assert.equal(result.status, "ready")
  assert.deepEqual(result.links.map((link) => [link.kind, link.id]), [["invoice", "20"], ["invoice", "21"], ["payment", "30"], ["payment", "31"]])
  assert.equal(result.links[2]?.href, "/accounting?tab=payments&filter=id%3A30")
})

test("subscription missing/duplicate exact effects fail closed", () => {
  const run = row("1", { subscriptionId: "10", invoiceMoveId: "20" })
  assert.equal(subscriptionRecordLinks(row("10"), scope, [run], [], []).status, "unavailable")
  assert.deepEqual(subscriptionRecordLinks(row("10"), scope, [run, { ...run, id: "2" }], [row("20")], []).links.map(link => link.id), ["20"])
  assert.equal(subscriptionRecordLinks(row("10"), scope, [run], [row("20"), row("20")], []).status, "invariant_failure")
  const ambiguousPayment = subscriptionRecordLinks(row("10"), scope, [run], [row("20")], [row("30", { reconciledInvoiceIds: ["20"] }), row("30", { reconciledInvoiceIds: ["20"] })])
  assert.equal(ambiguousPayment.status, "ready")
  if (ambiguousPayment.status === "ready") assert.equal(ambiguousPayment.paymentNotice?.status, "invariant_failure")
  assert.deepEqual(ambiguousPayment.links.map((link) => link.kind), ["invoice"])
})

test("unavailable or omitted payment relation preserves independent exact invoices with explicit notice", () => {
  const run = row("1", { subscriptionId: "10", invoiceMoveId: "20" })
  for (const payments of [undefined, [row("30")], [row("30", { reconciledInvoiceIds: "malformed" })]]) {
    const result = subscriptionRecordLinks(row("10"), scope, [run], [row("20")], payments)
    assert.equal(result.status, "ready")
    assert.deepEqual(result.links.map((link) => [link.kind, link.id]), [["invoice", "20"]])
    if (result.status === "ready") assert.equal(result.paymentNotice?.status, "unavailable")
  }
})

test("omitted projected relation fields are unavailable, not evidence of no downstream records", () => {
  assert.equal(proposalOrderLinks(row("10"), scope, []).status, "unavailable")
  assert.deepEqual(proposalOrderLinks(row("10", { saleOrderId: null }), scope, []), { status: "ready", links: [] })
  const run = row("1", { subscriptionId: "10", invoiceMoveId: "20" })
  for (const relation of [undefined, "invalid", ["bad-id"]]) {
    const result = subscriptionRecordLinks(row("10"), scope, [run], [row("20")],
      [row("30", { reconciledInvoiceIds: relation })])
    assert.equal(result.status, "ready")
    if (result.status === "ready") assert.equal(result.paymentNotice?.status, "unavailable")
    assert.deepEqual(result.links.map(link => link.kind), ["invoice"])
  }
})

test("duplicate payment reconciliation references fail closed", () => {
  const run = row("1", { subscriptionId: "10", invoiceMoveId: "20" })
  const result = subscriptionRecordLinks(row("10"), scope, [run], [row("20")],
    [row("30", { reconciledInvoiceIds: ["20", "20"] })])
  assert.equal(result.status, "ready")
  if (result.status === "ready") assert.equal(result.paymentNotice?.status, "invariant_failure")
  assert.deepEqual(result.links.map(link => link.kind), ["invoice"])
})


test("subscription excludes refunds, cancelled invoices and payments awaiting approval or reversed", () => {
  const run = row("1", { subscriptionId: "10", invoiceMoveId: "20" })
  for (const moveType of ["OutRefund", "InInvoice"]) {
    assert.equal(subscriptionRecordLinks(row("10"), scope, [run], [row("20", { moveType })], []).status, "unavailable")
  }
  assert.deepEqual(subscriptionRecordLinks(row("10"), scope, [run], [row("20", { state: "Cancelled" })],
    [row("30", { reconciledInvoiceIds: ["20"] })]).links, [])
  const result = subscriptionRecordLinks(row("10"), scope, [run], [row("20")], [
    row("30", { state: "NotPaid", reconciledInvoiceIds: ["20"] }),
    row("31", { state: "Reversed", reconciledInvoiceIds: ["20"] }),
    row("32", { state: { tag: "Paid" }, reconciledInvoiceIds: ["20"] }),
  ])
  assert.deepEqual(result.links.map(link => [link.kind, link.id]), [["invoice", "20"], ["payment", "32"]])
})

test("subscription independently scopes runs, invoice targets, payments and parent with large option IDs", () => {
  const invoiceId = "9007199254740993"
  const run = row("1", { subscription_id: { some: "10" }, invoice_move_id: { some: invoiceId } })
  const result = subscriptionRecordLinks(row("10"), scope, [run, row("2", { subscriptionId: "10", invoiceMoveId: "21", companyId: "3" })],
    [row(invoiceId), row("21")], [
      row("9007199254740994", { reconciled_invoice_ids: [invoiceId] }),
      row("31", { reconciledInvoiceIds: [invoiceId], organizationId: "3" }),
      row("32", { reconciledInvoiceIds: [invoiceId], companyId: "3" }),
    ])
  assert.deepEqual(result.links.map(link => link.id), [invoiceId, "9007199254740994"])
  assert.equal(subscriptionRecordLinks(row("10", { companyId: "3" }), scope, [run], [row(invoiceId)], []).status, "unavailable")
  assert.equal(subscriptionRecordLinks(row("10"), scope, [run], [row(invoiceId, { organizationId: "3" })], []).status, "unavailable")
})

test("expense and expense report open exact canonical journal entries after reload within org/company scope", () => {
  const moveId = "9007199254740995"
  const reimbId = "9007199254740996"
  const rebillId = "9007199254740997"
  const sheet = row("40", {
    state: "Done",
    accountMoveId: moveId,
    reimbursement_move_id: { some: reimbId },
    rebillMoveId: rebillId,
  })
  const expense = row("50", { state: "Done", sheet_id: { some: "40" } })
  const moves = [
    row(moveId, { name: "EXP/2026/0001" }),
    row(reimbId, { name: "REIMB/2026/0001" }),
    row(rebillId, { name: "INV/2026/0009" }),
  ]

  const fromSheet = expenseSheetJournalLinks(sheet, scope, moves, { moves: "ready" })
  assert.equal(fromSheet.status, "ready")
  assert.deepEqual(
    fromSheet.links.map((link) => [link.kind, link.id, link.href, link.label]),
    [
      ["journal", moveId, `/accounting?tab=journal-entries&filter=id%3A${moveId}`, "EXP/2026/0001"],
      ["reimbursement", reimbId, `/accounting?tab=journal-entries&filter=id%3A${reimbId}`, "REIMB/2026/0001"],
      ["rebill", rebillId, `/accounting?tab=journal-entries&filter=id%3A${rebillId}`, "INV/2026/0009"],
    ],
  )

  const fromExpense = expenseJournalLinks(expense, scope, [sheet], moves, { sheets: "ready", moves: "ready" })
  assert.deepEqual(fromExpense, fromSheet)

  assert.deepEqual(
    expenseJournalLinks(row("51", { state: "Draft", sheetId: null }), scope, [sheet], moves),
    { status: "ready", links: [] },
  )
  assert.deepEqual(
    expenseSheetJournalLinks(row("41", { state: "Approved", accountMoveId: null }), scope, moves),
    { status: "ready", links: [] },
  )
})

test("expense journal links reject unauthorized readers, cross-scope rows, missing projections and duplicates", () => {
  const sheet = row("40", { state: "Posted", accountMoveId: "88" })
  const expense = row("50", { state: "Posted", sheetId: "40" })
  const validMove = row("88", { name: "EXP/2026/0088" })

  const denied = expenseJournalLinks(expense, scope, [sheet], [validMove], { sheets: "ready", moves: "denied" })
  assert.equal(denied.status, "unavailable")
  assert.deepEqual(denied.links, [])
  assert.match(denied.reason, /denied/i)

  const unauthenticated = expenseSheetJournalLinks(sheet, scope, undefined)
  assert.equal(unauthenticated.status, "unavailable")
  assert.deepEqual(unauthenticated.links, [])

  assert.equal(
    expenseJournalLinks(expense, scope, [sheet], [row("88", { organizationId: "99" })]).status,
    "unavailable",
  )
  assert.equal(
    expenseJournalLinks(expense, scope, [sheet], [row("88", { companyId: "99" })]).status,
    "unavailable",
  )
  assert.equal(
    expenseJournalLinks(expense, scope, [row("40", { companyId: "99", accountMoveId: "88" })], [validMove]).status,
    "unavailable",
  )
  assert.equal(
    expenseJournalLinks(row("50", { state: "Posted" }), scope, [sheet], [validMove]).status,
    "unavailable",
  )
  assert.equal(
    expenseJournalLinks(expense, scope, [sheet, sheet], [validMove]).status,
    "invariant_failure",
  )
  assert.equal(
    expenseSheetJournalLinks(sheet, scope, [validMove, validMove]).status,
    "invariant_failure",
  )
  assert.equal(
    expenseSheetJournalLinks(row("40", { state: "Posted", accountMoveId: "not-an-id" }), scope, [validMove]).status,
    "invariant_failure",
  )
})

test("billing links follow first reference order and ignore unrelated or foreign duplicates", () => {
  const runs = ["21", "20", "21"].map((invoiceMoveId, i) => row(String(i), { subscriptionId: "10", invoiceMoveId }))
  const moves = [row("20"), row("90"), row("90"), row("21", { companyId: "9" }), row("21")]
  const result = subscriptionRecordLinks(row("10"), scope, runs, moves, [
    row("32", { reconciledInvoiceIds: ["20"] }),
    row("31", { reconciledInvoiceIds: ["21", "20"] }),
  ])
  assert.equal(result.status, "ready")
  assert.deepEqual(
    result.links.map((link) => link.id),
    ["21", "20", "32", "31"],
  )
})

test("missing and duplicate targets fail in reference order even when received out of order", () => {
  const moves = [row("20"), row("20"), row("21", { organizationId: "9" })]
  for (const order of [
    ["21", "20"],
    ["20", "21"],
  ]) {
    const runs = order.map((invoiceMoveId, i) => row(String(i), { subscriptionId: "10", invoiceMoveId }))
    const expected = order[0] === "21" ? "unavailable" : "invariant_failure"
    assert.equal(subscriptionRecordLinks(row("10"), scope, runs, moves, []).status, expected)
    assert.equal(purchaseOrderLinks(row("11", { invoiceIds: order }), scope, [], moves).status, expected)
  }
})

test("a dropped payment feed or a changed invoice cannot reuse links from a previous read", () => {
  const runs = [row("1", { subscriptionId: "10", invoiceMoveId: "20" })]
  const moves = [row("20")]
  const payments = [row("30", { reconciledInvoiceIds: ["20"] })]
  const read = (available: boolean) =>
    subscriptionRecordLinks(row("10"), scope, runs, moves, available ? payments : undefined)

  assert.deepEqual(
    read(true).links.map((link) => link.id),
    ["20", "30"],
  )
  const missing = read(false)
  assert.equal(missing.status, "ready")
  assert.equal(missing.paymentNotice?.status, "unavailable")
  assert.deepEqual(
    missing.links.map((link) => link.id),
    ["20"],
  )
  moves[0] = row("20", { state: "Cancelled" })
  assert.deepEqual(read(true), { status: "ready", links: [] })
})

test("billing history reads each invoice ID once regardless of run count", () => {
  let reads = 0
  const runs = Array.from({ length: 60 }, (_, i) =>
    row(String(i), { subscriptionId: "10", invoiceMoveId: String(i + 1) }),
  )
  const moves = Array.from({ length: 500 }, (_, i) => ({
    ...row(String(i + 1)),
    get id() {
      reads++
      return String(i + 1)
    },
  }))
  const result = subscriptionRecordLinks(row("10"), scope, runs, moves, [])
  assert.equal(result.links.length, runs.length)
  assert.equal(reads, moves.length)
})
