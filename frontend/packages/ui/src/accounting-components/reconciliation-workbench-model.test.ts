import { describe, expect, it } from "vitest"
import {
  evaluateExplicitReconciliationPlan,
  projectBankExceptionQueue,
  projectReconciliation,
  reconciliationId,
  reconciliationSelection,
  type ReconciliationSource,
} from "./reconciliation-workbench-model"

export function reconciliationFixture(): ReconciliationSource {
  const line = { id: 10n, organizationId: 1n, statementId: 2n, journalId: 3n, amount: 1000, currencyId: null, journalCurrencyId: 7n, foreignCurrencyId: null, isReconciled: false, moveIds: [], transactionType: "Customer transfer" }
  return {
    organizationId: 1n, companyId: 4n, companyCurrencyId: 7n, state: { status: "ready" },
    statement: { id: 2n, organizationId: 1n, companyId: 4n, journalId: 3n, currencyId: 7n, state: { tag: "Open" }, name: "January bank statement" }, line, bankLines: [line],
    moves: [{ id: 20n, organizationId: 1n, companyId: 4n, name: "INV/2026/001", state: { tag: "Posted" }, moveType: "OutInvoice", partnerId: 50n, invoicePartnerDisplayName: "Alpha customer" }, { id: 21n, organizationId: 1n, companyId: 4n, name: "INV/2026/002", state: { tag: "Posted" }, moveType: "OutInvoice", partnerId: 50n, invoicePartnerDisplayName: "Beta customer" }],
    accounts: [{ id: 30n, organizationId: 1n, companyId: 4n, code: "1100", name: "Receivable", reconcile: true, deprecated: false, internalType: "Receivable" }],
    moveLines: [{ id: 40n, organizationId: 1n, companyId: 4n, moveId: 20n, accountId: 30n, companyCurrencyId: 7n, currencyId: 7n, parentState: { tag: "Posted" }, name: "Consulting services", debit: 800, credit: 0, balance: 800, amountResidual: 600, blocked: false, partnerId: 50n }, { id: 41n, organizationId: 1n, companyId: 4n, moveId: 21n, accountId: 30n, companyCurrencyId: 7n, currencyId: 7n, parentState: { tag: "Posted" }, name: "Support services", debit: 400, credit: 0, balance: 400, amountResidual: 400, blocked: false, partnerId: 50n }],
    currencies: [{ id: 7n, code: "EUR", decimalPlaces: 2, roundingFactor: 0.01 }],
    suggestions: [{ entityId: 41n, organizationId: 1n, statementLineId: 10n }],
  }
}
describe("reconciliation review projection", () => {
  it("uses exact journal-item IDs, canonical open amounts and actual document labels", () => {
    const projection = projectReconciliation(reconciliationFixture())
    expect(projection.status).toBe("ready")
    if (projection.status !== "ready") return
    expect(projection.candidates.map((row) => row.id)).toEqual(["41", "40"])
    expect(projection.candidates.find((row) => row.id === "40")).toMatchObject({ moveId: "20", amount: 600, documentLabel: "INV/2026/001", href: "/accounting/invoices/20", accountLabel: "1100 · Receivable" })
    const review = reconciliationSelection(projection, ["40", "41"])
    expect(review.total).toBe(1000)
    expect(review.difference).toBe(0)
    expect(review.request).toEqual({ organizationId: "1", companyId: "4", statementId: "2", lineId: "10", moveLineIds: ["41", "40"], amountResidual: 0 })
    expect(reconciliationSelection(projection, ["40"]).request).toBeNull()
    expect(reconciliationSelection(projection, ["40", "41", "40"]).request).toBeNull()
    expect(reconciliationSelection(projection, ["40", "41", "missing"]).request).toBeNull()
  })
  it("fails closed for stale, unavailable or denied reads instead of displaying cached options", () => {
    for (const status of ["loading", "error", "denied", "partial"] as const) expect(projectReconciliation({ ...reconciliationFixture(), state: { status } })).toEqual({ status: "unavailable", state: { status } })
  })
  it("rejects foreign scope, non-open statements, stale focus rows, existing or missing bank links", () => {
    for (const statement of [{ companyId: 9n }, { organizationId: 9n }, { state: "Posted" }, { journalId: undefined }]) {
      const source = reconciliationFixture()
      source.statement = { ...source.statement!, ...statement }
      expect(projectReconciliation(source).status).toBe("blocked")
    }
    for (const patch of [{ isReconciled: true }, { isReconciled: undefined }, { moveIds: [40n] }, { moveIds: undefined }, { amount: null }, { amount: undefined }, { statementId: 99n }, { journalId: 99n }]) {
      const source = reconciliationFixture()
      source.bankLines = [{ ...source.line!, ...patch }]
      expect(projectReconciliation(source).status).toBe("blocked")
    }
    const source = reconciliationFixture()
    expect(projectReconciliation({ ...source, bankLines: [] }).status).toBe("blocked")
    expect(projectReconciliation({ ...source, bankLines: [source.line!, source.line!] }).status).toBe("blocked")
  })
  it("never compares a foreign amountCurrency or mixed company-currency balance", () => {
    for (const patch of [{ foreignCurrencyId: 8n, amountCurrency: 1000 }, { currencyId: 8n }, { journalCurrencyId: 8n }, { foreignCurrencyId: undefined }]) {
      const source = reconciliationFixture()
      source.bankLines = [{ ...source.line!, ...patch }]
      expect(projectReconciliation(source).status).toBe("blocked")
    }
    const source = reconciliationFixture()
    source.moveLines = source.moveLines.map((row) => ({ ...row, companyCurrencyId: 8n }))
    expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
  })
  it("ignores suggested draft, wrong-sign, redacted, blocked, duplicate and non-reconcilable items", () => {
    for (const patch of [{ companyId: 9n }, { organizationId: 9n }, { parentState: "Draft" }, { blocked: true }, { blocked: undefined }, { amountResidual: null }, { amountResidual: "" }, { amountResidual: -600 }, { amountResidual: 900 }, { balance: null }, { debit: null }, { credit: undefined }, { currencyId: 8n }, { companyCurrencyId: undefined }, { debit: 801 }]) {
      const source = reconciliationFixture()
      source.moveLines = [{ ...source.moveLines[0]!, ...patch }]
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    }
    for (const patch of [{ reconcile: false }, { reconcile: undefined }, { deprecated: true }, { companyId: 9n }]) {
      const source = reconciliationFixture()
      source.accounts = [{ ...source.accounts[0]!, ...patch }]
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    }
    const source = reconciliationFixture()
    source.moveLines = [source.moveLines[0]!, source.moveLines[0]!]
    expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
  })
  it("requires the posted actual parent and excludes records already linked to another bank line", () => {
    const source = reconciliationFixture()
    source.moves = source.moves.map((row) => ({ ...row, state: "Draft" }))
    expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    const linked = reconciliationFixture()
    linked.bankLines = [...linked.bankLines, { id: 11n, organizationId: 1n, moveIds: [40n] }]
    const result = projectReconciliation(linked)
    expect(result.status === "ready" ? result.candidates.map((row) => row.id) : []).toEqual(["41"])
    expect(projectReconciliation({ ...linked, bankLines: [...linked.bankLines, { organizationId: 1n }] }).status).toBe("blocked")
  })
  it("rejects known matching conflicts and inconsistent base-currency source amounts", () => {
    for (const patch of [{ isMatching: true }, { amountCurrency: 799.99 }, { amountCurrency: 800.001 }, { amountCurrency: "invalid" }]) {
      const source = reconciliationFixture()
      source.moveLines = [{ ...source.moveLines[0]!, ...patch }]
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    }
    for (const patch of [{ isMatching: false, amountCurrency: 800 }, { isMatching: undefined, amountCurrency: undefined }, { isMatching: null, amountCurrency: null }]) {
      const source = reconciliationFixture()
      source.moveLines = [{ ...source.moveLines[0]!, ...patch }]
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [{ id: "40" }] })
    }
  })
  it("supports signed payable credits without pretending a missing amount is zero", () => {
    const source = reconciliationFixture()
    source.bankLines = [{ ...source.line!, amount: -1000 }]
    source.moves = source.moves.map((row) => ({ ...row, moveType: "InInvoice" }))
    source.accounts = source.accounts.map((row) => ({ ...row, internalType: "Payable" }))
    source.moveLines = source.moveLines.map((row) => ({ ...row, debit: 0, credit: row.debit, balance: -Number(row.balance), amountResidual: -Number(row.amountResidual) }))
    const projection = projectReconciliation(source)
    expect(reconciliationSelection(projection, ["40", "41"])).toMatchObject({ total: -1000, difference: 0, request: { amountResidual: 0 } })
  })
  it("uses declared precision without accepting a one-cent writeoff, fractional minor unit or unknown precision", () => {
    const source = reconciliationFixture()
    source.bankLines = [{ ...source.line!, amount: 1000.01 }]
    expect(reconciliationSelection(projectReconciliation(source), ["40", "41"])).toMatchObject({ total: 1000, difference: 0.01, request: null })
    source.bankLines = [{ ...source.line!, amount: 1000.001 }]
    expect(projectReconciliation(source).status).toBe("blocked")
    for (const patch of [{ decimalPlaces: undefined }, { roundingFactor: undefined }, { roundingFactor: 0.05 }, { decimalPlaces: 8 }]) expect(projectReconciliation({ ...reconciliationFixture(), currencies: [{ id: 7n, decimalPlaces: 2, roundingFactor: 0.01, ...patch }] }).status).toBe("blocked")
    const zero = reconciliationFixture()
    zero.currencies = [{ id: 7n, code: "JPY", decimalPlaces: 0, roundingFactor: 1 }]
    expect(reconciliationSelection(projectReconciliation(zero), ["40", "41"]).request).not.toBeNull()
    const three = reconciliationFixture()
    three.currencies = [{ id: 7n, code: "KWD", decimalPlaces: 3, roundingFactor: 0.001 }]
    three.bankLines = [{ ...three.line!, amount: 1000.001 }]
    expect(reconciliationSelection(projectReconciliation(three), ["40", "41"])).toMatchObject({ difference: 0.001, request: null })
    three.moveLines = [three.moveLines[0]!, { ...three.moveLines[1]!, balance: 400.001, debit: 400.001, amountResidual: 400.001 }]
    expect(reconciliationSelection(projectReconciliation(three), ["40", "41"]).request).not.toBeNull()
  })
  it("identifies a short or excess payment by magnitude for receipts and disbursements", () => {
    for (const direction of [1, -1]) {
      const source = reconciliationFixture()
      if (direction < 0) {
        source.moves = source.moves.map((row) => ({ ...row, moveType: "InInvoice" }))
        source.accounts = source.accounts.map((row) => ({ ...row, internalType: "Payable" }))
        source.moveLines = source.moveLines.map((row) => ({ ...row, debit: 0, credit: row.debit, balance: -Number(row.balance), amountResidual: -Number(row.amountResidual) }))
      }
      for (const [bankAmount, issue] of [[999.99, "short_payment"], [1000.01, "excess_payment"]] as const) {
        source.bankLines = [{ ...source.line!, amount: bankAmount * direction }]
        expect(reconciliationSelection(projectReconciliation(source), ["40", "41"])).toMatchObject({ issue, request: null })
      }
    }
  })
  it("exposes FX references only from current scoped records and keeps them out of exact settlement", () => {
    const source = reconciliationFixture()
    source.currencies = [...source.currencies, { id: 8n, code: "USD", decimalPlaces: 2, roundingFactor: 0.01 }]
    source.bankLines = [{ ...source.line!, foreignCurrencyId: 8n }]
    expect(projectReconciliation(source)).toMatchObject({ status: "blocked", currencyException: { context: { statementId: "2", lineId: "10", companyId: "4" }, foreignCurrencies: ["USD"] } })
    expect(projectReconciliation({ ...source, companyId: 9n })).not.toHaveProperty("currencyException")
    expect(projectReconciliation({ ...source, state: { status: "denied" } })).not.toHaveProperty("currencyException")
    expect(projectReconciliation({ ...source, bankLines: [{ ...source.bankLines[0]!, paymentIds: [88n] }] })).not.toHaveProperty("currencyException")
    source.bankLines = [source.line!]
    source.moveLines = [source.moveLines[0]!, { ...source.moveLines[1]!, id: 42n, moveId: 20n, currencyId: 8n }, { ...source.moveLines[1]!, currencyId: 8n, companyId: 9n }]
    const projection = projectReconciliation(source)
    expect(projection).toMatchObject({ status: "ready", candidates: [{ id: "40" }], foreignItems: [{ id: "42", moveId: "20" }] })
    expect(reconciliationSelection(projection, ["40"])).toMatchObject({ issue: "foreign_document", request: null })
    expect(reconciliationSelection(projection, ["42"])).toMatchObject({ issue: "foreign_document", request: null })
  })
  it("preserves exact u64 IDs and rejects lossy or invalid identifiers", () => {
    expect(reconciliationId("18446744073709551615")).toBe("18446744073709551615")
    for (const id of [Number.MAX_SAFE_INTEGER + 1, "18446744073709551616", "01", "0", "-1", "1.5", null]) expect(reconciliationId(id)).toBeNull()
  })
})

describe("settlement selection boundaries", () => {
  it("requires one partner and every open line of each selected invoice", () => {
    const mixed = reconciliationFixture()
    mixed.moves = mixed.moves.map((row, index) => ({ ...row, partnerId: BigInt(50 + index) }))
    mixed.moveLines = mixed.moveLines.map((row, index) => ({ ...row, partnerId: BigInt(50 + index) }))
    expect(reconciliationSelection(projectReconciliation(mixed), ["40", "41"])).toMatchObject({ issue: "mixed_partners", request: null })
    const split = reconciliationFixture()
    split.moveLines = [...split.moveLines, { ...split.moveLines[0]!, id: 42n, balance: 100, debit: 100, amountResidual: 100 }]
    expect(reconciliationSelection(projectReconciliation(split), ["40", "41"])).toMatchObject({ issue: "incomplete_document", request: null })
    const accounts = reconciliationFixture()
    accounts.accounts = [...accounts.accounts, { ...accounts.accounts[0]!, id: 31n }]
    accounts.moveLines = [accounts.moveLines[0]!, { ...accounts.moveLines[1]!, accountId: 31n }]
    expect(reconciliationSelection(projectReconciliation(accounts), ["40", "41"])).toMatchObject({ issue: "mixed_accounts", request: null })
  })
  it("preserves a last-cent residual after earlier binary subtraction", () => {
    const source = reconciliationFixture()
    source.bankLines = [{ ...source.line!, amount: 0.01 }]
    source.moveLines = [{ ...source.moveLines[0]!, debit: 100, balance: 100, amountResidual: 100 - 99.99 }]
    expect(reconciliationSelection(projectReconciliation(source), ["40"])).toMatchObject({ difference: 0, request: { amountResidual: 0 } })
  })
  it("excludes refunds, journal entries, missing partners and wrong account roles", () => {
    for (const moveType of ["OutRefund", "InRefund", "Entry", "InInvoice", undefined]) {
      const source = reconciliationFixture()
      source.moves = source.moves.map((row) => ({ ...row, moveType }))
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    }
    for (const patch of [{ partnerId: undefined }, { partnerId: 99n }]) {
      const source = reconciliationFixture()
      source.moveLines = source.moveLines.map((row) => ({ ...row, ...patch }))
      expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
    }
    const source = reconciliationFixture()
    source.accounts = source.accounts.map((row) => ({ ...row, internalType: "Liquidity" }))
    expect(projectReconciliation(source)).toMatchObject({ status: "ready", candidates: [] })
  })
})

describe("FIN-01 explicit per-invoice partial/overpayment settlement and exception queue", () => {
  it("supports partial settlement of 60 against 100 leaving 40 open, followed by 40 closing the invoice", () => {
    const source = reconciliationFixture()
    source.bankLines = [{ ...source.line!, amount: 60 }]
    source.moveLines = [{ ...source.moveLines[0]!, debit: 100, balance: 100, amountResidual: 100 }]
    source.moves = [source.moves[0]!]

    const p1 = projectReconciliation(source)
    const eval1 = evaluateExplicitReconciliationPlan(p1, [{ lineId: "40", appliedAmount: 60 }], 0)
    expect(eval1.ok).toBe(true)
    if (!eval1.ok) return
    expect(eval1.plan.mode).toBe("partial_settlement")
    expect(eval1.plan.totalApplied).toBe(60)
    expect(eval1.plan.unappliedAmount).toBe(0)
    expect(eval1.plan.lines[0]).toMatchObject({ moveLineId: "40", appliedAmount: 60, residualBefore: 100, residualAfter: 40 })
    expect(eval1.plan.request.amountResidual).toBe(0)

    // Subsequent bank receipt of 40 settles the remaining 40 residual cleanly
    const step2 = reconciliationFixture()
    step2.bankLines = [{ ...step2.line!, id: 11n, amount: 40 }]
    step2.line = step2.bankLines[0]!
    step2.moveLines = [{ ...step2.moveLines[0]!, debit: 100, balance: 100, amountResidual: 40 }]
    step2.moves = [step2.moves[0]!]
    const p2 = projectReconciliation(step2)
    expect(reconciliationSelection(p2, ["40"]).request).toMatchObject({ moveLineIds: ["40"], amountResidual: 0 })
  })

  it("supports overpayment of 110 against 100 leaving 10 identifiable and unapplied", () => {
    const source = reconciliationFixture()
    source.bankLines = [{ ...source.line!, amount: 110 }]
    source.moveLines = [{ ...source.moveLines[0]!, debit: 100, balance: 100, amountResidual: 100 }]
    source.moves = [source.moves[0]!]

    const projection = projectReconciliation(source)
    const evaluated = evaluateExplicitReconciliationPlan(projection, [{ lineId: "40", appliedAmount: 100 }], 10)
    expect(evaluated.ok).toBe(true)
    if (!evaluated.ok) return
    expect(evaluated.plan.mode).toBe("overpayment_with_unapplied")
    expect(evaluated.plan.totalApplied).toBe(100)
    expect(evaluated.plan.unappliedAmount).toBe(10)
    expect(evaluated.plan.request.amountResidual).toBe(10)
    expect(evaluated.plan.metadataPayload.bankSettlementPlan).toEqual({
      allocations: [{ moveLineId: 40, invoiceId: 20, appliedAmount: 100 }],
      unappliedAmount: 10,
    })

    // Cannot leave unapplied credit while invoice balance remains open
    const invalid = evaluateExplicitReconciliationPlan(projection, [{ lineId: "40", appliedAmount: 90 }], 20)
    expect(invalid).toMatchObject({ ok: false, issue: "unapplied_with_open_invoice" })
  })

  it("classifies statement lines into short, excess, unmatched, and conflicting exception queue categories", () => {
    const source = reconciliationFixture()
    source.moves = [source.moves[0]!]
    source.moveLines = [{ ...source.moveLines[0]!, debit: 100, balance: 100, amountResidual: 100 }]
    source.suggestions = []
    source.bankLines = [
      // Short: 60 against 100 open
      { ...source.line!, id: 101n, amount: 60, transactionType: "Short receipt" },
      // Excess (unreconciled): 110 against 100 open
      { ...source.line!, id: 102n, amount: 110, transactionType: "Overpayment receipt" },
      // Excess (settled with 10 unapplied residual)
      { ...source.line!, id: 103n, amount: 110, amountResidual: 10, isReconciled: true, transactionType: "Settled overpayment" },
      // Unmatched: outbound disbursement with no payable candidates
      { ...source.line!, id: 104n, amount: -50, transactionType: "Unmatched wire" },
      // Conflicting: foreign currency line
      { ...source.line!, id: 105n, amount: 100, foreignCurrencyId: 8n, transactionType: "FX transfer" },
      // Exact match: should NOT appear in the exception queue
      { ...source.line!, id: 106n, amount: 100, transactionType: "Exact match" },
    ]
    source.currencies = [...source.currencies, { id: 8n, code: "USD", decimalPlaces: 2, roundingFactor: 0.01 }]

    const queue = projectBankExceptionQueue(source)
    const byId = new Map(queue.map((item) => [item.lineId, item]))
    expect(byId.get("101")).toMatchObject({ category: "short", bankAmount: 60 })
    expect(byId.get("102")).toMatchObject({ category: "excess", bankAmount: 110, unappliedAmount: 10 })
    expect(byId.get("103")).toMatchObject({ category: "excess", unappliedAmount: 10 })
    expect(byId.get("104")).toMatchObject({ category: "unmatched" })
    expect(byId.get("105")).toMatchObject({ category: "conflicting" })
    expect(byId.has("106")).toBe(false)
  })
})
