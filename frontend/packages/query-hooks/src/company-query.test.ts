import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { companyScopedQueryKey, companyScopedQueryPath } from "./company-query"

describe("company-query helpers", () => {
  it("appends companyId when positive and leaves org path otherwise", () => {
    assert.equal(companyScopedQueryPath("iot-devices", 7), "/api/query/iot-devices?companyId=7")
    assert.equal(companyScopedQueryPath("documents", 42n), "/api/query/documents?companyId=42")
    assert.equal(companyScopedQueryPath("documents", 0), "/api/query/documents")
    assert.equal(companyScopedQueryPath("documents", null), "/api/query/documents")
    assert.equal(companyScopedQueryPath("documents", undefined), "/api/query/documents")
  })

  it("includes company segment in cache key when positive", () => {
    assert.deepEqual(
      companyScopedQueryKey("iot-devices", 9n, 7),
      ["iot-devices", "9", "company", "7"],
    )
    assert.deepEqual(
      companyScopedQueryKey("hr-labor-cost-snapshots", 9n, 7n),
      ["hr-labor-cost-snapshots", "9", "company", "7"],
    )
    assert.deepEqual(companyScopedQueryKey("iot-devices", 9n, 0), ["iot-devices", "9"])
    assert.deepEqual(companyScopedQueryKey("iot-devices", 9n, null), ["iot-devices", "9"])
  })
})
