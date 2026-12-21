import assert from "node:assert/strict"
import test from "node:test"
import {
  excerptPostKey,
  MAX_EXPORT_BYTES,
  MAX_EXCERPT_LENGTH,
  parseWhatsAppExport,
  whatsappComment,
} from "./whatsapp-export"

test("Android and iPhone snapshots preserve ambiguous dates, local time, sender and multiline text", () => {
  const rows = parseWhatsAppExport([
    "\uFEFF03/04/26, 6:05\u202fPM - Alice: Till 2: RWF 485,000",
    "Includes float",
    "\u200e[04.03.2026, 18:07:13] +250 111: Corrected count",
    "2026-03-04, 18:10 - Manager changed the group name",
    "2026-03-04, 18:11 - Bob: Confirmed",
  ].join("\r\n"))
  assert.deepEqual(rows, [
    { timestamp: "03/04/26, 6:05 PM", sender: "Alice", text: "Till 2: RWF 485,000\nIncludes float", occurrences: 1 },
    { timestamp: "04.03.2026, 18:07:13", sender: "+250 111", text: "Corrected count", occurrences: 1 },
    { timestamp: "2026-03-04, 18:10", sender: "", text: "Manager changed the group name", occurrences: 1 },
    { timestamp: "2026-03-04, 18:11", sender: "Bob", text: "Confirmed", occurrences: 1 },
  ])
})

test("repeated messages are counted and distinct sender, time and text stay separate", () => {
  const rows = parseWhatsAppExport([
    "[3/4/26, 18:15] Alice: Till 2",
    "3/4/26, 18:15 - Alice: Till 2",
    "3/4/26, 18:15 - Bob: Till 2",
    "3/4/26, 18:16 - Alice: Till 2",
    "3/4/26, 18:15 - Alice: Till 3",
  ].join("\n"))
  assert.deepEqual(rows.map((row) => row.occurrences), [2, 1, 1, 1])
})

test("a single plain paste has no inferred sender or time", () => {
  const [entry] = parseWhatsAppExport("Count: RWF 485,000\nAfter closing")
  assert.deepEqual(entry, { sender: "", timestamp: "", text: "Count: RWF 485,000\nAfter closing", occurrences: 1 })
})

test("reject empty, binary or oversized exports and never truncate selected reports", () => {
  for (const raw of [" \n ", "Header\0binary", "😀".repeat(MAX_EXPORT_BYTES / 4 + 1)]) {
    assert.deepEqual(parseWhatsAppExport(raw), [])
  }
  const [entry] = parseWhatsAppExport("x".repeat(MAX_EXCERPT_LENGTH + 1))
  assert.equal(whatsappComment("Managers", entry!), null)
  for (const source of ["", " ", "name\nfalse timestamp"]) {
    assert.equal(whatsappComment(source, { timestamp: "", sender: "", text: "Count" }), null)
  }
})

test("only the chosen, reviewed excerpt is quoted as plain text in an attributed comment", () => {
  const rows = parseWhatsAppExport("3/4/26, 18:15 - A: confidential\n3/4/26, 18:16 - B: original")
  const body = whatsappComment("Store", { ...rows[1]!, text: "edited\n```\n[link](https://example.org)" })
  assert.equal(body, "WhatsApp excerpt (unverified)\n\n````\nStore\nB · 3/4/26, 18:16\n\nedited\n```\n[link](https://example.org)\n````")
})

test("idempotency keys protect retries while isolating the actor, organization, exact record and reviewed text", async () => {
  const record = { model: "contact", resId: "9007199254740993", label: "Contact", value: "contact:9007199254740993" } as const
  const key = await excerptPostKey(1n, "AB", record, "report")
  assert.match(key, /^whatsapp-[a-f0-9]{64}$/)
  assert.equal(key, await excerptPostKey(1n, "ab", record, "report"))
  assert.notEqual(key, await excerptPostKey(1n, "cd", record, "report"))
  assert.notEqual(key, await excerptPostKey(2n, "ab", record, "report"))
  assert.notEqual(key, await excerptPostKey(1n, "ab", { ...record, resId: "9007199254740992" }, "report"))
  assert.notEqual(key, await excerptPostKey(1n, "ab", { ...record, model: "account_move" }, "report"))
  assert.notEqual(key, await excerptPostKey(1n, "ab", record, "corrected"))
})
