import assert from "node:assert/strict"
import test from "node:test"
import {
  dashboardRecordIdInCompany,
  dashboardUsesWidget,
} from "./dashboard-record-scope"

const scope = { organizationId: "7", companyId: "11" }

test("keeps dashboards and insights in the operating company or its organization scope", () => {
  const record = { id: "9007199254740993", organizationId: 7n, companyId: 11n }
  assert.equal(dashboardRecordIdInCompany(record, scope), record.id)
  assert.equal(
    dashboardRecordIdInCompany({ ...record, companyId: null }, scope),
    record.id,
  )
  assert.equal(
    dashboardRecordIdInCompany({ ...record, companyId: 12n }, scope),
    null,
  )
  assert.equal(
    dashboardRecordIdInCompany({ ...record, organizationId: 8n }, scope),
    null,
  )
  assert.equal(
    dashboardRecordIdInCompany({ ...record, companyId: undefined }, scope),
    null,
  )
  assert.equal(
    dashboardRecordIdInCompany({ ...record, company_id: 12n }, scope),
    null,
  )
  assert.equal(
    dashboardRecordIdInCompany({ ...record, id: Number(record.id) }, scope),
    null,
  )
})

test("matches the exact widget reference in current and legacy dashboard rows", () => {
  const widgetId = "9007199254740993"
  assert.equal(
    dashboardUsesWidget({ widgetIds: [9, widgetId] }, widgetId),
    true,
  )
  assert.equal(
    dashboardUsesWidget({ widget_ids: [9007199254740993n] }, widgetId),
    true,
  )
  assert.equal(
    dashboardUsesWidget({ widgetIds: [Number(widgetId)] }, widgetId),
    false,
  )
  assert.equal(dashboardUsesWidget({ widgetIds: widgetId }, widgetId), false)
})
