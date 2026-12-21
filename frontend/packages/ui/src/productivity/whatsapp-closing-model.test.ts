import assert from "node:assert/strict"
import { test } from "vitest"
import {
  MAX_ATTACHMENT_BYTES,
  MISSING_REPORT_SLOTS,
  MISSING_REPORT_TEMPLATE_BODY,
  appendClosingRevision,
  applyAttachmentReviewDecision,
  buildReviewedFollowUpDrafts,
  canLinkAttachmentToClosing,
  detectMissingStoreReports,
  evaluateAttachmentSafety,
  evaluateReplyEligibility,
  linkDiscrepancyToClosingBoard,
  quarantineUncertainReceipt,
  reconcileQuarantinedReceipt,
  validateStructuredTemplateParams,
  type AttachmentRecord,
  type ExpectedStoreSchedule,
  type ReceivedStoreReport,
  type ReplyPreviewDraft,
} from "./whatsapp-closing-model.ts"

const NOW = 1_780_000_000

const baseAttachment = (overrides: Partial<AttachmentRecord> = {}): AttachmentRecord => ({
  attachmentId: "att-1",
  organizationId: "1",
  companyId: "2",
  sourceMessageId: "wamid.in.1",
  fileName: "till-receipt.png",
  mimeType: "image/png",
  sizeBytes: 2048,
  sha256: "a".repeat(64),
  scanState: "clean",
  reviewStatus: "quarantined",
  quarantineReason: "awaiting_operator_review",
  revision: 1,
  reviewedBy: null,
  audit: [
    {
      revision: 1,
      action: "quarantined",
      actorId: "intake-worker",
      reason: "awaiting_operator_review",
      recordedAtEpoch: NOW,
    },
  ],
  ...overrides,
})

test("acceptance 1: permitted test number and opted-in 24h window allow single reviewed reply while unlisted numbers are blocked", () => {
  const permitted = ["+250788123456"]
  const allowed = evaluateReplyEligibility({
    recipientPhone: "+250788123456",
    permittedRecipients: permitted,
    explicitOptIn: true,
    consentRevoked: false,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 300,
    nowEpoch: NOW,
    requiresSessionWindow: true,
    existingReceiptState: null,
  })
  assert.equal(allowed.allowed, true)
  assert.deepEqual(allowed.reasons, [])

  const unlisted = evaluateReplyEligibility({
    recipientPhone: "+250788999999",
    permittedRecipients: permitted,
    explicitOptIn: true,
    consentRevoked: false,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 300,
    nowEpoch: NOW,
    requiresSessionWindow: true,
    existingReceiptState: null,
  })
  assert.equal(unlisted.allowed, false)
  assert.ok(unlisted.reasons.includes("recipient_not_permitted"))

  const expiredWindow = evaluateReplyEligibility({
    recipientPhone: "+250788123456",
    permittedRecipients: permitted,
    explicitOptIn: true,
    consentRevoked: false,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 86_400,
    nowEpoch: NOW,
    requiresSessionWindow: true,
    existingReceiptState: null,
  })
  assert.equal(expiredWindow.allowed, false)
  assert.ok(expiredWindow.reasons.includes("session_window_closed"))
})

test("acceptance 2: timeout/uncertain delivery quarantines receipt, blocks blind auto-resend, and requires explicit reconciliation", () => {
  const preview: ReplyPreviewDraft = {
    reviewDigest: "b".repeat(64),
    effectKey: "c".repeat(64),
    actorId: "operator-1",
    recipientDigits: "250788123456",
    sourceMessageId: "wamid.in.timeout",
    body: "Please recount till 2",
    createdAtEpoch: NOW,
    expiresAtEpoch: NOW + 600,
  }
  const quarantined = quarantineUncertainReceipt(preview, "http_timeout_12s", NOW + 12)
  assert.equal(quarantined.state, "quarantined_uncertain")
  assert.equal(quarantined.canAutoRetry, false)

  const blocked = evaluateReplyEligibility({
    recipientPhone: "+250788123456",
    permittedRecipients: ["+250788123456"],
    explicitOptIn: true,
    consentRevoked: false,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 60,
    nowEpoch: NOW + 20,
    requiresSessionWindow: true,
    existingReceiptState: quarantined.state,
  })
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.reasons.includes("quarantined_uncertain_receipt_blocks_resend"))

  assert.throws(
    () =>
      reconcileQuarantinedReceipt(quarantined, {
        kind: "confirmed_delivered",
        providerMessageId: "",
        reason: "checked",
      }),
    /Provider message ID/,
  )

  const reconciled = reconcileQuarantinedReceipt(quarantined, {
    kind: "confirmed_delivered",
    providerMessageId: "wamid.confirmed.1",
    reason: "Matched delivery webhook in Meta log",
  })
  assert.equal(reconciled.state, "reconciled_delivered")
  assert.equal(reconciled.providerMessageId, "wamid.confirmed.1")
})

test("acceptance 3 & 4: duplicate replies and revoked consent immediately block sending", () => {
  const dup = evaluateReplyEligibility({
    recipientPhone: "+250788123456",
    permittedRecipients: ["+250788123456"],
    explicitOptIn: true,
    consentRevoked: false,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 60,
    nowEpoch: NOW,
    requiresSessionWindow: true,
    existingReceiptState: "accepted",
  })
  assert.equal(dup.allowed, false)
  assert.ok(dup.reasons.includes("duplicate_reply_already_sent"))

  const revoked = evaluateReplyEligibility({
    recipientPhone: "+250788123456",
    permittedRecipients: ["+250788123456"],
    explicitOptIn: true,
    consentRevoked: true,
    quietHoursAllow: true,
    lastCustomerMessageEpoch: NOW - 60,
    nowEpoch: NOW,
    requiresSessionWindow: true,
    existingReceiptState: null,
  })
  assert.equal(revoked.allowed, false)
  assert.ok(revoked.reasons.includes("consent_revoked_or_missing"))
})

test("acceptance 5: attachment review blocks unreviewed, infected, oversized, or bad-MIME files and passes reviewed attachments", () => {
  const pending = baseAttachment()
  assert.equal(canLinkAttachmentToClosing(pending, "1", "2").cleared, false)

  assert.equal(
    evaluateAttachmentSafety({
      fileName: "../evil.png",
      mimeType: "image/png",
      sizeBytes: 100,
    }).safe,
    false,
  )
  assert.equal(
    evaluateAttachmentSafety({
      fileName: "script.html",
      mimeType: "text/html",
      sizeBytes: 100,
    }).safe,
    false,
  )
  assert.equal(
    evaluateAttachmentSafety({
      fileName: "huge.pdf",
      mimeType: "application/pdf",
      sizeBytes: MAX_ATTACHMENT_BYTES + 1,
    }).safe,
    false,
  )

  const infected = baseAttachment({ scanState: "infected" })
  assert.throws(
    () =>
      applyAttachmentReviewDecision(infected, {
        expectedRevision: 1,
        approve: true,
        actorId: "reviewer-1",
        reason: "try approve",
        nowEpoch: NOW + 1,
      }),
    /clean scan/,
  )

  const approved = applyAttachmentReviewDecision(pending, {
    expectedRevision: 1,
    approve: true,
    actorId: "reviewer-1",
    reason: "Verified till 2 closing slip",
    nowEpoch: NOW + 5,
  })
  assert.equal(approved.reviewStatus, "approved")
  assert.equal(approved.revision, 2)
  assert.equal(approved.audit.length, 2)
  assert.equal(canLinkAttachmentToClosing(approved, "1", "2").cleared, true)
  assert.equal(canLinkAttachmentToClosing(approved, "1", "99").cleared, false)
})

test("acceptance 6: missing-report follow-up and daily closing discrepancy board preserve accountable staff & revision history", () => {
  const schedules: ExpectedStoreSchedule[] = [
    {
      storeId: "store-central",
      storeName: "Store Central",
      tillId: "till-1",
      tillLabel: "Till-1",
      businessDate: "2026-05-14",
      cutoffEpochSeconds: NOW - 3600,
      accountableStaffId: "staff-aline",
      accountableStaffName: "Aline Uwase",
      accountablePhoneE164: "+250788123456",
      whatsappOptedIn: true,
    },
    {
      storeId: "store-north",
      storeName: "Store North",
      tillId: "till-2",
      tillLabel: "Till-2",
      businessDate: "2026-05-14",
      cutoffEpochSeconds: NOW - 1800,
      accountableStaffId: "staff-eric",
      accountableStaffName: "Eric Habimana",
      accountablePhoneE164: "+250788111222",
      whatsappOptedIn: true,
    },
    {
      storeId: "store-south",
      storeName: "Store South",
      tillId: "till-1",
      tillLabel: "Till-1",
      businessDate: "2026-05-14",
      cutoffEpochSeconds: NOW - 900,
      accountableStaffId: "staff-nadia",
      accountableStaffName: "Nadia Mukamana",
      accountablePhoneE164: "+250788333444",
      whatsappOptedIn: false,
    },
  ]

  const received: ReceivedStoreReport[] = [
    {
      reportId: "rep-1",
      sourceChannel: "whatsapp_direct",
      storeId: "store-central",
      tillId: "till-1",
      businessDate: "2026-05-14",
      receivedEpochSeconds: NOW - 4000,
      countedMinor: 485_000,
      currencyCode: "RWF",
      sourceMessageId: "wamid.central.1",
    },
  ]

  const missing = detectMissingStoreReports(
    schedules,
    received,
    ["+250788123456", "+250788111222"],
    NOW,
  )
  assert.equal(missing.length, 2)
  assert.equal(missing[0]!.storeId, "store-north")
  assert.equal(missing[1]!.storeId, "store-south")

  const drafts = buildReviewedFollowUpDrafts(missing)
  assert.equal(drafts.length, 2)
  assert.equal(drafts[0]!.requiresOperatorReview, true)
  assert.equal(drafts[0]!.canDispatchWhatsApp, true)
  assert.match(drafts[0]!.renderedPreview, /Store North \(Till-2\) report for 2026-05-14/)
  assert.equal(drafts[1]!.canDispatchWhatsApp, false)
  assert.equal(drafts[1]!.blockReason, "staff_not_opted_in")

  const unreviewed = baseAttachment()
  assert.throws(
    () =>
      linkDiscrepancyToClosingBoard({
        organizationId: "1",
        companyId: "2",
        actorId: "reviewer-1",
        entryId: "close-1",
        businessDate: "2026-05-14",
        storeId: "store-central",
        storeName: "Store Central",
        tillId: "till-1",
        tillLabel: "Till-1",
        posSessionId: "pos-42",
        sourceChannel: "whatsapp_direct",
        sourceMessageId: "wamid.central.1",
        currencyCode: "RWF",
        expectedMinor: 490_000,
        countedMinor: 485_000,
        materialThresholdMinor: 1_000,
        accountableStaffId: "staff-aline",
        accountableStaffName: "Aline Uwase",
        attachments: [unreviewed],
        reason: "Evening cash shortage",
        nowEpoch: NOW,
      }),
    /blocked/,
  )

  const approved = applyAttachmentReviewDecision(unreviewed, {
    expectedRevision: 1,
    approve: true,
    actorId: "reviewer-1",
    reason: "Slip verified",
    nowEpoch: NOW + 1,
  })
  const linked = linkDiscrepancyToClosingBoard({
    organizationId: "1",
    companyId: "2",
    actorId: "reviewer-1",
    entryId: "close-1",
    businessDate: "2026-05-14",
    storeId: "store-central",
    storeName: "Store Central",
    tillId: "till-1",
    tillLabel: "Till-1",
    posSessionId: "pos-42",
    sourceChannel: "whatsapp_direct",
    sourceMessageId: "wamid.central.1",
    currencyCode: "RWF",
    expectedMinor: 490_000,
    countedMinor: 485_000,
    materialThresholdMinor: 1_000,
    accountableStaffId: "staff-aline",
    accountableStaffName: "Aline Uwase",
    attachments: [approved],
    reason: "Evening cash shortage",
    nowEpoch: NOW + 2,
  })
  assert.equal(linked.varianceMinor, -5_000)
  assert.equal(linked.discrepancyKind, "shortage")
  assert.equal(linked.materialDiscrepancy, true)
  assert.equal(linked.accountableStaffId, "staff-aline")
  assert.equal(linked.history.length, 1)

  const corrected = appendClosingRevision(linked, {
    expectedRevision: 1,
    action: "corrected",
    actorId: "supervisor-1",
    reason: "Found 3,000 RWF under till tray",
    countedMinor: 488_000,
    nowEpoch: NOW + 30,
  })
  assert.equal(corrected.revision, 2)
  assert.equal(corrected.varianceMinor, -2_000)
  assert.equal(corrected.history.length, 2)
  assert.equal(corrected.history[0]!.varianceMinor, -5_000)
  assert.equal(corrected.history[1]!.varianceMinor, -2_000)

  assert.throws(
    () =>
      appendClosingRevision(corrected, {
        expectedRevision: 1,
        action: "reconciled",
        actorId: "supervisor-1",
        reason: "stale",
        nowEpoch: NOW + 40,
      }),
    /Stale closing entry revision/,
  )
})

test("acceptance 7: structured template parameter validation blocks placeholder injection and invalid dates/currencies", () => {
  const valid = validateStructuredTemplateParams(
    MISSING_REPORT_TEMPLATE_BODY,
    MISSING_REPORT_SLOTS,
    ["Store Central", "Till-2", "2026-05-14"],
  )
  assert.equal(valid.valid, true)
  assert.equal(
    valid.rendered,
    "Daily closing reminder: Store Central (Till-2) report for 2026-05-14 is overdue. Please submit counted cash.",
  )

  const injected = validateStructuredTemplateParams(
    MISSING_REPORT_TEMPLATE_BODY,
    MISSING_REPORT_SLOTS,
    ["Store {{2}}", "Till-2", "2026-05-14"],
  )
  assert.equal(injected.valid, false)
  assert.ok(injected.errors.includes("invalid_slot:store_name"))

  const badDate = validateStructuredTemplateParams(
    MISSING_REPORT_TEMPLATE_BODY,
    MISSING_REPORT_SLOTS,
    ["Store Central", "Till-2", "2026-02-30"],
  )
  assert.equal(badDate.valid, false)
  assert.ok(badDate.errors.includes("invalid_iso_date:business_date"))
})
