import {
  guideExportName,
  isSavedGuide,
  type GuideDocument,
  type GuideDraft,
} from "@lumiere/ui/lib/assistant-guide-types"
import {
  findDocumentSubmission,
  loadDocumentSubmissionPointers,
  prepareDocumentSubmission,
  readDocumentUploadReceipt,
  type DocumentRegistration,
  type DocumentUploadScope,
  type ReceiptStorage,
} from "./document-upload-receipts"

export function guideRegistration(draft: GuideDraft, guide: GuideDocument | null): DocumentRegistration {
  return {
    name: draft.title.trim(),
    tagIds: [],
    isFavorite: false,
    metadata: JSON.stringify({
      origin: "assistant",
      module: draft.module.trim(),
      originMessageId: draft.originMessageId,
      runId: draft.runId,
      guideId: guide?.guideId,
      guideRevision: guide?.revision,
    }),
  }
}

/** A local pointer only selects a receipt to reauthorize. Never trust a cached document id. */
export async function readFiledGuide(
  scope: DocumentUploadScope,
  draft: GuideDraft | GuideDocument,
  signal: AbortSignal,
  storage: ReceiptStorage = window.localStorage,
): Promise<string | undefined> {
  const guide = isSavedGuide(draft) ? draft : null
  if (
    signal.aborted ||
    !scope.actorId ||
    String(scope.companyId) !== draft.companyId ||
    (!guide && !draft.originMessageId && !draft.runId)
  )
    return
  const filename = guideExportName(draft.title) + ".md"
  const pointers = loadDocumentSubmissionPointers(storage, scope).filter(
    (pointer) => !pointer.intentKey && pointer.fileName === filename,
  )
  if (!pointers.length) return
  const file = new File([draft.markdown], filename, { type: "text/markdown" })
  const registration = guideRegistration(draft, guide)
  const candidate = await prepareDocumentSubmission(file, registration)
  const pointer = findDocumentSubmission(pointers, candidate)
  if (!pointer || signal.aborted) return
  const receipt = await readDocumentUploadReceipt(scope, pointer)
  if (
    signal.aborted ||
    !receipt?.fileSaved ||
    receipt.registrationState !== "registered" ||
    receipt.indexing === "superseded" ||
    receipt.registration.versionDocumentId ||
    receipt.fileName !== filename ||
    receipt.fileSize !== String(file.size) ||
    receipt.registration.name !== registration.name ||
    receipt.registration.metadata !== registration.metadata
  )
    return
  return receipt.documentId ?? undefined
}
