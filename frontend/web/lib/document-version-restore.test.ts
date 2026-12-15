import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import test from "node:test"
import { stdbParamsToJson } from "@lumiere/stdb/stdb-params-json"
import {
  documentRegistrationSchema, documentVersionParams, prepareDocumentSubmission,
  resumeDocumentSubmission, type DocumentRegistration, type DocumentUploadReceipt,
} from "./document-upload-receipts"
import { restoreDocumentVersion, reviewDocumentRestore } from "./document-version-restore"
import { DocumentViewerError, type DocumentViewerFetch } from "./document-viewer"

const originalBytes = "Approved terms"
const checksum = createHash("sha256").update(originalBytes).digest("hex")
const prefix = "/api/documents/blobs/object/7/eu/"
const original = {
  id: "9007199254740993", versionNumber: 1, isCurrent: false, documentId: "9", organizationId: "7",
  fileName: "agreement.txt", fileSize: originalBytes.length, mimetype: "text/plain", checksum,
  url: prefix + "a".repeat(32),
}
const current = {
  ...original, id: "9007199254740994", versionNumber: 2, isCurrent: true,
  url: prefix + "b".repeat(32), checksum: "b".repeat(64),
}
const documentRow = {
  ...current, id: "9", name: "Agreement", companyId: "3", currentVersionId: current.id,
  versionCount: current.versionNumber, isDeleted: false,
}
const request = {
  documentId: "9", versionId: original.id, scope: { companyId: 3n, organizationId: 7n },
  signal: new AbortController().signal,
}
const reason = "Reinstate supplier terms"
const registration = {
  name: original.fileName, versionDocumentId: "9", restoreFromVersionId: original.id,
  restoreBaseVersionId: current.id, changesDescription: reason, tagIds: [], isFavorite: false,
}
const receipt: DocumentUploadReceipt = {
  fileSaved: true, bytesUploaded: true, documentId: "9", versionId: "9007199254740995",
  registration, checksum, registrationState: "registered", indexing: "pending",
  fileName: original.fileName, mimetype: original.mimetype, fileSize: String(original.fileSize),
  url: prefix + "c".repeat(32), submissionId: "d".repeat(32), objectKey: "org-7/eu/" + "c".repeat(32),
}

function reader(options: {
  document?: unknown
  versions?: unknown[]
  download?: () => Response
} = {}): DocumentViewerFetch {
  return async (url, init) => {
    assert.equal(init.cache, "no-store")
    if (url === "/api/query/documents?organizationId=7&companyId=3") {
      return Response.json({ data: [options.document ?? documentRow] })
    }
    if (url === "/api/query/document-versions?organizationId=7&companyId=3") {
      return Response.json({ data: options.versions ?? [current, original] })
    }
    assert.equal(url, original.url + "?sha256=" + checksum)
    return options.download?.() ?? new Response(originalBytes, { headers: { "content-type": original.mimetype } })
  }
}

test("confirmation reopens the exact bytes with a new object and both full-width version IDs", async () => {
  const review = await reviewDocumentRestore({ ...request, fetcher: reader() })
  const result = await restoreDocumentVersion({
    ...request, review, reason, fetcher: reader(), assertCurrent() {},
    async submit(file, submitted, residency) {
      assert.equal(await file.text(), originalBytes)
      assert.equal(file.name, original.fileName)
      assert.equal(file.type, original.mimetype)
      assert.equal(residency, "eu")
      assert.deepEqual(submitted, registration)
      const pointer = await prepareDocumentSubmission(file, submitted, residency)
      const second = await prepareDocumentSubmission(file, { ...submitted, restoreBaseVersionId: "55" }, residency)
      assert.notEqual(pointer.requestHash, second.requestHash)
      return receipt
    },
  })
  assert.equal(result.versionId, receipt.versionId)
})

test("reload and lost responses retain the reviewed source and base without a second check-in", async () => {
  let calls = 0
  let saved: DocumentUploadReceipt = { ...receipt, documentId: null, versionId: null, registrationState: "unconfirmed" }
  const ports: Parameters<typeof resumeDocumentSubmission>[0] = {
    assertCurrent() {}, read: async () => saved,
    create: async () => assert.fail("A restore cannot create a separate document"),
    addVersion: async (target, params) => {
      assert.equal(target, "9")
      assert.deepEqual(params, {
        fileName: original.fileName, fileSize: BigInt(original.fileSize), mimetype: original.mimetype,
        url: receipt.url, checksum, changesDescription: reason, restoreFromVersionId: 9007199254740993n,
        restoreBaseVersionId: 9007199254740994n,
      })
      calls++
      saved = { ...receipt, indexing: "completed" }
      throw new Error("Lost response")
    },
    index: async () => assert.fail("A completed receipt cannot be indexed again"), changed() {},
  }
  assert.equal((await resumeDocumentSubmission(ports)).versionId, receipt.versionId)
  assert.equal((await resumeDocumentSubmission(ports)).versionId, receipt.versionId)
  assert.equal(calls, 1)
})

test("foreign, inaccessible, current, ambiguous and cross-residency versions cannot be restored", async () => {
  for (const fetcher of [
    reader({ document: { ...documentRow, companyId: "2" } }),
    reader({ document: { ...documentRow, isDeleted: true } }),
    reader({ versions: [current] }),
    reader({ versions: [current, { ...original, documentId: "10" }] }),
    reader({ versions: [current, { ...original, versionNumber: current.versionNumber }] }),
    reader({ versions: [current, { ...original, url: original.url.replace("/eu/", "/us/") }] }),
    reader({ versions: [original] }),
  ]) await assert.rejects(reviewDocumentRestore({ ...request, fetcher }), DocumentViewerError)
  await assert.rejects(reviewDocumentRestore({ ...request, versionId: current.id, fetcher: reader() }), DocumentViewerError)
})

test("stale bases, altered bytes, revocation or cancellation stop a restore before upload", async () => {
  const review = await reviewDocumentRestore({ ...request, fetcher: reader() })
  const next = { ...current, id: "77", versionNumber: 3, url: prefix + "d".repeat(32) }
  const controller = new AbortController()
  let revoked = false
  let calls = 0
  for (const fetcher of [
    reader({ document: { ...documentRow, currentVersionId: next.id, url: next.url }, versions: [next, original] }),
    reader({ download: () => new Response("Rejected terms", { headers: { "content-type": original.mimetype } }) }),
    reader({ download: () => new Response(null, { status: 403 }) }),
    reader({ download: () => { revoked = true; return new Response(originalBytes) } }),
    reader({ download: () => { controller.abort(); return new Response(originalBytes) } }),
  ]) {
    revoked = false
    await assert.rejects(restoreDocumentVersion({
      ...request, review, reason, fetcher, signal: controller.signal,
      assertCurrent: () => { if (revoked) throw new Error("Scope changed") },
      submit: async () => { calls++; return receipt },
    }))
  }
  assert.equal(calls, 0)
})

test("unconfirmed or unrelated registered versions never report a successful recovery", async () => {
  const review = await reviewDocumentRestore({ ...request, fetcher: reader() })
  for (const override of [
    { versionId: original.id }, { versionId: current.id }, { documentId: "10" }, { fileSaved: false },
    { url: original.url }, { checksum: current.checksum },
    { registration: { ...registration, restoreBaseVersionId: "17" } },
  ]) await assert.rejects(restoreDocumentVersion({
    ...request, review, reason, fetcher: reader(), assertCurrent() {},
    submit: async () => ({ ...receipt, ...override }),
  }), DocumentViewerError)
})

test("reject incomplete registration pairs and preserve ordinary uploads", () => {
  for (const change of [
    { restoreFromVersionId: undefined }, { restoreBaseVersionId: undefined },
    { versionDocumentId: undefined }, { changesDescription: " " }, { restoreBaseVersionId: original.id },
  ]) {
    const invalid: DocumentRegistration = { ...registration, ...change }
    assert.equal(documentRegistrationSchema.safeParse(invalid).success, false)
    assert.throws(() => documentVersionParams({ ...receipt, registration: invalid }))
  }
  const ordinary = { ...registration, restoreFromVersionId: undefined, restoreBaseVersionId: undefined }
  assert.equal(documentVersionParams({ ...receipt, registration: ordinary }).restoreFromVersionId, undefined)
})


test("the HTTP binding encodes both version references on recovery and neither on a normal check-in", () => {
  function encode(source?: string, base?: string) {
    const params = documentVersionParams({
      ...receipt, registration: { ...registration, restoreFromVersionId: source, restoreBaseVersionId: base },
    })
    return stdbParamsToJson(params, "AddDocumentVersionParams")
  }
  const recovered = encode("23", "42")
  assert.deepEqual(recovered.restore_from_version_id, { some: 23 })
  assert.deepEqual(recovered.restore_base_version_id, { some: 42 })
  const ordinary = encode()
  assert.deepEqual(ordinary.restore_from_version_id, { none: [] })
  assert.deepEqual(ordinary.restore_base_version_id, { none: [] })
  assert.throws(() => encode(original.id, current.id), /MAX_SAFE_INTEGER/)
})
