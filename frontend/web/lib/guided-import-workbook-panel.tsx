"use client"

import { useId, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { SaleOrderWorkbook, WorkbookRevisionProposal } from "./guided-import-workbook"
import { WorkbookFormulaCells } from "./sales-workbook-formula-review"

export function GuidedWorkbookConnection({
  workbooks, choice, setChoice, loading, unavailable, refresh, disabled,
}: {
  workbooks: readonly SaleOrderWorkbook[]
  choice: string
  setChoice: (choice: string) => void
  loading: boolean
  unavailable: boolean
  refresh: () => void
  disabled: boolean
}) {
  const { t } = useTranslation()
  const connectionId = useId()
  return (
    <section className="space-y-2 rounded-md border p-3" data-testid="guided-workbook-connection">
      <label htmlFor={connectionId} className="block text-sm font-medium">{t("settings.import.workbook.connection")}</label>
      <select
        id={connectionId}
        className="h-9 w-full rounded-md border bg-background px-2 text-sm sm:w-auto"
        value={choice}
        disabled={disabled}
        onChange={(event) => setChoice(event.currentTarget.value)}
      >
        <option value="">{t("settings.import.workbook.oneTime")}</option>
        <option value="new">{t("settings.import.workbook.connectNew")}</option>
        {workbooks.map(({ id, name, revision }) => (
          <option key={id} value={id}>{t("settings.import.workbook.savedOption", { name, revision })}</option>
        ))}
        {choice && choice !== "new" && !workbooks.some(({ id }) => id === choice) ? (
          <option value={choice}>{t("settings.import.workbook.unavailable")}</option>
        ) : null}
      </select>
      <Button className="sm:ml-2" type="button" size="sm" variant="outline" disabled={disabled || loading} onClick={refresh}>
        {t("settings.import.workbook.refresh")}
      </Button>
      {loading ? <p role="status" className="text-sm text-muted-foreground">{t("common.loading")}</p> : null}
      {unavailable ? <p role="status" className="text-sm text-muted-foreground">{t("settings.import.workbook.unavailable")}</p> : null}
      {choice ? <p className="text-sm text-muted-foreground">{t("settings.import.workbook.connectionHint")}</p> : null}
    </section>
  )
}

export function GuidedWorkbookKey({
  name, setName, rowKey, setRowKey, headers, disabled, issues,
}: {
  name: string
  setName: (name: string) => void
  rowKey: string
  setRowKey: (key: string) => void
  headers: readonly string[]
  disabled: boolean
  issues: readonly string[]
}) {
  const { t } = useTranslation()
  const nameId = useId()
  const keyId = useId()
  const issueId = useId()
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <label htmlFor={nameId} className="space-y-1 text-sm">
        <span className="block">{t("settings.import.workbook.name")}</span>
        <Input id={nameId} maxLength={120} value={name} disabled={disabled} onChange={(event) => setName(event.currentTarget.value)} />
      </label>
      <label htmlFor={keyId} className="space-y-1 text-sm">
        <span className="block">{t("settings.import.workbook.rowKey")}</span>
        <select
          id={keyId}
          aria-describedby={issueId}
          className="h-9 w-full rounded-md border bg-background px-2"
          value={rowKey}
          disabled={disabled}
          onChange={(event) => setRowKey(event.currentTarget.value)}
        >
          <option value="">{t("settings.import.workbook.chooseKey")}</option>
          {[...new Set(headers.filter(Boolean))].map((header) => <option key={header}>{header}</option>)}
        </select>
      </label>
      <p className="text-xs text-muted-foreground md:col-span-2">{t("settings.import.workbook.keyHint")}</p>
      <ul id={issueId} hidden={!issues.length} className="list-disc space-y-1 pl-4 text-sm text-destructive md:col-span-2">
        {issues.map((issue) => <li key={issue}>{issue}</li>)}
      </ul>
    </div>
  )
}

export function GuidedWorkbookRevision({
  preview, consent, setConsent, apply, reset, busy,
}: {
  preview: WorkbookRevisionProposal
  consent: boolean
  setConsent: (approved: boolean) => void
  apply: (reviewedWorkbookSha256?: string) => void
  reset: () => void
  busy: boolean
}) {
  const { t } = useTranslation()
  const titleId = useId()
  const [reviewedDigest, setReviewedDigest] = useState<string>()
  const [rowOffset, setRowOffset] = useState(0)
  const pageSize = 100
  const needsEvidence = !!preview.workbookReviewSha256 && preview.workbookReviewSha256 !== reviewedDigest
  const states = ["new", "changed", "unchanged", "missing", "conflict"] as const
  const totals = new Map(states.map((state) => [state, 0]))
  for (const row of preview.rows) totals.set(row.state, (totals.get(row.state) ?? 0) + 1)
  const conflicts = (totals.get("conflict") ?? 0) > 0
  // Surface held and changed rows before unchanged evidence in the bounded preview.
  const rows = [...preview.rows].sort((a, b) => Number(a.state === "unchanged") - Number(b.state === "unchanged"))
  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded-md border p-3" data-testid="guided-workbook-preview">
      <h3 id={titleId} className="text-sm font-medium">{t("settings.import.workbook.previewTitle")}</h3>
      <dl className="flex flex-wrap gap-4 text-sm">
        {states.map((state) => (
          <div key={state}><dt className="text-muted-foreground">{t(`settings.import.workbook.states.${state}`)}</dt><dd className="font-medium tabular-nums">{totals.get(state)}</dd></div>
        ))}
      </dl>
      {(totals.get("missing") ?? 0) > 0 ? <p className="text-sm">{t("settings.import.workbook.missingHint")}</p> : null}
      <div className="max-h-72 overflow-auto rounded border" role="region" aria-labelledby={titleId} tabIndex={0}>
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/50"><tr>
            <th scope="col" className="p-2">{t("settings.import.row")}</th>
            <th scope="col" className="p-2">{t("settings.import.workbook.rowKey")}</th>
            <th scope="col" className="p-2">{t("settings.import.workbook.change")}</th>
          </tr></thead>
          <tbody>{rows.slice(rowOffset, rowOffset + pageSize).map((row) => (
            <tr key={row.rowKey} className="border-t">
              <td className="p-2 tabular-nums">{row.sourceRow ?? "—"}</td>
              <td className="break-all p-2">{row.rowKey}</td>
              <td className="p-2">
                {t(`settings.import.workbook.states.${row.state}`)}
                {row.message ? <span className="ml-1 text-muted-foreground">{row.message}</span> : null}
                {row.changes?.length ? (
                  <details className="mt-1">
                    <summary className="cursor-pointer text-sm text-primary">{t("settings.import.workbook.fieldChanges")}</summary>
                    <ul className="space-y-1 break-all py-1 text-xs">
                      {row.changes.map(({ field, before, after, erp }) => (
                        <li key={field}>
                          <span className="font-medium">{field}</span> · {before ?? "—"} → {after || "—"}
                          {erp != null ? <span className="text-muted-foreground"> · {t("settings.import.workbook.currentErp", { value: erp })}</span> : null}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {rows.length > pageSize && <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={rowOffset === 0} onClick={() => setRowOffset(rowOffset - pageSize)}>{t("common.previous")}</Button>
        <span className="text-sm">{t("settings.import.workbook.previewRange", {
          first: rowOffset + 1, last: Math.min(rowOffset + pageSize, rows.length), total: rows.length,
        })}</span>
        <Button type="button" size="sm" variant="outline" disabled={rowOffset + pageSize >= rows.length} onClick={() => setRowOffset(rowOffset + pageSize)}>{t("common.next")}</Button>
      </div>}
      {preview.workbookReviewSha256 && preview.workbookReview && (
        <div className="space-y-2 border-t pt-3 text-sm">
          <h4 className="font-medium">{t("settings.import.formulaReview.title")}</h4>
          <p>{[preview.fileName, preview.sheetName].filter(Boolean).join(" · ")}</p>
          <WorkbookFormulaCells review={preview.workbookReview} />
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={!needsEvidence} disabled={busy}
              onChange={event => setReviewedDigest(event.currentTarget.checked ? preview.workbookReviewSha256 ?? undefined : undefined)} />
            {t("workbookDrive.automation.approveSaved")}
          </label>
        </div>
      )}
      {conflicts ? <p role="status" className="text-sm text-destructive">{t("settings.import.workbook.conflictHint")}</p> : (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={consent} disabled={busy} onChange={(event) => setConsent(event.currentTarget.checked)} />
          {t("settings.import.workbook.approve")}
        </label>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || conflicts || !consent || needsEvidence} onClick={() => apply(reviewedDigest)}>{t("settings.import.workbook.apply")}</Button>
        <Button type="button" variant="outline" disabled={busy} onClick={reset}>{t("settings.import.workbook.reviewAgain")}</Button>
      </div>
    </section>
  )
}
