"use client"

import { useTranslation } from "@lumiere/i18n"
import {
  hasUnresolvedImportChoices,
  isCustomImportMappingTarget,
  onlySkipAllowed,
  reviewImportMapping,
  type ColumnMappingMap,
  type ImportMappingChoice,
} from "@lumiere/erp-shared/csv-import-transform"
import type { ImportAnalyzeResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"

import { Badge } from "../components/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../components/table"

const SKIP_VALUE = "__skip__"

const choiceLabels = {
  ambiguous_alias: "common.importAssistant.mappingChoice.ambiguous_alias",
  stale_target: "common.importAssistant.mappingChoice.stale_target",
  read_only_state: "common.importAssistant.mappingChoice.read_only_state",
  duplicate_target: "common.importAssistant.mappingChoice.duplicate_target",
  duplicate_header: "common.importAssistant.mappingChoice.duplicate_header",
} as const satisfies Record<ImportMappingChoice["reason"], string>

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
      {hasUnresolvedImportChoices(mapping, analysis.mapping_choices) ? (
        <p role="alert" className="text-sm text-destructive">
          {t("common.importAssistant.mappingChoice.required")}
        </p>
      ) : null}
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
            <TableHead className="w-[38%] whitespace-normal [overflow-wrap:anywhere]">
              {t("common.importAssistant.sourceColumn")}
            </TableHead>
            <TableHead className="w-[42%] whitespace-normal [overflow-wrap:anywhere]">
              {t("common.importAssistant.targetField")}
            </TableHead>
            <TableHead className="w-[20%] whitespace-normal [overflow-wrap:anywhere]">
              {t("common.importAssistant.confidence")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {headers.map((header, index) => {
            const choice = analysis.mapping_choices?.find((item) => item.source_column === header)
            const restricted = choice && onlySkipAllowed(choice)
            const options = restricted
              ? []
              : choice?.candidate_fields.length
                ? choice.candidate_fields
                : targetFieldOptions
            const value = Object.hasOwn(mapping, header) ? mapping[header] : undefined
            const suggested = analysis.mappings.find((item) => item.source_column === header)
            return (
              <TableRow key={index}>
                <TableCell className="whitespace-normal font-medium [overflow-wrap:anywhere]">
                  {header}
                  {choice ? (
                    <p className="text-xs font-normal text-muted-foreground">
                      {t(choiceLabels[choice.reason])}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell>
                  <Select
                    value={value ?? (choice ? "" : SKIP_VALUE)}
                    disabled={disabled}
                    onValueChange={(value) => onMappingChange({ ...mapping, [header]: value })}
                  >
                    <SelectTrigger
                      aria-label={header}
                      className="h-auto min-h-(--control-height) [&>span]:min-w-0 [&>svg]:shrink-0"
                    >
                      <SelectValue placeholder={t("common.importAssistant.mappingChoice.choose")} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={SKIP_VALUE}>
                        {skipLabel ?? t("common.importAssistant.skipColumn")}
                      </SelectItem>
                      {options.map((option) => (
                        <SelectItem key={option} value={option}>
                          {option}
                        </SelectItem>
                      ))}
                      {!choice &&
                        customFieldOptions.map(({ key, label }) => (
                          <SelectItem key={key} value={key}>
                            {t("settings.import.customFieldOption", { label, fieldKey: key })}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </TableCell>
                <TableCell>{!choice && confidenceBadge(suggested?.confidence)}</TableCell>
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
  prior?: ColumnMappingMap,
): Record<string, string> {
  const mapping: Record<string, string> = Object.create(null)
  for (const item of analysis.mappings) {
    if (!isCustomImportMappingTarget(item.target_field)) mapping[item.source_column] = item.target_field
  }
  for (const suggestion of analysis.metadata_suggestions) {
    if (mapping[suggestion.source_column]) continue
    mapping[suggestion.source_column] = `metadata.extra.${suggestion.metadata_key}`
  }
  return reviewImportMapping(mapping, analysis.mapping_choices, prior)
}

export function lineAnalysisFromBundle(analysis: ImportAnalyzeResponse): ImportAnalyzeResponse | null {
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

export function mappingRecordFromLineBundle(analysis: ImportAnalyzeResponse): Record<string, string> {
  const lineAnalysis = lineAnalysisFromBundle(analysis)
  return lineAnalysis ? mappingRecordFromAnalysis(lineAnalysis) : {}
}

export function headersForMapping(headers: string[], mapping: Record<string, string>): string[] {
  return headers.filter((header) => mapping[header] != null && mapping[header] !== SKIP_VALUE)
}
