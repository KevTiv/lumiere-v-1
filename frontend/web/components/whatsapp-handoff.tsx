"use client"

import { useLayoutEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { readApproved } from "@/app/(modules)/messages/whatsapp-history-api"
import type { HistoryItem, HistoryModule, HistoryScope } from "@/app/(modules)/messages/whatsapp-history-types"
export { recordHistoryUse, verifyHistoryUse } from "@/app/(modules)/messages/whatsapp-history-api"

type Props = {
  modules: HistoryModule[]
  onUse: (item: HistoryItem) => void
  onUseLabel?: string
}

export function WhatsAppHandoff(props: Props) {
  const { identity, organizationId, activeCompanyId } = useErpSession()
  const ids = useSearchParams()?.getAll("whatsappHistory")
  const id = ids?.length === 1 && ids[0]
  if (!id || !/^[1-9]\d{0,18}$/.test(id) || !identity || !organizationId || !activeCompanyId) return null
  const scope = {
    organizationId: String(organizationId),
    companyId: String(activeCompanyId),
    actorId: identity.toLowerCase().replace(/^0x/, ""),
  }
  return <Source key={JSON.stringify([scope, id])} scope={scope} id={id} {...props} />
}

function Source({ scope, id, modules, onUse, onUseLabel }: Props & { scope: HistoryScope; id: string }) {
  const { t } = useTranslation()
  const active = useRef(false)
  useLayoutEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const query = useQuery({
    queryKey: ["approved-whatsapp", scope, id, modules],
    queryFn: () => readApproved(scope, id, modules),
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: "always",
  })
  const item = query.data
  async function begin() {
    if (!item || busy) return
    setBusy(true)
    setError(false)
    try {
      const current = await readApproved(scope, id, modules, item.revision)
      if (active.current) onUse(current)
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }
  if (query.isPending) return <p role="status">{t("common.loading", { defaultValue: "Loading…" })}</p>
  if (query.isError || !item)
    return (
      <p role="alert">
        {t("messages.historyBridge.gone", {
          defaultValue:
            "This report is unavailable. Check your company, permissions and the latest review in Messages.",
        })}
      </p>
    )
  const p = item.proposal
  return (
    <aside className="m-4 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <strong>
        {t("messages.historyBridge.title", { defaultValue: "Approved WhatsApp report" })} · <bdi>{p.title}</bdi>
      </strong>
      <p>
        {[p.store, p.date, p.time, p.quantity, p.item, p.amount, p.currency, p.reference]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {p.notes && <p className="whitespace-pre-wrap break-words">{p.notes}</p>}
      <details>
        <summary className="cursor-pointer">
          {t("messages.historyBridge.evidence", {
            defaultValue: "Original export · sender and timestamp unverified",
          })}
        </summary>
        <p className="mt-2">{[item.source, item.sender, item.timestamp].join(" · ")}</p>
        <p className="max-h-48 overflow-auto whitespace-pre-wrap break-words">{item.text}</p>
      </details>
      <p className="text-muted-foreground">
        {t("messages.historyBridge.review", {
          defaultValue:
            "Check for an existing record before creating one. Starting a draft reserves this report for 20 minutes.",
        })}
      </p>
      <Button size="sm" type="button" disabled={busy} onClick={() => void begin()}>
        {onUseLabel ?? t("messages.historyBridge.begin", { defaultValue: "Prepare draft" })}
      </Button>
      {error && (
        <p role="alert">
          {t("messages.historyBridge.conflict", {
            defaultValue:
              "Unable to reserve this report. Refresh to check for changes or another review in progress.",
          })}
        </p>
      )}
    </aside>
  )
}
