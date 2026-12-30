"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@lumiere/ui/components/select"
import {
  canReviewWhatsApp,
  matchesWhatsAppReview,
  reminderTemplateParameters,
  renderWhatsAppTemplate,
  whatsappOptionsSchema,
  whatsappRequest,
  whatsappReviewSchema,
  whatsappSendSchema,
  whatsappStatusSchema,
  type WhatsAppChoice,
  type WhatsAppOptions,
  type WhatsAppReview,
  type WhatsAppStatus,
} from "../../../lib/whatsapp-dispatch"

interface Props {
  companyId: string
  messageId: string
  onUseTemplate?: (body: string) => void
  expectedBody?: string
}

export function WhatsAppDispatchAction(props: Props) {
  // A review token and any in-flight reconciliation belong to a single queued message.
  return <ScopedDispatch key={JSON.stringify([props.companyId, props.messageId, props.expectedBody])} {...props} />
}

function ScopedDispatch({ companyId, messageId, onUseTemplate, expectedBody }: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [options, setOptions] = useState<WhatsAppOptions | null>(null)
  const [review, setReview] = useState<(WhatsAppReview & { expiresAt: number }) | null>(null)
  const [status, setStatus] = useState<WhatsAppStatus | null>(null)
  const [templateId, setTemplateId] = useState("")
  const [parameters, setParameters] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempted, setAttempted] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const busyRef = useRef(false)
  const mounted = useRef(true)
  const base = `/api/whatsapp/messages/${encodeURIComponent(messageId)}`

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const changedMessage = t(
    "crm.whatsapp.reviewChanged",
    "The message or recipient changed. Refresh the conversation and review again.",
  )
  const expiredReview = t(
    "crm.whatsapp.reviewExpired",
    "This review expired. Preview the message again before sending.",
  )

  useEffect(() => {
    if (!review) return
    const timeout = setTimeout(() => {
      setReview(null)
      setError(expiredReview)
    }, Math.max(0, review.expiresAt - Date.now()))
    return () => clearTimeout(timeout)
  }, [review, expiredReview])

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setOptions(null)
    setError(null)
    void whatsappRequest(
      `${base}/options?companyId=${encodeURIComponent(companyId)}`,
      whatsappOptionsSchema,
      {
        signal: controller.signal,
      },
    )
      .then((value) => {
        if (value.messageId !== messageId || (expectedBody && value.body !== expectedBody)) throw new Error(changedMessage)
        if (!controller.signal.aborted) setOptions(value)
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : "WhatsApp is unavailable")
      })
    return () => controller.abort()
  }, [open, base, companyId, messageId, changedMessage, expectedBody])

  const templates = expectedBody
    ? options?.templates.filter((item) => reminderTemplateParameters(item, expectedBody) !== null)
    : options?.templates
  const template = templates?.find((item) => item.id === templateId)
  const rendered = template ? renderWhatsAppTemplate(template.body, parameters) : null
  const choice: WhatsAppChoice = template
    ? { mode: "template", templateId: template.id, parameters }
    : { mode: "reply" }
  const matching = template ? rendered === options?.body : options?.replyWindowOpen === true
  const eligible = options !== null && canReviewWhatsApp(options) && matching && !attempted

  async function refreshStatus() {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try {
      const next = await whatsappRequest(
        `${base}/status?companyId=${encodeURIComponent(companyId)}`,
        whatsappStatusSchema,
      )
      if (next.messageId !== messageId) throw new Error(changedMessage)
      if (mounted.current) {
        setStatus(next)
        if (next.transport.providerAccepted || next.transport.state === "rejected") setError(null)
        if (next.transport.state !== "not_attempted" || next.transport.providerAccepted || next.deliveryState !== "queued") {
          setResult(next.transport.state)
          setAttempted(true)
          setReview(null)
        }
      }
    } catch (cause) {
      if (mounted.current) {
        setReview(null)
        setError(cause instanceof Error ? cause.message : "Status is unconfirmed; do not resend")
      }
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function preview() {
    if (busyRef.current || !eligible || !options) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      const started = Date.now()
      const next = await whatsappRequest(`${base}/preview`, whatsappReviewSchema, {
        method: "POST",
        body: JSON.stringify({ companyId, choice }),
      })
      if (!matchesWhatsAppReview(options, next)) throw new Error(changedMessage)
      if (mounted.current) setReview({ ...next, expiresAt: started + next.expiresInSeconds * 1000 })
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : "Message review failed")
    } finally {
      busyRef.current = false
      if (mounted.current) setBusy(false)
    }
  }

  async function confirm() {
    if (busyRef.current || !review || !eligible) return
    if (Date.now() >= review.expiresAt) {
      setReview(null)
      setError(expiredReview)
      return
    }
    busyRef.current = true
    setReview(null)
    setBusy(true)
    setAttempted(true)
    setResult("unknown")
    setError(null)
    try {
      const next = await whatsappRequest(`${base}/dispatch`, whatsappSendSchema, {
        method: "POST",
        body: JSON.stringify({ companyId, reviewId: review.reviewId }),
      })
      if (next.messageId !== messageId) throw new Error(changedMessage)
      if (mounted.current) setResult(next.state)
    } catch (cause) {
      if (mounted.current)
        setError(cause instanceof Error ? cause.message : "Send outcome is unknown")
    } finally {
      busyRef.current = false
      if (mounted.current) {
        void refreshStatus()
      }
    }
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {t("crm.whatsapp.reviewAndSend", "Review and send via WhatsApp")}
      </Button>
    )
  }

  return (
    <section
      className="mt-2 min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding)"
      aria-label={t("crm.whatsapp.review", "WhatsApp send review")}
    >
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
      {!options && !error && <p role="status">{t("common.loading", "Loading…")}</p>}
      {options && (
        <>
          {expectedBody && <p className="break-words text-sm">{expectedBody}</p>}
          <p className="text-sm">
            {options.senderName} → {options.recipient}
          </p>
          <p className="text-xs text-muted-foreground">
            {t(
              "crm.whatsapp.queuedNotSent",
              "Queued does not mean sent. Confirm the exact message below.",
            )}
          </p>
          {!canReviewWhatsApp(options) && (
            <p role="status" className="text-sm">
              {options.optedOut
                ? t("crm.whatsapp.stopped", "This recipient has opted out. Sending is blocked.")
                : !options.quietHoursAllow
                  ? t(
                      "crm.whatsapp.quietHours",
                      "Sending is blocked during the recipient’s quiet hours.",
                    )
                  : t(
                      "crm.whatsapp.existingAttempt",
                      "This message already has an attempt. Check its status; do not resend.",
                    )}
            </p>
          )}
          {!attempted && !review && canReviewWhatsApp(options) && (
            <>
              <Label htmlFor={`wa-mode-${messageId}`}>
                {t("crm.whatsapp.mode", "Message type")}
              </Label>
              <Select
                value={templateId ? `template:${templateId}` : "reply"}
                disabled={busy}
                onValueChange={(value) => {
                  const selected = templates?.find((item) => `template:${item.id}` === value)
                  setTemplateId(selected?.id ?? "")
                  setParameters(
                    selected && expectedBody
                      ? reminderTemplateParameters(selected, expectedBody) ?? []
                      : Array.from({ length: selected?.parameterCount ?? 0 }, () => ""),
                  )
                  setReview(null)
                }}
              >
                <SelectTrigger id={`wa-mode-${messageId}`} className="w-full min-w-0">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="reply">
                    {t("crm.whatsapp.reply", "Reply within the customer service window")}
                  </SelectItem>
                  {templates?.map((item) => (
                    <SelectItem key={item.id} value={`template:${item.id}`}>
                      {item.name} · {item.language}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {!template && !options.replyWindowOpen && (
                <p className="text-sm">
                  {t(
                    "crm.whatsapp.windowClosed",
                    "The reply window is closed. Use an approved utility template.",
                  )}
                </p>
              )}
              {template && !expectedBody &&
                parameters.map((value, index) => (
                  <div key={index} className="space-y-1">
                    <Label htmlFor={`wa-param-${messageId}-${index}`}>
                      {t("crm.whatsapp.parameter", "Template parameter")} {index + 1}
                    </Label>
                    <Input
                      id={`wa-param-${messageId}-${index}`}
                      value={value}
                      disabled={busy}
                      maxLength={4000}
                      onChange={(event) =>
                        setParameters((current) =>
                          current.map((item, at) => (at === index ? event.target.value : item)),
                        )
                      }
                    />
                  </div>
                ))}
              {template && (
                <p className="whitespace-pre-wrap break-words rounded-(--panel-radius) bg-muted p-2 text-sm">
                  {rendered ?? template.body}
                </p>
              )}
              {onUseTemplate && template && rendered && !matching && (
                <div className="space-y-2">
                  <p className="text-sm">
                    {t(
                      "crm.whatsapp.templateMismatch",
                      "This template differs from the queued message. Copy its text to the composer and queue a new message; this one remains unsent.",
                    )}
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => {
                      onUseTemplate(rendered)
                      setOpen(false)
                    }}
                  >
                    {t("crm.whatsapp.useTemplate", "Use this text in the composer")}
                  </Button>
                </div>
              )}
              <Button size="sm" disabled={!eligible || busy} onClick={() => void preview()}>
                {t("crm.whatsapp.preview", "Preview exact message")}
              </Button>
            </>
          )}
          {review && (
            <div className="space-y-3">
              <p className="whitespace-pre-wrap break-words rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding)">{review.body}</p>
              <p className="text-xs text-muted-foreground">
                {t(
                  "crm.whatsapp.expires",
                  "This review expires after 10 minutes. Permission, consent and template approval are checked again when sending.",
                )}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={busy || attempted} onClick={() => void confirm()}>
                  {t("crm.whatsapp.confirm", "Confirm and send once")}
                </Button>
                <Button size="sm" variant="outline" disabled={busy} onClick={() => setReview(null)}>
                  {t("common.cancel", "Cancel")}
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      {(attempted ||
        status !== null ||
        (options && options.transport.state !== "not_attempted")) && (
        <div className="space-y-2" role="status">
          <p>
            {t("crm.whatsapp.transport", "Provider request")}: {result ?? status?.transport.state ?? options?.transport.state}
          </p>
          {status && (
            <p>
              {t("crm.whatsapp.delivery", "Recipient delivery")}: {status.deliveryState}
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            {t(
              "crm.whatsapp.noRetry",
              "Acceptance is not delivery. Unknown outcomes are not resent automatically.",
            )}
          </p>
        </div>
      )}
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void refreshStatus()}>
        {t("crm.whatsapp.refreshStatus", "Refresh status without resending")}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setReview(null)
          setOpen(false)
        }}
      >
        {t("common.close", "Close")}
      </Button>
    </section>
  )
}
