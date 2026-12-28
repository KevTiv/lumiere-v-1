'use client';

import { useMemo, type MutableRefObject } from 'react';
import type { TFunction } from 'i18next';
import {
  type EntityTableConfig,
  type ModuleConfig,
  type TimeRangeValue,
  type useFormDialog,
} from '@lumiere/ui';
import { withDashboardSections } from '@lumiere/ui/lib/dashboard-sections';
import type { EntityPermissionChecker, EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { StockPicking } from '@lumiere/stdb/types';
import { moduleBackfillTabs } from '@/lib/module-backfill-navigation';
import type { useOpenErpAiChat } from '@/lib/erp-ai-context';
import { ModuleBackfillRecords } from '../../../../components/module-backfill-records';
import { AiLowStockPanel } from '../ai-low-stock-panel';
import { InventoryOpsPanel } from '../inventory-ops-panel';
import { useStockMoveTabActions } from '../stock-move-tab-actions';
import { useInventoryCountTabActions } from '../inventory-count-tab-actions';
import { useProductionLotTabActions } from '../production-lot-tab-actions';
import { useProductionSerialTabActions } from '../production-serial-tab-actions';
import { useQualityCheckTabActions } from '../quality-check-tab-actions';
import { useReplenishmentTabActions } from '../replenishment-tab-actions';
import { usePickingWaveTabActions } from '../picking-wave-tab-actions';
import { useStockPackageTabActions } from '../stock-package-tab-actions';
import { useStockRoutingTabActions } from '../stock-routing-tab-actions';
import { useBarcodeTabActions } from '../barcode-tab-actions';
import { useWarehouseTaskTabActions } from '../warehouse-task-tab-actions';
import { useWarehouseOperationsSections } from '../warehouse-operations';
import { productCatalogWorkspace, productCategoryColumns } from '../product-catalog';
import { withWarehouseSetup } from '../warehouse-setup';
import { withInventoryPermissions } from '../inventory-permissions';
import { inventoryOperationalTable, warehouseWorkspace } from '../warehouse-workspace';
import type { ScalarId } from '../inventory-tab-actions';
import type { transferRecordHref } from '../transfer-record';
import {
  INVENTORY_OPERATIONAL_LISTS,
  type InventoryCsvImportKind,
  type InventoryWorkspace,
  type QuickActionFormState,
} from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryMutationsResult } from '../hooks/use-inventory-mutations';
import type { InventoryFormConfigsResult } from '../hooks/use-inventory-form-configs';
import type { InventoryRecordSheetsResult } from '../hooks/use-inventory-record-sheets';
import { buildLiveDashboardSections } from './build-live-dashboard-sections';
import {
  configureProductCategoriesTab,
  configureProductsTab,
} from './build-products-and-catalog-tabs';
import { configureWarehouseAndStockTab } from './build-warehouse-and-stock-tabs';

type ModuleTab = ModuleConfig['tabs'][number];

export interface UseInventoryModuleConfigOptions {
  t: TFunction;
  language: string | undefined;
  workspace: InventoryWorkspace;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  moduleConfig: ModuleConfig;
  dashboardTimeRange: TimeRangeValue;
  canReadBackfill: boolean;
  canStartSavedImport: boolean;
  warehouseCreateReady: boolean;
  permissionsReady: boolean | undefined;
  checkPermission: EntityPermissionChecker;
  pushRoute: (href: string) => void;
  onAdjustmentSelection?: EntityTableConfig['onSingleSelectionChange'];
  openCatalogReview: (rows: EntityRow[]) => void;
  openOfflineCategoryReader: () => void;
  openTransferHref: (transfer: Parameters<typeof transferRecordHref>[0]) => string | undefined;
  openErpAiChat: ReturnType<typeof useOpenErpAiChat>;
  askForm: ReturnType<typeof useFormDialog>['askForm'];
  queries: InventoryQueriesResult;
  mutations: InventoryMutationsResult;
  formConfigs: InventoryFormConfigsResult;
  recordSheets: InventoryRecordSheetsResult;
  cycleCountWizardTab: ModuleTab;
  locationHierarchyTab: ModuleTab;
  qualityAlertsTab: ModuleTab;
  warehouse3DTab: ModuleTab;
  setActiveTab: (tab: string) => void;
  setQuickActionForm: (state: QuickActionFormState | null) => void;
  setCsvKind: (kind: InventoryCsvImportKind | null) => void;
  setCreateQualityAlertOpen: (open: boolean) => void;
  setEditProductRow: (row: EntityRow | null) => void;
  setVariantProductId: (id: ScalarId | null) => void;
  setSupplierLineProductId: (id: ScalarId | null) => void;
  setPackagingProductId: (id: ScalarId | null) => void;
  renameCategoryEpoch: MutableRefObject<number>;
  setRenameCategoryRow: (row: { id: ScalarId; name: string } | null) => void;
  setPartialTransferError: (error: string | null) => void;
  setPartialTransferPicking: (picking: StockPicking | null) => void;
  setAssignPickingId: (id: ScalarId | null) => void;
  setEditWarehouseRow: (row: EntityRow | null) => void;
  setWizardCycleCountId: (id: ScalarId | '') => void;
}

export function useInventoryModuleConfig({
  t,
  language,
  workspace,
  organizationId,
  orgId,
  operatingCompanyId,
  moduleConfig,
  dashboardTimeRange,
  canReadBackfill,
  canStartSavedImport,
  warehouseCreateReady,
  permissionsReady,
  checkPermission,
  pushRoute,
  onAdjustmentSelection,
  openCatalogReview,
  openOfflineCategoryReader,
  openTransferHref,
  openErpAiChat,
  askForm,
  queries,
  mutations,
  formConfigs,
  recordSheets,
  cycleCountWizardTab,
  locationHierarchyTab,
  qualityAlertsTab,
  warehouse3DTab,
  setActiveTab,
  setQuickActionForm,
  setCsvKind,
  setCreateQualityAlertOpen,
  setEditProductRow,
  setVariantProductId,
  setSupplierLineProductId,
  setPackagingProductId,
  renameCategoryEpoch,
  setRenameCategoryRow,
  setPartialTransferError,
  setPartialTransferPicking,
  setAssignPickingId,
  setEditWarehouseRow,
  setWizardCycleCountId,
}: UseInventoryModuleConfigOptions) {
  const { products, warehouses, locations, referenceLocations } = queries;
  const { workflowSurface } = mutations;
  const {
    productSelectOptions,
    uomFieldOptions,
    stockOnHandLocationOptions,
    adjustmentFormConfig,
    stockInventoryOptions,
    stockInventoryStateOptions,
    qualityTeamOptions,
    iotDeviceOptions,
    locationParentOptions,
    assignUserFieldOptions,
    barcodeRuleOptions,
    warehouseTaskStatusOptions,
    productLabelById,
  } = formConfigs;
  const {
    availability,
    productsEntityConfig,
    stockEntityConfig,
    transfersEntityConfig,
    productRecordSheet,
    stockQuantRecordSheet,
    locationRecordSheet,
    transferRecordSheet,
    lotRecordSheet,
    serialRecordSheet,
  } = recordSheets;

  const stockMoveTabActions = useStockMoveTabActions({
    orgId,
    operatingCompanyId,
    askForm,
    productSelectOptions,
    uomFieldOptions,
    stockOnHandLocationOptions,
  });
  const inventoryCountTabActions = useInventoryCountTabActions({
    onAdjustmentSelection,
    orgId,
    operatingCompanyId,
    askForm,
    adjustmentFormConfig,
    stockInventoryOptions,
    productSelectOptions,
    uomFieldOptions,
    stockOnHandLocationOptions,
    stockInventoryStateOptions,
  });
  const productionLotTabActions = useProductionLotTabActions({
    orgId,
    operatingCompanyId,
    askForm,
    productSelectOptions,
    setCsvKind,
  });
  const productionSerialTabActions = useProductionSerialTabActions({
    orgId,
    operatingCompanyId,
    askForm,
    productSelectOptions,
    workflowSurface,
  });
  const qualityCheckTabActions = useQualityCheckTabActions({
    orgId,
    operatingCompanyId,
    selectedOperatingCompanyId: operatingCompanyId,
    askForm,
    workflowSurface,
    products,
    warehouses,
    qualityTeamOptions,
    stockOnHandLocationOptions,
    iotDeviceOptions,
    setActiveTab,
    setCreateQualityAlertOpen,
  });
  const replenishmentTabActions = useReplenishmentTabActions({
    orgId,
    operatingCompanyId,
    workflowSurface,
    products,
    warehouses,
    locationParentOptions,
    uomFieldOptions,
  });
  const pickingWaveTabActions = usePickingWaveTabActions({
    orgId,
    operatingCompanyId,
    assignUserFieldOptions,
  });
  const stockPackageTabActions = useStockPackageTabActions({
    orgId,
    operatingCompanyId,
  });
  const stockRoutingTabActions = useStockRoutingTabActions({
    orgId,
    operatingCompanyId,
  });
  const barcodeTabActions = useBarcodeTabActions({
    orgId,
    operatingCompanyId,
    askForm,
    barcodeRuleOptions,
  });
  const warehouseTaskTabActions = useWarehouseTaskTabActions({
    orgId,
    selectedOperatingCompanyId: operatingCompanyId,
    askForm,
    warehouseTaskStatusOptions,
  });

  const warehouseOps = useWarehouseOperationsSections({
    organizationId: orgId,
    companyId: operatingCompanyId,
    openTransferHref,
  });

  const liveSections = useMemo(
    () =>
      buildLiveDashboardSections({
        t,
        language,
        dashboardTimeRange,
        moduleConfig,
        queries,
        formConfigs,
        setQuickActionForm,
        navigateToWarehouses: () => setActiveTab('warehouses'),
      }),
    [
      t,
      language,
      dashboardTimeRange,
      moduleConfig,
      queries,
      formConfigs,
      setQuickActionForm,
      setActiveTab,
    ],
  );

  const config = useMemo(() => {
    const importMenu = { id: 'imports', label: t('common.importMenu') };
    const productsDeps = {
      t,
      workspace,
      operatingCompanyId,
      canStartSavedImport,
      permissionsReady,
      checkPermission,
      pushRoute,
      openCatalogReview,
      openOfflineCategoryReader,
      openErpAiChat,
      askForm,
      productSelection: availability.productSelection,
      queries,
      mutations,
      formConfigs,
      setCsvKind,
      setEditProductRow,
      setVariantProductId,
      setSupplierLineProductId,
      setPackagingProductId,
      renameCategoryEpoch,
      setRenameCategoryRow,
    };
    const warehouseStockDeps = {
      t,
      canStartSavedImport,
      pushRoute,
      askForm,
      stockSelection: availability.stockSelection,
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
    };

    const withTransferActions = (tab: ModuleTab): ModuleTab => {
      if (
        tab.type !== 'entity' ||
        !tab.entityConfig ||
        tab.entityConfig.view.mode !== 'table'
      ) {
        return tab;
      }
      const v = tab.entityConfig.view as EntityTableConfig;
      if (tab.id === 'products') return configureProductsTab(tab, v, importMenu, productsDeps);
      if (tab.id === 'product-categories') return configureProductCategoriesTab(tab, v, productsDeps);
      const warehouseStockResult = configureWarehouseAndStockTab(tab, v, importMenu, warehouseStockDeps);
      if (warehouseStockResult) return warehouseStockResult;
      if (tab.id === 'stock-moves') return stockMoveTabActions.configureTab(tab);
      if (tab.id === 'adjustments') return inventoryCountTabActions.configureTab(tab);
      if (tab.id === 'lots') return productionLotTabActions.configureTab(tab);
      if (tab.id === 'serials') return productionSerialTabActions.configureTab(tab);
      if (tab.id === 'quality') return qualityCheckTabActions.configureTab(tab);
      if (tab.id === 'replenishment') return replenishmentTabActions.configureTab(tab);
      if (tab.id === 'picking-waves') return pickingWaveTabActions.configureTab(tab);
      if (tab.id === 'stock-packages') return stockPackageTabActions.configureTab(tab);
      if (tab.id === 'routes' || tab.id === 'rules') return stockRoutingTabActions.configureTab(tab);
      if (tab.id === 'barcode-rules' || tab.id === 'barcode-nomenclatures') return barcodeTabActions.configureTab(tab);
      if (tab.id === 'warehouse-tasks') return warehouseTaskTabActions.configureTab(tab);
      return tab;
    };

    const configured: ModuleConfig = {
      ...moduleConfig,
      tabs: [
        ...withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
          if (tab.id === 'ops' && workspace === 'inventory') {
            return {
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                ...availability.sections,
                ...warehouseOps.schedule,
                ...warehouseOps.stock,
              ],
              customContent: (
                <InventoryOpsPanel
                  organizationId={orgId}
                  companyId={operatingCompanyId}
                  productNames={productLabelById}
                />
              ),
            };
          }
          if (tab.id === 'products') {
            return withTransferActions({
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                ...availability.sections,
                ...availability.salesSections,
              ],
              entityConfig: productsEntityConfig,
              recordSheet: productRecordSheet,
            });
          }
          if (tab.id === 'transfers') {
            return withTransferActions({
              ...tab,
              insightSections: [...(tab.insightSections ?? []), ...warehouseOps.schedule],
              entityConfig: transfersEntityConfig,
              recordSheet: transferRecordSheet,
            });
          }
          if (tab.id === 'stock') {
            return withTransferActions({
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                ...availability.sections,
                ...warehouseOps.stock,
              ],
              entityConfig: stockEntityConfig,
              recordSheet: stockQuantRecordSheet,
            });
          }
          if (tab.id === 'lots') return withTransferActions({ ...tab, recordSheet: lotRecordSheet });
          if (tab.id === 'serials') return withTransferActions({ ...tab, recordSheet: serialRecordSheet });
          if (tab.id === 'locations') return withTransferActions({ ...tab, recordSheet: locationRecordSheet });
          if (
            tab.id === 'warehouses' ||
            tab.id === 'stock-moves' ||
            tab.id === 'adjustments' ||
            tab.id === 'cycle-counts' ||
            tab.id === 'quality' ||
            tab.id === 'replenishment' ||
            tab.id === 'picking-waves' ||
            tab.id === 'stock-packages' ||
            tab.id === 'product-categories' ||
            tab.id === 'routes' ||
            tab.id === 'rules' ||
            tab.id === 'barcode-rules' ||
            tab.id === 'adjustment-reasons' ||
            tab.id === 'barcode-nomenclatures' ||
            tab.id === 'traceability-records' ||
            tab.id === 'traceability-reports' ||
            tab.id === 'warehouse-tasks'
          ) {
            return withTransferActions(tab);
          }
          return tab;
        }),
        ...((workspace === 'warehouse' || workspace === 'inventory') && canReadBackfill
          ? [
              {
                id: moduleBackfillTabs.warehouse,
                label: t('moduleRecords.warehouse'),
                type: 'custom' as const,
                customContent: <ModuleBackfillRecords organizationId={organizationId} module="warehouse" />,
              },
            ]
          : []),
        {
          id: 'ai-low-stock',
          label: t('aiHarness.tabs.lowStock'),
          type: 'custom' as const,
          customContent: (
            <AiLowStockPanel
              organizationId={orgId}
              operatingCompanyId={operatingCompanyId}
            />
          ),
        },
        cycleCountWizardTab,
        locationHierarchyTab,
        qualityAlertsTab,
        warehouse3DTab,
      ],
    };

    if (workspace === 'products') return productCatalogWorkspace(configured, t);
    if (workspace === 'warehouse') {
      return withWarehouseSetup(warehouseWorkspace(configured, t, locations), warehouseCreateReady);
    }
    const gated = withWarehouseSetup(withInventoryPermissions(configured), warehouseCreateReady);
    return {
      ...gated,
      tabs: gated.tabs.map((tab) =>
        tab.entityConfig && INVENTORY_OPERATIONAL_LISTS.has(tab.id)
          ? {
              ...tab,
              entityConfig: inventoryOperationalTable(tab.entityConfig, tab.id, referenceLocations, t),
            }
          : tab.id === 'product-categories' && tab.entityConfig?.view.mode === 'table'
            ? {
                ...tab,
                entityConfig: {
                  ...tab.entityConfig,
                  view: {
                    ...tab.entityConfig.view,
                    columns: productCategoryColumns(tab.entityConfig.view.columns, t),
                  },
                },
              }
            : tab,
      ),
    };
  }, [
    t,
    workspace,
    organizationId,
    orgId,
    operatingCompanyId,
    moduleConfig,
    liveSections,
    canReadBackfill,
    canStartSavedImport,
    warehouseCreateReady,
    permissionsReady,
    checkPermission,
    pushRoute,
    openCatalogReview,
    openOfflineCategoryReader,
    openErpAiChat,
    askForm,
    queries,
    mutations,
    formConfigs,
    availability,
    warehouseOps,
    productsEntityConfig,
    stockEntityConfig,
    transfersEntityConfig,
    productRecordSheet,
    stockQuantRecordSheet,
    locationRecordSheet,
    transferRecordSheet,
    lotRecordSheet,
    serialRecordSheet,
    productLabelById,
    locations,
    referenceLocations,
    cycleCountWizardTab,
    locationHierarchyTab,
    qualityAlertsTab,
    warehouse3DTab,
    stockMoveTabActions,
    inventoryCountTabActions,
    productionLotTabActions,
    productionSerialTabActions,
    qualityCheckTabActions,
    replenishmentTabActions,
    pickingWaveTabActions,
    stockPackageTabActions,
    stockRoutingTabActions,
    barcodeTabActions,
    warehouseTaskTabActions,
    setCsvKind,
    setEditProductRow,
    setVariantProductId,
    setSupplierLineProductId,
    setPackagingProductId,
    renameCategoryEpoch,
    setRenameCategoryRow,
    setPartialTransferError,
    setPartialTransferPicking,
    setAssignPickingId,
    setEditWarehouseRow,
    setWizardCycleCountId,
    setActiveTab,
  ]);

  const isTabActionPending = [
    stockMoveTabActions,
    inventoryCountTabActions,
    productionLotTabActions,
    productionSerialTabActions,
    qualityCheckTabActions,
    replenishmentTabActions,
    pickingWaveTabActions,
    stockRoutingTabActions,
    barcodeTabActions,
    warehouseTaskTabActions,
  ].some((h) => h.isPending);

  return {
    config,
    isTabActionPending,
  };
}
