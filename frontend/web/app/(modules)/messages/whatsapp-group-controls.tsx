"use client"

import { useState, type ReactNode } from "react"
import Link from "next/link"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Copy, RefreshCw } from "lucide-react"
import { WhatsAppSend } from "./whatsapp-send"
import { WhatsAppGroupMembers } from "./whatsapp-group-members"
import {
  accessSchema, accessUrl, changeRequest, historySchema, withinWindow,
  type Action, type Discovery, type Grant, type HistoryMessage, type Scope,
} from "./whatsapp-group-access"

type Props = {
  scope: Scope
  actor: string
  groups: Discovery[]
  refresh: () => void
  createAction?: ReactNode
}

const readOptions = {
  retry: false, gcTime: 0, refetchOnWindowFocus: "always", refetchInterval: 15000,
} as const

async function load(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, cache: "no-store" })
  if (!response.ok) throw new Error("unavailable")
  return response.json()
}

export function WhatsAppGroupControls({ scope, actor, groups, refresh, createAction }: Props) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<string>()
  const [confirm, setConfirm] = useState<{ id: string; action: Action }>()
  const access = useQuery({
    ...readOptions, queryKey: ["whatsapp-group-access", actor, scope],
    queryFn: async ({ signal }) => accessSchema.parse(await load(accessUrl(scope), signal)),
  })
  const change = useMutation({
    retry: false,
    mutationFn: async ({ group, action }: { group: Grant | Discovery; action: Action }) => {
      const body = changeRequest(action, group, groups.find(entry => entry.id === group.id))
      const result = await fetch(accessUrl(scope, "grantId" in group ? group.grantId : undefined), {
        method: "PUT", cache: "no-store", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      })
      if (!result.ok) throw new Error("change")
    },
    onSuccess: async () => {
      setSelected(undefined)
      setConfirm(undefined)
      await access.refetch()
    },
  })
  const grants = access.isError ? [] : access.data?.groups ?? []
  const canManage = !access.isError && access.data?.canManage === true
  const canSend = !access.isError && access.data?.canSend === true
  const unselected = groups.filter(group => !grants.some(grant => grant.id === group.id))
  const actions: Record<Action, string> = {
    enable: t("messages.meta.enable", { defaultValue: "Enable reading" }),
    disable: t("messages.meta.disable", { defaultValue: "Stop reading" }),
    allowReplies: t("messages.meta.allowReplies", { defaultValue: "Allow replies" }),
    stopReplies: t("messages.meta.stopReplies", { defaultValue: "Stop replies" }),
  }
  const descriptions: Record<Action, string> = {
    enable: t("messages.meta.enableDetail", { defaultValue: "Save new text from verified CRM participants for authorized readers in this company? Replies start off." }),
    disable: t("messages.meta.disableDetail", { defaultValue: "Stop capture and replies, and hide this history? Enabling again starts a new history." }),
    allowReplies: t("messages.meta.allowDetail", { defaultValue: "Let authorized staff reply to recent reports? The whole group can see each reply." }),
    stopReplies: t("messages.meta.stopDetail", { defaultValue: "Keep receiving new reports and turn off replies?" }),
  }
  function control(group: Grant | Discovery, action: Action) {
    if (!canManage) return null
    if (confirm?.id === group.id && confirm.action === action) {
      return (
        <div className="w-full space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
          <p>{descriptions[action]}</p>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={change.isPending} onClick={() => change.mutate({ group, action })}>
              {actions[action]}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirm(undefined)}>
              {t("common.cancel", { defaultValue: "Cancel" })}
            </Button>
          </div>
        </div>
      )
    }
    return (
      <Button size="sm" variant="outline" disabled={change.isPending}
        onClick={() => { change.reset(); setConfirm({ id: group.id, action }) }}>
        {actions[action]}
      </Button>
    )
  }
  return (
    <div className="space-y-4 text-sm">
      {change.isError && <p role="alert" className="text-destructive">
        {t("messages.meta.changeFailed", { defaultValue: "Access change failed. Refresh the groups and check your permissions." })}
      </p>}
      {access.isError && <p role="alert">
        {t("messages.meta.grantsUnavailable", { defaultValue: "Reading controls are unavailable. Check your permissions and collaboration storage." })}
      </p>}
      <Button size="sm" variant="ghost" onClick={() => { refresh(); void access.refetch() }}>
        <RefreshCw /> {t("messages.meta.refresh", { defaultValue: "Refresh groups" })}
      </Button>
      {canManage && canSend && createAction}
      {grants.length > 0 && <section className="space-y-2">
        <h3 className="font-semibold">{t("messages.meta.current", { defaultValue: "Reading enabled" })}</h3>
        {grants.map(grant => {
          const discovery = groups.find(group => group.id === grant.id)
          const open = selected === grant.grantId
          return (
            <article key={grant.grantId} className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
              <bdi className="break-words font-medium">{discovery?.subject ?? grant.subject}</bdi>
              <p className="break-all text-xs text-muted-foreground">{grant.id}</p>
              <p>{grant.allowReplies
                ? t("messages.meta.repliesOn", { defaultValue: "Replies allowed" })
                : t("messages.meta.readOnly", { defaultValue: "Read only" })} · {new Date(grant.enabledAt * 1000).toLocaleString()}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" aria-expanded={open} onClick={() => setSelected(open ? undefined : grant.grantId)}>
                  {open ? t("messages.meta.hideHistory", { defaultValue: "Hide messages" })
                    : t("messages.meta.showHistory", { defaultValue: "View messages" })}
                </Button>
                {grant.allowReplies ? control(grant, "stopReplies") : discovery?.proof && control(grant, "allowReplies")}
                {control(grant, "disable")}
              </div>
              {canManage && canSend &&
                <WhatsAppGroupMembers {...scope} grantId={grant.grantId} groupId={grant.id} />}
              {open && <History grant={grant} canSend={canSend} scope={scope} actor={actor} />}
            </article>
          )
        })}
      </section>}
      {unselected.length > 0 && <section>
        <h3 className="font-semibold">{t("messages.meta.available", { defaultValue: "Other API groups" })}</h3>
        <ul className="divide-y">
          {unselected.map(group => <li key={group.id} className="space-y-2 break-all py-2">
            <bdi>{group.subject}</bdi>
            <p className="text-xs text-muted-foreground">{group.id}</p>
            {canManage && (!group.proof
              ? <p>{t("messages.meta.noProof", { defaultValue: "The server needs a group verification secret." })}</p>
              : control(group, "enable"))}
          </li>)}
        </ul>
      </section>}
    </div>
  )
}

function History({ grant, actor, scope, canSend }: { grant: Grant; actor: string; scope: Scope; canSend: boolean }) {
  const { t } = useTranslation()
  const [cursors, setCursors] = useState<string[]>([])
  const before = cursors.at(-1)
  const history = useQuery({
    ...readOptions, queryKey: ["whatsapp-group-messages", actor, scope, grant.grantId, before],
    queryFn: async ({ signal }) => historySchema.parse(await load(accessUrl(scope, grant.grantId, before), signal)),
  })
  if (history.isError) return <p role="alert">{t("messages.meta.historyError", { defaultValue: "Unable to load group history." })}</p>
  if (!history.data) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  const next = history.data.before
  return (
    <div className="space-y-2">
      {history.data.messages.length === 0 && (
        <p>{t("messages.meta.noHistory", { defaultValue: "No verified reports received since reading started." })}</p>
      )}
      <ul className="divide-y">
        {history.data.messages.map(message =>
          <Message key={message.id} scope={scope} grant={grant} message={message} canSend={canSend} />)}
      </ul>
      <div className="flex gap-2">
        {before && <Button variant="outline" size="sm" onClick={() => setCursors(cursors.slice(0, -1))}>
          {t("messages.meta.newer", { defaultValue: "Newer" })}
        </Button>}
        {next && <Button variant="outline" size="sm" onClick={() => setCursors([...cursors, next])}>
          {t("messages.meta.older", { defaultValue: "Older" })}
        </Button>}
      </div>
    </div>
  )
}

function Message({ scope, grant, message, canSend }: { scope: Scope; grant: Grant; message: HistoryMessage; canSend: boolean }) {
  const { t } = useTranslation()
  const [notice, setNotice] = useState("")
  async function copy() {
    try {
      await navigator.clipboard.writeText(message.body)
      setNotice(t("messages.meta.copiedReport", { defaultValue: "Copied. Check the store and session before pasting into POS Cash review." }))
    } catch {
      setNotice(t("messages.meta.copyManually", { defaultValue: "Select and copy the report manually." }))
    }
  }
  return (
    <li className="space-y-2 py-3">
      <p className="text-xs text-muted-foreground">
        {t("messages.meta.verifiedSender", { defaultValue: "Verified CRM contact #{{id}}", id: message.contactId })}
        {" · "}{new Date(message.sentAt * 1000).toLocaleString()}
      </p>
      <p dir="auto" className="whitespace-pre-wrap break-words">{message.body}</p>
      <Link className="block underline underline-offset-2"
        href={`/pos?tab=admin&cashReportMessageId=group-${message.id}`} prefetch={false}>
        {t("messages.inbox.cashReview", { defaultValue: "Review this report in a POS session" })}
      </Link>
      <Button size="sm" variant="outline" onClick={() => void copy()}>
        <Copy /> {t("messages.capture.report", { defaultValue: "Copy report" })}
      </Button>
      {notice && <p role="status">{notice}</p>}
      {canSend && <WhatsAppSend {...scope} groupId={grant.id} sourceMessageId={message.providerMessageId}
        historyOnly={!withinWindow(grant, message.sentAt, Math.floor(Date.now() / 1000))} />}
    </li>
  )
}
