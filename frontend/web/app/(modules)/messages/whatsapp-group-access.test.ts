import assert from "node:assert/strict"
import test from "node:test"
import { accessUrl, changeRequest, historySchema, withinWindow } from "./whatsapp-group-access"

const scope = { organizationId: "1", companyId: "2", accountId: "3" }
const group = { id: "store", subject: "Managers", grantId: "9007199254740993", enabledAt: 10, allowReplies: false }
const discovery = { id: "store", subject: "Managers", proof: "proof", expiresAt: 30 }

test("Grant changes require matching discovery for access increases and work offline for revocation", () => {
  for (const action of ["allowReplies", "enable"] as const) {
    assert.throws(() => changeRequest(action, group))
    assert.throws(() => changeRequest(action, group, { ...discovery, id: "not-store" }))
    assert.deepEqual(changeRequest(action, group, discovery),
      { action, groupId: "store", subject: "Managers", proof: "proof", expiresAt: 30 })
  }
  assert.deepEqual(changeRequest("disable", group), { action: "disable", groupId: "store" })
  assert.deepEqual(changeRequest("stopReplies", group), { action: "stopReplies", groupId: "store" })
})

test("history pagination preserves exact ids and keeps proofs out of the URL", () => {
  assert.equal(accessUrl(scope, group.grantId, "9"), "/api/messaging/whatsapp/group-access?organizationId=1&companyId=2&accountId=3&grantId=9007199254740993&before=9")
  assert.equal(historySchema.safeParse({ messages: [], before: 12 }).success, false)
  assert.equal(historySchema.safeParse({ messages: [{ id: "1", body: "count" }], before: null }).success, false)
  const history = (id: string) => historySchema.safeParse({
    messages: [{ id, providerMessageId: "wamid.report", contactId: "42", body: "count", sentAt: 20 }],
    before: null,
  }).success
  assert.equal(history("9223372036854775807"), true)
  for (const id of ["0", "03", "-1", "2&other=1", "9223372036854775808"]) assert.equal(history(id), false)
})

test("reply controls require a current grant with replies and a recent source", () => {
  assert.equal(withinWindow(group, 20, 30), false)
  const enabled = { ...group, allowReplies: true }
  assert.equal(withinWindow(enabled, 10, 20), true)
  assert.equal(withinWindow(enabled, 9, 20), false)
  assert.equal(withinWindow(enabled, 21, 20), false)
  assert.equal(withinWindow(enabled, 10, 86410), false)
})
