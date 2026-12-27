'use client';

import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import {
  newProductForm,
  newTransferForm,
  newInventoryAdjustmentForm,
  newStockLocationForm,
  newWarehouseForm,
  editWarehouseForm,
  editProductForm,
  assignUserToPickingForm,
  buildPartialDeliveryForm,
  newQualityAlertForm,
  assignQualityAlertForm,
  newTraceabilityRecordForm,
  newTraceabilityReportForm,
  newStockQuantForm,
  newWarehouse3dZoneForm,
  newProductSupplierLineForm,
  newProductPackagingForm,
  mergeSelectOptionsForFields,
  csvImportForm,
  type FormConfig,
} from '@lumiere/ui';
import type { StockPicking, StockQuant } from '@lumiere/stdb/types';
import { recordOptions as linkedRecordOptions } from '@/lib/linked-options';
import { withDefaultsFromRow } from '@/lib/prefill-form-config';
import {
  productRowsToSelectOptions,
  stockLocationRowsToSelectOptions,
  warehouseRowsToSelectOptions,
} from '@/lib/form-lookup';
import { isStockMoveDestination } from '../stock-quant-move-model';
import type { InventoryCsvImportKind } from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from './use-inventory-queries';
import { useInventoryLookupOptions } from './use-inventory-lookup-options';

export interface UseInventoryFormConfigsOptions {
  t: TFunction;
  queries: InventoryQueriesResult;
  csvKind: InventoryCsvImportKind | null;
  editProductRow: EntityRow | null;
  editWarehouseRow: EntityRow | null;
  partialTransferPicking: StockPicking | null;
  moveQuantRow: StockQuant | null;
  selectedWarehouse: InventoryQueriesResult['activeWarehouses'][number] | undefined;
}

export function useInventoryFormConfigs({
  t,
  queries,
  csvKind,
  editProductRow,
  editWarehouseRow,
  partialTransferPicking,
  moveQuantRow,
  selectedWarehouse,
}: UseInventoryFormConfigsOptions) {
  const {
    products,
    transfers,
    warehouses,
    locations,
    stockMoves,
    contacts,
    setup,
  } = queries;

  const lookups = useInventoryLookupOptions(t, queries);
  const {
    pricelistFieldOptions,
    categoryFieldOptions,
    uomFieldOptions,
    uomPoFieldOptions,
    productSelectOptions,
    productTemplateSelectOptions,
    vendorSelectOptions,
    documentSelectOptions,
    serialSelectOptions,
    lotSelectOptions,
    stockMoveSelectOptions,
    transferFieldOptions,
    adjustmentFieldOptions,
    locationParentOptions,
    warehouseTemplateOptions,
    assignUserFieldOptions,
    qualityTeamOptions,
    qcLocationOptions,
    stockOnHandLocationOptions,
    productLabelById,
    supplierCurrencyOptions,
  } = lookups;

  const csvFormConfig = useMemo(() => {
    if (!csvKind) return null;
    const titleKey: Record<InventoryCsvImportKind, string> = {
      uomCategory: 'inventory.csvImport.uomCategoriesTitle',
      uom: 'inventory.csvImport.uomsTitle',
      productCategory: 'inventory.csvImport.productCategoriesTitle',
      product: 'inventory.csvImport.productsTitle',
      productVariant: 'inventory.csvImport.variantsTitle',
      warehouse: 'inventory.csvImport.warehousesTitle',
      stockLocation: 'inventory.csvImport.locationsTitle',
      stockQuant: 'inventory.csvImport.quantsTitle',
      lot: 'inventory.csvImport.lotsTitle',
    };
    return csvImportForm(t, t(titleKey[csvKind]));
  }, [csvKind, t]);

  const traceRecordFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newTraceabilityRecordForm(t), {
        productId: productSelectOptions,
        documentId: documentSelectOptions,
        uomId: uomFieldOptions,
        serialId: serialSelectOptions,
        lotId: lotSelectOptions,
        moveId: stockMoveSelectOptions,
        partnerId: vendorSelectOptions,
      }),
    [
      t,
      productSelectOptions,
      documentSelectOptions,
      uomFieldOptions,
      serialSelectOptions,
      lotSelectOptions,
      stockMoveSelectOptions,
      vendorSelectOptions,
    ],
  );

  const productFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProductForm(t), {
        pricelistId: pricelistFieldOptions,
        categId: categoryFieldOptions,
        uomId: uomFieldOptions,
        uomPoId: uomPoFieldOptions,
      }),
    [
      t,
      pricelistFieldOptions,
      categoryFieldOptions,
      uomFieldOptions,
      uomPoFieldOptions,
    ],
  );

  const transferFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newTransferForm(t), {
        pickingTypeId: transferFieldOptions.emptyPicking,
        locationId: transferFieldOptions.emptyLocs,
        locationDestId: transferFieldOptions.emptyLocs,
      }),
    [t, transferFieldOptions],
  );

  const traceabilityReportFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newTraceabilityReportForm(t), {
        productIds: productSelectOptions,
        lotIds: lotSelectOptions,
        serialIds: serialSelectOptions,
        locationIds: stockLocationRowsToSelectOptions(locations),
        warehouseIds: warehouseRowsToSelectOptions(warehouses),
        partnerIds: linkedRecordOptions(
          contacts,
          (contact) => contact.displayName ?? contact.name,
        ),
        pickingTypeIds: transferFieldOptions.picking,
      }),
    [
      t,
      productSelectOptions,
      lotSelectOptions,
      serialSelectOptions,
      locations,
      warehouses,
      contacts,
      transferFieldOptions,
    ],
  );

  const adjustmentFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newInventoryAdjustmentForm(t), {
        productId: adjustmentFieldOptions.product,
        locationId: adjustmentFieldOptions.location,
      }),
    [t, adjustmentFieldOptions],
  );

  const stockLocationFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newStockLocationForm(t), {
        parentLocationId: locationParentOptions,
      }),
    [t, locationParentOptions],
  );

  const warehouseFormConfig = useMemo(() => {
    const form = mergeSelectOptionsForFields(newWarehouseForm(t), {
      templateWarehouseId: warehouseTemplateOptions,
    });
    if (setup.status !== 'first-warehouse') return form;
    return {
      ...form,
      description: t('inventory.warehouseSetup.first-warehouse'),
      sections: form.sections.map((section) => ({
        ...section,
        fields: section.fields.map((field) => {
          if (field.type === 'checkbox' && field.name === 'active') return { ...field, defaultValue: true };
          if (field.type !== 'select' || field.name !== 'templateWarehouseId') return field;
          return {
            ...field,
            id: 'lotStockId',
            name: 'lotStockId',
            label: t('inventory.warehouseSetup.stockLocation'),
            options: (setup.stockLocations ?? []).map((row) => ({
              value: String(row.id),
              label: String(row.name ?? row.id),
            })),
          };
        }),
      })),
    };
  }, [setup.status, setup.stockLocations, t, warehouseTemplateOptions]);

  const assignUserFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(assignUserToPickingForm(t), {
        userIdentity: assignUserFieldOptions,
      }),
    [t, assignUserFieldOptions],
  );

  const assignQualityAlertFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(assignQualityAlertForm(t), {
        userIdentity: assignUserFieldOptions,
      }),
    [t, assignUserFieldOptions],
  );

  const qualityAlertCreateFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newQualityAlertForm(t), {
        productId: productRowsToSelectOptions(products),
        teamId: qualityTeamOptions,
        pickingId: transfers.map((tr) => ({
          value: String(tr.id ?? ''),
          label: String(tr.name ?? tr.origin ?? tr.id ?? ''),
        })),
      }),
    [t, products, qualityTeamOptions, transfers],
  );

  const editProductModalConfig = useMemo(() => {
    if (!editProductRow) return editProductForm(t);
    return withDefaultsFromRow(editProductForm(t), editProductRow);
  }, [t, editProductRow]);

  const editWarehouseModalConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(editWarehouseForm(t), {
      whQcStockLocId: qcLocationOptions,
    });
    if (!editWarehouseRow) return base;
    return withDefaultsFromRow(base, editWarehouseRow);
  }, [t, editWarehouseRow, qcLocationOptions]);

  const stockQuantFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newStockQuantForm(t), {
        productId: productRowsToSelectOptions(products),
        locationId: stockOnHandLocationOptions,
      }),
    [t, products, stockOnHandLocationOptions],
  );

  const assignedMovesForPartialTransfer = useMemo(() => {
    if (!partialTransferPicking) return [];
    const pickingId = String(partialTransferPicking.id ?? '');
    return stockMoves.filter(
      (move) =>
        String(move.pickingId ?? '') === pickingId &&
        move.state.toLowerCase() === 'assigned',
    );
  }, [partialTransferPicking, stockMoves]);

  const partialTransferFormConfig = useMemo(() => {
    if (!partialTransferPicking) return null;
    const pickingName = String(
      partialTransferPicking.name ??
        partialTransferPicking.origin ??
        partialTransferPicking.id ??
        '',
    );
    return buildPartialDeliveryForm(
      t,
      pickingName,
      assignedMovesForPartialTransfer.map((move) => {
        const moveId = String(move.id ?? '');
        const productId = String(move.productId);
        return {
          moveId,
          productLabel: productLabelById.get(productId) ?? `Product ${productId}`,
          orderedQty: move.productUomQty,
        };
      }),
    );
  }, [partialTransferPicking, assignedMovesForPartialTransfer, productLabelById, t]);

  const moveQuantFormConfig = useMemo((): FormConfig | null => {
    if (!moveQuantRow) return null;
    const targetOptions = locations
      .filter((location) => isStockMoveDestination(location, moveQuantRow.locationId))
      .map((location) => ({
        value: String(location.id),
        label: String(location.completeName ?? location.name ?? location.id),
      }));
    const available = Number(moveQuantRow.availableQuantity ?? moveQuantRow.quantity ?? 0);
    return {
      id: 'move-stock-quant',
      title: t('inventory.forms.newTransfer.title'),
      description: t('inventory.forms.newTransfer.description'),
      submitLabel: t('common.save'),
      cancelLabel: t('common.cancel'),
      sections: [
        {
          id: 'move-stock-quant',
          fields: [
            {
              id: 'targetLocationId',
              name: 'targetLocationId',
              type: 'select',
              label: t('inventory.forms.newTransfer.fields.locationDestId'),
              required: true,
              width: 'full',
              options:
                targetOptions.length > 0
                  ? targetOptions
                  : [
                      {
                        value: '',
                        label: t('inventory.forms.newTransfer.fields.noLocations', {
                          defaultValue: 'No locations yet — create a location first',
                        }),
                        disabled: true,
                      },
                    ],
            },
            {
              id: 'quantity',
              name: 'quantity',
              type: 'number',
              label: t('inventory.stockOnHand.columns.availableQuantity'),
              required: true,
              width: '1/2',
              max: available,
            },
          ],
        },
      ],
    };
  }, [moveQuantRow, locations, t]);

  const warehouse3dZoneFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newWarehouse3dZoneForm(t), {
        warehouseId: selectedWarehouse
          ? [{ value: String(selectedWarehouse.id), label: String(selectedWarehouse.name ?? selectedWarehouse.id) }]
          : [],
        locationId: stockOnHandLocationOptions,
      }),
    [t, selectedWarehouse, stockOnHandLocationOptions],
  );

  const productSupplierLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProductSupplierLineForm(t), {
        productTmplId: productTemplateSelectOptions,
        partnerId: vendorSelectOptions,
        currencyId: supplierCurrencyOptions,
      }),
    [t, productTemplateSelectOptions, vendorSelectOptions, supplierCurrencyOptions],
  );

  const productPackagingFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProductPackagingForm(t), {
        uomId: uomFieldOptions,
      }),
    [t, uomFieldOptions],
  );

  return {
    ...lookups,
    csvFormConfig,
    traceRecordFormConfig,
    productFormConfig,
    transferFormConfig,
    traceabilityReportFormConfig,
    adjustmentFormConfig,
    stockLocationFormConfig,
    warehouseFormConfig,
    assignUserFormConfig,
    assignQualityAlertFormConfig,
    qualityAlertCreateFormConfig,
    editProductModalConfig,
    editWarehouseModalConfig,
    stockQuantFormConfig,
    assignedMovesForPartialTransfer,
    partialTransferFormConfig,
    moveQuantFormConfig,
    warehouse3dZoneFormConfig,
    productSupplierLineFormConfig,
    productPackagingFormConfig,
  };
}

export type InventoryFormConfigsResult = ReturnType<typeof useInventoryFormConfigs>;
