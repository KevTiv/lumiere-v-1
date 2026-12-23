import { parseRecordId } from "@lumiere/erp-shared/u64"
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff"
import type { EntityPermissionChecker } from "@lumiere/ui/lib/entity-view-types"
import type { FormValues } from "@lumiere/ui/lib/form-types"
import type { TFunction } from "i18next"

interface BomRow {
  id?: unknown
  organizationId?: unknown
  companyId?: unknown
  productId?: unknown
  productUomId?: unknown
  productQty?: unknown
}

export interface BomPreviewSource {
  organizationId: bigint
  companyId: bigint
  boms: readonly BomRow[]
  verifiedBoms: readonly BomRow[]
  locale: string
}

export function canPreviewBomQuantity(ready: boolean | undefined, check: EntityPermissionChecker) {
  return ready === true && check("mrp_bom", "read").allowed && check("mrp_bom", "write").allowed
}

/** The row selected when opening the form must still match both the list and the complete company read. */
export function bomQuantityPreview(t: TFunction, source: BomPreviewSource, selection: BomRow, values: FormValues) {
  if (values.bomAction !== "update_qty") return null
  const id = parseRecordId(selection.id)
  const product = parseRecordId(selection.productId)
  const unit = parseRecordId(selection.productUomId)
  if (!id || !product || !unit || parseRecordId(values.bomRecordId) !== id) return null
  const before = selection.productQty
  const raw = values.bomProductQty
  const after = typeof raw === "string" && raw.trim() ? Number(raw) : raw
  if (typeof before !== "number" || !Number.isFinite(before) || before <= 0 ||
      typeof after !== "number" || !Number.isFinite(after) || after <= 0 || before === after) return null

  const matches = (row: BomRow) =>
    parseRecordId(row.organizationId) === source.organizationId && parseRecordId(row.companyId) === source.companyId &&
    parseRecordId(row.productId) === product && parseRecordId(row.productUomId) === unit && row.productQty === before
  if (!matches(selection)) return null
  for (const rows of [source.boms, source.verifiedBoms]) {
    const found = rows.filter((row) => parseRecordId(row.id) === id)
    if (found.length !== 1 || !found[0] || !matches(found[0])) return null
  }
  const format = new Intl.NumberFormat(source.locale, { maximumSignificantDigits: 17 })
  const bom = t("manufacturing.rowActions.form.bomDescription", { id: String(id) })
  return (
    <HistoryFieldDiff
      beforeLabel={t("recordChanges.before")}
      afterLabel={t("common.formPreview.label")}
      fields={[{
        id: "productQty",
        label: `${t("manufacturing.rowActions.outputQuantity")} · ${bom} · ${t("manufacturing.bomLines.columns.productUomId")} #${unit}`,
        before: { kind: "value", value: format.format(before) },
        after: { kind: "value", value: format.format(after) },
      }]}
    />
  )
}
