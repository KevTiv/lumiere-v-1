// Browser-only import. Treat every export as unverified, including filenames,
// sender labels and device-local timestamps. No paths are ever extracted.
import type { ArchiveMessage } from "./whatsapp-history-types"

const MiB = 1024 * 1024
const transcriptLimit = 4 * MiB
const attachmentLimit = 3 * MiB
const archiveLimit = 24 * MiB
const jsonLimit = 20 * MiB
const encoder = new TextEncoder()
const invalid = "Invalid or unsupported WhatsApp export."
const unsafeZip = "Unsafe, damaged or unsupported WhatsApp ZIP."
const tooLarge = "WhatsApp export exceeds the import limits. Choose a smaller export."

function check(condition: unknown, reason = unsafeZip): asserts condition {
  if (!condition) throw new Error(reason)
}

function utf8(bytes: Uint8Array) {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw new Error(invalid)
  }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0)
  return value >>> 0
})

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255]!
  return (crc ^ 0xffffffff) >>> 0
}

type Entry = { name: string; size: number; method: number; start: number; end: number; crc: number }
const key = (name: string) => name.normalize("NFC").toLowerCase()
const safePart = (name: string) => !!name && name.trim() === name && !name.endsWith(".") &&
  !/[\\/:<>"|?*\p{Cc}\u202a-\u202e\u2066-\u2069\ufeff]/u.test(name)

// Accept single-disk, non-encrypted ZIP32 with stored or raw DEFLATE data.
// Preflight all records, including unreferenced files, before inflating any.
// Central and local names, sizes, flags, descriptors and byte ranges must agree.
function directory(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u16 = (at: number) => view.getUint16(at, true)
  const u32 = (at: number) => view.getUint32(at, true)
  let end = bytes.length - 22
  while (end >= Math.max(0, bytes.length - 65557) &&
    (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--
  check(end >= Math.max(0, bytes.length - 65557))
  check(!u16(end + 4) && !u16(end + 6) && u16(end + 8) === u16(end + 10))
  const count = u16(end + 10)
  const central = u32(end + 16)
  check(central + u32(end + 12) === end && count > 0)
  check(count <= 12000, tooLarge)
  const paths = new Set<string>()
  const files = new Map<string, Entry>()
  const ranges: [number, number][] = []
  let at = central, total = 0
  for (let i = 0; i < count; i++) {
    check(at + 46 <= end && u32(at) === 0x02014b50)
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16)
    const packed = u32(at + 20), size = u32(at + 24), length = u16(at + 28)
    const local = u32(at + 42)
    const next = at + 46 + length + u16(at + 30) + u16(at + 32)
    check(next <= end && length > 0 && length <= 1024 && !u16(at + 34))
    check((flags & ~0x080e) === 0 && (method === 8 || (method === 0 && size === packed)))
    const path = utf8(bytes.subarray(at + 46, at + 46 + length))
    const folder = path.endsWith("/")
    const parts = (folder ? path.slice(0, -1) : path).split("/")
    check(parts.every(safePart))
    const name = parts[parts.length - 1]!
    const mode = u32(at + 38) >>> 28
    check(!mode || mode === (folder ? 4 : 8)) // reject symlinks and special files
    const normalized = key(parts.join("/"))
    check(!paths.has(normalized))
    paths.add(normalized)
    total += size
    check(total <= archiveLimit, tooLarge)
    check(local + 30 <= central && u32(local) === 0x04034b50)
    check(u16(local + 6) === flags && u16(local + 8) === method && u16(local + 26) === length)
    const start = local + 30 + length + u16(local + 28)
    const stop = start + packed
    check(stop <= central && utf8(bytes.subarray(local + 30, local + 30 + length)) === path)
    let extent = stop
    if (flags & 8) {
      check(stop + 12 <= central)
      if (u32(stop) === 0x08074b50) extent += 4
      check(extent + 12 <= central && u32(extent) === crc && u32(extent + 4) === packed && u32(extent + 8) === size)
      extent += 12
    }
    for (const [offset, expected] of [[14, crc], [18, packed], [22, size]] as const) {
      const field = u32(local + offset)
      check(field === expected || ((flags & 8) && !field))
    }
    ranges.push([local, extent])
    if (folder) check(!size)
    else if (parts[0] !== "__MACOSX" && name !== ".DS_Store") {
      // WhatsApp's inline markers contain only a basename. Distinct directories
      // cannot disambiguate duplicated or case-folded names.
      check(!files.has(key(name)))
      check(size <= (/\.txt$/i.test(name) ? transcriptLimit : attachmentLimit), tooLarge)
      files.set(key(name), { name, size, method, start, end: stop, crc })
    }
    at = next
  }
  check(at === end)
  let cursor = 0
  for (const [start, stop] of ranges.sort((a, b) => a[0] - b[0])) {
    check(start === cursor)
    cursor = stop
  }
  check(cursor === central)
  return files
}

async function unpack(zip: Uint8Array, entry: Entry) {
  const raw = zip.slice(entry.start, entry.end)
  if (entry.method === 0) {
    check(crc32(raw) === entry.crc)
    return raw
  }
  // The declared size was bounded in directory(). Count real output too.
  // Never materialize an entire unbounded decompression stream.
  const data = new Uint8Array(entry.size)
  let used = 0
  try {
    // Keep input chunks small too. A single highly compressed write can
    // otherwise queue many megabytes before JavaScript can cancel the stream.
    let position = 0
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (position === raw.length) return controller.close()
        const end = Math.min(position + 2048, raw.length)
        controller.enqueue(raw.subarray(position, end))
        position = end
      },
    })
    const reader = stream.pipeThrough(new DecompressionStream("deflate-raw")).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.length > data.length - used) {
        await reader.cancel()
        throw new Error(unsafeZip)
      }
      data.set(value, used)
      used += value.length
    }
  } catch {
    throw new Error(unsafeZip)
  }
  check(used === data.length && crc32(data) === entry.crc)
  return data
}

const header = /^(\[?)(\d{1,4}[./-]\d{1,2}[./-]\d{1,4},?\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?)(\]\s*|\s+[-–]\s+)(.*)$/i
const author = /^([^:]+):(?:\s+|$)(.*)$/
const markers = /[\u200e\u200f\ufeff]/g

// Reject impossible separators between records without choosing between
// day-first and month-first formats, or inventing a timezone.
function possibleTimestamp(stamp: string) {
  const [a, b, c, hour, minute, seconds] = stamp.match(/\d+/g) ?? []
  if (!a || !b || !c || !hour || !minute) return false
  const meridiem = /[ap]/i.test(stamp)
  if (Number(hour) > (meridiem ? 12 : 23) || (meridiem && !Number(hour)) ||
      Number(minute) > 59 || Number(seconds ?? 0) > 59) return false
  const dayMonth = (day: number, month: number) => month >= 1 && month <= 12 && day >= 1 &&
    day <= (month === 2 ? 29 : [4, 6, 9, 11].includes(month) ? 30 : 31)
  if (a.length === 4) return dayMonth(Number(c), Number(b))
  return dayMonth(Number(a), Number(b)) || dayMonth(Number(b), Number(a))
}

function parseTranscript(source: string) {
  check(!/\p{Cc}/u.test(source.replace(/[\r\n\t]/g, "")), invalid)
  const messages: ArchiveMessage[] = []
  const repeats = new Map<string, number>()
  let timestamp = "", sender = "", body = "", skipped = 0
  function flush() {
    if (!timestamp && !body.trim()) return
    const text = body.trim()
    if (!sender || !text || /^(?:<media omitted>|(?:image|video|audio|document|sticker) omitted|(?:this message was|you) deleted(?: this message)?\.?)$/i.test(text)) {
      skipped++
      return
    }
    check(messages.length < 10000 && encoder.encode(text).length <= 8000, tooLarge)
    // Match the history store's deduplication key without rewriting the
    // actual submitted sender, local timestamp or report text.
    const normalize = (label: string) => label.replace(/\s+/gu, " ").toLowerCase()
    const identity = JSON.stringify([normalize(timestamp), normalize(sender), text])
    const occurrence = (repeats.get(identity) ?? 0) + 1
    repeats.set(identity, occurrence)
    messages.push({ timestamp, sender, text, occurrence })
  }
  const lines = source.replace(/\r\n?/g, "\n")
  for (let start = 0; start < lines.length;) {
    const end = lines.indexOf("\n", start)
    const line = lines.slice(start, end === -1 ? lines.length : end)
    start = end === -1 ? lines.length : end + 1
    const match = header.exec(line.replace(/^[\u200e\u200f\ufeff]+/, ""))
    if (!match) {
      if (sender) {
        check(body.length + line.length + 1 <= 8001, tooLarge)
        body += "\n" + line
      } else if (!timestamp && line.trim()) body = "preamble"
      continue
    }
    flush()
    timestamp = match[2]!
    body = sender = ""
    if ((match[1] === "[") !== match[3]!.startsWith("]") || !possibleTimestamp(timestamp)) continue
    const claimed = author.exec(match[4]!)
    if (!claimed) continue
    const label = claimed[1]!.replace(markers, "").trim()
    if (/\bchanged (?:the |this )?group(?:'s)? (?:subject|description|name|icon)\b/i.test(label)) continue
    sender = label
    check(!/\p{Cc}/u.test(sender + timestamp), invalid)
    check([...sender].length <= 160 && timestamp.length <= 60, tooLarge)
    body = claimed[2]!
  }
  flush()
  return { messages, skipped }
}

function reference(text: string) {
  const names: string[] = []
  for (const line of text.split("\n")) {
    const value = line.replace(markers, "").trim()
    const ios = /^<attached:([^<>]+)>$/i.exec(value)
    if (ios) names.push(ios[1]!.trim())
    else if (/ \(file attached\)$/i.test(value)) names.push(value.slice(0, -" (file attached)".length).trim())
  }
  return names
}

function mimeType(name: string, data: Uint8Array) {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b)
  if (/\.jpe?g$/i.test(name) && starts(255, 216, 255)) return "image/jpeg"
  if (/\.png$/i.test(name) && starts(137, 80, 78, 71, 13, 10, 26, 10)) return "image/png"
  if (/\.pdf$/i.test(name) && starts(37, 80, 68, 70, 45)) return "application/pdf"
  if (/\.webp$/i.test(name) && starts(82, 73, 70, 70) &&
    data[8] === 87 && data[9] === 69 && data[10] === 66 && data[11] === 80) return "image/webp"
}

function base64(bytes: Uint8Array) {
  let result = ""
  for (let at = 0; at < bytes.length; at += 24576) {
    result += btoa(String.fromCharCode(...bytes.subarray(at, at + 24576)))
  }
  return result
}

export async function readWhatsAppArchive(file: File): Promise<{ messages: ArchiveMessage[]; skipped: number }> {
  const isZip = /\.zip$/i.test(file.name)
  check(isZip || /\.txt$/i.test(file.name), invalid)
  check(file.size <= (isZip ? archiveLimit : transcriptLimit), tooLarge)
  const bytes = new Uint8Array(await file.arrayBuffer())
  check(bytes.length === file.size, invalid)
  const files = isZip ? directory(bytes) : new Map<string, Entry>()
  const transcripts = [...files.values()].filter(entry => /\.txt$/i.test(entry.name))
  if (isZip) check(transcripts.length === 1, "Choose a ZIP with one WhatsApp text transcript.")
  const source = isZip ? await unpack(bytes, transcripts[0]!) : bytes
  const result = parseTranscript(utf8(source))
  const cache = new Map<string, ArchiveMessage["attachment"]>()
  const unused = new Set(files.keys())
  if (transcripts[0]) unused.delete(key(transcripts[0].name))
  let size = encoder.encode(JSON.stringify(result)).length
  check(size < jsonLimit, tooLarge)
  for (const message of result.messages) {
    const names = reference(message.text)
    if (!names.length) continue
    for (const name of names) unused.delete(key(name))
    const entry = names.length === 1 ? files.get(key(names[0]!)) : undefined
    if (!entry || !safePart(names[0]!) || !/\.(?:jpe?g|png|pdf|webp)$/i.test(entry.name)) {
      result.skipped += names.length
      continue
    }
    check([...entry.name].length <= 180, tooLarge)
    if (!cache.has(entry.name)) {
      const data = await unpack(bytes, entry)
      const mime = mimeType(entry.name, data)
      cache.set(entry.name, mime ? { name: entry.name, mime, data: base64(data) } : undefined)
    }
    const attachment = cache.get(entry.name)
    if (!attachment) {
      result.skipped++
      continue
    }
    size += encoder.encode(JSON.stringify({ attachment })).length
    check(size < jsonLimit, tooLarge)
    message.attachment = attachment
  }
  result.skipped += unused.size
  check(size < jsonLimit && encoder.encode(JSON.stringify(result)).length < jsonLimit, tooLarge)
  return result
}
