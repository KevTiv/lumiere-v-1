'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useTranslation } from '@lumiere/i18n';
import {
  MissingOrganization,
  ModuleView,
  useFormDialog,
  useRBAC,
  type TimeRangeValue,
} from '@lumiere/ui';
import { canUseModuleData } from '@lumiere/ui/lib/module-data-state';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { useErpSession } from '@lumiere/erp-session';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import type { StockPicking, StockQuant } from '@lumiere/stdb/types';
import { inventoryModuleConfig } from '@/lib/module-dashboard-configs';
import { useModuleTab } from '@/hooks/use-module-tab';
import { useInventoryModuleSubscription } from '@/lib/module-subscription-hooks';
import {
  useOpenErpAiChat,
  useRequestAssistantDiscountComparison,
} from '@/lib/erp-ai-context';
import { isOwnerQueue } from '@/lib/owner-queues';
import { moduleBackfillTabs } from '@/lib/module-backfill-navigation';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { listRouteFromQuery, recordHrefWithListRoute } from '@/lib/record-list-route';
import { useCompanyHandoff } from '@/lib/use-company-handoff';
import { warehouseSetupAccess } from '@/lib/warehouse-choice';
import { useCanReadModuleBackfill } from '../../../components/module-backfill-records';
import { OwnerQueueScope } from '../../../components/owner-queue-scope';
import { WhatsAppHandoff } from '../../../components/whatsapp-handoff';
import {
  CATALOG_QUALITY_REVIEW_PARAM,
  catalogQualityProductId,
  catalogQualityReviewHref,
} from './catalog-quality-review';
import type { ScalarId } from './inventory-tab-actions';
import { PRODUCT_CATALOG_TAB_IDS, productCatalogRows } from './product-catalog';
import { transferRecordHref } from './transfer-record';
import { useStockHistory } from './use-stock-history';
import { WarehouseOfflinePanel } from './warehouse-offline-panel';
import { WarehouseSetupNotice } from './warehouse-setup-notice';
import { WAREHOUSE_TAB_IDS } from './warehouse-workspace';
import { AdjustmentReview } from './adjustment-review';
import { adjustmentReportForm } from './whatsapp-adjustment';
import {
  INVENTORY_ACTION_TABS,
  INVENTORY_CSV_TABS,
  NO_REFERENCE_ROWS,
  type InventoryClientLoadedProps,
  type InventoryClientProps,
  type InventoryCsvImportKind,
  type QuickActionFormState,
} from './lib/inventory-client-helpers';
import {
  buildInventoryDataState,
  buildInventoryKpiStrips,
  buildInventoryTabData,
} from './lib/build-inventory-tab-data';
import { useInventoryQueries } from './hooks/use-inventory-queries';
import { useInventoryMutations } from './hooks/use-inventory-mutations';
import { useInventoryFormConfigs } from './hooks/use-inventory-form-configs';
import { useInventoryRecordSheets } from './hooks/use-inventory-record-sheets';
import { useInventoryFormSubmit } from './hooks/use-inventory-form-submit';
import { useWarehouse3DTab } from './tabs/use-warehouse-3d-tab';
import { useInventoryCustomTabs } from './tabs/use-inventory-custom-tabs';
import { useInventoryModuleConfig } from './tabs/use-inventory-module-config';
import { InventoryModals } from './tabs/inventory-modals';

export function InventoryClient(props: InventoryClientProps) {
  const { t } = useTranslation();
  const { identity, organizationId: sessionOrganizationId, activeCompanyReady } = useErpSession();
  const companyId = useDefaultOperatingCompanyBigInt(props.organizationId);
  const switchingCompany = useCompanyHandoff();
  if (!hasValidOrganizationId(props.organizationId)) return <MissingOrganization />;
  if (switchingCompany || !activeCompanyReady || sessionOrganizationId !== props.organizationId) {
    return <PageSkeleton kind="workspace" aria-label={t('common.loading')} />;
  }
  if (!companyId) {
    return (
      <div role="status" className="rounded-(--panel-radius) border border-dashed p-(--panel-padding) text-sm text-muted-foreground">
        {t('financeReview.selectCompany', { defaultValue: 'Select a company' })}
      </div>
    );
  }
  return (
    <InventoryClientLoaded
      {...props}
      key={`${identity ?? 'anonymous'}:${props.organizationId}:${companyId}`}
      organizationId={props.organizationId}
      operatingCompanyId={companyId}
    />
  );
}

function InventoryClientLoaded({
  workspace = 'inventory',
  initialProducts,
  initialPricelists,
  initialUoms,
  organizationId,
  operatingCompanyId,
}: InventoryClientLoadedProps) {
  useInventoryModuleSubscription(workspace);
  const canReadBackfill = useCanReadModuleBackfill(organizationId);
  const { t, i18n } = useTranslation();
  const { checkPermission, permissionsReady, currentUser } = useRBAC();
  const { identity, activeCompanyId, organizationId: sessionOrganizationId } = useErpSession();
  const { askForm, cancelForm, formDialog } = useFormDialog();
  const { orgId } = orgBigInts(organizationId);

  const [quickActionForm, setQuickActionForm] = useState<QuickActionFormState | null>(null);
  const [editProductRow, setEditProductRow] = useState<EntityRow | null>(null);
  const [renameCategoryRow, setRenameCategoryRow] = useState<{ id: ScalarId; name: string } | null>(null);
  const renameCategoryEpoch = useRef(0);
  useEffect(() => {
    renameCategoryEpoch.current++;
    setRenameCategoryRow(null);
  }, [identity, sessionOrganizationId, organizationId, operatingCompanyId]);
  const [variantProductId, setVariantProductId] = useState<ScalarId | null>(null);
  const [editWarehouseRow, setEditWarehouseRow] = useState<EntityRow | null>(null);
  const [assignPickingId, setAssignPickingId] = useState<ScalarId | null>(null);
  const [moveQuantRow, setMoveQuantRow] = useState<StockQuant | null>(null);
  const [moveQuantError, setMoveQuantError] = useState<string | null>(null);
  const [partialTransferPicking, setPartialTransferPicking] = useState<StockPicking | null>(null);
  const [partialTransferError, setPartialTransferError] = useState<string | null>(null);
  const [assignQualityAlertId, setAssignQualityAlertId] = useState<ScalarId | null>(null);
  const [solveQualityAlertId, setSolveQualityAlertId] = useState<ScalarId | null>(null);
  const [warehouseSelection, setWarehouseSelection] = useState<{ warehouseId: string; locationId?: string }>();
  const [wizardCycleCountId, setWizardCycleCountId] = useState<ScalarId | ''>('');
  const [createQualityAlertOpen, setCreateQualityAlertOpen] = useState(false);
  const [supplierLineProductId, setSupplierLineProductId] = useState<ScalarId | null>(null);
  const [packagingProductId, setPackagingProductId] = useState<ScalarId | null>(null);
  const [csvKind, setCsvKind] = useState<InventoryCsvImportKind | null>(null);
  const [dashboardTimeRange, setDashboardTimeRange] = useState<TimeRangeValue>('30d');
  // Only render the 3D viewer on the client to avoid SSR/hydration tree mismatches
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => setIsMounted(true), []);

  // Sync the active tab with `?tab=` so record links (e.g. a receipt's
  // `/inventory?tab=transfers&filter=id:…`) land on the right tab.
  const inventoryTabIds = useMemo(
    () =>
      workspace === 'products'
        ? [...PRODUCT_CATALOG_TAB_IDS]
        : workspace === 'warehouse'
          ? WAREHOUSE_TAB_IDS.filter((tab) => canReadBackfill || tab !== moduleBackfillTabs.warehouse)
          : [
              ...inventoryModuleConfig(t).tabs.map((tab) => tab.id),
              ...(canReadBackfill ? [moduleBackfillTabs.warehouse] : []),
              'ai-low-stock',
              'cycle-wizard',
              'location-tree',
              'quality-alerts',
              '3d-view',
            ],
    [canReadBackfill, t, workspace],
  );
  const { activeTab, setActiveTab, navigateToTab } = useModuleTab(
    workspace === 'products' ? 'products' : workspace === 'warehouse' ? 'stock' : 'dashboard',
    inventoryTabIds,
  );
  const searchParams = useSearchParams();
  const transfersHref = `/${workspace}?tab=transfers`;
  const transfersReturnHref = listRouteFromQuery(transfersHref, searchParams.toString());
  const openTransferHref = useCallback(
    (transfer: Parameters<typeof transferRecordHref>[0]) => {
      const href = transferRecordHref(transfer);
      return href && recordHrefWithListRoute(href, transfersReturnHref);
    },
    [transfersReturnHref],
  );
  const router = useRouter();
  const pushRoute = useCallback((href: string) => router.push(href), [router]);
  const openOfflineCategoryReader = useCallback(() => {
    const url = new URL('/offline/categories/index.html', window.location.origin);
    url.searchParams.set('companyId', String(operatingCompanyId));
    window.location.assign(url.href);
  }, [operatingCompanyId]);

  const catalogScope = `${identity ?? 'anonymous'}:${sessionOrganizationId ?? 'no-organization'}:${organizationId}:${operatingCompanyId}`;
  const [catalogReviewSelection, setCatalogReviewSelection] = useState<{ scope: string; ids: string[] } | null>(null);
  const catalogReviewPath = workspace === 'products' ? '/products' : '/inventory';
  const catalogReviewRequested =
    (workspace === 'products' || workspace === 'inventory') &&
    activeTab === 'products' &&
    searchParams.get(CATALOG_QUALITY_REVIEW_PARAM) === '1';
  const openCatalogReview = useCallback(
    (rows: EntityRow[]) => {
      const ids = rows.flatMap((row) => {
        const id = catalogQualityProductId(row.id);
        return id ? [id] : [];
      });
      setCatalogReviewSelection({ scope: catalogScope, ids });
      router.replace(catalogQualityReviewHref(searchParams.toString(), true, catalogReviewPath), { scroll: false });
    },
    [catalogReviewPath, catalogScope, router, searchParams],
  );
  const closeCatalogReview = useCallback(() => {
    setCatalogReviewSelection(null);
    router.replace(catalogQualityReviewHref(searchParams.toString(), false, catalogReviewPath), { scroll: false });
  }, [catalogReviewPath, router, searchParams]);
  const lowStockQueue =
    (workspace === 'warehouse' || workspace === 'inventory') &&
    isOwnerQueue('lowStockProducts', activeTab, searchParams.get('ownerQueue'));

  const openErpAiChat = useOpenErpAiChat();
  const requestDiscountComparison = useRequestAssistantDiscountComparison();

  const queries = useInventoryQueries({
    workspace,
    organizationId,
    orgId,
    operatingCompanyId,
    activeTab,
    initialProducts,
    initialPricelists,
    initialUoms,
  });
  const mutations = useInventoryMutations({
    organizationId,
    orgId,
    operatingCompanyId,
    t,
  });

  const showCatalogReview =
    catalogReviewRequested &&
    queries.productsRead.state.status === 'ready' &&
    permissionsReady !== false &&
    checkPermission('product', 'read').allowed;
  const catalogReviewRows = useMemo(
    () =>
      showCatalogReview
        ? productCatalogRows(
            queries.referenceProducts,
            queries.referenceCategories,
            queries.referenceUoms,
          )
        : NO_REFERENCE_ROWS,
    [
      showCatalogReview,
      queries.referenceProducts,
      queries.referenceCategories,
      queries.referenceUoms,
    ],
  );

  const selectedWarehouse =
    queries.activeWarehouses.find((warehouse) => String(warehouse.id) === warehouseSelection?.warehouseId) ??
    (queries.activeWarehouses.length === 1 ? queries.activeWarehouses[0] : undefined);

  const setupAccess = warehouseSetupAccess(checkPermission);
  const warehouseCreateReady =
    permissionsReady !== false &&
    setupAccess.warehouse &&
    (queries.setup.status === 'ready' || queries.setup.status === 'first-warehouse');

  const formConfigs = useInventoryFormConfigs({
    t,
    queries,
    csvKind,
    editProductRow,
    editWarehouseRow,
    partialTransferPicking,
    moveQuantRow,
    selectedWarehouse,
  });

  const openCreateProduct = useCallback(
    () => setQuickActionForm({ form: formConfigs.productFormConfig, action: 'createProduct' }),
    [formConfigs.productFormConfig],
  );
  const openCreateTransfer = useCallback(
    () => setQuickActionForm({ form: formConfigs.transferFormConfig, action: 'createStockPicking' }),
    [formConfigs.transferFormConfig],
  );
  const openCreateStockQuant = useCallback(
    () => setQuickActionForm({ form: formConfigs.stockQuantFormConfig, action: 'createStockQuant' }),
    [formConfigs.stockQuantFormConfig],
  );

  const recordSheets = useInventoryRecordSheets({
    t,
    workspace,
    organizationId,
    orgId,
    operatingCompanyId,
    catalogScope,
    activeTab,
    setActiveTab,
    navigateToTab,
    permissionsReady,
    checkPermission,
    canReadBackfill,
    queries,
    mutations,
    formConfigs,
    openCreateProduct,
    openCreateStockQuant,
    openCreateTransfer,
    openTransferHref,
    requestDiscountComparison,
    setMoveQuantRow,
    setMoveQuantError,
    setWarehouseSelection,
  });

  const moduleConfig = useMemo(() => inventoryModuleConfig(t), [t]);

  const { warehouse3DTab, warehouseLot, setWarehouseLotId, canMoveQuant } = useWarehouse3DTab({
    t,
    isMounted,
    catalogScope,
    activeTab,
    permissionsReady,
    checkPermission,
    queries,
    mutations,
    warehouse3dZoneFormConfig: formConfigs.warehouse3dZoneFormConfig,
    warehouseSelection,
    setWarehouseSelection,
    selectedWarehouse,
    setMoveQuantRow,
    setMoveQuantError,
    setQuickActionForm,
    askForm,
    cancelForm,
  });

  const { cycleCountWizardTab, locationHierarchyTab, qualityAlertsTab } = useInventoryCustomTabs({
    t,
    organizationId,
    operatingCompanyId,
    currentUserId: currentUser?.id,
    queries,
    wizardCycleCountId,
    navigateToTab,
    setAssignQualityAlertId,
    setSolveQualityAlertId,
  });

  const canStartSavedImport =
    permissionsReady === true &&
    operatingCompanyId > 0n &&
    checkPermission('module:settings', 'read').allowed;

  const [adjustment, setAdjustment] = useState<{ scope: string; id: unknown } | null>(null);
  const onAdjustmentSelection = useCallback((id: unknown) => {
    setAdjustment(id == null ? null : { scope: catalogScope, id });
  }, [catalogScope]);
  const canReviewAdjustment = permissionsReady === true && !!identity && currentUser?.id === identity &&
    sessionOrganizationId === organizationId && String(activeCompanyId) === String(operatingCompanyId) &&
    checkPermission('inventory_adjustment', 'read').allowed && checkPermission('inventory_adjustment', 'update').allowed;
  const { config, isTabActionPending } = useInventoryModuleConfig({
    onAdjustmentSelection: canReviewAdjustment ? onAdjustmentSelection : undefined,
    t,
    language: i18n.resolvedLanguage,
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
  });

  const scopedStockQuants = useMemo(
    () => (lowStockQueue ? queries.stockQueue.entries.flatMap((entry) => entry.rows) : queries.stockQuants),
    [lowStockQueue, queries.stockQueue, queries.stockQuants],
  );
  const data = useMemo(
    () => buildInventoryTabData({ workspace, queries, scopedStockQuants }),
    [workspace, queries, scopedStockQuants],
  );
  const kpiStrips = useMemo(
    () =>
      buildInventoryKpiStrips({
        transferRows: data.transfers,
        transfersLoading: queries.transfersLoading,
        transfersState: queries.transfersRead.state,
        t,
      }),
    [data.transfers, queries.transfersLoading, queries.transfersRead.state, t],
  );
  const dataState = buildInventoryDataState({ workspace, queries, lowStockQueue, t });

  type InventoryTab = keyof typeof dataState;
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as InventoryTab]);

  const historyReady =
    workspace === 'inventory' &&
    permissionsReady !== false &&
    !!currentUser &&
    operatingCompanyId > 0n &&
    String(activeCompanyId) === String(operatingCompanyId) &&
    String(sessionOrganizationId) === String(orgId) &&
    checkPermission('inventory_adjustment', 'create').allowed &&
    [
      queries.adjustmentsRead,
      queries.productsRead,
      queries.locationsRead,
      queries.adjustmentReasonsRead,
    ].every((read) => read.state.status === 'ready');
  const stockHistory = useStockHistory(
    { module: 'inventory', organizationId: orgId, companyId: operatingCompanyId, actor: identity },
    historyReady,
    quickActionForm?.history,
    queries.adjustmentsQuery.refetch,
  );
  const stockChoices = {
    products: queries.products,
    locations: queries.locations,
    reasons: queries.adjustmentReasons,
  };
  const quickActionUsable =
    stockHistory.usable &&
    (quickActionForm == null ||
      tabUsable(INVENTORY_ACTION_TABS[quickActionForm.action as keyof typeof INVENTORY_ACTION_TABS]));
  const csvSourceTab =
    csvKind == null ? undefined : INVENTORY_CSV_TABS[csvKind as keyof typeof INVENTORY_CSV_TABS];
  const csvSourceState = csvSourceTab == null ? undefined : dataState[csvSourceTab];
  const productsUsable = tabUsable('products');
  const categoriesUsable = tabUsable('product-categories');
  useEffect(() => {
    if (!categoriesUsable) setRenameCategoryRow(null);
  }, [categoriesUsable]);
  const warehousesUsable = tabUsable('warehouses');
  const stockUsable = tabUsable('stock');
  const transfersUsable = tabUsable('transfers');
  const qualityUsable = tabUsable('quality');
  const qualityAlertsUsable = tabUsable('quality-alerts');
  // Prompted row commands act on the active tab's rows.
  const activeTabUsable = tabUsable(activeTab);

  useEffect(() => {
    // Dialogs close when the collection their rows came from is denied or fails.
    if (!quickActionUsable) setQuickActionForm(null);
    if (!productsUsable) {
      setEditProductRow(null);
      setVariantProductId(null);
      setSupplierLineProductId(null);
      setPackagingProductId(null);
    }
    if (!warehousesUsable) setEditWarehouseRow(null);
    if (!stockUsable) setMoveQuantRow(null);
    if (!transfersUsable) {
      setPartialTransferPicking(null);
      setAssignPickingId(null);
    }
    if (!qualityUsable || !qualityAlertsUsable) {
      setCreateQualityAlertOpen(false);
    }
    if (!qualityAlertsUsable) {
      setAssignQualityAlertId(null);
      setSolveQualityAlertId(null);
    }
    if (!activeTabUsable) cancelForm();
  }, [
    quickActionUsable,
    productsUsable,
    warehousesUsable,
    stockUsable,
    transfersUsable,
    qualityUsable,
    qualityAlertsUsable,
    activeTabUsable,
    cancelForm,
  ]);

  const handleFormSubmit = useInventoryFormSubmit({
    t,
    queries,
    mutations,
    warehouseCreateReady,
    tabUsable,
  });

  const isFormMutationPending = isTabActionPending || mutations.isCoreMutationPending;

  return (
    <>
      {activeTabUsable && formDialog}
      {historyReady && (
        <WhatsAppHandoff
          modules={['inventory']}
          onUseLabel={t('inventory.historyDraft.begin', {
            defaultValue: 'Prepare stock adjustment',
          })}
          onUse={(item) => {
            const history = stockHistory.open(item);
            if (!history) return;
            const form = adjustmentReportForm(
              formConfigs.adjustmentFormConfig,
              history,
              stockChoices,
              t('inventory.historyDraft.reason', { defaultValue: 'Adjustment reason' }),
            );
            setQuickActionForm({ form, action: 'createInventoryAdjustment', history });
          }}
        />
      )}
      {(workspace === 'warehouse' ||
        (workspace === 'inventory' && (WAREHOUSE_TAB_IDS as readonly string[]).includes(activeTab))) && (
        <WarehouseSetupNotice
          status={queries.setup.status}
          canManage={permissionsReady !== false && setupAccess.warehouse}
          canCreateLocation={permissionsReady !== false && setupAccess.location}
          needsCustomerLocation={queries.setup.needsCustomerLocation}
          onLocations={
            permissionsReady !== false && checkPermission('stock_location', 'read').allowed
              ? () => setActiveTab('locations')
              : undefined
          }
          onRetry={
            ('onRetry' in queries.warehousesRead.state && queries.warehousesRead.state.onRetry) ||
            ('onRetry' in queries.locationsRead.state && queries.locationsRead.state.onRetry)
              ? () => {
                  if ('onRetry' in queries.warehousesRead.state) queries.warehousesRead.state.onRetry?.();
                  if ('onRetry' in queries.locationsRead.state) queries.locationsRead.state.onRetry?.();
                }
              : undefined
          }
        />
      )}
      {(workspace === 'warehouse' || workspace === 'inventory') &&
        (activeTab === 'stock' ||
          activeTab === 'cycle-counts' ||
          (activeTab === 'cycle-wizard' && searchParams.has('countOrigin'))) &&
        identity &&
        sessionOrganizationId === organizationId &&
        operatingCompanyId > 0n && (
          <details
            className="mb-(--section-gap) rounded-(--panel-radius) border bg-background"
            key={`offline:${catalogScope}`}
            data-testid="warehouse-offline-panel"
            open={searchParams.has('reviewIntent') || searchParams.has('countOrigin') || undefined}
          >
            <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
              {t('inventory.offlineWarehouse.title')}
            </summary>
            <div className="px-4 pb-4">
              <WarehouseOfflinePanel
                actorIdentity={identity}
                organizationId={orgId}
                companyId={operatingCompanyId}
                allowCapture={
                  permissionsReady === true &&
                  !!currentUser &&
                  checkPermission('stock_picking', 'write').allowed
                }
                warehouses={
                  queries.warehousesRead.state.status === 'ready'
                    ? queries.activeWarehouses
                    : NO_REFERENCE_ROWS
                }
                cycleCounts={
                  queries.cycleCountsRead.state.status === 'ready'
                    ? queries.cycleCounts
                    : NO_REFERENCE_ROWS
                }
                products={queries.referenceProducts}
                uoms={queries.referenceUoms}
                locations={queries.referenceLocations}
                stockQuants={
                  queries.stockQuantsRead.state.status === 'ready'
                    ? queries.scopedQuants
                    : undefined
                }
              />
            </div>
          </details>
        )}
      {lowStockQueue && (
        <div className="mb-3 space-y-2">
          <OwnerQueueScope queue="lowStockProducts" />
          {queries.stockQueue.entries.some((entry) => entry.rows.length === 0) ? (
            <p className="text-sm text-muted-foreground">
              {t('inventory.dashboard.rulesWithoutStock', {
                defaultValue:
                  '{{count}} reorder positions have no stock record. Open Replenishment to review those rules.',
                count: queries.stockQueue.entries.filter((entry) => entry.rows.length === 0).length,
              })}
            </p>
          ) : null}
        </div>
      )}
      {activeTab === 'adjustments' && canReviewAdjustment && adjustment?.scope === catalogScope && (
          <AdjustmentReview
            selectedId={adjustment.id}
            organizationId={orgId}
            companyId={operatingCompanyId}
            state={dataState.adjustments}
            rows={data.adjustments}
            products={queries.referenceProducts}
            locations={queries.referenceLocations}
            units={queries.referenceUoms}
          />
        )}
      {/* A record selection must not outlive its actor, organization, or company. */}
      <ModuleView
        key={catalogScope}
        assistantFormBlocked={
          showCatalogReview ||
          quickActionForm !== null ||
          editProductRow !== null ||
          editWarehouseRow !== null ||
          partialTransferPicking !== null ||
          assignPickingId !== null ||
          supplierLineProductId !== null ||
          packagingProductId !== null
        }
        config={config}
        quickCreate={{ companyId: operatingCompanyId }}
        data={data}
        dataLoading={{
          products: queries.productsLoading,
          stock: queries.stockQuantsLoading,
          transfers: queries.transfersLoading,
        }}
        dataState={dataState}
        kpiStrips={kpiStrips}
        onFormSubmit={handleFormSubmit}
        isPending={isFormMutationPending}
        activeTab={activeTab}
        dashboardTimeRange={dashboardTimeRange}
        onDashboardTimeRangeChange={setDashboardTimeRange}
        onActiveTabChange={setActiveTab}
      />
      <InventoryModals
        t={t}
        workspace={workspace}
        activeTab={activeTab}
        setActiveTab={setActiveTab}
        identity={identity}
        sessionOrganizationId={sessionOrganizationId}
        organizationId={organizationId}
        orgId={orgId}
        operatingCompanyId={operatingCompanyId}
        catalogScope={catalogScope}
        permissionsReady={permissionsReady}
        checkPermission={checkPermission}
        queries={queries}
        mutations={mutations}
        formConfigs={formConfigs}
        warehouseLot={warehouseLot}
        setWarehouseLotId={setWarehouseLotId}
        warehouseLotRecordSheet={recordSheets.warehouseLotRecordSheet}
        canMoveQuant={canMoveQuant}
        showCatalogReview={showCatalogReview}
        catalogReviewRows={catalogReviewRows}
        catalogReviewSelection={catalogReviewSelection}
        closeCatalogReview={closeCatalogReview}
        isFormMutationPending={isFormMutationPending}
        handleFormSubmit={handleFormSubmit}
        stockHistory={stockHistory}
        stockChoices={stockChoices}
        createQualityAlertOpen={createQualityAlertOpen}
        setCreateQualityAlertOpen={setCreateQualityAlertOpen}
        qualityUsable={qualityUsable}
        qualityAlertsUsable={qualityAlertsUsable}
        assignQualityAlertId={assignQualityAlertId}
        setAssignQualityAlertId={setAssignQualityAlertId}
        solveQualityAlertId={solveQualityAlertId}
        setSolveQualityAlertId={setSolveQualityAlertId}
        quickActionForm={quickActionForm}
        setQuickActionForm={setQuickActionForm}
        quickActionUsable={quickActionUsable}
        renameCategoryRow={renameCategoryRow}
        setRenameCategoryRow={setRenameCategoryRow}
        renameCategoryEpoch={renameCategoryEpoch}
        categoriesUsable={categoriesUsable}
        editProductRow={editProductRow}
        setEditProductRow={setEditProductRow}
        productsUsable={productsUsable}
        variantProductId={variantProductId}
        setVariantProductId={setVariantProductId}
        editWarehouseRow={editWarehouseRow}
        setEditWarehouseRow={setEditWarehouseRow}
        warehousesUsable={warehousesUsable}
        moveQuantRow={moveQuantRow}
        setMoveQuantRow={setMoveQuantRow}
        moveQuantError={moveQuantError}
        setMoveQuantError={setMoveQuantError}
        stockUsable={stockUsable}
        partialTransferPicking={partialTransferPicking}
        setPartialTransferPicking={setPartialTransferPicking}
        partialTransferError={partialTransferError}
        setPartialTransferError={setPartialTransferError}
        transfersUsable={transfersUsable}
        assignPickingId={assignPickingId}
        setAssignPickingId={setAssignPickingId}
        supplierLineProductId={supplierLineProductId}
        setSupplierLineProductId={setSupplierLineProductId}
        packagingProductId={packagingProductId}
        setPackagingProductId={setPackagingProductId}
        csvKind={csvKind}
        setCsvKind={setCsvKind}
        csvSourceState={csvSourceState}
      />
    </>
  );
}
