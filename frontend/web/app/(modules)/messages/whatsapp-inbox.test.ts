import assert from "node:assert/strict"
import test from "node:test"
import { inboundWhatsAppThreads } from "./whatsapp-inbox"

const scope = { organizationId: 7n, companyId: 9n }
const contact = { ...scope, companyId: { some: 9 }, id: "9007199254740993", displayName: "Store", phone: "private" }
const conversation = { ...scope, id: 2, channel: { tag: "WhatsApp" }, contactId: contact.id, lastPreview: "draft" }
const message = {
  organization_id: 7, company_id: 9, conversation_id: 2, direction: "inbound", status: "received",
  id: "9007199254740992", body: "Cash report", provider_message_id: { some: "wamid.secret" }, metadata: "secret",
}

test("only provider-received text, ordered by exact ingestion ID, with no draft preview, phone or metadata", () => {
  const rows = [
    message,
    { ...message, id: "9007199254740993", body: "Updated" },
    { ...message, id: 4, direction: "outbound" },
    { ...message, id: 5, status: "draft" },
    { ...message, id: 6, provider_message_id: { none: [] } },
    { ...message, id: 7, provider_message_id: { some: "" } },
    { ...message, id: 8, conversation_id: 3 },
    { ...message, id: 9, body: undefined },
    { ...message, id: 10, company_id: 11 },
    { ...message, id: 11, organization_id: 8 },
  ]
  assert.deepEqual(inboundWhatsAppThreads(scope, [contact], [conversation], rows), [{
    id: 2n, contactId: 9007199254740993n, name: "Store",
    messages: [{ id: 9007199254740993n, body: "Updated" }, { id: 9007199254740992n, body: "Cash report" }],
  }])
})

test("require accessible named contacts and WhatsApp conversations in the same organization and company", () => {
  for (const change of [
    { companyId: null }, { companyId: 8 }, { organizationId: 9 },
    { id: Number(contact.id) }, { displayName: undefined }, { deletedAt: "yesterday" }, { merge_target_id: 32 },
  ]) assert.deepEqual(inboundWhatsAppThreads(scope, [{ ...contact, ...change }], [conversation], [message]), [])
  for (const change of [
    { companyId: 8 }, { organizationId: 9 }, { contactId: 1 }, { channel: "Email" }, { channel: undefined },
  ]) assert.deepEqual(inboundWhatsAppThreads(scope, [contact], [{ ...conversation, ...change }], [message]), [])
  assert.deepEqual(inboundWhatsAppThreads(scope, [contact, contact], [conversation], [message]), [])
})
