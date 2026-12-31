"use client"

import { useEffect, useId, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { apiFetch } from "@lumiere/query-hooks/http"
import { Button, Input, Label } from "@lumiere/ui"
import {
  prepareSpreadsheetWriteback,
  type WorkbookWritebackDelimiter,
  type WorkbookWritebackResult,
} from "./spreadsheet-writeback"

export interface WorkbookWritebackPanelProps {
  companyId: string
  sourceFileName: string
  approvedSourcePath?: string
  expectedSourceSha256: string
  sheetName?: string
  delimiter?: WorkbookWritebackDelimiter
  matchHeader: string
  records: readonly { key: string; recordId: string }[]
}

export function WorkbookWritebackPanel(props: WorkbookWritebackPanelProps) {
  const scope = JSON.stringify([props.companyId, props.expectedSourceSha256, props.sheetName, props.approvedSourcePath, props.records])
  return <ScopedWorkbookWritebackPanel key={scope} {...props} />
}

function ScopedWorkbookWritebackPanel({
  companyId,
  sourceFileName,
  approvedSourcePath,
  expectedSourceSha256,
  sheetName,
  delimiter,
  matchHeader,
  records,
}: WorkbookWritebackPanelProps) {
  const { t } = useTranslation()
  const id = useId()
  const [file, setFile] = useState<File>()
  const [useSavedOriginal, setUseSavedOriginal] = useState(Boolean(approvedSourcePath))
  const [valueHeader, setValueHeader] = useState("")
  const [result, setResult] = useState<WorkbookWritebackResult>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const pending = useRef<AbortController | null>(null)

  useEffect(() => () => pending.current?.abort(), [])

  async function review() {
    if ((!file && !(useSavedOriginal && approvedSourcePath)) || !valueHeader.trim() || pending.current) return
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError(undefined)
    setResult(undefined)
    try {
      let original = file
      if (useSavedOriginal && approvedSourcePath) {
        const response = await apiFetch(approvedSourcePath, { signal: request.signal, cache: "no-store" })
        if (!response.ok) {
          throw new Error(t("settings.workbookWriteback.savedSourceUnavailable", { defaultValue: "Could not read the approved original file." }))
        }
        original = new File([await response.blob()], sourceFileName)
      }
      if (!original) return
      const prepared = await prepareSpreadsheetWriteback(companyId, {
        file: original, expectedSourceSha256, sheetName, delimiter, matchHeader,
        valueHeader: valueHeader.trim(),
        updates: records.map(({ key, recordId }) => ({ key, value: recordId })),
      }, request.signal)
      if (!request.signal.aborted) setResult(prepared)
    } catch (failure) {
      if (!request.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      pending.current = null
      if (!request.signal.aborted) setBusy(false)
    }
  }

  function download() {
    if (!result) return
    const blob = new Blob([result.bytes], {
      type: /\.xlsx$/i.test(sourceFileName)
        ? "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        : "text/csv;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const anchor = Object.assign(document.createElement("a"), {
      href: url,
      download: sourceFileName.replace(/(\.(?:csv|xlsx))$/i, "-updated$1"),
    })
    anchor.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1_000)
  }

  if (!records.length || !expectedSourceSha256 || !matchHeader || !/\.(xlsx|csv)$/i.test(sourceFileName)) return null
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" aria-labelledby={`${id}-title`}>
      <h4 id={`${id}-title`} className="text-sm font-semibold">
        {t("settings.workbookWriteback.title", { defaultValue: "Write order IDs back to the spreadsheet" })}
      </h4>
      <p className="text-sm text-muted-foreground">
        {t("settings.workbookWriteback.description", {
          defaultValue: "Enter a reserved column heading in {{file}}. Review the cells linked by {{reference}} before downloading a revised copy.",
          file: sourceFileName, reference: matchHeader,
        })}
      </p>
      {records.length > 1_000 ? (
        <p role="status" className="text-sm">
          {t("settings.workbookWriteback.limit", { defaultValue: "A reviewed download can update up to 1,000 order IDs." })}
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              {approvedSourcePath && (
                <label className="mb-1 flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={useSavedOriginal} disabled={busy} onChange={(event) => {
                    setUseSavedOriginal(event.currentTarget.checked)
                    setResult(undefined)
                    setError(undefined)
                  }} />
                  {t("settings.workbookWriteback.savedOriginal", { defaultValue: "Use the saved original file" })}
                </label>
              )}
              {!useSavedOriginal && (
                <>
                  <Label htmlFor={`${id}-file`}>
                    {t("settings.workbookWriteback.originalFile", { defaultValue: "Original file" })}
                  </Label>
                  <Input type="file" id={`${id}-file`} accept=".xlsx,.csv" disabled={busy} onChange={(event) => {
                    setFile(event.currentTarget.files?.[0])
                    setResult(undefined)
                    setError(undefined)
                  }} />
                </>
              )}
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${id}-header`}>
                {t("settings.workbookWriteback.outputHeading", { defaultValue: "Output column heading" })}
              </Label>
              <Input id={`${id}-header`} value={valueHeader} maxLength={255} disabled={busy} onChange={(event) => {
                setValueHeader(event.target.value)
                setResult(undefined)
                setError(undefined)
              }} />
            </div>
          </div>
          <Button type="button" variant="outline" size="sm" disabled={busy || (!file && !useSavedOriginal) || !valueHeader.trim()} onClick={() => void review()}>
            {busy
              ? t("settings.workbookWriteback.checking", { defaultValue: "Checking spreadsheet…" })
              : t("settings.workbookWriteback.review", { defaultValue: "Review cell updates" })}
          </Button>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          {result && (
            <div className="space-y-2">
              <div className="max-h-52 overflow-auto rounded ">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left">
                      <th scope="col" className="p-2">{t("settings.workbookWriteback.cell", { defaultValue: "Cell" })}</th>
                      <th scope="col" className="p-2">{matchHeader}</th>
                      <th scope="col" className="p-2">{t("settings.workbookWriteback.current", { defaultValue: "Current value" })}</th>
                      <th scope="col" className="p-2">{valueHeader}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.changes.map(({ coordinate, key, previous, value }) => (
                      <tr className="border-t" key={coordinate}>
                        <td className="p-2 font-mono">{coordinate}</td>
                        <td className="p-2">{key}</td>
                        <td className="p-2 font-mono">{previous || t("settings.workbookWriteback.blank", { defaultValue: "Blank" })}</td>
                        <td className="p-2 font-mono">{value}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button type="button" size="sm" onClick={download}>
                {t("settings.workbookWriteback.download", { defaultValue: "Download reviewed spreadsheet" })}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
