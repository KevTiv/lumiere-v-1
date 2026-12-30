"use client"

import { useRef, useState } from "react"
import { z } from "zod"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import type { Scope } from "./whatsapp-group-access"

type Props = Scope & { grantId: string; groupId: string }
const invite = z.object({ invite: z.string().regex(/^https:\/\/chat\.whatsapp\.com\/[A-Za-z0-9_-]+$/) })
const pending = z.object({
  requests: z.array(z.object({ proof: z.string().min(1), label: z.string().min(1) })),
  more: z.boolean(),
})
const approval = z.object({ status: z.enum(["accepted", "uncertain"]) })
type Applicant = z.infer<typeof pending>["requests"][number]
type Result = z.infer<typeof invite> | z.infer<typeof pending> | z.infer<typeof approval> | { status: "error" }

export function WhatsAppGroupMembers(scope: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<Result>()
  const [review, setReview] = useState<Applicant>()
  const lock = useRef(false)

  async function submit(action: "invite" | "requests" | "approve") {
    if (lock.current || (action === "approve" && !review)) return
    lock.current = true
    setBusy(true)
    setResult(undefined)
    setReview(undefined)
    try {
      const response = await fetch("/api/messaging/whatsapp/members", {
        method: "POST", cache: "no-store", redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...scope, action, proof: action === "approve" ? review?.proof : undefined }),
      })
      if (!response.ok) throw new Error("unavailable")
      const data = await response.json()
      setResult(action === "invite" ? invite.parse(data) : action === "requests" ? pending.parse(data) : approval.parse(data))
    } catch {
      setResult({ status: action === "approve" ? "uncertain" : "error" })
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  return (
    <div className="space-y-2">
      <Button size="sm" variant="ghost" aria-expanded={open} disabled={busy}
        onClick={() => { setOpen(!open); setResult(undefined); setReview(undefined) }}>
        {t("messages.members.title", { defaultValue: "Invites and join requests" })}
      </Button>
      {open && <div className="space-y-2 rounded-(--panel-radius) bg-muted p-(--panel-padding)">
        {!review && <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit("invite")}>
            {t("messages.members.invite", { defaultValue: "Get invite link" })}
          </Button>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => void submit("requests")}>
            {t("messages.members.list", { defaultValue: "Check join requests" })}
          </Button>
        </div>}
        {busy && <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>}
        {result && "invite" in result && <>
          <p>{t("messages.members.private", { defaultValue: "Share this link privately with verified colleagues. No invite has been sent." })}</p>
          <input readOnly className="w-full rounded-md border bg-background p-2" value={result.invite}
            aria-label={t("messages.send.invite", { defaultValue: "Private invite link" })}
            onFocus={event => event.currentTarget.select()} />
        </>}
        {result && "requests" in result && !review && <>
          {!result.requests.length && <p>{t("messages.members.empty", { defaultValue: "No pending requests." })}</p>}
          {result.requests.map(request => (
            <div className="flex flex-wrap items-center justify-between gap-2" key={request.proof}>
              <bdi className="break-all">{request.label}</bdi>
              <Button size="sm" variant="outline" onClick={() => setReview(request)}>
                {t("messages.members.review", { defaultValue: "Review request" })}
              </Button>
            </div>
          ))}
          {result.more && <p>{t("messages.members.more", { defaultValue: "More requests are available in WhatsApp." })}</p>}
        </>}
        {review && <div className="space-y-2">
          <bdi className="break-all font-medium">{review.label}</bdi>
          <p>{t("messages.members.confirm", { defaultValue: "Verify this person’s identity before approving. New members can see messages shared with the group." })}</p>
          <div className="flex gap-2">
            <Button size="sm" onClick={() => void submit("approve")}>
              {t("messages.members.approve", { defaultValue: "Approve join request" })}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setReview(undefined)}>
              {t("common.cancel", { defaultValue: "Cancel" })}
            </Button>
          </div>
        </div>}
        {result && "status" in result && (result.status === "error"
          ? <p role="alert">{t("messages.members.unavailable", { defaultValue: "Unable to load group details. Check your access." })}</p>
          : <p role="status">{result.status === "accepted"
            ? t("messages.members.accepted", { defaultValue: "Approval submitted. Verify membership in WhatsApp." })
            : t("messages.members.uncertain", { defaultValue: "Approval outcome unknown. Check WhatsApp before taking further action." })}</p>)}
      </div>}
    </div>
  )
}
