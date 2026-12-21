import assert from "node:assert/strict"
import { test } from "node:test"
import {
  WORKER_ORDER,
  denialReasonLabel,
  formatMicrosUtc,
  normalizeWorkerProvisioningRows,
  statusLabel,
  summarizeWorkerProvisioning,
} from "./worker-provisioning-model"

const ORG_ID = 7n
const COMPANY_ID = 12
const OTHER_COMPANY_ID = 99

test("disabled workers render a complete setup checklist for all four worker kinds when unprovisioned", () => {
  const rows = normalizeWorkerProvisioningRows([], ORG_ID, COMPANY_ID)
  assert.deepEqual(
    rows.map((row) => row.worker),
    [...WORKER_ORDER],
  )
  for (const row of rows) {
    assert.equal(row.status, "disabled")
    assert.equal(row.enabled, false)
    assert.equal(statusLabel(row.status), "Disabled · Setup required")
    assert.ok(row.prerequisites.length >= 4)
    assert.ok(
      row.prerequisites.some(
        (step) => step.key === "company_provisioning" && !step.satisfied,
      ),
    )
  }
  const hr = rows.find((row) => row.worker === "hr_payroll_handoff")
  assert.ok(hr)
  assert.equal(hr.nonStatutoryOnly, true)
  assert.match(hr.scopeNote, /non-statutory/i)

  const summary = summarizeWorkerProvisioning(rows)
  assert.equal(summary.total, 4)
  assert.equal(summary.enabledCount, 0)
  assert.equal(summary.disabledCount, 4)
  assert.equal(summary.blockedCount, 0)
})

test("rows from another company or organization are rejected and fall back to disabled setup state", () => {
  const rows = normalizeWorkerProvisioningRows(
    [
      {
        worker: "owner_reports",
        organizationId: 7,
        companyId: OTHER_COMPANY_ID,
        status: "enabled",
        enabled: true,
        serviceIdentityActive: true,
        actorRolePermitted: true,
      },
      {
        worker: "expense_integration",
        organizationId: 8,
        companyId: COMPANY_ID,
        status: "enabled",
        enabled: true,
      },
      null,
      "malformed-entry",
    ],
    ORG_ID,
    COMPANY_ID,
  )

  assert.equal(rows.length, 4)
  assert.ok(rows.every((row) => row.status === "disabled" && !row.enabled))
  assert.ok(rows.every((row) => row.companyId === COMPANY_ID && row.organizationId === 7))
})

test("enabled, revoked, and denied workers surface deterministic receipts, recovery counts, and denial reasons", () => {
  const stampMicros = Date.parse("2026-12-20T18:30:00Z") * 1000
  const rows = normalizeWorkerProvisioningRows(
    [
      {
        worker: "owner_reports",
        organizationId: 7,
        companyId: COMPANY_ID,
        status: "enabled",
        enabled: true,
        serviceIdentityActive: true,
        actorRolePermitted: true,
        scheduleIntervalSecs: 900,
        lastReceipt: {
          receiptId: "rcpt:1122334455667788",
          jobKey: "schedule:7:12:owner_reports:100:200",
          trigger: "downtime_recovery",
          reference: "sha256:abc123",
          recordedAtMicros: stampMicros,
          recoveredFromDowntime: true,
        },
        recovery: {
          lastCompletedSlotEndMicros: stampMicros,
          pendingCatchupSlots: 0,
          recoveredReceiptCount: 2,
        },
      },
      {
        worker: "hr_payroll_handoff",
        organizationId: 7,
        companyId: COMPANY_ID,
        status: "revoked",
        enabled: false,
        serviceIdentityActive: true,
        actorRolePermitted: false,
        lastDenial: {
          reason: "statutory_operation_forbidden",
          detail: "HR worker refuses statutory filing kind 'stp'",
          trigger: "provider_callback",
          recordedAtMicros: stampMicros,
        },
      },
    ],
    ORG_ID,
    COMPANY_ID,
  )

  const owner = rows.find((row) => row.worker === "owner_reports")
  assert.ok(owner)
  assert.equal(owner.status, "enabled")
  assert.equal(owner.enabled, true)
  assert.equal(owner.lastReceipt?.receiptId, "rcpt:1122334455667788")
  assert.equal(owner.lastReceipt?.recoveredFromDowntime, true)
  assert.equal(owner.recovery.recoveredReceiptCount, 2)
  assert.match(formatMicrosUtc(owner.lastReceipt?.recordedAtMicros ?? null), /2026.*UTC/)

  const hr = rows.find((row) => row.worker === "hr_payroll_handoff")
  assert.ok(hr)
  assert.equal(hr.status, "revoked")
  assert.equal(hr.enabled, false)
  assert.equal(
    denialReasonLabel(hr.lastDenial?.reason ?? ""),
    "Statutory filing blocked (non-statutory journal handoffs only)",
  )

  const summary = summarizeWorkerProvisioning(rows)
  assert.equal(summary.enabledCount, 1)
  assert.equal(summary.blockedCount, 1)
  assert.equal(summary.disabledCount, 2)
  assert.equal(summary.recoveredReceiptCount, 2)
})
