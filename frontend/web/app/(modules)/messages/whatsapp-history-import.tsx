"use client"

import { useMemo, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, FileArchive } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Input } from "@lumiere/ui/components/input"
import { readWhatsAppArchive } from "./whatsapp-archive"
import { extractWhatsApp } from "./whatsapp-extract"
import { listHistory } from "./whatsapp-history-api"
import type { ArchiveMessage, HistoryImport, HistoryScope } from "./whatsapp-history-types"
import { HistoryPager, HistorySelection, ProposalSummary, type HistoryContact } from "./whatsapp-history-controls"

const PAGE = 20
const MAX_MESSAGES = 10_000
const MAX_BYTES = 20 * 1024 * 1024

interface Props {
  scope: HistoryScope
  contacts: HistoryContact[]
  sources: string[]
  onImport: (input: HistoryImport) => void
}

export function HistoryImportPanel({ scope, contacts, sources, onImport }: Props) {
  const { t } = useTranslation()
  const [archive, setArchive] = useState<{ messages: ArchiveMessage[]; skipped: number }>()
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState("")
  const [source, setSource] = useState("")
  const [order, setOrder] = useState<HistoryImport["order"]>("DMY")
  const [includeFiles, setIncludeFiles] = useState(false)
  const [page, setPage] = useState(0)
  const [search, setSearch] = useState("")
  const [selection, setSelection] = useState<Set<number>>(new Set())
  const [review, setReview] = useState<HistoryImport>()
  const [authorized, setAuthorized] = useState(false)
  const knownSource = sources.find(item => item === source.trim())
  const previous = useQuery({
    queryKey: ["history-mappings", scope, knownSource],
    queryFn: () => listHistory(scope, { source: knownSource }),
    enabled: Boolean(knownSource),
    retry: false, gcTime: 0,
  })
  const mappings = useMemo(() => {
    if (!knownSource || previous.isError || !previous.data) return []
    const permitted = new Set(contacts.map(item => item.value))
    return previous.data.mappings.map(item => permitted.has(item.contactId) ? item : { ...item, contactId: "" })
  }, [knownSource, previous.isError, previous.data, contacts])

  const matches = useMemo(() => {
    const term = search.trim().toLowerCase()
    return archive?.messages.flatMap((message, index) => !term ||
      [message.sender, message.text, message.timestamp, message.attachment?.name].some(value => value?.toLowerCase().includes(term))
        ? [index] : []) ?? []
  }, [archive, search])
  const visible = matches.slice(page * PAGE, (page + 1) * PAGE)
  const fullPage = visible.length > 0 && visible.every(index => selection.has(index))

  async function load(file: File) {
    setLoading(true)
    setError("")
    try {
      const result = await readWhatsAppArchive(file)
      if (!result.messages.length) throw new Error("empty")
      setArchive(result)
    } catch {
      setError(t("messages.history.invalid", { defaultValue: "Could not read the export. Check its format and size, or export the chat again without media." }))
    } finally { setLoading(false) }
  }

  function select(indices: number[], checked: boolean) {
    const next = new Set(selection)
    for (const index of indices) {
      if (checked) next.add(index)
      else next.delete(index)
    }
    setError("")
    setSelection(next)
  }

  function prepare() {
    if (!archive || !source.trim() || !selection.size || selection.size > MAX_MESSAGES) return
    const messages = archive.messages.flatMap((message, index) => {
      if (!selection.has(index)) return []
      const proposal = extractWhatsApp(message, order, mappings)
      return [{ ...message, attachment: includeFiles ? message.attachment : undefined, proposal }]
    })
    const payload: HistoryImport = { source: source.trim(), order, authorized: true, messages }
    const mediaLength = messages.reduce((size, item) => size + (item.attachment?.data.length ?? 0), 0)
    if (mediaLength > MAX_BYTES || new Blob([JSON.stringify(payload)]).size > MAX_BYTES) {
      setError(t("messages.history.tooLarge", { defaultValue: "The selection exceeds 20 MiB. Select fewer messages or leave files out." }))
      return
    }
    setAuthorized(false)
    setError("")
    setReview(payload)
    setPage(0)
  }

  if (review) {
    const files = review.messages.filter(item => item.attachment).length
    const permitted = new Set(contacts.map(item => item.value))
    const invalidMatch = review.messages.some(({ proposal }) => proposal.contactId && !permitted.has(proposal.contactId))
    return (
      <div className="space-y-4">
        <Button size="sm" variant="ghost" onClick={() => { setReview(undefined); setPage(0) }}>
          <ArrowLeft />{t("messages.history.changeSelection", { defaultValue: "Change selection" })}
        </Button>
        <h3 className="font-semibold">{review.source}</h3>
        <p>{t("messages.history.uploadSummary", {
          defaultValue: "Company {{company}} will receive {{count}} messages and {{files}} files. Staff with history access in this company can read the original text, sender, time and proposed fields and download files that pass a malware scan.",
          company: scope.companyId, count: review.messages.length, files,
        })}</p>
        <ul className="max-h-64 divide-y overflow-auto rounded-(--panel-radius) border">
          {review.messages.slice(page * PAGE, (page + 1) * PAGE).map((item, index) => (
            <li className="space-y-1 px-(--panel-padding) py-(--item-padding)" key={index}>
              <p className="font-medium">{item.sender} · {item.timestamp}</p>
              <p dir="auto" className="whitespace-pre-wrap">{item.text}</p>
              {item.attachment && <p>{item.attachment.name}</p>}
              <ProposalSummary proposal={item.proposal} contacts={contacts} />
            </li>
          ))}
        </ul>
        <HistoryPager page={page} hasNext={(page + 1) * PAGE < review.messages.length} change={setPage} />
        <label className="flex items-start gap-2 rounded-(--control-radius) border bg-muted/40 px-(--panel-padding) py-(--item-padding)">
          <input type="checkbox" className="mt-1" checked={authorized} onChange={event => setAuthorized(event.target.checked)} />
          {t("messages.history.authorization", { defaultValue: "I am authorized to share these selected messages and files with this company and have checked them for sensitive information." })}
        </label>
        {invalidMatch && <p role="alert">{t("messages.history.contactUnavailable", { defaultValue: "Contact unavailable" })}</p>}
        <Button disabled={!authorized || invalidMatch} onClick={() => { if (authorized && !invalidMatch) onImport(review) }}>
          {t("messages.history.upload", { defaultValue: "Import selected messages" })}
        </Button>
      </div>
    )
  }

  if (!archive) return (
    <div className="space-y-3">
      <label className="block space-y-2">
        <span className="font-medium">{t("messages.history.file", { defaultValue: "Choose a WhatsApp text or ZIP export" })}</span>
        <Input type="file" accept=".txt,.zip,text/plain,application/zip" disabled={loading} onChange={event => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) void load(file)
        }} />
      </label>
      <p className="text-muted-foreground">{t("messages.history.local", {
        defaultValue: "The export opens on this device. Choose up to 10,000 messages per import, with a 20 MiB total limit. Review your selection before uploading.",
      })}</p>
      {loading && <p role="status">{t("messages.history.opening", { defaultValue: "Opening export…" })}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  )

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <FileArchive className="size-4" />
        <p>{t("messages.history.found", {
          defaultValue: "{{count}} messages in this export. {{skipped}} entries skipped.", count: archive.messages.length, skipped: archive.skipped,
        })}</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1">
          <span className="font-medium">{t("messages.history.sourceName", { defaultValue: "Chat name" })}</span>
          <Input maxLength={120} value={source} autoComplete="off" onChange={event => setSource(event.target.value)} />
        </label>
        <fieldset className="space-y-2">
          <legend className="font-medium">{t("messages.history.dateOrder", { defaultValue: "Date order in the export" })}</legend>
          <div className="flex flex-wrap gap-3">
            {(["DMY", "MDY"] as const).map(value => (
              <label className="flex items-center gap-1" key={value}>
                <input type="radio" name="dateOrder" checked={order === value} onChange={() => setOrder(value)} />
                {value === "DMY" ? t("messages.history.dmy", { defaultValue: "Day first" }) : t("messages.history.mdy", { defaultValue: "Month first" })}
              </label>
            ))}
          </div>
        </fieldset>
      </div>
      <p className="text-muted-foreground">
        {t("messages.history.mappingHint", { defaultValue: "Reuse the exact chat name to suggest contacts and stores from previously approved reports." })}
      </p>
      {previous.isError && knownSource && <p role="alert">{t("messages.history.mappingError", { defaultValue: "Previous matches could not be loaded. Review suggestions manually." })}</p>}
      {archive.messages.some(item => item.attachment) && (
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={includeFiles} onChange={event => setIncludeFiles(event.target.checked)} />
          {t("messages.history.includeScanned", {
            defaultValue: "Include files for selected messages (3 MiB each). The server must clear each file for malware before download, text extraction or approval.",
          })}
        </label>
      )}
      <Input type="search" autoComplete="off" placeholder={t("messages.history.localSearch", { defaultValue: "Search the export" })}
        aria-label={t("messages.history.localSearch", { defaultValue: "Search the export" })} value={search}
        onChange={event => { setSearch(event.target.value); setPage(0) }} />
      <HistorySelection total={selection.size} fullPage={fullPage} disabled={!visible.length || new Set([...selection, ...visible]).size > MAX_MESSAGES}
        togglePage={() => select(visible, !fullPage)} clear={() => select([...selection], false)} />
      {matches.length > PAGE && matches.length <= MAX_MESSAGES && (
        <Button variant="link" size="sm" onClick={() => { setSelection(new Set(matches)); setError("") }}>
          {t("messages.history.selectMatches", { defaultValue: "Select all {{count}} matches", count: matches.length })}
        </Button>
      )}
      {!matches.length && <p role="status">{t("messages.history.emptySearch", { defaultValue: "No matching messages." })}</p>}
      <ul className="max-h-80 divide-y overflow-auto rounded-(--panel-radius) border" key={page}>
        {visible.map(index => {
          const row = archive.messages[index]!
          return (
            <li key={index}>
              <label className="flex cursor-pointer items-start gap-3 px-(--panel-padding) py-(--item-padding) has-checked:bg-muted/50">
                <input type="checkbox" className="mt-1" checked={selection.has(index)}
                  disabled={!selection.has(index) && selection.size >= MAX_MESSAGES}
                  onChange={event => select([index], event.target.checked)} />
                <span className="min-w-0 space-y-1">
                  <span className="block font-medium">{row.sender} · {row.timestamp}</span>
                  <span dir="auto" className="block whitespace-pre-wrap">{row.text}</span>
                  {row.attachment && <span className="block text-muted-foreground">{row.attachment.name}</span>}
                </span>
              </label>
              <div className="px-3 pb-3 pl-9">
                <ProposalSummary proposal={extractWhatsApp(row, order, mappings)} contacts={contacts} />
              </div>
            </li>
          )
        })}
      </ul>
      <HistoryPager page={page} hasNext={(page + 1) * PAGE < matches.length} change={setPage} />
      {error && <p role="alert">{error}</p>}
      <Button disabled={!selection.size || !source.trim() || Boolean(knownSource && previous.isFetching)} onClick={prepare}>
        {t("messages.history.reviewUpload", { defaultValue: "Review selection" })}
      </Button>
    </div>
  )
}
