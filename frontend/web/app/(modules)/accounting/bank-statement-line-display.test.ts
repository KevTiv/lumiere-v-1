import assert from "node:assert/strict"
import test from "node:test"
import {
  bankStatementLineCurrency,
  bankStatementLineDescription,
  bankStatementLineFormattedAmount,
  bankStatementLinePartner,
} from "./bank-statement-line-display"

test("resolves bank statement line description from paymentRef, narration, or transaction details", () => {
  assert.equal(
    bankStatementLineDescription({ paymentRef: "WIRE-2026-09", transactionType: "Credit" }),
    "WIRE-2026-09",
  )
  assert.equal(
    bankStatementLineDescription({ narration: "Monthly SaaS invoice" }),
    "Monthly SaaS invoice",
  )
  assert.equal(
    bankStatementLineDescription({ transactionType: "Customer transfer", accountNumber: "****1234" }),
    "Customer transfer · ****1234",
  )
  assert.equal(bankStatementLineDescription({ transactionType: "SEPA Credit" }), "SEPA Credit")
  assert.equal(bankStatementLineDescription({}), "—")
})

test("resolves partner ID to partner name and never falls back to a raw numeric ID", () => {
  const partnerMap = new Map([["42", "Kigali Retail Ltd"]])
  assert.equal(bankStatementLinePartner({ partnerId: 42n }, partnerMap), "Kigali Retail Ltd")
  assert.equal(bankStatementLinePartner({ partnerId: 99n }, partnerMap), "—")
  assert.equal(bankStatementLinePartner({ partnerId: null }, partnerMap), "—")
})

test("resolves line currency from line, journal, or statement currency and formats money without hardcoded $", () => {
  const currencyMap = new Map([
    ["1", "EUR"],
    ["2", "USD"],
  ])
  const statement = { currencyId: 1n }
  const line = { amount: 1250.5, journalCurrencyId: 1n, currencyId: null, foreignCurrencyId: null }

  const currency = bankStatementLineCurrency(line, statement, currencyMap)
  assert.equal(currency.code, "EUR")
  assert.equal(currency.display, "EUR")

  const formatted = bankStatementLineFormattedAmount(line, statement, currencyMap)
  assert.ok(formatted.includes("EUR"), formatted)
  assert.ok(formatted.includes("1,250.50") || formatted.includes("1250.50"), formatted)
  assert.ok(!formatted.includes("$"), formatted)

  const fxCurrency = bankStatementLineCurrency(
    { ...line, foreignCurrencyId: 2n },
    statement,
    currencyMap,
  )
  assert.equal(fxCurrency.display, "EUR (USD)")
})
