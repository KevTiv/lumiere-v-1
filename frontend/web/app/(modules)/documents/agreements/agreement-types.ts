export type AgreementState =
  | "draft"
  | "in_negotiation"
  | "under_review"
  | "approved_for_signature"
  | "awaiting_signatures"
  | "executed"
  | "effective"
  | "expiring"
  | "renewed"
  | "terminated"
  | "expired"
  | "archived"

export type CounterpartyRole = "customer" | "supplier" | "partner"

export type TenantRole = "buyer" | "seller" | "partner"

export type ErpRecordKind = "sale_order" | "purchase_order" | "subscription" | "proposal"

export interface ErpRecordLink {
  kind: ErpRecordKind
  recordId: number
  reference: string | null
}

export interface Counterparty {
  contactId: number
  displayName: string
  role: CounterpartyRole
  signatoryName: string | null
  signatoryEmail: string | null
  signatoryCapacity: string | null
}

export type ClauseCategory =
  | "commercial_terms"
  | "payment"
  | "deliverables"
  | "service_levels"
  | "liability"
  | "confidentiality"
  | "term_and_renewal"
  | "termination"
  | "notice"
  | "governing_law"
  | "custom"

export interface CommercialClause {
  clauseId: string
  title: string
  category: ClauseCategory
  body: string
  material: boolean
}

export interface CommercialTerms {
  currency: string
  totalValueMinor: number | null
  effectiveDate: string | null
  termEndDate: string | null
  autoRenews: boolean
  noticeWindowDays: number | null
  renewalTermMonths: number | null
  governingLaw: string | null
}

export interface AgreementRevision {
  revisionNumber: number
  authorActor: string
  authorCompanyId: number
  createdAtMicros: number
  summary: string
  clauses: CommercialClause[]
  terms: CommercialTerms
  contentHash: string
  documentVersionId: number | null
  fileChecksum: string | null
}

export interface NegotiationComment {
  commentId: string
  revisionNumber: number
  clauseId: string | null
  authorActor: string
  createdAtMicros: number
  message: string
  resolved: boolean
}

export type ClauseDiffKind = "added" | "removed" | "modified"

export interface ClauseDiffEntry {
  clauseId: string
  title: string
  kind: ClauseDiffKind
  material: boolean
  previousBody: string | null
  currentBody: string | null
}

export interface TermDiffEntry {
  field: string
  previousValue: string | null
  currentValue: string | null
}

export interface RevisionComparison {
  fromRevision: number
  toRevision: number
  clauseDiffs: ClauseDiffEntry[]
  termDiffs: TermDiffEntry[]
  hasMaterialChanges: boolean
}

export type SignerSide = "tenant" | "counterparty"

export interface RequiredSigner {
  email: string
  name: string
  role: string
  side: SignerSide
  signed: boolean
  signedAtMicros: number | null
  signatureReference: string | null
}

export interface ApprovalRecord {
  revisionNumber: number
  approvalFingerprint: string
  requestedBy: string
  approverActor: string
  approverCompanyId: number
  approvedAtMicros: number
  valid: boolean
  invalidatedReason: string | null
  invalidatedAtMicros: number | null
}

export type SigningIntakeMode = "manual_upload" | "electronic_signature"

export interface SignedCopyIntake {
  intakeMode: SigningIntakeMode
  documentVersionId: number | null
  approvedRevisionNumber: number
  approvedContentHash: string
  signedFileChecksum: string
  verifiedBaseContentHash: string
  providerName: string | null
  externalEnvelopeId: string | null
  providerEventId: string | null
  verifiedSigners: string[]
  verifiedAtMicros: number
  verifiedBy: string
}

export interface ESignDispatchIntent {
  provider: string
  externalEnvelopeId: string
  approvalFingerprint: string
  revisionNumber: number
  contentHash: string
  signerEmails: string[]
  dispatchedAtMicros: number
  dispatchedBy: string
}

export interface CallbackReceipt {
  provider: string
  providerEventId: string
  externalEnvelopeId: string
  processedAtMicros: number
  outcome: string
}

export interface EffectiveVersion {
  effectiveVersionNumber: number
  sourceRevisionNumber: number
  amendmentId: string | null
  effectiveFrom: string
  activatedAtMicros: number
  supersededAtMicros: number | null
  supersededByVersion: number | null
  termsSnapshot: CommercialTerms
  clausesSnapshot: CommercialClause[]
  signedCopyChecksum: string
  immutableFingerprint: string
}

export type CommitmentDirection = "owed_by_tenant" | "expected_from_counterparty" | "mutual"

export type CommitmentStatus = "open" | "in_progress" | "fulfilled" | "overdue" | "waived" | "cancelled"

export interface CommitmentEvidence {
  evidenceId: string
  description: string
  documentId: number | null
  checksum: string | null
  recordedBy: string
  recordedAtMicros: number
}

export interface AgreementCommitment {
  commitmentId: string
  clauseRef: string
  title: string
  direction: CommitmentDirection
  trigger: string
  ownerActor: string
  dueDate: string | null
  survivesTermination: boolean
  status: CommitmentStatus
  evidence: CommitmentEvidence[]
}

export interface AgreementAmendment {
  amendmentId: string
  amendmentNumber: number
  title: string
  effectiveDate: string
  appliedAtMicros: number
  appliedBy: string
  baseEffectiveVersion: number
  resultingEffectiveVersion: number
  changesSummary: string
  newTerms: CommercialTerms
  updatedClauses: CommercialClause[]
  signedCopyChecksum: string
}

export interface TerminationRecord {
  terminatedAtMicros: number
  effectiveDate: string
  terminatedBy: string
  reason: string
  noticeDeliveryEvidence: CommitmentEvidence | null
}

export interface ArchivalRecord {
  archivedAtMicros: number
  archivedBy: string
  retentionUntil: string | null
  preservedArtifactChecksums: string[]
}

export interface AgreementAuditEvent {
  seq: number
  occurredAtMicros: number
  actor: string
  action: string
  detail: string
}

export interface CommercialAgreement {
  agreementId: string
  organizationId: number
  companyId: number
  documentId: number | null
  title: string
  tenantRole: TenantRole
  counterparty: Counterparty
  erpLinks: ErpRecordLink[]
  requesterActor: string
  state: AgreementState
  currentRevisionNumber: number
  revisions: AgreementRevision[]
  negotiationComments: NegotiationComment[]
  requiredSigners: RequiredSigner[]
  approvals: ApprovalRecord[]
  activeEsignIntent: ESignDispatchIntent | null
  signedCopy: SignedCopyIntake | null
  processedCallbacks: CallbackReceipt[]
  activeEffectiveVersion: number | null
  effectiveVersions: EffectiveVersion[]
  commitments: AgreementCommitment[]
  amendments: AgreementAmendment[]
  termination: TerminationRecord | null
  archival: ArchivalRecord | null
  auditTrail: AgreementAuditEvent[]
}

export type ReminderKind = "notice_lead" | "notice_cutoff" | "renewal_decision_due" | "commitment_due"

export type ReminderStatus = "scheduled" | "sent" | "acknowledged" | "superseded" | "cancelled"

export interface ScheduledReminder {
  reminderId: string
  agreementId: string
  organizationId: number
  companyId: number
  effectiveVersion: number
  kind: ReminderKind
  commitmentId: string | null
  survivesTermination: boolean
  scheduledForDate: string
  scheduledForMicros: number
  cutoffDate: string
  daysBeforeCutoff: number
  recipientActor: string
  status: ReminderStatus
  supersededByVersion: number | null
  supersededAtMicros: number | null
  cancelledReason: string | null
  cancelledAtMicros: number | null
  sentAtMicros: number | null
  activitySummary: string
}

export type RenewalDecisionStatus = "pending" | "renew" | "renegotiate" | "terminate" | "superseded" | "cancelled"

export interface RenewalDecision {
  decisionId: string
  agreementId: string
  effectiveVersion: number
  termEndDate: string
  noticeDeadlineDate: string
  missedNoticeDeadline: boolean
  status: RenewalDecisionStatus
  ownerActor: string
  decidedBy: string | null
  decidedAtMicros: number | null
  rationale: string | null
  deliveryEvidence: CommitmentEvidence[]
  noticeDeliveryVerified: boolean
  supersededByDecisionId: string | null
}

export interface HistoricalEvidenceRecord {
  recordId: string
  effectiveVersion: number
  recordedAtMicros: number
  kind: string
  actor: string
  summary: string
  checksum: string | null
}

export interface AgreementReminderSchedule {
  agreementId: string
  organizationId: number
  companyId: number
  documentId: number | null
  activeEffectiveVersion: number
  reminders: ScheduledReminder[]
  renewalDecisions: RenewalDecision[]
  evidenceHistory: HistoricalEvidenceRecord[]
  missedNoticeDeadlineFlagged: boolean
}

export interface DocumentAgreementSource {
  id: string | number | bigint
  name?: string | null
  companyId?: string | number | bigint | null
  metadata?: string | null
  isDeleted?: boolean | null
}

export interface CommercialAgreementListItem {
  documentId: string
  agreement: CommercialAgreement
  schedule: AgreementReminderSchedule | null
  noticeDeadlineDate: string | null
  activeRenewalDecision: RenewalDecision | null
}
