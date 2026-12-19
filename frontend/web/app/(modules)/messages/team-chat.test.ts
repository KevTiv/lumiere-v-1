import assert from "node:assert/strict"
import test from "node:test"
import { teamReceipt, teamUrl, teamView, type TeamCommand } from "./team-chat"

const actor = "a".repeat(64), peer = "b".repeat(64)
const scope = { organizationId: "7", companyId: "8", actorId: actor }
const chat = { id: "9007199254740993", kind: "direct", members: [actor, peer], title: "", creator: actor, revision: "1" }
const sent = { id: "11", chatId: chat.id, author: peer, body: "private", sentAt: "2026-03-10T12:23:34.120Z", replyTo: null, replyPreview: null }
const response = { ...scope, people: { [actor]: "A", [peer]: "B" }, chats: [chat], messages: [sent], canCreate: true, hasOlder: false }

test("accepts only current company and actor membership and exact selected chat history", () => {
  assert.deepEqual(teamView(response, scope, chat.id), response)
  for (const change of [
    { actorId: peer }, { organizationId: "1" }, { companyId: "2" }, { people: {} }, { chats: [] },
    { chats: [{ ...chat, members: [peer] }] }, { chats: [chat, chat] }, { messages: [{ ...sent, chatId: "7" }] },
  ]) assert.throws(() => teamView({ ...response, ...change }, scope, chat.id))
  assert.throws(() => teamView(response, scope))
  assert.equal(teamUrl(scope, chat.id, sent.id),
    "/api/messaging/team/chats?organizationId=7&companyId=8&chatId=9007199254740993&before=11")
})

test("requires a message receipt for this exact chat before clearing a send", () => {
  const action: TeamCommand = { action: "send", chatId: chat.id, revision: "1", body: sent.body, requestKey: "test-key", replyTo: null }
  const receipt = { chatId: chat.id, messageId: sent.id }
  assert.deepEqual(teamReceipt(receipt, action), receipt)
  assert.throws(() => teamReceipt({ ...receipt, messageId: null }, action))
  assert.throws(() => teamReceipt({ ...receipt, chatId: "4" }, action))
})
