import type {
  AgreementReminderSchedule,
  AgreementRevision,
  AgreementState,
  ClauseDiffEntry,
  CommercialAgreement,
  CommercialAgreementListItem,
  CommercialClause,
  CommercialTerms,
  DocumentAgreementSource,
  RenewalDecision,
  RenewalDecisionStatus,
  RevisionComparison,
  ScheduledReminder,
  TermDiffEntry,
} from "./agreement-types"

export const DEFAULT_NOTICE_LEAD_DAYS: readonly number[] = [30, 14, 7, 1, 0]

export const AGREEMENT_STATE_LABELS: Readonly<Record<AgreementState, string>> = {
  draft: "Draft",
  in_negotiation: "In Negotiation",
  under_review: "Under Review",
  approved_for_signature: "Approved for Signature",
  awaiting_signatures: "Awaiting Signatures",
  executed: "Executed",
  effective: "Effective",
  expiring: "Expiring",
  renewed: "Renewed",
  terminated: "Terminated",
  expired: "Expired",
  archived: "Archived",
}

const SHA256_HEX = /^[0-9a-fA-F]{64}$/
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/

interface MetadataEnvelope {
  commercialAgreement?: CommercialAgreement
  commercialAgreementSchedule?: AgreementReminderSchedule
}

export interface ApprovalEligibility {
  allowed: boolean
  reason: string | null
}

export interface SignedCopyVerificationInput {
  approvedRevisionNumber: number
  verifiedBaseContentHash: string
  signedFileChecksum: string
  verifiedSigners: readonly string[]
  esignConnectorEnabled: boolean
  useManualUpload: boolean
}

export interface ActivationReadinessResult {
  canActivate: boolean
  blockers: string[]
  intakeMode: "manual_upload" | "electronic_signature"
}

export interface AmendmentReminderPreview {
  supersededReminderIds: string[]
  createdReminders: ScheduledReminder[]
  preservedSentReminderIds: string[]
  activeRenewalDecision: RenewalDecision | null
  supersededDecisionIds: string[]
  newNoticeDeadlineDate: string | null
  missedNoticeDeadline: boolean
}

export interface AgreementPortfolioSummary {
  total: number
  effectiveCount: number
  inReviewOrNegotiationCount: number
  upcomingNoticeCount: number
  missedNoticeCount: number
  openCommitmentsCount: number
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

function isRenewalDecisionActive(status: RenewalDecisionStatus): boolean {
  return status === "pending" || status === "renew" || status === "renegotiate" || status === "terminate"
}

export function parseCommercialAgreementEnvelope(
  metadata: string | null | undefined,
): { agreement: CommercialAgreement; schedule: AgreementReminderSchedule | null } | null {
  if (!metadata || metadata.trim() === "") return null
  try {
    const parsed: unknown = JSON.parse(metadata)
    if (!isObject(parsed)) return null
    const envelope = parsed as MetadataEnvelope
    const agreement = envelope.commercialAgreement
    if (!agreement || !isObject(agreement) || typeof agreement.agreementId !== "string" || agreement.agreementId === "") {
      return null
    }
    const schedule =
      envelope.commercialAgreementSchedule && isObject(envelope.commercialAgreementSchedule)
        ? envelope.commercialAgreementSchedule
        : null
    return { agreement, schedule }
  } catch {
    return null
  }
}

export function calculateNoticeDeadlineDate(
  termEndDate: string | null | undefined,
  noticeWindowDays: number | null | undefined,
): string | null {
  if (!termEndDate) return null
  const match = ISO_DATE.exec(termEndDate.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utcMs = Date.UTC(year, month - 1, day)
  const check = new Date(utcMs)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  const days = Math.max(0, Math.floor(noticeWindowDays ?? 0))
  const result = new Date(utcMs - days * 86_400_000)
  return formatUtcIsoDate(result)
}

function formatUtcIsoDate(date: Date): string {
  const y = String(date.getUTCFullYear()).padStart(4, "0")
  const m = String(date.getUTCMonth() + 1).padStart(2, "0")
  const d = String(date.getUTCDate()).padStart(2, "0")
  return `${y}-${m}-${d}`
}

function parseUtcIsoDateMs(isoDate: string): number | null {
  const match = ISO_DATE.exec(isoDate.trim())
  if (!match) return null
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  const check = new Date(ms)
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null
  }
  return ms
}

export function extractAgreementRows(
  documents: readonly DocumentAgreementSource[],
  scope?: { organizationId: number; companyId: number },
): CommercialAgreementListItem[] {
  const items: CommercialAgreementListItem[] = []
  for (const doc of documents) {
    if (doc.isDeleted === true) continue
    const parsed = parseCommercialAgreementEnvelope(doc.metadata)
    if (!parsed) continue
    const { agreement } = parsed
    const inScope = (item: CommercialAgreement | AgreementReminderSchedule) =>
      !scope || (String(doc.companyId) === String(scope.companyId)
        && item.organizationId === scope.organizationId && item.companyId === scope.companyId
        && (item.documentId == null || String(item.documentId) === String(doc.id)))
    if (!inScope(agreement)) continue
    const schedule = parsed.schedule && inScope(parsed.schedule) && parsed.schedule.agreementId === agreement.agreementId
      ? parsed.schedule : null
    const activeEffective =
      agreement.activeEffectiveVersion != null
        ? agreement.effectiveVersions.find((v) => v.effectiveVersionNumber === agreement.activeEffectiveVersion)
        : undefined
    const currentRev = agreement.revisions.find((r) => r.revisionNumber === agreement.currentRevisionNumber)
    const terms = activeEffective?.termsSnapshot ?? currentRev?.terms
    const noticeDeadlineDate = terms
      ? calculateNoticeDeadlineDate(terms.termEndDate, terms.noticeWindowDays)
      : null
    const activeRenewalDecision =
      schedule?.renewalDecisions.find((decision) => isRenewalDecisionActive(decision.status)) ?? null
    items.push({
      documentId: String(doc.id),
      agreement,
      schedule,
      noticeDeadlineDate,
      activeRenewalDecision,
    })
  }
  return items.sort((a, b) => a.agreement.title.localeCompare(b.agreement.title))
}

export function compareAgreementRevisions(
  from: AgreementRevision,
  to: AgreementRevision,
): RevisionComparison {
  const prevMap = new Map<string, CommercialClause>()
  for (const clause of from.clauses) prevMap.set(clause.clauseId, clause)
  const currMap = new Map<string, CommercialClause>()
  for (const clause of to.clauses) currMap.set(clause.clauseId, clause)

  const allIds = Array.from(new Set([...prevMap.keys(), ...currMap.keys()])).sort()
  const clauseDiffs: ClauseDiffEntry[] = []

  for (const id of allIds) {
    const prev = prevMap.get(id)
    const curr = currMap.get(id)
    if (!prev && curr) {
      clauseDiffs.push({
        clauseId: curr.clauseId,
        title: curr.title,
        kind: "added",
        material: curr.material,
        previousBody: null,
        currentBody: curr.body,
      })
    } else if (prev && !curr) {
      clauseDiffs.push({
        clauseId: prev.clauseId,
        title: prev.title,
        kind: "removed",
        material: prev.material,
        previousBody: prev.body,
        currentBody: null,
      })
    } else if (
      prev &&
      curr &&
      (prev.body !== curr.body ||
        prev.title !== curr.title ||
        prev.category !== curr.category ||
        prev.material !== curr.material)
    ) {
      clauseDiffs.push({
        clauseId: curr.clauseId,
        title: curr.title,
        kind: "modified",
        material: prev.material || curr.material,
        previousBody: prev.body,
        currentBody: curr.body,
      })
    }
  }

  const termDiffs: TermDiffEntry[] = []
  const compareTerm = (field: string, prevVal: string | null, currVal: string | null) => {
    // An equal minor integer can represent a different amount after a currency change.
    const currencyChanged = field === "totalValueMinor" && prevVal != null && from.terms.currency !== to.terms.currency
    if (prevVal !== currVal || currencyChanged) {
      termDiffs.push({ field, previousValue: prevVal, currentValue: currVal })
    }
  }
  compareTerm("currency", from.terms.currency, to.terms.currency)
  compareTerm(
    "totalValueMinor",
    from.terms.totalValueMinor != null ? String(from.terms.totalValueMinor) : null,
    to.terms.totalValueMinor != null ? String(to.terms.totalValueMinor) : null,
  )
  compareTerm("effectiveDate", from.terms.effectiveDate, to.terms.effectiveDate)
  compareTerm("termEndDate", from.terms.termEndDate, to.terms.termEndDate)
  compareTerm("autoRenews", String(from.terms.autoRenews), String(to.terms.autoRenews))
  compareTerm(
    "noticeWindowDays",
    from.terms.noticeWindowDays != null ? String(from.terms.noticeWindowDays) : null,
    to.terms.noticeWindowDays != null ? String(to.terms.noticeWindowDays) : null,
  )
  compareTerm(
    "renewalTermMonths",
    from.terms.renewalTermMonths != null ? String(from.terms.renewalTermMonths) : null,
    to.terms.renewalTermMonths != null ? String(to.terms.renewalTermMonths) : null,
  )
  compareTerm("governingLaw", from.terms.governingLaw, to.terms.governingLaw)

  const hasMaterialChanges =
    termDiffs.length > 0 || clauseDiffs.some((entry) => entry.material)

  return {
    fromRevision: from.revisionNumber,
    toRevision: to.revisionNumber,
    clauseDiffs,
    termDiffs,
    hasMaterialChanges,
  }
}

export function canActorApproveRevision(
  agreement: CommercialAgreement,
  actor: string,
  actorCompanyId: number,
): ApprovalEligibility {
  const normalizedActor = normalizeEmail(actor)
  if (normalizedActor === "") {
    return { allowed: false, reason: "Authenticated actor identity is required." }
  }
  if (actorCompanyId !== agreement.companyId) {
    return {
      allowed: false,
      reason: `Cross-company approval blocked (agreement belongs to company ${agreement.companyId}).`,
    }
  }
  if (
    agreement.state !== "draft" &&
    agreement.state !== "in_negotiation" &&
    agreement.state !== "under_review"
  ) {
    return {
      allowed: false,
      reason: `Revision cannot be approved while agreement is in ${AGREEMENT_STATE_LABELS[agreement.state]}.`,
    }
  }
  const currentRev = agreement.revisions.find((r) => r.revisionNumber === agreement.currentRevisionNumber)
  if (!currentRev) {
    return { allowed: false, reason: "Current revision is missing." }
  }
  if (normalizeEmail(agreement.requesterActor) === normalizedActor) {
    return {
      allowed: false,
      reason: "Independent approval required: requester cannot self-approve.",
    }
  }
  if (normalizeEmail(currentRev.authorActor) === normalizedActor) {
    return {
      allowed: false,
      reason: "Independent approval required: revision author cannot self-approve.",
    }
  }
  if (agreement.requiredSigners.length === 0) {
    return {
      allowed: false,
      reason: "Configure at least one required signer before approving for signature.",
    }
  }
  return { allowed: true, reason: null }
}

export function evaluateActivationReadiness(
  agreement: CommercialAgreement,
  input: SignedCopyVerificationInput,
): ActivationReadinessResult {
  const blockers: string[] = []
  const intakeMode = input.useManualUpload ? "manual_upload" : "electronic_signature"

  if (intakeMode === "electronic_signature" && !input.esignConnectorEnabled) {
    blockers.push(
      "Electronic signature connector is disabled; switch to manual signed-copy upload.",
    )
  }

  const currentRev = agreement.revisions.find(
    (rev) => rev.revisionNumber === agreement.currentRevisionNumber,
  )
  if (!currentRev) {
    blockers.push("Current agreement revision could not be resolved.")
    return { canActivate: false, blockers, intakeMode }
  }

  const validApproval = [...agreement.approvals]
    .reverse()
    .find(
      (approval) =>
        approval.valid &&
        approval.revisionNumber === currentRev.revisionNumber &&
        approval.approverCompanyId === agreement.companyId &&
        normalizeEmail(approval.approverActor) !== normalizeEmail(agreement.requesterActor) &&
        normalizeEmail(approval.approverActor) !== normalizeEmail(currentRev.authorActor),
    )

  if (!validApproval) {
    blockers.push(
      `Fresh independent approval is required for revision ${currentRev.revisionNumber}.`,
    )
  }

  if (input.approvedRevisionNumber !== currentRev.revisionNumber) {
    blockers.push(
      `Signed copy revision (${input.approvedRevisionNumber}) does not match approved revision (${currentRev.revisionNumber}).`,
    )
  }

  if (input.verifiedBaseContentHash.trim().toLowerCase() !== currentRev.contentHash.toLowerCase()) {
    blockers.push("Signed copy content hash does not match the approved revision.")
  }

  if (!SHA256_HEX.test(input.signedFileChecksum.trim())) {
    blockers.push("Signed copy SHA-256 checksum must be a 64-character hex digest.")
  }

  const verifiedSet = new Set(input.verifiedSigners.map(normalizeEmail).filter(Boolean))
  const missingSigners = agreement.requiredSigners
    .map((signer) => normalizeEmail(signer.email))
    .filter((email) => !verifiedSet.has(email))
    .sort()

  if (missingSigners.length > 0) {
    blockers.push(`Missing required signature(s): ${missingSigners.join(", ")}.`)
  }

  return {
    canActivate: blockers.length === 0,
    blockers,
    intakeMode,
  }
}

export function planAmendmentReminderReplacement(
  schedule: AgreementReminderSchedule,
  newEffectiveVersion: number,
  newTerms: CommercialTerms,
  ownerActor: string,
  asOfDate: string,
  leadDays: readonly number[] = DEFAULT_NOTICE_LEAD_DAYS,
): AmendmentReminderPreview {
  const supersededReminderIds = schedule.reminders
    .filter((r) => r.status === "scheduled")
    .map((r) => r.reminderId)
    .sort()

  const preservedSentReminderIds = schedule.reminders
    .filter((r) => r.status === "sent" || r.status === "acknowledged")
    .map((r) => r.reminderId)
    .sort()

  const supersededDecisionIds = schedule.renewalDecisions
    .filter((d) => isRenewalDecisionActive(d.status))
    .map((d) => d.decisionId)
    .sort()

  const newNoticeDeadlineDate = calculateNoticeDeadlineDate(
    newTerms.termEndDate,
    newTerms.noticeWindowDays,
  )
  const asOfMs = parseUtcIsoDateMs(asOfDate)
  const deadlineMs = newNoticeDeadlineDate ? parseUtcIsoDateMs(newNoticeDeadlineDate) : null
  const missedNoticeDeadline =
    asOfMs != null && deadlineMs != null ? deadlineMs < asOfMs : false

  const createdReminders: ScheduledReminder[] = []
  let activeRenewalDecision: RenewalDecision | null = null

  if (newTerms.termEndDate && newNoticeDeadlineDate && deadlineMs != null && asOfMs != null) {
    const uniqueLeads = Array.from(new Set(leadDays.length > 0 ? leadDays : DEFAULT_NOTICE_LEAD_DAYS))
      .filter((n) => n >= 0)
      .sort((a, b) => b - a)

    for (const offset of uniqueLeads) {
      const fireMs = deadlineMs - offset * 86_400_000
      if (fireMs < asOfMs) continue
      const fireDate = formatUtcIsoDate(new Date(fireMs))
      createdReminders.push({
        reminderId: `agr:${schedule.agreementId}:v${newEffectiveVersion}:${offset === 0 ? "cutoff" : "notice"}:d${offset}`,
        agreementId: schedule.agreementId,
        organizationId: schedule.organizationId,
        companyId: schedule.companyId,
        effectiveVersion: newEffectiveVersion,
        kind: offset === 0 ? "notice_cutoff" : "notice_lead",
        commitmentId: null,
        survivesTermination: false,
        scheduledForDate: fireDate,
        scheduledForMicros: (fireMs + 17 * 3_600_000) * 1000,
        cutoffDate: newNoticeDeadlineDate,
        daysBeforeCutoff: offset,
        recipientActor: ownerActor.trim(),
        status: "scheduled",
        supersededByVersion: null,
        supersededAtMicros: null,
        cancelledReason: null,
        cancelledAtMicros: null,
        sentAtMicros: null,
        activitySummary:
          offset === 0
            ? `Notice cutoff today (${newNoticeDeadlineDate}) for ${schedule.agreementId}`
            : `Notice deadline in ${offset} day(s) (${newNoticeDeadlineDate}) for ${schedule.agreementId}`,
      })
    }

    activeRenewalDecision = {
      decisionId: `ren:${schedule.agreementId}:v${newEffectiveVersion}`,
      agreementId: schedule.agreementId,
      effectiveVersion: newEffectiveVersion,
      termEndDate: newTerms.termEndDate,
      noticeDeadlineDate: newNoticeDeadlineDate,
      missedNoticeDeadline,
      status: "pending",
      ownerActor: ownerActor.trim(),
      decidedBy: null,
      decidedAtMicros: null,
      rationale: null,
      deliveryEvidence: [],
      noticeDeliveryVerified: false,
      supersededByDecisionId: null,
    }
  }

  return {
    supersededReminderIds,
    createdReminders,
    preservedSentReminderIds,
    activeRenewalDecision,
    supersededDecisionIds,
    newNoticeDeadlineDate,
    missedNoticeDeadline,
  }
}

export function summarizeAgreementPortfolio(
  items: readonly CommercialAgreementListItem[],
  asOfDate: string,
): AgreementPortfolioSummary {
  const asOfMs = parseUtcIsoDateMs(asOfDate)
  let effectiveCount = 0
  let inReviewOrNegotiationCount = 0
  let upcomingNoticeCount = 0
  let missedNoticeCount = 0
  let openCommitmentsCount = 0

  for (const item of items) {
    const state = item.agreement.state
    if (state === "effective" || state === "expiring" || state === "renewed") {
      effectiveCount += 1
      if (item.noticeDeadlineDate && asOfMs != null) {
        const deadlineMs = parseUtcIsoDateMs(item.noticeDeadlineDate)
        if (deadlineMs != null) {
          const daysRemaining = Math.floor((deadlineMs - asOfMs) / 86_400_000)
          if (daysRemaining < 0 || item.schedule?.missedNoticeDeadlineFlagged) {
            missedNoticeCount += 1
          } else if (daysRemaining <= 60) {
            upcomingNoticeCount += 1
          }
        }
      }
    } else if (
      state === "draft" ||
      state === "in_negotiation" ||
      state === "under_review" ||
      state === "approved_for_signature" ||
      state === "awaiting_signatures"
    ) {
      inReviewOrNegotiationCount += 1
    }

    for (const commitment of item.agreement.commitments) {
      if (
        commitment.status === "open" ||
        commitment.status === "in_progress" ||
        commitment.status === "overdue"
      ) {
        openCommitmentsCount += 1
      }
    }
  }

  return {
    total: items.length,
    effectiveCount,
    inReviewOrNegotiationCount,
    upcomingNoticeCount,
    missedNoticeCount,
    openCommitmentsCount,
  }
}

export function buildEsignCallbackMetadataJson(params: {
  providerEventId: string
  approvedRevisionNumber: number
  verifiedBaseContentHash: string
  verifiedSigners: readonly string[]
}): string {
  return JSON.stringify({
    commercialAgreementCallback: {
      providerEventId: params.providerEventId.trim(),
      approvedRevisionNumber: params.approvedRevisionNumber,
      verifiedBaseContentHash: params.verifiedBaseContentHash.trim().toLowerCase(),
      verifiedSigners: Array.from(
        new Set(params.verifiedSigners.map(normalizeEmail).filter(Boolean)),
      ).sort(),
    },
  })
}

export function formatMinorCurrency(
  amountMinor: number | null,
  currency: string,
  locale = "en-US",
): string {
  if (amountMinor == null || !Number.isSafeInteger(amountMinor) || !/^[a-z]{3}$/i.test(currency)) return "—"
  const code = currency.toUpperCase()
  if (!Intl.supportedValuesOf("currency").includes(code)) return "—"
  const formatter = new Intl.NumberFormat(locale, { style: "currency", currency: code })
  const decimals = formatter.resolvedOptions().maximumFractionDigits
  // Feed Intl an exact decimal string. Dividing first can lose the last cent.
  return formatter.format(`${amountMinor}e-${decimals}` as `${number}`)
}
