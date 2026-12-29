"use client"

import Link from "next/link"
import { useRouter, useSearchParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { useErpSession } from "@lumiere/erp-session"
import { useOperatingCompanyId } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useTranslation } from "@lumiere/i18n"
import { AssistantGuideViewer } from "@lumiere/ui"
import { Button } from "@lumiere/ui/components/button"
import { PageSkeleton } from "@lumiere/ui/components/skeleton"
import { DashboardHeader } from "@lumiere/ui/pages/dashboard-header"
import { useUnsavedChangesGuard } from "@lumiere/ui/forms/use-unsaved-changes-guard"
import type { GuideDocument } from "@lumiere/ui/lib/assistant-guide-types"
import { useAssistantGuideConversation } from "@/lib/assistant-guide-context"
import { guideAccessRevoked, guideId as parseGuideId, guideLibraryHref, guideReturnHref, guideRevision, guideSaveRequestKey, readAssistantGuide, saveAssistantGuide, guideVerificationChoices, requestGuideVerification, recordGuideReview } from "@/lib/assistant-guides"
import { useAssistantGuideRevisions } from "@/lib/use-assistant-guide-revisions"

export function AssistantGuidePageClient({ guideId }: { guideId: string }) {
  const { organizationId, identity } = useErpSession()
  const companyId = useOperatingCompanyId(organizationId)
  const { t } = useTranslation()
  const params = useSearchParams()
  const router = useRouter()
  const conversation = useAssistantGuideConversation()
  const revisionRaw = params.get("revision")
  const revision = revisionRaw === null ? undefined : guideRevision(revisionRaw)
  const companyParam = params.get("companyId")
  const scope = `${identity ?? ""}:${organizationId}:${companyId}:${guideId}:${revision ?? "head"}`
  const currentScope = useRef(scope)
  currentScope.current = scope
  const sequence = useRef(0)
  const [state, setState] = useState<{ scope: string; document: GuideDocument } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [verificationUnavailable, setVerificationUnavailable] = useState(false)
  const retryVerification = useRef<(() => void) | null>(null)
  const verificationRead = useRef(0)
  const navigationGuard = useUnsavedChangesGuard(dirty, saving)
  const guide = state?.scope === scope ? state.document : null
  const revisions = useAssistantGuideRevisions(guide, scope)
  const latestDocument = useRef(guide)
  latestDocument.current = guide
  const inCompany = Boolean(companyId && (!companyParam || companyParam === String(companyId)))

  useEffect(() => {
    const epoch = ++sequence.current
    const controller = new AbortController()
    setState(null)
    setError(null)
    setBusy(false)
    setVerificationUnavailable(false)
    if (!inCompany || !companyId || !parseGuideId(guideId) || revision === null) return
    // Discover an unpinned link once; focus checks must retain its exact revision.
    let loadedRevision = revision
    const load = async () => {
      const attempt = ++verificationRead.current
      const pinnedRevision = latestDocument.current?.revision ?? loadedRevision
      const reference = { guideId, ...(pinnedRevision === undefined ? {} : { revision: pinnedRevision }) }
      try {
        const document = await readAssistantGuide(reference, String(companyId), controller.signal)
        if (!controller.signal.aborted && attempt === verificationRead.current && epoch === sequence.current && currentScope.current === scope) {
          loadedRevision = document.revision
          setState({ scope, document }); setVerificationUnavailable(false); setError(null)
        }
      } catch (cause) {
        if (attempt === verificationRead.current && !controller.signal.aborted) throw cause
      }
    }
    setBusy(true)
    void load().catch((cause) => {
      if (!controller.signal.aborted && epoch === sequence.current) setError(cause instanceof Error ? cause.message : "The guide is unavailable.")
    }).finally(() => { if (epoch === sequence.current) setBusy(false) })
    const revalidate = () => {
      void load().catch((cause) => {
        if (!controller.signal.aborted && epoch === sequence.current && currentScope.current === scope) {
          if (guideAccessRevoked(cause)) setState(null)
          else setVerificationUnavailable(true)
          setError(guideAccessRevoked(cause) ? "This guide is no longer available in your current access scope." : "The guide's current access could not be checked. Your edits are retained. Retry before saving or asking a question.")
        }
      })
    }
    retryVerification.current = revalidate
    window.addEventListener("focus", revalidate)
    const interval = window.setInterval(revalidate, 30_000)
    return () => { retryVerification.current = null; controller.abort(); ++sequence.current; clearInterval(interval); window.removeEventListener("focus", revalidate) }
  }, [companyId, guideId, inCompany, revision, scope])

  const backHref = guideReturnHref(params.get("returnTo"))
  const changeRevision = (nextRevision: number) => {
    const query = new URLSearchParams(params.toString())
    query.set("revision", String(nextRevision))
    router.replace(`/documents/knowledge/${guideId}?${query}`)
  }

  const guideLabel = guide?.title?.trim() || `#${guideId}`
  const savedGuidesHref = companyId ? guideLibraryHref(String(companyId), guide?.module) : "/documents"

  return <div className="flex min-h-[calc(100dvh-5rem)] min-w-0 flex-col space-y-(--group-gap)">
    {navigationGuard}
    <DashboardHeader
      title={guideLabel}
      breadcrumbs={[
        { label: "Documents", href: "/documents" },
        { label: "Knowledge base", href: "/documents/knowledge" },
        { label: guideLabel },
      ]}
      secondaryAction={
        <>
          <Button variant="outline" size="sm" render={<Link href={backHref} />} nativeButton={false}>
            {t("aiChat.guide.backToTask", { defaultValue: "Back to task" })}
          </Button>
          <Button variant="outline" size="sm" render={<Link href={savedGuidesHref} />} nativeButton={false}>
            {t("aiChat.guide.savedGuides", { defaultValue: "Saved guides" })}
          </Button>
        </>
      }
    />
    {!inCompany ? (
      <div role="alert" className="rounded-(--panel-radius) border border-warning/35 bg-warning/8 px-4 py-3 text-sm text-foreground">
        {t("aiChat.guide.chooseCompany", { defaultValue: "Select the company this guide belongs to before opening it." })}
      </div>
    )
      : !parseGuideId(guideId) || revision === null ? (
        <div role="alert" className="rounded-(--panel-radius) border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive">
          {t("aiChat.guide.invalidReference", { defaultValue: "This guide link is invalid." })}
        </div>
      )
      : guide ? <div className="flex h-[calc(100dvh-10rem)] min-h-96 flex-col overflow-hidden rounded-(--panel-radius) border border-border bg-card">
        <AssistantGuideViewer document={guide} {...revisions} busy={busy} error={error} onDirtyChange={setDirty}
          onLoadVerificationChoices={async()=>{
            const epoch=sequence.current
            if(verificationUnavailable || currentScope.current!==scope)throw new Error("Reopen the current guide before selecting evidence.")
            const choices=await guideVerificationChoices(guide)
            if(epoch!==sequence.current || currentScope.current!==scope)throw new Error("The company changed. Reopen the guide before selecting evidence.")
            return choices
          }}
          onRequestVerification={async(input)=>{
            const epoch=sequence.current
            if(verificationUnavailable || currentScope.current!==scope)throw new Error("Reopen the current guide before requesting review.")
            setBusy(true)
            try{
              const document=await requestGuideVerification(guide,input)
              if(epoch!==sequence.current || currentScope.current!==scope)throw new Error("The company changed. Reopen the guide to check its review.")
              ++verificationRead.current;latestDocument.current=document;setState({scope,document})
            }finally{if(epoch===sequence.current)setBusy(false)}
          }}
          onRecordReview={async(input)=>{
            const epoch=sequence.current
            if(verificationUnavailable || currentScope.current!==scope)throw new Error("Reopen the current guide before reviewing.")
            setBusy(true)
            try{
              const document=await recordGuideReview(guide,input)
              if(epoch!==sequence.current || currentScope.current!==scope)throw new Error("The company changed. Reopen the guide to check its review.")
              ++verificationRead.current;latestDocument.current=document;setState({scope,document})
            }finally{if(epoch===sequence.current)setBusy(false)}
          }}
          verificationUnavailable={verificationUnavailable} onRetryVerification={() => retryVerification.current?.()}
          onRevisionChange={changeRevision}
          onAsk={conversation.ready ? async (question, draftOverride) => {
            const epoch = sequence.current
            if (verificationUnavailable) throw new Error("Retry the guide access check before asking.")
            await readAssistantGuide(guide, guide.companyId)
            if (epoch !== sequence.current || currentScope.current !== scope) throw new Error("The company changed. Reopen the guide before asking.")
            const answer = await conversation.ask(guide, question, draftOverride)
            if (epoch !== sequence.current || currentScope.current !== scope) throw new Error("The conversation scope changed.")
            return answer
          } : undefined}
          onSave={async (draft, expectedRevision) => {
            const epoch = sequence.current
            if (verificationUnavailable) throw new Error("Retry the guide access check before saving.")
            if (currentScope.current !== scope || draft.companyId !== String(companyId)) throw new Error("The company changed. Reopen the guide before saving.")
            const reference = { guideId, revision: expectedRevision ?? guide.revision }
            setSaving(true)
            try {
              const document = await saveAssistantGuide(draft, guideSaveRequestKey(draft, reference), reference)
              if (epoch !== sequence.current || currentScope.current !== scope) throw new Error("The company changed while saving. Reopen the guide to check its revision.")
              ++verificationRead.current
              latestDocument.current = document
              setState({ scope, document })
              setDirty(false)
              setSaving(false)
              // Let registered navigation-guard state observe the acknowledged save first.
              window.setTimeout(() => {
                if (currentScope.current === scope) changeRevision(document.revision)
              }, 0)
              return document
            } finally { setSaving(false) }
          }} />
      </div>
      : error ? (
        <div className="space-y-3 rounded-(--panel-radius) border border-destructive/30 bg-destructive/5 p-(--panel-padding)">
          <p role="alert" className="text-sm text-destructive">{error}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => retryVerification.current?.()}>
            {t("aiChat.guide.retryAccess", { defaultValue: "Retry access check" })}
          </Button>
        </div>
      )
      : (
        <PageSkeleton
          kind="record"
          aria-label={t("aiChat.guide.loading", { defaultValue: "Loading the guide in your current access scope…" })}
        />
      )}
  </div>
}
