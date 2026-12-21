"use client"

import type { TFunction } from "i18next"
import type { FormConfig } from "@lumiere/ui"
import type { ImportJobRow } from "@lumiere/query-hooks/hooks/import-jobs"
import type { CsvSourceDelimiter } from "@/lib/import-spreadsheet-file"
import type { ImportDuplicateField, ImportDuplicateReason } from "../import-duplicate-detection"
import type { ReviewedImportSource } from "../import-review-model"

export function buildDelimiterLabels(t: TFunction): Record<CsvSourceDelimiter | "auto", string> {
  return {
    auto: t("settings.import.csvDelimiterAuto", "Detect automatically"),
    comma: t("settings.import.csvDelimiterComma", "Comma"),
    semicolon: t("settings.import.csvDelimiterSemicolon", "Semicolon"),
    tab: t("settings.import.csvDelimiterTab", "Tab"),
    pipe: t("settings.import.csvDelimiterPipe", "Pipe"),
  }
}

export function wizardStepLabel(t: TFunction, step: WizardStep): string {
  const labels: Record<WizardStep, string> = {
    upload: t("settings.import.stepUpload", "1. Upload file"),
    analyze: t("settings.import.stepAnalyze", "2. Analyze columns"),
    map: t("settings.import.stepMap", "3. Map columns"),
    preview: t("settings.import.stepPreview", "4. Preview"),
    import: t("settings.import.stepImport", "5. Import"),
  }
  return labels[step]
}

/** Radix Select cannot use "" as an item value; stands in for "no template". */
export const NO_TEMPLATE = "__none__"

export type WizardStep = "upload" | "analyze" | "map" | "preview" | "import"

export type GuidedImportContinuationBlock = "busy" | "unresolved" | null

export interface GuidedImportWizardHandle {
  continueFromReview(source: ReviewedImportSource, savedTaskId?: string): Promise<boolean>
}

export type GuidedImportWizardProps = {
  organizationId: number
  initialSource?: ReviewedImportSource
  connectedWorkbooks?: boolean
  initialWorkbookId?: string
  initialWorkbookProposalId?: string
  onReviewSaved?: (id: string) => void
  onContinuationBlockChange?: (reason: GuidedImportContinuationBlock) => void
}

export function importJobCount(job: ImportJobRow, camel: keyof ImportJobRow, snake: keyof ImportJobRow) {
  return Number(job[camel] ?? job[snake] ?? 0)
}

export function clearWorkbookProposalLocation() {
  const location = new URL(window.location.href)
  if (!location.searchParams.has("proposalId")) return
  location.searchParams.delete("proposalId")
  window.history.replaceState(window.history.state, "", location)
}

export const duplicateReasonKeys = {
  sku: "settings.import.duplicateReason.sku",
  repeated_sku: "settings.import.duplicateReason.repeated_sku",
  barcode: "settings.import.duplicateReason.barcode",
  email: "settings.import.duplicateReason.email",
  external_ref: "settings.import.duplicateReason.external_ref",
  name_phone: "settings.import.duplicateReason.name_phone",
  name: "settings.import.duplicateReason.name",
  conflict: "settings.import.duplicateReason.conflict",
  unverified: "settings.import.duplicateReason.unverified",
  multiple: "settings.import.duplicateReason.multiple",
  missing_id: "settings.import.duplicateReason.missing_id",
  vocabulary: "settings.import.duplicateReason.vocabulary",
} as const satisfies Record<ImportDuplicateReason, string>

export const duplicateFieldKeys = {
  record: "settings.import.duplicateField.record",
  organization: "settings.import.duplicateField.organization",
  company: "settings.import.duplicateField.company",
  name: "settings.import.duplicateField.name",
  email: duplicateReasonKeys.email,
  phone: "settings.import.duplicateField.phone",
  ref: duplicateReasonKeys.external_ref,
  sku: duplicateReasonKeys.sku,
  barcode: duplicateReasonKeys.barcode,
  variant: "settings.import.duplicateField.variant",
  variantId: "settings.import.duplicateField.variantId",
  pack: "settings.import.duplicateField.pack",
  cut: "settings.import.duplicateField.cut",
  unit: "settings.import.duplicateField.unit",
} as const satisfies Record<ImportDuplicateField, string>

export function buildTemplateSaveFormConfig(t: TFunction, entityLabel: string): FormConfig {
  return {
    id: "guided-import-template-save",
    title: t("settings.import.saveTemplateTitle", "Save mapping template"),
    description: t(
      "settings.import.saveTemplateDescription",
      "Save the current column mapping for reuse on future imports.",
    ),
    size: "md",
    icon: "BookmarkPlus",
    submitLabel: t("settings.import.saveTemplate", "Save template"),
    cancelLabel: t("common.cancel", "Cancel"),
    sections: [
      {
        id: "template-meta",
        fields: [
          {
            type: "text",
            id: "name",
            name: "name",
            label: t("settings.import.templateName", "Template name"),
            placeholder: t("settings.import.templateNamePlaceholder", "e.g. HubSpot contacts"),
            required: true,
            width: "full",
          },
          {
            type: "text",
            id: "entity",
            name: "entity",
            label: t("settings.import.entity", "Entity"),
            defaultValue: entityLabel,
            disabled: true,
            width: "full",
          },
        ],
      },
    ],
  }
}
