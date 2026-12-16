import assert from "node:assert/strict"
import test from "node:test"
import { checkedPaymentReview, paymentFileChoices } from "./payment-review"

const file = { documentId: "9007199254740993", versionId: "54", versionNumber: 2, fileName: "receipt.pdf", checksum: "b".repeat(64) }
const hash = "sha256:" + "a".repeat(64)
const payment = { paymentId: "61", revisionHash: hash, reference: "T-1", settlement: 72, currencyId: "7", partnerId: "8" }

test("payment source picker is company-specific and excludes locked, discarded and linked drafts", () => {
  const row = { id: file.documentId, organizationId: 7, companyId: 4, isDeleted: false, isLocked: false, currentVersionId: 54, fileName: file.fileName, versionCount: 2, url: "/api/documents/blobs/object/7/eu/a" }
  const rejected = [{ companyId: 5 }, { organizationId: 8 }, { isLocked: true }, { isDeleted: true }, { resId: 10 }, { url: "https://example.com" }, { id: Number(file.documentId) }]
  assert.deepEqual(paymentFileChoices([row,...rejected.map((edit) => ({...row,...edit}))], 7, 4n), [{ value: file.documentId, label: "receipt.pdf · v2" }])
})

test("payment review requires the exact task fingerprint, full-width unique IDs and complete checksums", () => {
  const result = { payment, files: [file] }
  assert.deepEqual(checkedPaymentReview(result, "61", hash), result)
  assert.throws(() => checkedPaymentReview(result, "62", hash))
  assert.throws(() => checkedPaymentReview(result, "61", "sha256:" + "f".repeat(64)))
  for (const files of [[file, file], [{...file, versionId:"00"}], [{...file, checksum:""}], [{...file, documentId:Number(file.documentId)}]]) {
    assert.throws(() => checkedPaymentReview({payment,files}, "61", hash))
  }
})
