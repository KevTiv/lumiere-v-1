"use client"

import { useEffect, useId, useMemo, useRef, useState } from "react"
import DOMPurify from "dompurify"
import { BookOpen, Download, ExternalLink, FileText, Loader2, Pencil, Save } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Textarea } from "../components/textarea"
import { Input } from "../components/input"
import { MarkdownView } from "../components/markdown-view"
import { Dialog, DialogDescription, DialogSkeleton, DialogTitle } from "../components/dialog"
import { ErpModalBody, ErpModalContent } from "../components/erp-modal"
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../components/alert-dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import { cn } from "../lib/utils"
import type { ModuleDataState } from "../lib/module-data-state"
import { ModuleDataNotice } from "../pages/module-data-notice"
import { extractGuideFence, extractGuideHtmlDerivative, guideExportName, isSavedGuide, safeGuideHref } from "../lib/assistant-guide-types"
import type { GuideDocument, GuideDraft, GuideReference, GuideRevisionSummary } from "../lib/assistant-guide-types"
import type { GuideReviewInput, GuideVerificationInput, GuideVerificationChoice } from "../lib/assistant-guide-types"
import { GuideChangeReview } from "./guide-change-review"
import { GuideVerificationActions } from "./guide-verification-actions"

export interface AssistantGuideViewerProps {
  document: GuideDraft | GuideDocument
  onAuthorizeExport?: () => Promise<void>
  filedDocumentId?: string
  onArchive?: (draft: GuideDraft, file: File) => Promise<string>
  onSave?: (draft: GuideDraft, expectedRevision?: number) => Promise<GuideDocument | void>
  onAsk?: (question: string, draftOverride?: GuideDraft) => Promise<string | void>
  onLoadVerificationChoices?: () => Promise<GuideVerificationChoice[]>
  onRequestVerification?: (input: GuideVerificationInput) => Promise<void>
  onRecordReview?: (input: GuideReviewInput) => Promise<void>
  onOpenFullPage?: (reference?: GuideReference) => void
  history?: GuideRevisionSummary[]
  historyState?: ModuleDataState
  onRevisionChange?: (revision: number) => void | Promise<void>
  onDirtyChange?: (dirty: boolean) => void
  moduleOptions?: readonly { value: string; label: string }[]
  busy?: boolean
  verificationUnavailable?: boolean
  onRetryVerification?: () => void
  error?: string | null
  className?: string
}

function guideDisplayLabel(value: string): string {
  return value.replace(/[_.:-]+/g, " ").replace(/\b\p{L}/gu, (letter) => letter.toUpperCase())
}

function guideDisplayTime(value: string): string {
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(time)) : value
}

/** Escape raw HTML before it reaches the existing Markdown parser. */
export function guideMarkdownWithoutHtml(markdown: string): string {
  return markdown.split(/(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/).map((part, index) => index % 2 === 1 ? part : part.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")).join("")
}

/** Static, isolated rendering: no network endpoints, forms, active content or navigation. */
export function buildGuideHtmlPreview(
  html: string,
  colorScheme: "light dark" | "light" | "dark" = "light dark",
): string {
  const safe = DOMPurify.sanitize(html, {
    WHOLE_DOCUMENT: false,
    ALLOWED_TAGS: [
      "article", "aside", "blockquote", "br", "caption", "code", "dd", "div", "dl", "dt",
      "em", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "i", "b", "li",
      "main", "mark", "ol", "p", "pre", "section", "small", "span", "strong", "sub", "sup",
      "table", "tbody", "td", "tfoot", "th", "thead", "time", "tr", "ul",
    ],
    ALLOWED_ATTR: ["colspan", "rowspan", "scope", "lang", "dir"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
  })
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="${colorScheme}"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; font-src 'none'; media-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; sandbox"><meta name="referrer" content="no-referrer"><style>:root{color-scheme:${colorScheme}}body{margin:0;padding:24px;font:15px/1.7 system-ui,sans-serif;color:light-dark(#18292d,#e9f5ef);background:light-dark(#ffffff,#1d282c);overflow-wrap:anywhere}table{width:100%;border-collapse:collapse}td,th{border:1px solid light-dark(#d4deda,#344a4d);padding:8px}th{background:light-dark(#f2f5f3,#253439)}pre,code{background:light-dark(#f2f5f3,#253439);border-radius:4px}pre{white-space:pre-wrap;padding:12px}code{padding:1px 4px}h1,h2,h3{line-height:1.3}</style></head><body>${safe}</body></html>`
}

export function AssistantGuideViewer({ document: guide, onAuthorizeExport, filedDocumentId, onArchive, onSave, onAsk, onLoadVerificationChoices, onRequestVerification, onRecordReview, onOpenFullPage, history, historyState, onRevisionChange, onDirtyChange, moduleOptions, busy = false, verificationUnavailable = false, onRetryVerification, error, className }: AssistantGuideViewerProps) {
  const { t } = useTranslation()
  const id = useId()
  const [edit, setEdit] = useState(false)
  const [title, setTitle] = useState(guide.title)
  const [module, setModule] = useState(guide.module)
  const [markdown, setMarkdown] = useState(guide.markdown)
  const [question, setQuestion] = useState("")
  const [reviewInput, setReviewInput] = useState(false)
  const [followUp, setFollowUp] = useState<string | null>(null)
  const [pending, setPending] = useState<"save" | "ask" | "archive" | "download" | null>(null)
  const [archived, setArchived] = useState<{ documentId: string; markdown: string; title: string; module: string; identity: string }>()
  const [proposal, setProposal] = useState<string>()
  const [undo, setUndo] = useState<string>()
  const [comparePrevious, setComparePrevious] = useState(false)
  const [localError, setLocalError] = useState<string | null>(null)
  const [format, setFormat] = useState<"markdown" | "html">("markdown")
  const html = useMemo(() => markdown === guide.markdown ? guide.html : extractGuideHtmlDerivative(markdown), [guide.markdown, guide.html, markdown])
  const [previewScheme, setPreviewScheme] = useState<"light dark" | "light" | "dark">("light dark")
  const [preview, setPreview] = useState<{ source: string; scheme: "light dark" | "light" | "dark"; body: string }>()
  const htmlPreview = html && preview?.source === html && preview.scheme === previewScheme ? preview.body : undefined
  const saved = isSavedGuide(guide)
  const invalidIdentity = "guideId" in guide && !saved
  const identity = JSON.stringify([guide.companyId, saved ? guide.guideId : guide.draftKey, saved ? guide.revision : null])
  const currentIdentity = useRef<string | null>(identity)
  useEffect(() => {
    currentIdentity.current = identity
    return () => { currentIdentity.current = null }
  }, [identity])
  const canSave = !invalidIdentity && Boolean(onSave) && (!saved || guide.canWrite === true)
  const previous = saved && !verificationUnavailable && (!historyState || historyState.status === "ready")
    ? history?.find((item) => item.revision === guide.revision - 1)?.markdown : undefined
  const comparing = Boolean(proposal || (comparePrevious && previous))
  const disabled = busy || pending !== null || comparing
  const dirty = title !== guide.title || module !== guide.module || markdown !== guide.markdown
  const filedId = archived && archived.identity === identity && archived.markdown === markdown &&
    archived.title === title && archived.module === module ? archived.documentId : !dirty ? filedDocumentId : undefined
  const hasPendingInput = dirty || question.trim().length > 0 || reviewInput || Boolean(proposal)
  const moduleLabel = moduleOptions?.find((option) => option.value === guide.module)?.label ?? guideDisplayLabel(guide.module)
  const filingLabel = moduleOptions?.find((option) => option.value === module)?.label ?? guideDisplayLabel(module)
  useEffect(() => { onDirtyChange?.(hasPendingInput) }, [hasPendingInput, onDirtyChange])
  useEffect(() => {
    if (typeof document === "undefined") return
    const root = document.documentElement
    const readScheme = (): "light dark" | "light" | "dark" => {
      if (root.classList.contains("dark") || root.getAttribute("data-preview-mode") === "dark") return "dark"
      if (root.classList.contains("light") || root.getAttribute("data-preview-mode") === "light") return "light"
      return "light dark"
    }
    setPreviewScheme(readScheme())
    if (typeof MutationObserver === "undefined") return
    const observer = new MutationObserver(() => setPreviewScheme(readScheme()))
    observer.observe(root, { attributes: true, attributeFilter: ["class", "data-preview-mode"] })
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (!edit && html) setPreview({ source: html, scheme: previewScheme, body: buildGuideHtmlPreview(html, previewScheme) })
  }, [html, edit, previewScheme])

  useEffect(() => {
    setTitle(guide.title)
    setModule(guide.module)
    setMarkdown(guide.markdown)
    setEdit(false)
    setLocalError(null)
    setFormat(guide.html && extractGuideHtmlDerivative(guide.markdown) ? "html" : "markdown")
    setFollowUp(null)
    setProposal(undefined)
    setUndo(undefined)
    setComparePrevious(false)
    setArchived(undefined)
    setPending(null)
  }, [identity, guide.title, guide.module, guide.markdown, guide.html])

  const labels = {
    draft: t("aiChat.guide.reviewDraft", { defaultValue: "Draft" }),
    verified: t("aiChat.guide.verified", { defaultValue: "Verified" }),
    needs_review: t("aiChat.guide.needsReview", { defaultValue: "Needs review" }),
    superseded: t("aiChat.guide.superseded", { defaultValue: "Superseded" }),
  }

  function currentDraft(): GuideDraft {
    return {
      draftKey: guide.draftKey, title: title.trim(), module: module.trim(), markdown,
      html,
      companyId: guide.companyId, sources: guide.sources, workflow: guide.workflow,
      language: guide.language, workflowVersion: guide.workflowVersion,
      originMessageId: guide.originMessageId, runId: guide.runId,
    }
  }

  async function save() {
    if (!onSave || !canSave || disabled || verificationUnavailable || !title.trim() || !module.trim() || !markdown.trim()) return
    setPending("save")
    setLocalError(null)
    try {
      const result = await onSave(currentDraft(), saved ? guide.revision : undefined)
      // Only the host's returned/published durable document can change the saved state.
      if (currentIdentity.current === identity && result && isSavedGuide(result)) setEdit(false)
    } catch (cause) {
      if (currentIdentity.current === identity) setLocalError(cause instanceof Error ? cause.message : t("aiChat.guide.saveFailed", { defaultValue: "The guide could not be saved. Your changes are retained." }))
    } finally {
      if (currentIdentity.current === identity) setPending(null)
    }
  }

  async function ask(refine = false) {
    if (!onAsk || !question.trim() || disabled || verificationUnavailable) return
    const submitted = question.trim()
    const prompt = refine
      ? `Revise the entire quoted draft following this request. Return the complete replacement in exactly one closed ${html ? "html" : "markdown"} code block. Preserve unrelated edits, evidence and caveats. Request: ${submitted}`
      : submitted
    if (refine && (!canSave || markdown.length > 12_000 || prompt.length > 2_000)) {
      setLocalError(t("aiChat.output.tooLarge"))
      return
    }
    setPending("ask")
    setLocalError(null)
    try {
      const response = dirty ? await onAsk(prompt, currentDraft()) : await onAsk(prompt)
      if (currentIdentity.current === identity) {
        if (refine) {
          const block = response && extractGuideFence(response, html ? "html" : "markdown")
          if (!response || !block) {
            setLocalError(t("aiChat.output.missing"))
            return
          }
          setFollowUp(block.summary || null)
          setProposal(html ? response : block.body)
          setEdit(false)
        } else if (typeof response === "string") setFollowUp(response)
        setQuestion((current) => current.trim() === submitted ? "" : current)
      }
    } catch (cause) {
      if (currentIdentity.current === identity) setLocalError(cause instanceof Error ? cause.message : t("aiChat.guide.askFailed", { defaultValue: "The question could not be sent. Your message is retained." }))
    } finally {
      if (currentIdentity.current === identity) setPending(null)
    }
  }

  async function exportFile(action: "archive" | "download") {
    if (disabled || verificationUnavailable || !markdown.trim()) return
    setPending(action)
    setLocalError(null)
    try {
      if (saved) await onAuthorizeExport?.()
      if (currentIdentity.current !== identity) return
      const fileName = guideExportName(title)
      if (action === "archive") {
        if (!onArchive) return
        const file = new File([markdown], `${fileName}.md`, { type: "text/markdown" })
        const documentId = await onArchive(currentDraft(), file)
        if (currentIdentity.current === identity) setArchived({ documentId, markdown, title, module, identity })
        return
      }
      const staticReport = !edit && format === "html" && html ? buildGuideHtmlPreview(html, "light dark") : undefined
      const blob = new Blob([staticReport ?? markdown], { type: staticReport ? "text/html;charset=utf-8" : "text/markdown;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const link = globalThis.document.createElement("a")
      link.href = url
      link.download = `${fileName}.${staticReport ? "html" : "md"}`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 0)
    } catch (cause) {
      if (currentIdentity.current === identity) setLocalError(cause instanceof Error ? cause.message : t("aiChat.output.exportFailed"))
    } finally {
      if (currentIdentity.current === identity) setPending(null)
    }
  }

  if (invalidIdentity) return <p role="alert" className="p-6 text-sm text-destructive">{t("aiChat.guide.invalidReference", { defaultValue: "This document reference is invalid. Reopen the guide from your library." })}</p>

  return <section className={cn("flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background", className)} aria-label={t("aiChat.guide.document", { defaultValue: "ERP guide" })} data-testid="assistant-guide-viewer">
    <header className="shrink-0 border-b border-border px-4 py-4 sm:px-6">
      <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 flex-1">
          <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground"><BookOpen className="size-3.5" aria-hidden="true" /><span>{moduleLabel}{guide.workflow ? ` / ${guideDisplayLabel(guide.workflow)}` : ""}</span></div>
          <h2 className="break-words text-base font-semibold tracking-tight">{guide.title}</h2>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" role="status">
            <span data-testid="assistant-guide-save-state">{saved ? dirty ? t("aiChat.guide.unsavedChanges", { defaultValue: "Unsaved changes" }) : t("aiChat.guide.savedRevision", { defaultValue: "Saved · revision {{revision}}", revision: guide.revision }) : t("aiChat.guide.unsavedDraft", { defaultValue: "Unsaved draft" })}</span>
            {saved ? <span>{labels[guide.reviewState]}</span> : null}
            {saved && guide.updatedAt ? <time dateTime={guide.updatedAt} suppressHydrationWarning>{guideDisplayTime(guide.updatedAt)}</time> : null}
            {saved && guide.headRevision && guide.headRevision > guide.revision ? <span>{t("aiChat.guide.historical", { defaultValue: "A newer revision is available" })}</span> : null}
          </div>
        </div>
        <div className="flex w-full shrink-0 flex-wrap items-center gap-1 sm:w-auto">
          {onOpenFullPage ? <Button variant="outline" size="sm" disabled={disabled || verificationUnavailable || hasPendingInput} onClick={() => onOpenFullPage(saved ? { guideId: guide.guideId, revision: guide.revision } : undefined)}><ExternalLink className="size-3.5" aria-hidden="true" />{saved ? t("aiChat.guide.openFullPage", { defaultValue: "Open full page" }) : t("aiChat.guide.saveOpenFullPage", { defaultValue: "Save and open full page" })}</Button> : null}
          <Button variant="ghost" size="icon-sm" disabled={disabled || verificationUnavailable || !markdown.trim() || Boolean(format === "html" && html && !htmlPreview)} onClick={() => void exportFile("download")} aria-label={format === "html" && htmlPreview ? t("aiChat.output.downloadHtml") : t("aiChat.guide.download", { defaultValue: "Download Markdown" })}><Download className="size-4" /></Button>
        </div>
      </div>
      {verificationUnavailable && onRetryVerification ? <Button className="mt-3" variant="outline" size="sm" disabled={disabled} onClick={onRetryVerification}>{t("aiChat.guide.retryAccess", { defaultValue: "Retry access check" })}</Button> : null}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        {canSave ? <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { setEdit((value) => !value); setFormat(edit && html ? "html" : "markdown") }}><Pencil className="size-3.5" aria-hidden="true" />{edit ? t("aiChat.guide.read", { defaultValue: "Read guide" }) : t("aiChat.guide.edit", { defaultValue: "Edit guide" })}</Button> : null}
        {html && !edit && !comparing ? <div className="flex gap-1" aria-label={t("aiChat.guide.format", { defaultValue: "Document format" })}>
          <Button variant={format === "markdown" ? "secondary" : "ghost"} size="sm" aria-pressed={format === "markdown"} onClick={() => setFormat("markdown")}>Markdown</Button>
          <Button variant={format === "html" ? "secondary" : "ghost"} size="sm" aria-pressed={format === "html"} onClick={() => setFormat("html")}>{t("aiChat.guide.htmlPreview", { defaultValue: "HTML preview" })}</Button>
        </div> : null}
        {previous && !dirty && !edit && !comparing ? <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setComparePrevious(true)}>{t("aiChat.output.compare")}</Button> : null}
        {undo && <Button variant="ghost" size="sm" disabled={disabled} onClick={() => { setMarkdown(undo); setUndo(undefined); setEdit(true); setFormat("markdown") }}>{t("aiChat.output.undo")}</Button>}
        {history && history.length > 0 && onRevisionChange && saved && (!historyState || historyState.status === "ready") ? <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground"><span>{t("aiChat.guide.history", { defaultValue: "History" })}</span><Select value={String(guide.revision)} disabled={disabled || verificationUnavailable || hasPendingInput} onValueChange={(value) => {
          setLocalError(null)
          Promise.resolve(onRevisionChange(Number(value))).catch((cause) => setLocalError(cause instanceof Error ? cause.message : t("aiChat.guide.openFailed", { defaultValue: "The document could not be opened. Try again." })))
        }}><SelectTrigger className="max-w-48 text-foreground" aria-label={t("aiChat.guide.history", { defaultValue: "History" })}><SelectValue /></SelectTrigger><SelectContent>{history.map((revision) => <SelectItem key={revision.revision} value={String(revision.revision)}>{t("aiChat.guide.revision", { defaultValue: "Revision {{revision}}", revision: revision.revision })} · {labels[revision.reviewState]}</SelectItem>)}</SelectContent></Select></label> : null}
      </div>
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-6">
      {saved && historyState && historyState.status !== "ready" ? (
        <div className="mb-4 text-sm" data-testid="assistant-guide-history-status">
          {historyState.status === "loading" ? (
            <p role="status">{t("aiChat.guide.historyLoading", { defaultValue: "Loading revision history…" })}</p>
          ) : (
            <ModuleDataNotice state={{ ...historyState, message: t("aiChat.guide.historyUnavailable", { defaultValue: "Revision history is unavailable." }) }} />
          )}
        </div>
      ) : null}
      {error || localError ? <p role="alert" className="mb-(--section-gap) rounded-(--panel-radius) border border-destructive/35 bg-destructive/5 px-(--panel-padding) py-(--item-padding) text-sm text-destructive">{error || localError}</p> : null}
      {comparing ? <GuideChangeReview
        before={proposal ? markdown : previous ?? ""}
        after={proposal ?? markdown}
        beforeLabel={proposal ? t("aiChat.output.current") : t("aiChat.output.previous")}
        afterLabel={proposal ? t("aiChat.output.proposed") : t("aiChat.output.current")}
        onAccept={proposal && canSave ? () => { setUndo(markdown); setMarkdown(proposal); setProposal(undefined); setFormat(html ? "html" : "markdown") } : undefined}
        onCancel={() => { setProposal(undefined); setComparePrevious(false) }}
        disabled={verificationUnavailable || busy}
      /> : edit ? <div className="space-y-4">
        <label className="block space-y-1.5 text-sm" htmlFor={`${id}-title`}><span>{t("aiChat.guide.title", { defaultValue: "Title" })}</span><Input id={`${id}-title`} value={title} disabled={disabled} onChange={(event) => setTitle(event.target.value)} maxLength={200} /></label>
        {saved ? <div className="space-y-1 text-sm"><p>{t("aiChat.guide.fileUnder", { defaultValue: "File under module" })}: {moduleLabel}</p><p className="text-xs text-muted-foreground">{t("aiChat.guide.moduleFixed", { defaultValue: "The module stays fixed when you revise a saved guide." })}</p></div> : moduleOptions?.length ? <label className="block space-y-1.5 text-sm"><span>{t("aiChat.guide.fileUnder", { defaultValue: "File under module" })}</span><Select value={module} disabled={disabled} onValueChange={setModule}><SelectTrigger aria-label={t("aiChat.guide.fileUnder", { defaultValue: "File under module" })}><SelectValue /></SelectTrigger><SelectContent>{!moduleOptions.some((option) => option.value === guide.module) ? <SelectItem value={guide.module}>{moduleLabel}</SelectItem> : null}{moduleOptions.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}</SelectContent></Select></label> : <label className="block space-y-1.5 text-sm" htmlFor={`${id}-module`}><span>{t("aiChat.guide.fileUnder", { defaultValue: "File under module" })}</span><Input id={`${id}-module`} value={module} disabled={disabled} onChange={(event) => setModule(event.target.value)} maxLength={80} /></label>}
        <label className="block space-y-1.5 text-sm" htmlFor={`${id}-content`}><span>{t("aiChat.guide.content", { defaultValue: "Guide content (Markdown)" })}</span><Textarea variant="plain" id={`${id}-content`} value={markdown} disabled={disabled} onChange={(event) => { setMarkdown(event.target.value); setUndo(undefined) }} className="min-h-72 font-mono text-sm" /></label>
      </div> : format === "html" && htmlPreview ? <iframe title={t("aiChat.guide.htmlDocument", { defaultValue: "Static HTML document preview" })} sandbox="" referrerPolicy="no-referrer" srcDoc={htmlPreview} className="h-[55dvh] min-h-72 w-full rounded-(--panel-radius) border border-border bg-card" /> : <MarkdownView value={guideMarkdownWithoutHtml(markdown)} />}
      {guide.sources.length > 0 ? <aside className="mt-8 border-t border-border pt-4" aria-label={t("aiChat.guide.sources", { defaultValue: "Sources used" })}>
        <h3 className="mb-2 text-xs font-semibold text-muted-foreground">{t("aiChat.guide.sources", { defaultValue: "Sources used" })}</h3>
        <ul className="space-y-2 text-sm">{guide.sources.map((source, index) => {
          const href = safeGuideHref(source.href) ?? safeGuideHref(source.url)
          const label = source.label ?? `${source.entity_type ?? source.source_kind ?? "Source"}${source.entity_id ? ` #${source.entity_id}` : ` ${index + 1}`}`
          return <li key={`${source.source_key ?? source.entity_id ?? index}:${source.source_version ?? ""}`} className="break-words">{href ? <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline underline-offset-2">{label}</a> : <span>{label}</span>}{source.source_version ? <span className="ml-2 text-xs text-muted-foreground">{source.source_version}</span> : null}{source.snapshot_at ? <time dateTime={source.snapshot_at} suppressHydrationWarning className="block text-xs text-muted-foreground">{t("aiChat.guide.sourceAsOf", { defaultValue: "Record as of {{time}}", time: guideDisplayTime(source.snapshot_at) })}</time> : null}</li>
        })}</ul>
      </aside> : <p className="mt-6 text-xs text-muted-foreground">{t("aiChat.guide.noSources", { defaultValue: "This draft has no linked ERP sources. Check its guidance before relying on it." })}</p>}
      {saved && (guide.reviewEvidence || guide.compatibility === "unknown") ? <aside className="mt-6 space-y-2 rounded-(--panel-radius) border border-border p-(--panel-padding) text-xs text-muted-foreground" aria-label={t("aiChat.guide.verification", { defaultValue: "Guide verification" })}>
        <p>{guide.reviewState === "verified" ? t("aiChat.guide.independentReviews", { defaultValue: "This revision has the required independent evidence, domain and implementation reviews. Business actions still require current ERP checks." }) : t("aiChat.guide.reviewBoundary", { defaultValue: "Saving a guide does not verify it. Verification requires canonical evidence and independent reviews; changing the guide or its evidence invalidates prior approval." })}</p>
        {guide.reviewEvidence && guide.reviewEvidence.state !== "not_requested" ? <p>{t("aiChat.guide.reviewStatus", { defaultValue: "Review status: {{state}}", state: guide.reviewEvidence.state.replaceAll("_", " ") })}</p> : null}
        {guide.reviewEvidence?.reviews?.length ? <ul className="space-y-1">{guide.reviewEvidence.reviews.map((review) => <li key={review.kind} className="break-words">{t(`aiChat.guide.reviewKinds.${review.kind}`, { defaultValue: review.kind.replaceAll("_", " ") })}: {t(`aiChat.guide.reviewOutcomes.${review.outcome}`, { defaultValue: review.outcome })}<details className="mt-1"><summary>{review.reviewerName ?? t("aiChat.guide.reviewerUnavailable", { defaultValue: "Reviewer details unavailable" })}</summary><p>{review.reviewerName ? t("aiChat.guide.currentReviewerName", { defaultValue: "Name from the current authorized directory." }) : null}</p><code className="break-all">{review.reviewer}</code></details></li>)}</ul> : null}
        {guide.compatibility === "unknown" ? <p>{t("aiChat.guide.compatibilityUnknown", { defaultValue: "Product and workflow compatibility have not been established. Check applicability before following this guide." })}</p> : null}
        <GuideVerificationActions key={identity} document={guide} disabled={disabled || verificationUnavailable || dirty || guide.reviewState === "superseded"} onLoad={onLoadVerificationChoices} onNominate={onRequestVerification} onReview={onRecordReview} onPendingInput={setReviewInput} />
      </aside> : null}
    </div>
    <footer className="shrink-0 space-y-3 border-t border-border bg-muted/20 px-4 py-3 sm:px-6">
      {followUp ? <div role="status" className="max-h-40 overflow-y-auto rounded-(--panel-radius) border border-border bg-background px-(--panel-padding) py-(--item-padding) text-sm"><MarkdownView value={guideMarkdownWithoutHtml(followUp)} /></div> : null}
      {onAsk ? <form className="flex items-end gap-2" onSubmit={(event) => { event.preventDefault(); void ask() }}>
        <label className="min-w-0 flex-1" htmlFor={`${id}-question`}><span className="sr-only">{t("aiChat.guide.ask", { defaultValue: "Ask about this document" })}</span><Textarea variant="plain" id={`${id}-question`} placeholder={t("aiChat.guide.ask", { defaultValue: "Ask about this document" })} rows={2} value={question} disabled={disabled} onChange={(event) => setQuestion(event.target.value)} className="max-h-28 min-h-16 resize-none bg-background" /></label>
        <div className="flex shrink-0 flex-col gap-1">
        {canSave && question.trim() && <Button size="sm" variant="outline" type="button" disabled={disabled || verificationUnavailable} onClick={() => void ask(true)}>{t("aiChat.output.refine")}</Button>}
        <Button type="submit" disabled={disabled || verificationUnavailable || !question.trim()}>{pending === "ask" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : null}{t("aiChat.guide.send", { defaultValue: "Send" })}</Button>
        </div>
      </form> : null}
      {onArchive && <div className="flex flex-wrap items-center gap-2 text-sm">
        {filedId && !verificationUnavailable && /^[1-9]\d{0,19}$/.test(filedId) && BigInt(filedId) <= 18446744073709551615n
          ? <a href={`/documents/${filedId}`} target="_blank" rel="noopener noreferrer" className="text-primary underline">{t("aiChat.output.openFile")}</a>
          : <Button size="sm" variant="outline" disabled={disabled || verificationUnavailable || !title.trim() || !markdown.trim()} onClick={() => void exportFile("archive")}>{t("aiChat.output.archive")}</Button>}
      </div>}
      {canSave ? <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-muted-foreground">{t("aiChat.guide.saveScope", { defaultValue: "Save to {{module}} · current company", module: filingLabel })}</span><Button disabled={disabled || verificationUnavailable || !title.trim() || !module.trim() || !markdown.trim() || (saved && !dirty)} onClick={() => void save()}>{pending === "save" ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : <Save className="size-4" aria-hidden="true" />}{saved ? t("aiChat.guide.saveRevision", { defaultValue: "Save new revision" }) : t("aiChat.guide.save", { defaultValue: "Save guide" })}</Button></div> : null}
    </footer>
  </section>
}

export type AssistantGuideModalProps = {
  open: boolean
  onOpenChange: (open: boolean) => void
} & (AssistantGuideViewerProps | {
  document: null
  loading: boolean
  loadError?: string | null
  onRetryLoad?: () => void
})

export function AssistantGuideModal({ open, onOpenChange, ...viewer }: AssistantGuideModalProps) {
  const { t } = useTranslation()
  const [dirty, setDirty] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const hasDocument = viewer.document !== null
  useEffect(() => {
    if (!hasDocument) {
      setDirty(false)
      setConfirmClose(false)
    }
  }, [hasDocument])

  return <><Dialog open={open} onOpenChange={(next) => {
    if (!next && hasDocument && dirty) { setConfirmClose(true); return }
    onOpenChange(next)
  }}>
    <ErpModalContent
      size="document"
      viewport="fullscreen-on-mobile"
      className="sm:h-[min(900px,calc(100dvh-2rem))] sm:w-[min(64rem,100%)]"
    >
      <DialogTitle className="sr-only">{viewer.document?.title ?? t("aiChat.guide.document", { defaultValue: "ERP guide" })}</DialogTitle>
      <DialogDescription className="sr-only">{t("aiChat.guide.modalDescription", { defaultValue: "Read and save this guide without leaving your ERP task. Follow-up questions use the same conversation." })}</DialogDescription>
      {viewer.document ? (
        <ErpModalBody padding="none" scroll="contained" className="flex flex-col [&_header]:pe-14">
          <AssistantGuideViewer {...viewer} onDirtyChange={(next) => { setDirty(next); viewer.onDirtyChange?.(next) }} />
        </ErpModalBody>
      ) : (
        <ErpModalBody className="pe-16">
          {viewer.loading ? (
            <DialogSkeleton variant="document" label={t("aiChat.guide.loading", { defaultValue: "Loading the guide in your current access scope…" })} />
          ) : (
            <>
              <p role="alert">{viewer.loadError ?? t("aiChat.guide.unavailable", { defaultValue: "This guide is unavailable in the current company." })}</p>
              {viewer.onRetryLoad ? <Button type="button" variant="outline" onClick={viewer.onRetryLoad}>{t("aiChat.guide.retryAccess", { defaultValue: "Retry access check" })}</Button> : null}
            </>
          )}
        </ErpModalBody>
      )}
    </ErpModalContent>
  </Dialog>
    <AlertDialog open={hasDocument && confirmClose} onOpenChange={setConfirmClose}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("aiChat.guide.discardTitle", { defaultValue: "Discard unsaved changes?" })}</AlertDialogTitle>
          <AlertDialogDescription>{t("aiChat.guide.discardDescription", { defaultValue: "Your guide edits or unsent question will be discarded. Your ERP task stays as it is." })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter><AlertDialogCancel>{t("aiChat.guide.keepEditing", { defaultValue: "Keep editing" })}</AlertDialogCancel><AlertDialogAction variant="destructive" onClick={() => { setConfirmClose(false); setDirty(false); onOpenChange(false) }}>{t("aiChat.guide.discard", { defaultValue: "Discard" })}</AlertDialogAction></AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

export interface AssistantGuideCardProps {
  title: string
  kind?: string
  module?: string
  revision?: number
  onOpen: () => void
}

export function AssistantGuideCard({ title, module, kind, revision, onOpen }: AssistantGuideCardProps) {
  const { t } = useTranslation()
  return <Button type="button" variant="outline" onClick={onOpen} className="mt-3 flex h-auto w-full max-w-lg items-center justify-start gap-3 rounded-(--panel-radius) bg-card px-4 py-3 text-left font-normal whitespace-normal hover:bg-muted" data-testid="assistant-guide-card">
    <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-background"><FileText className="size-5 text-primary" aria-hidden="true" /></span>
    <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{title}</span><span className="mt-0.5 block text-xs text-muted-foreground">{kind ? `${kind} · ` : ""}{module ? `${guideDisplayLabel(module)} · ` : ""}{revision ? t("aiChat.guide.savedRevision", { defaultValue: "Saved · revision {{revision}}", revision }) : t("aiChat.guide.unsavedDraft", { defaultValue: "Unsaved draft" })}</span></span>
    <span className="text-xs font-medium text-primary">{t("aiChat.guide.open", { defaultValue: "Open document" })}</span>
  </Button>
}
