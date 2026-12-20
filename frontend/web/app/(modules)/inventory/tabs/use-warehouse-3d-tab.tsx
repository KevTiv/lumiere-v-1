'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TFunction } from 'i18next';
import { Button, formText, recordOptions, type FormConfig, type useFormDialog } from '@lumiere/ui';
import { EmptyStateCard } from '@lumiere/ui/components/empty-state-card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lumiere/ui/components/select';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { getRowField, unwrapEntityValue } from '@lumiere/ui/lib/entity-row-values';
import type { EntityPermissionChecker } from '@lumiere/ui/lib/entity-view-types';
import { buildWarehouse3DView } from '@lumiere/erp-shared/warehouse-3d-from-api';
import { inventoryQuantity, scopedStockRows } from '@lumiere/erp-shared/replenishment-stock';
import { parseStrictU64, requiredFormId } from '@lumiere/erp-shared/u64';
import type { StockQuant } from '@lumiere/stdb/types';
import {
  InventoryViewLoading,
  WarehouseViewer,
} from '../lib/inventory-dynamic-panels';
import type { QuickActionFormState } from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';

export interface UseWarehouse3DTabOptions {
  t: TFunction;
  isMounted: boolean;
  catalogScope: string;
  activeTab: string;
  permissionsReady: boolean | undefined;
  checkPermission: EntityPermissionChecker;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  warehouse3dZoneFormConfig: FormConfig;
  warehouseSelection: { warehouseId: string; locationId?: string } | undefined;
  setWarehouseSelection: (selection: { warehouseId: string; locationId?: string } | undefined) => void;
  selectedWarehouse: InventoryQueriesResult['activeWarehouses'][number] | undefined;
  setMoveQuantRow: (row: StockQuant | null) => void;
  setMoveQuantError: (error: string | null) => void;
  setQuickActionForm: (state: QuickActionFormState | null) => void;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  cancelForm: ReturnType<typeof useFormDialog>['cancelForm'];
}

export function useWarehouse3DTab({
  t,
  isMounted,
  catalogScope,
  activeTab,
  permissionsReady,
  checkPermission,
  queries,
  mutations,
  warehouse3dZoneFormConfig,
  warehouseSelection,
  setWarehouseSelection,
  selectedWarehouse,
  setMoveQuantRow,
  setMoveQuantError,
  setQuickActionForm,
  askForm,
  cancelForm,
}: UseWarehouse3DTabOptions) {
  const {
    activeWarehouses,
    warehouseZonesRead,
    warehouseViewerState,
    locations,
    scopedQuants,
    products,
    categoryByProduct,
    stockQueue,
    lotsRead,
    lots,
    stockScope,
  } = queries;
  const { updateWarehouse3dZone, deleteWarehouse3dZone } = mutations;

  const [warehouseLotId, setWarehouseLotId] = useState<string | null>(null);
  useEffect(() => setWarehouseLotId(null), [catalogScope, selectedWarehouse?.id, activeTab]);

  const warehouseView = useMemo(() => {
    if (!selectedWarehouse) return undefined;
    const productLookup = new Map(
      products.map((product) => [
        String(product.id),
        {
          name: product.name,
          sku: product.defaultCode ?? '',
          category: categoryByProduct.get(String(product.id)),
        },
      ]),
    );
    return buildWarehouse3DView(
      BigInt(String(selectedWarehouse.id)),
      warehouseZonesRead.rows,
      locations,
      scopedQuants,
      productLookup,
      stockQueue.entries,
    );
  }, [
    selectedWarehouse,
    warehouseZonesRead.rows,
    locations,
    scopedQuants,
    products,
    categoryByProduct,
    stockQueue,
  ]);

  const zones = warehouseView?.zones ?? [];
  const warehouseLowStockLocationIds = useMemo(
    () => new Set(stockQueue.entries.map((entry) => entry.locationId)),
    [stockQueue.entries],
  );
  const canReadWarehouseLots =
    permissionsReady !== false && checkPermission('stock_production_lot', 'read').allowed;
  const warehouseLots = useMemo(
    () =>
      new Map(
        canReadWarehouseLots && lotsRead.state.status === 'ready'
          ? scopedStockRows(lots, stockScope).map((lot) => [String(lot.id), lot] as const)
          : [],
      ),
    [canReadWarehouseLots, lotsRead.state.status, lots, stockScope],
  );
  const warehouseLot = warehouseLotId === null ? undefined : warehouseLots.get(warehouseLotId);

  const getWarehouseLotAction = useCallback(
    (itemId: string) => {
      const quant = scopedQuants.find((row) => String(row.id) === itemId);
      const lotId = quant && parseStrictU64(unwrapEntityValue(getRowField(quant, 'lotId')));
      if (!lotId || !warehouseLots.has(String(lotId))) return undefined;
      return () => setWarehouseLotId(String(lotId));
    },
    [scopedQuants, warehouseLots],
  );

  const canMoveQuant =
    permissionsReady !== false && checkPermission('stock_quant', 'write').allowed;
  const canEditWarehouseZone =
    permissionsReady !== false && checkPermission('warehouse', 'write').allowed;
  const canDeleteWarehouseZone =
    permissionsReady !== false && checkPermission('warehouse', 'delete').allowed;

  const warehouse3DTab = useMemo(
    () => ({
      id: '3d-view',
      label: t('inventory.3dView'),
      type: 'custom' as const,
      customContent:
        !isMounted || warehouseViewerState.status === 'loading' ? (
          <InventoryViewLoading />
        ) : activeWarehouses.length === 0 ? (
          <EmptyStateCard
            compact
            title={t('inventory.warehouse3d.noWarehouses', {
              defaultValue: 'No active warehouses in this company.',
            })}
          />
        ) : (
          <div className="min-w-0 space-y-(--section-gap)">
            <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
              <label htmlFor="warehouse-3d-selection">
                {t('inventory.forms.newWarehouse3dZone.fields.warehouseId')}
              </label>
              <Select
                value={selectedWarehouse ? String(selectedWarehouse.id) : ''}
                onValueChange={(warehouseId) => {
                  setWarehouseSelection({ warehouseId });
                  setMoveQuantRow(null);
                  setQuickActionForm(null);
                  cancelForm();
                }}
              >
                <SelectTrigger id="warehouse-3d-selection">
                  <SelectValue
                    placeholder={t('inventory.warehouse3d.selectWarehouse', {
                      defaultValue: 'Select a warehouse',
                    })}
                  />
                </SelectTrigger>
                <SelectContent>
                  {activeWarehouses.map((warehouse) => (
                    <SelectItem key={String(warehouse.id)} value={String(warehouse.id)}>
                      {warehouse.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {warehouseView && (canEditWarehouseZone || canDeleteWarehouseZone) ? (
              <div className={workspaceStyles.actions}>
                {canEditWarehouseZone && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() =>
                      setQuickActionForm({
                        form: warehouse3dZoneFormConfig,
                        action: 'createWarehouse3dZone',
                      })
                    }
                  >
                    {t('inventory.z3dActions.addZone')}
                  </Button>
                )}
                {canEditWarehouseZone && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={zones.length === 0}
                    onClick={async () => {
                      const values = await askForm({
                        title: t('inventory.z3dActions.editZone'),
                        fields: [
                          {
                            id: 'zoneId',
                            name: 'zoneId',
                            label: t('inventory.byRecord.zone', { defaultValue: 'Zone' }),
                            type: 'select',
                            required: true,
                            options: recordOptions(zones, (zone) => zone.name || `#${zone.id}`),
                          },
                          {
                            id: 'color',
                            name: 'color',
                            label: t('inventory.byRecord.color', { defaultValue: 'Color (hex)' }),
                            type: 'text',
                            placeholder: '#3b82f6',
                          },
                        ],
                      });
                      if (!values) return;
                      const color = formText(values.color);
                      try {
                        await updateWarehouse3dZone.mutateAsync({
                          zoneId: requiredFormId(values.zoneId),
                          params: color ? { color } : {},
                        });
                      } catch (error) {
                        showWorkflowToast({
                          kind: 'error',
                          title: t('inventory.z3dActions.editZone'),
                          description:
                            error instanceof Error ? error.message : undefined,
                        });
                      }
                    }}
                  >
                    {t('inventory.z3dActions.editZone')}
                  </Button>
                )}
                {canDeleteWarehouseZone && (
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    disabled={zones.length === 0}
                    onClick={async () => {
                      const values = await askForm({
                        title: t('inventory.z3dActions.deleteZone'),
                        submitLabel: t('inventory.byRecord.deactivate', { defaultValue: 'Deactivate' }),
                        fields: [
                          {
                            id: 'zoneId',
                            name: 'zoneId',
                            label: t('inventory.byRecord.zone', { defaultValue: 'Zone' }),
                            type: 'select',
                            required: true,
                            options: recordOptions(zones, (zone) => zone.name || `#${zone.id}`),
                          },
                        ],
                      });
                      if (!values) return;
                      try {
                        await deleteWarehouse3dZone.mutateAsync(requiredFormId(values.zoneId));
                      } catch (error) {
                        showWorkflowToast({
                          kind: 'error',
                          title: t('inventory.z3dActions.deleteZone'),
                          description:
                            error instanceof Error ? error.message : undefined,
                        });
                      }
                    }}
                  >
                    {t('inventory.z3dActions.deleteZone')}
                  </Button>
                )}
              </div>
            ) : null}
            {warehouseView && stockQueue.incomplete > 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t('inventory.stockReadIncomplete', { defaultValue: 'Stock data incomplete' })}
              </p>
            ) : null}
            {warehouseView && warehouseView.zones.length > 0 ? (
              <div className="h-[60dvh] min-h-72 min-w-0">
                <WarehouseViewer
                  key={String(selectedWarehouse?.id)}
                  initialFloorLocationId={
                    warehouseSelection?.warehouseId === String(selectedWarehouse?.id)
                      ? warehouseSelection.locationId
                      : undefined
                  }
                  zones={warehouseView.zones}
                  slots={warehouseView.slots}
                  items={warehouseView.items}
                  warehouseName={selectedWarehouse?.name}
                  lowStockLocationIds={warehouseLowStockLocationIds}
                  getLotAction={getWarehouseLotAction}
                  onMoveItem={
                    canMoveQuant
                      ? (itemId) => {
                          const quant = scopedQuants.find((row) => String(row.id) === itemId);
                          if (!quant || (inventoryQuantity(quant.availableQuantity) ?? 0) <= 0) return;
                          setMoveQuantError(null);
                          setMoveQuantRow(quant);
                        }
                      : undefined
                  }
                />
              </div>
            ) : warehouseView ? (
              <EmptyStateCard
                compact
                title={t('inventory.warehouse3d.noZones', {
                  defaultValue: 'No 3D zones are set up for this warehouse.',
                })}
              />
            ) : null}
          </div>
        ),
    }),
    [
      activeWarehouses,
      selectedWarehouse,
      warehouseSelection,
      warehouseView,
      warehouseViewerState.status,
      zones,
      scopedQuants,
      stockQueue.incomplete,
      warehouseLowStockLocationIds,
      getWarehouseLotAction,
      canMoveQuant,
      canEditWarehouseZone,
      canDeleteWarehouseZone,
      t,
      isMounted,
      warehouse3dZoneFormConfig,
      updateWarehouse3dZone,
      deleteWarehouse3dZone,
      askForm,
      cancelForm,
      setWarehouseSelection,
      setMoveQuantRow,
      setMoveQuantError,
      setQuickActionForm,
    ],
  );

  return {
    warehouse3DTab,
    warehouseLot,
    setWarehouseLotId,
    canMoveQuant,
  };
}
