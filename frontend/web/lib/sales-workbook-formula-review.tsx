"use client"

import { useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@/components/ui/button"
import type { ParsedImportFile, SelectedWorksheet, WorkbookFormulaReview } from "./import-spreadsheet-file"

export type PendingWorkbookReview = {
  file: File
  selectedWorksheet?: SelectedWorksheet
  parsed: ParsedImportFile
  review: WorkbookFormulaReview
}

export function WorkbookFormulaCells({ review }: { review: Pick<WorkbookFormulaReview, "formulas"> }) {
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const pageSize = 25
  const cells = review.formulas.slice(offset, offset + pageSize)
  if (!cells.length) return null
  return (
    <>
      <p>{t("settings.import.formulaReview.explanation")}</p>
      <p>{t("settings.import.formulaReview.range", {
        first: offset + 1, last: offset + cells.length, total: review.formulas.length,
      })}</p>
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-left">
          <thead><tr>
            <th scope="col" className="p-1">{t("settings.import.formulaReview.cell")}</th>
            <th scope="col" className="p-1">{t("settings.import.formulaReview.formula")}</th>
            <th scope="col" className="p-1">{t("settings.import.formulaReview.value")}</th>
          </tr></thead>
          <tbody>{cells.map(({ cell, formula, savedValue, sharedFrom }) => (
            <tr key={cell}>
              <th scope="row" className="p-1">{cell}</th>
              <td className="p-1 break-all">{sharedFrom ? t("settings.import.formulaReview.sharedFrom", { cell: sharedFrom }) : <code>={formula}</code>}</td>
              <td className="p-1 break-all">{savedValue}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      {review.formulas.length > pageSize && (
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(offset - pageSize)}>{t("common.previous")}</Button>
          <Button type="button" variant="outline" size="sm" disabled={offset + pageSize >= review.formulas.length} onClick={() => setOffset(offset + pageSize)}>{t("common.next")}</Button>
        </div>
      )}
    </>
  )
}

export function SalesWorkbookFormulaReview({
  pending, confirm, busy,
}: { pending: PendingWorkbookReview; confirm: () => void; busy: boolean }) {
  const { t } = useTranslation()
  const { review, parsed, file } = pending
  const [rowOffset, setRowOffset] = useState(0)
  const pageSize = 25
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding) text-sm" data-testid="sales-workbook-formula-review">
      <h3 className="font-semibold">{t("settings.import.formulaReview.title")}</h3>
      <p className="break-all">{file.name} · {parsed.sheetName} · {parsed.rows.length} {t("settings.import.dataRows")}</p>
      <WorkbookFormulaCells review={review} />
      <details open={review.formulas.length === 0 || undefined}>
        <summary className="cursor-pointer">{t("settings.import.formulaReview.rows")}</summary>
        <div className="my-2 max-h-60 overflow-auto">
          <table className="text-left">
            <thead><tr>{parsed.headers.map((value, col) => <th className="p-1" key={col} scope="col">{value}</th>)}</tr></thead>
            <tbody>{parsed.rows.slice(rowOffset, rowOffset + pageSize).map((row, i) => <tr key={rowOffset + i}>
              {row.map((value, col) => <td className="p-1 break-all" key={col}>{value}</td>)}
            </tr>)}</tbody>
          </table>
        </div>
        {parsed.rows.length > pageSize && <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm" disabled={rowOffset === 0} onClick={() => setRowOffset(rowOffset - pageSize)}>{t("common.previous")}</Button>
          <Button type="button" variant="outline" size="sm" disabled={rowOffset + pageSize >= parsed.rows.length} onClick={() => setRowOffset(rowOffset + pageSize)}>{t("common.next")}</Button>
        </div>}
      </details>
      {review.containsVba ? (
        <p role="status">{t("settings.import.formulaReview.vba")}</p>
      ) : (
        <Button type="button" onClick={confirm} disabled={busy}>{t("settings.import.formulaReview.confirm")}</Button>
      )}
    </section>
  )
}
