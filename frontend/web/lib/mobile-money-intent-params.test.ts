import assert from "node:assert/strict"
import test from "node:test"
import { toCreatePaymentCollectionIntentParamsFromForm } from "./mobile-money-intent-params"

const form = {
  connectionId: " 7 ",
  partnerId: "12",
  amount: " 250.50 ",
  payerMsisdn: " +250 788 123 456 ",
  payerMessage: "  Invoice 123  ",
  currencyCode: "EUR",
  counterpartyMsisdnHash: "untrusted",
  autoPost: false,
}
const context = { companyId: 2, sourceMoveId: 24 }

test("maps only user-editable fields plus trusted scope to the collection HTTP endpoint", () => {
  assert.deepEqual(toCreatePaymentCollectionIntentParamsFromForm(form, context), {
    ...context,
    connectionId: 7,
    partnerId: 12,
    amount: "250.50",
    payerMsisdn: "+250 788 123 456",
    payerMessage: "Invoice 123",
  })
})

test("rejects missing fields and IDs that cannot be represented safely", () => {
  for (const invalid of ["", "0", "-1", "3.5", "9007199254740993", "Infinity"]) {
    assert.equal(toCreatePaymentCollectionIntentParamsFromForm({ ...form, connectionId: invalid }, context), null)
  }
  assert.equal(toCreatePaymentCollectionIntentParamsFromForm({ ...form, payerMsisdn: " " }, context), null)
})
