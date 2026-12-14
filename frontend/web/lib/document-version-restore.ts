import {
  DocumentViewerError, readDocumentViewerFile, readDocumentViewerManifest,
  type DocumentViewerFetch, type DocumentViewerScope, type DocumentViewerSource,
} from "./document-viewer"
import type { DocumentRegistration, DocumentUploadReceipt } from "./document-upload-receipts"

type RestoreRequest = {
  scope: DocumentViewerScope
  documentId: string
  versionId: string
  fetcher: DocumentViewerFetch
  signal: AbortSignal
}

type Revision = DocumentViewerSource & { versionId: string; versionNumber: number }

export type RestoreReview = {
  original: Revision
  base: Revision
  residency: string
}

function complete(source: DocumentViewerSource | undefined): source is Revision {
  return Boolean(source?.versionId && source.versionNumber)
}

export async function reviewDocumentRestore(request: RestoreRequest): Promise<RestoreReview> {
  const { scope } = request
  if (!scope.companyId) throw new DocumentViewerError("denied")
  const manifest = await readDocumentViewerManifest({ ...request, includeVersions: true })
  const original = manifest.source
  const base = manifest.versions.find((source) => source.isCurrent)
  if (!complete(original) || !complete(base) || original.isCurrent ||
    original.versionNumber >= base.versionNumber ||
    new Set(manifest.versions.map((item) => item.versionNumber)).size !== manifest.versions.length) {
    throw new DocumentViewerError("unavailable")
  }
  // Restrict copies to the original managed residency. An unrecognized value
  // would otherwise fall back to the default region at upload reservation.
  const residency = original.url.split("/")[6]
  if (!residency || !/^[a-z0-9-]{1,32}$/.test(residency) || base.url.split("/")[6] !== residency) {
    throw new DocumentViewerError("unavailable")
  }
  return { original, base, residency }
}

function sameRevision(a: Revision, b: Revision): boolean {
  return a.versionId === b.versionId && a.documentId === b.documentId &&
    a.versionNumber === b.versionNumber && a.checksum === b.checksum &&
    a.url === b.url && a.size === b.size && a.mimeType === b.mimeType && a.fileName === b.fileName
}

/** Recheck before copying, then let the reducer check the same base at commit. */
export async function restoreDocumentVersion(request: RestoreRequest & {
  review: RestoreReview
  reason: string
  assertCurrent(): void
  submit(file: File, registration: DocumentRegistration, residency: string): Promise<DocumentUploadReceipt>
}): Promise<DocumentUploadReceipt> {
  const { reason, assertCurrent, signal } = request
  const check = () => { signal.throwIfAborted(); assertCurrent() }
  check()
  if (!reason.trim() || new TextEncoder().encode(reason).length > 8_000) {
    throw new DocumentViewerError("invalid")
  }
  const { original, base, residency } = await reviewDocumentRestore(request)
  check()
  if (!sameRevision(original, request.review.original) || !sameRevision(base, request.review.base)) {
    throw new DocumentViewerError("integrity")
  }
  const { blob } = await readDocumentViewerFile(original, request.fetcher, signal)
  check()
  const file = new File([blob], original.fileName, { type: original.mimeType })
  const receipt = await request.submit(file, {
    name: file.name,
    tagIds: [],
    isFavorite: false,
    versionDocumentId: request.documentId,
    changesDescription: reason.trim(),
    restoreFromVersionId: original.versionId,
    restoreBaseVersionId: base.versionId,
  }, residency)
  check()
  if (!receipt.fileSaved || receipt.registrationState !== "registered" ||
    receipt.documentId !== request.documentId || !receipt.versionId ||
    receipt.versionId === original.versionId || receipt.versionId === base.versionId ||
    receipt.checksum !== original.checksum || receipt.url === original.url ||
    receipt.registration.versionDocumentId !== request.documentId ||
    receipt.registration.restoreFromVersionId !== original.versionId ||
    receipt.registration.restoreBaseVersionId !== base.versionId ||
    receipt.registration.changesDescription !== reason.trim()) {
    throw new DocumentViewerError("integrity")
  }
  return receipt
}
