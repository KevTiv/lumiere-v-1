import type { TFunction } from 'i18next';
import {
  CheckCircle2,
  ClipboardList,
  ListChecks,
  Package,
  Pencil,
  Play,
  Plus,
  Route,
  Trash2,
  UserCircle2,
  UserPlus,
  XCircle,
} from 'lucide-react';
import {
  formNumber,
  formText,
  pickingRowActions,
  runRecordActionForRows,
  type EntityTableConfig,
  type ModuleConfig,
  type useFormDialog,
} from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { StockPicking } from '@lumiere/stdb/types';
import { savedImportIntakeHref } from '@/lib/saved-import-intake-navigation';
import { rowState, type ScalarId } from '../inventory-tab-actions';
import { buildTransferLineMoveParams } from '../transfer-move-lines';
import {
  runPickingWorkflowActionForRows,
  type InventoryCsvImportKind,
} from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';
import type { InventoryFormConfigsResult } from '../hooks/use-inventory-form-configs';

type ModuleTab = ModuleConfig['tabs'][number];

export interface WarehouseAndStockTabDeps {
  t: TFunction;
  canStartSavedImport: boolean;
  pushRoute: (href: string) => void;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  stockSelection: ((value: unknown) => void) | undefined;
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  formConfigs: InventoryFormConfigsResult;
  setCsvKind: (kind: InventoryCsvImportKind | null) => void;
  setPartialTransferError: (error: string | null) => void;
  setPartialTransferPicking: (picking: StockPicking | null) => void;
  setAssignPickingId: (id: ScalarId | null) => void;
  setEditWarehouseRow: (row: EntityRow | null) => void;
  setWizardCycleCountId: (id: ScalarId | '') => void;
  setActiveTab: (tab: string) => void;
}

export function configureWarehouseAndStockTab(
  tab: ModuleTab,
  v: EntityTableConfig,
  importMenu: { id: string; label: string },
  deps: WarehouseAndStockTabDeps,
): ModuleTab | null {
  const {
    t,
    canStartSavedImport,
    pushRoute,
    askForm,
    stockSelection,
    queries,
    mutations,
    formConfigs,
    setCsvKind,
    setPartialTransferError,
    setPartialTransferPicking,
    setAssignPickingId,
    setEditWarehouseRow,
    setWizardCycleCountId,
    setActiveTab,
  } = deps;
  const { transfers, products, stockScope } = queries;
  const {
    createStockMove,
    pickingWorkflow,
    deleteWarehouse,
    upsertWarehouseGeo,
    reserveQuant,
    unreserveQuant,
    updateStockQuantQuantity,
    updateStockLocation,
    deleteStockLocation,
    runTraceabilityReport,
  } = mutations;
  const {
    transferFormConfig,
    productSelectOptions,
    uomFieldOptions,
    warehouseFormConfig,
    stockQuantFormConfig,
    stockLocationFormConfig,
    traceRecordFormConfig,
    traceabilityReportFormConfig,
  } = formConfigs;

  if (tab.id === 'transfers') {
    return {
      ...tab,
      createForm: transferFormConfig,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          actions: [
            {
              id: 'add-transfer-product',
              label: t('inventory.transferActions.addProduct', { defaultValue: 'Add product' }),
              icon: Plus,
              requiresSelection: true,
              selection: 'single' as const,
              permission: { resource: 'stock_move', action: 'create' as const },
              isApplicable: (rows) =>
                rows.length === 1 && rowState(rows[0]!, 'state') === 'draft',
              successMessage: t('inventory.transferActions.addProductSuccess', {
                defaultValue: 'Product added to transfer',
              }),
              onClick: async (rows) => {
                const row = rows[0] as EntityRow | undefined;
                if (!row) return;
                const values = await askForm({
                  title: t('inventory.forms.addTransferLine.title', {
                    defaultValue: 'Add product to transfer',
                  }),
                  fields: [
                    {
                      id: 'productId',
                      name: 'productId',
                      label: t('inventory.forms.addTransferLine.fields.productId', {
                        defaultValue: 'Product',
                      }),
                      type: 'select',
                      required: true,
                      options: productSelectOptions,
                    },
                    {
                      id: 'quantity',
                      name: 'quantity',
                      label: t('inventory.forms.addTransferLine.fields.quantity', {
                        defaultValue: 'Quantity',
                      }),
                      type: 'number',
                      required: true,
                      defaultValue: 1,
                      min: 0.0001,
                      width: '1/2',
                    },
                    {
                      id: 'productUom',
                      name: 'productUom',
                      label: t('inventory.forms.addTransferLine.fields.productUom', {
                        defaultValue: 'Unit of measure',
                      }),
                      type: 'select',
                      required: false,
                      width: '1/2',
                      options: [
                        {
                          value: '',
                          label: t('inventory.forms.addTransferLine.fields.productUomPlaceholder', {
                            defaultValue: 'Use product default unit',
                          }),
                        },
                        ...uomFieldOptions.filter((option) => option.value !== ''),
                      ],
                    },
                  ],
                });
                if (!values) return;
                const params = buildTransferLineMoveParams({
                  companyId: stockScope.companyId,
                  transfer: row,
                  productId: values.productId,
                  quantity: values.quantity,
                  productUom: values.productUom,
                  products: products as unknown as EntityRow[],
                });
                await createStockMove.mutateAsync(params);
              },
            },
            ...pickingRowActions(
              t,
              {
                // Every selected transfer qualifies (the toolbar requires it), so each one is run.
                confirm: (rows) =>
                  runPickingWorkflowActionForRows(pickingWorkflow.confirm, rows),
                assign: (rows) =>
                  runPickingWorkflowActionForRows(pickingWorkflow.assign, rows),
                'partial-validate': (rows) => {
                  const selectedId = rows[0]?.id;
                  const picking = transfers.find(
                    (row) => String(row.id) === String(selectedId),
                  );
                  if (!picking) return;
                  setPartialTransferError(null);
                  setPartialTransferPicking(picking);
                },
                'assign-user': (rows) => {
                  const id = rows[0]?.id as ScalarId | undefined;
                  if (id != null) setAssignPickingId(id);
                },
                pack: (rows) => runRecordActionForRows(pickingWorkflow.pack, rows),
                validate: (rows) =>
                  runPickingWorkflowActionForRows(pickingWorkflow.validate, rows),
                cancel: (rows) => runRecordActionForRows(pickingWorkflow.cancel, rows),
              },
              {
                confirm: CheckCircle2,
                assign: UserCircle2,
                'assign-user': UserPlus,
                pack: Package,
                validate: ListChecks,
                cancel: XCircle,
              },
            ),
          ],
        },
      },
    };
  }

  if (tab.id === 'warehouses') {
    return {
      ...tab,
      createForm: warehouseFormConfig,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          actions: [
            {
              id: 'csv-warehouse',
              label: t('inventory.csvImport.toolbarWarehouses'),
              onClick: () => setCsvKind('warehouse'),
            },
            {
              id: 'edit-warehouse',
              label: t('common.edit'),
              icon: Pencil,
              requiresSelection: true,
              onClick: (rows) => {
                const row = rows[0] as EntityRow | undefined;
                if (row) setEditWarehouseRow(row);
              },
            },
            {
              id: 'delete-warehouse',
              label: t('common.delete'),
              icon: Trash2,
              variant: 'destructive',
              requiresSelection: true,
              successMessage: t('common.actionCompleted', { action: t('common.delete') }),
              confirm: {
                title: t('common.delete'),
                description: t('inventory.warehouseActions.confirmDelete'),
                confirmLabel: t('common.confirm'),
                cancelLabel: t('common.cancel'),
              },
              onClick: async (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id == null) return;
                await deleteWarehouse.mutateAsync(id);
              },
            },
            {
              id: 'warehouse-geo',
              label: t('inventory.warehouseActions.setGeo'),
              icon: Route,
              requiresSelection: true,
              onClick: async (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id == null) return;
                const values = await askForm({
                  title: t('inventory.warehouseActions.setGeo'),
                  fields: [
                    {
                      id: 'latitude',
                      name: 'latitude',
                      label: t('inventory.warehouseActions.geoLatPrompt'),
                      type: 'number',
                      required: true,
                      min: -90,
                      max: 90,
                      width: '1/2',
                    },
                    {
                      id: 'longitude',
                      name: 'longitude',
                      label: t('inventory.warehouseActions.geoLngPrompt'),
                      type: 'number',
                      required: true,
                      min: -180,
                      max: 180,
                      width: '1/2',
                    },
                    {
                      id: 'address',
                      name: 'address',
                      label: t('inventory.warehouseActions.geoAddressPrompt'),
                      type: 'text',
                    },
                  ],
                });
                if (!values) return;
                const latitude = formNumber(values.latitude);
                const longitude = formNumber(values.longitude);
                if (latitude == null || longitude == null) return;
                await upsertWarehouseGeo.mutateAsync({
                  warehouseId: id,
                  latitude,
                  longitude,
                  address: formText(values.address) ?? null,
                });
              },
            },
          ],
        },
      },
    };
  }

  if (tab.id === 'stock') {
    return {
      ...tab,
      createForm: stockQuantFormConfig,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          onSingleSelectionChange: stockSelection,
          actions: [
            // Keep the stock tab's own actions (move-stock-quant).
            ...(v.actions ?? []),
            {
              id: 'csv-stock-quant',
              label: t('inventory.csvImport.toolbarQuants'),
              onClick: () => setCsvKind('stockQuant'),
            },
            {
              id: 'reserve-qty',
              label: t('inventory.stockActions.reserve'),
              icon: CheckCircle2,
              requiresSelection: true,
              onClick: async (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id != null) {
                  await reserveQuant.mutateAsync({
                    quantId: id,
                    reserveQty: 1,
                  });
                }
              },
            },
            {
              id: 'unreserve-qty',
              label: t('inventory.stockActions.unreserve'),
              icon: XCircle,
              requiresSelection: true,
              onClick: async (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id != null) {
                  await unreserveQuant.mutateAsync({
                    quantId: id,
                    unreserveQty: 1,
                  });
                }
              },
            },
            {
              id: 'set-quant-qty',
              label: t('inventory.stockActions.setQuantity'),
              icon: Pencil,
              requiresSelection: true,
              onClick: async (rows) => {
                const row = rows[0] as EntityRow | undefined;
                const id = row?.id as ScalarId | undefined;
                if (id == null) return;
                const values = await askForm({
                  title: t('inventory.stockActions.setQuantity'),
                  fields: [
                    {
                      id: 'quantity',
                      name: 'quantity',
                      label: t('inventory.stockActions.quantityPrompt'),
                      type: 'number',
                      required: true,
                      defaultValue: formNumber(row?.quantity) ?? 0,
                    },
                  ],
                });
                if (!values) return;
                const qty = formNumber(values.quantity);
                if (qty == null) return;
                await updateStockQuantQuantity.mutateAsync({
                  quantId: id,
                  quantity: qty,
                });
              },
            },
          ],
        },
      },
    };
  }

  if (tab.id === 'locations') {
    return {
      ...tab,
      createForm: stockLocationFormConfig,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          actions: [
            ...(canStartSavedImport
              ? [
                  {
                    id: 'saved-import-locations',
                    toolbarGroup: importMenu,
                    label: t('settings.importTask.start'),
                    onClick: () => pushRoute(savedImportIntakeHref('stock_location')),
                  },
                ]
              : []),
            {
              id: 'csv-stock-location',
              toolbarGroup: importMenu,
              label: t('inventory.csvImport.toolbarLocations'),
              onClick: () => setCsvKind('stockLocation'),
            },
            {
              id: 'edit-location',
              label: t('common.edit'),
              icon: Pencil,
              requiresSelection: true,
              onClick: async (rows) => {
                const row = rows[0] as EntityRow | undefined;
                const locationId = row?.id as ScalarId | undefined;
                if (locationId == null) return;
                const values = await askForm({
                  title: t('common.edit'),
                  fields: [
                    {
                      id: 'name',
                      name: 'name',
                      label: t('inventory.locationActions.namePrompt'),
                      type: 'text',
                      defaultValue: String(row?.name ?? ''),
                    },
                    {
                      id: 'barcode',
                      name: 'barcode',
                      label: t('inventory.locationActions.barcodePrompt'),
                      type: 'text',
                      defaultValue: String(row?.barcode ?? ''),
                    },
                  ],
                });
                if (!values) return;
                const name = formText(values.name);
                const barcode = formText(values.barcode);
                if (name == null && barcode == null) return;
                await updateStockLocation.mutateAsync({
                  locationId,
                  params: { name, barcode },
                });
              },
            },
            {
              id: 'delete-location',
              label: t('common.delete'),
              variant: 'destructive',
              requiresSelection: true,
              successMessage: t('common.actionCompleted', { action: t('common.delete') }),
              onClick: async (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id != null) await deleteStockLocation.mutateAsync(id);
              },
            },
          ],
        },
      },
    };
  }

  if (tab.id === 'cycle-counts') {
    return {
      ...tab,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          actions: [
            {
              id: 'open-cycle-wizard',
              label: t('inventory.cycleCountWizard.openWizard'),
              icon: ClipboardList,
              requiresSelection: true,
              onClick: (rows) => {
                const id = rows[0]?.id as ScalarId | undefined;
                if (id != null) {
                  setWizardCycleCountId(id);
                  setActiveTab('cycle-wizard');
                }
              },
            },
          ],
        },
      },
    };
  }

  if (tab.id === 'traceability-records') {
    return {
      ...tab,
      createForm: traceRecordFormConfig,
    };
  }

  if (tab.id === 'traceability-reports') {
    return {
      ...tab,
      createForm: traceabilityReportFormConfig,
      entityConfig: {
        ...tab.entityConfig!,
        view: {
          ...v,
          actions: [
            {
              id: 'run-traceability-report',
              label: t('inventory.traceabilityReports.actions.runSelected'),
              icon: Play,
              requiresSelection: true,
              isApplicable: (rows) =>
                rows.every((row) => ['draft'].includes(rowState(row, 'state'))),
              successMessage: t('common.actionCompleted', {
                action: t('inventory.traceabilityReports.actions.runSelected'),
              }),
              onClick: async (rows) => {
                const row = rows[0] as EntityRow | undefined;
                const id = row?.id as ScalarId | undefined;
                if (id == null || String(row?.state ?? '') !== 'draft') return;
                await runTraceabilityReport.mutateAsync(id);
              },
            },
          ],
        },
      },
    };
  }

  return null;
}
