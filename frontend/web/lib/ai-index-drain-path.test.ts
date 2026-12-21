import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { isOperationWrite } from "./ai-index-drain-path"

describe("isOperationWrite", () => {
  it("indexes draft and dashboard commits while leaving receipt checks read-only", () => {
    const draft = "/api/inventory/reviewed-stock-drafts/9/65f9ec6e-1fe1-4fdb-a72a-fa4b0d1cb4fc"
    assert.equal(isOperationWrite("POST", draft), true)
    assert.equal(isOperationWrite("GET", draft), false)
    assert.equal(isOperationWrite("POST", "/api/reports/dashboards/9/8/publish"), true)
  })
  it("matches only POSTs to a single operation or reducer segment", () => {
    assert.equal(isOperationWrite("POST", "/api/operations/erp.update_sale_order"), true)
    assert.equal(isOperationWrite("post", "/api/compat/reducer/update_product"), true)
    assert.equal(isOperationWrite("GET", "/api/operations/erp.update_sale_order"), false)
    assert.equal(isOperationWrite("POST", "/api/operations/a/b"), false)
    assert.equal(isOperationWrite("POST", "/api/ai/context/ingest"), false)
    assert.equal(isOperationWrite("POST", "/api/operations/"), false)
  })
})
