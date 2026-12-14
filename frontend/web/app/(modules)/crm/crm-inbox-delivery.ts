import { crmConversationChannel, operationalMessageChannel, operationalMessageStatus } from "@lumiere/erp-shared/state-registry"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { messageFailureReason, messageProviderEvidence, type BatchEvidenceRow, type ProviderEvidenceRow } from "../messages/message-batch-review"

export interface InboxRow extends BatchEvidenceRow, ProviderEvidenceRow {
  channel?: unknown
  conversationId?: unknown
  conversation_id?: unknown
  providerAccountId?: unknown
  provider_account_id?: unknown
  subjectModel?: unknown
  subject_model?: unknown
  subjectId?: unknown
  subject_id?: unknown
  phoneIdentityId?: unknown
  phone_identity_id?: unknown
  body?: unknown
  lastPreview?: unknown
  last_preview?: unknown
  kind?: unknown
  verificationState?: unknown
  verification_state?: unknown
  isPreferred?: unknown
  is_preferred?: unknown
  archivedAt?: unknown
  archived_at?: unknown
}
type Row = InboxRow
type Scope = { organizationId: bigint; companyId: bigint; contactId: bigint }

export function crmInboxRowInScope(row: Row, { organizationId, companyId }: Scope) {
  return organizationId > 0n && companyId > 0n
    && parseStrictU64(row.organizationId ?? row.organization_id) === organizationId
    && parseStrictU64(row.companyId ?? row.company_id) === companyId
}

export function crmWhatsAppConversation(row: Row, scope: Scope) {
  return scope.contactId > 0n && crmInboxRowInScope(row, scope) && crmConversationChannel.id(row.channel) === "WhatsApp"
    && parseStrictU64(row.contactId ?? row.contact_id) === scope.contactId
}

function isAbsent(value: unknown) {
  return value == null || (typeof value === "object" && Object.keys(value).length === 1 && "none" in value)
}

export type InboxDelivery =
  | { status: "draft" | "inconclusive" }
  | { status: "queued"; reviewable?: true }
  | { status: "accepted" | "delivered"; providerMessageId: string }
  | { status: "failed"; providerMessageId: string; reason: string | null }

export function crmInboxDelivery(
  message: Row,
  conversation: Row,
  providerRows: readonly Row[],
  operationalRows: readonly Row[],
  scope: Scope,
): InboxDelivery {
  const inconclusive: InboxDelivery = { status: "inconclusive" }
  const conversationId = parseStrictU64(conversation.id)
  const messageId = parseStrictU64(message.id)
  if (!conversationId || !messageId || !crmWhatsAppConversation(conversation, scope)
    || !crmInboxRowInScope(message, scope) || message.direction !== "outbound"
    || parseStrictU64(message.conversationId ?? message.conversation_id) !== conversationId) return inconclusive

  const rawOperationalId = message.operationalMessageId ?? message.operational_message_id
  const operationalId = parseStrictU64(rawOperationalId)
  if (!operationalId) {
    const providerId = message.providerMessageId ?? message.provider_message_id
    if (isAbsent(rawOperationalId) && isAbsent(providerId) && (message.status === "queued" || message.status === "draft")) return { status: message.status }
    return inconclusive
  }

  const phoneId = parseStrictU64(conversation.phoneIdentityId ?? conversation.phone_identity_id)
  const operational = operationalRows.filter((row) =>
    crmInboxRowInScope(row, scope) && parseStrictU64(row.id) === operationalId,
  )
  if (!phoneId || operational.length !== 1) return inconclusive
  const saved = operational[0]!
  if (parseStrictU64(saved.contactId ?? saved.contact_id) !== scope.contactId
    || parseStrictU64(saved.phoneIdentityId ?? saved.phone_identity_id) !== phoneId
    || operationalMessageChannel.id(saved.channel) !== "WhatsApp") return inconclusive

  const matching = providerRows.filter((row) => crmInboxRowInScope(row, scope) && row.direction === "outbound"
    && parseStrictU64(row.operationalMessageId ?? row.operational_message_id) === operationalId,
  )
  if (matching.length !== 1 || parseStrictU64(matching[0]!.id) !== messageId
    || parseStrictU64(matching[0]!.conversationId ?? matching[0]!.conversation_id) !== conversationId) return inconclusive

  // A linked queue has no provider receipt yet. Only offer a fresh server review
  // if the canonical operational row corroborates this exact CRM intent.
  if (message.status === "queued") {
    const linked = matching[0]!
    if (!parseStrictU64(conversation.providerAccountId ?? conversation.provider_account_id)
      || linked.status !== "queued"
      || !isAbsent(linked.providerMessageId ?? linked.provider_message_id)
      || !isAbsent(message.providerMessageId ?? message.provider_message_id)
      || operationalMessageStatus.id(saved.status) !== "Queued"
      || parseStrictU64(saved.messageBatchId ?? saved.message_batch_id) !== 0n
      || (saved.subjectModel ?? saved.subject_model) !== "crm_conversation"
      || parseStrictU64(saved.subjectId ?? saved.subject_id) !== conversationId
      || typeof message.body !== "string" || !message.body.trim()
      || linked.body !== message.body || (saved.renderedBody ?? saved.rendered_body) !== message.body) return inconclusive
    return { status: "queued", reviewable: true }
  }

  const evidence = messageProviderEvidence(saved, matching, scope.organizationId, scope.companyId)
  if (!evidence) return inconclusive
  const displayed = messageProviderEvidence(saved, [message], scope.organizationId, scope.companyId)
  if (displayed?.providerMessageId !== evidence.providerMessageId || displayed.status !== evidence.status) return inconclusive
  return evidence.status === "failed" ? { ...evidence, status: "failed", reason: messageFailureReason(saved) } : { ...evidence, status: evidence.status }
}
