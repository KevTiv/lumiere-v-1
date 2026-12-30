import assert from "node:assert/strict"
import test from "node:test"

import type { MobileMoneyConnectionView } from "@lumiere/query-hooks/hooks/accounting"
import { buildMomoDialCode, dialableWallets, walletsForRegisterMethod } from "./momo-dial-code"

const wallet = (overrides: Partial<MobileMoneyConnectionView> = {}) => ({
  id: 1, displayName: "Shop MoMo", displayNumber: "123456", identifierKind: "merchant_code",
  providerCode: "Mtn", countryCode: "RW", currencyCode: "RWF", isActive: true, mode: "Manual",
  ...overrides,
}) as MobileMoneyConnectionView

test("merchant codes use the MoMoPay menu and escape # for the dialler", () => {
  assert.deepEqual(buildMomoDialCode({ identifierKind: "merchant_code", identifier: "123 456", amount: "25,000" }), {
    ok: true, code: "*182*8*1*123456*25000#", telHref: "tel:*182*8*1*123456*25000%23",
  })
})

test("every stored phone format becomes the local number", () => {
  for (const identifier of ["+250 788 123 456", "250788123456", "0788-123-456", "788123456"]) {
    const result = buildMomoDialCode({ identifierKind: "msisdn", identifier, amount: 500 })
    assert.equal(result.ok && result.code, "*182*1*1*0788123456*500#")
  }
})

test("rejects other networks, malformed targets and injected menu steps", () => {
  for (const identifier of ["0731234567", "46733123450", "0788", "0788123456*1"])
    assert.deepEqual(buildMomoDialCode({ identifierKind: "msisdn", identifier, amount: 500 }), { ok: false, reason: "phone" })
  for (const identifier of ["", "1234", "123456*9", "12345678901"])
    assert.deepEqual(buildMomoDialCode({ identifierKind: "merchant_code", identifier, amount: 500 }), { ok: false, reason: "identifier" })
})

test("never rounds or guesses an amount", () => {
  for (const amount of ["", "0", "-5", "100.50", "1e3", "abc", Number.NaN])
    assert.deepEqual(buildMomoDialCode({ identifierKind: "merchant_code", identifier: "123456", amount }), { ok: false, reason: "amount" })
  const result = buildMomoDialCode({ identifierKind: "merchant_code", identifier: "123456", amount: "100.00" })
  assert.equal(result.ok && result.code, "*182*8*1*123456*100#")
})

test("only active Rwandan franc MTN wallets are dialable, with or without API keys", () => {
  const usable = [wallet(), wallet({ id: 2, mode: "DirectApi", identifierKind: "msisdn", displayNumber: "+250788123456" })]
  assert.deepEqual(dialableWallets([
    ...usable, wallet({ isActive: false }), wallet({ currencyCode: "EUR" }), wallet({ providerCode: "Airtel" }),
    wallet({ countryCode: "UG" }), wallet({ identifierKind: "msisdn", displayNumber: "46733123450" }),
  ]), usable)
})

test("register methods match their own wallet and never another network", () => {
  const wallets = [wallet(), wallet({ id: 2, displayName: "Till 2" })]
  assert.deepEqual(walletsForRegisterMethod(wallets, "till 2").map(({ id }) => id), [2])
  assert.equal(walletsForRegisterMethod(wallets, "Mobile Money").length, 2)
  assert.equal(walletsForRegisterMethod(wallets, "Airtel Mobile Money").length, 0)
  assert.equal(walletsForRegisterMethod(wallets, "Gift card").length, 0)
})
