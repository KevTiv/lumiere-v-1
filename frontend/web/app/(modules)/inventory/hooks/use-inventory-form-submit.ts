'use client';

import type { TFunction } from 'i18next';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { optionalFormId, recordIdFromForm, requiredFormId } from '@lumiere/erp-shared/u64';
import type {
  CreateProductParams,
  CreateStockPickingParams,
  CreateInventoryAdjustmentParams,
  CreateStockLocationParams,
  CreateWarehouseParams,
  CreatePickingWaveParams,
  CreateProductCategoryParams,
  CreateBarcodeRuleParams,
  CreateAdjustmentReasonParams,
  CreateTraceabilityRecordParams,
  CreateStockTraceabilityReportParams,
  CreateStockQuantParams,
  CreateWarehouse3DZoneParams,
} from '@lumiere/stdb/types';
import {
  pickingWaveCreateParamsFromForm,
  toCreateBarcodeRuleParamsFromForm,
  toCreateAdjustmentReasonParamsFromForm,
  toCreateInventoryAdjustmentParamsFromForm,
  toCreateProductCategoryParamsFromForm,
  toCreateStockLocationParamsFromForm,
  toCreateStockPickingParamsFromForm,
  toCreateStockQuantParamsFromForm,
  toCreateStockTraceabilityReportParamsFromForm,
  toCreateTraceabilityRecordParamsFromForm,
  warehouse3dZoneParamsFromForm,
} from '@/lib/inventory-ext-params';
import {
  buildCreateWarehouseParamsFromTemplate,
  buildFirstWarehouseParams,
} from '@/lib/warehouse-create-params';
import { prepareProductCreate } from '../product-create';
import { INVENTORY_ACTION_TABS } from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from './use-inventory-queries';
import type { InventoryMutationsResult } from './use-inventory-mutations';

export interface UseInventoryFormSubmitOptions {
  t: TFunction;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  warehouseCreateReady: boolean;
  tabUsable: (tab: string | undefined) => boolean;
}

export function useInventoryFormSubmit({
  t,
  queries,
  mutations,
  warehouseCreateReady,
  tabUsable,
}: UseInventoryFormSubmitOptions) {
  const { products, pricelists, pricelistsRead, setup } = queries;
  const {
    createProduct,
    createStockPicking,
    createInventoryAdjustment,
    createStockLocation,
    createWarehouse,
    createQualityCheck,
    createQualityAlert,
    createReplenishmentRule,
    createPickingWave,
    createProductCategory,
    createBarcodeRule,
    createAdjustmentReason,
    createTraceabilityRecord,
    createTraceabilityReport,
    createStockQuant,
    createWarehouse3dZone,
  } = mutations;

  const requiredValuesError = () =>
    new Error(
      t('inventory.warehouseWorkspace.requiredValues', {
        defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
      }),
    );

  return async (_tabId: string, action: string, formData: EntityRow) => {
    const actionTab =
      INVENTORY_ACTION_TABS[action as keyof typeof INVENTORY_ACTION_TABS];
    if (!tabUsable(actionTab)) {
      throw new Error('Required data is unavailable. Refresh and try again.');
    }

    if (action === 'createProduct') {
      const productParams = prepareProductCreate(formData, pricelists, pricelistsRead.state, t);
      await createProduct.mutateAsync(productParams as unknown as CreateProductParams);
    } else if (action === 'createTransfer' || action === 'createStockPicking') {
      const stockPickingParams = toCreateStockPickingParamsFromForm(formData);
      if (!stockPickingParams) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      await createStockPicking.mutateAsync(
        stockPickingParams as unknown as CreateStockPickingParams,
      );
    } else if (
      action === 'createAdjustment' ||
      action === 'createInventoryAdjustment'
    ) {
      const productRaw = formData.productId;
      if (productRaw === '' || productRaw == null) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      const productRow = products.find(
        (p) => String(p.id) === String(productRaw),
      );
      const uomFromProduct = recordIdFromForm(productRow?.uomId ?? productRow?.uomPoId);
      if (uomFromProduct == null) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      const adjustmentParams = toCreateInventoryAdjustmentParamsFromForm(
        formData,
        uomFromProduct,
      );
      if (!adjustmentParams) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      await createInventoryAdjustment.mutateAsync(
        adjustmentParams as unknown as CreateInventoryAdjustmentParams,
      );
    } else if (action === 'createStockLocation') {
      const stockLocationParams = toCreateStockLocationParamsFromForm(formData);
      if (!stockLocationParams) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      await createStockLocation.mutateAsync(
        stockLocationParams as unknown as CreateStockLocationParams,
      );
    } else if (action === 'createWarehouse') {
      const setupError = () => new Error(t('inventory.warehouseWorkspace.setupRequired'));
      if (!warehouseCreateReady) throw setupError();
      const values = {
        name: String(formData.name ?? ''),
        code: String(formData.code ?? ''),
        active: formData.active == null ? true : Boolean(formData.active),
        sequence: Number(formData.sequence ?? 0),
      };
      if (setup.status === 'first-warehouse') {
        const location = setup.stockLocations?.find(
          (row) => String(row.id) === String(formData.lotStockId),
        );
        if (!location) throw setupError();
        await createWarehouse.mutateAsync(
          buildFirstWarehouseParams(location.id, values) as unknown as CreateWarehouseParams,
        );
      } else {
        const template = setup.templates.find(
          (row) => String(row.id) === String(formData.templateWarehouseId),
        );
        if (!template) throw setupError();
        await createWarehouse.mutateAsync(
          buildCreateWarehouseParamsFromTemplate(template, values) as unknown as CreateWarehouseParams,
        );
      }
    } else if (action === 'createQualityCheck') {
      const productRaw = formData.productId;
      if (productRaw === '' || productRaw == null) throw requiredValuesError();
      const qtyTested = Number(formData.qtyTested ?? 0);
      await createQualityCheck.mutateAsync({
        name: String(formData.name ?? 'Quality Check'),
        testType: String(formData.testType ?? 'measure'),
        productId: requiredFormId(productRaw),
        productVariantId: undefined,
        pickingId: undefined,
        moveLineId: undefined,
        controlPointId: optionalFormId(formData.pointId),
        lotId: optionalFormId(formData.lotId),
        teamId: optionalFormId(formData.teamId),
        userId: undefined,
        qtyTested: Number.isFinite(qtyTested) ? qtyTested : 0,
        toleranceMin: undefined,
        toleranceMax: undefined,
        normUnit: undefined,
        metadata: undefined,
      });
    } else if (action === 'createQualityAlert') {
      const name = String(formData.name ?? '').trim();
      const teamRaw = formData.teamId;
      if (!name || teamRaw === '' || teamRaw == null) throw requiredValuesError();
      const priorityKey = String(formData.priority ?? '2');
      const priorityByValue: Record<string, string> = {
        '0': 'normal',
        '1': 'low',
        '2': 'high',
        '3': 'critical',
      };
      await createQualityAlert.mutateAsync({
        teamId: requiredFormId(teamRaw),
        params: {
          title: name,
          priority: priorityByValue[priorityKey] ?? 'high',
          productId: optionalFormId(formData.productId),
          productVariantId: undefined,
          lotId: undefined,
          reasonId: undefined,
          workcenterId: undefined,
          description: formData.description
            ? String(formData.description)
            : undefined,
          metadata: undefined,
        },
      });
    } else if (action === 'createReplenishmentRule') {
      const productRaw = formData.productId;
      const locRaw = formData.locationId;
      const uomRaw = formData.uomId;
      if (
        productRaw === '' ||
        productRaw == null ||
        locRaw === '' ||
        locRaw == null ||
        uomRaw === '' ||
        uomRaw == null
      ) {
        throw new Error(
          t('inventory.warehouseWorkspace.requiredValues', {
            defaultValue: 'Complete the required fields using available records. Your entries have been retained.',
          }),
        );
      }
      const qtyMultipleRaw = Number(formData.qtyMultiple ?? 1);
      const leadDaysRaw = Math.floor(Number(formData.leadDays ?? 0));
      await createReplenishmentRule.mutateAsync({
        productId: requiredFormId(productRaw),
        locationId: requiredFormId(locRaw),
        warehouseId: optionalFormId(formData.warehouseId),
        uomId: requiredFormId(uomRaw),
        productMinQty: Number(formData.minQty ?? 0),
        productMaxQty: Number(formData.maxQty ?? 0),
        qtyMultiple: Number.isFinite(qtyMultipleRaw) ? qtyMultipleRaw : 1,
        leadDays: Number.isFinite(leadDaysRaw) ? leadDaysRaw : 0,
        routeId: optionalFormId(formData.routeId),
        trigger: String(formData.trigger ?? 'auto'),
        active: formData.active == null ? true : Boolean(formData.active),
      });
    } else if (action === 'createPickingWave') {
      const name = String(formData.name ?? '').trim();
      if (!name) throw requiredValuesError();
      await createPickingWave.mutateAsync(
        pickingWaveCreateParamsFromForm(formData) as unknown as CreatePickingWaveParams,
      );
    } else if (action === 'createProductCategory') {
      const productCategoryParams = toCreateProductCategoryParamsFromForm(formData);
      if (!productCategoryParams) throw requiredValuesError();
      await createProductCategory.mutateAsync(
        productCategoryParams as unknown as CreateProductCategoryParams,
      );
    } else if (action === 'createBarcodeRule') {
      const barcodeRuleParams = toCreateBarcodeRuleParamsFromForm(formData);
      if (!barcodeRuleParams) throw requiredValuesError();
      await createBarcodeRule.mutateAsync(
        barcodeRuleParams as unknown as CreateBarcodeRuleParams,
      );
    } else if (action === 'createAdjustmentReason') {
      const adjustmentReasonParams = toCreateAdjustmentReasonParamsFromForm(formData);
      if (!adjustmentReasonParams) throw requiredValuesError();
      await createAdjustmentReason.mutateAsync(
        adjustmentReasonParams as unknown as CreateAdjustmentReasonParams,
      );
    } else if (action === 'createTraceabilityRecord') {
      const traceRecordParams = toCreateTraceabilityRecordParamsFromForm(formData);
      if (!traceRecordParams) throw requiredValuesError();
      await createTraceabilityRecord.mutateAsync(
        traceRecordParams as unknown as CreateTraceabilityRecordParams,
      );
    } else if (action === 'createTraceabilityReport') {
      const traceReportParams = toCreateStockTraceabilityReportParamsFromForm(formData);
      if (!traceReportParams) throw requiredValuesError();
      await createTraceabilityReport.mutateAsync(
        traceReportParams as unknown as CreateStockTraceabilityReportParams,
      );
    } else if (action === 'createStockQuant') {
      const stockQuantParams = toCreateStockQuantParamsFromForm(formData);
      if (!stockQuantParams) {
        throw requiredValuesError();
      }
      await createStockQuant.mutateAsync(
        stockQuantParams as unknown as CreateStockQuantParams,
      );
    } else if (action === 'createWarehouse3dZone') {
      const wid = formData.warehouseId;
      const lid = formData.locationId;
      if (wid === '' || wid == null || lid === '' || lid == null) throw requiredValuesError();
      await createWarehouse3dZone.mutateAsync({
        warehouseId: BigInt(String(wid)),
        locationId: BigInt(String(lid)),
        params: warehouse3dZoneParamsFromForm(
          formData,
        ) as unknown as CreateWarehouse3DZoneParams,
      });
    }
  };
}
