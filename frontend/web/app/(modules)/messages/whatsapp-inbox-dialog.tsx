"use client"

import { useId, useMemo, useState, type ReactNode } from "react"
import Link from "next/link"
import { ArrowLeft, ChevronDown, ChevronRight, Inbox, MessageCircle, RefreshCw } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { useContacts, useCrmConversationMessages, useCrmConversations } from "@lumiere/query-hooks/hooks/crm"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { mergeModuleStates, moduleQueryState } from "@lumiere/ui/lib/module-data-state"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { WhatsAppSend } from "./whatsapp-send"
import { WhatsAppCopyActions } from "./whatsapp-copy-actions"
import { inboundWhatsAppThreads, type InboxScope, type InboundThread } from "./whatsapp-inbox"

export function WhatsAppTools({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const label = t("messages.inbox.tools", { defaultValue: "WhatsApp" })
  return (
    <>
      <Button variant="outline" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
        <MessageCircle />{label}<ChevronDown className={expanded ? "rotate-180" : undefined} />
      </Button>
      <div id={id} role="group" aria-label={label} hidden={!expanded} className={expanded ? "flex flex-wrap gap-2" : "hidden"}>
        {children}
      </div>
    </>
  )
}

type InboxProps = InboxScope & { scopeKey: string; canSend?: boolean }

export function WhatsAppInboxDialog(props: InboxProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-8" />}>
        <Inbox />{t("messages.inbox.trigger", { defaultValue: "Received messages" })}
      </DialogTrigger>
      <ErpModalContent size="form">
        <ErpModalHeader>
          <DialogTitle>{t("messages.inbox.title", { defaultValue: "WhatsApp inbox" })}</DialogTitle>
          <DialogDescription>
            {t("messages.inbox.description", { defaultValue: "Incoming texts received by this company through the WhatsApp Business Platform. Only conversations linked to contacts you can access appear here." })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {open && <InboxSession key={props.scopeKey} {...props} />}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}

const PAGE = 20

function InboxSession({ organizationId, companyId, scopeKey, canSend }: InboxProps) {
  const { t } = useTranslation()
  const contacts = useContacts(organizationId, undefined, scopeKey)
  const chats = useCrmConversations(organizationId, undefined, scopeKey)
  const messages = useCrmConversationMessages(organizationId, undefined, scopeKey)
  const queries = [contacts, chats, messages]
  const state = mergeModuleStates(queries.map(moduleQueryState))
  // Require a fresh result for this viewer on each opening. Keep an active
  // draft through same-session background refreshes, but fail closed on errors.
  const ready = state.status === "ready" && queries.every(query => query.isFetchedAfterMount && query.data)
  const threads = useMemo(() => ready ? inboundWhatsAppThreads(
    { organizationId, companyId }, contacts.data ?? [], chats.data ?? [], messages.data ?? [],
  ) : [], [ready, organizationId, companyId, contacts.data, chats.data, messages.data])
  const [query, setQuery] = useState("")
  const [count, setCount] = useState(PAGE)
  const [selected, setSelected] = useState<bigint | null>(null)
  if (state.status !== "ready" && state.status !== "loading") return <ModuleDataNotice state={state} />
  if (!ready) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>

  const term = query.trim().toLowerCase()
  const thread = threads.find(item => item.id === selected)
  if (thread) return <History key={String(thread.id)} canSend={canSend} organizationId={organizationId} companyId={companyId} thread={thread} term={term} onBack={() => setSelected(null)} />

  const matches = term ? threads.filter(item => item.name.toLowerCase().includes(term) ||
    item.messages.some(message => message.body.toLowerCase().includes(term))) : threads
  const search = t("messages.inbox.search", { defaultValue: "Search contacts and received texts" })
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Input type="search" aria-label={search} placeholder={search} value={query} autoComplete="off"
          onChange={event => { setQuery(event.target.value); setCount(PAGE) }} />
        <Button variant="outline" size="icon" aria-label={t("messages.inbox.refresh", { defaultValue: "Refresh inbox" })}
          onClick={() => queries.forEach(source => void source.refetch())}><RefreshCw /></Button>
      </div>
      {!matches.length && <p role="status" className="text-sm text-muted-foreground">
        {term ? t("messages.inbox.noMatches", { defaultValue: "No conversations match your search." })
          : t("messages.inbox.empty", { defaultValue: "No incoming WhatsApp texts are available for this company." })}
      </p>}
      <ul className="divide-y">
        {matches.slice(0, count).map(item => (
          <li key={String(item.id)}>
            <Button className="h-auto w-full justify-between py-3 text-left" variant="ghost" onClick={() => setSelected(item.id)}>
              <span className="min-w-0">
                <span className="block truncate">{item.name}</span>
                <span className="block truncate font-normal text-muted-foreground">{item.messages[0]?.body}</span>
              </span>
              <ChevronRight />
            </Button>
          </li>
        ))}
      </ul>
      {count < matches.length && <Button variant="outline" onClick={() => setCount(count + PAGE)}>
        {t("messages.inbox.moreContacts", { defaultValue: "More conversations" })}
      </Button>}
    </div>
  )
}

function History({ organizationId, companyId, thread, term, onBack, canSend }: InboxScope & { canSend?: boolean; thread: InboundThread; term: string; onBack: () => void }) {
  const { t } = useTranslation()
  const [reply, setReply] = useState("")
  const [count, setCount] = useState(PAGE)
  const [selectedId, setSelectedId] = useState<bigint | null>(null)
  const [showAll, setShowAll] = useState(!term || thread.name.toLowerCase().includes(term))
  const visible = showAll ? thread.messages : thread.messages.filter(message => message.body.toLowerCase().includes(term))
  const page = visible.slice(0, count)
  const selected = page.find(item => item.id === selectedId)
  return (
    <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
      <Button variant="ghost" size="sm" onClick={onBack}>
        <ArrowLeft />{t("messages.inbox.back", { defaultValue: "Conversations" })}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{thread.name}</h3>
        <Link className="underline underline-offset-2" href={`/crm?tab=contacts&filter=id%3A${thread.contactId}`} prefetch={false}>
          {t("messages.inbox.contact", { defaultValue: "Open CRM contact" })}
        </Link>
      </div>
      <fieldset className="min-w-0 space-y-2">
        <legend className="text-muted-foreground">{t("messages.inbox.select", { defaultValue: "Select a received text to copy. Newest first." })}</legend>
        {!showAll && <Button variant="link" size="sm" onClick={() => setShowAll(true)}>
          {t("messages.inbox.showAll", { defaultValue: "Show all received texts" })}
        </Button>}
        <div className="max-h-64 divide-y overflow-auto rounded-(--panel-radius) border">
          {page.map(message => (
            <label key={String(message.id)} className="flex cursor-pointer items-start gap-3 px-(--panel-padding) py-(--item-padding) has-checked:bg-muted">
              <input type="radio" name="received-text" className="mt-1" checked={selectedId === message.id}
                onChange={() => setSelectedId(message.id)} />
              <span dir="auto" className="whitespace-pre-wrap">{message.body}</span>
            </label>
          ))}
          {count < visible.length && <Button variant="ghost" onClick={() => setCount(count + PAGE)}>
            {t("messages.inbox.older", { defaultValue: "Older messages" })}
          </Button>}
        </div>
      </fieldset>
      {selected && (
        <Link className="block underline underline-offset-2"
          href={`/pos?tab=admin&cashReportMessageId=${selected.id}`} prefetch={false}>
          {t("messages.inbox.cashReview", { defaultValue: "Review this report in a POS session" })}
        </Link>
      )}
      {selected && canSend && <WhatsAppSend organizationId={String(organizationId)} companyId={String(companyId)} messageId={String(selected.id)} />}
      <WhatsAppCopyActions key={String(selectedId)} text={selected?.body ?? ""} reply={reply} setReply={setReply} />
    </div>
  )
}
