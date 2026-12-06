"use client"

import { useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { CheckCircle2 } from "lucide-react"
import { EntityCellText } from "../entity-views/entity-cell-text"

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/table"

function previewColumnKind(key: string, rows: ImportPreviewResponse["rows"]) {
  const field = key.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()
  if (/(^|_)(description|notes?|reason|summary|comment|memo|message|label|name)$/.test(field)) return "text"
  if (/(^|_)(amount|total|price|cost|quantity|qty|debit|credit|balance)$/.test(field)) return "number"
  if (rows.some(row => typeof row[key] === "string" && row[key].length > 40)) return "text"
  const values = rows.map(row => row[key]).filter(value => value != null && value !== "")
  return values.length > 0 && values.every(value => typeof value === "number") ? "number" : "value"
}

export type ImportPreviewGridProps = {
  preview: ImportPreviewResponse
  viewportLabel?: string
}

export function ImportPreviewGrid({ preview, viewportLabel }: ImportPreviewGridProps) {
  const { t } = useTranslation()
  const previewErrors = preview.validation_errors.filter((item) => item.severity === "error")
  const previewColumns = useMemo(() => Object.keys(preview.rows[0] ?? {}).slice(0, 6).map(key => ({
    key,
    kind: previewColumnKind(key, preview.rows),
  })), [preview.rows])

  return (
    <div className="space-y-4">
      {previewErrors.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-destructive">
            {t("common.importAssistant.validationErrors", { count: previewErrors.length })}
          </p>
          <Table viewportLabel={t("common.importAssistant.validationErrors", { count: previewErrors.length })}>
            <TableHeader>
              <TableRow>
                <TableHead>{t("common.importAssistant.row")}</TableHead>
                <TableHead>{t("common.importAssistant.field")}</TableHead>
                <TableHead>{t("common.importAssistant.message")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {previewErrors.map((item, idx) => (
                <TableRow key={`${item.row_index}-${item.field}-${idx}`}>
                  <TableCell>{item.row_index + 1}</TableCell>
                  <TableCell>{item.field}</TableCell>
                  <TableCell className="min-w-56 whitespace-normal [overflow-wrap:anywhere]">{item.message}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-emerald-600">
          <CheckCircle2 className="h-4 w-4" />
          {t("common.importAssistant.previewClean", { count: preview.rows.length })}
        </p>
      )}

      {preview.rows.length > 0 && previewColumns.length > 0 ? (
        <div className="min-w-0 rounded-md border">
          <Table viewportLabel={viewportLabel ?? t("common.importAssistant.preview")}>
            <TableHeader>
              <TableRow>
                {previewColumns.map(({ key, kind }) => (
                  <TableHead key={key} className={kind === "number" ? "text-right" : undefined}>
                    <div className="max-w-80">
                      <EntityCellText label={t("common.importAssistant.field")} text={key} lines={2} />
                    </div>
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {preview.rows.map((row, idx) => (
                <TableRow key={idx}>
                  {previewColumns.map(({ key, kind }) => {
                    const value = String(row[key] ?? "")
                    if (kind === "text") return (
                      <TableCell key={key} className="min-w-56 whitespace-normal">
                        <div className="max-w-xl">
                          <EntityCellText label={key} text={value} lines={2} />
                        </div>
                      </TableCell>
                    )
                    return (
                      <TableCell key={key} className={kind === "number" ? "w-px min-w-20 text-right tabular-nums" : "w-px min-w-20"}>
                        {value}
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  )
}
