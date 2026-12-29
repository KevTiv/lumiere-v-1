"use client"

import { useId, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { saleOrderRecordPageHref } from "@lumiere/erp-shared/record-links"
import { nextWorkbookConflict, workbookFilters, workbookPosition, workbookReviewRows, type WorkbookPosition } from "./workbook-review-rows"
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
    <section className="space-y-2 rounded-(--control-radius) border p-3" data-testid="guided-workbook-connection">
      <label htmlFor={connectionId} className="block text-sm font-medium">{t("settings.import.workbook.connection")}</label>
      <select
        id={connectionId}
        className="h-(--control-height) w-full rounded-(--control-radius) border bg-background px-2 text-sm sm:w-auto"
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
          className="h-(--control-height) w-full rounded-(--control-radius) border bg-background px-2"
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
  scope, preview, consent, setConsent, apply, reset, busy,
}: {
  scope: string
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
  const groups = useMemo(() => workbookReviewRows(preview.rows), [preview.rows])
  const positionKey = [scope, "review", preview.workbookId, preview.proposalId, preview.sourceSha256].join(":")
  const [position, setPosition] = useState(() => {
    try { return workbookPosition(groups, sessionStorage.getItem(positionKey)) }
    catch { return workbookPosition(groups, null) }
  })
  const activeRow = useRef<HTMLTableRowElement>(null)
  const pageSize = 100
  const rowOffset = Math.floor(position.index / pageSize) * pageSize
  const needsEvidence = !!preview.workbookReviewSha256 && preview.workbookReviewSha256 !== reviewedDigest
  const conflictCount = groups.get("conflict")!.length
  const conflicts = conflictCount > 0
  const rows = groups.get(position.filter)!
  const select = (next: WorkbookPosition, focus = false) => {
    setPosition(next)
    try { sessionStorage.setItem(positionKey, JSON.stringify(next)) }
    catch { /* Optional tab storage. The proposal stays on the server. */ }
    if (focus) requestAnimationFrame(() => activeRow.current?.focus())
  }
  return (
    <section aria-labelledby={titleId} className="space-y-3 rounded-(--control-radius) border p-3" data-testid="guided-workbook-preview">
      <h3 id={titleId} className="text-sm font-semibold">{t("settings.import.workbook.previewTitle")}</h3>
      <div role="group" aria-label={t("settings.import.workbook.filterRows")} className="flex flex-wrap gap-1.5">
        {workbookFilters.map((state) => (
          <Button type="button" key={state} size="sm" variant={state === position.filter ? "secondary" : "outline"}
            aria-pressed={state === position.filter} disabled={!groups.get(state)!.length}
            onClick={() => select({ filter: state, index: 0 }, true)}>
            {state === "all" ? t("settings.import.workbook.allRows") : t(`settings.import.workbook.states.${state}`)}
            <span className="tabular-nums">{groups.get(state)!.length}</span>
          </Button>
        ))}
        {conflicts && (
          <Button type="button" size="sm" onClick={() => select(nextWorkbookConflict(position, conflictCount), true)}>
            {t("settings.import.workbook.nextConflict")}
          </Button>
        )}
      </div>
      {groups.get("missing")!.length > 0 ? <p className="text-sm">{t("settings.import.workbook.missingHint")}</p> : null}
      <div className="max-h-72 overflow-auto rounded border" role="region" aria-labelledby={titleId} tabIndex={0}>
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/50"><tr>
            <th scope="col" className="p-2">{t("settings.import.row")}</th>
            <th scope="col" className="p-2">{t("settings.import.workbook.rowKey")}</th>
            <th scope="col" className="p-2">{t("settings.import.workbook.change")}</th>
          </tr></thead>
          <tbody>{rows.slice(rowOffset, rowOffset + pageSize).map((row, i) => (
            <tr key={row.rowKey} tabIndex={-1} ref={position.index === rowOffset + i ? activeRow : null}
              aria-current={position.index === rowOffset + i ? "true" : undefined}
              onFocus={() => {
                if (position.index !== rowOffset + i) select({ ...position, index: rowOffset + i })
              }}
              className="border-t aria-current:bg-muted/60 focus-visible:outline-ring">
              <td className="p-2 tabular-nums">{row.sourceRow ?? "—"}</td>
              <td className="break-all p-2">
                {row.orderId ? (
                  <Link href={saleOrderRecordPageHref(row.orderId)} prefetch={false} className="text-primary underline"
                    onClick={() => select({ ...position, index: rowOffset + i })}>{row.rowKey}</Link>
                ) : row.rowKey}
              </td>
              <td className="p-2">
                {t(`settings.import.workbook.states.${row.state}`)}
                {row.message ? <span className="ml-1 text-muted-foreground">{row.message}</span> : null}
                {row.changes?.length ? (
                  <details className="mt-1" open={row.state === "conflict" && position.index === rowOffset + i || undefined}>
                    <summary className="cursor-pointer text-sm text-primary">{t("settings.import.workbook.fieldChanges")}</summary>
                    {row.changes.map(({ field, before, after, erp }) => (
                      <div key={field} className="@container py-1">
                        <span className="font-medium">{field}</span>
                        <dl className="grid gap-2 break-words py-1 text-xs @sm:grid-cols-3">
                          <div><dt className="text-muted-foreground">{t("settings.import.workbook.previous")}</dt><dd>{before ?? "—"}</dd></div>
                          <div><dt className="text-muted-foreground">{t("settings.import.workbook.salesNow")}</dt><dd>{erp ?? "—"}</dd></div>
                          <div><dt className="text-muted-foreground">{t("settings.import.workbook.incoming")}</dt><dd>{after || "—"}</dd></div>
                        </dl>
                      </div>
                    ))}
                  </details>
                ) : null}
              </td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {rows.length > pageSize && <div className="flex items-center gap-2">
        <Button type="button" size="sm" variant="outline" disabled={rowOffset === 0} onClick={() => select({ ...position, index: rowOffset - pageSize }, true)}>{t("common.previous")}</Button>
        <span className="text-sm">{t("settings.import.workbook.previewRange", {
          first: rowOffset + 1, last: Math.min(rowOffset + pageSize, rows.length), total: rows.length,
        })}</span>
        <Button type="button" size="sm" variant="outline" disabled={rowOffset + pageSize >= rows.length} onClick={() => select({ ...position, index: rowOffset + pageSize }, true)}>{t("common.next")}</Button>
      </div>}
      {preview.workbookReviewSha256 && preview.workbookReview && (
        <div className="space-y-2 border-t pt-3 text-sm">
          <h4 className="font-semibold">{t("settings.import.formulaReview.title")}</h4>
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
