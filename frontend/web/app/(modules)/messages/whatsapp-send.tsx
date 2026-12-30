"use client"

import { useRef, useState } from "react"
import { z } from "zod"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Textarea } from "@lumiere/ui/components/textarea"
import { Input } from "@lumiere/ui/components/input"

type Scope = { organizationId: string; companyId: string }
type Account = Scope & { accountId: string }
type Recipient = (Scope & { messageId: string }) | (Account & { groupId: string; sourceMessageId: string })

const outcome = z.object({
  effect: z.string().regex(/^[0-9a-f]{64}$/),
  status: z.enum(["missing", "uncertain", "accepted", "sent", "delivered", "failed"]),
  phoneNumberId: z.string().optional(), label: z.string().optional(),
  invite: z.string().regex(/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+$/).optional(),
})
type Outcome = z.infer<typeof outcome>

export function WhatsAppSend({ historyOnly = false, ...target }: Recipient & { historyOnly?: boolean }) {
  return <Compose key={JSON.stringify([target, historyOnly])} target={target} create={false} historyOnly={historyOnly} />
}

export function WhatsAppCreateGroup(props: Account) {
  return <Compose key={JSON.stringify(props)} target={props} create />
}

function Compose({ target, create, historyOnly = false }: {
  target: Recipient | Account
  create: boolean
  historyOnly?: boolean
}) {
  const { t } = useTranslation()
  const [text, setText] = useState("")
  const [result, setResult] = useState<Outcome>()
  const [error, setError] = useState("")
  const [replies, setReplies] = useState<{ body: string; status: Outcome["status"]; time: number }[]>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const reviewed = result?.status === "missing" && !!result.label
  const destination = create ? t("messages.send.create", { defaultValue: "Create an API group" })
    : "groupId" in target ? t("messages.send.group", { defaultValue: "Reply to this WhatsApp group" })
    : t("messages.send.direct", { defaultValue: "Reply on WhatsApp" })
  const statusText = {
    accepted: create
      ? t("messages.send.created", { defaultValue: "Meta accepted the creation request. Refresh the group list to check when the group is ready." })
      : t("messages.send.accepted", { defaultValue: "Meta accepted the reply. Delivery is pending." }),
    sent: t("messages.send.sent", { defaultValue: "Sent to WhatsApp." }),
    delivered: "groupId" in target
      ? t("messages.send.groupDelivered", { defaultValue: "Delivery confirmed for at least one group member." })
      : t("messages.send.delivered", { defaultValue: "Delivery confirmed." }),
    failed: t("messages.send.failed", { defaultValue: "Meta reported a failure. Check the destination and account before trying a different message." }),
    uncertain: t("messages.send.uncertain", { defaultValue: "Outcome unknown. Check WhatsApp before taking further action. This request will not be sent again." }),
    missing: t("messages.send.missing", { defaultValue: "No confirmed outcome. Check the original conversation before starting again." }),
  }

  async function submit(action: "preview" | "send" | "status" | "history") {
    if ((historyOnly && action !== "history") || pending.current || (action === "send" && !reviewed)) return
    pending.current = true
    setBusy(true)
    setError("")
    const command = action === "history" ? { ...target, action } : action === "status"
      ? { organizationId: target.organizationId, companyId: target.companyId, effect: result?.effect, action }
      : { ...target, action, effect: result?.effect, ...(create ? { subject: text.trim() } : { body: text.trim() }) }
    setReplies(undefined)
    try {
      const response = await fetch("/api/messaging/whatsapp/reply", {
        method: "POST", cache: "no-store", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(data.error === "disabled"
          ? t("messages.send.disabled", { defaultValue: "Sending is disabled or this number is missing credentials." })
          : data.error === "denied"
            ? t("messages.send.denied", { defaultValue: "Check permissions, the active number, the 24-hour reply window and contact opt-in or group reply settings." })
            : t("messages.send.unavailable", { defaultValue: "Could not verify this action. Check the account and refresh." }))
        if (action === "send") setResult(undefined)
        return
      }
      if (action === "history") {
        const row = z.object({ body: z.string(), status: outcome.shape.status, time: z.number().int().positive() })
        setReplies(z.array(row).max(50).parse(data.replies))
        return
      }
      const next = outcome.parse(data)
      setResult(next)
    } catch {
      if (action === "send" && result) setResult({ effect: result.effect, status: "uncertain" })
      else setError(t("messages.send.checkFailed", { defaultValue: "Unable to check this request. Try checking again." }))
    } finally {
      setBusy(false)
      pending.current = false
    }
  }

  const Container = historyOnly ? "div" : "details"
  return (
    <Container className={historyOnly ? "space-y-2" : "space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm"}>
      {!historyOnly && <summary className="cursor-pointer font-medium">{destination}</summary>}
      {!historyOnly && !result && <>
        {create ? <>
          <p>{t("messages.send.groupNotice", { defaultValue: "Creates a new invite-only group with join approval. Access to messages starts disabled. Existing phone groups are unchanged." })}</p>
          <Input value={text} maxLength={100} disabled={busy} onChange={e => setText(e.target.value)}
            aria-label={t("messages.send.name", { defaultValue: "New WhatsApp group name" })} />
        </> : <Textarea variant="plain" value={text} maxLength={4000} disabled={busy} onChange={e => setText(e.target.value)}
          aria-label={t("messages.send.body", { defaultValue: "WhatsApp reply to send" })} />}
        <Button type="button" variant="outline" disabled={busy || !text.trim()} onClick={() => void submit("preview")}>
          {t("messages.send.review", { defaultValue: "Review before sending" })}
        </Button>
      </>}
      {reviewed && result && <>
        <p>{t("messages.send.sender", { defaultValue: "Business phone ID {{id}}", id: result.phoneNumberId })}</p>
        <p className="break-all font-semibold"><bdi>{result.label}</bdi></p>
        {!create && <p className="whitespace-pre-wrap break-words rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding)" dir="auto">{text.trim()}</p>}
        {"groupId" in target && <p>{t("messages.send.everyone", { defaultValue: "Everyone in this WhatsApp group can see your reply." })}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void submit("send")}>
            {create ? t("messages.send.confirmGroup", { defaultValue: "Create group on WhatsApp" }) : t("messages.send.confirm", { defaultValue: "Send now on WhatsApp" })}
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => setResult(undefined)}>
            {t("common.edit", { defaultValue: "Edit" })}
          </Button>
        </div>
      </>}
      {result && !reviewed && <>
        <p role="status">{statusText[result.status]}</p>
        {result.invite && <input readOnly className="w-full rounded-md border p-2" value={result.invite} onFocus={e => e.currentTarget.select()}
          aria-label={t("messages.send.invite", { defaultValue: "Private invite link" })} />}
        <div className="flex flex-wrap gap-2">
          {!create && ["uncertain", "sent", "accepted"].includes(result.status) && <Button type="button" variant="outline" disabled={busy} onClick={() => void submit("status")}>
            {t("messages.send.refresh", { defaultValue: "Check delivery" })}
          </Button>}
          <Button type="button" variant="ghost" disabled={busy} onClick={() => { setText(""); setResult(undefined); setError("") }}>
            {t("messages.send.done", { defaultValue: "Done" })}
          </Button>
        </div>
      </>}
      {!create && !reviewed && <Button className="block" type="button" variant="ghost" disabled={busy} onClick={() => void submit("history")}>
        {t("messages.send.history", { defaultValue: "Check my recent replies to this message" })}
      </Button>}
      {replies?.length === 0 && <p role="status">{t("messages.send.noHistory", { defaultValue: "You have no recorded replies to this message." })}</p>}
      {replies && <ol className="max-h-52 divide-y overflow-auto">
        {replies.map((reply, index) => <li key={index} className="py-2">
          <p className="text-muted-foreground">{new Date(reply.time * 1000).toLocaleString()} · {statusText[reply.status]}</p>
          <p className="whitespace-pre-wrap break-words" dir="auto">{reply.body}</p>
        </li>)}
      </ol>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </Container>
  )
}
