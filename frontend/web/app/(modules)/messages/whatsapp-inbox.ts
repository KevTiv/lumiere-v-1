import { parseStrictU64, unwrapSome } from "@lumiere/erp-shared/form-coercion"
import { variantTag } from "@lumiere/erp-workflows"

// Authorized projections can omit fields and return wire or client names.
type ScopedRow = {
  id?: unknown
  organizationId?: unknown
  organization_id?: unknown
  companyId?: unknown
  company_id?: unknown
}
type ContactRow = ScopedRow & {
  name?: unknown
  displayName?: unknown
  display_name?: unknown
  deletedAt?: unknown
  deleted_at?: unknown
  mergeTargetId?: unknown
  merge_target_id?: unknown
}
type ConversationRow = ScopedRow & {
  contactId?: unknown
  contact_id?: unknown
  channel?: unknown
}
type MessageRow = ScopedRow & {
  conversationId?: unknown
  conversation_id?: unknown
  providerMessageId?: unknown
  provider_message_id?: unknown
  direction?: unknown
  status?: unknown
  body?: unknown
}

export type InboxScope = { organizationId: bigint; companyId: bigint }
export type InboundThread = {
  id: bigint
  contactId: bigint
  name: string
  messages: { id: bigint; body: string }[]
}

function text(value: unknown): string {
  const unwrapped = unwrapSome(value)
  return typeof unwrapped === "string" ? unwrapped.trim() : ""
}

function scopedRows<Row extends ScopedRow>(scope: InboxScope, rows: readonly Row[]) {
  const result = new Map<bigint, Row>()
  const duplicates = new Set<bigint>()
  for (const row of rows) {
    if (parseStrictU64(row.organizationId ?? row.organization_id) !== scope.organizationId ||
        parseStrictU64(row.companyId ?? row.company_id) !== scope.companyId) continue
    const id = parseStrictU64(row.id)
    if (!id) continue
    if (result.has(id)) duplicates.add(id)
    result.set(id, row)
  }
  for (const id of duplicates) result.delete(id)
  return result
}

function absent(value: unknown) {
  return value == null || (typeof value === "object" && Object.hasOwn(value, "none"))
}

/**
 * The webhook reducer writes inbound/received rows with provider IDs. A CRM
 * preview can also reflect an internal draft or a field-restricted message.
 * Construct the entire view, including previews, from authorized bodies only.
 */
export function inboundWhatsAppThreads(
  scope: InboxScope,
  contacts: readonly ContactRow[],
  conversations: readonly ConversationRow[],
  messages: readonly MessageRow[],
): InboundThread[] {
  if (!scope.organizationId || !scope.companyId) return []
  const names = new Map<bigint, string>()
  for (const [id, row] of scopedRows(scope, contacts)) {
    if (!absent(row.deletedAt ?? row.deleted_at) || !absent(row.mergeTargetId ?? row.merge_target_id)) continue
    const name = text(row.displayName ?? row.display_name) || text(row.name)
    if (name) names.set(id, name)
  }
  const threads = new Map<bigint, InboundThread>()
  for (const [id, row] of scopedRows(scope, conversations)) {
    if (variantTag(row.channel) !== "WhatsApp") continue
    const contactId = parseStrictU64(row.contactId ?? row.contact_id)
    if (!contactId) continue
    const name = names.get(contactId)
    if (name) threads.set(id, { id, contactId, name, messages: [] })
  }
  for (const [id, row] of scopedRows(scope, messages)) {
    if (row.direction !== "inbound" || row.status !== "received") continue
    if (!text(row.providerMessageId ?? row.provider_message_id)) continue
    const threadId = parseStrictU64(row.conversationId ?? row.conversation_id)
    const body = text(row.body)
    if (threadId && body) threads.get(threadId)?.messages.push({ id, body })
  }

  // The restricted projection can omit timestamps. IDs preserve ingestion order.
  const history = [...threads.values()].filter(thread => thread.messages.length)
  for (const thread of history) thread.messages.sort((a, b) => a.id > b.id ? -1 : 1)
  return history.sort((a, b) => a.messages[0]!.id > b.messages[0]!.id ? -1 : 1)
}
