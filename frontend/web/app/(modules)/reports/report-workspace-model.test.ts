import assert from "node:assert/strict"
import test from "node:test"
import { reportAccountingBasis, reportBasisKey, reportDisplayName, reportPeriod, reportWorkspaceHref, reportCanDownload, reportCanChange, reportStateValue, reportTag, scopedReports, selectedReport, vatReportColumns, vatReportDates } from "./report-workspace-model"

const report = { id: "9007199254740993", organizationId: "7", companyId: "8", state: { tag: "Generated" } }

test("reopening requires one exact report in the selected organization and company", () => {
  const rows = [report, { ...report, id: "9007199254740992" }, { ...report, organizationId: "9" }, { ...report, companyId: "9" }, { id: report.id }]
  const scoped = scopedReports(rows, 7n, 8n)
  assert.equal(scoped.length, 2)
  assert.equal(selectedReport(scoped, report.id), report)
  assert.equal(selectedReport(scoped, "4"), null)
  assert.equal(selectedReport(scoped, "invalid"), null)
  assert.equal(selectedReport([report, report], report.id), null)
  assert.deepEqual(scopedReports(rows, 7n, undefined), [])
})

test("report destinations and return links preserve locked period and list context", () => {
  const query = "tab=reports&source=period-close&company=8&periodId=22&filter=state:generated&search=October"
  const opened = new URL(reportWorkspaceHref(query, report.id), "https://example.test")
  assert.equal(opened.searchParams.get("report"), report.id)
  assert.equal(opened.searchParams.get("source"), "period-close")
  assert.equal(opened.searchParams.get("periodId"), "22")
  assert.equal(opened.searchParams.get("filter"), "state:generated")
  const returned = new URL(reportWorkspaceHref(opened.search), "https://example.test")
  assert.equal(returned.searchParams.has("report"), false)
  assert.equal(returned.searchParams.get("search"), "October")
})

test("state encodings permit downloads again after the first export", () => {
  for (const state of ["generated", { tag: "Generated" }, { exported: [] }, "Exported"]) assert.equal(reportCanDownload({ state }), true)
  for (const state of ["draft", { tag: "Archived" }, null]) assert.equal(reportCanDownload({ state }), false)
  assert.equal(reportTag({ tag: "ProfitAndLoss" }), "profitandloss")
})

test("report periods use the UTC accounting day across timestamp projections", () => {
  const report = {
    date_from: { microsSinceUnixEpoch: "1790812800000000" },
    date_to: "2026-10-31T20:00:00-05:00",
  }
  assert.equal(reportPeriod(report, "en-US"), "Oct 1, 2026 – Nov 1, 2026")
  assert.equal(reportPeriod({ ...report, date_to: "invalid" }, "en-US"), "Oct 1, 2026 – —")
  assert.equal(reportPeriod({ dateTo: "2026-10-31" }, "en-US"), "— – Oct 31, 2026")
  assert.equal(reportPeriod({ dateFrom: "2026-11-01", dateTo: "2026-10-01" }, "en-US"), null)
  assert.equal(reportPeriod({}, "en-US"), null)
})

test("accounting basis recognizes exact tags and leaves missing or unsupported values unavailable", () => {
  for (const targetMove of ["posted", { tag: "Posted" }, { posted: [] }]) {
    assert.equal(reportAccountingBasis({ targetMove }), "posted")
    assert.equal(reportBasisKey({ targetMove }), "reports.workspace.posted")
  }
  assert.equal(reportAccountingBasis({ target_move: { tag: "All" } }), "all")
  assert.equal(reportBasisKey({ target_move: { all: {} } }), "reports.workspace.allEntries")
  for (const targetMove of [null, undefined, "allow", "posted-only", { tag: "Unknown" }]) {
    assert.equal(reportAccountingBasis({ targetMove }), null)
    assert.equal(reportBasisKey({ targetMove }), "reports.workspace.unknown")
  }
})

test("report identity and metadata never expose object coercion or invented identifiers", () => {
  assert.equal(reportDisplayName({ name: { some: "October accounts" } }, "Unavailable"), "October accounts")
  assert.equal(reportDisplayName({ id: "9007199254740993", name: {} }, "Unavailable"), "#9007199254740993")
  assert.equal(reportDisplayName({ name: {}, id: undefined }, "Unavailable"), "Unavailable")
  assert.equal(reportTag({ tag: "PreviousPeriod" }), "previousperiod")
  assert.equal(reportTag({ posted: [], metadata: "unknown" }), "")
})

test("VAT returns show signed refunds, including projected HTTP boxes and zero payable", () => {
  const data = JSON.stringify({
    boxes: {
      box_01_taxable_supplies: -20,
      box_02_vat_due_on_sales: -4.2,
      box_04_vat_deductible: 1.8,
      box_71_vat_payable: 0,
      box_72_vat_refundable: 6,
    },
  })
  assert.equal(reportTag({ vat_return: [] }), "vatreturn")
  assert.equal(reportTag({ tag: "VatReturn" }), "vatreturn")
  assert.deepEqual(vatReportColumns({ some: data }), {
    box01TaxableSupplies: -20,
    box02VatDue: -4.2,
    netVat: -6,
  })
  assert.equal(vatReportColumns("invalid").netVat, null)
  assert.equal(vatReportColumns('{"boxes":{"box_71_vat_payable":3}}').netVat, 3)
})

test("VAT date ranges keep the final microsecond and exact locked period", () => {
  assert.deepEqual(vatReportDates("2026-03-01", "2026-03-31"), {
    dateFrom: "2026-03-01T00:00:00.000000Z",
    dateTo: "2026-03-31T23:59:59.999999Z",
  })
  const locked = { dateFrom: "2026-03-01T13:15:00.000032Z", dateTo: "2026-03-20T14:00:00.000056Z" }
  assert.deepEqual(vatReportDates("2026-03-01", "2026-03-31", locked), locked)
})

test("report filters remain lowercase and unknown states cannot trigger changes or downloads", () => {
  assert.equal(reportStateValue({ Generated: [] }), "generated")
  assert.equal(reportCanChange({ state: "generated" }), true)
  assert.equal(reportCanChange({ state: { tag: "Archived" } }), false)
  for (const state of ["Gen-erated", "Exporté", { exported: [1] }, { tag: "Generated", metadata: [] }, undefined]) {
    assert.equal(reportStateValue(state), "")
    assert.equal(reportCanDownload({ state }), false)
    assert.equal(reportCanChange({ state }), false)
  }
})
