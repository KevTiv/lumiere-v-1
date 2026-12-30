"use client"

import { useId, useState } from "react"
import { Button } from "@lumiere/ui/components/button"
import { FileUploadField } from "@lumiere/ui/components/file-upload-field"

import {
  MARGIN_SUPPLY_SCENARIO_CSV_HEADERS,
  MARGIN_SUPPLY_SCENARIO_CSV_LIMITS,
  marginSupplyScenarioCsvTemplate,
  parseMarginSupplyScenarioCsv,
  type ImportedMarginSupplyScenario,
} from "./margin-supply-scenario-csv"
import { MARGIN_SUPPLY_SCENARIO_FIELDS } from "./margin-supply-outlook-config"

interface MarginSupplyScenarioImportProps {
  onApply: (scenario: ImportedMarginSupplyScenario) => void
}

function downloadTemplate() {
  const blob = new Blob([marginSupplyScenarioCsvTemplate()], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement("a")
  anchor.href = url
  anchor.download = "margin-supply-scenarios-template.csv"
  anchor.click()
  URL.revokeObjectURL(url)
}

export function MarginSupplyScenarioImport({ onApply }: MarginSupplyScenarioImportProps) {
  const [rows, setRows] = useState<ImportedMarginSupplyScenario[]>([])
  const [reviewedRows, setReviewedRows] = useState<Set<number>>(() => new Set())
  const hintId = useId()
  const [fileName, setFileName] = useState("")
  const [reading, setReading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleFile = async (file?: File) => {
    if (!file || reading) return
    setRows([])
    setReviewedRows(new Set())
    setError(null)
    setFileName(file.name)
    if (file.size > MARGIN_SUPPLY_SCENARIO_CSV_LIMITS.maxBytes) {
      setError(`CSV exceeds the ${MARGIN_SUPPLY_SCENARIO_CSV_LIMITS.maxBytes.toLocaleString()} byte alpha limit.`)
      return
    }
    setReading(true)
    try {
      setRows(parseMarginSupplyScenarioCsv(await file.text(), file.name))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setReading(false)
    }
  }

  return (
    <div className="mt-(--group-gap) space-y-(--section-gap) border-t pt-(--section-gap)" data-testid="margin-supply-scenario-import">
      <div>
        <p className="text-sm font-medium">Controlled scenario CSV</p>
        <p id={hintId} className="text-sm text-muted-foreground">
          Import up to {MARGIN_SUPPLY_SCENARIO_CSV_LIMITS.maxRows} rows ({MARGIN_SUPPLY_SCENARIO_CSV_LIMITS.maxBytes.toLocaleString()} bytes). Required headers: {MARGIN_SUPPLY_SCENARIO_CSV_HEADERS.join(", ")}.
        </p>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <FileUploadField
          className="max-w-md"
          accept=".csv,text/csv,text/plain"
          chooseLabel="Choose scenario CSV"
          aria-label="Margin and supply scenario CSV"
          aria-describedby={hintId}
          files={fileName ? [{ id: "scenario", name: fileName }] : undefined}
          onSelect={([file]) => void handleFile(file)}
          disabled={reading}
          status={reading ? "Reading scenario CSV…" : undefined}
          error={error ?? undefined}
        />
        <Button type="button" variant="outline" size="sm" onClick={downloadTemplate}>Download template</Button>
      </div>
      {rows.length > 0 ? (
        <div className="space-y-3">
          <p className="text-sm font-medium">Review every assumption before filling the scenario form</p>
          {rows.map((row) => {
            const isReviewed = reviewedRows.has(row.provenance.rowNumber)
            return (
              <div key={row.provenance.rowNumber} className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)">
                <div>
                  <p className="font-medium">{row.name}</p>
                  <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {row.provenance.fileName} · imported {new Date(row.provenance.importedAt).toLocaleString()} · CSV row {row.provenance.rowNumber}
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-2 text-sm lg:grid-cols-4">
                  {MARGIN_SUPPLY_SCENARIO_FIELDS.map((field) => (
                    <div key={field.key}>
                      <dt className="text-muted-foreground">{field.label}</dt>
                      <dd>{row.draft[field.key]}</dd>
                    </div>
                  ))}
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={isReviewed}
                      onChange={(event) => setReviewedRows((current) => {
                        const next = new Set(current)
                        if (event.target.checked) next.add(row.provenance.rowNumber)
                        else next.delete(row.provenance.rowNumber)
                        return next
                      })}
                    />
                    I reviewed this row and its source
                  </label>
                  <Button type="button" size="sm" disabled={!isReviewed} onClick={() => onApply(row)}>
                    Fill scenario fields
                  </Button>
                </div>
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}
