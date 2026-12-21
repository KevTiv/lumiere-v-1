"use client"

import { useEffect, useMemo, useRef } from "react"
import {
  fetchAiActionDraftPayload, useApproveAiActionDraft, useRejectAiActionDraft, useUpdateAiActionDraftParams,
} from "@lumiere/query-hooks/hooks/ai-action-drafts"
import type { ChatActionDraftPayload } from "@lumiere/ui/lib/ai-chat-types"
import { AiActionDraftOutcomeUnknown } from "@lumiere/query-hooks/hooks/ai-action-draft-result"
import { canAccessDraft, type DraftOperation, type draftPermissions } from "./assistant-permissions"

type Draft = ChatActionDraftPayload
type Access = ReturnType<typeof draftPermissions>

/** Chat and the inbox expose exactly the same actions. Revalidate retained
 * callbacks before dispatch and before returning an asynchronous readback. */
export function useAssistantDraftActions(
  organizationId: number, companyId: number | null | undefined, scopeKey: string | null,
  access: Access, onObserved?: (draft: Draft, operation: DraftOperation) => void,
) {
  const company = companyId ?? 0
  const { mutateAsync: approve } = useApproveAiActionDraft(organizationId, company)
  const { mutateAsync: reject } = useRejectAiActionDraft(organizationId, company)
  const { mutateAsync: edit } = useUpdateAiActionDraftParams(organizationId, company)
  const live = useRef({ active: true, scopeKey, access })
  live.current = { ...live.current, scopeKey, access }
  useEffect(() => {
    live.current.active = true
    return () => { live.current.active = false }
  }, [])

  return useMemo(() => {
    const bound = Boolean(scopeKey && organizationId > 0 && company > 0)
    async function run(draft: Draft, operation: DraftOperation, reason?: string) {
      const permitted = () => {
        const current = live.current
        return current.active && bound && current.scopeKey === scopeKey &&
          canAccessDraft(current.access, company, draft, operation)
      }
      if (!permitted()) throw new Error("Draft access changed. Reopen the draft.")
      const target = { draftId: draft.draftId, companyId: company }
      const observed = operation === "read" ? await fetchAiActionDraftPayload(organizationId, company, draft.draftId)
        : operation === "approve" ? await approve(target)
        : operation === "reject" ? await reject({ ...target, reason })
        : await edit({ ...target, paramsJson: JSON.stringify(draft.paramsJson), summary: draft.summary })
      if (!permitted() || observed.draftId !== draft.draftId || observed.companyId !== company) {
        if (operation !== "read") throw new AiActionDraftOutcomeUnknown()
        throw new Error("Draft access changed. Reopen the draft.")
      }
      onObserved?.(observed, operation)
      return observed
    }
    return {
      onApprove: bound && access.review ? (draft: Draft) => run(draft, "approve") : undefined,
      onReject: bound && access.review ? (draft: Draft, reason?: string) => run(draft, "reject", reason) : undefined,
      onUpdateDraft: bound && access.review ? (draft: Draft) => run(draft, "edit") : undefined,
      onRefresh: bound && access.read ? (draft: Draft) => run(draft, "read") : undefined,
    }
  }, [access.read, access.review, approve, company, edit, onObserved, organizationId, reject, scopeKey])
}
