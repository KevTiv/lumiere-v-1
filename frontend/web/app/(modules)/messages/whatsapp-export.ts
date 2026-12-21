import type { MessageRecordChoice } from "./message-record-choice"

export const MAX_EXPORT_BYTES = 2 * 1024 * 1024
export const MAX_EXCERPT_LENGTH = 4_000

export type WhatsAppExcerpt = {
  timestamp: string
  sender: string
  text: string
  occurrences: number
}

// Android uses "date, time - …", iOS "[date, time] …". Keep the original local
// time as evidence. A value such as 03/04 cannot establish month order or zone.
const header = /^(\[?)(\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?)(\]\s*|\s+[-–]\s+)(.*)$/i
const author = /^([^:]{1,160}):(?:\s+|$)(.*)$/

export function parseWhatsAppExport(source: string): WhatsAppExcerpt[] {
  if (
    source.includes("\0") ||
    source.length > MAX_EXPORT_BYTES ||
    new TextEncoder().encode(source).length > MAX_EXPORT_BYTES
  ) return []

  const items = new Map<string, WhatsAppExcerpt>()
  let timestamp = "", sender = ""
  let lines: string[] = []
  function flush() {
    const text = lines.join("\n").trim()
    lines = []
    if (!text) return
    const key = JSON.stringify([timestamp, sender, text])
    const existing = items.get(key)
    if (existing) existing.occurrences++
    else items.set(key, { timestamp, sender, text, occurrences: 1 })
  }
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.replace(/[\u200e\u200f\ufeff]/g, "")
    const match = header.exec(line)
    if (!match || (match[1] === "[") !== match[3]!.startsWith("]")) {
      lines.push(line)
      continue
    }
    flush()
    timestamp = match[2]!.replace(/\s+/g, " ")
    const message = match[4]!
    const claimed = author.exec(message)
    // A group notice starts its own entry so it never inherits the previous sender.
    sender = claimed?.[1]?.trim() ?? ""
    lines.push(claimed?.[2] ?? message)
  }
  flush()
  return Array.from(items.values())
}

/** Deliberately keep user-provided Markdown, links and HTML in a literal block. */
export function whatsappComment(
  group: string,
  excerpt: Pick<WhatsAppExcerpt, "timestamp" | "sender" | "text">,
): string | null {
  const name = group.trim()
  const text = excerpt.text.trim()
  if (!name || name.length > 120 || /[\r\n]/.test(name) ||
      !text || text.length > MAX_EXCERPT_LENGTH) return null
  const lines = [
    name,
    [excerpt.sender, excerpt.timestamp].filter(Boolean).join(" · "),
  ].filter(Boolean).join("\n")
  const content = `${lines}\n\n${text}`
  const longest = (content.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2)
  const fence = "`".repeat(longest + 1)
  return `WhatsApp excerpt (unverified)\n\n${fence}\n${content}\n${fence}`
}

// The server scopes idempotency by author, but the readback matcher searches all
// authorized rows, so bind the key to both the submitting user and the destination.
export async function excerptPostKey(
  orgId: bigint,
  identity: string,
  record: MessageRecordChoice,
  body: string,
) {
  const payload = JSON.stringify([String(orgId), identity.toLowerCase(), record.model, record.resId, body])
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload))
  return "whatsapp-" + Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("")
}
