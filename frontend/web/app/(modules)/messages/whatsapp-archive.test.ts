import assert from "node:assert/strict"
import test from "node:test"
import { crc32, deflateRawSync } from "node:zlib"
import { readWhatsAppArchive } from "./whatsapp-archive"

const MiB = 1024 * 1024
const read = (file: File) => readWhatsAppArchive(file)
const txt = (text: string) => new File([text], "Managers.TXT")
const prefix = "3/4/26, 18:15 - Ava: "
const transcript = { name: "_chat.txt", body: prefix + "Store 2" }
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0x30, 0])
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 42])
const webp = Buffer.from("RIFF1234WEBPdata")
const pdf = Buffer.from("%PDF-1.6 test")

type Member = {
  name: string
  body: string | Buffer
  store?: boolean
  descriptor?: boolean
  declared?: number
}

// Independent, reproducible ZIP fixtures with real DEFLATE streams and CRCs.
function zip(members: Member[], corrupt?: (bytes: Buffer, central: number) => void) {
  const local: Buffer[] = [], directory: Buffer[] = []
  let offset = 0
  for (const member of members) {
    const name = Buffer.from(member.name)
    const source = Buffer.from(member.body)
    const packed = member.store ? source : deflateRawSync(source)
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(member.descriptor ? 0x808 : 0x800, 6)
    header.writeUInt16LE(member.store ? 0 : 8, 8)
    header.writeUInt16LE(name.length, 26)
    const descriptor = Buffer.alloc(16)
    descriptor.writeUInt32LE(0x08074b50)
    descriptor.writeUInt32LE(crc32(source), 4)
    descriptor.writeUInt32LE(packed.length, 8)
    descriptor.writeUInt32LE(member.declared ?? source.length, 12)
    if (!member.descriptor) descriptor.copy(header, 14, 4)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50)
    header.copy(record, 6, 4, 30)
    descriptor.copy(record, 16, 4)
    record.writeUInt32LE(offset, 42)
    directory.push(record, name)
    local.push(header, name, packed)
    offset += header.length + name.length + packed.length
    if (member.descriptor) {
      local.push(descriptor)
      offset += descriptor.length
    }
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(members.length, 8)
  end.writeUInt16LE(members.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  const bytes = Buffer.concat([...local, central, end])
  corrupt?.(bytes, offset)
  return new File([new Uint8Array(bytes)], "Export.zip")
}

test("TXT preserves local iPhone and Android evidence, chronology and separate identical reports", async () => {
  const result = await read(txt([
    "\uFEFF03/04/26, 6:05\u202fPM - Alice: Till 2: RWF 485,000",
    "Includes float",
    "3/4/26, 18:15 - You changed the group description: Store managers",
    "Unattributed continuation",
    "[03.04.2026, 18:15:12] +250 111: Count confirmed",
    prefix + "Cash: 23",
    "3/4/26, 18:15 - Ben: Cash: 23",
    prefix + "Cash: 23",
    prefix + "Cash: 23",
  ].join("\r\n")))
  assert.equal(result.skipped, 1)
  assert.deepEqual(result.messages[0], {
    timestamp: "03/04/26, 6:05\u202fPM", sender: "Alice", text: "Till 2: RWF 485,000\nIncludes float", occurrence: 1,
  })
  assert.equal(result.messages[1]?.timestamp, "03.04.2026, 18:15:12")
  assert.equal(result.messages[1]?.sender, "+250 111")
  assert.deepEqual(result.messages.map(row => row.occurrence), [1, 1, 1, 1, 2, 3])
})

test("preambles, notices and impossible timestamps cannot inherit the prior reporter", async () => {
  const { messages, skipped } = await read(txt([
    "Unattributed paste: 125",
    prefix + "ok",
    "3/4/26, 18:15 - Ben joined the group",
    "Continuation",
    "32/45/26, 18:16 - Eve: 300",
    "[3/4/26, 31:10] Ava: 321",
    prefix + "<Media omitted>",
    prefix + "This message was deleted.",
  ].join("\n")))
  assert.equal(skipped, 6)
  assert.equal(messages.length, 1)
  assert.equal(messages[0]?.text, "ok")
})

test("links only explicit markers to verified receipt formats and preserves captions", async () => {
  const body = [
    prefix + "IMG-001.JPG (file attached)",
    "cash register",
    "[1/2/26, 9:41:15 AM] Sam: \u200e<attached: Receipt 2.pdf>",
    prefix + "<attached: receipt.png>",
    prefix + "receipt.webp (file attached)",
    prefix + "See receipt.webp for details",
  ].join("\n")
  const result = await read(zip([
    { name: "Group/_chat.txt", body, descriptor: true },
    { name: "Group/Photos/IMG-001.JPG", body: jpeg, store: true },
    { name: "Group/Receipt 2.pdf", body: pdf, descriptor: true },
    { name: "receipt.png", body: png },
    { name: "receipt.webp", body: webp },
  ]))
  assert.equal(result.skipped, 0)
  assert.match(result.messages[0]!.text, /\ncash register$/)
  assert.deepEqual(result.messages.map(row => row.attachment), [
    { name: "IMG-001.JPG", mime: "image/jpeg", data: jpeg.toString("base64") },
    { name: "Receipt 2.pdf", mime: "application/pdf", data: pdf.toString("base64") },
    { name: "receipt.png", mime: "image/png", data: png.toString("base64") },
    { name: "receipt.webp", mime: "image/webp", data: webp.toString("base64") },
    undefined,
  ])
})

test("missing, ambiguous and mismatched media leave a warning and no attached bytes", async () => {
  const body = ["one.pdf", "absent.jpg", "sound.mp3", "../real.jpg", "two.png"].map(name =>
    prefix + "<attached: " + name + ">").join("\n") + "\n<attached: real.jpg>"
  const result = await read(zip([
    { ...transcript, body }, { name: "one.pdf", body: jpeg }, { name: "sound.mp3", body: "sound" },
    { name: "real.jpg", body: jpeg }, { name: "two.png", body: png },
  ]))
  assert.equal(result.messages.length, 5)
  assert.equal(result.skipped, 6)
  assert.ok(result.messages.every(row => !row.attachment))
  assert.equal((await read(txt(prefix + "file.pdf (file attached)"))).skipped, 1)
})

test("rejects unsafe paths, ambiguous transcripts and colliding Unicode or case-insensitive names", async () => {
  for (const name of ["../evil.jpg", "/tmp/file.jpg", "C:\\file.jpg", "a//b.pdf", "a/../b.jpg", "bad\0.pdf", "evil\u202e.jpg"]) {
    await assert.rejects(read(zip([transcript, { name, body: jpeg }])), /ZIP/)
  }
  for (const [first, second] of [["a/x.jpg", "b/X.JPG"], ["é.jpg", "e\u0301.jpg"]] as const) {
    await assert.rejects(read(zip([transcript, { name: first, body: jpeg }, { name: second, body: jpeg }])), /ZIP/)
  }
  await assert.rejects(read(zip([transcript, { ...transcript, name: "two.txt" }])), /one WhatsApp/)
  await assert.rejects(read(zip([{ name: "photo.jpg", body: jpeg }])), /one WhatsApp/)
})

test("bad checksums, encrypted entries, symlinks, mismatched names and invalid offsets fail closed", async () => {
  const corruptions: ((bytes: Buffer, central: number) => void)[] = [
    bytes => { bytes[39] = bytes[39]! ^ 1 },
    (bytes, at) => { bytes[at + 8] = 1; bytes[6] = 1 },
    (bytes, at) => bytes.writeUInt32LE(0xa0000000, at + 38),
    bytes => { bytes[30] = 97 },
    (bytes, at) => bytes.writeUInt32LE(at, at + 42),
    (bytes, at) => bytes.writeUInt32LE(0xffffffff, at + 20),
    (bytes, at) => bytes.writeUInt16LE(99, at + 10),
  ]
  for (const corrupt of corruptions) {
    await assert.rejects(read(zip([{ ...transcript, store: true }], corrupt)), /ZIP/)
  }
  await assert.rejects(read(zip([{ ...transcript, descriptor: true }], (bytes, at) =>
    bytes.writeUInt32LE(2, at - 4))), /ZIP/)
  await assert.rejects(read(new File(["not a zip"], "data.zip")), /ZIP/)
})

test("declared and actual inflated limits, message counts and UTF-8 bytes fail without partial results", async () => {
  await assert.rejects(read(zip([{ ...transcript, body: "x".repeat(4 * MiB + 1), declared: 64 }])), /ZIP/)
  await assert.rejects(read(zip([{ ...transcript, declared: 4 * MiB + 1 }])), /limits/)
  await assert.rejects(read(zip([transcript, { name: "huge.jpg", body: jpeg, declared: 3 * MiB + 1 }])), /limits/)
  await assert.rejects(read(txt("x".repeat(4 * MiB + 1))), /limits/)
  await assert.rejects(read(txt(prefix + "😀".repeat(2001))), /limits/)
  await assert.rejects(read(txt((prefix + "count\n").repeat(10001))), /limits/)
  await assert.rejects(read(txt("3/4/26, 18:15 - " + "x".repeat(161) + ": hello")), /limits/)
  await assert.rejects(read(txt("hello\0there")), /Invalid/)
  await assert.rejects(read(new File([new Uint8Array([0xff])], "chat.txt")), /Invalid/)
  await assert.rejects(read(new File(["other"], "chat.csv")), /Invalid/)
})

test("base64 size is charged for every repeated reference, even if the image is read once", async () => {
  const image = Buffer.alloc(3 * MiB)
  jpeg.copy(image)
  const body = (prefix + "till.jpg (file attached)\n").repeat(5)
  await assert.rejects(read(zip([{ ...transcript, body }, { name: "till.jpg", body: image }])), /limits/)
})
