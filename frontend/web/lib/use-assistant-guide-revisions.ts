"use client"

import { useQuery } from "@tanstack/react-query"
import { isSavedGuide, type GuideDocument, type GuideDraft } from "@lumiere/ui/lib/assistant-guide-types"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { useErpSession } from "@lumiere/erp-session"
import { assistantGuideHistory, guideId, readAssistantGuide } from "./assistant-guides"
import { useManagedDocumentUpload } from "./use-managed-document-upload"

export function useAssistantGuideRevisions(document: GuideDraft | GuideDocument | null, scope: string) {
  const guide = document && isSavedGuide(document) ? document : null
  const { organizationId } = useErpSession()
  const companyId = guideId(document?.companyId)
  const uploads = useManagedDocumentUpload(BigInt(organizationId ?? 0), BigInt(companyId ?? 0), {
    enabled: Boolean(document && companyId),
    contextKey: JSON.stringify([scope, document?.draftKey, guide?.guideId, guide?.revision]),
    listReceipts: false,
  })
  const query = useQuery({
    queryKey: ["assistant-guide-revisions", scope, guide?.guideId, guide?.revision, guide?.headRevision],
    enabled: guide !== null,
    queryFn: ({ signal }) => {
      if (!guide) throw new Error("Open a saved guide to load its revisions.")
      return assistantGuideHistory(
        { guideId: guide.guideId, revision: guide.revision },
        guide.companyId,
        signal,
      )
    },
    retry: false,
  })
  const historyState = guide ? moduleQueryState(query) : undefined
  const onAuthorizeExport = async () => {
    if (guide) await readAssistantGuide(guide, guide.companyId)
  }

  const onArchive = async (draft: GuideDraft, file: File) => {
    uploads.assertCurrent("create")
    if (!document || draft.companyId !== companyId || draft.draftKey !== document.draftKey) {
      throw new Error("Reopen the document in its original company before saving.")
    }
    const metadata = JSON.stringify({
      origin: "assistant",
      module: draft.module,
      originMessageId: draft.originMessageId,
      runId: draft.runId,
      guideId: guide?.guideId,
      guideRevision: guide?.revision,
    })
    // The DMS accepts Markdown. HTML remains inert fenced source inside the Markdown file.
    const receipt = await uploads.submit(file, { name: draft.title, tagIds: [], isFavorite: false, metadata })
    uploads.assertCurrent("create")
    if (!receipt.fileSaved || receipt.registrationState !== "registered" || !receipt.documentId) {
      throw new Error("Document registration is unconfirmed. Keep your draft and retry.")
    }
    return receipt.documentId
  }
  return {
    history: historyState?.status === "ready" ? query.data : undefined,
    historyState,
    onAuthorizeExport,
    onArchive: uploads.canCreate ? onArchive : undefined,
  }
}
