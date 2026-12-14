import assert from "node:assert/strict"
import { test } from "node:test"
import { createCsvImportRequest, csvImportInvalidatesQuery, csvImportRequestBody, csvImportRequestPath, fetchCsvImportReceipt, lookupCsvImportReceipt, parseCsvImportReceipt } from "./csv-import-request"

const request = createCsvImportRequest(1n, "account_move", "name\nAda\n", "moves.csv", { companyId: 9007199254740993n }, "a".repeat(32))
const receipt = {
  ok: true, entity: "account_move", requestId: request.requestId, jobId: "9007199254740993",
  status: "partial", totalRows: 2, rowsImported: 1, errorRows: 1, errorsRedacted: false,
  errors: [{ id: "9007199254740994", jobId: "9007199254740993", rowNumber: 3, fieldName: null, errorMessage: "Invalid account" }],
}

test("round trips IDs above Number.MAX_SAFE_INTEGER without converting them to numbers", () => {
  assert.equal(JSON.parse(csvImportRequestBody(request)).params.companyId, "9007199254740993")
  assert.equal(parseCsvImportReceipt(receipt, request).jobId, "9007199254740993")
})
test("binds exact lookup to selected company and currency", () => {
  const product = createCsvImportRequest(1n, "product", "x", "x.csv", { companyId: 2n, currencyId: 3n }, "b".repeat(32))
  assert.equal(csvImportRequestPath(product, true), `/api/import/product/requests/${"b".repeat(32)}?companyId=2&currencyId=3`)
})
test("rejects receipts from another submission or entity", () => {
  assert.throws(() => parseCsvImportReceipt({ ...receipt, requestId: "b".repeat(32) }, request))
  assert.throws(() => parseCsvImportReceipt({ ...receipt, entity: "hr_employee" }, request))
})
test("rejects numeric job IDs even if a response would otherwise look valid", () => {
  assert.throws(() => parseCsvImportReceipt({ ...receipt, jobId: 9007199254740993 }, request))
})
test("validates exact accounting record rows and IDs without losing precision", () => {
  const records = [{ rowNumber: 2, recordId: "9007199254740993" }, { rowNumber: 3, recordId: "19" }]
  const success = { ...receipt, status: "success", rowsImported: 2, errorRows: 0, errors: [], records }
  assert.deepEqual(parseCsvImportReceipt(success, request).records, records)
  assert.throws(() => parseCsvImportReceipt({ ...success, records: [records[0], records[0]] }, request))
  assert.throws(() => parseCsvImportReceipt({ ...success, records: [{ rowNumber: 4, recordId: "2" }] }, request))
})
test("reads exact saved Sales rows from a partial import", () => {
  const sales = { ...request, entity: "sale_order" }
  const salesReceipt = { ...receipt, entity: sales.entity, records: [{ recordId: "9007199254740994", rowNumber: 2 }] }
  assert.deepEqual(parseCsvImportReceipt(salesReceipt, sales).records, salesReceipt.records)
  assert.throws(() => parseCsvImportReceipt({ ...salesReceipt, records: [] }, sales))
  assert.throws(() => parseCsvImportReceipt({ ...salesReceipt, status: "failed" }, sales))
})
test("binds a durable accounting receipt lookup to the exact content hash", async () => {
  const hash = "b".repeat(64)
  assert.equal(await lookupCsvImportReceipt(request, async (url) => {
    assert.equal(url, `${csvImportRequestPath(request, true)}&contentSha256=${hash}`)
    return new Response(null, { status: 404 })
  }, hash), null)
  await assert.rejects(lookupCsvImportReceipt(request, async () => new Response(null, { status: 409 }), hash), /409/)
})
test("rejects errors from a different job and invalid counts", () => {
  assert.throws(() => parseCsvImportReceipt({ ...receipt, errors: [{ ...receipt.errors[0], jobId: "2" }] }, request))
  assert.throws(() => parseCsvImportReceipt({ ...receipt, errorRows: -1 }, request))
})
test("accepts all terminal states without treating failed/rolled_back as an uncommitted submission", () => {
  for (const status of ["success", "partial", "failed", "rolled_back"]) {
    assert.equal(parseCsvImportReceipt({ ...receipt, status }, request).status, status)
  }
})
test("retains more than 500 job-scoped row errors", () => {
  const errors = Array.from({ length: 700 }, (_, i) => ({ ...receipt.errors[0], id: String(i + 1), rowNumber: i + 2 }))
  assert.equal(parseCsvImportReceipt({ ...receipt, errors, errorRows: 700 }, request).errors.length, 700)
})
test("retry after response loss sends byte-identical request with the same token", async () => {
  const bodies: string[] = []
  let calls = 0
  const fetcher = async (_path: string, init?: RequestInit) => {
    bodies.push(String(init?.body))
    if (++calls === 1) throw new Error("Response lost")
    return Response.json(receipt)
  }
  await assert.rejects(fetchCsvImportReceipt(request, fetcher), /Response lost/)
  const recovered = await fetchCsvImportReceipt(request, fetcher)
  assert.equal(recovered.requestId, request.requestId)
  assert.equal(bodies[0], bodies[1])
})
test("missing capability rejects and never calls a legacy reducer", async () => {
  let calls = 0
  await assert.rejects(fetchCsvImportReceipt(request, async () => { calls++; return new Response(null, { status: 503 }) }), /contracts must be updated/)
  assert.equal(calls, 1)
})
test("missing exact lookup remains recoverable without selecting any recent job", async () => {
  await assert.rejects(fetchCsvImportReceipt(request, async () => new Response(null, { status: 404 }), true), /not visible yet/)
})
test("invalidates only affected organization accounting keys", () => {
  assert.equal(csvImportInvalidatesQuery(["stdb", "account-moves", "1"], request), true)
  assert.equal(csvImportInvalidatesQuery(["stdb", "account-move-lines", 1], request), true)
  assert.equal(csvImportInvalidatesQuery(["stdb", "account-moves", "2"], request), false)
  assert.equal(csvImportInvalidatesQuery(["stdb", "account-taxes", "1"], request), false)
  assert.equal(csvImportInvalidatesQuery(["documents", "1"], request), false)
  assert.equal(csvImportInvalidatesQuery(["typed-stdb", "account-moves", "1", "company", "9007199254740993"], request), true)
  assert.equal(csvImportInvalidatesQuery(["typed-stdb", "account-moves", "1", "company", 2], request), false)
  assert.equal(csvImportInvalidatesQuery(["typed-stdb", "account-moves", "2"], request), false)
})
test("invalidates company reads in frozen submission context", () => {
  const scoped = { ...request, entity: "purchase_order" }
  assert.equal(csvImportInvalidatesQuery(["purchase-orders", "9007199254740993"], scoped), true)
  assert.equal(csvImportInvalidatesQuery(["purchase-orders", "1"], scoped), false)
})

test("refreshes Sales custom columns only in the company that received the import", () => {
  const sales = createCsvImportRequest(1n, "sale_order", "name\nS001", "orders.csv", { companyId: 2n }, "b".repeat(32))
  assert.equal(csvImportInvalidatesQuery(["sale-orders", "1"], sales), true)
  assert.equal(csvImportInvalidatesQuery(["sale-order-custom-fields", 1, "2", "actor"], sales), true)
  assert.equal(csvImportInvalidatesQuery(["sale-order-custom-fields", 1, "3", "actor"], sales), false)
  assert.equal(csvImportInvalidatesQuery(["sale-order-custom-fields", 5, "2", "actor"], sales), false)
})
test("invalid scopes fail before issuing any request", () => {
  assert.throws(() => createCsvImportRequest(1n, "hr_employee", "x", "x.csv", {}, "a".repeat(32)))
  assert.throws(() => createCsvImportRequest(1n, "product", "x", "x.csv", { currencyId: 9007199254740992 }, "a".repeat(32)))
  assert.throws(() => createCsvImportRequest(1n, "product", "x", "x.csv", { companyId: 0n }, "a".repeat(32)))
})


test("workbook imports bind the server source admission to the exact request body", () => {
  const id = "c".repeat(32)
  const workbook = createCsvImportRequest(1n, "product", "name\nReviewed", "source.XLSX", { companyId: 2n, currencyId: 3n, sourceAdmissionId: id }, "b".repeat(32))
  assert.equal(workbook.sourceAdmissionId, id)
  assert.equal(JSON.parse(csvImportRequestBody(workbook)).sourceAdmissionId, id)
  assert.throws(() => createCsvImportRequest(1n, "product", "name\nReviewed", "source.xlsx", { companyId: 2n, currencyId: 3n }), /inspect its original source/)
  assert.throws(() => createCsvImportRequest(1n, "product", "name\nReviewed", "source.csv", { companyId: 2n, currencyId: 3n, sourceAdmissionId: "client-clean" }), /admission identity/)
  assert.equal(Object.hasOwn(JSON.parse(csvImportRequestBody(request)), "sourceAdmissionId"), false)
})

test("expanded CSV imports opt into precise, company-bound submitted rows on both submit and recovery", () => {
  for (const entity of ["mrp_production", "mrp_bom", "mrp_workcenter", "project_project", "project_task", "project_timesheet", "hr_leave", "hr_contract", "hr_payslip"]) {
    const scoped = { ...request, entity }
    const saved = {
      ...receipt, entity, recordsCompanyId: request.companyId,
      records: [{ rowNumber: 2, recordId: "9007199254740994" }],
    }
    assert.equal(JSON.parse(csvImportRequestBody(scoped)).includeSubmittedRows, true)
    assert.match(csvImportRequestPath(scoped, true), /includeSubmittedRows=true/)
    assert.deepEqual(parseCsvImportReceipt(saved, scoped).records, saved.records)
    assert.equal(parseCsvImportReceipt({ ...receipt, entity }, scoped).records, undefined)
    assert.throws(() => parseCsvImportReceipt({ ...saved, recordsCompanyId: "22" }, scoped))
    assert.throws(() => parseCsvImportReceipt({ ...saved, records: [] }, scoped))
    assert.throws(() => parseCsvImportReceipt({ ...saved, status: "rolled_back" }, scoped))
    assert.throws(() => parseCsvImportReceipt({ ...saved, status: "success" }, scoped))
    assert.deepEqual(parseCsvImportReceipt({ ...saved, status: "success", totalRows: 1, errorRows: 0, errors: [] }, scoped).records, saved.records)
    assert.throws(() => parseCsvImportReceipt({ ...saved, records: [{ rowNumber: 3, recordId: "44" }] }, scoped))
    assert.throws(() => parseCsvImportReceipt({ ...saved, errors: [] }, scoped))
  }
})

test("project imports refresh the organization-scoped lists used by Projects", () => {
  for (const [entity, resource] of [["project_project", "projects"], ["project_task", "tasks"]] as const) {
    const scoped = { ...request, entity }
    assert.equal(csvImportInvalidatesQuery([resource, "1"], scoped), true)
    assert.equal(csvImportInvalidatesQuery([resource, "2"], scoped), false)
    assert.equal(csvImportInvalidatesQuery(["typed-stdb", resource, "1", "company", "2"], scoped), false)
  }
})
