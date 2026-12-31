"use client"

import { useId, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { ArrowLeft, ChevronRight, MessageCircle, Reply, Send, UsersRound } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { newCorrelationId } from "@lumiere/erp-workflows"
import { Button } from "@lumiere/ui/components/button"
import { Dialog, DialogDescription, DialogTitle, DialogTrigger } from "@lumiere/ui/components/dialog"
import { ErpModalBody, ErpModalContent, ErpModalHeader } from "@lumiere/ui/components/erp-modal"
import { Input } from "@lumiere/ui/components/input"
import { MultiRecordPicker } from "@lumiere/ui/components/multi-record-picker"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { Textarea } from "@lumiere/ui/components/textarea"
import { apiFetch } from "@/lib/api-fetch"
import {
  participantName, teamReceipt, teamUrl, teamView,
  type TeamChat, type TeamCommand, type TeamScope, type TeamView,
} from "./team-chat"

interface Props extends TeamScope {
  scopeKey: string
  canCreate: boolean
}

export function TeamChatDialog(props: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const title = t("messages.team.title", { defaultValue: "Team chat" })
  return (
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogTrigger render={<Button variant="outline" className="min-h-11 sm:min-h-8" />}>
        <UsersRound />{title}
      </DialogTrigger>
      <ErpModalContent size="form" showCloseButton={!busy}>
        <ErpModalHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {t("messages.team.description", { defaultValue: "Internal conversations for this company. Only current chat members can read the history." })}
          </DialogDescription>
        </ErpModalHeader>
        <ErpModalBody>
          {open && <Session key={props.scopeKey} {...props} busy={busy} setBusy={setBusy} />}
        </ErpModalBody>
      </ErpModalContent>
    </Dialog>
  )
}

type Mode = "list" | "direct" | "group" | "chat" | "members"
type Post = (command: TeamCommand) => void

function Session(props: Props & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<Mode>("list")
  const [chatId, setChatId] = useState<string>()
  const [before, setBefore] = useState<string>()
  const [attempt, setAttempt] = useState<TeamCommand>()
  const [error, setError] = useState("")
  const sending = useRef(false)
  const [version, setVersion] = useState(0)
  const query = useQuery({
    queryKey: ["team-chat", props.scopeKey, props.organizationId, props.companyId, props.actorId, chatId, before],
    queryFn: async ({ signal }) => {
      const result = await apiFetch(teamUrl(props, chatId, before), { signal, cache: "no-store" })
      if (!result.ok) throw new Error("chat_unavailable")
      return teamView(await result.json(), props, chatId)
    },
    gcTime: 0, staleTime: 0, retry: false,
    refetchInterval: props.busy ? false : 10_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: "always",
  })
  const data = query.data
  const chat = data?.chats.find(item => item.id === chatId)
  const canWrite = props.canCreate && data?.canCreate === true
  const denied = chatId && !chat
  const canManage = chat?.kind === "group" && chat.creator === props.actorId

  function navigate(next: Mode, id?: string) {
    setMode(next)
    setChatId(id)
    setBefore(undefined)
    setError("")
    setAttempt(undefined)
  }

  async function post(command: TeamCommand) {
    if (sending.current || !canWrite || denied || query.isError) return
    sending.current = true
    props.setBusy(true)
    setError("")
    try {
      const result = await apiFetch(teamUrl(props), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify(command),
      })
      if (!result.ok) {
        if (result.status >= 400 && result.status < 500 && result.status !== 408) {
          setAttempt(undefined)
          setError(t("messages.team.rejected", { defaultValue: "The request was rejected. Check your access and the current chat members." }))
          await query.refetch()
          return
        }
        throw new Error("team_unknown")
      }
      const saved = teamReceipt(await result.json(), command)
      setVersion(current => current + 1)
      navigate("chat", saved.chatId)
      if (saved.chatId === chatId && !before) await query.refetch()
    } catch {
      // Keep the original request key and exact payload until a receipt is available.
      setAttempt(command)
    } finally {
      sending.current = false
      props.setBusy(false)
    }
  }

  if (query.isError) return (
    <div role="alert" className="space-y-3">
      <p>{t("messages.team.failed", { defaultValue: "Could not verify access to team chat for this company." })}</p>
      <Button variant="outline" onClick={() => void query.refetch()}>{t("common.retry", { defaultValue: "Retry" })}</Button>
    </div>
  )
  if (!data || !query.isFetchedAfterMount) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  const person = (id: string) => participantName(data, id, t("messages.team.person", { defaultValue: "Member" }))
  const title = (item: TeamChat) => item.kind === "group" ? item.title : person(item.members.find(id => id !== props.actorId)!)
  const unavailable = denied || (mode === "members" && !canManage) ||
    (!canWrite && (mode === "direct" || mode === "group" || mode === "members"))
  return (
    <div className="space-y-3 text-sm [overflow-wrap:anywhere]">
      {mode !== "list" && <Button variant="ghost" size="sm" disabled={props.busy}
        onClick={() => mode === "members" && chat ? navigate("chat", chat.id) : navigate("list")}>
        <ArrowLeft />{mode === "members" && chat ? title(chat) : t("messages.team.list", { defaultValue: "All chats" })}
      </Button>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {unavailable ? (
        <p role="status">{t("messages.team.removed", { defaultValue: "This chat or action is no longer available." })}</p>
      ) : (
        <>
          {attempt && canWrite && (
            <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
              <p role="alert">{t("messages.team.unknown", { defaultValue: "The request is unconfirmed. Retry the same request to check without duplicating it." })}</p>
              <Button variant="outline" disabled={props.busy} onClick={() => void post(attempt)}>
                {t("messages.team.retry", { defaultValue: "Retry request" })}
              </Button>
            </div>
          )}
          <fieldset className="min-w-0 space-y-3" disabled={props.busy || Boolean(attempt)}>
            {mode === "list" && <ChatList data={data} title={title} canWrite={canWrite} navigate={navigate} />}
            {(mode === "direct" || mode === "group" || mode === "members") && (
              <Participants key={mode + chat?.revision} data={data} person={person}
                kind={mode === "direct" ? "direct" : "group"} chat={chat} post={post} />
            )}
            {mode === "chat" && chat && (
              <Conversation key={chat.id + ":" + chat.revision + ":" + version}
                chat={chat} title={title(chat)} data={data} person={person} canWrite={canWrite}
                post={post} manage={canWrite && canManage ? () => navigate("members", chat.id) : undefined}
                before={before} setBefore={setBefore} />
            )}
          </fieldset>
        </>
      )}
    </div>
  )
}

interface ListProps {
  data: TeamView
  title: (chat: TeamChat) => string
  canWrite: boolean
  navigate: (next: Mode, id?: string) => void
}

function ChatList({ data, title, canWrite, navigate }: ListProps) {
  const { t } = useTranslation()
  const [search, setSearch] = useState("")
  const filtered = data.chats.filter(item => title(item).toLowerCase().includes(search.trim().toLowerCase()))
  const label = t("messages.team.search", { defaultValue: "Search chats" })
  return (
    <>
      {canWrite && <div className="flex flex-wrap gap-2">
        <Button onClick={() => navigate("direct")}>
          <MessageCircle />{t("messages.team.direct", { defaultValue: "Direct message" })}
        </Button>
        <Button variant="outline" onClick={() => navigate("group")}>
          <UsersRound />{t("messages.team.group", { defaultValue: "New group" })}
        </Button>
      </div>}
      {data.chats.length > 0 && <Input type="search" autoComplete="off" aria-label={label}
        placeholder={label} value={search} onChange={event => setSearch(event.target.value)} />}
      {!filtered.length && <p className="text-muted-foreground" role="status">
        {t("messages.team.noChats", { defaultValue: "No chats to show." })}
      </p>}
      <ul className="divide-y">
        {filtered.map(item => (
          <li key={item.id}>
            <Button className="h-auto w-full justify-start py-3" variant="ghost" onClick={() => navigate("chat", item.id)}>
              {item.kind === "group" ? <UsersRound /> : <MessageCircle />}
              <span className="truncate">{title(item)}</span><ChevronRight className="ml-auto" />
            </Button>
          </li>
        ))}
      </ul>
    </>
  )
}

interface ParticipantsProps {
  data: TeamView
  person: (id: string) => string
  kind: TeamChat["kind"]
  chat?: TeamChat
  post: Post
}

function Participants({ data, person, kind, chat, post }: ParticipantsProps) {
  const { t } = useTranslation()
  const picker = useId()
  const [title, setTitle] = useState("")
  const [members, setMembers] = useState(() => chat?.members.filter(id => id !== data.actorId && Object.hasOwn(data.people, id)) ?? [])
  const options = Object.keys(data.people).filter(id => id !== data.actorId)
    .map(value => ({ value, label: person(value) })).sort((a, b) => a.label.localeCompare(b.label))
  const shared = {
    id: picker, options,
    placeholder: t("messages.team.choose", { defaultValue: "Choose colleagues" }),
    searchPlaceholder: t("messages.team.find", { defaultValue: "Search colleagues" }),
    emptyText: t("messages.team.empty", { defaultValue: "No matching colleagues" }),
  }
  const group = kind === "group"
  const invalid = (!chat && (!members.length || (group && !title.trim()))) ||
    members.length > 99 || members.some(id => !Object.hasOwn(data.people, id))
  return (
    <>
      {chat && <h3 className="font-semibold">{chat.title}</h3>}
      {group && !chat && (
        <label className="block space-y-1">
          <span>{t("messages.team.name", { defaultValue: "Group name" })}</span>
          <Input value={title} maxLength={100} onChange={event => setTitle(event.target.value)} />
        </label>
      )}
      <div className="space-y-2">
        <label htmlFor={picker}>
          {group ? t("messages.team.members", { defaultValue: "Group members" }) : t("messages.team.peer", { defaultValue: "Colleague" })}
        </label>
        {group ? <MultiRecordPicker {...shared} value={members} onChange={setMembers}
          removeLabel={name => t("messages.team.remove", { defaultValue: "Remove {{name}}", name })} />
          : <RecordPicker {...shared} value={members[0] ?? ""} onChange={id => setMembers([id])} />}
        {group && <p className="text-muted-foreground">
          {t("messages.team.scope", { defaultValue: "You stay in the group. Added members can read its full history. Removed members lose access. Choose up to 99 colleagues." })}
        </p>}
      </div>
      <Button disabled={invalid} onClick={() => post(chat
        ? { action: "members", chatId: chat.id, revision: chat.revision, members }
        : { action: "create", title: title.trim(), kind, members, requestKey: newCorrelationId() })}>
        {chat ? t("messages.team.update", { defaultValue: "Save members" }) :
          group ? t("messages.team.create", { defaultValue: "Create group" }) :
            t("messages.team.open", { defaultValue: "Open chat" })}
      </Button>
    </>
  )
}

interface ConversationProps {
  chat: TeamChat
  title: string
  data: TeamView
  person: (id: string) => string
  canWrite: boolean
  post: Post
  manage?: () => void
  before?: string
  setBefore: (value?: string) => void
}

function Conversation({ chat, title, data, person, canWrite, post, manage, before, setBefore }: ConversationProps) {
  const { t } = useTranslation()
  const [body, setBody] = useState("")
  const [replyId, setReplyId] = useState<string>()
  const editor = useRef<HTMLTextAreaElement>(null)
  const reply = data.messages.find(item => item.id === replyId)
  const active = chat.members.filter(id => Object.hasOwn(data.people, id))
  const compose = t("messages.team.message", { defaultValue: "Message to this chat" })
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        {manage && <Button variant="outline" size="sm" onClick={manage}>
          {t("messages.team.manage", { defaultValue: "Manage members" })}
        </Button>}
      </div>
      {chat.kind === "group" && <p className="text-muted-foreground">{active.map(person).join(", ")}</p>}
      {canWrite && active.length > 1 && <div className="space-y-2">
        {replyId && <div className="flex items-center justify-between gap-2 rounded-(--panel-radius) border p-2">
          <span className="line-clamp-2">{reply?.body ?? t("messages.team.expired", { defaultValue: "The selected reply is no longer on this page." })}</span>
          <Button variant="ghost" size="sm" onClick={() => setReplyId(undefined)}>
            {t("messages.team.cancelReply", { defaultValue: "Cancel reply" })}
          </Button>
        </div>}
        <Textarea ref={editor} variant="plain" className="max-h-40" aria-label={compose} placeholder={compose}
          value={body} maxLength={4000} onChange={event => setBody(event.target.value)} />
        <Button disabled={!body.trim() || Boolean(replyId && !reply)} onClick={() => post({
          action: "send", chatId: chat.id, revision: chat.revision, body: body.trim(),
          requestKey: newCorrelationId(), replyTo: reply?.id ?? null,
        })}><Send />{t("messages.team.send", { defaultValue: "Send to chat" })}</Button>
      </div>}
      <div className="flex items-center justify-between gap-2">
        <p className="text-muted-foreground">{t("messages.team.history", { defaultValue: "History, newest first" })}</p>
        {before && <Button variant="outline" size="sm" onClick={() => setBefore()}>
          {t("messages.team.latest", { defaultValue: "Latest messages" })}
        </Button>}
      </div>
      {!data.messages.length && <p role="status">{t("messages.team.emptyChat", { defaultValue: "No messages yet." })}</p>}
      <ol className="divide-y">
        {data.messages.map(item => (
          <li key={item.id} className="space-y-1 py-3">
            <div className="flex flex-wrap items-center gap-2">
              <strong>{item.author === data.actorId ? t("messages.team.you", { defaultValue: "You" }) : person(item.author)}</strong>
              <time className="text-xs text-muted-foreground" dateTime={item.sentAt}>{new Date(item.sentAt).toLocaleString()}</time>
              {canWrite && active.length > 1 && <Button className="ml-auto" variant="ghost" size="sm"
                onClick={() => { setReplyId(item.id); editor.current?.focus() }}>
                <Reply />{t("messages.team.reply", { defaultValue: "Reply" })}
              </Button>}
            </div>
            {item.replyPreview && <blockquote className="rounded-md bg-muted/40 px-2.5 py-1.5 text-muted-foreground">{item.replyPreview}</blockquote>}
            <p className="whitespace-pre-wrap" dir="auto">{item.body}</p>
          </li>
        ))}
      </ol>
      {data.hasOlder && <Button variant="outline" onClick={() => setBefore(data.messages.at(-1)?.id)}>
        {t("messages.team.older", { defaultValue: "Older messages" })}
      </Button>}
    </>
  )
}
