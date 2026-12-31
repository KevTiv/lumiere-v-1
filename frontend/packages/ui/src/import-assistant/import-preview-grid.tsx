"use client"

import { useMemo } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { CheckCircle2 } from "lucide-react"
import { ErpDataGrid, type ErpGridColumn, type ErpGridColumnKind } from "../entity-views/erp-data-grid"

function previewColumnKind(key: string, rows: ImportPreviewResponse["rows"]): ErpGridColumnKind {
  const field = key.replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase()
  if (/(^|_)(description|notes?|reason|summary|comment|memo|message|label|name)$/.test(field)) return "description"
  if (/(^|_)(amount|total|price|cost|quantity|qty|debit|credit|balance)$/.test(field)) return "money"
  if (rows.some((row) => typeof row[key] === "string" && row[key].length > 40)) return "description"
  const values = rows.map((row) => row[key]).filter((value) => value != null && value !== "")
  return values.length > 0 && values.every((value) => typeof value === "number") ? "money" : "value"
}

export type ImportPreviewGridProps = {
  preview: ImportPreviewResponse
  viewportLabel?: string
}

export function ImportPreviewGrid({ preview, viewportLabel }: ImportPreviewGridProps) {
  const { t } = useTranslation()
  const previewErrors = preview.validation_errors.filter((item) => item.severity === "error")

  const errorColumns = useMemo<ErpGridColumn<(typeof previewErrors)[number]>[]>(
    () => [
      { id: "row", header: t("common.importAssistant.row"), kind: "quantity", render: (item) => item.row_index + 1 },
      { id: "field", header: t("common.importAssistant.field"), kind: "reference", render: (item) => item.field },
      { id: "message", header: t("common.importAssistant.message"), kind: "description", render: (item) => item.message },
    ],
    [t],
  )

  const previewColumns = useMemo<ErpGridColumn<ImportPreviewResponse["rows"][number]>[]>(
    () =>
      Object.keys(preview.rows[0] ?? {})
        .slice(0, 6)
        .map((key) => {
          const kind = previewColumnKind(key, preview.rows)
          return {
            id: key,
            header: key,
            kind,
            textValue: kind === "description" ? (row) => String(row[key] ?? "") : undefined,
            render: (row) => String(row[key] ?? ""),
          }
        }),
    [preview.rows],
  )

  return (
    <div className="space-y-(--section-gap)">
      {previewErrors.length > 0 ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-destructive">
            {t("common.importAssistant.validationErrors", { count: previewErrors.length })}
          </p>
          <ErpDataGrid
            rows={previewErrors}
            columns={errorColumns}
            getRowId={(item, idx) => `${item.row_index}-${item.field}-${idx}`}
            viewportLabel={t("common.importAssistant.validationErrors", { count: previewErrors.length })}
            pagination
          />
        </div>
      ) : (
        <p className="flex items-center gap-2 text-sm text-success">
          <CheckCircle2 className="h-4 w-4" />
          {t("common.importAssistant.previewClean", { count: preview.rows.length })}
        </p>
      )}

      {preview.rows.length > 0 && previewColumns.length > 0 ? (
        <div className="min-w-0 rounded-(--panel-radius) border">
          <ErpDataGrid
            rows={preview.rows}
            columns={previewColumns}
            getRowId={(_, idx) => String(idx)}
            viewportLabel={viewportLabel ?? t("common.importAssistant.preview")}
            pagination
          />
        </div>
      ) : null}
    </div>
  )
}
