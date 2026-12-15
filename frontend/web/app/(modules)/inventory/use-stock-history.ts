import { useEffect, useRef } from "react"
import { useTranslation } from "@lumiere/i18n"
import { showWorkflowToast } from "@lumiere/ui/lib/workflow-toast"
import { recordHistoryUse, verifyHistoryUse } from "../../../components/whatsapp-handoff"
import type { HistoryItem } from "../messages/whatsapp-history-types"
import { acceptsStockReport, saveStockDraft, stockReference, type StockDraft, type StockScope, type StockRefresh } from "./whatsapp-stock"

export function useStockHistory(
  scope: StockScope,
  ready: boolean,
  draft: StockDraft | undefined,
  refresh: StockRefresh,
) {
  const { t } = useTranslation()
  const usable = !draft || (ready && acceptsStockReport(draft.item, scope))
  const live = useRef<StockDraft | undefined>(undefined)
  const saving = useRef(false)
  useEffect(() => {
    live.current = usable ? draft : undefined
    return () => { live.current = undefined }
  }, [usable, draft])
  const unavailable = t("messages.stockReportUnavailable", {
    defaultValue: "Check the company, access and required lists before using this approved report.",
  })
  function open(item: HistoryItem): StockDraft | undefined {
    if (ready && acceptsStockReport(item, scope)) return { item, reference: stockReference(item) }
    showWorkflowToast({ kind: "error", title: unavailable })
  }
  async function save(source: StockDraft, create: () => Promise<void>) {
    if (saving.current) throw new Error(unavailable)
    saving.current = true
    try {
      const linked = await saveStockDraft(source, {
        assertCurrent: () => { if (live.current !== source) throw new Error(unavailable) },
        verify: verifyHistoryUse, create, refresh, link: recordHistoryUse,
      })
      if (live.current === source) live.current = undefined
      showWorkflowToast(linked
        ? { kind: "success", title: t("messages.stockReportSaved", {
          defaultValue: "Draft saved and linked to the WhatsApp report.",
        }) }
        : { kind: "error", title: t("messages.stockReportUnlinked", {
          defaultValue: "Draft saved. The WhatsApp link could not be confirmed. Check the draft before trying again.",
        }) })
    } finally {
      saving.current = false
    }
  }
  return { usable, open, save }
}
