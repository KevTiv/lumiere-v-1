/**
 * MSG-01 domain model for WhatsApp direct intake, confirmed replies,
 * structured template validation, attachment quarantine review,
 * duplicate/uncertain-receipt reconciliation, missing-report follow-up,
 * and daily closing discrepancy board with immutable revision history.
 */

export const MAX_ATTACHMENT_BYTES = 4 * 1024 * 1024
export const REPLY_WINDOW_SECONDS = 86_400
export const PREVIEW_TTL_SECONDS = 600

export const ALLOWED_ATTACHMENT_MIMES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf",
] as const

export type AllowedAttachmentMime = (typeof ALLOWED_ATTACHMENT_MIMES)[number]

export type TemplateParamKind =
  | "text"
  | "identifier"
  | "iso_date"
  | "amount"
  | "currency_code"

export interface TemplateSlotSpec {
  readonly name: string
  readonly kind: TemplateParamKind
  readonly maxLen: number
}

export interface TemplateValidationResult {
  readonly valid: boolean
  readonly errors: readonly string[]
  readonly rendered: string | null
}

export type AttachmentScanState =
  | "pending"
  | "clean"
  | "infected"
  | "unavailable"
  | "invalid"

export type AttachmentReviewStatus = "quarantined" | "approved" | "rejected"

export interface AttachmentAuditEntry {
  readonly revision: number
  readonly action: string
  readonly actorId: string
  readonly reason: string
  readonly recordedAtEpoch: number
}

export interface AttachmentRecord {
  readonly attachmentId: string
  readonly organizationId: string
  readonly companyId: string
  readonly sourceMessageId: string
  readonly fileName: string
  readonly mimeType: string
  readonly sizeBytes: number
  readonly sha256: string
  readonly scanState: AttachmentScanState
  readonly reviewStatus: AttachmentReviewStatus
  readonly quarantineReason: string | null
  readonly revision: number
  readonly reviewedBy: string | null
  readonly audit: readonly AttachmentAuditEntry[]
}

export type OutboundReceiptState =
  | "accepted"
  | "rejected"
  | "quarantined_uncertain"
  | "reconciled_delivered"
  | "reconciled_not_sent"

export interface ReplyEligibilityInput {
  readonly recipientPhone: string
  readonly permittedRecipients: readonly string[] | null
  readonly explicitOptIn: boolean
  readonly consentRevoked: boolean
  readonly quietHoursAllow: boolean
  readonly lastCustomerMessageEpoch: number | null
  readonly nowEpoch: number
  readonly requiresSessionWindow: boolean
  readonly existingReceiptState: OutboundReceiptState | null
}

export interface ReplyEligibilityDecision {
  readonly allowed: boolean
  readonly reasons: readonly string[]
}

export interface ReplyPreviewDraft {
  readonly reviewDigest: string
  readonly effectKey: string
  readonly actorId: string
  readonly recipientDigits: string
  readonly sourceMessageId: string
  readonly body: string
  readonly createdAtEpoch: number
  readonly expiresAtEpoch: number
}

export interface OutboundReceiptRecord {
  readonly effectKey: string
  readonly reviewDigest: string
  readonly recipientDigits: string
  readonly sourceMessageId: string
  readonly body: string
  readonly state: OutboundReceiptState
  readonly providerMessageId: string | null
  readonly quarantineReason: string | null
  readonly attemptedAtEpoch: number
  readonly canAutoRetry: false
}

export type ReportSourceChannel =
  | "whatsapp_direct"
  | "whatsapp_group"
  | "whatsapp_export"
  | "manual"

export interface ExpectedStoreSchedule {
  readonly storeId: string
  readonly storeName: string
  readonly tillId: string
  readonly tillLabel: string
  readonly businessDate: string
  readonly cutoffEpochSeconds: number
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly accountablePhoneE164: string
  readonly whatsappOptedIn: boolean
}

export interface ReceivedStoreReport {
  readonly reportId: string
  readonly sourceChannel: ReportSourceChannel
  readonly storeId: string
  readonly tillId: string
  readonly businessDate: string
  readonly receivedEpochSeconds: number
  readonly countedMinor: number
  readonly currencyCode: string
  readonly sourceMessageId: string
}

export interface MissingReportItem {
  readonly storeId: string
  readonly storeName: string
  readonly tillId: string
  readonly tillLabel: string
  readonly businessDate: string
  readonly cutoffEpochSeconds: number
  readonly overdueSeconds: number
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly accountablePhoneE164: string
  readonly whatsappOptedIn: boolean
  readonly permittedRecipient: boolean
}

export interface ReviewedFollowUpDraft {
  readonly followupKey: string
  readonly storeId: string
  readonly tillId: string
  readonly businessDate: string
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly recipientE164: string
  readonly templateName: string
  readonly templateParameters: readonly string[]
  readonly renderedPreview: string
  readonly canDispatchWhatsApp: boolean
  readonly blockReason: string | null
  readonly requiresOperatorReview: true
}

export type DiscrepancyKind = "matched" | "shortage" | "overage"
export type ClosingEntryStatus = "open" | "escalated" | "reconciled" | "closed"
export type ClosingRevisionAction =
  | "reported"
  | "corrected"
  | "escalated"
  | "reconciled"
  | "closed"

export interface ClosingRevision {
  readonly revision: number
  readonly action: ClosingRevisionAction
  readonly actorId: string
  readonly reason: string
  readonly recordedAtEpoch: number
  readonly expectedMinor: number
  readonly countedMinor: number
  readonly varianceMinor: number
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly linkedAttachmentIds: readonly string[]
}

export interface ClosingDiscrepancyEntry {
  readonly entryId: string
  readonly businessDate: string
  readonly storeId: string
  readonly storeName: string
  readonly tillId: string
  readonly tillLabel: string
  readonly posSessionId: string | null
  readonly sourceChannel: ReportSourceChannel
  readonly sourceMessageId: string
  readonly currencyCode: string
  readonly expectedMinor: number
  readonly countedMinor: number
  readonly varianceMinor: number
  readonly discrepancyKind: DiscrepancyKind
  readonly materialDiscrepancy: boolean
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly linkedAttachmentIds: readonly string[]
  readonly status: ClosingEntryStatus
  readonly revision: number
  readonly history: readonly ClosingRevision[]
}

export const MISSING_REPORT_TEMPLATE_BODY =
  "Daily closing reminder: {{1}} ({{2}}) report for {{3}} is overdue. Please submit counted cash."

export const MISSING_REPORT_SLOTS: readonly TemplateSlotSpec[] = [
  { name: "store_name", kind: "text", maxLen: 80 },
  { name: "till_label", kind: "identifier", maxLen: 40 },
  { name: "business_date", kind: "iso_date", maxLen: 10 },
]

export function normalizePhoneDigits(phone: string): string | null {
  const trimmed = phone.trim()
  const digits = trimmed.startsWith("+") ? trimmed.slice(1) : trimmed
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null
  return digits
}

export function isRecipientPermitted(
  recipientPhone: string,
  permittedRecipients: readonly string[] | null,
): boolean {
  const digits = normalizePhoneDigits(recipientPhone)
  if (!digits) return false
  if (permittedRecipients === null) return true
  const allowed = new Set(
    permittedRecipients
      .map((entry) => normalizePhoneDigits(entry))
      .filter((value): value is string => value !== null),
  )
  return allowed.has(digits)
}

export function evaluateReplyEligibility(
  input: ReplyEligibilityInput,
): ReplyEligibilityDecision {
  const reasons: string[] = []
  const digits = normalizePhoneDigits(input.recipientPhone)
  if (!digits) {
    reasons.push("invalid_recipient_phone")
  } else if (!isRecipientPermitted(digits, input.permittedRecipients)) {
    reasons.push("recipient_not_permitted")
  }
  if (!input.explicitOptIn || input.consentRevoked) {
    reasons.push("consent_revoked_or_missing")
  }
  if (!input.quietHoursAllow) {
    reasons.push("quiet_hours_active")
  }
  if (input.requiresSessionWindow) {
    if (
      input.lastCustomerMessageEpoch === null ||
      input.lastCustomerMessageEpoch > input.nowEpoch ||
      input.nowEpoch - input.lastCustomerMessageEpoch >= REPLY_WINDOW_SECONDS
    ) {
      reasons.push("session_window_closed")
    }
  }
  if (input.existingReceiptState === "quarantined_uncertain") {
    reasons.push("quarantined_uncertain_receipt_blocks_resend")
  } else if (
    input.existingReceiptState === "accepted" ||
    input.existingReceiptState === "reconciled_delivered"
  ) {
    reasons.push("duplicate_reply_already_sent")
  }
  return { allowed: reasons.length === 0, reasons }
}

function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false
  const [year, month, day] = value.split("-").map(Number)
  const parsed = new Date(Date.UTC(year!, month! - 1, day!))
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month! - 1 &&
    parsed.getUTCDate() === day
  )
}

export function validateStructuredTemplateParams(
  templateBody: string,
  slots: readonly TemplateSlotSpec[],
  parameters: readonly string[],
): TemplateValidationResult {
  const errors: string[] = []
  if (slots.length > 20 || parameters.length !== slots.length) {
    return {
      valid: false,
      errors: ["parameter_count_mismatch"],
      rendered: null,
    }
  }
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]!
    const value = parameters[index]!
    const maxLen = Math.min(slot.maxLen, 512)
    if (
      maxLen <= 0 ||
      value.trim().length === 0 ||
      value.trim() !== value ||
      value.length > maxLen ||
      /[\u0000-\u001f\u007f]/.test(value) ||
      value.includes("{{") ||
      value.includes("}}")
    ) {
      errors.push(`invalid_slot:${slot.name}`)
      continue
    }
    if (slot.kind === "identifier" && !/^[A-Za-z0-9_.# -]+$/.test(value)) {
      errors.push(`invalid_identifier:${slot.name}`)
    } else if (slot.kind === "iso_date" && !isValidIsoDate(value)) {
      errors.push(`invalid_iso_date:${slot.name}`)
    } else if (slot.kind === "amount" && !/^-?\d{1,15}(\.\d{1,6})?$/.test(value)) {
      errors.push(`invalid_amount:${slot.name}`)
    } else if (slot.kind === "currency_code" && !/^[A-Z]{3}$/.test(value)) {
      errors.push(`invalid_currency:${slot.name}`)
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors, rendered: null }
  }
  let placeholderError = false
  const rendered = templateBody.replace(/\{\{([^}]*)\}\}/g, (_match, rawIndex: string) => {
    if (!/^[1-9]\d*$/.test(rawIndex)) {
      placeholderError = true
      return ""
    }
    const replacement = parameters[Number(rawIndex) - 1]
    if (replacement === undefined) {
      placeholderError = true
      return ""
    }
    return replacement
  })
  if (placeholderError || !rendered.trim() || new TextEncoder().encode(rendered).length > 4000) {
    return { valid: false, errors: ["template_render_failed"], rendered: null }
  }
  return { valid: true, errors: [], rendered }
}

export function quarantineUncertainReceipt(
  preview: ReplyPreviewDraft,
  reason: string,
  attemptedAtEpoch: number,
): OutboundReceiptRecord {
  return {
    effectKey: preview.effectKey,
    reviewDigest: preview.reviewDigest,
    recipientDigits: preview.recipientDigits,
    sourceMessageId: preview.sourceMessageId,
    body: preview.body,
    state: "quarantined_uncertain",
    providerMessageId: null,
    quarantineReason: reason.trim() || "transport_timeout_uncertain",
    attemptedAtEpoch,
    canAutoRetry: false,
  }
}

export function reconcileQuarantinedReceipt(
  receipt: OutboundReceiptRecord,
  decision:
    | { readonly kind: "confirmed_delivered"; readonly providerMessageId: string; readonly reason: string }
    | { readonly kind: "confirmed_not_sent"; readonly reason: string },
): OutboundReceiptRecord {
  if (receipt.state !== "quarantined_uncertain") {
    throw new Error("Only quarantined uncertain receipts can be reconciled")
  }
  if (!decision.reason.trim()) {
    throw new Error("Reconciliation reason is required")
  }
  if (decision.kind === "confirmed_delivered") {
    if (!decision.providerMessageId.trim()) {
      throw new Error("Provider message ID is required for delivered reconciliation")
    }
    return {
      ...receipt,
      state: "reconciled_delivered",
      providerMessageId: decision.providerMessageId.trim(),
      quarantineReason: null,
    }
  }
  return {
    ...receipt,
    state: "reconciled_not_sent",
    providerMessageId: null,
    quarantineReason: null,
  }
}

export function evaluateAttachmentSafety(input: {
  readonly fileName: string
  readonly mimeType: string
  readonly sizeBytes: number
}): { readonly safe: boolean; readonly reason: string | null } {
  const trimmed = input.fileName.trim()
  if (
    !trimmed ||
    trimmed !== input.fileName ||
    trimmed.length > 180 ||
    trimmed === "." ||
    trimmed === ".." ||
    /[\\/\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return { safe: false, reason: "unsafe_filename" }
  }
  if (!(ALLOWED_ATTACHMENT_MIMES as readonly string[]).includes(input.mimeType)) {
    return { safe: false, reason: "unsupported_mime_type" }
  }
  if (!Number.isSafeInteger(input.sizeBytes) || input.sizeBytes <= 0 || input.sizeBytes > MAX_ATTACHMENT_BYTES) {
    return { safe: false, reason: "attachment_size_out_of_bounds" }
  }
  return { safe: true, reason: null }
}

export function canLinkAttachmentToClosing(
  record: AttachmentRecord,
  organizationId: string,
  companyId: string,
): { readonly cleared: boolean; readonly reason: string | null } {
  if (record.organizationId !== organizationId || record.companyId !== companyId) {
    return { cleared: false, reason: "scope_mismatch" }
  }
  const safety = evaluateAttachmentSafety({
    fileName: record.fileName,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
  })
  if (!safety.safe) {
    return { cleared: false, reason: safety.reason }
  }
  if (record.scanState !== "clean") {
    return { cleared: false, reason: `scan_${record.scanState}` }
  }
  if (record.reviewStatus !== "approved") {
    return {
      cleared: false,
      reason: record.quarantineReason ?? `review_${record.reviewStatus}`,
    }
  }
  return { cleared: true, reason: null }
}

export function applyAttachmentReviewDecision(
  record: AttachmentRecord,
  decision: {
    readonly expectedRevision: number
    readonly approve: boolean
    readonly actorId: string
    readonly reason: string
    readonly nowEpoch: number
  },
): AttachmentRecord {
  const trimmedReason = decision.reason.trim()
  if (!trimmedReason || trimmedReason.length > 500 || !decision.actorId.trim()) {
    throw new Error("A review reason and actor are required")
  }
  if (record.revision !== decision.expectedRevision) {
    throw new Error("Attachment revision conflict; refresh before reviewing")
  }
  if (decision.approve) {
    const safety = evaluateAttachmentSafety({
      fileName: record.fileName,
      mimeType: record.mimeType,
      sizeBytes: record.sizeBytes,
    })
    if (!safety.safe) {
      throw new Error(`Unsafe attachment cannot be approved: ${safety.reason}`)
    }
    if (record.scanState !== "clean") {
      throw new Error("Attachment requires a clean scan before approval")
    }
  }
  const nextRevision = record.revision + 1
  return {
    ...record,
    reviewStatus: decision.approve ? "approved" : "rejected",
    quarantineReason: decision.approve ? null : trimmedReason,
    revision: nextRevision,
    reviewedBy: decision.actorId,
    audit: [
      ...record.audit,
      {
        revision: nextRevision,
        action: decision.approve ? "approved" : "rejected",
        actorId: decision.actorId,
        reason: trimmedReason,
        recordedAtEpoch: decision.nowEpoch,
      },
    ],
  }
}

export function detectMissingStoreReports(
  schedules: readonly ExpectedStoreSchedule[],
  received: readonly ReceivedStoreReport[],
  permittedRecipients: readonly string[] | null,
  nowEpochSeconds: number,
): MissingReportItem[] {
  const reportedKeys = new Set(
    received.map((report) => `${report.businessDate}::${report.storeId}::${report.tillId}`),
  )
  const missing: MissingReportItem[] = []
  for (const schedule of schedules) {
    const key = `${schedule.businessDate}::${schedule.storeId}::${schedule.tillId}`
    if (reportedKeys.has(key) || nowEpochSeconds <= schedule.cutoffEpochSeconds) {
      continue
    }
    missing.push({
      storeId: schedule.storeId,
      storeName: schedule.storeName,
      tillId: schedule.tillId,
      tillLabel: schedule.tillLabel,
      businessDate: schedule.businessDate,
      cutoffEpochSeconds: schedule.cutoffEpochSeconds,
      overdueSeconds: nowEpochSeconds - schedule.cutoffEpochSeconds,
      accountableStaffId: schedule.accountableStaffId,
      accountableStaffName: schedule.accountableStaffName,
      accountablePhoneE164: schedule.accountablePhoneE164,
      whatsappOptedIn: schedule.whatsappOptedIn,
      permittedRecipient: isRecipientPermitted(schedule.accountablePhoneE164, permittedRecipients),
    })
  }
  return missing.sort(
    (left, right) =>
      right.overdueSeconds - left.overdueSeconds ||
      left.storeId.localeCompare(right.storeId) ||
      left.tillId.localeCompare(right.tillId),
  )
}

export function buildReviewedFollowUpDrafts(
  missing: readonly MissingReportItem[],
  templateName = "daily_closing_report_reminder",
): ReviewedFollowUpDraft[] {
  return missing.map((item) => {
    const params = [item.storeName.trim(), item.tillLabel.trim(), item.businessDate.trim()]
    const validated = validateStructuredTemplateParams(
      MISSING_REPORT_TEMPLATE_BODY,
      MISSING_REPORT_SLOTS,
      params,
    )
    if (!validated.valid || validated.rendered === null) {
      throw new Error(`Invalid follow-up template parameters: ${validated.errors.join(", ")}`)
    }
    let blockReason: string | null = null
    if (!item.whatsappOptedIn) {
      blockReason = "staff_not_opted_in"
    } else if (!item.permittedRecipient) {
      blockReason = "recipient_not_in_permitted_allowlist"
    }
    return {
      followupKey: `${item.businessDate}:${item.storeId}:${item.tillId}`,
      storeId: item.storeId,
      tillId: item.tillId,
      businessDate: item.businessDate,
      accountableStaffId: item.accountableStaffId,
      accountableStaffName: item.accountableStaffName,
      recipientE164: item.accountablePhoneE164,
      templateName,
      templateParameters: params,
      renderedPreview: validated.rendered,
      canDispatchWhatsApp: blockReason === null,
      blockReason,
      requiresOperatorReview: true,
    }
  })
}

function classifyVariance(varianceMinor: number): DiscrepancyKind {
  if (varianceMinor < 0) return "shortage"
  if (varianceMinor > 0) return "overage"
  return "matched"
}

export function linkDiscrepancyToClosingBoard(input: {
  readonly organizationId: string
  readonly companyId: string
  readonly actorId: string
  readonly entryId: string
  readonly businessDate: string
  readonly storeId: string
  readonly storeName: string
  readonly tillId: string
  readonly tillLabel: string
  readonly posSessionId: string | null
  readonly sourceChannel: ReportSourceChannel
  readonly sourceMessageId: string
  readonly currencyCode: string
  readonly expectedMinor: number
  readonly countedMinor: number
  readonly materialThresholdMinor: number
  readonly accountableStaffId: string
  readonly accountableStaffName: string
  readonly attachments: readonly AttachmentRecord[]
  readonly reason: string
  readonly nowEpoch: number
}): ClosingDiscrepancyEntry {
  for (const attachment of input.attachments) {
    const gate = canLinkAttachmentToClosing(attachment, input.organizationId, input.companyId)
    if (!gate.cleared) {
      throw new Error(`Attachment ${attachment.attachmentId} blocked: ${gate.reason}`)
    }
  }
  const varianceMinor = input.countedMinor - input.expectedMinor
  const linkedAttachmentIds = input.attachments.map((item) => item.attachmentId)
  const reason = input.reason.trim() || "initial_whatsapp_closing_report"
  return {
    entryId: input.entryId,
    businessDate: input.businessDate,
    storeId: input.storeId,
    storeName: input.storeName,
    tillId: input.tillId,
    tillLabel: input.tillLabel,
    posSessionId: input.posSessionId,
    sourceChannel: input.sourceChannel,
    sourceMessageId: input.sourceMessageId,
    currencyCode: input.currencyCode,
    expectedMinor: input.expectedMinor,
    countedMinor: input.countedMinor,
    varianceMinor,
    discrepancyKind: classifyVariance(varianceMinor),
    materialDiscrepancy: Math.abs(varianceMinor) > Math.max(0, input.materialThresholdMinor),
    accountableStaffId: input.accountableStaffId,
    accountableStaffName: input.accountableStaffName,
    linkedAttachmentIds,
    status: "open",
    revision: 1,
    history: [
      {
        revision: 1,
        action: "reported",
        actorId: input.actorId,
        reason,
        recordedAtEpoch: input.nowEpoch,
        expectedMinor: input.expectedMinor,
        countedMinor: input.countedMinor,
        varianceMinor,
        accountableStaffId: input.accountableStaffId,
        accountableStaffName: input.accountableStaffName,
        linkedAttachmentIds,
      },
    ],
  }
}

export function appendClosingRevision(
  entry: ClosingDiscrepancyEntry,
  update: {
    readonly expectedRevision: number
    readonly action: Exclude<ClosingRevisionAction, "reported">
    readonly actorId: string
    readonly reason: string
    readonly expectedMinor?: number
    readonly countedMinor?: number
    readonly accountableStaffId?: string
    readonly accountableStaffName?: string
    readonly nowEpoch: number
  },
): ClosingDiscrepancyEntry {
  const trimmedReason = update.reason.trim()
  if (!trimmedReason || !update.actorId.trim()) {
    throw new Error("A revision reason and actor are required")
  }
  if (entry.revision !== update.expectedRevision) {
    throw new Error("Stale closing entry revision; refresh before updating")
  }
  if (entry.status === "closed") {
    throw new Error("Closed discrepancy entry cannot be modified")
  }
  const nextExpected = update.expectedMinor ?? entry.expectedMinor
  const nextCounted = update.countedMinor ?? entry.countedMinor
  const nextVariance = nextCounted - nextExpected
  const nextStaffId = update.accountableStaffId ?? entry.accountableStaffId
  const nextStaffName = update.accountableStaffName ?? entry.accountableStaffName
  const nextRevision = entry.revision + 1
  const nextStatus: ClosingEntryStatus =
    update.action === "corrected"
      ? "open"
      : update.action === "escalated"
        ? "escalated"
        : update.action === "reconciled"
          ? "reconciled"
          : "closed"
  return {
    ...entry,
    expectedMinor: nextExpected,
    countedMinor: nextCounted,
    varianceMinor: nextVariance,
    discrepancyKind: classifyVariance(nextVariance),
    accountableStaffId: nextStaffId,
    accountableStaffName: nextStaffName,
    status: nextStatus,
    revision: nextRevision,
    history: [
      ...entry.history,
      {
        revision: nextRevision,
        action: update.action,
        actorId: update.actorId,
        reason: trimmedReason,
        recordedAtEpoch: update.nowEpoch,
        expectedMinor: nextExpected,
        countedMinor: nextCounted,
        varianceMinor: nextVariance,
        accountableStaffId: nextStaffId,
        accountableStaffName: nextStaffName,
        linkedAttachmentIds: entry.linkedAttachmentIds,
      },
    ],
  }
}
