import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { financeSteps } from "./reviewed-finance-steps"
import { operationActions } from "./reviewed-operations"
import { decideReviewedTask, nextModuleActions, eligible, canReview, inspectModuleRecord, moduleActions, readModuleRecord, runModuleStep } from "./reviewed-module-actions"

const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
  scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }

const expected = [
  "complete_activity", "confirm_sales_order", "confirm_purchase_order", "resolve_inventory_exception", "start_picking_batch",
  "update_product", "confirm_manufacturing_order", "start_quality_check", "start_workorder", "confirm_account_asset",
  "submit_leave", "set_project_active", "submit_expense_sheet", "activate_subscription", "activate_pos_config",
  "reopen_ticket", "update_fleet_vehicle_details", "resolve_iot_alert", "approve_proposal", "lock_document",
  "update_calendar_event", "generate_financial_report", "claim_workflow_human_task", "update_form_field", "update_company", "mark_notification_read", "activate_consignment_agreement",
  "update_lead", "convert_lead_to_customer", "lock_sale_order", "unlock_sale_order",
  "send_purchase_order", "confirm_purchase_order", "cancel_purchase_order", "lock_purchase_order", "unlock_purchase_order",
  "complete_picking_batch", "cancel_picking_batch", "start_manufacturing_order", "produce_manufacturing_order",
  "finish_manufacturing_order", "cancel_manufacturing_order", "pass_quality_check", "finish_workorder", "close_account_asset",
  "approve_leave", "refuse_leave", "set_project_active", "approve_expense_sheet", "refuse_expense_sheet",
  "pause_subscription", "resume_subscription", "close_subscription", "deactivate_pos_config", "close_ticket",
  ...Array<string>(7).fill("update_proposal_status"), "unlock_document", "update_calendar_event", "update_calendar_event",
  "export_financial_report", "archive_financial_report", "update_form_field", "update_form_field",
  ...Array<string>(3).fill("update_warehouse_task_status"), ...Array<string>(4).fill("update_device_status"),
  "post_expense_sheet", "create_expense_reimbursement_payment", "update_fleet_vehicle", "update_fleet_vehicle",
  "receive_consignment_stock", "request_pos_session_close", "review_pos_session_close", "review_pos_session_close",
  ...Array<string>(5).fill("update_task_state"), "validate_timesheets", "reject_timesheets", "reopen_timesheets",
  "reset_leave_to_draft", "cancel_approved_leave",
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
  // Each extension has its own command and state-transition tests.
  if (operationActions.includes(action) || financeSteps.includes(action)) continue
  if (action.decision) {
    test(`${action.label} uses the reviewed task and instance revisions`, async () => {
      const row = { organizationId: 7, companyId: 4, id: 21, revision: 3, instanceRevision: 8, workAssignedToMe: true,
        status: "claimed", allowedDecisions: [action.decision!.toLowerCase()] }
      const inspect = (fields = {}) => inspectModuleRecord(action, 21n, scope, { ...row, ...fields })
      const reviewed = inspect()
      const decisions: unknown[] = []
      const run = (allowed: boolean, fields = {}) => decideReviewedTask(reviewed, () => allowed, async (...args) => {
        decisions.push(args)
      }, async () => inspect(fields))
      await assert.rejects(run(false))
      await assert.rejects(run(true, { instanceRevision: 9 }))
      await assert.rejects(run(true, { workAssignedToMe: false }))
      await assert.rejects(run(true, { allowedDecisions: [] }))
      assert.deepEqual(decisions, [])
      await run(true)
      assert.deepEqual(decisions, [[21, 3, 8, action.decision]])
    })
    continue
  }
  test(`${action.label} verifies the exact native effect even after a lost response`, async t => {
    const id = action.resource === "companies" ? 4 : 21
    const row: Record<string, unknown> = {
      id, recipient: scope.actorIdentity, organizationId: 7, ...(action.organizationOnly ? {} : { companyId: 4 }),
      privacy: "public", state: "Draft", status: "Submitted", revision: 1, configurationId: 6, fieldId: "title", updatedAt: 123,
      projectId: 13, unitAmount: 4, date: "2026-03-04", productQty: 5, qtyProduced: 1, lockedBy: scope.actorIdentity, toleranceMin: null, toleranceMax: null, invoiceCount: 1,
      awardApprovedAt: 123, awardApprovedBy: scope.actorIdentity, partnerId: null,
      [action.field]: value(action.from),
    }
    const inputs = Object.fromEntries((action.controls ?? []).map(([name,_,type]) =>
      [name, type === "date" ? "2026-03-04" : type === "text" ? "Count verified" : "10"]))
    const drawer = { requestId: "12345678-1245-1234-1234-123456789012", requestedBy: "cd".repeat(32),
      counted: 10, limit: 0, expected: 9, variance: 1, orderCount: 2, reason: "Count verified", status: "pending" }
    if (action.resource === "pos-sessions") Object.assign(row, {
      userId: action.from === "opened" ? scope.actorIdentity : drawer.requestedBy, orderCount: 2,
      cashRegisterBalanceStart: 9, cashRegisterTotalEntryEncoding: 0,
      metadata: action.from === "opened" ? {} : { drawerClose: drawer },
    })
    if (action.field === "driverId") row.driverId = action.from === "empty" ? null : 8
    if (action.field === "consignedQuantity") Object.assign(row, { state: "active", stockLocation: "5", productId: 7, partnerId: 12, warehouseId: 4, consignedQuantity: 3 })
    if (action.resource === "expense-sheets" && action.from === "posted") Object.assign(row, { accountMoveId: 88, postedMove: true })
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
    function commit(requestId?: string) {
      sent++
      Object.assign(row, { [action.field]: value(action.to), revision: 2, workAssignedToMe: true,
        lockedBy: action.to === "false" ? null : scope.actorIdentity, awardApprovedBy: scope.actorIdentity,
        partnerId: 12, qtyProduced: 5, qualityState: "pass", exportFormat: "pdf", updatedAt: 124 })
      if (action.resource === "activities") row.state = "done"
      if (action.field === "driverId") row.driverId = action.to === "empty" ? null : 10
      if (action.field === "consignedQuantity") row.consignedQuantity = 13
      if (action.resource === "expense-sheets") Object.assign(row, { accountMoveId: 88, postedMove: true,
        reimbursementMoveId: action.to === "done" ? 89 : null, postedReimbursement: action.to === "done" })
      if (action.resource === "pos-sessions") {
        row.cashRegisterBalanceEndReal = action.to === "closed" ? 10 : 0
        row.metadata = { drawerClose: action.from === "opened"
          ? { ...drawer, requestedBy: scope.actorIdentity, status: "closed", expected: 10, variance: 0, requestId }
          : { ...drawer, reviewedBy: scope.actorIdentity, status: action.to === "closed" ? "approved" : "rejected", reviewReason: "Count verified" } }
      }
    }
    registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
    t.after(() => registerLumiereApiClient(null))
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      requests.push(String(url))
      const body = JSON.parse(String(init?.body))
      assert.equal(init?.method, "POST")
      assert.ok(!("organizationId" in body))
      if (action.resource === "form-config-fields") assert.equal(body.fieldId, "title")
      else if (action.resource === "timesheets") assert.deepEqual(body.params.timesheet_ids, [id])
      else if (action.field === "consignedQuantity") assert.equal(body.params.agreement_id, id)
      else assert.ok(Object.values(body).some(v => String(v) === String(id)))
      if (action.field === "driverId") assert.deepEqual(body.params.driver_id, action.to === "assigned" ? {some:{some:10}} : {some:{none:[]}})
      commit(body.requestId)
      throw new Error("Response lost")
    })
    async function claim(taskId: number, revision: number) {
      assert.equal(taskId, 21)
      assert.equal(revision, 1)
      commit()
      throw new Error("Response lost")
    }
    const run = (allowed: boolean, fields = {}) => runModuleStep(reviewed, "Reviewed name", () => allowed, claim, async () => inspect(fields), inputs)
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

test("next steps follow the saved state, actor and module on the same record", () => {
  function next(label: string, fields: Record<string, unknown>, allow = moduleActions) {
    const action = moduleActions.find(a => a.label === label)!
    const current = inspectModuleRecord(action, 21n, scope, {id: 21, organizationId: 7, companyId: 4, ...fields})
    return nextModuleActions(current, allow).map(a => a.label)
  }
  assert.deepEqual(next("Mark purchase quotation sent", { state: "sent" }), ["Confirm sent purchase order", "Cancel purchase order"])
  assert.deepEqual(next("Mark purchase quotation sent", { state: "sent" }, []), [])
  assert.ok(next("Send proposal for review", {status:"review"}).includes("Submit reviewed proposal"))
  assert.ok(!next("Submit reviewed proposal", {status:"submitted",awardApprovedAt:null}).includes("Award approved proposal"))
  assert.ok(next("Approve proposal for award", {status:"submitted",awardApprovedAt:123,awardApprovedBy:scope.actorIdentity}).includes("Award approved proposal"))
  assert.deepEqual(next("Lock document for 5 minutes", {isLocked:true, lockedBy:"someone else"}), [])
  assert.deepEqual(next("Lock document for 5 minutes", {isLocked:true, lockedBy:scope.actorIdentity}), ["Release my document lock"])
  const quality = moduleActions.find(a => a.label === "Pass visual quality check")!
  assert.ok(!eligible(inspectModuleRecord(quality, 21n, scope, { id: 21, organizationId: 7, companyId: 4, status: "in_progress", toleranceMin: 1, toleranceMax: 3 })))
})

test("a second approval needs a real transition after the first leave approval", async t => {
  const action = moduleActions.find(item => item.label === "Approve leave request")!
  const inspect = (state: string) => inspectModuleRecord(action, 21n, scope, { id: 21, companyId: 4, organizationId: 7, state })
  let latest = "confirm"
  const run = () => runModuleStep(inspect(latest), "", () => true, async () => {}, async () => inspect(latest))
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async () => { latest = "validated_one"; return Response.json({}) })
  assert.equal((await run()).value, "validatedone")
  await assert.rejects(run(), /unconfirmed/)
})

test("warehouse work advances from pending to done with a fresh review for each command", async t => {
  const row = { id: 21, companyId: 4, organizationId: 7, state: "pending" }
  const writes: string[] = []
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== "POST") {
      assert.match(String(url), /warehouse-tasks\/21\?companyId=4/)
      return Response.json({ data: row })
    }
    const body = JSON.parse(String(init.body))
    assert.equal(body.taskId, 21)
    assert.equal(body.companyId, 4)
    row.state = body.newStatus
    writes.push(row.state)
    throw new Error("Response lost")
  })
  const actions = moduleActions.filter(action => canReview(action, ["warehouse"], key => key === "warehouse_task"))
  const start = actions.find(action => action.label === "Start warehouse task")!
  const run = async (action: typeof start) => runModuleStep(await readModuleRecord(action, 21n, scope), "", () => true, async () => {})
  const next = nextModuleActions(await run(start), actions)
  assert.deepEqual(writes, ["in_progress"])
  assert.deepEqual(next.map(item => item.label), ["Finish warehouse task", "Cancel warehouse task"])
  const finished = await run(next[0])
  assert.deepEqual(nextModuleActions(finished, actions), [])
  await assert.rejects(run(start))
  assert.deepEqual(writes, ["in_progress", "done"])
})

test("consignment verifies only the reviewed product and vendor in the company's warehouse", async t => {
  const action = moduleActions.find(item => item.field === "consignedQuantity")!
  const row = { companyId: 4, organizationId: 7 }
  const quant = { ...row, id: 1, productId: 31, locationId: 8, ownerId: 12, lotId: null, packageId: null, quantity: 3 }
  const quants = [quant, { ...quant, id: 2, ownerId: 14 }, { ...quant, id: 3, productId: 42 }]
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  let target = 1
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === "POST") {
      quants[target].quantity += 2
      return Response.json({})
    }
    if (String(url).includes("consignment-agreements/21?"))
      return Response.json({ data: { ...row, id: 21, state: "active", productId: 31, warehouseId: 6, partnerId: 12 } })
    if (String(url).includes("warehouses/6?"))
      return Response.json({ data: { ...row, id: 6, active: true, lotStockId: 8 } })
    assert.match(String(url), /stock-locations\/8\?companyId=4&includeRelations=true/)
    return Response.json({ data: { ...row, id: 8 }, relations: { quants } })
  })
  const read = () => readModuleRecord(action, 21n, scope)
  const run = async () => runModuleStep(await read(), "", () => true, async () => {}, read, { quantity: "2", cost: "9" })
  assert.equal((await read()).value, "3")
  await assert.rejects(run(), /unconfirmed/)
  target = 0
  assert.equal((await run()).value, "5")
  quants[1].companyId = 5
  await assert.rejects(read(), /Incomplete stock/)
})

test("expense reimbursement requires two posted journal entries in the same company", async t => {
  const action = moduleActions.find(item => item.label === "Reimburse expense sheet in full")!
  const row = { companyId: 4, organizationId: 7 }
  const expense = { ...row, id: 21, state: "Done", accountMoveId: 61, reimbursementMoveId: 62 }
  const payment = { ...row, id: 62, state: "Draft" }
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    Response.json({ data: String(url).includes("expense-sheets/21?") ? expense :
      String(url).includes("account-moves/61?") ? { ...row, id: 61, state: "Posted" } : payment }))
  const read = () => readModuleRecord(action, 21n, scope)
  await assert.rejects(read(), /not posted/)
  payment.state = "Posted"
  payment.companyId = 5
  await assert.rejects(read(), /workspace/)
  payment.companyId = 4
  const { row: result } = await read()
  assert.equal(action.verify!(result, { accountMoveId: 61 }, {}, scope), true)
  assert.equal(action.verify!(result, { accountMoveId: 63 }, {}, scope), false)
})

test("drawer details must match the company-scoped POS session and register", async t => {
  const action = moduleActions.find(item => item.label === "Submit drawer count")!
  const row = { companyId: 4, organizationId: 7, id: 21, state: "Opened", configId: 5 }
  const session = { id: 21, organizationId: 7, configId: 6, metadata: {}, state: "Opened", userId: scope.actorIdentity }
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL) =>
    Response.json({ data: String(url).endsWith("query/pos-sessions") ? [session] : row }))
  const read = () => readModuleRecord(action, 21n, scope)
  await assert.rejects(read(), /register/)
  session.configId = 5
  assert.ok(eligible(await read()))
  session.userId = "cd".repeat(32)
  assert.ok(!eligible(await read()))
  session.state = "Closed"
  await assert.rejects(read(), /register/)
})

test("saved records expose the next review across modules without fabricating a related record", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["Qualify lead", { state: "qualified", partnerId: null }, "Convert qualified lead to customer"],
    ["Confirm sales order", { state: "Sale", isLocked: false }, "Lock sales order"],
    ["Start picking batch", { state: "in_progress" }, "Complete picking batch"],
    ["Confirm manufacturing order", { state: "Confirmed" }, "Start manufacturing order"],
    ["Start manufacturing order", { state: "Progress", productQty: 4, qtyProduced: 1 }, "Record all remaining production"],
    ["Record all remaining production", { state: "ToClose" }, "Finish manufacturing order"],
    ["Start production work order", { state: "Progress" }, "Finish work order"],
    ["Confirm fixed asset", { state: "Running" }, "Close fixed asset"],
    ["Approve leave request", { state: "Validated" }, "Cancel approved leave"],
    ["Refuse leave request", { state: "Refused" }, "Reset leave request to draft"],
    ["Request project task changes", { state: "ChangesRequested" }, "Resume project task"],
    ["Approve project task", { state: "Approved" }, "Finish approved project task"],
    ["Validate timesheet", { validationStatus: "validated", projectId: 5, unitAmount: 2 }, "Reopen timesheet"],
    ["Submit expense sheet", { state: "Submitted" }, "Approve expense sheet"],
    ["Approve expense sheet", { state: "Approved" }, "Post expense sheet"],
    ["Post expense sheet", { state: "Posted", accountMoveId: 8, postedMove: true }, "Reimburse expense sheet in full"],
    ["Activate subscription", { state: "Active" }, "Pause subscription"],
    ["Pause subscription", { state: "Paused" }, "Resume subscription"],
    ["Resume subscription", { state: "Active", invoiceCount: 1 }, "Close billed subscription"],
    ["Activate consignment agreement", { state: "active", productId: 5, partnerId: 7, warehouseId: 2 }, "Receive vendor-owned stock"],
    ["Record device pairing", { status: "Pairing" }, "Mark device online"],
    ["Generate financial report", { state: "Generated" }, "Register PDF report export"],
    ["Register PDF report export", { state: "Exported" }, "Archive exported report"],
  ]
  for (const [label, fields, target] of cases) {
    const action = moduleActions.find(item => item.label === label)!
    const row = { id: 21, companyId: 4, organizationId: 7, ...fields }
    const reviewed = inspectModuleRecord(action, 21n, scope, row)
    const next = nextModuleActions(reviewed, moduleActions)
    assert.ok(next.some(item => item.label === target), target)
    assert.ok(next.every(item => item.resource === action.resource))
    assert.ok(!nextModuleActions(reviewed, moduleActions.filter(item => item.label !== target)).some(item => item.label === target))
  }
  const convert = moduleActions.find(item => item.label === "Convert qualified lead to customer")!
  assert.ok(!eligible(inspectModuleRecord(convert, 21n, scope, { id: 21, organizationId: 7, state: "qualified" })))
  const lock = moduleActions.find(item => item.label === "Lock purchase order")!
  assert.ok(!eligible(inspectModuleRecord(lock, 21n, scope, {
    id: 21, companyId: 4, organizationId: 7, isLocked: false, state: "Cancelled",
  })))
})
