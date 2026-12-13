"use client"

import { useTranslation } from "@lumiere/i18n"
import { isCustomImportMappingTarget } from "@lumiere/erp-shared/csv-import-transform"
import type { ImportAnalyzeResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"

import { Badge } from "../components/badge"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../components/table"

const SKIP_VALUE = "__skip__"

function targetOptions(analysis: ImportAnalyzeResponse): string[] {
  const options = new Set<string>()
  for (const mapping of analysis.mappings) {
    if (!isCustomImportMappingTarget(mapping.target_field)) options.add(mapping.target_field)
  }
  for (const field of analysis.unmapped_target_fields) {
    if (!isCustomImportMappingTarget(field)) options.add(field)
  }
  options.add("metadata")
  for (const suggestion of analysis.metadata_suggestions) {
    options.add(`metadata.extra.${suggestion.metadata_key}`)
  }
  return [...options].sort()
}

function confidenceBadge(confidence: number | undefined) {
  if (confidence == null) return null
  const pct = Math.round(confidence * 100)
  const variant = pct >= 85 ? "default" : pct >= 65 ? "secondary" : "outline"
  return <Badge variant={variant}>{pct}%</Badge>
}

export type ImportMappingTableProps = {
  headers: string[]
  analysis: ImportAnalyzeResponse
  mapping: Record<string, string>
  onMappingChange: (mapping: Record<string, string>) => void
  viewportLabel?: string
  customFieldOptions?: readonly { key: string; label: string }[]
  disabled?: boolean
  skipLabel?: string
}

export function ImportMappingTable({
  headers,
  analysis,
  mapping,
  onMappingChange,
  viewportLabel,
  customFieldOptions = [],
  disabled = false,
  skipLabel,
}: ImportMappingTableProps) {
  const { t } = useTranslation()
  const targetFieldOptions = targetOptions(analysis)

  return (
    <div className="min-w-0 space-y-3">
      {analysis.warnings.length > 0 ? (
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
          {analysis.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
      <Table
        className="min-w-[19rem] table-fixed"
        viewportLabel={viewportLabel ?? t("common.importAssistant.stepMap")}
      >
        <TableHeader>
          <TableRow>
            <TableHead className="w-[38%] whitespace-normal [overflow-wrap:anywhere]">{t("common.importAssistant.sourceColumn")}</TableHead>
            <TableHead className="w-[42%] whitespace-normal [overflow-wrap:anywhere]">{t("common.importAssistant.targetField")}</TableHead>
            <TableHead className="w-[20%] whitespace-normal [overflow-wrap:anywhere]">{t("common.importAssistant.confidence")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {headers.map((header) => {
            const suggested = analysis.mappings.find((item) => item.source_column === header)
            return (
              <TableRow key={header}>
                <TableCell className="whitespace-normal font-medium [overflow-wrap:anywhere]">{header}</TableCell>
                <TableCell>
                  <Select
                    value={mapping[header] ?? SKIP_VALUE}
                    disabled={disabled}
                    onValueChange={(value) =>
                      onMappingChange({ ...mapping, [header]: value })
                    }
                  >
                    <SelectTrigger aria-label={header} className="h-auto min-h-(--control-height) [&>span]:min-w-0 [&>svg]:shrink-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SKIP_VALUE}>{skipLabel ?? t("common.importAssistant.skipColumn")}</SelectItem>
                      {targetFieldOptions.map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                      {customFieldOptions.map(({ key, label }) => (
                        <SelectItem key={key} value={key}>
                          {t("settings.import.customFieldOption", { label, fieldKey: key })}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>{confidenceBadge(suggested?.confidence)}</TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      {analysis.unmapped_target_fields.length > 0 ? (
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {t("common.importAssistant.unmappedTargets", {
            fields: analysis.unmapped_target_fields.join(", "),
          })}
        </p>
      ) : null}
    </div>
  )
}

export function mappingRecordFromAnalysis(
  analysis: ImportAnalyzeResponse,
): Record<string, string> {
  const mapping: Record<string, string> = {}
  for (const item of analysis.mappings) {
    if (!isCustomImportMappingTarget(item.target_field)) mapping[item.source_column] = item.target_field
  }
  for (const suggestion of analysis.metadata_suggestions) {
    if (mapping[suggestion.source_column]) continue
    mapping[suggestion.source_column] = `metadata.extra.${suggestion.metadata_key}`
  }
  return mapping
}

export function lineAnalysisFromBundle(
  analysis: ImportAnalyzeResponse,
): ImportAnalyzeResponse | null {
  if (!analysis.bundle) return null
  return {
    target_entity: analysis.bundle.line_entity,
    mappings: analysis.bundle.line_mappings,
    unmapped_source_columns: [],
    unmapped_target_fields: analysis.bundle.line_unmapped_target_fields,
    metadata_suggestions: [],
    structure: analysis.structure,
    safety: analysis.safety,
    warnings: [],
    bundle: null,
  }
}

export function mappingRecordFromLineBundle(
  analysis: ImportAnalyzeResponse,
): Record<string, string> {
  const lineAnalysis = lineAnalysisFromBundle(analysis)
  return lineAnalysis ? mappingRecordFromAnalysis(lineAnalysis) : {}
}

export function headersForMapping(
  headers: string[],
  mapping: Record<string, string>,
): string[] {
  return headers.filter((header) => mapping[header] != null && mapping[header] !== SKIP_VALUE)
}
