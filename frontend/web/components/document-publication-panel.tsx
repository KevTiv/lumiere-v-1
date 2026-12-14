"use client"

import { useEffect, useRef, useState } from "react"
import { Download, FileText, LockKeyhole, RefreshCw } from "lucide-react"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { useCompanies } from "@lumiere/query-hooks/hooks/organization-company"
import { Button } from "@lumiere/ui/components/button"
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
type Action = "submit" | "publish" | "decline" | "withdraw"
type Status = "pending" | "published" | "archived" | "withdrawn" | "declined"
type Entry = {
  revision: Revision
  status: Status
  reason: string
  submittedAt: string
  author: string
  reviewer: string | null
  decidedAt: string | null
  canReview: boolean
  canDownload: boolean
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
  const draftVersion = useRef<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [confirm, setConfirm] = useState<{
    revision: Revision
    action: Action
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
          if (draftVersion.current !== nextDraft) setReason("")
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
              !(previous.action === "withdraw"
                ? entry.canWithdraw
                : entry.canReview)
            )
              return null
            return { action: previous.action, revision: entry.revision }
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

  const act = async (revision: Revision, action: Action | "download") => {
    const signal = request.current?.signal
    if (!signal || signal.aborted || busy) return
    setBusy(true)
    setError("")
    try {
      const { documentId, versionId, checksum } = revision
      if (action === "download") {
        const query = new URLSearchParams({ documentId, versionId })
        const response = await apiFetch(
          base + "/download?" + scope + "&" + query,
          { cache: "no-store", signal },
        )
        if (!response.ok) throw new Error()
        const content = await response.arrayBuffer()
        const actual = Array.from(
          new Uint8Array(await crypto.subtle.digest("SHA-256", content)),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("")
        if (checksum !== actual) throw new Error()
        if (signal.aborted) return
        const url = URL.createObjectURL(
          new Blob([content], { type: "application/octet-stream" }),
        )
        const link = document.createElement("a")
        link.download = revision.fileName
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
      <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted p-3">
        <p className="basis-full">
          {confirm.action === "publish"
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
        <Button
          size="sm"
          disabled={busy}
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
          <h3 className="break-words font-medium">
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
        <div className="space-y-3 rounded-lg border p-4">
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
          <Button
            size="sm"
            disabled={busy || !reason.trim()}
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
            className="space-y-2 rounded-lg border p-4"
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
                (["publish", "decline", "withdraw"] as const).map((action) =>
                  (action === "withdraw" ? row.canWithdraw : row.canReview) ? (
                    <Button
                      size="sm"
                      variant={action === "publish" ? "default" : "outline"}
                      key={action}
                      disabled={busy}
                      onClick={() => setConfirm({ revision: v, action })}
                    >
                      {actionLabels[action]}
                    </Button>
                  ) : null,
                )}
            </div>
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
