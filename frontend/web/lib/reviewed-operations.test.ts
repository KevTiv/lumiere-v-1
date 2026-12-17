import assert from "node:assert/strict"
import test from "node:test"
import { createLumiereApiClient, registerLumiereApiClient } from "@lumiere/api-client"
import { operationActions } from "./reviewed-operations"
import { canReview, eligible, inspectModuleRecord, moduleActions, nextModuleActions, readModuleRecord,
  runModuleStep } from "./reviewed-module-actions"

const scope = { organizationId: 7, companyId: 4, actorIdentity: "ab".repeat(32),
  scope: "finance" as const, view: "eligible" as const, authorizationKey: "snapshot" }
const agent = "bc".repeat(32)
const closed = { microsSinceUnixEpoch: 1_722_222_222_000_000 }
const open = { stageId: 11, isWon: false, isLost: false, dateClosed: null, lostReasonId: null }
const won = { ...open, stageId: 44, isWon: true, dateClosed: closed }
const lost = { ...open, lostReasonId: 8, isLost: true, dateClosed: closed }
const ticket = { state: { tag: "New" }, teamId: 15, stageId: 12, priority: { normal: [] }, userId: null, closedAt: null }
const assigned = { ...ticket, state: { inProgress: [] }, userId: { some: `0x${agent}` } }
const project = { active: true, allowTimesheets: false, allowTimesheetTimer: false }
const enabled = { ...project, allowTimesheets: true }
const timed = { ...enabled, allowTimesheetTimer: true }
const task = { projectId: 10, state: "in_progress", isClosed: false, dateDeadline: null }
const deadline = 1_773_187_200_000_000
const product = { active: true, name: "Rice", displayName: "Rice", price: 5, lstPrice: 5,
  listPrice: 5, publicPrice: 5, saleOk: false, purchaseOk: false }
const doc = { name: "Original", description: null, isLocked: true, lockedBy: { some: `0x${scope.actorIdentity}` },
  lockedUntil: { microsSinceUnixEpoch: Date.now() * 1000 + 300_000_000 }, isDeleted: false,
  folderId: 12, currentVersionId: 30, versionCount: 2 }
const company = { some: 4 }
const deal = { companyId: 4, opportunityId: 21 }
const reopened = { desired_state: { some: { open: [] } } }

type Row = Record<string, unknown>
type Scenario = {
  label: string
  before: Row
  after: Row
  mismatch: Row
  blocked: Row
  op: string
  body: Row
  fields?: Record<string, string>
  invalid?: Record<string, string>
}

const scenarios: Scenario[] = [
  {
    label: "Mark opportunity won", before: open, after: won, mismatch: { stageId: 43 }, blocked: lost,
    fields: { stageId: "44" }, invalid: { stageId: "0" }, op: "update_opportunity",
    body: { ...deal, params: { desired_state: { some: { won: [] } }, stage_id: { some: 44 } } },
  },
  {
    label: "Mark opportunity lost", before: open, after: lost, mismatch: { lostReasonId: 19 }, blocked: won,
    fields: { lostReasonId: "8" }, invalid: { lostReasonId: "5.5" }, op: "update_opportunity",
    body: { ...deal, params: { desired_state: { some: { lost: [] } }, lost_reason_id: { some: { some: 8 } } } },
  },
  {
    label: "Reopen won opportunity", before: won, after: open, mismatch: { dateClosed: closed }, blocked: { isLost: true },
    fields: { stageId: "11" }, invalid: { stageId: "9007199254740993" }, op: "update_opportunity",
    body: { ...deal, params: { ...reopened, stage_id: { some: 11 } } },
  },
  {
    label: "Reopen lost opportunity", before: lost, after: open, mismatch: { lostReasonId: 8 },
    blocked: { lostReasonId: undefined }, op: "update_opportunity", body: { ...deal, params: reopened },
  },
  {
    label: "Assign and start Helpdesk ticket", before: ticket, after: assigned, mismatch: { userId: scope.actorIdentity },
    blocked: { teamId: null }, fields: { agentId: `0x${agent.toUpperCase()}` }, invalid: { agentId: "z".repeat(64) },
    op: "assign_ticket", body: { ticketId: 21, agentId: { __identity__: `0x${agent}` } },
  },
  {
    label: "Escalate Helpdesk ticket to urgent", before: assigned, after: { priority: "Urgent" },
    mismatch: { teamId: 34 }, blocked: { state: "Cancelled" }, op: "update_ticket",
    body: { ticketId: 21, params: { priority: { some: { urgent: [] } } } },
  },
  {
    label: "Restore normal Helpdesk priority", before: { ...assigned, priority: "High" }, after: { priority: "Normal" },
    mismatch: { userId: null }, blocked: { closedAt: closed }, op: "update_ticket",
    body: { ticketId: 21, params: { priority: { some: { normal: [] } } } },
  },
  ...([
    ["Enable project timesheets", project, enabled, "allow_timesheets", true, { allowTimesheetTimer: true }],
    ["Enable project timesheet timer", enabled, timed, "allow_timesheet_timer", true, project],
    ["Disable project timesheet timer", timed, enabled, "allow_timesheet_timer", false, { active: false }],
    ["Disable project timesheets", enabled, project, "allow_timesheets", false, timed],
  ] as const).map(([label, before, after, key, value, blocked]) => ({
    label, before, after, mismatch: { active: false }, blocked, op: "update_project",
    body: { projectId: 21, params: { company_id: company, [key]: { some: value } } },
  })),
  {
    label: "Schedule project task deadline", before: task, after: { dateDeadline: { microsSinceUnixEpoch: deadline } },
    mismatch: { dateDeadline: deadline + 1 }, blocked: { isClosed: true }, fields: { deadline: "2026-03-11" },
    invalid: { deadline: "2026-02-29" }, op: "update_task",
    body: { taskId: 21, params: { company_id: company, date_deadline: { some: { some: { __timestamp_micros_since_unix_epoch__: deadline } } } } },
  },
  ...([
    ["Enable product sales", "saleOk", "sale_ok", true, { active: false }],
    ["Disable product sales", "saleOk", "sale_ok", false, { displayName: "Alternate name" }],
    ["Enable product purchasing", "purchaseOk", "purchase_ok", true, { price: 13 }],
    ["Disable product purchasing", "purchaseOk", "purchase_ok", false, { lstPrice: undefined }],
  ] as const).map(([label, field, key, value, blocked]) => ({
    label, before: { ...product, [field]: !value }, after: { [field]: value },
    mismatch: { [field === "saleOk" ? "purchaseOk" : "saleOk"]: true }, blocked, op: "update_product",
    body: { productId: 21, params: { [key]: { some: value } } },
  })),
  {
    label: "Rename locked document", before: doc, after: { name: "Updated" }, mismatch: { currentVersionId: 31 },
    blocked: { lockedUntil: closed }, op: "update_document", body: { documentId: 21, params: { name: { some: "Updated" } } },
  },
  {
    label: "Update locked document description", before: doc, after: { description: "Updated" }, mismatch: { folderId: 44 },
    blocked: { lockedBy: agent }, op: "update_document", body: { documentId: 21, params: { description: { some: "Updated" } } },
  },
]

test("every registered operation has a distinct lifecycle scenario", () => {
  assert.deepEqual(operationActions.map(action => action.label).sort(), scenarios.map(item => item.label).sort())
  assert.equal(new Set(scenarios.map(item => item.label)).size, scenarios.length)
})

for (const item of scenarios) {
  test(`${item.label} verifies the scoped readback and only writes the reviewed fields`, async t => {
    const action = operationActions.find(candidate => candidate.label === item.label)!
    assert.ok(canReview(action, [action.module], (capability, operation) =>
      capability === action.capability && (operation === "read" || operation === (action.resource === "helpdesk-tickets" ? "update" : "write"))))
    assert.ok(!canReview(action, [], () => true))
    assert.ok(!canReview(action, [action.module], (_, op) => op === "read"))
    const original = { id: 21, organizationId: 7, ...(action.organizationOnly ? {} : { companyId: 4 }), ...item.before }
    const inspect = (fields: Row) => inspectModuleRecord(action, 21n, scope, { ...original, ...fields })
    assert.throws(() => inspect({ organizationId: 8 }))
    assert.throws(() => inspect({ companyId: 10 }))
    assert.ok(!eligible(inspect(item.blocked)))

    registerLumiereApiClient(createLumiereApiClient({ baseUrl: "http://api.test", credentials: "omit" }))
    t.after(() => registerLumiereApiClient(null))
    const writes: unknown[] = []
    let current: Row = original
    let mismatched = false
    t.mock.method(globalThis, "fetch", async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const body = JSON.parse(String(init.body))
        // Optional fields outside the patch must all use the absent encoding.
        if (body.params) for (const [key, value] of Object.entries(body.params)) {
          if (JSON.stringify(value) === '{"none":[]}') delete body.params[key]
        }
        writes.push([String(url), body])
        current = { ...original, ...item.after, ...(mismatched ? item.mismatch : {}) }
        if (!mismatched) throw new Error("Response lost")
        return Response.json({})
      }
      const documents = action.resource === "documents"
      const path = documents ? "/api/query/documents?companyId=4" : `/api/authoritative/${action.resource}/21?companyId=4&includeRelations=false`
      assert.equal(String(url), `http://api.test${path}`)
      return Response.json({ data: documents ? [current] : current })
    })
    const review = await readModuleRecord(action, 21n, scope)
    assert.ok(eligible(review))
    const run = (permit = true, fields = item.fields, text = " Updated ") =>
      runModuleStep(review, text, () => permit, async () => assert.fail(), undefined,
        { ...fields, organizationId: "8", active: "false", companyId: "9" })
    await assert.rejects(run(false), /access changed/)
    if (item.invalid) await assert.rejects(run(true, item.invalid))
    if (action.input) await assert.rejects(run(true, undefined, " "), /new value/)
    current = { ...original, name: "Changed after review" }
    await assert.rejects(run(), /access changed/)
    assert.equal(writes.length, 0)

    current = original
    const result = await run()
    assert.deepEqual(result.row, { ...original, ...item.after })
    assert.deepEqual(writes, [[`http://api.test/api/operations/erp.${item.op}`, item.body]])
    await assert.rejects(run(), /access changed/)
    assert.equal(writes.length, 1)

    current = original
    mismatched = true
    await assert.rejects(run(), /unconfirmed/)
    assert.equal(writes.length, 2)
  })
}

test("only eligible follow-ups are offered on the same record", () => {
  const next = (label: string, row: Row) => {
    const action = moduleActions.find(item => item.label === label)!
    const review = inspectModuleRecord(action, 21n, scope, { id: 21, organizationId: 7, companyId: 4, ...row })
    return nextModuleActions(review, moduleActions).map(item => item.label)
  }
  assert.deepEqual(next("Mark opportunity won", won), ["Reopen won opportunity"])
  assert.deepEqual(next("Mark opportunity lost", lost), ["Reopen lost opportunity"])
  assert.ok(next("Assign and start Helpdesk ticket", assigned).includes("Close Helpdesk ticket"))
  assert.ok(next("Enable project timesheets", enabled).includes("Enable project timesheet timer"))
  assert.ok(!next("Enable project timesheet timer", timed).includes("Disable project timesheets"))
  assert.ok(next("Schedule project task deadline", { ...task, dateDeadline: deadline }).includes("Approve project task"))
  assert.ok(next("Lock document for 5 minutes", doc).includes("Rename locked document"))
  assert.ok(next("Rename locked document", doc).includes("Release my document lock"))
})
