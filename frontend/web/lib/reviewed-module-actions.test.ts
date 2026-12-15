import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { canReview, inspectModuleRecord, moduleActions, readModuleRecord, runModuleStep } from "./reviewed-module-actions"

const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
  scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }

const expected = [
  "complete_activity", "confirm_sales_order", "confirm_purchase_order", "resolve_inventory_exception", "start_picking_batch",
  "update_product", "confirm_manufacturing_order", "start_quality_check", "start_workorder", "confirm_account_asset",
  "submit_leave", "set_project_active", "submit_expense_sheet", "activate_subscription", "activate_pos_config",
  "reopen_ticket", "update_fleet_vehicle_details", "resolve_iot_alert", "approve_proposal", "lock_document",
  "update_calendar_event", "generate_financial_report", "claim_workflow_human_task", "update_form_field", "update_company", "mark_notification_read", "activate_consignment_agreement",
]
function value(key: string) {
  switch (key) {
    case "false": return false
    case "true": return true
    case "empty": return null
    case "timestamp": return { microsSinceUnixEpoch: 123 }
    case "text": return "Earlier name"
    case "input": return "Reviewed name"
    default: return key
  }
}

for (const [index, action] of moduleActions.entries()) {
  test(`${action.label} verifies the exact native effect even after a lost response`, async t => {
    const id = action.resource === "companies" ? 4 : 21
    const row: Record<string, unknown> = {
      id, recipient: scope.actorIdentity, organizationId: 7, ...(action.organizationOnly ? {} : { companyId: 4 }),
      privacy: "public", status: "Submitted", revision: 1, configurationId: 6, fieldId: "title", updatedAt: 123,
      [action.field]: value(action.from),
    }
    const inspect = (fields = {}) => inspectModuleRecord(action, BigInt(id), scope, { ...row, ...fields })
    const reviewed = inspect()
    assert.ok(canReview(action, [action.module], () => true))
    assert.ok(!canReview(action, [], () => true))
    assert.ok(!canReview(action, [action.module], (_, op) => op !== "read"))
    assert.throws(() => inspect({ id: 22 }))
    assert.throws(() => inspect({ organizationId: 8 }))
    if (action.resource !== "companies") assert.throws(() => inspect({ companyId: 5 }))
    if (action.resource === "mail-messages") assert.throws(() => inspect({ recipient: "unknown" }))
    assert.throws(() => inspect({ [action.field]: undefined }))
    let sent = 0
    const requests: string[] = []
    function commit() {
      sent++
      Object.assign(row, { [action.field]: value(action.to), revision: 2, workAssignedToMe: true,
        lockedBy: scope.actorIdentity, awardApprovedBy: scope.actorIdentity, updatedAt: 124 })
      if (action.resource === "activities") row.state = "done"
    }
    registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
    t.after(() => registerLumiereApiClient(null))
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(url))
      const body = JSON.parse(String(init?.body))
      assert.equal(init?.method, "POST")
      assert.ok(!("organizationId" in body))
      if (action.resource === "form-config-fields") assert.equal(body.fieldId, "title")
      else assert.ok(Object.values(body).some(v => String(v) === String(id)))
      commit()
      throw new Error("Response lost")
    })
    async function claim(taskId: number, revision: number) {
      assert.equal(taskId, 21)
      assert.equal(revision, 1)
      commit()
      throw new Error("Response lost")
    }
    const run = (allowed: boolean, fields = {}) => runModuleStep(reviewed, "Reviewed name", () => allowed, claim, async () => inspect(fields))
    await assert.rejects(run(false), /access changed/)
    await assert.rejects(run(true, { revision: 3 }), /access changed/)
    assert.equal(sent, 0)
    await run(true)
    assert.equal(sent, 1)
    if (action.build) {
      assert.equal(requests.length, 1)
      assert.ok(requests[0].endsWith(`/api/operations/erp.${expected[index]}`), requests[0])
    }
    await assert.rejects(run(true), /access changed/)
    assert.equal(sent, 1)
  })
}

test("unrelated records, custom operation builders and unconfirmed effects cannot authorize a command", async t => {
  const action = moduleActions[2]
  const row = { id: 25, organizationId: 7, companyId: 4, state: "Draft" }
  const review = inspectModuleRecord(action, 25n, scope, row)
  assert.throws(() => inspectModuleRecord({ ...action }, 25n, scope, row))
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  let writes = 0
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") { writes++; return new Response("{}") }
    assert.ok(String(url).includes("/authoritative/purchase-orders/25?companyId=4"))
    return Response.json({ data: row })
  })
  const read = () => readModuleRecord(action, 25n, scope)
  await assert.rejects(runModuleStep(review, "", () => true, async () => {}, read), /unconfirmed/)
  assert.equal(writes, 1)
  row.companyId = 5
  await assert.rejects(read())
})
