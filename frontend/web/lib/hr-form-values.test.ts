import assert from "node:assert/strict"
import test from "node:test"

import { toCreateContractParams, toCreateEmployeeParams } from "./hr-create-params"
import { toUpdateEmployeeParams } from "./hr-update-params"
import { rowNumber } from "./row-number"

test("HR defaults employment type only on create or when an explicit value is provided", () => {
  for (const employmentType of [undefined, null, ""]) {
    assert.deepEqual(toCreateEmployeeParams({ employmentType }).employmentType, { tag: "FullTime" })
    assert.deepEqual(toUpdateEmployeeParams({ employmentType }), {})
  }
  for (const tag of ["PartTime", "Intern", "Contract", "FullTime"]) {
    assert.deepEqual(toCreateEmployeeParams({ employmentType: tag }).employmentType, { tag })
    assert.deepEqual(toUpdateEmployeeParams({ employmentType: tag }), { employmentType: { tag } })
  }
  assert.deepEqual(toUpdateEmployeeParams({ employmentType: "Other" }), { employmentType: { tag: "FullTime" } })
})

test("contracts validate scalar and lookup currency IDs after unwrapping", () => {
  const form = { employeeId: "7", dateStart: "2026-03-01" }
  const currencyId = "9007199254740993"
  for (const raw of [currencyId, { currencyId }]) {
    assert.equal(toCreateContractParams(form, raw)?.currencyId, 9007199254740993n)
  }
  assert.equal(toCreateContractParams(form, { currencyId: -1 }), null)
})

test("row numbers skip omitted and empty values but keep zero and malformed values", () => {
  for (const a of [undefined, null, ""]) assert.equal(rowNumber({ a, b: "2" }, "a", "b"), 2)
  assert.equal(rowNumber({ a: 0, b: 2 }, "a", "b"), 0)
  assert.equal(rowNumber({}, "a"), 0)
  assert.ok(Number.isNaN(rowNumber({ a: "bad", b: 2 }, "a", "b")))
})
