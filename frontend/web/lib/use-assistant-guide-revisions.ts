"use client"

import { useEffect, useState } from "react"
import { guideRegistration, readFiledGuide } from "./assistant-guide-archive"
import { useQuery } from "@tanstack/react-query"
import { isSavedGuide, type GuideDocument, type GuideDraft } from "@lumiere/ui/lib/assistant-guide-types"
import { moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { useErpSession } from "@lumiere/erp-session"
import { assistantGuideHistory, guideId, readAssistantGuide } from "./assistant-guides"
import { useManagedDocumentUpload } from "./use-managed-document-upload"

export function useAssistantGuideRevisions(document: GuideDraft | GuideDocument | null, scope: string) {
  const guide = document && isSavedGuide(document) ? document : null
  const { organizationId, identity } = useErpSession()
  const companyId = guideId(document?.companyId)
  const uploads = useManagedDocumentUpload(BigInt(organizationId ?? 0), BigInt(companyId ?? 0), {
    enabled: Boolean(document && companyId),
    contextKey: JSON.stringify([scope, document?.draftKey, guide?.guideId, guide?.revision]),
    listReceipts: false,
  })
  const [filed, setFiled] = useState<{ document: GuideDraft; scope: string; id: string }>()
  const canFile = uploads.canCreate
  useEffect(() => {
    setFiled(undefined)
    if (!document || !companyId || !organizationId || !identity || !canFile) return
    const controller = new AbortController()
    const owner = { organizationId: BigInt(organizationId), companyId: BigInt(companyId), actorId: identity }
    void readFiledGuide(owner, document, controller.signal)
      .then((id) => {
        if (id && !controller.signal.aborted) setFiled({ document, scope, id })
      })
      .catch(() => {
        // A missing or unreadable receipt is not evidence that a document exists.
        // Keep the normal recovery action available with the same submission key.
      })
    return () => controller.abort()
  }, [scope, document, companyId, organizationId, identity, canFile])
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
    const receipt = await uploads.submit(file, guideRegistration(draft, guide))
    uploads.assertCurrent("create")
    if (!receipt.fileSaved || receipt.registrationState !== "registered" || !receipt.documentId) {
      throw new Error("Document registration is unconfirmed. Keep your draft and retry.")
    }
    if (receipt.indexing === "superseded")
      throw new Error("The filed copy has changed. Check its history in Documents.")
    return receipt.documentId
  }
  return {
    history: historyState?.status === "ready" ? query.data : undefined,
    historyState,
    filedDocumentId: canFile && filed?.document === document && filed?.scope === scope ? filed.id : undefined,
    onAuthorizeExport,
    onArchive: uploads.canCreate ? onArchive : undefined,
  }
}
