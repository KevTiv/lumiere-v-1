"use client"

import { useState } from "react"
import Link from "next/link"
import { Copy } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { Textarea } from "@lumiere/ui/components/textarea"

type CopyProps = {
  text: string
  reply: string
  setReply: (reply: string) => void
}

export function WhatsAppCopyActions({ text, reply, setReply }: CopyProps) {
  const { t } = useTranslation()
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")

  async function copy(value: string) {
    setError("")
    setNotice("")
    try {
      await navigator.clipboard.writeText(value.trim())
      setNotice(t("messages.capture.copied", { defaultValue: "Copied to your clipboard. Nothing was sent." }))
    } catch {
      setError(t("messages.capture.copyFailed", { defaultValue: "Select and copy the text manually." }))
    }
  }

  return (
    <>
      <div className="space-y-2">
        <Button variant="outline" disabled={!text.trim()} onClick={() => void copy(text)}>
          <Copy /> {t("messages.capture.report", { defaultValue: "Copy report" })}
        </Button>
        <p className="text-sm text-muted-foreground">
          {t("messages.capture.cash", { defaultValue: "For register counts, paste the report into Cash review on the POS session." })}{" "}
          <Link className="underline underline-offset-2" href="/pos?tab=admin" target="_blank" rel="noopener noreferrer">
            {t("messages.capture.pos", { defaultValue: "Open POS in a new tab" })}
          </Link>
        </p>
      </div>
      <details className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
        <summary className="cursor-pointer font-medium">
          {t("messages.capture.prepare", { defaultValue: "Draft a private reply" })}
        </summary>
        <p className="text-muted-foreground">
          {t("messages.capture.manual", { defaultValue: "Copy this draft, then reply to the original message in WhatsApp. Your draft stays on this device." })}
        </p>
        <Textarea variant="plain" value={reply} className="max-h-40" aria-label={t("messages.capture.reply", { defaultValue: "Reply draft" })}
          onChange={(event) => { setReply(event.target.value); setNotice("") }} />
        <Button variant="outline" disabled={!reply.trim()} onClick={() => void copy(reply)}>
          <Copy /> {t("messages.capture.copyReply", { defaultValue: "Copy reply" })}
        </Button>
      </details>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </>
  )
}
