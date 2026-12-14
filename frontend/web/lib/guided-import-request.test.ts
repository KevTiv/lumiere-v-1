import assert from "node:assert/strict"
import test from "node:test"
import { submittedImportLookup, submittedImportRecords, submittedImportTarget } from "./submitted-import-records"
import { csvImportRequestBody, type CsvImportReceipt } from "@lumiere/query-hooks/hooks/csv-import-request"
import { buildGuidedImportCsv, guidedCustomColumns, guidedImportRequest, standardImportMapping } from "./guided-import-request"

test("a product request uses the exact operating company's currency and a tracking id", () => {
  const request=guidedImportRequest({organizationId:7n,companyId:22,entity:"product",csv:"name,sale_price,cost_price\nHistoric product,4800,3000",fileName:"reviewed.csv",companies:[{id:11,currencyId:840},{id:22,currencyId:646}]})
  const body=JSON.parse(csvImportRequestBody(request))
  assert.equal(body.params.companyId,"22")
  assert.equal(body.params.currencyId,"646")
  assert.match(body.requestId,/^[0-9a-f]{32}$/)
  assert.equal(body.fileName,"reviewed.csv")
})

test("unknown product prices cannot pass through an import override or become zero", () => {
  const args={organizationId:7n,companyId:22,entity:"product",fileName:"source.csv",companies:[{id:22,currencyId:646}]}
  for (const csv of ["name\nSausage", "name,sale_price,cost_price\nSausage,4800,", "name,sale_price,cost_price\nSausage,unknown,400", "name,sale_price,cost_price\nSausage,4800,-1"]) {
    assert.throws(()=>guidedImportRequest({...args,csv}),/explicit sale price and cost price/)
  }
  assert.ok(guidedImportRequest({...args,csv:"name,sale_price,cost_price\nBones,0,0"}))
})

test("imports reject missing company/currency and preserve the combined Accounting entry path", () => {
  const args={organizationId:7n,companyId:22,entity:"product",csv:"name\nHistoric product",fileName:"reviewed.csv"}
  assert.throws(()=>guidedImportRequest({...args,companies:[{id:11,currencyId:840}]}),/operating company/)
  assert.throws(()=>guidedImportRequest({...args,companies:[{id:22}]}),/currency/)
  assert.throws(()=>guidedImportRequest({...args,entity:"account_move",companies:[{id:22,currencyId:646}]}),/Accounting/)
  const budget=guidedImportRequest({...args,entity:"budget",companies:[{id:22,currencyId:646}]})
  assert.equal(budget.entity,"crossovered_budget")
})


test("guided mapping produces a reviewed derivative linked to its admitted original workbook", () => {
  const sourceAdmissionId = "d".repeat(32)
  const request = guidedImportRequest({ organizationId: 7n, companyId: 22, entity: "product", csv: "name,sale_price,cost_price\nReviewed name,10,5", fileName: "original.xlsx", sourceAdmissionId, companies: [{ id: 22, currencyId: 646 }] })
  assert.equal(request.sourceAdmissionId, sourceAdmissionId)
  assert.equal(JSON.parse(csvImportRequestBody(request)).sourceAdmissionId, sourceAdmissionId)
})


test("saved native adapters keep exact review IDs through mapping and skip decisions", () => {
  const task = "b".repeat(32)
  const headers = ["name", "_review_item_id", "_review_revision"]
  const rows = [["Coffee", "80", "3"], ["Tea", "81", "2"]]
  const csv = buildGuidedImportCsv(headers, rows, { name: "_review_item_id", _review_item_id: "name", _review_revision: "__skip__" }, new Set([1]), task)
  assert.equal(csv, "_review_item_id,_review_revision\n80,3")
  assert.throws(() => buildGuidedImportCsv(["name"], [["Coffee"]], { name: "name" }, new Set(), task), /row evidence/)
})

test("guided Sales mapping preserves explicitly chosen custom keys and source text", () => {
  const headers = ["Order", "Route to market", "Unmapped notes"]
  const rows = [["S001", " Wholesale, North ", "Retained with the original"], ["S002", "Market", ""]]
  const mapping = { Order: "name", "Route to market": "custom:SalesChannel", "Unmapped notes": "__skip__" }
  assert.deepEqual(guidedCustomColumns(headers, mapping), [{ header: "Route to market", index: 1, key: "custom:SalesChannel" }])
  assert.deepEqual(standardImportMapping(mapping), { Order: "name", "Unmapped notes": "__skip__" })
  assert.equal(buildGuidedImportCsv(headers, rows, mapping, new Set([1])), 'custom:SalesChannel,name\n" Wholesale, North ",S001')
  assert.throws(() => buildGuidedImportCsv(headers, rows, {
    ...mapping, "Unmapped notes": "custom:SalesChannel",
  }, new Set()), /only one source column/)
})

test("submitted row targets use the owning record page or the exact module filter", () => {
  const id = "9007199254740995"
  const expected = {
    manufacturing_order: `/manufacturing/orders/${id}`,
    bom: `/manufacturing?tab=boms&filter=id%3A${id}`,
    workcenter: `/manufacturing?tab=workcenters&filter=id%3A${id}`,
    project: `/projects/${id}`,
    task: `/projects?tab=tasks&filter=id%3A${id}`,
    timesheet: `/projects?tab=timesheets&filter=id%3A${id}`,
    hr_contract: `/hr?tab=contracts&filter=id%3A${id}`,
    hr_leave: `/hr?tab=leaves&filter=id%3A${id}`,
    hr_payslip: `/hr?tab=payslips&filter=id%3A${id}`,
  }
  for (const [entity, href] of Object.entries(expected)) {
    const request = guidedImportRequest({ organizationId: 7n, companyId: 22, entity, csv: "name\nExample", fileName: "guided.csv", companies: [{ id: 22 }] })
    const target = submittedImportTarget({ tableName: request.entity, status: "success", importedRows: 1 })
    assert.equal(target?.href(id), href)
    assert.equal(target?.module, href.split("/")[1].split("?")[0])
  }
})

test("reopening a tracked job requires exact request metadata and matches the current company, job and result", () => {
  const requestId = "a".repeat(32)
  const hash = "b".repeat(64)
  const metadata = JSON.stringify({ company_id: 22, correlation_version: 1, request_id: requestId, sha256: hash })
  const job = { id: "9007199254740995", table_name: "hr_leave", status: "partial", imported_rows: 1, total_rows: 2, error_rows: 1, metadata }
  const receipt: CsvImportReceipt = {
    ok: true, requestId, entity: job.table_name, jobId: job.id, status: "partial",
    totalRows: 2, rowsImported: 1, errorRows: 1, errorsRedacted: true,
    errors: [{ id: "5", jobId: job.id, rowNumber: 2, errorMessage: "Restricted" }],
    recordsCompanyId: "22", records: [{ recordId: "77", rowNumber: 3 }],
  }
  assert.deepEqual(submittedImportLookup(job, 22), { request: { entity: job.table_name, requestId, companyId: "22" }, hash })
  assert.equal(submittedImportLookup(job, 23), null)
  for (const invalid of ["", "{}", "{", metadata.replace(hash, "bad"), metadata.replace(requestId, "bad")]) {
    assert.equal(submittedImportLookup({ ...job, metadata: invalid }, 22), null)
  }
  assert.deepEqual(submittedImportRecords(job, 22, receipt), receipt.records)
  assert.deepEqual(submittedImportRecords(job, 23, receipt), [])
  assert.deepEqual(submittedImportRecords(job, 22, { ...receipt, requestId: "c".repeat(32) }), [])
  assert.deepEqual(submittedImportRecords({ ...job, metadata: metadata.replace("22", "23") }, 22, receipt), [])
  assert.deepEqual(submittedImportRecords(job, 22, { ...receipt, records: undefined }), [])
  for (const change of [{ id: "9" }, { status: "rolled_back" }, { table_name: "hr_payslip" }, { imported_rows: 2 }, { total_rows: 3 }, { error_rows: 2 }]) {
    assert.deepEqual(submittedImportRecords({ ...job, ...change }, 22, receipt), [])
  }
})

test("guided CSV preserves the selected SKU, sale and cost and only removes explicitly skipped rows", () => {
  const headers = ["Retail", "Item", "Purchase", "Article"]
  const mapping = { Retail: "list_price", Item: "name", Purchase: "cost_price", Article: "default_code" }
  const rows = [["10.0500", "Tea, green", "4.20", "0008"], ["11", "Coffee", "6", "0009"]]
  const csv = buildGuidedImportCsv(headers, rows, mapping, new Set([1]), undefined, "product")
  assert.equal(csv, 'cost_price,internal_reference,name,sale_price\n4.20,0008,"Tea, green",10.0500')
  const args = { organizationId: 7n, companyId: 22, entity: "product", fileName: "rows.csv", companies: [{ id: 22, currencyId: 646 }] }
  assert.equal(guidedImportRequest({ ...args, csv }).csvData, csv)
  assert.throws(() => buildGuidedImportCsv(headers, rows, { ...mapping, Item: "code" }, new Set(), undefined, "product"), /one source column/)
  assert.throws(() => guidedImportRequest({ ...args, csv: csv.replace("internal_reference", "default_code"), reviewTaskId: "a".repeat(32) }), /native product/)
  for (const bad of [csv.replace("0008", "hist-8"), csv + "\n6,0008,Second,11"]) {
    assert.throws(() => guidedImportRequest({ ...args, csv: bad }), /SKUs/)
  }
})

test("fresh contacts and vendor aliases carry the selected company in the native CSV", () => {
  const args = { organizationId: 7n, companyId: 22, entity: "contact", fileName: "rows.csv", companies: [{ id: 11 }, { id: 22 }] }
  const csv = 'email,name\na@a.test,"Doe, Jane"'
  const bound = 'email,name,company_id\na@a.test,"Doe, Jane",22'
  assert.equal(guidedImportRequest({ ...args, csv }).csvData, bound)
  assert.equal(guidedImportRequest({ ...args, csv: bound, reviewTaskId: "a".repeat(32) }).csvData, bound)
  assert.throws(() => guidedImportRequest({ ...args, csv, reviewTaskId: "a".repeat(32) }), /selected operating company/)
  for (const company of ["", "11", "022"]) {
    assert.throws(() => guidedImportRequest({ ...args, csv: bound.replace(",22", "," + company) }), /selected operating company/)
  }
})
