'use client';

import type { TFunction } from 'i18next';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { usePickingWorkflow } from '@lumiere/query-hooks/hooks/picking-workflow';
import { useStockQuantWorkflow } from '@lumiere/query-hooks/hooks/stock-quant-workflow';
import { useSerialBlockWorkflow } from '@lumiere/query-hooks/hooks/serial-block-workflow';
import {
  useCreateProduct,
  useUpdateProduct,
  useDeleteProduct,
  useCreateProductVariant,
  useCreateStockMove,
  useCreateStockPicking,
  useCreateInventoryAdjustment,
  useCreateStockLocation,
  useUpdateStockLocation,
  useCreateWarehouse,
  useUpdateWarehouse,
  useDeleteWarehouse,
  useDeleteStockLocation,
  useAssignUserToPicking,
  useReserveStockQuant,
  useUnreserveStockQuant,
  useCreateQualityCheck,
  useCreateQualityAlert,
  useAssignQualityAlert,
  useCancelQualityAlert,
  useCreateQualityPoint,
  useDeleteQualityPoint,
  useCreateQualityTeam,
  useDeleteQualityTeam,
  useCreateBarcodeRule,
  useUpdateBarcodeRule,
  useRecordBarcodeScan,
  useCreateAdjustmentReason,
  useCreateTraceabilityRecord,
  useCreateTraceabilityReport,
  useRunTraceabilityReport,
  useCreateReplenishmentRule,
  useCreatePickingWave,
  useCreateProductCategory,
  useUpdateProductCategory,
  useRenameProductCategory,
  useDeleteProductCategory,
  useCreateStockRoute,
  useUpdateStockRoute,
  useCreateStockRule,
  useUpdateStockRule,
  useCreateWarehouseTask,
  useOpenQualityAlert,
  useSolveQualityAlert,
  useCreateStockQuant,
  useUpdateStockQuantQuantity,
  useUpdateProductVariant,
  useUpdateProductInventoryData,
  useUpdateProductPricing,
  useCreateUomCategory,
  useCreateUom,
  useCreateUomConversion,
  useCreateWarehouse3dZone,
  useUpdateWarehouse3dZone,
  useDeleteWarehouse3dZone,
  useCreateProductSupplierInfo,
  useUpdateProductSupplierInfo,
  useCreateProductPackaging,
  useUpdateProductPackaging,
  useRestoreProductCategory,
  useUpsertWarehouseGeo,
  useImportUomCategoryCsv,
  useImportUomCsv,
  useImportProductCategoryCsv,
  useImportProductCsv,
  useImportProductVariantCsv,
  useImportWarehouseCsv,
  useImportStockLocationCsv,
  useImportStockQuantCsv,
  useImportLotCsv,
} from '@lumiere/query-hooks/hooks/inventory';
import type { InventoryWorkspace } from '../lib/inventory-client-helpers';

export interface UseInventoryMutationsOptions {
  workspace: InventoryWorkspace;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  t: TFunction;
}

export function useInventoryMutations({
  workspace,
  organizationId,
  orgId,
  operatingCompanyId,
  t,
}: UseInventoryMutationsOptions) {
  const csvImports = {
    importUomCategory: useImportUomCategoryCsv(orgId),
    importUom: useImportUomCsv(orgId),
    importProductCategory: useImportProductCategoryCsv(orgId),
    importProduct: useImportProductCsv(orgId),
    importProductVariant: useImportProductVariantCsv(orgId),
    importWarehouse: useImportWarehouseCsv(orgId, operatingCompanyId),
    importStockLocation: useImportStockLocationCsv(orgId, operatingCompanyId),
    importStockQuant: useImportStockQuantCsv(orgId, operatingCompanyId),
    importLot: useImportLotCsv(orgId, operatingCompanyId),
  };

  const renameCategory = useRenameProductCategory(orgId);
  const createProduct = useCreateProduct(orgId);
  const createStockMove = useCreateStockMove(orgId, operatingCompanyId);
  const createStockPicking = useCreateStockPicking(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createInventoryAdjustment = useCreateInventoryAdjustment(orgId);

  const createStockLocation = useCreateStockLocation(
    orgId,
    workspace === 'warehouse' ? operatingCompanyId : undefined,
  );
  const updateStockLocation = useUpdateStockLocation(orgId);
  const createWarehouse = useCreateWarehouse(orgId, operatingCompanyId);
  const updateWarehouse = useUpdateWarehouse(orgId, operatingCompanyId);
  const deleteWarehouse = useDeleteWarehouse(orgId, operatingCompanyId);
  const updateProduct = useUpdateProduct(orgId);
  const deleteProduct = useDeleteProduct(orgId);
  const createProductVariant = useCreateProductVariant(orgId);
  const deleteStockLocation = useDeleteStockLocation(orgId);

  const assignUserToPicking = useAssignUserToPicking(orgId, operatingCompanyId);
  const workflowSurface = useWorkflowSurface({ organizationId });
  const stockQuantWorkflow = useStockQuantWorkflow(
    orgId,
    operatingCompanyId,
    {
      navigate: workflowSurface.navigate,
      notify: workflowSurface.notify,
      record: workflowSurface.record,
    },
  );
  const pickingWorkflow = usePickingWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('inventory.transferActions.confirm'),
      assign: t('inventory.transferActions.assign'),
      validate: t('inventory.transferActions.validate'),
      // Partial delivery is a Sales fulfillment form; transfers only pack, validate in full or cancel.
      partialValidate: t('sales.fulfillment.actions.partialValidate'),
      pack: t('sales.fulfillment.actions.pack'),
      cancel: t('inventory.transferActions.cancel'),
    },
    {
      navigate: workflowSurface.navigate,
      notify: workflowSurface.notify,
      record: workflowSurface.record,
    },
  );

  const reserveQuant = useReserveStockQuant(orgId, operatingCompanyId);
  const unreserveQuant = useUnreserveStockQuant(orgId, operatingCompanyId);

  // Quality management hooks
  const createQualityCheck = useCreateQualityCheck(orgId, operatingCompanyId);
  const createQualityAlert = useCreateQualityAlert(orgId, operatingCompanyId);
  const assignQualityAlert = useAssignQualityAlert(orgId, operatingCompanyId);
  const cancelQualityAlert = useCancelQualityAlert(orgId, operatingCompanyId);
  const createQualityPoint = useCreateQualityPoint(orgId, operatingCompanyId);
  const deleteQualityPoint = useDeleteQualityPoint(orgId, operatingCompanyId);
  const createQualityTeam = useCreateQualityTeam(orgId, operatingCompanyId);
  const deleteQualityTeam = useDeleteQualityTeam(orgId, operatingCompanyId);

  // Barcode hooks
  const createBarcodeRule = useCreateBarcodeRule(orgId, operatingCompanyId);
  const updateBarcodeRule = useUpdateBarcodeRule(orgId, operatingCompanyId);
  const recordBarcodeScan = useRecordBarcodeScan(orgId, operatingCompanyId);
  const createAdjustmentReason = useCreateAdjustmentReason(orgId, operatingCompanyId);

  const blockSerial = useSerialBlockWorkflow(orgId, workflowSurface, operatingCompanyId);
  const createTraceabilityRecord = useCreateTraceabilityRecord(orgId, operatingCompanyId);
  const createTraceabilityReport = useCreateTraceabilityReport(orgId, operatingCompanyId);
  const runTraceabilityReport = useRunTraceabilityReport(orgId, operatingCompanyId);

  // Replenishment hooks
  const createReplenishmentRule = useCreateReplenishmentRule(orgId, operatingCompanyId);

  // Picking wave hooks
  const createPickingWave = useCreatePickingWave(orgId, operatingCompanyId);

  // Product category hooks
  const createProductCategory = useCreateProductCategory(orgId, operatingCompanyId);
  const updateProductCategory = useUpdateProductCategory(orgId, operatingCompanyId);
  const deleteProductCategory = useDeleteProductCategory(orgId, operatingCompanyId);

  // Stock routes and rules hooks
  const createStockRoute = useCreateStockRoute(orgId, operatingCompanyId);
  const updateStockRoute = useUpdateStockRoute(orgId, operatingCompanyId);
  const createStockRule = useCreateStockRule(orgId, operatingCompanyId);
  const updateStockRule = useUpdateStockRule(orgId, operatingCompanyId);

  // Warehouse task hooks
  const createWarehouseTask = useCreateWarehouseTask(orgId, operatingCompanyId);

  const openQualityAlert = useOpenQualityAlert(orgId, operatingCompanyId);
  const solveQualityAlert = useSolveQualityAlert(orgId, operatingCompanyId);

  const createStockQuant = useCreateStockQuant(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const updateStockQuantQuantity = useUpdateStockQuantQuantity(orgId, operatingCompanyId);

  const updateProductVariant = useUpdateProductVariant(orgId, operatingCompanyId);
  const updateProductInventoryData = useUpdateProductInventoryData(orgId, operatingCompanyId);
  const updateProductPricing = useUpdateProductPricing(orgId, operatingCompanyId);
  const createUomCategory = useCreateUomCategory(orgId, operatingCompanyId);
  const createUom = useCreateUom(orgId, operatingCompanyId);
  const createUomConversion = useCreateUomConversion(orgId, operatingCompanyId);
  const createWarehouse3dZone = useCreateWarehouse3dZone(orgId);
  const updateWarehouse3dZone = useUpdateWarehouse3dZone(orgId);
  const deleteWarehouse3dZone = useDeleteWarehouse3dZone(orgId);

  const createProductSupplierInfo = useCreateProductSupplierInfo(orgId);
  const updateProductSupplierInfo = useUpdateProductSupplierInfo(orgId);
  const createProductPackaging = useCreateProductPackaging(orgId);
  const updateProductPackaging = useUpdateProductPackaging(orgId);
  const restoreProductCategory = useRestoreProductCategory(orgId);
  const upsertWarehouseGeo = useUpsertWarehouseGeo(orgId);

  const isCoreMutationPending =
    [
      createProduct,
      createStockMove,
      createStockPicking,
      createInventoryAdjustment,
      createStockLocation,
      updateStockLocation,
      createWarehouse,
      updateWarehouse,
      deleteWarehouse,
      updateProduct,
      deleteProduct,
      createProductVariant,
      deleteStockLocation,
      assignUserToPicking,
      pickingWorkflow,
      reserveQuant,
      unreserveQuant,
      stockQuantWorkflow,
      createQualityCheck,
      createQualityAlert,
      assignQualityAlert,
      cancelQualityAlert,
      createQualityPoint,
      deleteQualityPoint,
      createQualityTeam,
      deleteQualityTeam,
      createBarcodeRule,
      updateBarcodeRule,
      recordBarcodeScan,
      createAdjustmentReason,
      blockSerial,
      createTraceabilityRecord,
      createTraceabilityReport,
      runTraceabilityReport,
      createReplenishmentRule,
      createPickingWave,
      createProductCategory,
      updateProductCategory,
      deleteProductCategory,
      createStockRoute,
      updateStockRoute,
      createStockRule,
      updateStockRule,
      createWarehouseTask,
      openQualityAlert,
      solveQualityAlert,
      createStockQuant,
      updateStockQuantQuantity,
      updateProductVariant,
      updateProductInventoryData,
      updateProductPricing,
      createUomCategory,
      createUom,
      createUomConversion,
      createWarehouse3dZone,
      updateWarehouse3dZone,
      deleteWarehouse3dZone,
      createProductSupplierInfo,
      updateProductSupplierInfo,
      createProductPackaging,
      updateProductPackaging,
      restoreProductCategory,
      upsertWarehouseGeo,
    ].some((h) => h.isPending) ||
    Object.values(csvImports).some((h) => h.isPending);

  return {
    csvImports,
    renameCategory,
    createProduct,
    createStockMove,
    createStockPicking,
    createInventoryAdjustment,
    createStockLocation,
    updateStockLocation,
    createWarehouse,
    updateWarehouse,
    deleteWarehouse,
    updateProduct,
    deleteProduct,
    createProductVariant,
    deleteStockLocation,
    assignUserToPicking,
    workflowSurface,
    stockQuantWorkflow,
    pickingWorkflow,
    reserveQuant,
    unreserveQuant,
    createQualityCheck,
    createQualityAlert,
    assignQualityAlert,
    cancelQualityAlert,
    createQualityPoint,
    deleteQualityPoint,
    createQualityTeam,
    deleteQualityTeam,
    createBarcodeRule,
    updateBarcodeRule,
    recordBarcodeScan,
    createAdjustmentReason,
    blockSerial,
    createTraceabilityRecord,
    createTraceabilityReport,
    runTraceabilityReport,
    createReplenishmentRule,
    createPickingWave,
    createProductCategory,
    updateProductCategory,
    deleteProductCategory,
    createStockRoute,
    updateStockRoute,
    createStockRule,
    updateStockRule,
    createWarehouseTask,
    openQualityAlert,
    solveQualityAlert,
    createStockQuant,
    updateStockQuantQuantity,
    updateProductVariant,
    updateProductInventoryData,
    updateProductPricing,
    createUomCategory,
    createUom,
    createUomConversion,
    createWarehouse3dZone,
    updateWarehouse3dZone,
    deleteWarehouse3dZone,
    createProductSupplierInfo,
    updateProductSupplierInfo,
    createProductPackaging,
    updateProductPackaging,
    restoreProductCategory,
    upsertWarehouseGeo,
    isCoreMutationPending,
  };
}

export type InventoryMutationsResult = ReturnType<typeof useInventoryMutations>;
