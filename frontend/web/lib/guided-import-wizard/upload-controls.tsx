"use client"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@lumiere/ui/components/alert-dialog"
import { FileIdentity } from "@lumiere/ui/components/file-identity"
import { FileUploadField } from "@lumiere/ui/components/file-upload-field"
import { isWorkspaceImportTargetVisible, type WorkspaceProfile } from "@lumiere/ui/lib/workspace-profile"
import { useTranslation } from "@lumiere/i18n"
import type { ImportMappingTemplateRow } from "@lumiere/query-hooks/hooks/import-mapping-templates"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  IMPORT_ENTITY_GROUPS,
  wizardEntitiesForGroup,
  type ImportEntityOption,
} from "@/lib/import-entities"
import type { CsvSourceDelimiter, SelectedWorksheet, WorkbookWorksheetChoices } from "@/lib/import-spreadsheet-file"
import { SalesWorkbookFormulaReview, type PendingWorkbookReview } from "../sales-workbook-formula-review"
import { NO_TEMPLATE } from "./helpers"
import { ImportDestinationGuide } from "../import-destination-guide"
import { OptionSelect } from "@lumiere/ui/components/option-select"

export interface GuidedImportUploadControlsProps {
  workspaceProfile: WorkspaceProfile
  wizardKey: string
  targetEntity: string
  onEntityChange: (nextKey: string) => void
  operationBusy: boolean
  hasImportRequest: boolean
  hasWorkbookProposal: boolean
  preparedPreview: boolean
  isWorkbookMode: boolean
  workbookChoice: string
  selectedTemplateId: string | null
  entityTemplates: ImportMappingTemplateRow[]
  onSelectTemplate: (next: string | null) => void
  csvDelimiter: CsvSourceDelimiter | "auto"
  delimiterLabels: Record<CsvSourceDelimiter | "auto", string>
  onCsvDelimiterChange: (value: CsvSourceDelimiter | "auto") => void
  onFile: (file: File | null, reviewedWorkbookSha256?: string, selectedWorksheet?: SelectedWorksheet) => Promise<void>
  worksheetChoices: (WorkbookWorksheetChoices & { file: File }) | null
  pendingWorkbook: PendingWorkbookReview | null
  sourceFileName: string
  sourceFormat: "csv" | "xlsx" | "xlsm"
  sourceDelimiter?: CsvSourceDelimiter
  sourceSheetName?: string
  rowCount: number
  deleteConfirmOpen: boolean
  setDeleteConfirmOpen: (open: boolean) => void
  deleteTemplatePending: boolean
  deleteTemplateError: Error | null
  onResetDeleteTemplate: () => void
  onDeleteTemplate: () => Promise<void>
}

export function GuidedImportUploadControls({
  workspaceProfile,
  wizardKey,
  targetEntity,
  onEntityChange,
  operationBusy,
  hasImportRequest,
  hasWorkbookProposal,
  preparedPreview,
  isWorkbookMode,
  workbookChoice,
  selectedTemplateId,
  entityTemplates,
  onSelectTemplate,
  csvDelimiter,
  delimiterLabels,
  onCsvDelimiterChange,
  onFile,
  worksheetChoices,
  pendingWorkbook,
  sourceFileName,
  sourceFormat,
  sourceDelimiter,
  sourceSheetName,
  rowCount,
  deleteConfirmOpen,
  setDeleteConfirmOpen,
  deleteTemplatePending,
  deleteTemplateError,
  onResetDeleteTemplate,
  onDeleteTemplate,
}: GuidedImportUploadControlsProps) {
  const { t } = useTranslation()

  return (
    <>
      {!operationBusy && !hasImportRequest && !hasWorkbookProposal && !preparedPreview &&
        !isWorkbookMode && !workbookChoice && !sourceFileName && rowCount === 0 &&
        !worksheetChoices && !pendingWorkbook && !selectedTemplateId && (
          <ImportDestinationGuide kind="guided" target={targetEntity} onChoose={onEntityChange} />
        )}
      <div className="flex flex-wrap gap-3 items-end">
        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">{t("settings.import.entity", "Entity")}</span>
          <Select value={wizardKey} onValueChange={onEntityChange} disabled={operationBusy || hasImportRequest || hasWorkbookProposal}>
            <SelectTrigger className="min-w-[200px]" data-testid="guided-import-entity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {IMPORT_ENTITY_GROUPS.map((group) => {
                const options = wizardEntitiesForGroup(group.key).filter((option) =>
                  isWorkspaceImportTargetVisible(workspaceProfile, option.wizardKey),
                )
                if (options.length === 0) return null
                return (
                  <SelectGroup key={group.key}>
                    <SelectLabel>{group.label}</SelectLabel>
                    {options.map((opt: ImportEntityOption) => (
                      <SelectItem key={opt.wizardKey} value={opt.wizardKey}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )
              })}
            </SelectContent>
          </Select>
        </label>

        <label className="text-sm space-y-1">
          <span className="block text-muted-foreground">
            {t("settings.import.savedTemplate", "Saved template")}
          </span>
          <Select
            value={selectedTemplateId ?? NO_TEMPLATE}
            disabled={operationBusy || hasImportRequest || preparedPreview || hasWorkbookProposal || (isWorkbookMode && workbookChoice !== "new")}
            onValueChange={(value) => onSelectTemplate(value === NO_TEMPLATE ? null : value)}
          >
            <SelectTrigger className="min-w-[200px]" data-testid="guided-import-template">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEMPLATE}>{t("settings.import.noTemplate", "— None —")}</SelectItem>
              {entityTemplates.map((row) => (
                <SelectItem key={String(row.id)} value={String(row.id)}>
                  {row.name} ({row.useCount ?? row.use_count ?? 0})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>

        <div className="text-sm space-y-1">
          <span id="guided-import-delimiter-label" className="block text-muted-foreground">
            {t("settings.import.csvDelimiter", "Delimiter for next CSV")}
          </span>
          <Select
            value={csvDelimiter}
            disabled={operationBusy || hasImportRequest || hasWorkbookProposal}
            onValueChange={(value) => onCsvDelimiterChange(value as CsvSourceDelimiter | "auto")}
          >
            <SelectTrigger aria-labelledby="guided-import-delimiter-label">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(delimiterLabels).map(([value, label]) => (
                <SelectItem key={value} value={value}>{label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <FileUploadField
          disabled={operationBusy || hasImportRequest || hasWorkbookProposal}
          accept={targetEntity === "sale_order" ? ".csv,.xlsx,.xlsm" : ".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"}
          chooseLabel={t("settings.import.file", "CSV or Excel file")}
          onSelect={(files) => void onFile(files[0] ?? null)}
          data-testid="guided-import-file"
        />
      </div>

      {worksheetChoices && (
        <label className="block space-y-1 text-sm">
          <span>{t("settings.import.formulaReview.chooseSheet", { file: worksheetChoices.file.name })}</span>
          <OptionSelect
            value={pendingWorkbook?.selectedWorksheet?.index ?? ""}
            disabled={operationBusy}
            onValueChange={(value) => {
              const index = Number(value)
              const name = worksheetChoices.worksheetNames[index]
              if (name) void onFile(worksheetChoices.file, undefined, { index, name, sourceSha256: worksheetChoices.sourceSha256 })
            }}
          >
            <option value="" disabled>{t("settings.import.formulaReview.sheetPlaceholder")}</option>
            {worksheetChoices.worksheetNames.map((name, index) => <option key={name} value={index}>{name}</option>)}
          </OptionSelect>
        </label>
      )}
      {pendingWorkbook && (
        <SalesWorkbookFormulaReview
          key={pendingWorkbook.review.sha256}
          pending={pendingWorkbook}
          busy={operationBusy}
          confirm={() => void onFile(pendingWorkbook.file, pendingWorkbook.review.sha256, pendingWorkbook.selectedWorksheet)}
        />
      )}

      {sourceFileName ? (
        <div className="rounded-(--panel-radius) border bg-muted/30 p-(--panel-padding) text-sm" data-testid="guided-import-source-summary">
          <FileIdentity fileName={sourceFileName} />
          <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">
            {sourceFormat.toUpperCase()}
            {sourceDelimiter ? ` · ${delimiterLabels[sourceDelimiter]}` : ""}
            {sourceSheetName ? ` · ${sourceSheetName}` : ""} · {rowCount}{" "}
            {t("settings.import.dataRows", "data rows")}
          </p>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          {targetEntity === "sale_order" ? t("settings.import.formulaReview.fileHint") : t(
            "settings.import.fileHint",
            "Use CSV or .xlsx. For older .xls workbooks, save a copy as .xlsx first.",
          )}
        </p>
      )}

      {selectedTemplateId ? (
        <div className="flex gap-2">
          <AlertDialog
            open={deleteConfirmOpen}
            onOpenChange={(open) => {
              if (deleteTemplatePending) return
              if (open) onResetDeleteTemplate()
              setDeleteConfirmOpen(open)
            }}
          >
            <AlertDialogTrigger render={<Button type="button" variant="outline" size="sm" disabled={operationBusy} />}>
              {t("settings.import.deleteTemplate", "Delete template")}
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>{t("settings.import.deleteTemplateConfirm", "Delete this mapping template?")}</AlertDialogTitle>
                <AlertDialogDescription>{t("settings.import.deleteTemplateHint", "This cannot be undone.")}</AlertDialogDescription>
              </AlertDialogHeader>
              {deleteTemplateError ? <p role="alert" className="text-sm text-destructive">{deleteTemplateError.message}</p> : null}
              <AlertDialogFooter>
                <AlertDialogCancel disabled={deleteTemplatePending}>{t("common.cancel", "Cancel")}</AlertDialogCancel>
                <AlertDialogAction
                  type="button"
                  variant="destructive"
                  disabled={deleteTemplatePending}
                  onClick={() => void onDeleteTemplate()}
                >
                  {t("settings.import.deleteTemplate", "Delete template")}
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      ) : null}
    </>
  )
}
