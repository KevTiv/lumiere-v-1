import assert from "node:assert/strict"
import test from "node:test"

import {
  commaSeparatedList,
  finiteNumberFromForm,
  formValue,
  optionalTimestampFromForm,
  requiredTimestampFromForm,
  stringArrayFromForm,
  nullableBigIntU64,
  optionalTrimmedString,
  unwrapSome,
} from "./form-coercion"
import { toCreateAiChatSessionParams } from "./ai-create-params"
import { toCreatePosConfigParams, toCreatePosOrderParams } from "./pos-create-params"

test("unwrapSome only unwraps an Option::Some wire value", () => {
  assert.equal(unwrapSome({ some: "value" }), "value")

  const other = { some: "value", extra: true }
  assert.equal(unwrapSome(other), other)
  assert.equal(unwrapSome("value"), "value")
})

test("form coercion handles optional strings, IDs, and alternate field names", () => {
  assert.equal(optionalTrimmedString({ some: " hello " }), "hello")
  assert.equal(optionalTrimmedString("   "), undefined)
  assert.equal(nullableBigIntU64({ some: "42" }), 42n)
  assert.equal(nullableBigIntU64("-1"), null)
  assert.equal(formValue({ company_id: 42n }, "companyId", "company_id"), 42n)
  assert.equal(formValue({ companyId: "", company_id: 42n }, "companyId", "company_id"), "")
})

test("formValue prefers the first present alias and preserves falsy values", () => {
  assert.equal(formValue({ id: 1, legacy_id: 2 }, "id", "legacy_id"), 1)
  assert.equal(formValue({ id: null, legacy_id: 2 }, "id", "legacy_id"), 2)
  assert.equal(formValue({ id: undefined, legacy_id: false }, "id", "legacy_id"), false)
  assert.equal(formValue({ id: 0, legacy_id: 2 }, "id", "legacy_id"), 0)
  assert.equal(formValue({}, "id", "legacy_id"), undefined)
})

test("POS required IDs distinguish absent defaults from supplied invalid values", () => {
  const context = {
    pickingTypeId: 11n,
    journalId: 12n,
    currencyId: 13n,
    pricelistId: 14n,
    warehouseId: 15n,
    stockLocationId: 16n,
  }
  const absent = toCreatePosConfigParams({ name: "Till" }, context)
  assert.equal(absent?.pickingTypeId, 11n)
  assert.equal(absent?.moduleConfig.moduleAccount, false)
  assert.equal(toCreatePosConfigParams({ name: "Till", postReceipts: "true" }, context)?.moduleConfig.moduleAccount, false)
  const posted = toCreatePosConfigParams({
    name: "Till", postReceipts: true, cashControl: true, paymentMethodIds: [17n, 18n],
  }, context)
  assert.equal(posted?.moduleConfig.moduleAccount, true)
  assert.equal(posted?.moduleConfig.cashControl, true)
  assert.deepEqual(posted?.paymentMethodIds, [17n, 18n])
  assert.equal(absent?.moduleConfig.moduleAccount, false)
  assert.throws(
    () => toCreatePosConfigParams({ name: "Till", pickingTypeId: "not-an-id" }, context),
    RangeError,
  )
  assert.throws(
    () => toCreatePosConfigParams({ name: "Till", pickingTypeId: {} }, context),
    RangeError,
  )
  assert.throws(
    () => toCreatePosConfigParams({ name: "Till", pickingTypeId: "-1" }, context),
    RangeError,
  )
  assert.throws(
    () => toCreatePosConfigParams({ name: "Till", pickingTypeId: "18446744073709551616" }, context),
    RangeError,
  )
  assert.equal(
    toCreatePosConfigParams({ name: "Till", pickingTypeId: { some: "42" } }, context)?.pickingTypeId,
    42n,
  )
  assert.equal(
    toCreatePosConfigParams({ name: "Till", pickingTypeId: { none: [] } }, context)?.pickingTypeId,
    11n,
  )
})

test("POS form mapping preserves signed returns and rejects a partial cart with invalid quantities", () => {
  const product = { productId: 2n, uomId: 3n, priceUnit: 10 }
  const linked = { ...product, qty: -2, refunded_orderline_id: "9007199254740993" }
  const params = toCreatePosOrderParams({ sessionId: 1n, lines: [linked] })
  assert.equal(params?.lines[0]?.qty, -2)
  assert.equal(params?.lines[0]?.refundedOrderlineId, 9007199254740993n)
  for (const invalid of [{ ...product, qty: -1 }, { ...linked, qty: 1 }, { ...linked, qty: -0.5 }]) {
    assert.equal(toCreatePosOrderParams({ sessionId: 1n, lines: [product, invalid] }), null)
  }
})

test("chat titles accept a scalar or one option and omit malformed text", () => {
  const title = (value: unknown) => toCreateAiChatSessionParams({ sessionKey: "test", title: value })?.title
  assert.equal(title({ some: " ICU " }), "ICU")
  assert.equal(title(" hello "), "hello")
  for (const raw of ["", "  ", null, { none: [] }, { some: { some: "nested" } }, { extra: "field" }, ["title"]]) {
    assert.equal(title(raw), undefined)
  }
  assert.equal(optionalTrimmedString(false), "false")
  assert.equal(optionalTrimmedString(0), "0")
})

test("ordinary forms distinguish missing required dates, optional dates and zero quantities", () => {
  for (const value of ["", null, undefined, "malformed"]) {
    assert.equal(optionalTimestampFromForm(value), undefined)
    assert.equal(requiredTimestampFromForm(value), null)
  }
  assert.equal(requiredTimestampFromForm("1970-01-01T01:00:00.001+01:00")?.microsSinceUnixEpoch, 1000n)
  assert.equal(finiteNumberFromForm("", 7), 0)
  assert.equal(finiteNumberFromForm("NaN", 7), 7)
  assert.deepEqual(commaSeparatedList("East Africa, , West"), ["East Africa", "West"])
  assert.deepEqual(stringArrayFromForm("a, b ;c  d"), ["a", "b", "c", "d"])
  assert.deepEqual(stringArrayFromForm([" a b ", "", 2]), ["a b", "2"])
})
