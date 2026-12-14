import assert from "node:assert/strict"
import test from "node:test"
import type { GuideDocument } from "@lumiere/ui/lib/assistant-guide-types"
import { guideRegistration, readFiledGuide } from "./assistant-guide-archive"
import {
  prepareDocumentSubmission,
  saveDocumentSubmissionPointer,
  type DocumentUploadReceipt,
} from "./document-upload-receipts"

const guide: GuideDocument = {
  draftKey: "chat-1",
  guideId: "40",
  companyId: "3",
  module: "inventory",
  revision: 1,
  reviewState: "draft",
  title: "Count / review",
  markdown: "# Check quantities",
  sources: [],
}
const owner = { organizationId: 7n, companyId: 3n, actorId: "count-planner" }
async function setup() {
  const values = new Map<string, string>()
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem(key: string, value: string) {
      values.set(key, value)
    },
  }
  const file = new File([guide.markdown], "Count  review.md", { type: "text/markdown" })
  const registration = guideRegistration(guide, guide)
  const pointer = await prepareDocumentSubmission(file, registration)
  saveDocumentSubmissionPointer(storage, owner, pointer)
  const key = "7/default/" + "d".repeat(32)
  const receipt: DocumentUploadReceipt = {
    submissionId: pointer.submissionId,
    checksum: pointer.checksum,
    objectKey: "org-" + key,
    url: "/api/documents/blobs/object/" + key,
    fileName: file.name,
    fileSize: String(file.size),
    mimetype: file.type,
    fileSaved: true,
    bytesUploaded: true,
    registration,
    registrationState: "registered",
    documentId: "9007199254740993",
    indexing: "completed",
  }
  return { controller: new AbortController(), storage, receipt }
}

test("reopening a matching guide reauthorizes exactly one scoped receipt without a new upload", async (t) => {
  const { storage, receipt, controller } = await setup()
  const read = t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "/api/documents/blobs/receipt?companyId=3&submissionId=" + receipt.submissionId)
    assert.equal(init.cache, "no-store")
    return Response.json(receipt)
  })
  for (const change of [
    { revision: 2 },
    { guideId: "50" },
    { module: "sales" },
    { markdown: "Changed" },
    { title: "New" },
  ]) {
    assert.equal(await readFiledGuide(owner, { ...guide, ...change }, controller.signal, storage), undefined)
  }
  for (const change of [{ organizationId: 8n }, { companyId: 4n }, { actorId: "other" }]) {
    assert.equal(await readFiledGuide({ ...owner, ...change }, guide, controller.signal, storage), undefined)
  }
  assert.equal(read.mock.callCount(), 0)
  assert.equal(await readFiledGuide(owner, guide, controller.signal, storage), receipt.documentId)
  assert.equal(read.mock.callCount(), 1)
})

test("superseded, unconfirmed, mismatched and revoked receipts cannot restore a file link", async (t) => {
  const { storage, receipt, controller } = await setup()
  const check = () => readFiledGuide(owner, guide, controller.signal, storage)
  let response: Response
  t.mock.method(globalThis, "fetch", async () => response)
  for (const change of [
    { indexing: "superseded" },
    { registrationState: "unconfirmed", documentId: null },
    { fileSaved: false },
    { registration: { ...receipt.registration, metadata: "{}" } },
  ]) {
    response = Response.json({ ...receipt, ...change })
    assert.equal(await check(), undefined)
  }
  response = new Response(null, { status: 404 })
  assert.equal(await check(), undefined)
  response = new Response(null, { status: 403 })
  await assert.rejects(check())
  response = Response.json({ ...receipt, checksum: "0".repeat(64) })
  await assert.rejects(check())
})

test("an account switch during the receipt request discards the old result", async (t) => {
  const { storage, receipt, controller } = await setup()
  t.mock.method(globalThis, "fetch", async () => {
    controller.abort()
    return Response.json(receipt)
  })
  assert.equal(await readFiledGuide(owner, guide, controller.signal, storage), undefined)
})
