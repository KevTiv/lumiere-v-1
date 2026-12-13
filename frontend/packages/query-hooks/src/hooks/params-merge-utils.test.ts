import assert from "node:assert/strict"
import test from "node:test"

import { mergeReducerParams } from "./params-merge-utils"

test("reducer defaults survive omitted overrides and allow explicit clearing", () => {
  const defaults = Object.freeze({ qty: 1, code: "x", owner: 2, active: true, location: 3 })
  const result = mergeReducerParams(defaults, {
    qty: 0, code: "", owner: null, active: false, location: undefined, extra: undefined,
  })
  assert.deepEqual(result, { qty: 0, code: "", owner: null, active: false, location: 3 })
})
