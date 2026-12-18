import assert from "node:assert/strict"
import { test } from "node:test"
import { scheduleInventory } from "./workflow-schedules-model"
import { makeStep } from "./workflow-design"

const clock = new Date("2026-03-02T08:30:00Z")
const scope = { organizationId: 7n, companyId: 12 }
const empty = { ...scope, versions: [], instances: [], jobs: [], reports: [], now: clock }
const version = {
  ...scope, id: 33, version: 3, name: "Collections review", model: "account_move", statusTag: "Published",
  metadata: JSON.stringify({ automation_v1: {
    schedule: { cron: "0 9 * * 1-5", subject_id: 0 },
    steps: [{ ...makeStep("Task", "review"), role_id: 9 }],
  } }),
}
const stamp = (date: string) => ({ microsSinceUnixEpoch: String(Date.parse(date) * 1000) })

test("published cron times and latest instance are scoped to this version, company and organization", () => {
  const instance = { ...scope, workflowVersionId: 33, correlationId: "cron:33:732", startedAt: stamp("2026-02-27T09:00:00Z"), stateTag: "Completed" }
  const rejected = { ...instance, stateTag: "Failed", startedAt: stamp("2026-03-01T10:00:00Z") }
  const result = scheduleInventory({
    ...empty,
    versions: [version, { ...version, companyId: 11 }, { ...version, organizationId: 9n },
      { ...version, id: 34, statusTag: "Retired" }, { ...version, id: 35, statusTag: "Draft" }],
    instances: [instance, { ...rejected, companyId: 11 }, { ...rejected, organizationId: 11n },
      { ...rejected, workflowVersionId: 22 }, { ...rejected, correlationId: "manual" }],
  })
  assert.equal(result.length, 3)
  assert.equal(result[0]?.version, version)
  assert.match(result[0]!.detail, /Overdue customer invoices/)
  assert.equal(result[0]?.result, "Completed")
  assert.equal(result[0]?.next?.toISOString(), "2026-03-02T09:00:00.000Z")
  assert.ok(result.slice(1).every(row => !row.next && !row.last))
})

test("the workflow forecast uses its local zone across a DST change and defaults legacy schedules to UTC", () => {
  const zoned = { ...version, metadata: { automation_v1: {
    schedule: { cron: "0 9 * * 1-5", subject_id: 0, timezone: "America/New_York" },
    steps: [{ ...makeStep("Task", "review"), role_id: 9 }],
  } } }
  const before = scheduleInventory({ ...empty, versions: [zoned] })
  assert.match(before[0]!.detail, /America\/New_York/)
  assert.equal(before[0]?.next?.toISOString(), "2026-03-02T14:00:00.000Z")
  const monday = scheduleInventory({
    ...empty, now: new Date("2026-03-06T15:00:00Z"), versions: [zoned, { ...version, id: 41 }],
  })
  assert.match(monday[0]!.detail, /UTC/)
  assert.equal(monday[0]?.next?.toISOString(), "2026-03-09T09:00:00.000Z")
  assert.equal(monday[1]?.next?.toISOString(), "2026-03-09T13:00:00.000Z")
})

test("pausing a published schedule suppresses the forecast and preserves controls for its version", () => {
  const paused = { ...version, schedulePaused: true, scheduleRevision: 7 }
  const [row] = scheduleInventory({ ...empty, versions: [paused] })
  assert.equal(row?.status, "Paused")
  assert.equal(row?.next, null)
  assert.equal(row?.version?.scheduleRevision, 7)
  const [resumed] = scheduleInventory({ ...empty, versions: [{ ...paused, schedulePaused: false }] })
  assert.equal(resumed?.status, "Active")
  assert.equal(resumed?.next?.toISOString(), "2026-03-02T09:00:00.000Z")
})

test("only known module links with matching company or explicit organization scope are shown", () => {
  const job = { ...scope, source: "replenishment_run_job", scheduledId: "28", scheduledAt: stamp("2026-03-02T08:45:00Z") }
  const tax = { ...job, source: "tax_deadline_status_job", companyId: null, scheduledAt: { Time: job.scheduledAt } }
  const jobs = [job, tax, { ...job, companyId: 6 }, { ...job, companyId: null }, { ...job, organizationId: 9n },
    { ...tax, companyId: 72 }, { ...tax, organizationId: 47n }, { ...job, source: "unknown_source" }, { truncated: true }]
  const rows = scheduleInventory({ ...empty, jobs, versions: [version] })
  assert.deepEqual(rows.map(row => row.owner), ["Inventory", "Accounting", "Workflows"])
  assert.equal(rows[0]?.href, "/inventory?tab=replenishment")
  assert.equal(rows[1]?.status, "Pending")
  assert.equal(rows[1]?.next?.toISOString(), "2026-03-02T08:45:00.000Z")
})

test("reports are deduplicated and paused reports do not suggest future runs", () => {
  const report = { ...scope, id: 5, name: "Daily balances", frequency: "daily", nextRun: stamp("2026-03-02T09:10:00Z"), isActive: false }
  const rows = scheduleInventory({
    ...empty, reports: [report, { ...report, id: 6, companyId: 777 }],
    ownerReports: {
      schedules: [{ ...report, frequency: "daily", timezone: "UTC", recipientIdentities: [],
        ownerReportKey: "daily_business_summary_v1", hour: 9, minute: 10, lastRun: null, runCount: 1 }],
      runs: [{ id: 77, scheduledReportId: 5, scheduledPeriod: stamp("2026-03-01T09:10:00Z"), status: "completed",
        generatedOwnerReportId: 22, documentId: 30, errorMessage: null, notificationOutcome: null }],
    },
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.href, "/reports?tab=owner-reports")
  assert.equal(rows[0]?.status, "Paused")
  assert.equal(rows[0]?.next, null)
  assert.equal(rows[0]?.result, "completed")
})
