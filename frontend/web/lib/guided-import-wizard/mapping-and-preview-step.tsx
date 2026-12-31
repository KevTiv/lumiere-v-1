"use client"

import { useId } from "react"
import { useTranslation } from "@lumiere/i18n"
import { ImportMappingTable, ImportPreviewGrid } from "@lumiere/ui"
import type { ImportAnalyzeResponse, ImportPreviewResponse } from "@lumiere/query-hooks/hooks/ai-import-mapping"
import { useProductCategories } from "@lumiere/query-hooks/hooks/inventory/products"
import { useUoms } from "@lumiere/query-hooks/hooks/inventory/uom"
import { Button } from "@/components/ui/button"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import type { ProductImportReference } from "../prepared-product-preview"
import { existingProduct } from "../reviewed-product-import"
import type { useImportDuplicateReview } from "../use-import-duplicate-review"
import { duplicateFieldKeys, duplicateReasonKeys } from "./helpers"

export function PreparedProductPreviewButton({
  organizationId,
  disabled,
  hintId,
  onPreview,
}: {
  organizationId: bigint
  disabled: boolean
  hintId: string
  onPreview: (categories: readonly ProductImportReference[], uoms: readonly ProductImportReference[]) => void
}) {
  const { t } = useTranslation()
  const categoriesQuery = useProductCategories(organizationId)
  const uomsQuery = useUoms(organizationId)
  return (
    <Button
      aria-describedby={hintId}
      type="button"
      variant="outline"
      disabled={disabled || categoriesQuery.isFetching || uomsQuery.isFetching}
      onClick={() => onPreview(categoriesQuery.data ?? [], uomsQuery.data ?? [])}
    >
      {t("settings.import.preparedProducts", { defaultValue: "Preview prepared product CSV" })}
    </Button>
  )
}

export function GuidedImportMappingStep({
  headers,
  analysis,
  mapping,
  mappedColumnCount,
  onMappingChange,
  customFieldOptions,
  canLoadCustomFields,
  customFieldsError,
  disabled,
  operationBusy,
  needsChoice,
  onOpenSaveTemplate,
}: {
  headers: string[]
  analysis: ImportAnalyzeResponse
  mapping: Record<string, string>
  mappedColumnCount: number
  onMappingChange: (mapping: Record<string, string>) => void
  customFieldOptions: readonly { key: string; label: string }[] | undefined
  canLoadCustomFields: boolean
  customFieldsError: boolean
  disabled: boolean
  operationBusy: boolean
  needsChoice: boolean
  onOpenSaveTemplate: () => void
}) {
  const { t } = useTranslation()
  return (
    <div data-testid="guided-import-mapping">
      <div className="mb-3 grid gap-2 text-sm sm:grid-cols-3">
        <div className="p-2">
          <span className="text-muted-foreground">
            {t("settings.import.sourceColumns", "Source columns")}: {headers.length}
          </span>
        </div>
        <div className="p-2">
          <span className="text-muted-foreground">
            {t("settings.import.mappedColumns", "Mapped columns")}: {mappedColumnCount}
          </span>
        </div>
        <div className="p-2">
          <span className="text-muted-foreground">
            {t("settings.import.unmappedRequired", "Unmapped target fields")}: {analysis.unmapped_target_fields.length}
          </span>
        </div>
      </div>
      <ImportMappingTable
        headers={headers}
        analysis={analysis}
        mapping={mapping}
        onMappingChange={onMappingChange}
        customFieldOptions={customFieldOptions}
        disabled={disabled}
        skipLabel={canLoadCustomFields ? t("settings.import.keepWithSource") : undefined}
      />
      {canLoadCustomFields && customFieldsError ? <p role="status" className="text-sm text-muted-foreground">{t("settings.import.customFieldUnavailable")}</p> : null}
      {canLoadCustomFields && customFieldOptions?.length === 0 ? <p className="text-sm text-muted-foreground">{t("settings.import.customFieldSetup")}</p> : null}
      <div className="mt-3 flex gap-2">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={onOpenSaveTemplate}
          disabled={operationBusy || needsChoice || Object.keys(mapping).length === 0}
        >
          {t("settings.import.saveTemplate", "Save template")}
        </Button>
      </div>
    </div>
  )
}

export function GuidedImportPreviewStep({
  rows,
  previewResult,
  previewErrorsCount,
  previewWarnings,
  previewNeedsCorrection,
  correctionMessage,
  preparedPreview,
  productDigest,
  customColumns,
  customFieldOptions,
  duplicates,
  duplicateBlock,
  reviewedProducts,
  operationBusy,
  confirmImportWithErrors,
  setConfirmImportWithErrors,
}: {
  rows: string[][]
  previewResult: ImportPreviewResponse
  previewErrorsCount: number
  previewWarnings: number
  previewNeedsCorrection: boolean
  correctionMessage: string
  preparedPreview: boolean
  productDigest: string | undefined
  customColumns: readonly { header: string; key: string; index: number }[]
  customFieldOptions: readonly { key: string; label: string }[] | undefined
  duplicates: ReturnType<typeof useImportDuplicateReview>
  duplicateBlock: string | null
  reviewedProducts: boolean
  operationBusy: boolean
  confirmImportWithErrors: boolean
  setConfirmImportWithErrors: (checked: boolean) => void
}) {
  const { t } = useTranslation()
  const duplicateHeadingId = useId()
  const duplicateStates = duplicates.rows

  return (
    <div className="space-y-(--section-gap)" data-testid="guided-import-preview">
      <div className="rounded-(--panel-radius) border p-(--panel-padding)" data-testid="guided-import-reconciliation">
        <p className="mb-2 text-sm font-medium">
          {t("settings.import.reconciliation", "Pre-import reconciliation")}
        </p>
        {productDigest && (
          <p className="mb-2 break-all text-xs text-muted-foreground">
            {t("settings.import.productReviewHash", { defaultValue: "Reviewed file and mapping · SHA-256 {{hash}}", hash: productDigest })}
          </p>
        )}
        <div className="grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-5">
          <div><span className="text-muted-foreground">{t("settings.import.sourceRows", "Source rows")}:</span> {rows.length}</div>
          <div><span className="text-muted-foreground">{t("settings.import.previewRows", "Previewed")}:</span> {previewResult.rows.length}</div>
          <div><span className="text-muted-foreground">{t("settings.import.previewErrors", "Errors")}:</span> {previewErrorsCount}</div>
          <div><span className="text-muted-foreground">{t("settings.import.previewWarnings", "Warnings")}:</span> {previewWarnings}</div>
          <div><span className="text-muted-foreground">{t("settings.import.rowsToImport", "Rows to import")}:</span> {duplicateBlock ? "—" : Math.max(0, rows.length - duplicates.skipped)}</div>
        </div>
      </div>
      <ImportPreviewGrid preview={{ ...previewResult, rows: previewResult.rows.slice(0, 25) }} />
      {customColumns.length > 0 ? (
        <section className="space-y-2" data-testid="guided-import-custom-fields-preview">
          <h4 className="text-sm font-semibold">{t("settings.import.customFieldValues")}</h4>
          <p className="text-sm text-muted-foreground">{t("settings.import.customFieldValuesHint")}</p>
          <div className="max-w-full overflow-x-auto rounded-(--panel-radius) border">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b bg-muted/50">
                  <th scope="col" className="p-2">{t("settings.import.row")}</th>
                  {customColumns.map(({ header, key }) => (
                    <th key={header} scope="col" className="p-2">
                      {customFieldOptions?.find((field) => field.key === key)?.label ?? key}
                      <span className="block font-normal text-muted-foreground">{header}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, 25).map((row, index) => (
                  <tr key={index} className="border-b">
                    <th scope="row" className="p-2 font-normal">{index + 1}</th>
                    {customColumns.map(({ header, index: column }) => (
                      <td key={header} className="max-w-72 whitespace-pre-wrap p-2 [overflow-wrap:anywhere]">{row[column]}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
      {previewResult.rows.length > 25 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            "settings.import.previewDisplayLimit",
            "All {{count}} rows were validated; the table shows the first 25.",
            { count: previewResult.rows.length },
          )}
        </p>
      ) : null}
      {duplicateBlock && (
        <div className="flex flex-wrap items-center gap-2 text-sm" role="status">
          {duplicateBlock}
          {(duplicates.unavailable || duplicates.vocabularyUnavailable) && (
            <Button type="button" size="sm" variant="outline" disabled={operationBusy} onClick={() => void duplicates.retry()}>
              {t("settings.import.duplicatesRetry")}
            </Button>
          )}
        </div>
      )}
      {duplicateStates.length > 0 ? (
        <div className="space-y-2" data-testid="guided-import-duplicates">
          <p id={duplicateHeadingId} className="text-sm font-medium text-warning">
            {t("settings.import.duplicatesFound", "Possible duplicates ({{count}})", {
              count: duplicateStates.length,
            })}
          </p>
          <div role="region" aria-labelledby={duplicateHeadingId} tabIndex={0} className="min-w-0 overflow-x-auto rounded-(--panel-radius) border text-xs focus-visible:outline-2 focus-visible:outline-ring">
            <table className="w-full">
              <thead>
                <tr className="border-b bg-muted/50 text-left">
                  <th className="p-2 text-right">{t("settings.import.row", "Row")}</th>
                  <th className="p-2">{t("settings.import.matchReason", "Match")}</th>
                  <th className="whitespace-nowrap p-2">{t("settings.import.existingId", "Existing ID")}</th>
                  <th className="p-2">{t("settings.import.action", "Action")}</th>
                </tr>
              </thead>
              <tbody>
                {duplicateStates.map((item) => (
                  <tr key={item.rowIndex} className="border-b">
                    <td className="w-px p-2 text-right tabular-nums">{item.rowIndex + 1}</td>
                    <td className="min-w-40 p-2">
                      {t(duplicateReasonKeys[item.match.matchReason])}
                      {item.match.matchField && <span> · {t(duplicateFieldKeys[item.match.matchField])}</span>}
                      {item.match.vocabulary && (
                        <p className="max-w-72 break-words">
                          {item.match.vocabulary.term} → {item.match.vocabulary.label} · {t("productVocabulary.evidence", {
                            product: item.match.vocabulary.productId,
                            revision: item.match.vocabulary.revision,
                          })}
                        </p>
                      )}
                      {typeof item.match.previewValues.name === "string" && (
                        <p className="max-w-72 break-words text-muted-foreground">{item.match.previewValues.name}</p>
                      )}
                    </td>
                    <td className="max-w-60 break-words p-2">{item.match.candidateIds.join(", ") || "—"}</td>
                    <td className="w-px p-2">
                      <Select
                        value={item.action}
                        disabled={operationBusy}
                        onValueChange={(value) => duplicates.select(item.rowIndex, value)}
                      >
                        <SelectTrigger className="w-40" aria-label={t("settings.import.duplicateRowAction", { row: item.rowIndex + 1 })}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="review">{t("settings.import.duplicateReview")}</SelectItem>
                          <SelectItem value="skip">{t("settings.import.duplicateSkip", "Skip row")}</SelectItem>
                          <SelectItem value="import" disabled={reviewedProducts && existingProduct(item)}>
                            {t("settings.import.duplicateImport", "Import anyway")}
                          </SelectItem>
                          <SelectItem value="update" disabled>
                            {t("settings.import.duplicateUpdate", "Update existing")}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
      {previewNeedsCorrection ? (
        <p className="text-sm text-destructive">{correctionMessage}</p>
      ) : null}
      {previewErrorsCount > 0 && !preparedPreview && !previewNeedsCorrection ? (
        <label className="flex items-center gap-2 text-sm text-destructive">
          <input
            type="checkbox"
            checked={confirmImportWithErrors}
            onChange={(e) => setConfirmImportWithErrors(e.target.checked)}
          />
          {t(
            "settings.import.overridePreviewErrors",
            "Import anyway despite {{count}} validation error(s)",
            { count: previewErrorsCount },
          )}
        </label>
      ) : null}
    </div>
  )
}
