import type { TFunction } from "i18next"
import type { FormConfig } from "./form-types"
import {
  newProductForm,
  editProductForm,
  newProductVariantForm,
  newProductCategoryForm,
  newProductSupplierLineForm,
  newProductPackagingForm,
} from "./inventory-form-configs/products"
import {
  newStockLocationForm,
  newWarehouseForm,
  editWarehouseForm,
  newStockQuantForm,
  newWarehouse3dZoneForm,
} from "./inventory-form-configs/warehouse"
import {
  newTransferForm,
  newInventoryAdjustmentForm,
  newAdjustmentReasonForm,
  assignUserToPickingForm,
  newPickingWaveForm,
  newBarcodeRuleForm,
  newReplenishmentRuleForm,
} from "./inventory-form-configs/stock-operations"
import {
  newQualityCheckForm,
  newQualityAlertForm,
  assignQualityAlertForm,
  solveQualityAlertForm,
  newQualityPointForm,
  newQualityTeamForm,
} from "./inventory-form-configs/quality"
import {
  blockSerialForm,
  serialDetailForm,
  lotDetailForm,
  newTraceabilityRecordForm,
  newTraceabilityReportForm,
} from "./inventory-form-configs/traceability"

export * from "./inventory-form-configs/products"
export * from "./inventory-form-configs/warehouse"
export * from "./inventory-form-configs/stock-operations"
export * from "./inventory-form-configs/quality"
export * from "./inventory-form-configs/traceability"

export const inventoryFormConfigs = (t: TFunction): Record<string, FormConfig> => ({
  "new-product": newProductForm(t),
  "new-transfer": newTransferForm(t),
  "new-inventory-adjustment": newInventoryAdjustmentForm(t),
  "new-stock-location": newStockLocationForm(t),
  "new-warehouse": newWarehouseForm(t),
  "edit-warehouse": editWarehouseForm(t),
  "edit-product": editProductForm(t),
  "new-product-variant": newProductVariantForm(t),
  "assign-user-picking": assignUserToPickingForm(t),
  "new-quality-check": newQualityCheckForm(t),
  "new-quality-alert": newQualityAlertForm(t),
  "assign-quality-alert": assignQualityAlertForm(t),
  "solve-quality-alert": solveQualityAlertForm(t),
  "block-serial": blockSerialForm(t),
  "serial-detail": serialDetailForm(t),
  "lot-detail": lotDetailForm(t),
  "new-quality-point": newQualityPointForm(t),
  "new-quality-team": newQualityTeamForm(t),
  "new-barcode-rule": newBarcodeRuleForm(t),
  "new-replenishment-rule": newReplenishmentRuleForm(t),
  "new-picking-wave": newPickingWaveForm(t),
  "new-product-category": newProductCategoryForm(t),
  "new-stock-quant": newStockQuantForm(t),
  "new-warehouse-3d-zone": newWarehouse3dZoneForm(t),
  "new-product-supplier-line": newProductSupplierLineForm(t),
  "new-product-packaging": newProductPackagingForm(t),
  "new-adjustment-reason": newAdjustmentReasonForm(t),
  "new-traceability-record": newTraceabilityRecordForm(t),
  "new-traceability-report": newTraceabilityReportForm(t),
})
