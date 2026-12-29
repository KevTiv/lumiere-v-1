"use client"

import { useId, useMemo, useRef, useState } from "react"
import { WhatsAppCopyActions } from "./whatsapp-copy-actions"
import { ArrowLeft, FileText } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { Textarea } from "@lumiere/ui/components/textarea"
import { confirmPostedMessage, usePostMessage } from "@lumiere/query-hooks/hooks/messages"
import { UnconfirmedPostedMessageError } from "@lumiere/query-hooks/hooks/mail-message-post"
import type { MessageRecordChoice } from "./message-record-choice"
import { sameMessageSource, type MessageRow } from "./message-conversations"
import {
  excerptPostKey,
  MAX_EXCERPT_LENGTH,
  MAX_EXPORT_BYTES,
  parseWhatsAppExport,
  whatsappComment,
  type WhatsAppExcerpt,
} from "./whatsapp-export"

type ImportProps = {
  organizationId: bigint
  identity: string
  choices: readonly MessageRecordChoice[]
  messages: readonly MessageRow[]
  onOpenMessage: (id: string) => void
}

export function WhatsAppImportDialog(props: ImportProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!busy) setOpen(next) }}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-8" />}>
        <FileText />
        {t("messages.capture.trigger", { defaultValue: "Import WhatsApp text" })}
      </DialogTrigger>
      <ErpModalContent size="form" showCloseButton={!busy}>
        <ErpModalHeader>
          <DialogTitle>
            {t("messages.capture.title", { defaultValue: "Capture a WhatsApp report" })}
          </DialogTitle>
          <DialogDescription>
            {t("messages.capture.local", {
              defaultValue: "This preview stays on your device. Only the comment you confirm goes to Lumière. Closing clears the preview and draft.",
            })}
          </DialogDescription>
        </ErpModalHeader>
        {open && <CaptureSession {...props} busy={busy} setBusy={setBusy}
          onOpenMessage={(id) => { setOpen(false); props.onOpenMessage(id) }} />}
      </ErpModalContent>
    </Dialog>
  )
}

// Keep file reads and all drafts inside a single dialog lifetime. Closing or
// changing actor/company discards even a file whose read is still in flight.
function CaptureSession(props: ImportProps & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const [entries, setEntries] = useState<WhatsAppExcerpt[]>([])
  const [selected, setSelected] = useState<WhatsAppExcerpt | null>(null)
  const [group, setGroup] = useState("")
  return (
    <ErpModalBody key={selected ? "review" : entries.length ? "choose" : "source"} className="space-y-4">
      {selected ? (
        <ReviewExcerpt {...props} entry={selected} group={group} setGroup={setGroup}
          back={() => setSelected(null)} />
      ) : entries.length ? (
        <ChooseExcerpt entries={entries} select={setSelected} reset={() => { setEntries([]); setGroup("") }} />
      ) : (
        <LocalPreview onPreview={setEntries} />
      )}
    </ErpModalBody>
  )
}

function LocalPreview({ onPreview }: { onPreview: (entries: WhatsAppExcerpt[]) => void }) {
  const { t } = useTranslation()
  const [text, setText] = useState("")
  const [loading, setLoading] = useState(false)
  const [invalid, setInvalid] = useState(false)
  const preview = (raw: string, fromFile = false) => {
    const rows = parseWhatsAppExport(raw)
    if (!rows.length || (fromFile && !rows.some((row) => row.timestamp))) {
      setInvalid(true)
      return
    }
    onPreview(rows)
  }

  async function load(file: File) {
    if (file.size > MAX_EXPORT_BYTES || !/\.txt$/i.test(file.name)) {
      setInvalid(true)
      return
    }
    setInvalid(false)
    setLoading(true)
    try {
      preview(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer()), true)
    } catch {
      setInvalid(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <>
      <label className="block space-y-2">
        <span className="font-medium">{t("messages.capture.file", { defaultValue: "Open an authorized .txt export without media (up to 2 MB)" })}</span>
        <Input type="file" accept=".txt,text/plain" disabled={loading} onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) void load(file)
        }} />
      </label>
      <label className="block space-y-2">
        <span className="font-medium">{t("messages.capture.paste", { defaultValue: "Or paste a report or chat excerpt" })}</span>
        <Textarea variant="plain" className="min-h-32 max-h-56" value={text} spellCheck={false}
          disabled={loading} onChange={(event) => { setText(event.target.value); setInvalid(false) }} />
      </label>
      {invalid && <p role="alert" className="text-destructive">
        {t("messages.capture.invalid", { defaultValue: "Check the file size and export format. You can paste a single report instead." })}
      </p>}
      <Button disabled={!text.trim() || loading} onClick={() => preview(text)}>
        {t("messages.capture.preview", { defaultValue: "Preview messages" })}
      </Button>
    </>
  )
}

function ChooseExcerpt({ entries, select, reset }: {
  entries: WhatsAppExcerpt[]
  select: (entry: WhatsAppExcerpt) => void
  reset: () => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState("")
  const [limit, setLimit] = useState(30)
  const found = useMemo(() => {
    const query = search.trim().toLowerCase()
    return query ? entries.filter(({ timestamp, sender, text }) =>
      [timestamp, sender, text].some((value) => value.toLowerCase().includes(query))
    ) : entries
  }, [entries, search])
  const filterLabel = t("messages.capture.search", { defaultValue: "Search sender, time or message" })

  return (
    <>
      <Button size="sm" variant="ghost" onClick={reset}><ArrowLeft />
        {t("messages.capture.restart", { defaultValue: "Change source" })}</Button>
      <Input type="search" value={search} placeholder={filterLabel} aria-label={filterLabel} onChange={(event) => {
        setSearch(event.target.value)
        setLimit(30)
      }} />
      <p role="status" className="text-sm text-muted-foreground">
        {t("messages.capture.count", { defaultValue: "{{total}} matched. Select one message to review. Exact repeats are grouped.", total: found.length })}
      </p>
      <ul className="divide-y rounded-(--panel-radius) border">
        {found.slice(0, limit).map((entry, index) => (
          <li key={index}>
            <button type="button" className="w-full space-y-1 px-3 py-2 text-start hover:bg-muted focus-visible:ring-2" onClick={() => select(entry)}>
              <div className="flex flex-wrap gap-2 text-sm">
                <strong>{entry.sender || t("messages.capture.unknown", { defaultValue: "Unknown sender" })}</strong>
                <span className="text-muted-foreground">{entry.timestamp}</span>
                {entry.occurrences > 1 && <span>×{entry.occurrences}</span>}
              </div>
              <p className="line-clamp-2 whitespace-pre-wrap">{entry.text}</p>
            </button>
          </li>
        ))}
      </ul>
      {found.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 30)}>
        {t("messages.capture.more", { defaultValue: "Show more" })}
      </Button>}
    </>
  )
}

type ReviewProps = ImportProps & {
  entry: WhatsAppExcerpt
  group: string
  setGroup: (name: string) => void
  busy: boolean
  setBusy: (busy: boolean) => void
  back: () => void
}

function ReviewExcerpt({
  organizationId, identity, messages, choices, onOpenMessage, entry, group, setGroup, busy, setBusy, back,
}: ReviewProps) {
  const { t } = useTranslation()
  const [text, setText] = useState(entry.text)
  const [reply, setReply] = useState("")
  const pickerId = useId()
  const [reference, setReference] = useState("")
  const [error, setError] = useState("")
  const [reviewKey, setReviewKey] = useState("")
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [savedId, setSavedId] = useState("")
  const postMessage = usePostMessage(organizationId)
  const posting = useRef(false)
  const body = whatsappComment(group, { ...entry, text })
  const record = choices.find((item) => item.value === reference)
  const existing = useMemo(() => body && record && messages.find((row) =>
    row.body === body && row.id != null && sameMessageSource(row, record)
  ), [body, record, messages])
  const saved = savedId || (existing && String(existing.id))

  async function submit() {
    if (!record || !body || posting.current || saved) return
    posting.current = true
    setBusy(true)
    setError("")
    try {
      if (!reviewKey) {
        setReviewKey(await excerptPostKey(organizationId, identity, record, body))
        return
      }
      const expected = { model: record.model, resId: BigInt(record.resId), idempotencyKey: reviewKey }
      const effect = unconfirmed
        ? await confirmPostedMessage(organizationId, expected)
        : await postMessage.mutateAsync({ ...expected, body, parentId: null, attachmentIds: [] })
      if (!effect) throw new UnconfirmedPostedMessageError()
      setSavedId(effect.id)
      setUnconfirmed(false)
    } catch (reason) {
      if (unconfirmed || reason instanceof UnconfirmedPostedMessageError) setUnconfirmed(true)
      else setError(t("messages.capture.postFailed", {
        defaultValue: "Could not save this comment. Check your connection and permissions. Your draft is still here.",
      }))
    } finally {
      posting.current = false
      setBusy(false)
    }
  }

  const unknown = t("messages.capture.unknown", { defaultValue: "Unknown sender" })
  const tooLong = text.trim().length > MAX_EXCERPT_LENGTH
  return (
    <>
      {!unconfirmed && <Button variant="ghost" size="sm" disabled={busy} onClick={() => {
        if (reviewKey && !savedId) {
          setReviewKey("")
          setError("")
        } else back()
      }}>
        <ArrowLeft />
        {reviewKey && !savedId ? t("messages.capture.edit", { defaultValue: "Edit excerpt" })
          : t("messages.capture.another", { defaultValue: "Select another message" })}
      </Button>}
      {!reviewKey && (
        <fieldset className="min-w-0 space-y-4" disabled={busy}>
          <div className="space-y-1">
            <p className="font-medium">{entry.sender || unknown} · {entry.timestamp || t("messages.capture.noTime", { defaultValue: "Unknown time" })}</p>
            <p className="text-sm text-muted-foreground">
              {t("messages.capture.unverified", { defaultValue: "Verify the sender and local time separately. Review the text and remove unrelated or sensitive details." })}
            </p>
          </div>
          <label className="block space-y-2">
            <span className="font-medium">{t("messages.capture.excerpt", { defaultValue: "Selected report" })}</span>
            <Textarea variant="plain" spellCheck={false} value={text} className="min-h-24 max-h-56"
              onChange={(event) => setText(event.target.value)} />
          </label>
          {tooLong && <p role="alert" className="text-destructive">
            {t("messages.capture.tooLong", { defaultValue: "Shorten this excerpt to {{limit}} characters.", limit: MAX_EXCERPT_LENGTH })}
          </p>}
          <WhatsAppCopyActions text={tooLong ? "" : text} reply={reply} setReply={setReply} />
          <label className="block space-y-2">
            <span className="font-medium">{t("messages.capture.source", { defaultValue: "Chat name for the record" })}</span>
            <Input value={group} maxLength={120} onChange={(event) => setGroup(event.target.value)} />
          </label>
          <div className="space-y-2">
            <label htmlFor={pickerId} className="font-medium">{t("messages.capture.target", { defaultValue: "ERP record" })}</label>
            <RecordPicker
              id={pickerId}
              value={record?.value ?? ""}
              onChange={setReference}
              options={choices}
              disabled={busy || !choices.length}
              placeholder={choices.length
                ? t("messages.capture.choose", { defaultValue: "Choose an available record" })
                : t("messages.capture.empty", { defaultValue: "No available records" })}
              searchPlaceholder={t("messages.capture.searchRecords", { defaultValue: "Search available records" })}
              emptyText={t("messages.capture.noMatchingRecord", { defaultValue: "No matching records" })}
            />
          </div>
        </fieldset>
      )}
      {reviewKey && (
        <div className="space-y-3">
          <h3 className="font-semibold">{record?.label || t("messages.capture.missing", { defaultValue: "Record unavailable" })}</h3>
          <div className="space-y-2 rounded-(--panel-radius) border bg-muted/40 p-(--panel-padding)">
            <p className="font-medium">{group.trim()}</p>
            <p className="text-sm text-muted-foreground">
              {t("messages.capture.attribution", { defaultValue: "Unverified WhatsApp excerpt" })} · {entry.sender || unknown} {entry.timestamp}
            </p>
            <p className="whitespace-pre-wrap">{text.trim()}</p>
          </div>
          {!saved && <p>{t("messages.capture.audience", { defaultValue: "Other users in your organization may see this comment in Messages. Record followers may receive a preview. Check that the chat name, sender and text can be shared." })}</p>}
        </div>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {saved ? (
        <div className="space-y-2">
          <p role="status">{savedId
            ? t("messages.capture.confirmed", { defaultValue: "Comment saved to the record." })
            : t("messages.capture.saved", { defaultValue: "This excerpt is already on the selected record." })}</p>
          <Button onClick={() => onOpenMessage(saved)}>{t("messages.capture.open", { defaultValue: "Open comment" })}</Button>
        </div>
      ) : (
        <>
          {unconfirmed && <p role="status">{t("messages.capture.unknownOutcome", { defaultValue: "The post is unconfirmed. Check its outcome without posting again." })}</p>}
          <Button disabled={!body || !record || busy} onClick={() => void submit()}>
            {unconfirmed ? t("messages.workspace.checkOutcome", { defaultValue: "Check outcome" })
              : reviewKey ? t("messages.capture.confirm", { defaultValue: "Post comment" })
                : t("messages.capture.review", { defaultValue: "Review comment" })}
          </Button>
        </>
      )}
    </>
  )
}
