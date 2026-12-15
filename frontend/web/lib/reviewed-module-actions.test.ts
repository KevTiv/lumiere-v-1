import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { recoverTaskReceipt, submitTaskOnce } from "./reviewed-task-attempt"
import { canChangeWarehouseTask } from "./warehouse-task-transitions"
import { financeSteps } from "./reviewed-finance-steps"
import { operationActions } from "./reviewed-operations"
import { decideReviewedTask, nextModuleActions, eligible, canReview, inspectModuleRecord, moduleActions, readModuleRecord, runModuleStep } from "./reviewed-module-actions"

const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
  scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }

const workflow = {
  organizationId: 7, companyId: 4, id: 21, revision: 3, instanceRevision: 8,
  workModule: "sales", workAssignedToMe: true, directlyEligible: true, workTeamRefs: [],
  claimedBy: scope.actorIdentity, status: "Claimed", workActions: ["approve", "reject", "complete"],
  subjectModel: "sale_order", subjectId: 42, subjectRevisionHash: `sha256:${"a".repeat(64)}`,
  workflowInstanceId: 32, requireCommentOnReject: false,
}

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

function warehouseReview(newStatus: string) {
  const prefix = "reviewed-v1:"
  assert.ok(newStatus.startsWith(prefix))
  return JSON.parse(newStatus.slice(prefix.length))
}

for (const [index, action] of moduleActions.entries()) {
  // Each extension has its own command and state-transition tests.
  if (operationActions.includes(action) || financeSteps.includes(action)) continue
  if (action.decision) {
    test(`${action.label} uses the reviewed task and instance revisions`, async () => {
      assert.ok(canReview(action, ["workflows"], (_, grant) => grant === "read" || grant === action.decision!.toLowerCase()))
      assert.ok(!canReview(action, ["workflows"], (_, grant) => grant === "read" || grant === "write"))
      const inspect = (fields = {}) => inspectModuleRecord(action, 21n, scope, { ...workflow, ...fields })
      const reviewed = inspect()
      const decisions: unknown[] = []
      const run = (allowed: boolean, fields = {}) => decideReviewedTask(reviewed, () => allowed, async (...args) => {
        decisions.push(args)
      }, async () => inspect(fields))
      await assert.rejects(run(false))
      await assert.rejects(run(true, { instanceRevision: 9 }))
      await assert.rejects(run(true, { workAssignedToMe: false }))
      await assert.rejects(run(true, { workActions: [] }))
      for (const change of [
        { revision: 4 }, { workflowInstanceId: 33 }, { subjectId: 41 },
        { subjectRevisionHash: `sha256:${"b".repeat(64)}` }, { status: "Invalidated" }, { status: "Cancelled" },
        { directlyEligible: false, actingForOptions: [{ identityHex: "cd".repeat(32), label: "Delegate", workActions: ["approve"] }] },
        { claimedBy: "cd".repeat(32) }, { claimed_by: "cd".repeat(32) },
      ]) await assert.rejects(run(true, change))
      assert.ok(!eligible(inspect({ claimedBy: "cd".repeat(32) })))
      if (action.decision === "Reject") assert.ok(!eligible(inspect({ requireCommentOnReject: true })))
      for (const invalid of [{ subjectId: "4 2" }, { summary: { subjectId: 43 } }, { subjectRevisionHash: null },
        { instance_revision: 10 }, { organization_id: 8 }, { company_id: 5 }, { revision: "3.0" },
      ]) assert.throws(() => inspect(invalid))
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
    if (action.resource === "warehouse-tasks") Object.assign(row, {
      userId: scope.actorIdentity, pickingId: 31, state: action.from === "inprogress" ? "in_progress" : action.from,
    })
    if (action.resource === "workflow-human-tasks") Object.assign(row, {
      ...workflow, revision: 1, status: "Open", workAssignedToMe: false, claimedBy: null, workActions: ["claim"],
    })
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
    if (action.resource === "inventory-exceptions") Object.assign(row, {
      exceptionType: "short_atp", dedupeKey: "short_atp:12", quantId: 12, summary: "Short ATP", detectedAt: "2026-03-04", resolvedAt: null,
    })
    if (action.resource === "consignment-agreements") Object.assign(row, {
      productId: 7, partnerId: 12, warehouseId: 4, createDate: "2026-03-04", writeDate: "2026-03-04",
    })
    if (action.field === "consignedQuantity") Object.assign(row, { state: "active", stockLocation: "5", consignedQuantity: 3 })
    if (action.resource === "timesheets") Object.assign(row, {
      timesheetInvoiceId: null, isTimerRunning: false, writeDate: "2026-03-04",
    })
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
      if (action.resource === "inventory-exceptions") row.resolvedAt = "2026-03-05"
      if (action.resource === "timesheets" || (action.resource === "consignment-agreements" && action.field === "state"))
        row.writeDate = "2026-03-05"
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
      if (action.resource === "warehouse-tasks") {
        const status = action.to === "inprogress" ? "in_progress" : action.to
        assert.deepEqual(warehouseReview(body.newStatus), {
          organizationId: "7", companyId: "4", taskId: "21", actor: scope.actorIdentity,
          expectedState: row.state, expectedUserId: scope.actorIdentity, expectedPickingId: "31", status,
        })
        commit()
        row.state = status
      } else commit(body.requestId)
      throw new Error("Response lost")
    })
    async function claim(taskId: number, revision: number) {
      assert.equal(taskId, 21)
      assert.equal(revision, 1)
      commit()
      // The workflow hook already reconciles a lost response using actor-specific receipt evidence.
      Object.assign(row, { status: "Claimed", claimedBy: scope.actorIdentity, workActions: ["approve", "reject"] })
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

test("warehouse handoffs require the same operator and transfer at review, dispatch and readback", async () => {
  const action = moduleActions.find(item => item.label === "Start warehouse task")!
  const inspect = (fields = {}) => inspectModuleRecord(action, 21n, scope, {
    id: 21, companyId: 4, organizationId: 7, state: "pending", userId: scope.actorIdentity, pickingId: 31, ...fields,
  })
  const before = inspect()
  assert.ok(eligible(before))
  for (const fields of [{ userId: "cd".repeat(32) }, { userId: undefined }, { userId: "" }, { pickingId: undefined }]) {
    assert.ok(!eligible(inspect(fields)))
  }
  for (const change of [{ userId: "cd".repeat(32) }, { userId: null }, { pickingId: 32 }]) {
    const changed = inspect(change)
    await assert.rejects(runModuleStep(before, "", () => true, async () => {}, async () => changed), /Review it again/)
    assert.equal(action.verify!({ ...changed.row, state: "in_progress" }, before.row, {}, scope), false)
  }
})

test("a concurrent warehouse claim by another operator cannot prove a lost start response", async t => {
  const action = moduleActions.find(item => item.label === "Start warehouse task")!
  const task = { id: 21, companyId: 4, organizationId: 7, state: "pending", userId: null, pickingId: "18446744073709551615" }
  const rival = "cd".repeat(32)
  let writes = 0
  const read = async () => inspectModuleRecord(action, 21n, scope, writes
    ? { ...task, state: "in_progress", userId: rival } : task)
  registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
  t.after(() => registerLumiereApiClient(null))
  t.mock.method(globalThis, "fetch", async (_url: RequestInfo | URL, init?: RequestInit) => {
    const request = warehouseReview(JSON.parse(String(init?.body)).newStatus)
    assert.equal(request.actor, scope.actorIdentity)
    assert.equal(request.expectedUserId, null)
    assert.equal(request.expectedPickingId, task.pickingId)
    writes++
    throw new Error("Response lost")
  })
  const review = await read()
  await assert.rejects(runModuleStep(review, "", () => true, async () => {}, read, { actorIdentity: rival }), /Response lost/)
  await assert.rejects(runModuleStep(review, "", () => true, async () => {}, read), /Review it again/)
  assert.equal(writes, 1)
})

test("finance reviews cannot be reused after a payment handoff is reassigned or invalidated", async () => {
  const action = moduleActions.find(item => item.label === "Approve claimed workflow task")!
  const inspect = (fields = {}) => inspectModuleRecord(action, 21n, scope, {
    ...workflow, workModule: "accounting", subjectModel: "account_payment", ...fields,
  })
  const before = inspect()
  let writes = 0
  for (const change of [{ status: "Invalidated" }, { claimedBy: "cd".repeat(32) }, { workActions: [] },
    { subjectModel: "account_move" }, { workAssignedToMe: false }]) {
    await assert.rejects(decideReviewedTask(before, () => true, async () => { writes++ }, async () => inspect(change)))
  }
  assert.equal(writes, 0)
})

test("warehouse work advances from pending to done with a fresh review for each command", async t => {
  const row = { id: 21, companyId: 4, organizationId: 7, state: "pending", userId: null as string | null, pickingId: null }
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
    const command = warehouseReview(body.newStatus)
    assert.equal(command.expectedUserId, row.userId)
    assert.equal(command.expectedPickingId, null)
    assert.equal(command.expectedState, row.state)
    assert.equal(command.actor, scope.actorIdentity)
    row.state = command.status
    row.userId = command.actor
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

test("Inventory and chat offer only valid one-way warehouse transitions", () => {
  const targets = ["pending", "in_progress", "done", "cancelled", "other", "constructor"]
  const actions = moduleActions.filter(action => action.resource === "warehouse-tasks")
  for (const [state, expected] of [
    ["pending", ["in_progress", "cancelled"]], ["in_progress", ["done", "cancelled"]],
    ["done", []], ["cancelled", []], ["unknown", []],
  ] as const) {
    const row = { organizationId: 7, companyId: 4, id: 21, userId: null, pickingId: null, state }
    assert.deepEqual(targets.filter(target => canChangeWarehouseTask(state, target)), expected)
    const chat = actions.filter(action => eligible(inspectModuleRecord(action, 21n, scope, row)))
    assert.deepEqual(chat.map(action => action.to), expected.map(status => status.replaceAll("_", "")))
  }
})

test("resolving a stock issue requires the same source and a fresh resolution timestamp", () => {
  const action = moduleActions.find(item => item.resource === "inventory-exceptions")!
  for (const [exceptionType, source] of [["short_atp", "quantId"], ["expired_lot", "lotId"], ["open_qc", "qualityCheckId"]]) {
    const row = { id: 21, companyId: 4, organizationId: 7, state: "open", summary: "Issue",
      exceptionType, [source]: 5, dedupeKey: `${exceptionType}:5`, detectedAt: "2026-03-04", resolvedAt: null }
    const canResolve = (fields = {}) => eligible(inspectModuleRecord(action, 21n, scope, { ...row, ...fields }))
    assert.ok(canResolve())
    assert.ok(!canResolve({ [source]: 7 }))
    assert.ok(!canResolve({ detectedAt: undefined }))
    assert.ok(!canResolve({ resolvedAt: "2026-03-05" }))
    const resolved = { ...row, state: "resolved", resolvedAt: "2026-03-05" }
    const verified = (fields = {}) => action.verify!({ ...resolved, ...fields }, row, {}, scope)
    assert.ok(verified())
    assert.ok(!verified({ resolvedAt: null }))
    assert.ok(!verified({ resolvedAt: "2026-03-03" }))
    assert.ok(!verified({ [source]: 6, dedupeKey: `${exceptionType}:6` }))
  }
})

test("reopening a timesheet requires unbilled stopped hours and a newer revision", () => {
  const action = moduleActions.find(item => item.label === "Reopen timesheet")!
  const row = { id: 21, companyId: 4, organizationId: 7, projectId: 7, date: "2026-03-04", unitAmount: 2,
    validationStatus: "validated", timesheetInvoiceId: null, isTimerRunning: false, writeDate: "2026-03-05" }
  const canReopen = (fields = {}) => eligible(inspectModuleRecord(action, 21n, scope, { ...row, ...fields }))
  assert.ok(canReopen())
  assert.ok(canReopen({ validationStatus: "rejected" }))
  for (const fields of [{ timesheetInvoiceId: 2 }, { timesheetInvoiceId: undefined }, { isTimerRunning: true },
    { writeDate: undefined }, { date: undefined }, { validationStatus: "submitted" }]) assert.ok(!canReopen(fields))
  const verified = (fields = {}) => action.verify!({ ...row, writeDate: "2026-03-06", validationStatus: "draft", ...fields }, row, {}, scope)
  assert.ok(verified())
  assert.ok(!verified({ unitAmount: 3 }))
  assert.ok(!verified({ timesheetInvoiceId: 2 }))
  assert.ok(!verified({ writeDate: row.writeDate }))
})

test("activation verifies the draft vendor, product, warehouse and agreement dates", () => {
  const action = moduleActions.find(item => item.label === "Activate consignment agreement")!
  const row = { id: 21, companyId: 4, organizationId: 7, state: "draft", partnerId: 12, productId: 31, warehouseId: 6,
    createDate: "2026-01-01", writeDate: "2026-01-02" }
  const canActivate = (fields = {}) => eligible(inspectModuleRecord(action, 21n, scope, { ...row, ...fields }))
  assert.ok(canActivate())
  assert.ok(!canActivate({ createDate: "2026-01-03" }))
  assert.ok(!canActivate({ partnerId: "1 2" }))
  const activated = (fields = {}) => action.verify!({ ...row, writeDate: "2026-01-03", state: "active", ...fields }, row, {}, scope)
  assert.ok(activated())
  for (const fields of [{ partnerId: 13 }, { productId: 32 }, { warehouseId: 5 }, { writeDate: row.writeDate },
    { createDate: "2026-01-02" }]) assert.ok(!activated(fields))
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
      return Response.json({ data: { ...row, id: 21, state: "active", productId: 31, warehouseId: 6, partnerId: 12,
        createDate: "2026-02-01", writeDate: "2026-02-02" } })
    if (String(url).includes("warehouses/6?"))
      return Response.json({ data: { ...row, id: 6, active: true, lotStockId: 8 } })
    assert.match(String(url), /stock-locations\/8\?companyId=4&includeRelations=true/)
    return Response.json({ data: { ...row, id: 8, active: true }, relations: { quants } })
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
    ["Validate timesheet", { validationStatus: "validated", projectId: 5, unitAmount: 2, date: "2026-03-04",
      isTimerRunning: false, writeDate: "2026-03-04", timesheetInvoiceId: null }, "Reopen timesheet"],
    ["Submit expense sheet", { state: "Submitted" }, "Approve expense sheet"],
    ["Approve expense sheet", { state: "Approved" }, "Post expense sheet"],
    ["Post expense sheet", { state: "Posted", accountMoveId: 8, postedMove: true }, "Reimburse expense sheet in full"],
    ["Activate subscription", { state: "Active" }, "Pause subscription"],
    ["Pause subscription", { state: "Paused" }, "Resume subscription"],
    ["Resume subscription", { state: "Active", invoiceCount: 1 }, "Close billed subscription"],
    ["Activate consignment agreement", { state: "active", productId: 5, partnerId: 7, warehouseId: 2,
      createDate: "2026-02-01", writeDate: "2026-02-02" }, "Receive vendor-owned stock"],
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


test("workflow claims require the exact actor receipt and an unchanged linked record", async () => {
  const action = moduleActions.find(item => item.label === "Claim workflow task")!
  const inspect = (fields = {}) => inspectModuleRecord(action, 21n, scope, { ...workflow, ...fields })
  const before = inspect({ status: "Open", revision: 2, workAssignedToMe: false, claimedBy: null, workActions: ["claim"] })
  for (const change of [{ revision: 4 }, { claimedBy: "cd".repeat(32) }, { instanceRevision: 9 }, { subjectId: 43 },
    { subjectRevisionHash: `sha256:${"c".repeat(64)}` }, { lost: true }]) {
    let calls = 0
    await assert.rejects(runModuleStep(before, "", () => true, async () => {
      calls++
      if ("lost" in change) throw new Error("No matching claim receipt.")
    }, async () => calls ? inspect(change) : before))
    assert.equal(calls, 1)
  }
})

for (const label of ["Claim workflow task", "Approve claimed workflow task"]) {
  test(`${label} checks the original receipt on reconnect without a second dispatch`, async () => {
    const action = moduleActions.find(item => item.label === label)!
    const row = action.decision ? workflow :
      { ...workflow, status: "Open", claimedBy: null, workAssignedToMe: false, workActions: ["claim"] }
    const reviewed = inspectModuleRecord(action, 21n, scope, row)
    const memory = new Map<string, string>()
    const storage = {
      getItem: (key: string) => memory.get(key) ?? null,
      setItem: (key: string, value: string) => memory.set(key, value),
      removeItem: (key: string) => memory.delete(key),
    }
    let allowed = true
    const context = { action, scope, id: 21n, conversationKey: "chat-1", storage, permitted: () => allowed }
    const attempts: string[] = []
    const submit = () => submitTaskOnce(context, reviewed, async proof => {
      attempts.push(proof.attempt.idempotencyKey)
      throw new TypeError("Connection lost after dispatch")
    })
    await Promise.all([assert.rejects(submit(), /unconfirmed/), assert.rejects(submit(), /original receipt/)])
    assert.equal(attempts.length, 1)
    assert.equal(memory.size, 1)
    const unexpected = async () => assert.fail("Wrong conversation or actor must never query this receipt")
    await assert.rejects(recoverTaskReceipt({ ...context, conversationKey: "other" }, unexpected), /original conversation/)
    assert.equal(await recoverTaskReceipt({ ...context, scope: { ...scope, actorIdentity: "cd".repeat(32) } }, unexpected), false)
    assert.equal(await recoverTaskReceipt({ ...context, scope: { ...scope, companyId: 5 } }, unexpected), false)
    allowed = false
    await assert.rejects(recoverTaskReceipt(context, unexpected), /authorized conversation/)
    allowed = true
    await assert.rejects(recoverTaskReceipt(context, async () => ({ effect: null, visible: true })), /unconfirmed/)
    const observed = { effect: { resource: "workflow-human-tasks", id: "21" }, visible: true }
    await assert.rejects(recoverTaskReceipt(context, async () => {
      allowed = false
      return observed
    }), /unconfirmed/)
    assert.equal(memory.size, 1)
    allowed = true
    assert.ok(await recoverTaskReceipt(context, async (current, expected) => {
      assert.equal(current.actorIdentity, scope.actorIdentity)
      assert.equal(expected.commandKind, action.decision ? "decision" : "claim")
      assert.equal(expected.actorIdentityHex, scope.actorIdentity)
      assert.equal(expected.actingForIdentityHex, null)
      assert.equal(expected.taskId, "21")
      assert.equal(expected.idempotencyKey, attempts[0])
      assert.equal(expected.priorRevision, String(workflow.revision))
      assert.equal(expected.reviewedSource?.revisionHash, workflow.subjectRevisionHash)
      return observed
    }))
    assert.equal(await recoverTaskReceipt(context, unexpected), false)
    await assert.rejects(submit(), /original receipt/)
    assert.equal(memory.size, 0)
    assert.equal(attempts.length, 1)
  })
}
