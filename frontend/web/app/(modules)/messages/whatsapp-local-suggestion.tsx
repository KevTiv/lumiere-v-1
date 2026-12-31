"use client"

import { useEffect, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { useHistoryLabels } from "./whatsapp-history-controls"
import type { HistoryItem, Proposal } from "./whatsapp-history-types"
import { suggestLocally, type LocalResult, type LocalField } from "./whatsapp-local-model"

type Props = { item: HistoryItem; onAccept: (proposal: Proposal) => void }

export function WhatsAppLocalSuggestion({ item, onAccept }: Props) {
  if (item.status !== "pending") return null
  return <PendingSuggestion key={[item.organizationId, item.companyId, item.actorId, item.id, item.revision].join("/")}
    item={item} onAccept={onAccept} />
}

function PendingSuggestion({ item, onAccept }: Props) {
  const { t } = useTranslation()
  const { fields, modules } = useHistoryLabels()
  const [result, setResult] = useState<LocalResult | { status: "busy" }>()
  const pending = useRef<AbortController | null>(null)
  useEffect(() => () => pending.current?.abort(), [])

  async function request() {
    if (pending.current) return
    const controller = new AbortController()
    pending.current = controller
    setResult({ status: "busy" })
    const answer = await suggestLocally(item.text, controller.signal)
    if (!controller.signal.aborted) setResult(answer)
    pending.current = null
  }

  const draft = item.proposal
  const proposed = result?.status === "ready" ? { ...draft, ...result.fields } : draft
  const changed = result?.status === "ready"
    ? (Object.keys(result.fields) as LocalField[]).filter(key => proposed[key] !== draft[key])
    : []
  const label = (value: Proposal, key: LocalField) => key === "module" ? modules[value.module] : value[key] || "—"

  return (
    <div className="space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <p className="text-muted-foreground">{t("messages.localAI.privacy", {
        defaultValue: "Ask this browser’s installed AI to review just this message. Files stay out of the analysis. Check every suggestion against the original.",
      })}</p>
      {!changed.length && <Button type="button" size="sm" variant="outline" disabled={result?.status === "busy"}
        onClick={() => void request()}>
        {result?.status === "busy" ? t("messages.localAI.busy", { defaultValue: "Checking message…" })
          : t("messages.localAI.request", { defaultValue: "Suggest changes on this device" })}
      </Button>}
      {result?.status === "unavailable" && <p role="status">{t("messages.localAI.unavailable", {
        defaultValue: "On-device AI is unavailable. You can still review and edit the existing draft.",
      })}</p>}
      {result?.status === "failed" && <p role="status">{t("messages.localAI.failed", {
        defaultValue: "The browser could not produce a valid suggestion. Your draft is unchanged.",
      })}</p>}
      {result?.status === "ready" && !changed.length && <p role="status">
        {t("messages.localAI.same", { defaultValue: "No additional changes to suggest." })}
      </p>}
      {changed.length > 0 && <>
        <table className="w-full table-fixed text-left">
          <thead><tr>
            <th>{t("messages.localAI.field", { defaultValue: "Field" })}</th>
            <th>{t("messages.localAI.current", { defaultValue: "Draft" })}</th>
            <th>{t("messages.localAI.suggestion", { defaultValue: "Suggestion" })}</th>
          </tr></thead>
          <tbody>{changed.map(key => <tr key={key} className="border-t align-top">
            <th className="py-1 font-medium">{fields[key]}</th>
            <td className="break-words py-1 pr-1"><bdi>{label(draft, key)}</bdi></td>
            <td className="break-words py-1"><bdi>{label(proposed, key)}</bdi></td>
          </tr>)}</tbody>
        </table>
        <p>{t("messages.localAI.unsaved", { defaultValue: "Changes remain unsaved until you save the draft." })}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" onClick={() => { onAccept(proposed); setResult(undefined) }}>
            {t("messages.localAI.accept", { defaultValue: "Use suggestions in draft" })}
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setResult(undefined)}>
            {t("messages.localAI.discard", { defaultValue: "Dismiss suggestions" })}
          </Button>
        </div>
      </>}
    </div>
  )
}
