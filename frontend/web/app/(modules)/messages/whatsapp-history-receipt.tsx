"use client"

import { useMemo, useState } from "react"
import { Download } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import { Button } from "@lumiere/ui/components/button"
import { downloadHistoryAttachment, readHistoryOcr, retryHistoryReceipt } from "./whatsapp-history-api"
import { useHistoryLabels } from "./whatsapp-history-controls"
import type { HistoryAttachment, HistoryItem, HistoryScope, Proposal } from "./whatsapp-history-types"
import { receiptFields, receiptSuggestions } from "./whatsapp-receipt"

export function cleared(item: HistoryItem) {
  return item.attachment === null || item.attachment?.scan === "clean"
}

export function ReceiptStatus({ file }: { file: HistoryAttachment }) {
  const { t } = useTranslation()
  const scan = {
    pending: t("messages.history.scanPending", { defaultValue: "Malware scan pending" }),
    clean: t("messages.history.scanClean", { defaultValue: "No malware detected" }),
    infected: t("messages.history.scanInfected", { defaultValue: "Malware detected. File blocked." }),
    invalid: t("messages.history.scanInvalid", { defaultValue: "Invalid file. File blocked." }),
    unavailable: t("messages.history.scanUnavailable", { defaultValue: "Malware scan unavailable. File blocked." }),
  }
  const ocr = {
    pending: t("messages.history.ocrPending", { defaultValue: "Reading receipt" }),
    ready: t("messages.history.ocrReady", { defaultValue: "Receipt text ready" }),
    empty: t("messages.history.ocrEmpty", { defaultValue: "No text recognized" }),
    unavailable: t("messages.history.ocrUnavailable", { defaultValue: "Text extraction unavailable" }),
    invalid: t("messages.history.ocrInvalid", { defaultValue: "Could not read this receipt" }),
    off: "",
  }
  return (
    <span className="block text-muted-foreground">
      {scan[file.scan] ?? scan.unavailable}
      {file.scan === "clean" && ocr[file.ocr] && <> · {ocr[file.ocr]}</>}
    </span>
  )
}

interface ReceiptProps {
  scope: HistoryScope
  id: string
  file: HistoryAttachment
  proposal: Proposal
  onAccept?: (proposal: Proposal) => void
  refresh: () => Promise<unknown>
}

export function ReceiptEvidence({ scope, id, file, proposal, onAccept, refresh }: ReceiptProps) {
  const { t } = useTranslation()
  const { fields } = useHistoryLabels()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [receipt, setReceipt] = useState<Awaited<ReturnType<typeof readHistoryOcr>>>()
  const clean = file.scan === "clean"
  const readable = clean && onAccept && file.ocr === "ready"
  const retry = onAccept && (file.scan === "unavailable" || (clean && ["off", "unavailable"].includes(file.ocr)))
  const suggestions = useMemo(() => receipt && !receipt.truncated ? receiptSuggestions(receipt.text) : {}, [receipt])
  const changes = receiptFields.filter(key => suggestions[key] && suggestions[key] !== proposal[key])

  async function run(action: "download" | "retry" | "read") {
    setBusy(true)
    setError("")
    try {
      if (action === "download" && clean) await downloadHistoryAttachment(scope, id)
      if (action === "read" && readable) {
        const result = await readHistoryOcr(scope, id)
        if (typeof result?.text !== "string" || !result.text.trim() || result.text.length > 16_000 ||
          typeof result.truncated !== "boolean") throw new Error("Invalid receipt preview")
        setReceipt(result)
      }
      if (action === "retry" && retry) {
        await retryHistoryReceipt(scope, id, clean)
        await refresh()
      }
    } catch {
      setReceipt(undefined)
      setError(action === "download"
        ? t("messages.history.failedDownload", { defaultValue: "Could not download the file. Check your access and try again." })
        : t("messages.history.receiptFailed", { defaultValue: "Could not process the receipt. Check your access and try again." }))
      await refresh()
    } finally { setBusy(false) }
  }

  return (
    <div className="space-y-2 border-t pt-2" aria-busy={busy}>
      <p>{file.name} · {Math.ceil(file.size / 1024)} KiB</p>
      <ReceiptStatus file={file} />
      {clean && onAccept && file.mime === "application/pdf" && (
        <p>{t("messages.history.ocrPages", { defaultValue: "Text extraction covers only the first three PDF pages." })}</p>
      )}
      <div className="flex flex-wrap gap-2">
        {clean && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("download")}>
          <Download />{t("messages.history.download", { defaultValue: "Download file" })}
        </Button>}
        {retry && <Button size="sm" variant="outline" disabled={busy} onClick={() => void run("retry")}>
          {!clean ? t("messages.history.retryScan", { defaultValue: "Retry malware scan" })
            : file.ocr === "off" ? t("messages.history.requestOcr", { defaultValue: "Extract receipt text" })
              : t("messages.history.retryOcr", { defaultValue: "Retry text extraction" })}
        </Button>}
        {readable && <Button size="sm" variant="outline" disabled={busy}
          aria-expanded={Boolean(receipt)} onClick={() => receipt ? setReceipt(undefined) : void run("read")}>
          {receipt ? t("messages.history.hideOcr", { defaultValue: "Hide receipt text" })
            : t("messages.history.showOcr", { defaultValue: "Review receipt text" })}
        </Button>}
      </div>
      {error && <p role="alert">{error}</p>}
      {readable && receipt && (
        <>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-(--panel-radius) border bg-background p-2 text-sm" dir="auto">{receipt.text}</pre>
          {receipt.truncated ? <p>{t("messages.history.ocrTruncated", {
            defaultValue: "The text is incomplete. Check the original file and enter the values manually.",
          })}</p> : changes.length > 0 ? (
            <>
              <p>{t("messages.history.ocrCheck", {
                defaultValue: "Check each value against the original. Choosing a value updates only the draft.",
              })}</p>
              <HistoryFieldDiff
                beforeLabel={t("messages.history.currentDraft")}
                afterLabel={t("messages.history.fromReceipt")}
                fields={changes.map(key => ({
                  id: key,
                  label: fields[key],
                  before: { kind: "value", value: proposal[key] || null },
                  after: { kind: "value", value: suggestions[key]! },
                  action: (
                    <Button type="button" size="sm" variant="outline" disabled={busy}
                      className="h-auto max-w-full whitespace-normal wrap-anywhere"
                      onClick={() => onAccept({ ...proposal, [key]: suggestions[key] })}>
                      {t("messages.history.useOcr", { defaultValue: "Use {{field}} · {{value}}", field: fields[key], value: suggestions[key] })}
                    </Button>
                  ),
                }))}
              />
            </>
          ) : <p>{t("messages.history.ocrNoChanges", {
            defaultValue: "No new field suggestions. Verify the draft against the original.",
          })}</p>}
        </>
      )}
    </div>
  )
}
