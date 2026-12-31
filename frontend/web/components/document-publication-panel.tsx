"use client"

import { useEffect, useRef, useState } from "react"
import { Download, FileText, LockKeyhole, RefreshCw } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { Button } from "@lumiere/ui/components/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@lumiere/ui/components/select"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch } from "../lib/api-fetch"

type Props = { organizationId: bigint; companyId: bigint; documentId?: string }
type Revision = {
  documentId: string
  versionId: string
  versionNumber: number
  fileName: string
  checksum: string
}
type Action = "submit" | "publish" | "decline" | "withdraw" | "comment"
type Reviewer = { id: string; name: string }
type Comment = { actor: string; message: string; createdAt: string }
type Status = "pending" | "published" | "archived" | "withdrawn" | "declined"
type Entry = {
  revision: Revision
  status: Status
  reason: string
  submittedAt: string
  author: string
  reviewer: string | null
  assignedReviewer: string | null
  comments: Comment[]
  reviewNote: string | null
  canComment: boolean
  decidedAt: string | null
  canReview: boolean
  canDownload: boolean
  canExportHistory: boolean
  canWithdraw: boolean
  stale: boolean
}
type Result = { draft: Revision | null; items: Entry[]; hasMore: boolean }
const base = "/api/documents/publications"

export function DocumentPublicationPanel(props: Props) {
  const session = useErpSession()
  const { currentUser, checkPermission, permissionsReady } = useRBAC()
  const permission = useRef({ checkPermission, revision: 0 })
  if (checkPermission !== permission.current.checkPermission) {
    permission.current = {
      checkPermission,
      revision: permission.current.revision + 1,
    }
  }
  if (
    !permissionsReady ||
    !session.identity ||
    session.identity === "unknown" ||
    currentUser?.id !== session.identity ||
    String(session.organizationId) !== String(props.organizationId) ||
    !session.activeCompanyReady ||
    String(session.activeCompanyId) !== String(props.companyId) ||
    !session.companyIds?.includes(Number(props.companyId)) ||
    !checkPermission("document", "read").allowed ||
    !checkPermission("document_version", "read").allowed
  )
    return null
  return (
    <ScopedPanel
      key={[
        props.organizationId,
        props.companyId,
        session.identity,
        props.documentId,
        permission.current.revision,
      ].join("/")}
      {...props}
    />
  )
}

function ScopedPanel({ organizationId, companyId, documentId }: Props) {
  const { t } = useTranslation()
  const companies = useCompanies(Number(organizationId), true)
  const company =
    companies.data?.find((row) => String(row.id) === String(companyId))?.name ||
    "#" + companyId
  const scope = new URLSearchParams({
    organizationId: String(organizationId),
    companyId: String(companyId),
  }).toString()
  const [offset, setOffset] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState<Result | null>(null)
  const [filter, setFilter] = useState<
    "all" | "pending" | "published" | "archived"
  >("all")
  const [reason, setReason] = useState("")
  // null means the shared queue. A blank choice means the user requested a
  // private review and must choose someone before submitting.
  const [assignee, setAssignee] = useState<string | null>(null)
  const [directory, setDirectory] = useState<Reviewer[] | null>()
  const named = assignee !== null
  const draftId = data?.draft?.versionId
  const draftVersion = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState<{
    revision: Revision
    action: Action
    note: string
    commentCount: number
  } | null>(null)
  const request = useRef<AbortController | null>(null)
  const failed = t("documents.publications.unavailable", {
    defaultValue:
      "Could not verify access to these files. Refresh to try again.",
  })
  const statusLabels = {
    pending: t("documents.publications.pending", { defaultValue: "In review" }),
    published: t("documents.publications.published", {
      defaultValue: "Published",
    }),
    archived: t("documents.publications.archived", { defaultValue: "Archive" }),
    withdrawn: t("documents.publications.withdrawn", {
      defaultValue: "Withdrawn",
    }),
    declined: t("documents.publications.declined", {
      defaultValue: "Declined",
    }),
    all: t("documents.publications.all", { defaultValue: "All" }),
  }
  const actionLabels = {
    comment: t("documents.publications.comment", {
      defaultValue: "Add comment",
    }),
    submit: t("documents.publications.submit", {
      defaultValue: "Send for review",
    }),
    publish: t("documents.publications.publish", {
      defaultValue: "Approve and publish",
    }),
    decline: t("documents.publications.decline", { defaultValue: "Decline" }),
    withdraw: t("documents.publications.withdraw", {
      defaultValue: "Withdraw",
    }),
  }
  const reviewerLabel = t("documents.publications.reviewer", {
    defaultValue: "Choose a reviewer",
  })
  useEffect(() => {
    if (!named || !documentId || !draftId) return
    const controller = new AbortController()
    const { signal } = controller
    const query = new URLSearchParams({ documentId, versionId: draftId })
    setDirectory(undefined)
    const load = async () => {
      try {
        const response = await apiFetch(
          base + "/reviewers?" + scope + "&" + query,
          { cache: "no-store", signal },
        )
        if (!response.ok) throw new Error()
        const reviewers: Reviewer[] = await response.json()
        if (!Array.isArray(reviewers)) throw new Error()
        if (!signal.aborted) {
          setDirectory(reviewers)
          setAssignee((previous) =>
            reviewers.some((person) => person.id === previous) ? previous : "",
          )
        }
      } catch {
        if (!signal.aborted) setDirectory(null)
      }
    }
    void load()
    return () => controller.abort()
  }, [named, scope, documentId, draftId])
  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    const signal = controller.signal
    let generation = 0
    const load = async () => {
      const current = ++generation
      try {
        const response = await apiFetch(
          base +
            "?" +
            scope +
            "&offset=" +
            offset +
            (filter === "all" ? "" : "&status=" + filter) +
            (documentId ? "&documentId=" + encodeURIComponent(documentId) : ""),
          { signal, cache: "no-store" },
        )
        if (!response.ok) throw new Error()
        const result: Result = await response.json()
        if (!Array.isArray(result.items)) throw new Error()
        if (!signal.aborted && current === generation) {
          const nextDraft = result.draft?.versionId ?? null
          if (draftVersion.current !== nextDraft) {
            setReason("")
            setAssignee(null)
            setDirectory(undefined)
          }
          draftVersion.current = nextDraft
          setError("")
          setData(result)
          setConfirm((previous) => {
            if (!previous) return null
            const entry = result.items.find(
              ({ revision }) =>
                revision.documentId === previous.revision.documentId &&
                revision.versionId === previous.revision.versionId &&
                revision.checksum === previous.revision.checksum,
            )
            if (
              !entry ||
              (entry.comments?.length ?? 0) !== previous.commentCount ||
              !(previous.action === "withdraw"
                ? entry.canWithdraw
                : previous.action === "comment"
                  ? entry.canComment
                  : entry.canReview)
            )
              return null
            return { ...previous, revision: entry.revision }
          })
        }
      } catch {
        if (!signal.aborted && current === generation) {
          setData(null)
          setConfirm(null)
          setError(failed)
        }
      }
    }
    void load()
    const focus = () => {
      if (document.visibilityState === "visible") void load()
    }
    window.addEventListener("focus", focus)
    document.addEventListener("visibilitychange", focus)
    const timer = window.setInterval(focus, 15_000)
    return () => {
      controller.abort()
      window.removeEventListener("focus", focus)
      document.removeEventListener("visibilitychange", focus)
      window.clearInterval(timer)
    }
  }, [scope, documentId, offset, filter, refresh, failed])

  const reset = (page = 0) => {
    setData(null)
    setConfirm(null)
    setOffset(page)
    setRefresh((v) => v + 1)
  }

  const act = async (revision: Revision, action: Action | "download" | "git-export") => {
    const signal = request.current?.signal
    if (!signal || signal.aborted || busy) return
    setBusy(true)
    setError("")
    try {
      const { documentId, versionId, checksum } = revision
      if (action === "download" || action === "git-export") {
        const query = new URLSearchParams({ documentId, versionId })
        const response = await apiFetch(
          base + "/" + action + "?" + scope + "&" + query,
          { cache: "no-store", signal },
        )
        if (!response.ok) throw new Error()
        const content = await response.arrayBuffer()
        const actual = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", content)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("")
        const expected = action === "download"
          ? checksum
          : response.headers.get("x-content-sha256")
        if (expected !== actual) throw new Error()
        if (signal.aborted) return
        const url = URL.createObjectURL(
          new Blob([content], { type: "application/octet-stream" }),
        )
        const link = document.createElement("a")
        link.download = action === "download"
          ? revision.fileName
          : `template-${organizationId}-${companyId}-${documentId}.fi`
        link.href = url
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
        return
      }
      const response = await apiFetch(base + "?" + scope, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          documentId,
          versionId,
          checksum,
          reason: action === "submit" ? reason.trim() : undefined,
          assignedReviewer:
            action === "submit" ? (assignee ?? undefined) : undefined,
          reviewNote:
            action !== "withdraw" && action !== "submit"
              ? confirm?.note.trim() || undefined
              : undefined,
          commentCount:
            action !== "withdraw" && action !== "submit"
              ? confirm?.commentCount
              : undefined,
        }),
        signal,
      })
      if (!response.ok) throw new Error()
      if (!signal.aborted) {
        setReason("")
        setFilter("all")
        reset()
      }
    } catch {
      if (!signal.aborted) {
        setData(null)
        setConfirm(null)
        setError(
          t("documents.publications.changed", {
            defaultValue:
              "The file, decision or access may have changed. Refresh to check the outcome before retrying.",
          }),
        )
      }
    } finally {
      if (!signal.aborted) setBusy(false)
    }
  }

  const items = data?.items ?? []
  const draft = data?.draft
  const short = (actor: string) => actor.slice(0, 8) + "…" + actor.slice(-6)
  const when = (date: string) => new Date(date).toLocaleString()
  const confirmation = (revision: Revision) => {
    if (!confirm || confirm.revision !== revision) return null
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-(--panel-radius) bg-muted p-(--panel-padding)">
        <p className="basis-full">
          {confirm.action === "comment"
            ? t("documents.publications.commentAudience", {
                defaultValue:
                  "Only the author and eligible reviewers can see these messages.",
              })
            : confirm.action === "publish"
              ? t("documents.publications.confirmPublish", {
                  defaultValue:
                    "Publish this version to document readers at {{company}}?",
                  company,
                })
              : confirm.action === "withdraw"
                ? t("documents.publications.confirmWithdraw", {
                    defaultValue:
                      "Stop sharing this version? A new version will be required for another review.",
                  })
                : t("documents.publications.confirmDecline", {
                    defaultValue:
                      "Decline this version? The author will need to submit a new version.",
                  })}
        </p>
        {confirm.action !== "withdraw" ? (
          <label className="basis-full space-y-1">
            <span>
              {confirm.action === "comment"
                ? t("documents.publications.commentLabel", {
                    defaultValue: "Private comment",
                  })
                : t("documents.publications.feedbackLabel", {
                    defaultValue: "Private note to the author (optional)",
                  })}
            </span>
            <textarea
              className="block w-full rounded-md border bg-background p-2"
              disabled={busy}
              maxLength={500}
              value={confirm.note}
              onChange={(event) =>
                setConfirm({ ...confirm, note: event.target.value })
              }
            />
          </label>
        ) : null}
        <Button
          size="sm"
          disabled={
            busy || (confirm.action === "comment" && !confirm.note.trim())
          }
          onClick={() => void act(revision, confirm.action)}
        >
          {actionLabels[confirm.action]}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setConfirm(null)}
        >
          {t("common.cancel", { defaultValue: "Cancel" })}
        </Button>
      </div>
    )
  }
  return (
    <section
      className="space-y-4 text-sm"
      aria-busy={busy}
      aria-label={t("documents.publications.title", {
        defaultValue: "Company publications",
      })}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-semibold">
            {t("documents.publications.company", {
              defaultValue: "Company publications · {{company}}",
              company,
            })}
          </h3>
          <p className="mt-1 text-muted-foreground">
            {t("documents.publications.audience", {
              defaultValue:
                "Document administrators review submissions. Only approved versions are shared with document readers in this company.",
            })}
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => {
            setError("")
            reset()
          }}
        >
          <RefreshCw aria-hidden="true" className="size-4" />
          {t("common.refresh", { defaultValue: "Refresh" })}
        </Button>
      </div>
      {error ? (
        <p role="alert">{error}</p>
      ) : !data ? (
        <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
      ) : null}
      {draft ? (
        <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
          <div className="flex flex-wrap items-center gap-2 font-medium">
            <LockKeyhole className="size-4" aria-hidden="true" />
            {t("documents.publications.draft", {
              defaultValue: "Private draft · Version {{number}}",
              number: draft.versionNumber,
            })}
            <span className="break-all">{draft.fileName}</span>
          </div>
          <label className="block space-y-1">
            <span>
              {t("documents.publications.reason", {
                defaultValue:
                  "What changed? This note will be shared with the file.",
              })}
            </span>
            <textarea
              disabled={busy}
              className="block w-full rounded-md border bg-background p-2"
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {named ? (
              <>
                {directory === undefined ? (
                  <span role="status">
                    {t("common.loading", { defaultValue: "Loading…" })}
                  </span>
                ) : directory === null ? (
                  <span role="alert">
                    {t("documents.publications.reviewerError", {
                      defaultValue:
                        "Could not check reviewer access. Refresh to try again.",
                    })}
                  </span>
                ) : directory.length === 0 ? (
                  <span role="status">
                    {t("documents.publications.noReviewers", {
                      defaultValue:
                        "No other document administrators are available for this company.",
                    })}
                  </span>
                ) : (
                  <Select
                    value={assignee}
                    onValueChange={setAssignee}
                    disabled={busy}
                  >
                    <SelectTrigger
                      aria-label={reviewerLabel}
                      className="max-w-sm"
                    >
                      <SelectValue placeholder={reviewerLabel} />
                    </SelectTrigger>
                    <SelectContent>
                      {directory.map((person) => (
                        <SelectItem key={person.id} value={person.id}>
                          {person.name ? person.name + " · " : ""}
                          {short(person.id)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => setAssignee(null)}
                >
                  {t("documents.publications.useQueue", {
                    defaultValue: "Use the shared queue",
                  })}
                </Button>
              </>
            ) : (
              <>
                <span className="text-muted-foreground">
                  {t("documents.publications.queue", {
                    defaultValue:
                      "Any other document administrator in this company can review the file.",
                  })}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    setAssignee("")
                    setDirectory(undefined)
                  }}
                >
                  {reviewerLabel}
                </Button>
              </>
            )}
          </div>
          <Button
            size="sm"
            disabled={
              busy ||
              !reason.trim() ||
              (named && !directory?.some((person) => person.id === assignee))
            }
            onClick={() => void act(draft, "submit")}
          >
            {actionLabels.submit}
          </Button>
        </div>
      ) : null}
      {!documentId && data ? (
        <div className="flex flex-wrap gap-2">
          {(["all", "pending", "published", "archived"] as const).map((key) => (
            <Button
              key={key}
              size="sm"
              variant={filter === key ? "default" : "outline"}
              aria-pressed={key === filter}
              disabled={busy}
              onClick={() => {
                setFilter(key)
                reset()
              }}
            >
              {statusLabels[key]}
            </Button>
          ))}
        </div>
      ) : null}
      {data && !items.length && !draft ? (
        <p className="text-muted-foreground">
          {documentId
            ? t("documents.publications.ineligible", {
                defaultValue:
                  "Only unlocked, standalone files in unrestricted folders can be submitted. Restored files need a new version.",
              })
            : t("documents.publications.empty", {
                defaultValue:
                  "No matching submissions on this page. Open a file to send its current version for review.",
              })}
        </p>
      ) : null}
      {items.map((row) => {
        const v = row.revision
        return (
          <article
            className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)"
            key={v.versionId}
          >
            <div className="flex flex-wrap items-center gap-2">
              <FileText className="size-4" aria-hidden="true" />
              <span className="break-all font-medium">{v.fileName}</span>
              <span>
                {t("documents.publications.version", {
                  defaultValue: "Version {{number}}",
                  number: v.versionNumber,
                })}
              </span>
              <span className="rounded-full bg-muted px-2 py-1 text-xs">
                {row.stale
                  ? t("documents.publications.stale", {
                      defaultValue: "Review paused · file locked or changed",
                    })
                  : statusLabels[row.status]}
              </span>
            </div>
            <p className="whitespace-pre-wrap break-words">{row.reason}</p>
            <div className="break-all text-xs text-muted-foreground">
              {t("documents.publications.by", {
                defaultValue: "Submitted by {{actor}} · {{date}}",
                actor: short(row.author),
                date: when(row.submittedAt),
              })}
              {row.assignedReviewer && row.status === "pending" ? (
                <p>
                  {t("documents.publications.assigned", {
                    defaultValue: "Assigned to {{actor}}",
                    actor: short(row.assignedReviewer),
                  })}
                </p>
              ) : null}
              {row.reviewer && row.decidedAt ? (
                <p>
                  {t("documents.publications.reviewed", {
                    defaultValue: "Reviewed by {{actor}} · {{date}}",
                    actor: short(row.reviewer),
                    date: when(row.decidedAt),
                  })}
                </p>
              ) : null}
            </div>
            {row.comments?.length || row.reviewNote ? (
              <div className="space-y-2 rounded-(--panel-radius) bg-muted/40 p-(--panel-padding)">
                <h4 className="font-semibold">
                  {t("documents.publications.discussion", {
                    defaultValue: "Private review",
                  })}
                </h4>
                {row.comments?.map((message, index) => (
                  <div key={index}>
                    <p className="text-xs text-muted-foreground">
                      {short(message.actor)} · {when(message.createdAt)}
                    </p>
                    <p className="whitespace-pre-wrap break-words">
                      {message.message}
                    </p>
                  </div>
                ))}
                {row.reviewNote ? (
                  <div>
                    <p className="text-xs font-medium text-muted-foreground">
                      {t("documents.publications.feedback", {
                        defaultValue: "Reviewer feedback",
                      })}
                    </p>
                    <p className="whitespace-pre-wrap break-words">
                      {row.reviewNote}
                    </p>
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {row.canDownload ? (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act(v, "download")}
                >
                  <Download aria-hidden="true" className="size-4" />
                  {t("documents.viewer.download", {
                    defaultValue: "Download file",
                  })}
                </Button>
              ) : null}
              {confirm?.revision !== v &&
                (["comment", "publish", "decline", "withdraw"] as const).map(
                  (action) =>
                    (
                      action === "withdraw"
                        ? row.canWithdraw
                        : action === "comment"
                          ? row.canComment
                          : row.canReview
                    ) ? (
                      <Button
                        size="sm"
                        variant={action === "publish" ? "default" : "outline"}
                        key={action}
                        disabled={busy}
                        onClick={() =>
                          setConfirm({
                            revision: v,
                            action,
                            note: "",
                            commentCount: row.comments?.length ?? 0,
                          })
                        }
                      >
                        {actionLabels[action]}
                      </Button>
                    ) : null,
                )}
            </div>
            {row.canExportHistory && row.canDownload && row.status === "published" ? (
              <details className="text-sm">
                <summary className="cursor-pointer font-medium">
                  {t("documents.publications.gitDetails", {
                    defaultValue: "Export approved versions to Git",
                  })}
                </summary>
                <p className="my-2 max-w-prose text-muted-foreground">
                  {t("documents.publications.gitScope", {
                    defaultValue: "Download the approved text history for this template. Private drafts and review comments stay in Lumiere. Keep the download private because copies cannot be recalled.",
                  })}
                </p>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void act(v, "git-export")}
                >
                  <Download aria-hidden="true" className="size-4" />
                  {t("documents.publications.gitDownload", {
                    defaultValue: "Download Git import file",
                  })}
                </Button>
              </details>
            ) : null}
            {confirmation(v)}
          </article>
        )
      })}
      {data && (offset > 0 || data.hasMore) ? (
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !offset}
            onClick={() => reset(Math.max(offset - 30, 0))}
          >
            {t("common.previous", { defaultValue: "Previous" })}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || !data.hasMore}
            onClick={() => reset(offset + 30)}
          >
            {t("common.next", { defaultValue: "Next" })}
          </Button>
        </div>
      ) : null}
    </section>
  )
}
