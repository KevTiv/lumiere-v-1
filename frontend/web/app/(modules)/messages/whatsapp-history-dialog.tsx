"use client"

import { useId, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Archive, ArrowLeft, FileUp, Paperclip, Search } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { importHistory, listHistory, reviewHistory } from "./whatsapp-history-api"
import type { HistoryFilter, HistoryImport, HistoryItem, HistoryReview, HistoryScope } from "./whatsapp-history-types"
import {
  Choice, HistoryPager, HistorySelection, useHistoryLabels, type HistoryContact,
} from "./whatsapp-history-controls"
import { HistoryImportPanel } from "./whatsapp-history-import"
import { ReceiptStatus } from "./whatsapp-history-receipt"
import { HistoryHandoff, HistoryReviewPanel } from "./whatsapp-history-review"

interface Props extends HistoryScope {
  contacts: HistoryContact[]
}

export function WhatsAppHistoryDialog({ contacts, ...scope }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-8" />}>
        <Archive />{t("messages.history.trigger", { defaultValue: "Chat exports" })}
      </DialogTrigger>
      <ErpModalContent size="record" showCloseButton={!busy}>
        <ErpModalHeader>
          <DialogTitle>{t("messages.history.heading", { defaultValue: "WhatsApp export history" })}</DialogTitle>
          <DialogDescription>
            {t("messages.history.warning", {
              defaultValue: "These files are supplied by users. Sender names, times and text are unverified. For live messages from WhatsApp, open Received messages.",
            })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {open && <Session key={JSON.stringify(scope)} scope={scope} contacts={contacts} busy={busy} setBusy={setBusy} />}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}

interface SessionProps {
  scope: HistoryScope
  contacts: HistoryContact[]
  busy: boolean
  setBusy: (busy: boolean) => void
}

const MAX_REVIEW = 100

function Session({ scope, contacts, busy, setBusy }: SessionProps) {
  const { t } = useTranslation()
  const { statuses, modules } = useHistoryLabels()
  const sourceId = useId()
  const [mode, setMode] = useState<"list" | "upload" | "review">("list")
  const [filters, setFilters] = useState<HistoryFilter>({})
  const [search, setSearch] = useState("")
  const [pages, setPages] = useState<string[]>([])
  const [selected, setSelected] = useState(new Map<string, HistoryItem>())
  const [review, setReview] = useState<HistoryItem[]>([])
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [denied, setDenied] = useState(false)
  const locked = useRef(false)
  const before = pages.at(-1)
  // Review can span multiple result pages. Revalidate exactly the selected
  // records, independent of filters that may no longer match their new state.
  const activeFilter: HistoryFilter = mode === "review" ? { ids: review.map(item => item.id) } : { ...filters, before }
  const query = useQuery({
    queryKey: ["whatsapp-history", scope, activeFilter],
    queryFn: () => listHistory(scope, activeFilter),
    enabled: !denied,
    retry: false, gcTime: 0, staleTime: 0, refetchOnWindowFocus: "always",
    refetchInterval: query => mode !== "upload" && !denied && !busy && query.state.status === "success" &&
      query.state.data?.items.some(({ attachment }) => attachment?.scan === "pending" ||
        (attachment?.scan === "clean" && attachment.ocr === "pending")) ? 8_000 : false,
  })

  function show(next: typeof mode, items: HistoryItem[] = []) {
    setMode(next)
    setReview(items)
    setNotice("")
    setError("")
  }

  function filter(next: HistoryFilter) {
    setSelected(new Map())
    setPages([])
    setFilters(next)
  }

  async function save(payload: HistoryImport | HistoryReview[]) {
    if (locked.current || query.isError || !query.data || denied) return
    locked.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try {
      if (Array.isArray(payload)) {
        await reviewHistory(scope, payload)
        show("list")
        setSelected(new Map())
        setNotice(t("messages.history.saved", { defaultValue: "Review saved for {{count}} messages.", count: payload.length }))
      } else {
        const result = await importHistory(scope, payload)
        show("list")
        setSearch("")
        filter({ source: payload.source })
        setNotice(t("messages.history.completed", {
          defaultValue: "Imported {{inserted}} messages. Skipped {{duplicates}} duplicates. Added {{updated}} missing files to pending messages.",
          ...result,
        }))
        await query.refetch()
      }
    } catch (cause) {
      const status = cause && typeof cause === "object" && "status" in cause ? cause.status : 0
      if (status === 401 || status === 403) {
        setDenied(true)
        setSelected(new Map())
        setReview([])
      } else if (status === 409) {
        show("list")
        setSelected(new Map())
        setError(t("messages.history.stale", { defaultValue: "A report changed. Check its current version before reviewing again." }))
        if (!Array.isArray(payload)) await query.refetch()
      } else if (status === 413) {
        setError(t("messages.history.tooLarge", { defaultValue: "The selection exceeds 20 MiB. Select fewer messages or leave files out." }))
      } else if (status === 400 || status === 422) {
        setError(t("messages.history.invalidFields", { defaultValue: "Check the selected records and proposal fields. Enter decimals without commas and three-letter currency codes." }))
      } else {
        setError(t("messages.history.unknown", { defaultValue: "The server did not confirm the change. Check history before retrying." }))
      }
    } finally {
      locked.current = false
      setBusy(false)
    }
  }

  if (denied || query.isError) return (
    <div role="alert" className="space-y-2">
      <p>{t("messages.history.unavailable", { defaultValue: "Unable to verify export history access for this company." })}</p>
      {!denied && <Button variant="outline" onClick={() => void query.refetch()}>{t("common.retry", { defaultValue: "Retry" })}</Button>}
    </div>
  )
  if (!query.data || !query.isFetchedAfterMount) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  const data = query.data
  const canReopen = filters.status === "approved" || filters.status === "rejected"
  const selectable = (row: HistoryItem) => data.canApprove && !row.appliedId &&
    (canReopen ? row.status === filters.status : row.status === "pending")
  const eligible = data.items.filter(selectable)
  const fullPage = eligible.length > 0 && eligible.every(item => selected.has(item.id))
  const countAfterPage = selected.size + eligible.filter(item => !selected.has(item.id)).length
  function select(rows: HistoryItem[], checked: boolean) {
    const next = new Map(selected)
    for (const row of rows) {
      if (checked && selectable(row)) next.set(row.id, row)
      else next.delete(row.id)
    }
    if (next.size <= MAX_REVIEW) setSelected(next)
  }
  // Receipt processing updates the attachment without editing the proposal.
  const current = new Map(data.items.map(row => [row.id, row]))
  const stale = review.some(item => current.get(item.id)?.revision !== item.revision)
  const reviewed = stale ? review : review.map(item => current.get(item.id)!)
  const clear = t("messages.history.allChats", { defaultValue: "All chats" })
  const searchLabel = t("messages.history.search", { defaultValue: "Search imported messages" })
  return (
    <fieldset disabled={busy} aria-busy={busy} className="min-w-0 space-y-3 text-sm [overflow-wrap:anywhere]">
      {mode !== "list" && (
        <Button size="sm" variant="ghost" onClick={() => {
          if (stale) setSelected(new Map())
          show("list")
        }}>
          <ArrowLeft />{t("messages.history.back", { defaultValue: "Back to history" })}
        </Button>
      )}
      {notice && <p role="status" className="rounded-(--panel-radius) border px-(--panel-padding) py-(--item-padding)">{notice}</p>}
      {busy && <p role="status">{t("messages.history.saving", { defaultValue: "Saving…" })}</p>}
      {mode === "upload" && (data.canImport ? (
        <HistoryImportPanel scope={scope} sources={data.sources} contacts={contacts} onImport={input => void save(input)} />
      ) : <p role="alert">{t("messages.history.revoked", { defaultValue: "Import access is no longer available." })}</p>)}
      {mode === "review" && (
        <HistoryReviewPanel scope={scope} contacts={contacts} items={reviewed} stale={stale} refresh={() => query.refetch()}
          canApprove={data.canApprove} canImport={data.canImport} submit={actions => void save(actions)} />
      )}
      {mode === "list" && (
        <>
          <div className="flex flex-wrap gap-2">
            <form className="flex min-w-0 grow items-center gap-2" onSubmit={event => {
              event.preventDefault()
              filter({ ...filters, q: search.trim() || undefined })
            }}>
              <Input type="search" autoComplete="off" maxLength={120} value={search} aria-label={searchLabel} placeholder={searchLabel}
                onChange={event => setSearch(event.target.value)} />
              <Button type="submit" variant="outline"><Search />{t("messages.history.find", { defaultValue: "Search" })}</Button>
            </form>
            {data.canImport && <Button onClick={() => show("upload")}>
              <FileUp />{t("messages.history.new", { defaultValue: "Preview export" })}
            </Button>}
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            <div className="min-w-0 space-y-1">
              <label className="font-medium" htmlFor={sourceId}>{t("messages.history.chat", { defaultValue: "Chat" })}</label>
              <RecordPicker id={sourceId} value={filters.source ?? ""} options={[
                { value: "", label: clear }, ...data.sources.map(source => ({ label: source, value: source })),
              ]} onChange={source => filter({ ...filters, source: source || undefined })} />
            </div>
            <Choice label={t("messages.history.status", { defaultValue: "Review status" })}
              options={statuses} value={filters.status} onChange={status => filter({ ...filters, status: status || undefined })}
              empty={t("messages.history.allStatuses", { defaultValue: "All statuses" })} />
            <Choice label={t("messages.history.module", { defaultValue: "Destination" })}
              options={modules} value={filters.module} onChange={module => filter({ ...filters, module: module || undefined })}
              empty={t("messages.history.allModules", { defaultValue: "All destinations" })} />
          </div>
          {data.canApprove && (eligible.length > 0 || selected.size > 0) && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <HistorySelection total={selected.size} fullPage={fullPage} disabled={!eligible.length || countAfterPage > MAX_REVIEW}
                togglePage={() => select(eligible, !fullPage)} clear={() => setSelected(new Map())} />
              <Button disabled={!selected.size} onClick={() => show("review", [...selected.values()])}>
                {t("messages.history.reviewSelected", { defaultValue: "Review selected" })}
              </Button>
            </div>
          )}
          {!data.items.length && <p className="text-muted-foreground" role="status">
            {t("messages.history.empty", { defaultValue: "No imported messages match this view." })}
          </p>}
          <ul className="max-h-[45vh] divide-y overflow-auto rounded-(--panel-radius) border" key={before}>
            {data.items.map(item => (
              <li key={item.id} className="flex min-w-0 items-start gap-3 px-(--panel-padding) py-(--item-padding) hover:bg-muted/40">
                {selectable(item) && <input type="checkbox" className="mt-1"
                  aria-label={t("messages.history.select", { defaultValue: "Select {{sender}} at {{time}}", sender: item.sender, time: item.timestamp })}
                  checked={selected.has(item.id)} disabled={selected.size >= MAX_REVIEW && !selected.has(item.id)}
                  onChange={event => select([item], event.target.checked)} />}
                <div className="min-w-0 grow space-y-2">
                  <button type="button" className="block w-full space-y-1 text-start focus-visible:ring-2" onClick={() => show("review", [item])}>
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {item.source} · {item.sender} · {item.timestamp}
                      {item.attachment && <Paperclip className="size-4" />}
                    </span>
                    {item.attachment && <ReceiptStatus file={item.attachment} />}
                    <span className="line-clamp-2 whitespace-pre-wrap" dir="auto">{item.text}</span>
                    <span className="block text-muted-foreground">{statuses[item.status]} · {modules[item.proposal.module]} · {item.proposal.title}</span>
                  </button>
                  <HistoryHandoff item={item} />
                </div>
              </li>
            ))}
          </ul>
          <HistoryPager page={pages.length} hasNext={Boolean(data.before)} change={page => {
            if (page < pages.length) setPages(pages.slice(0, -1))
            else if (data.before) setPages([...pages, data.before])
          }} />
        </>
      )}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </fieldset>
  )
}
