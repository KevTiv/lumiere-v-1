import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { assistantPinKey, assistantSessionDate, readAssistantPins, assistantHistoryScope, hasSavedChatMessage, reclassifyWithheldHistoryRow, saveAssistantHistory, scopedAssistantSession } from "./assistant-history"
import { WITHHELD_ANSWER_NOTICE, WITHHELD_VERIFICATION_OUTCOMES } from "../../packages/erp-shared/src/ai-withheld-notice"

test("browser conversation keys stay separate by actor, organization and company", () => {
  const data = new Map([["lumiere:erp-ai-chat-session-key", "legacy-unscoped"]])
  const storage = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value) } }
  const a = assistantHistoryScope("alice", 7, 12)!
  const b = assistantHistoryScope("bob", 7, 12)!
  const c = assistantHistoryScope("alice", 7, 13)!
  assert.equal(scopedAssistantSession(storage, a, () => "alice-company12"), "alice-company12")
  assert.equal(scopedAssistantSession(storage, a, () => "unused"), "alice-company12")
  assert.equal(scopedAssistantSession(storage, b, () => "bob-company12"), "bob-company12")
  assert.equal(scopedAssistantSession(storage, c, () => "alice-company13"), "alice-company13")
  assert.equal(data.get("lumiere:erp-ai-chat-session-key"), "legacy-unscoped")
  assert.equal(assistantHistoryScope(null, 7, 12), null)
  assert.equal(assistantHistoryScope("alice", 7, null), null)
})

test("history failure leaves the answer owner alone and never replays a partial exchange", async () => {
  const calls: string[] = []
  const result = await saveAssistantHistory({
    ensureSession: async () => { calls.push("session") },
    appendUser: async () => { calls.push("user") },
    appendAssistant: async () => { calls.push("assistant"); throw new Error("offline") },
    isCurrent: () => true,
  })
  assert.equal(result, "failed")
  assert.deepEqual(calls, ["session", "user", "assistant"])
})

test("a failed session does not append messages", async () => {
  let appended = false
  assert.equal(await saveAssistantHistory({
    ensureSession: async () => { throw new Error("denied") },
    appendUser: async () => { appended = true },
    appendAssistant: async () => { appended = true },
    isCurrent: () => true,
  }), "failed")
  assert.equal(appended, false)
})

test("switching actor/company while saving stops the remaining history writes", async () => {
  let current = true
  const calls: string[] = []
  assert.equal(await saveAssistantHistory({
    ensureSession: async () => { calls.push("session") },
    appendUser: async () => { calls.push("user"); current = false },
    appendAssistant: async () => { calls.push("assistant") },
    isCurrent: () => current,
  }), "scope-changed")
  assert.deepEqual(calls, ["session", "user"])
})

test("withheld notices and blocked verdicts saved as completed read as failed", () => {
  const notice = `${WITHHELD_ANSWER_NOTICE}: structured answer must identify at least one material claim`
  const old = { id: 1, role: "assistant", status: "completed", content: notice, metadata: null }
  assert.equal(reclassifyWithheldHistoryRow(old).status, "failed")
  assert.equal(old.status, "completed")
  for (const outcome of ["blocked", "requires_review"]) {
    const row = { role: "assistant", status: "completed", content: "text", metadata: JSON.stringify({ answerVerification: { outcome } }) }
    assert.equal(reclassifyWithheldHistoryRow(row).status, "failed", outcome)
  }
})

test("released answers, user messages and unreadable metadata keep their status", () => {
  const admitted = { role: "assistant", status: "completed", content: "Stock is 4", metadata: JSON.stringify({ answerVerification: { outcome: "admitted" } }) }
  assert.equal(reclassifyWithheldHistoryRow(admitted), admitted)
  const user = { role: "user", status: "completed", content: `${WITHHELD_ANSWER_NOTICE}.`, metadata: null }
  assert.equal(reclassifyWithheldHistoryRow(user), user)
  const broken = { role: "assistant", status: "completed", content: "ok", metadata: "{nope" }
  assert.equal(reclassifyWithheldHistoryRow(broken), broken)
})

test("TypeScript withheld constants mirror the Rust gate source of truth", () => {
  const rust = readFileSync(new URL("../../../crates/policy-core/src/withheld_answer.rs", import.meta.url), "utf8")
  assert.ok(rust.includes(`WITHHELD_ANSWER_NOTICE: &str = "${WITHHELD_ANSWER_NOTICE}"`))
  assert.ok(rust.includes(`WITHHELD_VERIFICATION_OUTCOMES: [&str; 2] = [${WITHHELD_VERIFICATION_OUTCOMES.map(o => `"${o}"`).join(", ")}]`))
})

test("pin identifiers stay separate by actor and company and contain no titles", () => {
  const personal = assistantPinKey(assistantHistoryScope("alice", 7, 12)!)
  assert.notEqual(personal, assistantPinKey(assistantHistoryScope("alice", 7, 13)!))
  assert.notEqual(personal, assistantPinKey(assistantHistoryScope("bob", 7, 12)!))
  assert.deepEqual(readAssistantPins("thread1,thread2,thread1,wrong key,'bad'"), ["thread1", "thread2"])
  assert.deepEqual(readAssistantPins(null), [])
  assert.equal(readAssistantPins(Array.from({ length: 25 }, (_, id) => `thread-${id}`).join(",")).length, 20)
})

test("history timestamps prefer message time over edits and read legacy wire dates", () => {
  const row = { id: 1, createDate: 1_700_000_000_000, lastMessageMicros: 1_710_000_000_000_000, writeDate: 1_720_000_000_000 }
  assert.equal(assistantSessionDate(row, false)?.getTime(), 1_710_000_000_000)
  assert.equal(assistantSessionDate(row, true)?.getTime(), 1_700_000_000_000)
  const legacy = JSON.parse('{"writeDate":{"microsSinceUnixEpoch":"1720000000000000"},"lastMessageMicros":0}')
  assert.equal(assistantSessionDate(legacy, false)?.getTime(), 1_720_000_000_000)
  assert.equal(assistantSessionDate({ id: 1 }, false), undefined)
})

test("a lost acknowledgement only repairs an absent role after a scoped read", async () => {
  for (const lost of ["user", "assistant"]) for (const persisted of [false, true]) {
    const rows: string[] = []
    const attempts: string[] = []
    const reads: string[] = []
    const append = async (role: string) => {
      attempts.push(role)
      if (lost === role && attempts.filter(r => r === role).length === 1) {
        if (persisted) rows.push(role)
        throw new TypeError("fetch failed")
      }
      rows.push(role)
    }
    const result = await saveAssistantHistory({
      isCurrent: () => true, ensureSession: async () => {},
      saved: async role => { reads.push(role); return rows.includes(role) },
      appendUser: () => append("user"), appendAssistant: () => append("assistant"),
    })
    assert.equal(result, "saved")
    assert.deepEqual(rows, ["user", "assistant"])
    assert.deepEqual(reads, [lost])
    assert.equal(attempts.length, persisted ? 2 : 3)
  }
})

test("an unavailable read or changed access during reconciliation cannot cause another append", async () => {
  for (const unavailable of [true, false]) {
    let current = true
    let writes = 0
    const result = await saveAssistantHistory({
      isCurrent: () => current, ensureSession: async () => {},
      appendUser: async () => { writes++; throw new TypeError("lost reply") },
      appendAssistant: async () => { writes++ },
      saved: async () => {
        if (unavailable) throw new Error("offline")
        current = false
        return false
      },
    })
    assert.equal(result, unavailable ? "failed" : "scope-changed")
    assert.equal(writes, 1)
  }
})

test("a lost acknowledgement for identical words from another model run cannot confirm or replay the write", async () => {
  const expected = JSON.stringify({ turnId: "turn", runId: 7 })
  const row = { role: "assistant", content: "Confirmed", metadata: expected }
  assert.equal(hasSavedChatMessage([row], "assistant", row.content, expected), true)
  assert.equal(hasSavedChatMessage([], "assistant", row.content, expected), false)
  let attempts = 0
  const result = await saveAssistantHistory({
    ensureSession: async () => {}, isCurrent: () => true,
    appendUser: async () => {},
    appendAssistant: async () => { attempts++; throw new TypeError("disconnected") },
    saved: async role => hasSavedChatMessage(
      [{ ...row, metadata: JSON.stringify({ turnId: "turn", runId: 8 }) }], role, row.content, expected,
    ),
  })
  assert.equal(result, "failed")
  assert.equal(attempts, 1)
})
