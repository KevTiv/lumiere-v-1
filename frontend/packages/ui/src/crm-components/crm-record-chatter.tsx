"use client"

import { identityToHex as identityHex } from "../lib/identity-label"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import { stdbBrowserQuery } from "@lumiere/stdb/browser-http"
import {
  subscribeToRecord,
  unsubscribeFromRecord,
} from "@lumiere/stdb/client-ui-bridge"
import { usePostMessage } from "@lumiere/query-hooks/hooks/messages"
import {
  useCompleteActivity,
  useCreateActivity,
} from "@lumiere/query-hooks/hooks/crm"
import { finalizeCreateActivityParams } from "@lumiere/query-hooks/hooks/crm-params-merge"
import type { CrmActivityTarget } from "@lumiere/stdb/types"
import { Button } from "@/components/ui/button"
import { Dialog, DialogTitle } from "@/components/ui/dialog"
import { ErpModalContent, ErpModalHeader, ErpModalBody, ErpModalFooter } from "@lumiere/ui/components/erp-modal"
import { Textarea } from "@/components/ui/textarea"
import { MarkdownView } from "@/components/ui/markdown-view"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import { useDiscardGuard } from "../forms/use-discard-guard"
import { showWorkflowToast } from "../lib/workflow-toast"
import {
  ChatterAttachmentPicker,
  useChatterAttachments,
  useChatterUploader,
} from "./chatter-attachments"
import {
  formatTimelineDate,
  mergeRecordTimeline,
  type TimelineEntry,
} from "./crm-record-timeline"
import { DatePicker } from "@/components/ui/date-picker"

const FOLLOW_SUBTYPES = ["comment", "note"] as const

function messageTypeLabel(v: unknown): string {
  const s = String(v ?? "").toLowerCase()
  if (s === "note") return "note"
  if (s === "comment") return "comment"
  if (s === "email") return "email"
  if (s === "notification" || s === "user_notification") return "notification"
  return s || "message"
}

function reportError(error: unknown, title: string) {
  showWorkflowToast({
    kind: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  })
}

function parseAttachmentIds(raw: string): bigint[] {
  return raw
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => BigInt(part))
}

/**
 * CRM-RI-015: maps this component's free-text `resModel` host record onto the
 * backend's typed `CrmActivityTarget`. The chatter is mounted on records
 * outside that enum (e.g. `activity` itself), so unsupported models have no scheduler.
 */
function crmActivityTargetFor(
  resModel: string,
  resId: bigint,
): CrmActivityTarget | undefined {
  switch (resModel.trim().toLowerCase()) {
    case "contact":
      return { tag: "Contact", value: resId }
    case "lead":
      return { tag: "Lead", value: resId }
    case "opportunity":
      return { tag: "Opportunity", value: resId }
    case "sale_order":
      return { tag: "SaleOrder", value: resId }
    case "purchase_order":
      return { tag: "PurchaseOrder", value: resId }
    case "account_move":
      return { tag: "AccountMove", value: resId }
    case "hr_employee":
      return { tag: "Employee", value: resId }
    case "stock_picking":
      return { tag: "StockPicking", value: resId }
    default:
      return undefined
  }
}

export interface CrmRecordChatterProps {
  organizationId: number
  /** SpacetimeDB polymorphic model, e.g. `lead`, `contact`, `opportunity`, `activity` */
  resModel: string
  resId: bigint
  recordTitle?: string
  className?: string
  /** Reports whether an unposted note or activity would be lost by unmounting. */
  onDirtyChange?: (dirty: boolean) => void
}

export function CrmRecordChatter({
  organizationId,
  resModel,
  resId,
  recordTitle,
  className,
  onDirtyChange,
}: CrmRecordChatterProps) {
  const { t } = useTranslation()
  const { identity } = useErpSession()
  const org = BigInt(organizationId)
  const postMessage = usePostMessage(org)
  const createActivity = useCreateActivity(org)
  const completeActivity = useCompleteActivity(org)

  const [noteBody, setNoteBody] = useState("")
  const [attachmentIdsRaw, setAttachmentIdsRaw] = useState("")
  const [activitySummary, setActivitySummary] = useState("")
  const [activityTypes, setActivityTypes] = useState<Array<{ id: bigint; name: string }>>([])
  const [activityTypeId, setActivityTypeId] = useState("")
  const [activityDeadline, setActivityDeadline] = useState("")
  const [activityNote, setActivityNote] = useState("")
  const [busy, setBusy] = useState(false)
  const [messages, setMessages] = useState<
    Array<{ id: bigint; body: string; messageType: unknown; date: unknown }>
  >([])
  const [activities, setActivities] = useState<
    Array<{
      id: bigint
      summary: string
      note: string | null | undefined
      activityType: string
      isDone: boolean
      createdAt: unknown
      dateDeadline: unknown
    }>
  >([])
  const [following, setFollowing] = useState(false)
  const upload = useChatterUploader(organizationId)
  const attachments = useChatterAttachments(upload, { resModel, resId })

  const dirty =
    Boolean(noteBody || attachmentIdsRaw || activitySummary || activityDeadline || activityNote) ||
    attachments.items.length > 0
  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])

  const reloadMessages = useCallback(() => {
    if (!organizationId || !resModel) {
      setMessages([])
      return
    }
    ;(async () => {
      try {
        const list = await stdbBrowserQuery("mail-messages")
        const filtered = list.filter((m) => {
          const row = m as { organizationId: unknown; model: string; resId: unknown }
          return (
            Number(row.organizationId) === organizationId &&
            row.model === resModel &&
            BigInt(String(row.resId ?? 0)) === resId
          )
        })
        const mapped = filtered
          .map((m) => {
            const row = m as { id: unknown; body: string; messageType: unknown; date: unknown }
            return {
              id: BigInt(String(row.id ?? 0)),
              body: row.body,
              messageType: row.messageType,
              date: row.date,
            }
          })
          .sort((a, b) => Number(b.date ?? 0) - Number(a.date ?? 0))
        setMessages(mapped)
      } catch {
        setMessages([])
      }
    })()
  }, [organizationId, resModel, resId])

  const reloadActivities = useCallback(() => {
    if (!organizationId || !resModel) {
      setActivities([])
      return
    }
    ;(async () => {
      try {
        const list = await stdbBrowserQuery("activities")
        const filtered = list.filter((a) => {
          const row = a as {
            organizationId: unknown
            resModel: string | null | undefined
            resId: unknown
          }
          return (
            Number(row.organizationId) === organizationId &&
            row.resModel === resModel &&
            BigInt(String(row.resId ?? 0)) === resId
          )
        })
        const mapped = filtered.map((a) => {
          const row = a as {
            id: unknown
            summary: string
            note: string | null | undefined
            activityType: string
            isDone: boolean
            createdAt: unknown
            dateDeadline: unknown
          }
          return {
            id: BigInt(String(row.id ?? 0)),
            summary: row.summary,
            note: row.note,
            activityType: row.activityType,
            isDone: Boolean(row.isDone),
            createdAt: row.createdAt,
            dateDeadline: row.dateDeadline,
          }
        })
        setActivities(mapped)
      } catch {
        setActivities([])
      }
    })()
  }, [organizationId, resModel, resId])

  const reloadActivityTypes = useCallback(() => {
    if (!organizationId) {
      setActivityTypes([])
      setActivityTypeId("")
      return
    }
    ;(async () => {
      try {
        const list = await stdbBrowserQuery("activity-types")
        const options = list
          .filter((value) => {
            const row = value as { organizationId: unknown; isActive: unknown }
            return Number(row.organizationId) === organizationId && Boolean(row.isActive)
          })
          .map((value) => {
            const row = value as { id: unknown; name: string }
            return { id: BigInt(String(row.id)), name: row.name }
          })
        setActivityTypes(options)
        setActivityTypeId((current) =>
          options.some((option) => option.id.toString() === current)
            ? current
            : (options[0]?.id.toString() ?? ""),
        )
      } catch {
        setActivityTypes([])
        setActivityTypeId("")
      }
    })()
  }, [organizationId])

  const reloadFollower = useCallback(() => {
    if (!identity || !organizationId || !resModel) {
      setFollowing(false)
      return
    }
    ;(async () => {
      try {
        const list = await stdbBrowserQuery("mail-followers")
        const me = identity.toLowerCase()
        const found = list.some((f) => {
          const row = f as {
            organizationId: unknown
            resModel: string
            resId: unknown
            partnerId: unknown
          }
          return (
            Number(row.organizationId) === organizationId &&
            row.resModel === resModel &&
            BigInt(String(row.resId ?? 0)) === resId &&
            identityHex(row.partnerId) === me
          )
        })
        setFollowing(found)
      } catch {
        setFollowing(false)
      }
    })()
  }, [organizationId, resModel, resId, identity])

  useEffect(() => {
    reloadMessages()
    reloadActivities()
    reloadActivityTypes()
    reloadFollower()
  }, [reloadMessages, reloadActivities, reloadActivityTypes, reloadFollower])

  const timeline = useMemo(
    () => mergeRecordTimeline(messages, activities),
    [messages, activities],
  )

  const postNote = async () => {
    const body = noteBody.trim()
    if (!body || !identity) return
    let attachmentIds: bigint[] = []
    if (upload) {
      try {
        setBusy(true)
        const uploaded = await attachments.uploadAll()
        if (!uploaded) {
          reportError(new Error(t("crm.chatter.attachmentsFailed", { defaultValue: "Some files failed to upload. Remove them or retry." })), t("crm.chatter.postNote"))
          return
        }
        attachmentIds = uploaded
      } finally {
        setBusy(false)
      }
    } else if (attachmentIdsRaw.trim()) {
      try {
        attachmentIds = parseAttachmentIds(attachmentIdsRaw)
      } catch {
        reportError(new Error(t("crm.chatter.attachmentIdsInvalid")), t("crm.chatter.postNote"))
        return
      }
    }
    try {
      setBusy(true)
      await postMessage.mutateAsync({
        model: resModel,
        resId,
        body,
        messageType: attachmentIds.length > 0 ? "comment" : "note",
        parentId: null,
        attachmentIds,
      })
      setNoteBody("")
      setAttachmentIdsRaw("")
      attachments.reset()
      reloadMessages()
    } catch (e) {
      reportError(e, t("crm.chatter.postNote"))
    } finally {
      setBusy(false)
    }
  }

  const logActivity = async () => {
    const summary = activitySummary.trim()
    if (!summary || !activityDeadline || !activityTypeId) return
    const d = new Date(activityDeadline)
    if (Number.isNaN(d.getTime())) return
    const target = crmActivityTargetFor(resModel, resId)
    if (!target) return
    try {
      setBusy(true)
      const params = finalizeCreateActivityParams({
        activityTypeId: BigInt(activityTypeId),
        summary,
        note: activityNote.trim() || undefined,
        dateDeadline: stbTimestampFromDate(d),
        target,
      })
      await createActivity.mutateAsync(params)
      setActivitySummary("")
      setActivityNote("")
      setActivityDeadline("")
      reloadActivities()
    } catch (e) {
      reportError(e, t("crm.chatter.scheduleActivity"))
    } finally {
      setBusy(false)
    }
  }

  const markActivityDone = async (activityId: bigint) => {
    try {
      setBusy(true)
      await completeActivity.mutateAsync(activityId)
      reloadActivities()
    } catch (e) {
      reportError(e, t("crm.chatter.markDone"))
    } finally {
      setBusy(false)
    }
  }

  const toggleFollow = async () => {
    if (!identity) return
    try {
      setBusy(true)
      if (following) {
        await unsubscribeFromRecord(org, resModel, resId)
      } else {
        await subscribeToRecord(org, resModel, resId, [...FOLLOW_SUBTYPES])
      }
    } catch (e) {
      reportError(e, t("crm.chatter.follow"))
    } finally {
      setBusy(false)
      reloadFollower()
    }
  }

  // The backend attaches activities only to contacts, leads and opportunities. On any other
  // record a scheduled activity would be saved unattached and never show here, so don't offer it.
  const canScheduleActivities = crmActivityTargetFor(resModel, resId) !== undefined

  const heading = useMemo(() => {
    if (recordTitle?.trim()) return recordTitle.trim()
    return `${resModel} #${resId.toString()}`
  }, [recordTitle, resModel, resId])

  if (!organizationId) {
    return <p className="text-sm text-muted-foreground">{t("crm.chatter.needOrg")}</p>
  }

  if (!identity) {
    return <p className="text-sm text-muted-foreground">{t("crm.chatter.needConnection")}</p>
  }

  return (
    <div className={cn("flex flex-col gap-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-muted-foreground">{heading}</h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy || !identity}
          data-testid="record-chatter-follow"
          onClick={() => void toggleFollow()}
        >
          {following ? t("crm.chatter.unfollow") : t("crm.chatter.follow")}
        </Button>
      </div>

      <div className="space-y-2">
        <Textarea
          variant="plain"
          placeholder={t("crm.chatter.notePlaceholder")}
          value={noteBody}
          onChange={(e) => setNoteBody(e.target.value)}
          rows={3}
          className="resize-y min-h-[4.5rem]"
          data-testid="record-chatter-note"
        />
        {upload ? (
          <ChatterAttachmentPicker
            items={attachments.items}
            onAdd={attachments.add}
            onRemove={attachments.remove}
            disabled={busy}
          />
        ) : (
          <Input
            placeholder={t("crm.chatter.attachmentIdsPlaceholder")}
            value={attachmentIdsRaw}
            onChange={(e) => setAttachmentIdsRaw(e.target.value)}
          />
        )}
        <Button
          type="button"
          size="sm"
          disabled={busy || !noteBody.trim()}
          data-testid="record-chatter-post"
          onClick={() => void postNote()}
        >
          {t("crm.chatter.postNote")}
        </Button>
      </div>

      {canScheduleActivities ? (
      <div className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) bg-muted/20">
 <p className="text-xs font-medium text-muted-foreground">
          {t("crm.chatter.logActivity")}
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="chatter-activity-summary">{t("crm.chatter.activitySummary")}</Label>
            <Input
              id="chatter-activity-summary"
              value={activitySummary}
              onChange={(e) => setActivitySummary(e.target.value)}
              placeholder={t("crm.chatter.activitySummaryPlaceholder")}
              data-testid="record-chatter-activity-summary"
            />
          </div>
          <div className="space-y-1">
            <Label>{t("crm.chatter.activityType")}</Label>
            <Select value={activityTypeId} onValueChange={setActivityTypeId}>
              <SelectTrigger data-testid="record-chatter-activity-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {activityTypes.map((type) => (
                  <SelectItem key={type.id.toString()} value={type.id.toString()}>
                    {type.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="chatter-activity-deadline">{t("crm.chatter.activityDeadline")}</Label>
            <DatePicker
              id="chatter-activity-deadline"
              value={activityDeadline}
              onChange={(value) => setActivityDeadline(value)}
              data-testid="record-chatter-activity-deadline"
            />
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="chatter-activity-note">{t("crm.chatter.activityNote")}</Label>
            <Textarea
              variant="plain"
              id="chatter-activity-note"
              value={activityNote}
              onChange={(e) => setActivityNote(e.target.value)}
              rows={2}
              placeholder={t("crm.chatter.activityNotePlaceholder")}
            />
          </div>
        </div>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          disabled={busy || !activitySummary.trim() || !activityDeadline}
          data-testid="record-chatter-log-activity"
          onClick={() => void logActivity()}
        >
          {t("crm.chatter.scheduleActivity")}
        </Button>
      </div>
      ) : null}

      <div className="border-t pt-3 space-y-2 max-h-72 overflow-y-auto">
 <p className="text-xs font-medium text-muted-foreground">
          {t("crm.chatter.timeline")}
        </p>
        {timeline.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("crm.chatter.noTimeline")}</p>
        ) : (
          <ul className="space-y-2">
            {timeline.map((entry) => (
              <TimelineItem
                key={entry.kind === "message" ? entry.id : `act-${entry.id.toString()}`}
                entry={entry}
                busy={busy}
                onComplete={(id) => void markActivityDone(id)}
                t={t}
              />
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function TimelineItem({
  entry,
  busy,
  onComplete,
  t,
}: {
  entry: TimelineEntry
  busy: boolean
  onComplete: (id: bigint) => void
  t: (key: string) => string
}) {
  if (entry.kind === "message") {
    return (
      <li className="rounded-(--panel-radius) border bg-muted/30 px-3 py-2 text-sm">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground mb-1">
 <span>{messageTypeLabel(entry.messageType)}</span>
        </div>
        <MarkdownView value={entry.body} />
      </li>
    )
  }

  return (
    <li
      className="rounded-(--panel-radius) border bg-background px-3 py-2 text-sm"
      data-testid={`record-chatter-activity-${entry.id.toString()}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground mb-1">
        <div className="flex items-center gap-2">
 <Badge variant="outline"className="text-[11px]">
            {t(`crm.chatter.activityTypes.${entry.activityType}`) || entry.activityType}
          </Badge>
          {entry.isDone ? (
            <Badge variant="secondary" className="text-[11px]">
              {t("crm.chatter.activityDone")}
            </Badge>
          ) : (
            <Badge variant="default" className="text-[11px]">
              {t("crm.chatter.activityPlanned")}
            </Badge>
          )}
        </div>
        {entry.dateDeadline ? (
          <span>{formatTimelineDate(entry.dateDeadline)}</span>
        ) : null}
      </div>
      <p className="font-medium">{entry.summary}</p>
      {entry.note ? (
        <MarkdownView value={entry.note} className="mt-1 text-muted-foreground" />
      ) : null}
      {!entry.isDone ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="mt-2 h-7 text-xs"
          disabled={busy}
          data-testid={`record-chatter-complete-${entry.id.toString()}`}
          onClick={() => onComplete(entry.id)}
        >
          {t("crm.chatter.markDone")}
        </Button>
      ) : null}
    </li>
  )
}

export interface CrmRecordChatterDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  organizationId: number
  resModel: string
  resId: bigint
  recordTitle?: string
}

export function CrmRecordChatterDialog({
  open,
  onOpenChange,
  organizationId,
  resModel,
  resId,
  recordTitle,
}: CrmRecordChatterDialogProps) {
  const { t } = useTranslation()
  const [dirty, setDirty] = useState(false)
  const { requestClose, discardPrompt } = useDiscardGuard({ open, dirty, onClose: () => onOpenChange(false) })
  return (
    <Dialog open={open} onOpenChange={(next) => { if (next) onOpenChange(true); else requestClose() }}>
      <ErpModalContent size="form" data-testid="record-chatter-dialog">
        <ErpModalHeader>
          <DialogTitle>{t("crm.chatter.dialogTitle")}</DialogTitle>
        </ErpModalHeader>
        {discardPrompt}
        <ErpModalBody>
          <CrmRecordChatter
            organizationId={organizationId}
            resModel={resModel}
            resId={resId}
            recordTitle={recordTitle}
            onDirtyChange={setDirty}
          />
        </ErpModalBody>
        <ErpModalFooter>
          <Button type="button" variant="secondary" onClick={requestClose}>
            {t("common.close")}
          </Button>
        </ErpModalFooter>
      </ErpModalContent>
    </Dialog>
  )
}

/** Generic aliases — same component, usable outside CRM modules. */
export type RecordChatterProps = CrmRecordChatterProps
export const RecordChatter = CrmRecordChatter

export type RecordChatterDialogProps = CrmRecordChatterDialogProps
export const RecordChatterDialog = CrmRecordChatterDialog
