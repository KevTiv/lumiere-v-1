import assert from "node:assert/strict"
import test from "node:test"

import {
  buildEsignCallbackMetadataJson,
  calculateNoticeDeadlineDate,
  canActorApproveRevision,
  compareAgreementRevisions,
  evaluateActivationReadiness,
  extractAgreementRows,
  formatMinorCurrency,
  planAmendmentReminderReplacement,
  summarizeAgreementPortfolio,
} from "./agreement-lifecycle-model"
import type {
  AgreementReminderSchedule,
  CommercialAgreement,
} from "./agreement-types"

function sampleAgreement(): CommercialAgreement {
  return {
    agreementId: "agr-2028-msa",
    organizationId: 1,
    companyId: 10,
    documentId: 42,
    title: "Northwind Supply Master Agreement",
    tenantRole: "buyer",
    counterparty: {
      contactId: 501,
      displayName: "Northwind Logistics",
      role: "supplier",
      signatoryName: "Dana Vance",
      signatoryEmail: "dana@northwind.example",
      signatoryCapacity: "VP Operations",
    },
    erpLinks: [
      { kind: "purchase_order", recordId: 9001, reference: "PO-2028-9001" },
      { kind: "subscription", recordId: 302, reference: "SUB-302" },
    ],
    requesterActor: "alice@tenant.example",
    state: "under_review",
    currentRevisionNumber: 2,
    revisions: [
      {
        revisionNumber: 1,
        authorActor: "alice@tenant.example",
        authorCompanyId: 10,
        createdAtMicros: 1_830_297_600_000_000,
        summary: "Initial draft",
        clauses: [
          {
            clauseId: "1.1",
            title: "Payment Terms",
            category: "payment",
            body: "Net 30 days from invoice receipt.",
            material: true,
          },
          {
            clauseId: "8.2",
            title: "Notice of Non-Renewal",
            category: "notice",
            body: "60 days prior written notice before term end.",
            material: true,
          },
        ],
        terms: {
          currency: "USD",
          totalValueMinor: 120_000_00,
          effectiveDate: "2028-01-01",
          termEndDate: "2028-12-31",
          autoRenews: true,
          noticeWindowDays: 60,
          renewalTermMonths: 12,
          governingLaw: "New York",
        },
        contentHash: "1".repeat(64),
        documentVersionId: 1,
        fileChecksum: "a".repeat(64),
      },
      {
        revisionNumber: 2,
        authorActor: "negotiator@tenant.example",
        authorCompanyId: 10,
        createdAtMicros: 1_830_397_600_000_000,
        summary: "Counterparty redline on payment & pricing",
        clauses: [
          {
            clauseId: "1.1",
            title: "Payment Terms",
            category: "payment",
            body: "Net 15 days from invoice receipt.",
            material: true,
          },
          {
            clauseId: "8.2",
            title: "Notice of Non-Renewal",
            category: "notice",
            body: "60 days prior written notice before term end.",
            material: true,
          },
          {
            clauseId: "9.4",
            title: "Surviving Confidentiality",
            category: "confidentiality",
            body: "Confidentiality survives termination for 3 years.",
            material: true,
          },
        ],
        terms: {
          currency: "USD",
          totalValueMinor: 135_000_00,
          effectiveDate: "2028-01-01",
          termEndDate: "2028-12-31",
          autoRenews: true,
          noticeWindowDays: 60,
          renewalTermMonths: 12,
          governingLaw: "New York",
        },
        contentHash: "2".repeat(64),
        documentVersionId: 2,
        fileChecksum: "b".repeat(64),
      },
    ],
    negotiationComments: [],
    requiredSigners: [
      {
        email: "cfo@tenant.example",
        name: "Tenant CFO",
        role: "CFO",
        side: "tenant",
        signed: false,
        signedAtMicros: null,
        signatureReference: null,
      },
      {
        email: "dana@northwind.example",
        name: "Dana Vance",
        role: "VP Operations",
        side: "counterparty",
        signed: false,
        signedAtMicros: null,
        signatureReference: null,
      },
    ],
    approvals: [
      {
        revisionNumber: 1,
        approvalFingerprint: "9".repeat(64),
        requestedBy: "alice@tenant.example",
        approverActor: "counsel@tenant.example",
        approverCompanyId: 10,
        approvedAtMicros: 1_830_300_000_000_000,
        valid: false,
        invalidatedReason: "revision 2 edited",
        invalidatedAtMicros: 1_830_397_600_000_000,
      },
    ],
    activeEsignIntent: null,
    signedCopy: null,
    processedCallbacks: [],
    activeEffectiveVersion: null,
    effectiveVersions: [],
    commitments: [],
    amendments: [],
    termination: null,
    archival: null,
    auditTrail: [],
  }
}

test("compareAgreementRevisions detects clause modifications, additions, and term diffs", () => {
  const agr = sampleAgreement()
  const diff = compareAgreementRevisions(agr.revisions[0], agr.revisions[1])
  assert.equal(diff.fromRevision, 1)
  assert.equal(diff.toRevision, 2)
  assert.equal(diff.hasMaterialChanges, true)
  assert.equal(diff.clauseDiffs.length, 2)
  assert.deepEqual(
    diff.clauseDiffs.map((c) => [c.clauseId, c.kind]),
    [
      ["1.1", "modified"],
      ["9.4", "added"],
    ],
  )
  assert.equal(diff.termDiffs.length, 1)
  assert.equal(diff.termDiffs[0].field, "totalValueMinor")
})

test("canActorApproveRevision blocks requester, revision author, and cross-company actor", () => {
  const agr = sampleAgreement()
  assert.equal(canActorApproveRevision(agr, "alice@tenant.example", 10).allowed, false)
  assert.equal(canActorApproveRevision(agr, "negotiator@tenant.example", 10).allowed, false)
  assert.equal(canActorApproveRevision(agr, "counsel@other.example", 99).allowed, false)
  assert.equal(canActorApproveRevision(agr, "counsel@tenant.example", 10).allowed, true)
})

test("evaluateActivationReadiness fails closed on invalidated approval, hash/rev mismatch, or missing signer", () => {
  const agr = sampleAgreement()
  // Revision 1 approval was invalidated; revision 2 has no valid approval yet.
  const noApproval = evaluateActivationReadiness(agr, {
    approvedRevisionNumber: 2,
    verifiedBaseContentHash: "2".repeat(64),
    signedFileChecksum: "c".repeat(64),
    verifiedSigners: ["cfo@tenant.example", "dana@northwind.example"],
    esignConnectorEnabled: false,
    useManualUpload: true,
  })
  assert.equal(noApproval.canActivate, false)
  assert.ok(noApproval.blockers.some((b) => b.includes("independent approval")))

  // Add valid independent approval for revision 2.
  agr.state = "approved_for_signature"
  agr.approvals.push({
    revisionNumber: 2,
    approvalFingerprint: "8".repeat(64),
    requestedBy: "alice@tenant.example",
    approverActor: "counsel@tenant.example",
    approverCompanyId: 10,
    approvedAtMicros: 1_830_450_000_000_000,
    valid: true,
    invalidatedReason: null,
    invalidatedAtMicros: null,
  })

  // Hash mismatch + missing signer + wrong revision all fail closed.
  const mismatch = evaluateActivationReadiness(agr, {
    approvedRevisionNumber: 1,
    verifiedBaseContentHash: "f".repeat(64),
    signedFileChecksum: "c".repeat(64),
    verifiedSigners: ["cfo@tenant.example"],
    esignConnectorEnabled: false,
    useManualUpload: true,
  })
  assert.equal(mismatch.canActivate, false)
  assert.equal(mismatch.blockers.length, 3)

  // Manual signed-copy upload passes even when e-sign connector is disabled.
  const manualOk = evaluateActivationReadiness(agr, {
    approvedRevisionNumber: 2,
    verifiedBaseContentHash: "2".repeat(64),
    signedFileChecksum: "c".repeat(64),
    verifiedSigners: ["CFO@TENANT.EXAMPLE", "dana@northwind.example"],
    esignConnectorEnabled: false,
    useManualUpload: true,
  })
  assert.equal(manualOk.canActivate, true)
  assert.deepEqual(manualOk.blockers, [])
  assert.equal(manualOk.intakeMode, "manual_upload")
})

test("calculateNoticeDeadlineDate matches 60-day and 90-day reference deadlines", () => {
  assert.equal(calculateNoticeDeadlineDate("2028-12-31", 60), "2028-11-01")
  assert.equal(calculateNoticeDeadlineDate("2028-12-31", 90), "2028-10-02")
  assert.equal(calculateNoticeDeadlineDate("not-a-date", 30), null)
})

test("planAmendmentReminderReplacement replaces future reminders, preserves sent history, and keeps one active decision", () => {
  const schedule: AgreementReminderSchedule = {
    agreementId: "agr-2028-msa",
    organizationId: 1,
    companyId: 10,
    documentId: 42,
    activeEffectiveVersion: 1,
    missedNoticeDeadlineFlagged: false,
    reminders: [
      {
        reminderId: "agr:agr-2028-msa:v1:notice:d30",
        agreementId: "agr-2028-msa",
        organizationId: 1,
        companyId: 10,
        effectiveVersion: 1,
        kind: "notice_lead",
        commitmentId: null,
        survivesTermination: false,
        scheduledForDate: "2028-10-02",
        scheduledForMicros: 1,
        cutoffDate: "2028-11-01",
        daysBeforeCutoff: 30,
        recipientActor: "manager@tenant.example",
        status: "sent",
        supersededByVersion: null,
        supersededAtMicros: null,
        cancelledReason: null,
        cancelledAtMicros: null,
        sentAtMicros: 1,
        activitySummary: "Sent 30d notice reminder",
      },
      {
        reminderId: "agr:agr-2028-msa:v1:notice:d14",
        agreementId: "agr-2028-msa",
        organizationId: 1,
        companyId: 10,
        effectiveVersion: 1,
        kind: "notice_lead",
        commitmentId: null,
        survivesTermination: false,
        scheduledForDate: "2028-10-18",
        scheduledForMicros: 2,
        cutoffDate: "2028-11-01",
        daysBeforeCutoff: 14,
        recipientActor: "manager@tenant.example",
        status: "scheduled",
        supersededByVersion: null,
        supersededAtMicros: null,
        cancelledReason: null,
        cancelledAtMicros: null,
        sentAtMicros: null,
        activitySummary: "Scheduled 14d notice reminder",
      },
    ],
    renewalDecisions: [
      {
        decisionId: "ren:agr-2028-msa:v1",
        agreementId: "agr-2028-msa",
        effectiveVersion: 1,
        termEndDate: "2028-12-31",
        noticeDeadlineDate: "2028-11-01",
        missedNoticeDeadline: false,
        status: "pending",
        ownerActor: "manager@tenant.example",
        decidedBy: null,
        decidedAtMicros: null,
        rationale: null,
        deliveryEvidence: [],
        noticeDeliveryVerified: false,
        supersededByDecisionId: null,
      },
    ],
    evidenceHistory: [],
  }

  // Applying a 90-day notice amendment on 2028-09-01 moves deadline to 2028-10-02.
  const preview = planAmendmentReminderReplacement(
    schedule,
    2,
    {
      currency: "USD",
      totalValueMinor: 135_000_00,
      effectiveDate: "2028-01-01",
      termEndDate: "2028-12-31",
      autoRenews: true,
      noticeWindowDays: 90,
      renewalTermMonths: 12,
      governingLaw: "New York",
    },
    "manager@tenant.example",
    "2028-09-01",
    [30, 14, 0],
  )

  assert.deepEqual(preview.supersededReminderIds, ["agr:agr-2028-msa:v1:notice:d14"])
  assert.deepEqual(preview.preservedSentReminderIds, ["agr:agr-2028-msa:v1:notice:d30"])
  assert.deepEqual(preview.supersededDecisionIds, ["ren:agr-2028-msa:v1"])
  assert.equal(preview.newNoticeDeadlineDate, "2028-10-02")
  assert.equal(preview.missedNoticeDeadline, false)
  assert.deepEqual(
    preview.createdReminders.map((r) => r.scheduledForDate),
    ["2028-09-02", "2028-09-18", "2028-10-02"],
  )
  assert.equal(preview.activeRenewalDecision?.decisionId, "ren:agr-2028-msa:v2")

  // Applying the same 90-day amendment on 2028-10-10 immediately flags the missed Oct 2 deadline.
  const missedPreview = planAmendmentReminderReplacement(
    schedule,
    2,
    {
      currency: "USD",
      totalValueMinor: 135_000_00,
      effectiveDate: "2028-01-01",
      termEndDate: "2028-12-31",
      autoRenews: true,
      noticeWindowDays: 90,
      renewalTermMonths: 12,
      governingLaw: "New York",
    },
    "manager@tenant.example",
    "2028-10-10",
    [30, 14, 0],
  )
  assert.equal(missedPreview.missedNoticeDeadline, true)
  assert.equal(missedPreview.createdReminders.length, 0)
  assert.equal(missedPreview.activeRenewalDecision?.missedNoticeDeadline, true)
})

test("extractAgreementRows, portfolio summary, and e-sign callback metadata encode cleanly", () => {
  const agr = sampleAgreement()
  agr.state = "effective"
  agr.activeEffectiveVersion = 1
  agr.effectiveVersions.push({
    effectiveVersionNumber: 1,
    sourceRevisionNumber: 2,
    amendmentId: null,
    effectiveFrom: "2028-01-01",
    activatedAtMicros: 1_830_500_000_000_000,
    supersededAtMicros: null,
    supersededByVersion: null,
    termsSnapshot: agr.revisions[1].terms,
    clausesSnapshot: agr.revisions[1].clauses,
    signedCopyChecksum: "d".repeat(64),
    immutableFingerprint: "e".repeat(64),
  })

  const rows = extractAgreementRows([
    { id: 1, metadata: null, isDeleted: false },
    { id: 2, metadata: "not json", isDeleted: false },
    { id: 3, metadata: JSON.stringify({ commercialAgreement: agr }), isDeleted: true },
    { id: 42, metadata: JSON.stringify({ commercialAgreement: agr }), isDeleted: false },
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].documentId, "42")
  assert.equal(rows[0].noticeDeadlineDate, "2028-11-01")

  const summary = summarizeAgreementPortfolio(rows, "2028-10-01")
  assert.equal(summary.total, 1)
  assert.equal(summary.effectiveCount, 1)
  assert.equal(summary.upcomingNoticeCount, 1)

  const callbackJson = JSON.parse(
    buildEsignCallbackMetadataJson({
      providerEventId: "evt-1",
      approvedRevisionNumber: 2,
      verifiedBaseContentHash: "2".repeat(64),
      verifiedSigners: ["Dana@Northwind.Example", "cfo@tenant.example"],
    }),
  )
  assert.equal(callbackJson.commercialAgreementCallback.providerEventId, "evt-1")
  assert.deepEqual(callbackJson.commercialAgreementCallback.verifiedSigners, [
    "cfo@tenant.example",
    "dana@northwind.example",
  ])
})

test("agreement totals use currency precision and preserve exact minor units", () => {
  assert.match(formatMinorCurrency(490000, "RWF"), /^RWF\s*490,000$/)
  assert.match(formatMinorCurrency(11125, "KWD"), /^KWD\s*11\.125$/)
  assert.equal(formatMinorCurrency(Number.MAX_SAFE_INTEGER, "USD"), "$90,071,992,547,409.91")
  assert.equal(formatMinorCurrency(0, "USD"), "$0.00")
  assert.equal(formatMinorCurrency(5, ""), "—")
  assert.equal(formatMinorCurrency(5, "ZZZ"), "—")
  assert.equal(formatMinorCurrency(2 ** 53, "USD"), "—")
  const [first] = sampleAgreement().revisions
  const updated = { ...first, terms: { ...first.terms, currency: "RWF" } }
  assert.deepEqual(compareAgreementRevisions(first, updated).termDiffs.map((row) => row.field), ["currency", "totalValueMinor"])
})

test("agreement and source document must both match the selected company and record", () => {
  const agreement = sampleAgreement()
  const scope = { organizationId: 1, companyId: 10 }
  const doc = { id: 42, companyId: 10n, metadata: JSON.stringify({ commercialAgreement: agreement }) }
  assert.equal(extractAgreementRows([doc], scope).length, 1)
  for (const bad of [{ ...doc, id: 32 }, { ...doc, companyId: null }, { ...doc, companyId: 11n }]) {
    assert.equal(extractAgreementRows([bad], scope).length, 0)
  }
  assert.equal(extractAgreementRows([doc], { ...scope, organizationId: 2 }).length, 0)
  assert.equal(extractAgreementRows([{ ...doc, companyId: 11n }], { ...scope, companyId: 11 }).length, 0)
})
