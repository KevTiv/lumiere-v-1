'use client';

import { WhatsAppHandoff } from '../../../components/whatsapp-handoff';
import { adjustmentReportForm, adjustmentReportParams } from './whatsapp-adjustment';
import { useStockHistory } from './use-stock-history';
import type { StockDraft } from './whatsapp-stock';
import { numericFormId, optionalFormId, recordIdFromForm, requiredFormId } from '@lumiere/erp-shared/u64';
import { ModuleBackfillRecords, useCanReadModuleBackfill } from '../../../components/module-backfill-records';
import { moduleBackfillEmptyHref, moduleBackfillTabs } from '@/lib/module-backfill-navigation';
import { savedImportIntakeHref } from "@/lib/saved-import-intake-navigation";
import { InventoryOpsPanel } from './inventory-ops-panel';
import { createPageContentSection } from '@lumiere/ui/lib/page-composition';
import { useWarehouseOperationsSections } from './warehouse-operations';
import { WarehouseOfflinePanel } from './warehouse-offline-panel';
import type { StockFocus } from './stock-availability-selection';
import { FloorPlanAction } from './floor-plan-action';
import { CatalogQualityReviewDialog } from './catalog-quality-review-dialog';
import { CATALOG_QUALITY_REVIEW_PARAM, catalogQualityProductId, catalogQualityReviewHref } from './catalog-quality-review';

import { isInventoryWorkspaceReadEnabled } from '@lumiere/stdb/subscriptions';
import { useStockMoveTabActions } from './stock-move-tab-actions';
import { useInventoryCountTabActions } from './inventory-count-tab-actions';
import { useProductionLotTabActions } from './production-lot-tab-actions';
import { useProductionSerialTabActions } from './production-serial-tab-actions';
import { useQualityCheckTabActions } from './quality-check-tab-actions';
import { useReplenishmentTabActions } from './replenishment-tab-actions';
import { usePickingWaveTabActions } from './picking-wave-tab-actions';
import { useStockPackageTabActions } from './stock-package-tab-actions';
import { useStockRoutingTabActions } from './stock-routing-tab-actions';
import { useBarcodeTabActions } from './barcode-tab-actions';
import { useWarehouseTaskTabActions } from './warehouse-task-tab-actions';
import {
  mapDashboardWidgets,
  withDashboardSections,
} from '@lumiere/ui/lib/dashboard-sections';
import { withInlineEdits } from '@lumiere/ui/lib/with-inline-edits';
import { getRowField, unwrapEntityValue } from '@lumiere/ui/lib/entity-row-values';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import { inlineNumberAtLeast, requiredInlineText } from '@/lib/inline-edit-params';
import { useRequestAssistantDiscountComparison } from '@/lib/erp-ai-context';
import { comparisonProductIds } from '@/lib/product-discount-comparison';

import { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { canUseModuleData, mergeModuleStates, moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { EmptyStateCard } from '@lumiere/ui/components/empty-state-card';
import { Skeleton } from '@lumiere/ui/components/skeleton';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { OwnerQueueScope } from '../../../components/owner-queue-scope';
import { buildWarehouse3DView } from '@lumiere/erp-shared/warehouse-3d-from-api';
import { stockReorderQueue, scopedStockRows, inventoryQuantity } from '@lumiere/erp-shared/replenishment-stock';
import { isOwnerQueue } from '@/lib/owner-queues';
import { useTranslation } from '@lumiere/i18n';
import {
  ModuleView,
  useRBAC,
  FormModal,
  CsvImportModal,
  newProductForm,
  newTransferForm,
  newInventoryAdjustmentForm,
  newStockLocationForm,
  newWarehouseForm,
  editWarehouseForm,
  editProductForm,
  newProductVariantForm,
  assignUserToPickingForm,
  buildPartialDeliveryForm,
  pickingRowActions,
  newQualityAlertForm,
  assignQualityAlertForm,
  solveQualityAlertForm,
  serialDetailForm,
  lotDetailForm,
  newTraceabilityRecordForm,
  newTraceabilityReportForm,
  newProductCategoryForm,
  newStockQuantForm,
  newWarehouse3dZoneForm,
  newProductSupplierLineForm,
  newProductPackagingForm,
  MissingOrganization,
  mergeSelectOptionsForFields,
  csvImportForm,
  ImportAssistantWizard,
  Button,
  productsTableConfig,
  productDetailConfig,
  productStatusBadges,
  stockQuantsTableConfig,
  stockQuantDetailConfig,
  stockLocationDetailConfig,
  transfersTableConfig,
  transferDetailConfig,
  transferStatusBadges,
  runRecordActionForRows,
  stockMovesTableConfig,
  EntityRecordSheet,
  EntityView,
  type TimeRangeValue,
  timeRangeToMs,
} from '@lumiere/ui';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { useErpSession } from '@lumiere/erp-session';
import { formNumber, formText, recordOptions, useFormDialog } from '@lumiere/ui';
import type {
  EntityTableConfig,
  EntityViewConfig,
  EntityRecordSheetConfig,
  FormConfig,
  FormField,
  ModuleConfig,
} from '@lumiere/ui';
import { inventoryModuleConfig } from '@/lib/module-dashboard-configs';
import { useModuleTab } from '@/hooks/use-module-tab';
import { recordOptions as linkedRecordOptions, withLinkedPickers } from '@/lib/linked-options';
import {
  ProductPackagingTab,
  ProductVariantsTab,
  ProductVendorPricesTab,
} from './product-record-read-tabs';
import { packagingOptionLabel, vendorPriceOptionLabel } from './product-record-tabs';
import {
  PRODUCT_CATALOG_TAB_IDS,
  productCatalogCategoryRows,
  productCatalogDetail,
  productCatalogRows,
  productCatalogTable,
  productCatalogWorkspace,
} from './product-catalog';
import { prepareProductCreate } from './product-create';
import { warehouseSetup, withWarehouseSetup } from './warehouse-setup';
import { WarehouseSetupNotice } from './warehouse-setup-notice';
import {
  STOCK_LOCATION_FILTER_KEY,
  WAREHOUSE_TAB_IDS,
  inventoryOperationalTable,
  warehouseDataStates,
  warehouseRows,
  warehouseTransferRows,
  warehouseStockDetail,
  warehouseWorkspace,
} from './warehouse-workspace';

import { useInventoryModuleSubscription } from '@/lib/module-subscription-hooks';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { usePickingWorkflow } from '@lumiere/query-hooks/hooks/picking-workflow';
import { useStockQuantWorkflow } from '@lumiere/query-hooks/hooks/stock-quant-workflow';

import { useSerialBlockWorkflow } from '@lumiere/query-hooks/hooks/serial-block-workflow';
import {
  normalizedTag,
  planPartialDelivery,
} from '@lumiere/erp-workflows';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { moduleHistoryTimestampMs } from '@lumiere/ui/lib/module-history-filter';
import { currencyCodeMap, type KpiTileDef } from '@lumiere/ui/lib/kpi-tiles';
import { isReadyTransfer, isWaitingTransfer, transferKpis } from './transfer-kpis';
import { completedTransferCounts, inventoryCategoryCounts, inventoryStockValue, stockCategoriesByProduct } from './inventory-dashboard-data';
import { groupBy } from '@/lib/utils';
import { listRouteFromQuery, recordHrefWithListRoute } from '@/lib/record-list-route';
import { transferRecordHref } from './transfer-record';
import { isStockMoveDestination, stockQuantMoveInput } from './stock-quant-move-model';
import { SerialBlockRecordAction, trackingDetailConfig } from './tracking-record-sheet';

import {
  useProducts,
  useProductCategories,
  useUoms,
  useStockQuants,
  useStockPickings,
  useWarehouses,
  useInventoryAdjustments,
  useStockLocations,
  useProductionLots,
  useQualityChecks,
  useQualityAlerts,
  useQualityTeams,
  useStockCycleCounts,
  usePickingWaves,
  useStockPackages,
  useWarehouseTasks,
  useStockRoutes,
  useStockRules,
  useStockMoves,
  useStockProductionSerials,
  useInventoryValuations,
  useReplenishmentRules,
  useBarcodeRules,
  useAdjustmentReasons,
  useBarcodeNomenclatures,
  useSerialLotTraceability,
  useStockTraceabilityReports,
  useInventoryExceptionsShortAtp,
  useInventoryExceptionsExpiredLots,
  useInventoryExceptionsOpenQc,
  useCreateProduct,
  useUpdateProduct,
  useDeleteProduct,
  useCreateProductVariant,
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
  useWarehouse3DZones,
  useOrgUsers,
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
  useProductPackagings,
  useProductSupplierInfos,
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
  useStockInventories,
} from '@lumiere/query-hooks/hooks/inventory';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useCompanies } from '@lumiere/query-hooks/hooks/organization-company';
import { operatingCompanyCurrencyCode } from '@/lib/operating-company-currency';
import { useIotDevices } from '@lumiere/query-hooks/hooks/iot';
import { usePricelists, type ProductPricelist } from '@lumiere/query-hooks/hooks/sales';
import { useContacts } from '@lumiere/query-hooks/hooks/crm';
import { useDocuments } from '@lumiere/query-hooks/hooks/documents';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { inventoryProductPrimaryLabel } from '@lumiere/stdb/read-models';

import type { ScalarId } from './inventory-tab-actions';

/** Swaps number fields that ask for a record id for searchable pickers (via `withLinkedPickers`). */
function recordPickerFields(
  fields: FormField[],
  options: Record<string, ReturnType<typeof linkedRecordOptions>>,
): FormField[] {
  const picked = withLinkedPickers(
    { id: 'record-picker', title: '', sections: [{ id: 'main', fields }] } as FormConfig,
    options,
  );
  return picked.sections[0].fields;
}

import { rowState } from './inventory-tab-actions';

type InventoryCsvImportKind =
  | 'uomCategory'
  | 'uom'
  | 'productCategory'
  | 'product'
  | 'productVariant'
  | 'warehouse'
  | 'stockLocation'
  | 'stockQuant'
  | 'lot';

import {
  pricelistRowsToSelectOptions,
  currencyOptionsFromRows,
  pickingTypeOptionsFromTransfers,
  locationOptionsFromQuantsAndTransfers,
  productRowsToSelectOptions,
  productCategoryRowsToSelectOptions,
  productTemplateRowsToSelectOptions,
  uomRowsToSelectOptions,
  contactRowsToVendorSelectOptions,
  documentRowsToSelectOptions,
  stockSerialRowsToSelectOptions,
  stockLotRowsToSelectOptions,
  stockLocationRowsToSelectOptions,
  warehouseRowsToSelectOptions,
  stockMoveRowsToSelectOptions,
} from '@/lib/form-lookup';
import {
  CheckCircle,
  ListChecks,
  Package,
  Pencil,
  Plus,
  Trash2,
  UserCircle2,
  UserPlus,
  XCircle,
  PackageOpen,
  FolderTree,
  Route,
  ClipboardList,
  Play,
  Sparkles,
} from 'lucide-react';
import { useCompanyHandoff } from "@/lib/use-company-handoff";
import { warehouseSetupAccess } from "@/lib/warehouse-choice";
import { buildCreateWarehouseParamsFromTemplate, buildFirstWarehouseParams } from '@/lib/warehouse-create-params';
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
import { withDefaultsFromRow } from '@/lib/prefill-form-config';

import {
  CycleCountWizard,
  LocationHierarchyPanel,
  useQualityAlertTableConfig,
} from './cycle-count-wizard';
import { buildEntitySelection } from '@lumiere/query-hooks/ai-ui-context';
import { useOpenErpAiChat } from '@/lib/erp-ai-context';
import { AskAboutRecordButton } from '../../../components/ask-about-record-button';
import type {
  Product,
  StockQuant,
  StockPicking,
  Uom,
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
import { parseStrictU64, scalarToU64 } from '@lumiere/erp-shared/u64';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@lumiere/ui/components/select';

function InventoryViewLoading() {
  const { t } = useTranslation();
  return (
    <div role="status" className="space-y-(--section-gap)">
      <span className="sr-only">{t('common.loading')}</span>
      <Skeleton aria-hidden="true" className="h-6 w-48" />
      <Skeleton aria-hidden="true" className="h-40 w-full" />
    </div>
  );
}

const StockAvailabilityPanel = dynamic(
  () => import('./stock-availability-panel').then((module) => module.StockAvailabilityPanel),
  { loading: InventoryViewLoading },
);

const ProductPerformancePanel = dynamic(
  () => import('./product-performance-panel').then((module) => module.ProductPerformancePanel),
  { loading: InventoryViewLoading },
);

// WarehouseViewer uses Three.js — must be loaded client-side only, imported directly to avoid SSR barrel evaluation
const WarehouseViewer = dynamic(
  () => import('@lumiere/ui/stock-3d/warehouse-viewer'),
  {
    ssr: false,
    loading: InventoryViewLoading,
  },
);

const INVENTORY_OPERATIONAL_LISTS = new Set([
  'stock',
  'transfers',
  'stock-moves',
  'lots',
  'serials',
  'cycle-counts',
  'quality',
]);
const NO_REFERENCE_ROWS: readonly EntityRow[] = [];

interface InventoryClientProps {
  /** Bounded workspaces reuse Inventory's existing commands, forms and dialogs. */
  workspace?: 'inventory' | 'products' | 'warehouse';
  initialProducts?: Product[];
  initialPricelists?: ProductPricelist[];
  initialUoms?: Uom[];
  organizationId?: number;
}

type InventoryClientLoadedProps = Omit<
  InventoryClientProps,
  'organizationId'
> & {
  organizationId: number;
  operatingCompanyId: bigint;
};

export function InventoryClient(props: InventoryClientProps) {
  const { t } = useTranslation();
  const { identity, organizationId: sessionOrganizationId, activeCompanyReady } = useErpSession();
  const companyId = useDefaultOperatingCompanyBigInt(props.organizationId);
  const switchingCompany = useCompanyHandoff();
  if (!hasValidOrganizationId(props.organizationId)) return <MissingOrganization />;
  if (switchingCompany || !activeCompanyReady || sessionOrganizationId !== props.organizationId) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">{t('common.loading')}</p>;
  }
  if (!companyId) {
    return <p role="status" className="p-4 text-sm text-muted-foreground">{t('financeReview.selectCompany', { defaultValue: 'Select a company' })}</p>;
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

function runPickingWorkflowActionForRows(
  action: {
    execute(
      recordId: string,
      context?: { navigateToNext?: boolean },
    ): Promise<unknown>;
  },
  rows: ReadonlyArray<{ id?: unknown }>,
): void {
  const navigateToNext = rows.length === 1;
  for (const row of rows) {
    if (row.id == null) continue;
    action
      .execute(String(row.id), { navigateToNext })
      .catch(() => undefined);
  }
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
  const readEnabled = (resource: string) => isInventoryWorkspaceReadEnabled(workspace, resource);
  const { t, i18n } = useTranslation();
  const { checkPermission, permissionsReady, currentUser } = useRBAC();
  const { identity, activeCompanyId, organizationId: sessionOrganizationId } = useErpSession();
  const { askForm, cancelForm, formDialog } = useFormDialog();
  const { orgId } = orgBigInts(organizationId);
  const [quickActionForm, setQuickActionForm] = useState<{
    form: FormConfig;
    action: string;
    history?: StockDraft;
  } | null>(null);
  const [editProductRow, setEditProductRow] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [renameCategoryRow, setRenameCategoryRow] = useState<{ id: ScalarId; name: string } | null>(null);
  const renameCategory = useRenameProductCategory(orgId);
  const renameCategoryEpoch = useRef(0);
  useEffect(() => { renameCategoryEpoch.current++; setRenameCategoryRow(null); }, [identity, sessionOrganizationId, organizationId, operatingCompanyId]);
  const [variantProductId, setVariantProductId] = useState<ScalarId | null>(
    null,
  );
  const [editWarehouseRow, setEditWarehouseRow] = useState<Record<
    string,
    unknown
  > | null>(null);
  const [assignPickingId, setAssignPickingId] = useState<ScalarId | null>(null);
  const [moveQuantRow, setMoveQuantRow] = useState<StockQuant | null>(null);
  const [moveQuantError, setMoveQuantError] = useState<string | null>(null);
  const [partialTransferPicking, setPartialTransferPicking] =
    useState<StockPicking | null>(null);
  const [partialTransferError, setPartialTransferError] = useState<string | null>(null);
  const [assignQualityAlertId, setAssignQualityAlertId] =
    useState<ScalarId | null>(null);
  const [solveQualityAlertId, setSolveQualityAlertId] =
    useState<ScalarId | null>(null);
  // Sync the active tab with `?tab=` so record links (e.g. a receipt's
  // `/inventory?tab=transfers&filter=id:…`) land on the right tab.
  const inventoryTabIds = useMemo(
    () => workspace === 'products' ? [...PRODUCT_CATALOG_TAB_IDS] : workspace === 'warehouse' ? WAREHOUSE_TAB_IDS.filter((tab) => canReadBackfill || tab !== moduleBackfillTabs.warehouse) : [
      ...inventoryModuleConfig(t).tabs.map((tab) => tab.id),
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
  const openTransferHref = useCallback((transfer: Parameters<typeof transferRecordHref>[0]) => {
    const href = transferRecordHref(transfer);
    return href && recordHrefWithListRoute(href, transfersReturnHref);
  }, [transfersReturnHref]);
  const router = useRouter();
  const catalogScope = `${identity ?? 'anonymous'}:${sessionOrganizationId ?? 'no-organization'}:${organizationId}:${operatingCompanyId}`;
  const [catalogReviewSelection, setCatalogReviewSelection] = useState<{ scope: string; ids: string[] } | null>(null);
  const catalogReviewRequested = workspace === 'products' && activeTab === 'products'
    && searchParams.get(CATALOG_QUALITY_REVIEW_PARAM) === '1';
  const openCatalogReview = useCallback((rows: EntityRow[]) => {
    const ids = rows.flatMap((row) => {
      const id = catalogQualityProductId(row.id);
      return id ? [id] : [];
    });
    setCatalogReviewSelection({ scope: catalogScope, ids });
    router.replace(catalogQualityReviewHref(searchParams.toString(), true), { scroll: false });
  }, [catalogScope, router, searchParams]);
  const closeCatalogReview = useCallback(() => {
    setCatalogReviewSelection(null);
    router.replace(catalogQualityReviewHref(searchParams.toString(), false), { scroll: false });
  }, [router, searchParams]);
  const lowStockQueue = workspace === 'warehouse' && isOwnerQueue('lowStockProducts', activeTab, searchParams.get('ownerQueue'));
  const [wizardCycleCountId, setWizardCycleCountId] = useState<ScalarId | ''>(
    '',
  );
  const [createQualityAlertOpen, setCreateQualityAlertOpen] = useState(false);
  const [supplierLineProductId, setSupplierLineProductId] =
    useState<ScalarId | null>(null);
  const [packagingProductId, setPackagingProductId] = useState<ScalarId | null>(
    null,
  );
  const [csvKind, setCsvKind] = useState<InventoryCsvImportKind | null>(null);
  const [dashboardTimeRange, setDashboardTimeRange] =
    useState<TimeRangeValue>('30d');
  const openErpAiChat = useOpenErpAiChat();
  const requestDiscountComparison = useRequestAssistantDiscountComparison();

  const productsRead = moduleCollection(useProducts(orgId, initialProducts, readEnabled('products')));
  const products = productsRead.rows;
  const productsLoading = productsRead.state.status === 'loading';
  const productCategoriesRead = moduleCollection(useProductCategories(orgId, undefined, readEnabled('product-categories') || activeTab === 'cycle-wizard', operatingCompanyId));
  const productCategories = productCategoriesRead.rows;
  const uomsRead = moduleCollection(useUoms(orgId, initialUoms, readEnabled('uoms')));
  const uoms = uomsRead.rows;
  const { data: stockInventories = [] } = useStockInventories(orgId, undefined, readEnabled('stock-inventories'), operatingCompanyId);
  const { data: iotDevices = [] } = useIotDevices(orgId);
  const stockQuantsRead = moduleCollection(useStockQuants(orgId, undefined, readEnabled('stock-quants'), operatingCompanyId));
  const stockQuants = stockQuantsRead.rows;
  const stockQuantsLoading = stockQuantsRead.state.status === 'loading';
  const transfersRead = moduleCollection(useStockPickings(orgId, undefined, readEnabled('stock-pickings'), operatingCompanyId));
  const transfers = transfersRead.rows;
  const transfersLoading = transfersRead.state.status === 'loading';
  const warehousesRead = moduleCollection(useWarehouses(orgId, undefined, readEnabled('warehouses'), operatingCompanyId));
  const warehouses = warehousesRead.rows;
  const adjustmentsQuery = useInventoryAdjustments(orgId, undefined, readEnabled('inventory-adjustments'), operatingCompanyId);
  const adjustmentsRead = moduleCollection(adjustmentsQuery);
  const adjustments = adjustmentsRead.rows;
  const locationsRead = moduleCollection(useStockLocations(orgId, undefined, readEnabled('stock-locations'), operatingCompanyId));
  const locations = locationsRead.rows;
  const referenceProducts = productsRead.state.status === 'ready' ? products : NO_REFERENCE_ROWS;
  const referenceCategories = productCategoriesRead.state.status === 'ready' ? productCategories : NO_REFERENCE_ROWS;
  const referenceLocations = locationsRead.state.status === 'ready' ? locations : NO_REFERENCE_ROWS;
  const referenceUoms = uomsRead.state.status === 'ready' ? uoms : NO_REFERENCE_ROWS;
  const showCatalogReview = catalogReviewRequested && productsRead.state.status === 'ready'
    && permissionsReady !== false && checkPermission('product', 'read').allowed;
  const catalogReviewRows = useMemo(
    () => showCatalogReview ? productCatalogRows(referenceProducts, referenceCategories, referenceUoms) : NO_REFERENCE_ROWS,
    [showCatalogReview, referenceProducts, referenceCategories, referenceUoms],
  );
  const setup = warehouseSetup({
    organizationId: orgId,
    companyId: operatingCompanyId,
    warehouses,
    locations,
    warehouseState: warehousesRead.state,
    locationState: locationsRead.state,
  });
  const lotsRead = moduleCollection(useProductionLots(orgId, undefined, readEnabled('stock-production-lots'), operatingCompanyId));
  const lots = lotsRead.rows;
  const serialsRead = moduleCollection(useStockProductionSerials(orgId, undefined, readEnabled('stock-production-serials'), operatingCompanyId));
  const serials = serialsRead.rows;
  const qualityChecksRead = moduleCollection(useQualityChecks(orgId, undefined, readEnabled('quality-checks'), operatingCompanyId));
  const qualityChecks = qualityChecksRead.rows;
  const qualityAlertsRead = moduleCollection(useQualityAlerts(orgId, undefined, activeTab === 'quality-alerts' && readEnabled('quality-alerts'), operatingCompanyId));
  const qualityAlerts = qualityAlertsRead.rows;
  const { data: qualityTeams = [] } = useQualityTeams(orgId, undefined, readEnabled('quality-teams') || activeTab === 'cycle-wizard');
  const cycleCountsRead = moduleCollection(useStockCycleCounts(orgId, undefined, readEnabled('stock-cycle-counts'), operatingCompanyId));
  const cycleCounts = cycleCountsRead.rows;
  const pickingWavesRead = moduleCollection(usePickingWaves(orgId, undefined, readEnabled('picking-waves'), operatingCompanyId));
  const pickingWaves = pickingWavesRead.rows;
  const stockPackagesRead = moduleCollection(useStockPackages(orgId, undefined, readEnabled('stock-packages'), operatingCompanyId));
  const stockPackages = stockPackagesRead.rows;
  const warehouseTasksRead = moduleCollection(useWarehouseTasks(orgId, undefined, readEnabled('warehouse-tasks'), operatingCompanyId));
  const warehouseTasks = warehouseTasksRead.rows;
  const stockRoutesRead = moduleCollection(useStockRoutes(orgId, undefined, readEnabled('stock-routes'), operatingCompanyId));
  const stockRoutes = stockRoutesRead.rows;
  const stockRulesRead = moduleCollection(useStockRules(orgId, undefined, readEnabled('stock-rules'), operatingCompanyId));
  const stockRules = stockRulesRead.rows;
  const stockMovesRead = moduleCollection(useStockMoves(orgId, undefined, readEnabled('stock-moves'), operatingCompanyId));
  const stockMoves = stockMovesRead.rows;
  const inventoryValuationsRead = moduleCollection(useInventoryValuations(orgId, undefined, readEnabled('inventory-valuations'), operatingCompanyId));
  const inventoryValuations = inventoryValuationsRead.rows;
  const replenishmentRulesListRead = moduleCollection(useReplenishmentRules(orgId, undefined, readEnabled('replenishment-rules'), operatingCompanyId));
  const replenishmentRulesList = replenishmentRulesListRead.rows;
  const barcodeRulesRead = moduleCollection(useBarcodeRules(orgId, undefined, readEnabled('barcode-rules')));
  const barcodeRules = barcodeRulesRead.rows;
  const adjustmentReasonsRead = moduleCollection(useAdjustmentReasons(orgId, undefined, readEnabled('adjustment-reasons')));
  const adjustmentReasons = adjustmentReasonsRead.rows;
  const barcodeNomenclaturesRead = moduleCollection(useBarcodeNomenclatures(orgId, undefined, readEnabled('barcode-nomenclatures')));
  const barcodeNomenclatures = barcodeNomenclaturesRead.rows;
  const serialLotTraceabilityRead = moduleCollection(useSerialLotTraceability(orgId, undefined, readEnabled('serial-lot-traceability')));
  const serialLotTraceability = serialLotTraceabilityRead.rows;
  const stockTraceabilityReportsRead = moduleCollection(useStockTraceabilityReports(orgId, undefined, readEnabled('stock-traceability-reports'), operatingCompanyId));
  const stockTraceabilityReports = stockTraceabilityReportsRead.rows;
  const shortAtpExceptionsRead = moduleCollection(useInventoryExceptionsShortAtp(orgId, undefined, readEnabled('inventory-exceptions-short-atp'), operatingCompanyId));
  const shortAtpExceptions = shortAtpExceptionsRead.rows;
  const expiredLotExceptionsRead = moduleCollection(useInventoryExceptionsExpiredLots(orgId, undefined, readEnabled('inventory-exceptions-expired-lots'), operatingCompanyId));
  const expiredLotExceptions = expiredLotExceptionsRead.rows;
  const openQcExceptionsRead = moduleCollection(useInventoryExceptionsOpenQc(orgId, undefined, readEnabled('inventory-exceptions-open-qc'), operatingCompanyId));
  const openQcExceptions = openQcExceptionsRead.rows;
  const { data: orgUsers = [] } = useOrgUsers();
  const pricelistsRead = moduleCollection(usePricelists(orgId, initialPricelists));
  const pricelists = pricelistsRead.rows;
  const currenciesRead = moduleCollection(useCurrencies());
  const currencyRows = currenciesRead.rows;
  const companiesRead = moduleCollection(useCompanies(organizationId, workspace === 'inventory'));
  const companyCurrency = operatingCompanyCurrencyCode(currencyRows, companiesRead.rows, operatingCompanyId);
  const { data: contacts = [] } = useContacts(orgId);
  const { data: productSupplierInfos = [] } = useProductSupplierInfos(orgId, readEnabled('product-supplier-infos'));
  const { data: productPackagings = [] } = useProductPackagings(orgId, readEnabled('product-packagings'));
  const { data: erpDocuments = [] } = useDocuments(orgId);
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

  const pricelistFieldOptions = useMemo(() => {
    const fromApi = pricelistRowsToSelectOptions(pricelists);
    if (fromApi.length > 0) return fromApi;
    return [
      { value: '', label: t('common.lookup.noPricelists'), disabled: true },
    ];
  }, [pricelists, t]);

  const categoryFieldOptions = useMemo(() => {
    const fromApi = productCategoryRowsToSelectOptions(productCategories);
    if (fromApi.length > 0) return fromApi;
    return [
      { value: '', label: t('common.lookup.noCategories'), disabled: true },
    ];
  }, [productCategories, t]);

  const uomFieldOptions = useMemo(() => {
    const fromApi = uomRowsToSelectOptions(uoms);
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
  }, [uoms, t]);

  const uomPoFieldOptions = useMemo(() => {
    const base = uomRowsToSelectOptions(uoms);
    if (base.length === 0)
      return [{ value: '', label: t('common.lookup.noUoms'), disabled: true }];
    return [
      {
        value: '',
        label: t('inventory.forms.newProduct.fields.uomPoSameAsSales'),
      },
      ...base,
    ];
  }, [uoms, t]);

  const productSelectOptions = useMemo(() => {
    const fromApi = productRowsToSelectOptions(products);
    if (fromApi.length > 0) return fromApi;
    return [
      { value: '', label: t('common.lookup.noProducts'), disabled: true },
    ];
  }, [products, t]);

  const productTemplateSelectOptions = useMemo(
    () =>
      productTemplateRowsToSelectOptions(products as Record<string, unknown>[]),
    [products],
  );

  const vendorSelectOptions = useMemo(() => {
    const fromApi = contactRowsToVendorSelectOptions(
      contacts as Record<string, unknown>[],
    );
    if (fromApi.length > 0) return fromApi;
    return [{ value: '', label: t('common.lookup.noVendors'), disabled: true }];
  }, [contacts, t]);

  const vendorNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts as Record<string, unknown>[]) {
      const name = String(contact.displayName ?? contact.name ?? '').trim();
      if (contact.id != null && name) map.set(String(contact.id), name);
    }
    return map;
  }, [contacts]);

  const documentSelectOptions = useMemo(
    () =>
      documentRowsToSelectOptions(erpDocuments as Record<string, unknown>[]),
    [erpDocuments],
  );

  const serialSelectOptions = useMemo(
    () => stockSerialRowsToSelectOptions(serials as Record<string, unknown>[]),
    [serials],
  );

  const lotSelectOptions = useMemo(
    () => stockLotRowsToSelectOptions(lots as Record<string, unknown>[]),
    [lots],
  );

  const stockMoveSelectOptions = useMemo(
    () => stockMoveRowsToSelectOptions(stockMoves as Record<string, unknown>[]),
    [stockMoves],
  );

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

  const transferFieldOptions = useMemo(() => {
    const picking = pickingTypeOptionsFromTransfers(transfers);
    const locs = locationOptionsFromQuantsAndTransfers(stockQuants, transfers);
    const emptyPicking =
      picking.length > 0
        ? picking
        : [
            {
              value: '',
              label: t('common.lookup.noStockMoves'),
              disabled: true,
            },
          ];
    const emptyLocs =
      locs.length > 0
        ? locs
        : [
            {
              value: '',
              label: t('common.lookup.noStockMoves'),
              disabled: true,
            },
          ];
    return { picking, locs, emptyPicking, emptyLocs };
  }, [transfers, stockQuants, t]);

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
        partnerIds: linkedRecordOptions(contacts, (contact) => contact.displayName ?? contact.name),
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

  const adjustmentFieldOptions = useMemo(() => {
    const prod = productRowsToSelectOptions(products);
    const locs = locationOptionsFromQuantsAndTransfers(stockQuants, transfers);
    return {
      product:
        prod.length > 0
          ? prod
          : [
              {
                value: '',
                label: t('common.lookup.noProducts'),
                disabled: true,
              },
            ],
      location:
        locs.length > 0
          ? locs
          : [
              {
                value: '',
                label: t('common.lookup.noStockMoves'),
                disabled: true,
              },
            ],
    };
  }, [products, stockQuants, transfers, t]);

  const adjustmentFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newInventoryAdjustmentForm(t), {
        productId: adjustmentFieldOptions.product,
        locationId: adjustmentFieldOptions.location,
      }),
    [t, adjustmentFieldOptions],
  );

  const createProduct = useCreateProduct(orgId);
  const createStockPicking = useCreateStockPicking(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const createInventoryAdjustment = useCreateInventoryAdjustment(orgId);

  const createStockLocation = useCreateStockLocation(orgId, workspace === 'warehouse' ? operatingCompanyId : undefined);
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

  const locationParentOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return [
      {
        value: '',
        label: t('inventory.forms.newStockLocation.fields.parentNone'),
      },
      ...opts,
    ];
  }, [locations, t]);

  const stockLocationFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newStockLocationForm(t), {
        parentLocationId: locationParentOptions,
      }),
    [t, locationParentOptions],
  );

  const warehouseTemplateOptions = useMemo(() => {
    if (setup.templates.length === 0)
      return [
        { value: '', label: t('common.lookup.noWarehouses'), disabled: true },
      ];
    return setup.templates.map((w) => ({
      value: String(w.id),
      label: `${String(w.name ?? '')} (${String(w.code ?? w.id)})`,
    }));
  }, [setup.templates, t]);

  const setupAccess = warehouseSetupAccess(checkPermission);
  const warehouseCreateReady = permissionsReady !== false && setupAccess.warehouse &&
    (setup.status === 'ready' || setup.status === 'first-warehouse');
  const warehouseFormConfig = useMemo(() => {
    const form = mergeSelectOptionsForFields(newWarehouseForm(t), {
      templateWarehouseId: warehouseTemplateOptions,
    });
    if (setup.status !== 'first-warehouse') return form;
    return {
      ...form,
      description: t('inventory.warehouseSetup.first-warehouse'),
      sections: form.sections.map(section => ({
        ...section,
        fields: section.fields.map(field => {
          if (field.type === 'checkbox' && field.name === 'active') return { ...field, defaultValue: true };
          if (field.type !== 'select' || field.name !== 'templateWarehouseId') return field;
          return {
            ...field,
            id: 'lotStockId',
            name: 'lotStockId',
            label: t('inventory.warehouseSetup.stockLocation'),
            options: (setup.stockLocations ?? []).map(row => ({ value: String(row.id), label: String(row.name ?? row.id) })),
          };
        }),
      })),
    };
  }, [setup.status, setup.stockLocations, t, warehouseTemplateOptions]);

  const assignUserFieldOptions = useMemo(() => {
    const rows = orgUsers as Record<string, unknown>[];
    const opts = rows
      .map((u) => {
        const id = String(u.identity ?? u.userIdentity ?? '');
        if (!id) return null;
        return {
          value: id,
          label: String(u.name ?? u.email ?? u.username ?? id).slice(0, 80),
        };
      })
      .filter((x): x is { value: string; label: string } => x != null);
    return [{ value: '', label: '—' }, ...opts];
  }, [orgUsers]);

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

  const qualityTeamOptions = useMemo(
    () =>
      qualityTeams.map((team) => ({
        value: String(team.id ?? ''),
        label: String(
          team.name ??
            team.id ??
            '',
        ),
      })),
    [qualityTeams],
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

  const qcLocationOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return [
      { value: '', label: t('inventory.forms.editWarehouse.fields.qcStockLocNone') },
      ...opts,
    ];
  }, [locations, t]);

  const editWarehouseModalConfig = useMemo(() => {
    const base = mergeSelectOptionsForFields(editWarehouseForm(t), {
      whQcStockLocId: qcLocationOptions,
    });
    if (!editWarehouseRow) return base;
    return withDefaultsFromRow(base, editWarehouseRow);
  }, [t, editWarehouseRow, qcLocationOptions]);

  const stockScope = useMemo(() => ({ organizationId: orgId, companyId: operatingCompanyId }), [orgId, operatingCompanyId]);
  const [warehouseSelection, setWarehouseSelection] = useState<{ warehouseId: string; locationId?: string }>();
  const [warehouseLotId, setWarehouseLotId] = useState<string | null>(null);
  const activeWarehouses = useMemo(
    () => scopedStockRows(warehouses, stockScope).filter(
      (warehouse) => warehouse.active !== false && warehouse.isActive !== false,
    ), [warehouses, stockScope],
  );
  const selectedWarehouse = activeWarehouses.find((warehouse) => String(warehouse.id) === warehouseSelection?.warehouseId)
    ?? (activeWarehouses.length === 1 ? activeWarehouses[0] : undefined);
  useEffect(() => setWarehouseLotId(null), [catalogScope, selectedWarehouse?.id, activeTab]);
  const warehouseZonesRead = moduleCollection(useWarehouse3DZones(orgId, operatingCompanyId, workspace === 'inventory' && activeTab === '3d-view'));
  const warehouseViewerState = mergeModuleStates([
    warehousesRead.state, warehouseZonesRead.state, locationsRead.state,
    stockQuantsRead.state, productsRead.state, productCategoriesRead.state, replenishmentRulesListRead.state,
  ]);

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

  const createAdjustmentReason = useCreateAdjustmentReason(
    orgId,
    operatingCompanyId,
  );

  const blockSerial = useSerialBlockWorkflow(orgId, workflowSurface, operatingCompanyId);
  const canBlockSerial = permissionsReady !== false && checkPermission('stock_production_serial', 'write').allowed;
  const serialRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    statusKey: 'state',
    detailConfig: trackingDetailConfig(serialDetailForm(t), t),
    auditTableName: 'stock_production_serial',
    actions: (record, closeRecord) => {
      const locked = unwrapEntityValue(getRowField(record, 'isLocked'));
      const serialId = parseStrictU64(getRowField(record, 'id'));
      if (!canBlockSerial || locked === true || serialId == null || serialId === 0n) return null;
      return (
        <SerialBlockRecordAction
          key={String(serialId)}
          serialId={String(serialId)}
          pending={blockSerial.isPending}
          block={blockSerial.block}
          closeRecord={closeRecord}
        />
      );
    },
  }), [t, canBlockSerial, blockSerial.block, blockSerial.isPending]);
  const lotRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    detailConfig: trackingDetailConfig(lotDetailForm(t), t),
    auditTableName: 'stock_production_lot',
  }), [t]);
  const canReadLotTrace = permissionsReady !== false && checkPermission('serial_lot_traceability', 'read').allowed;
  const warehouseLotRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    ...lotRecordSheet,
    actions: canReadLotTrace ? (record, close) => {
      const lotId = parseStrictU64(getRowField(record, 'id'));
      if (!lotId) return null;
      return (
        <Button type="button" size="sm" variant="outline" onClick={() => {
          close();
          navigateToTab('traceability-records', { key: 'lotId', value: String(lotId) });
        }}>
          {t('ui.stock3d.details.openLotHistory')}
        </Button>
      );
    } : undefined,
  }), [lotRecordSheet, canReadLotTrace, navigateToTab, t]);

  const createTraceabilityRecord = useCreateTraceabilityRecord(
    orgId,
    operatingCompanyId,
  );
  const createTraceabilityReport = useCreateTraceabilityReport(
    orgId,
    operatingCompanyId,
  );
  const runTraceabilityReport = useRunTraceabilityReport(
    orgId,
    operatingCompanyId,
  );

  // Replenishment hooks
  const createReplenishmentRule = useCreateReplenishmentRule(
    orgId,
    operatingCompanyId,
  );

  // Picking wave hooks
  const createPickingWave = useCreatePickingWave(orgId, operatingCompanyId);

  // Product category hooks
  const createProductCategory = useCreateProductCategory(
    orgId,
    operatingCompanyId,
  );
  const updateProductCategory = useUpdateProductCategory(
    orgId,
    operatingCompanyId,
  );
  const deleteProductCategory = useDeleteProductCategory(
    orgId,
    operatingCompanyId,
  );

  // Stock routes and rules hooks
  const createStockRoute = useCreateStockRoute(orgId, operatingCompanyId);
  const updateStockRoute = useUpdateStockRoute(orgId, operatingCompanyId);

  const createStockRule = useCreateStockRule(orgId, operatingCompanyId);
  const updateStockRule = useUpdateStockRule(orgId, operatingCompanyId);

  // Warehouse task hooks
  const createWarehouseTask = useCreateWarehouseTask(orgId, operatingCompanyId);

  const openQualityAlert = useOpenQualityAlert(
    orgId,
    operatingCompanyId,
  );
  const solveQualityAlert = useSolveQualityAlert(
    orgId,
    operatingCompanyId,
  );

  const createStockQuant = useCreateStockQuant(orgId, {
    companyId: operatingCompanyId ?? undefined,
  });
  const updateStockQuantQuantity = useUpdateStockQuantQuantity(
    orgId,
    operatingCompanyId,
  );

  const updateProductVariant = useUpdateProductVariant(
    orgId,
    operatingCompanyId,
  );
  const updateProductInventoryData = useUpdateProductInventoryData(
    orgId,
    operatingCompanyId,
  );
  const updateProductPricing = useUpdateProductPricing(
    orgId,
    operatingCompanyId,
  );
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

  // Field labels for the action dialogs below.
  const lbl = useMemo(
    () => ({
      product: t('inventory.byRecord.product', { defaultValue: 'Product' }),
      uom: t('inventory.byRecord.uom', { defaultValue: 'Unit of measure' }),
      fromUom: t('inventory.byRecord.fromUom', { defaultValue: 'From unit' }),
      toUom: t('inventory.byRecord.toUom', { defaultValue: 'To unit' }),
      category: t('inventory.byRecord.uomCategory', { defaultValue: 'Category' }),
      sourceLocation: t('inventory.byRecord.sourceLocation', { defaultValue: 'Source location' }),
      destLocation: t('inventory.byRecord.destLocation', { defaultValue: 'Destination location' }),
      location: t('inventory.byRecord.location', { defaultValue: 'Location' }),
      quarantineLocation: t('inventory.byRecord.quarantineLocation', { defaultValue: 'Quarantine location' }),
      inventory: t('inventory.byRecord.inventoryCount', { defaultValue: 'Inventory count' }),
      device: t('inventory.byRecord.device', { defaultValue: 'IoT device' }),
      rule: t('inventory.byRecord.barcodeRule', { defaultValue: 'Barcode rule' }),
      status: t('inventory.byRecord.status', { defaultValue: 'Status' }),
      failReason: t('inventory.byRecord.failReason', { defaultValue: 'Reason for failure' }),
      whatsappAccount: t('inventory.byRecord.whatsappAccountId', { defaultValue: 'WhatsApp account ID' }),
      qualityRating: t('inventory.byRecord.qualityRating', { defaultValue: 'Quality rating' }),
    }),
    [t],
  );

  // UoM categories have no list query yet, so offer the categories of the
  // units that already exist, named after their first few units.
  const uomCategoryOptions = useMemo(() => {
    const unitsByCategory = new Map<string, string[]>();
    for (const uom of uoms as Record<string, unknown>[]) {
      const categoryId = String(uom.categoryId ?? uom.category_id ?? '');
      if (categoryId === '') continue;
      unitsByCategory.set(categoryId, [
        ...(unitsByCategory.get(categoryId) ?? []),
        String(uom.name ?? uom.id),
      ]);
    }
    return [...unitsByCategory].map(([value, names]) => ({
      value,
      label: names.slice(0, 3).join(', ') + (names.length > 3 ? '…' : ''),
    }));
  }, [uoms]);

  const stockInventoryOptions = useMemo(
    () =>
      recordOptions(stockInventories as Record<string, unknown>[], (inv) =>
        inv.state
          ? `${String(inv.name ?? `#${inv.id}`)} (${String(inv.state)})`
          : String(inv.name ?? `#${inv.id}`),
      ),
    [stockInventories],
  );

  const iotDeviceOptions = useMemo(
    () =>
      recordOptions(iotDevices as Record<string, unknown>[], (device) =>
        String(device.name ?? `#${device.id}`),
      ),
    [iotDevices],
  );

  const barcodeRuleOptions = useMemo(
    () =>
      recordOptions(barcodeRules as Record<string, unknown>[], (rule) =>
        String(rule.name ?? `#${rule.id}`),
      ),
    [barcodeRules],
  );

  const stockInventoryStateOptions = useMemo(
    () =>
      (['draft', 'confirm', 'validate', 'cancel'] as const).map((state) => ({
        value: state,
        label: t(`inventory.inventoryAdjustments.states.${state}`),
      })),
    [t],
  );

  const warehouseTaskStatusOptions = useMemo(
    () => [
      { value: 'pending', label: t('inventory.byRecord.taskPending', { defaultValue: 'Pending' }) },
      { value: 'in_progress', label: t('inventory.byRecord.taskInProgress', { defaultValue: 'In progress' }) },
      { value: 'done', label: t('inventory.byRecord.taskDone', { defaultValue: 'Done' }) },
      { value: 'cancelled', label: t('inventory.byRecord.taskCancelled', { defaultValue: 'Cancelled' }) },
    ],
    [t],
  );

  const stockOnHandLocationOptions = useMemo(() => {
    const opts = locations.map((loc) => ({
      value: String(loc.id),
      label: String(loc.completeName ?? loc.name ?? loc.id),
    }));
    return opts.length > 0
      ? opts
      : [{ value: '', label: t('common.lookup.noStockMoves'), disabled: true }];
  }, [locations, t]);

  const stockQuantFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newStockQuantForm(t), {
        productId: productRowsToSelectOptions(products),
        locationId: stockOnHandLocationOptions,
      }),
    [t, products, stockOnHandLocationOptions],
  );

  const openCreateProduct = useCallback(
    () =>
      setQuickActionForm({ form: productFormConfig, action: 'createProduct' }),
    [productFormConfig],
  );

  const openCreateTransfer = useCallback(
    () =>
      setQuickActionForm({
        form: transferFormConfig,
        action: 'createStockPicking',
      }),
    [transferFormConfig],
  );

  const openCreateStockQuant = useCallback(
    () =>
      setQuickActionForm({
        form: stockQuantFormConfig,
        action: 'createStockQuant',
      }),
    [stockQuantFormConfig],
  );

  const productLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const product of products) {
      const row = product as Record<string, unknown>;
      map.set(
        String(row.id),
        inventoryProductPrimaryLabel(row) || String(row.name ?? row.id),
      );
    }
    return map;
  }, [products]);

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
          productLabel:
            productLabelById.get(productId) ?? `Product ${productId}`,
          orderedQty: move.productUomQty,
        };
      }),
    );
  }, [
    partialTransferPicking,
    assignedMovesForPartialTransfer,
    productLabelById,
    t,
  ]);

  const locationLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const location of locations) {
      map.set(
        String(location.id),
        String(location.completeName ?? location.name ?? location.id),
      );
    }
    return map;
  }, [locations]);

  const moveQuantFormConfig = useMemo((): FormConfig | null => {
    if (!moveQuantRow) return null;
    const targetOptions = locations
      .filter((location) => isStockMoveDestination(location, moveQuantRow.locationId))
      .map((location) => ({
        value: String(location.id),
        label: String(location.completeName ?? location.name ?? location.id),
      }));
    const available = Number(
      moveQuantRow.availableQuantity ?? moveQuantRow.quantity ?? 0,
    );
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
                        label: t('common.lookup.noStockMoves'),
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

  const productsEntityConfig = useMemo((): EntityViewConfig => {
    const table = productsTableConfig(t, {
      formatProductDisplayName: workspace === 'products' ? undefined : inventoryProductPrimaryLabel,
      onEmptyAction: openCreateProduct,
    });
    const base = workspace === 'warehouse' ? table : productCatalogTable(table, referenceCategories, t);
    const view = base.view as EntityTableConfig;
    return withInlineEdits(
      {
        ...base,
        view: {
          ...view,
          actions: workspace === 'products' && requestDiscountComparison
            ? [...(view.actions ?? []), {
              id: 'compare-discount-room',
              label: t('aiChat.discountComparison.title', { defaultValue: 'Discount room' }),
              requiresSelection: true,
              selection: 'multiple',
              permission: { resource: 'product', action: 'read' },
              isApplicable: (rows) => comparisonProductIds(rows) !== null,
              onClick: (rows) => {
                const ids = comparisonProductIds(rows);
                if (ids) requestDiscountComparison(ids, String(operatingCompanyId));
              },
            }]
            : view.actions,
          emptyState: {
            ...view.emptyState,
            onAction: openCreateProduct,
          },
        },
      },
      {
        name: {
          kind: 'text',
          canEdit: workspace === 'products' ? () => permissionsReady !== false && checkPermission('product', 'write').allowed : undefined,
          save: async (row, value) => {
            const name = requiredInlineText(
              value,
              t('inventory.inlineEdit.nameRequired', { defaultValue: 'A product needs a name' }),
            );
            await updateProduct.mutateAsync({ productId: row.id as string | number, params: { name } });
          },
        },
        standardPrice: {
          kind: 'number',
          canEdit: workspace === 'products' ? () => permissionsReady !== false && checkPermission('product', 'write').allowed : undefined,
          save: async (row, value) => {
            const standardPrice = inlineNumberAtLeast(
              value,
              0,
              t('inventory.inlineEdit.priceInvalid', { defaultValue: 'Enter a price of 0 or more' }),
            );
            await updateProduct.mutateAsync({ productId: row.id as string | number, params: { standardPrice } });
          },
        },
      },
    );
  }, [t, openCreateProduct, updateProduct, workspace, referenceCategories, checkPermission,
    permissionsReady, requestDiscountComparison, operatingCompanyId]);

  const recordedCountsHref = moduleBackfillEmptyHref('warehouse', {
    canRead: workspace === 'warehouse' && canReadBackfill,
    status: stockQuantsRead.state.status,
    nativeRowCount: stockQuants.length,
  });
  const stockEntityConfig = useMemo((): EntityViewConfig => {
    const base = stockQuantsTableConfig(t, {
      onEmptyAction: openCreateStockQuant,
    });
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        emptyState: {
          ...view.emptyState,
          onAction: openCreateStockQuant,
          relatedLink: recordedCountsHref ? {
            href: recordedCountsHref,
            label: t('moduleRecords.browseRecordedCounts'),
            description: t('moduleRecords.recordedCountsEmptyStockHint'),
          } : undefined,
        },
        actions: [
          ...(view.actions ?? []),
          {
            id: 'move-stock-quant',
            label: t('inventory.forms.newTransfer.title'),
            icon: Route,
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 &&
              Number(
                rows[0]?.availableQuantity ??
                  rows[0]?.available_quantity ??
                  rows[0]?.quantity ??
                  0,
              ) > 0,
            onClick: (rows) => {
              const selectedId = rows[0]?.id;
              const quant = stockQuants.find(
                (row) => String(row.id) === String(selectedId),
              );
              if (!quant) return;
              setMoveQuantError(null);
              setMoveQuantRow(quant);
            },
          },
        ],
      },
    };
  }, [t, openCreateStockQuant, recordedCountsHref, stockQuants]);

  const transfersEntityConfig = useMemo((): EntityViewConfig => {
    const base = transfersTableConfig(t, { onEmptyAction: openCreateTransfer });
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        listViewKey: `list-filters:${workspace}:transfers:${organizationId}:${operatingCompanyId}`,
        emptyState: {
          ...view.emptyState,
          onAction: openCreateTransfer,
        },
      },
    };
  }, [t, openCreateTransfer, workspace, organizationId, operatingCompanyId]);

  // Capture a checked row only when the operator opens a shortcut. Checking
  // another row must not discard a scenario in an existing page placement.
  const checkedProduct = useRef<string | undefined>(undefined);
  const checkedStock = useRef<string | undefined>(undefined);
  const [stockFocus, setStockFocus] = useState<StockFocus>();
  const [historyProduct, setHistoryProduct] = useState<string>();
  const availability = useMemo(() => {
    const canRead = (...resources: string[]) => permissionsReady === true &&
      ['product', 'uom', ...resources].every((resource) => checkPermission(resource, 'read').allowed);
    const allowed = canRead('stock_quant', 'stock_move', 'stock_picking', 'stock_location', 'warehouse');
    const salesAllowed = canRead('module:sales', 'sale_order', 'sale_order_line');
    const salesLabel = t('operationalWorkspaces.availability.salesTitle', { defaultValue: 'Sales history' });
    const label = t('operationalWorkspaces.availability.title', { defaultValue: 'Stock availability' });
    const scope = { organizationId: orgId, companyId: operatingCompanyId };
    const kind = activeTab === 'products' ? 'product' : activeTab === 'stock' ? 'stock' : undefined;
    const focus = stockFocus?.kind === kind ? stockFocus : undefined;
    const tabs = (kind: 'product' | 'stock') => allowed ? [{
      id: 'stock-availability',
      label,
      content: (record: EntityRow) => (
        <StockAvailabilityPanel key={`${catalogScope}/${record.id}`} scope={scope} focus={{ kind, id: record.id }} />
      ),
    }] : [];
    return {
      productSelection: allowed || salesAllowed ? (value: unknown) => {
        checkedProduct.current = (parseStrictU64(value) || undefined)?.toString();
      } : undefined,
      stockSelection: allowed ? (value: unknown) => {
        checkedStock.current = (parseStrictU64(value) || undefined)?.toString();
      } : undefined,
      tabs,
      sections: allowed ? [createPageContentSection({
        id: 'stock-availability',
        title: label,
        shortcut: t('operationalWorkspaces.availability.checkStock', { defaultValue: 'Check stock' }),
        onShortcut: () => {
          const id = kind === 'product' ? checkedProduct.current : checkedStock.current;
          setStockFocus(kind && id ? { kind, id } : undefined);
        },
        content: <StockAvailabilityPanel key={`${catalogScope}/${focus?.kind}/${focus?.id}`} scope={scope} focus={focus} />,
      })] : [],
      salesTabs: salesAllowed ? [{
        id: 'product-sales-history',
        label: salesLabel,
        content: (record: EntityRow) => (
          <ProductPerformancePanel key={`${catalogScope}/${record.id}`} scope={scope} productId={String(record.id)} />
        ),
      }] : [],
      salesSections: salesAllowed ? [createPageContentSection({
        id: 'product-sales-history',
        title: salesLabel,
        shortcut: salesLabel,
        onShortcut: () => setHistoryProduct(checkedProduct.current),
        content: <ProductPerformancePanel key={`${catalogScope}/${historyProduct}`} scope={scope} productId={historyProduct} />,
      })] : [],
    };
  }, [permissionsReady, checkPermission, t, orgId, operatingCompanyId, catalogScope, activeTab, stockFocus, historyProduct]);

  const productRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = productStatusBadges(t);
    return {
      titleKey: 'sheetTitle',
      wide: true,
      statusKey: 'type',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig: workspace === 'products' ? productCatalogDetail(productDetailConfig(t), t) : productDetailConfig(t),
      auditTableName: 'product',
      actions: (record, close) => (
        <AskAboutRecordButton
          entityType="product"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="products"
          closeRecord={close}
        />
      ),
      discussion: {},
      customTabs: [
        ...availability.tabs('product'),
        ...availability.salesTabs,
        {
          id: 'variants',
          label: t('inventory.productTabs.variants.title', { defaultValue: 'Variants' }),
          content: (record) => <ProductVariantsTab orgId={orgId} record={record} />,
        },
        {
          id: 'vendor-prices',
          label: t('inventory.productTabs.vendors.title', { defaultValue: 'Vendor prices' }),
          content: (record) => (
            <ProductVendorPricesTab orgId={orgId} record={record} vendorNameById={vendorNameById} />
          ),
        },
        {
          id: 'packaging',
          label: t('inventory.productTabs.packaging.title', { defaultValue: 'Packaging' }),
          content: (record) => <ProductPackagingTab orgId={orgId} record={record} />,
        },
      ],
    };
  }, [t, orgId, vendorNameById, workspace, availability]);

  const floorPlanAction = useCallback((locationId: unknown, close: () => void) => {
    if (workspace !== 'inventory' || !permissionsReady ||
      warehousesRead.state.status !== 'ready' || locationsRead.state.status !== 'ready' ||
      !['module:inventory', 'warehouse', 'stock_location', 'stock_quant'].every((resource) => checkPermission(resource, 'read').allowed)
    ) return null;
    return (
      <FloorPlanAction
        scope={stockScope}
        locationId={locationId}
        locations={locations}
        warehouses={activeWarehouses}
        onOpen={(target) => {
          close();
          setWarehouseSelection(target);
          setActiveTab('3d-view');
        }}
      />
    );
  }, [workspace, permissionsReady, checkPermission, warehousesRead.state.status, locationsRead.state.status,
    stockScope, locations, activeWarehouses, setActiveTab]);

  const stockQuantRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'sheetTitle',
    detailConfig: warehouseStockDetail(stockQuantDetailConfig(t), t),
    auditTableName: 'stock_quant',
    customTabs: availability.tabs('stock'),
    actions: (record, close) => (
      <>
        {floorPlanAction(getRowField(record, 'locationId'), close)}
        <AskAboutRecordButton
          entityType="stock_quant"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="stock"
          closeRecord={close}
        />
      </>
    ),
  }), [t, availability, floorPlanAction]);

  const locationRecordSheet = useMemo((): EntityRecordSheetConfig => ({
    titleKey: 'name',
    detailConfig: stockLocationDetailConfig(t),
    auditTableName: 'stock_location',
    actions: (record, close) => (
      <>
        {floorPlanAction(record.id, close)}
        <AskAboutRecordButton
          entityType="stock_location"
          recordId={record.id}
          label={String(record.name ?? '')}
          activeTab="locations"
          closeRecord={close}
        />
      </>
    ),
  }), [t, floorPlanAction]);

  const transferRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = transferStatusBadges(t);
    const movesConfig = stockMovesTableConfig(t);
    const baseDetail = transferDetailConfig(t);
    const detailConfig = {
      ...baseDetail,
      sections: baseDetail.sections.map((section) =>
        section.id === 'locations'
          ? {
              ...section,
              fields: section.fields.map((field) => {
                if (field.key === 'locationId') {
                  return {
                    ...field,
                    render: (
                      _value: unknown,
                      record: Record<string, unknown>,
                    ) => {
                      const locationId =
                        record.locationId ?? record.location_id;
                      if (locationId == null) return '—';
                      const cached = locationLabelById.get(String(locationId));
                      if (cached != null) return cached;
                      const embedded =
                        record.locationIdName ?? record.location_id_name;
                      return embedded != null ? String(embedded) : '(deleted)';
                    },
                  };
                }
                if (field.key === 'locationDestId') {
                  return {
                    ...field,
                    render: (
                      _value: unknown,
                      record: Record<string, unknown>,
                    ) => {
                      const locationId =
                        record.locationDestId ?? record.location_dest_id;
                      if (locationId == null) return '—';
                      const cached = locationLabelById.get(String(locationId));
                      if (cached != null) return cached;
                      const embedded =
                        record.locationDestIdName ??
                        record.location_dest_id_name;
                      return embedded != null ? String(embedded) : '(deleted)';
                    },
                  };
                }
                return field;
              }),
            }
          : section,
      ),
    };
    return {
      titleKey: 'sheetTitle',
      statusKey: 'state',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: 'stock_picking',
      actions: (record, close) => (
        <AskAboutRecordButton
          entityType="stock_picking"
          recordId={record.id}
          label={String(record.sheetTitle ?? '')}
          activeTab="transfers"
          closeRecord={close}
        />
      ),
      discussion: {},
      openHref: openTransferHref,
      customTabs: [
        {
          id: 'moves',
          label: t('inventory.stockMoves.title'),
          content: (record) => {
            const pickingId = String(record.id ?? '');
            const moves = (stockMoves as Record<string, unknown>[]).filter(
              (move) => String(move.pickingId ?? move.picking_id) === pickingId,
            );
            return (
              <EntityView
                config={{
                  ...movesConfig,
                  title: '',
                  description: undefined,
                }}
                data={moves}
                useCard={false}
              />
            );
          },
        },
      ],
    };
  }, [t, stockMoves, locationLabelById, openTransferHref]);

  const warehouse3dZoneFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newWarehouse3dZoneForm(t), {
        warehouseId: selectedWarehouse ? [{
          value: String(selectedWarehouse.id),
          label: String(selectedWarehouse.name ?? selectedWarehouse.id),
        }] : [],
        locationId: stockOnHandLocationOptions,
      }),
    [t, selectedWarehouse, stockOnHandLocationOptions],
  );

  const supplierCurrencyOptions = useMemo(() => currencyOptionsFromRows(currencyRows), [currencyRows]);

  const productSupplierLineFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProductSupplierLineForm(t), {
        productTmplId: productTemplateSelectOptions,
        partnerId: vendorSelectOptions,
        currencyId: supplierCurrencyOptions,
      }),
    [
      t,
      productTemplateSelectOptions,
      vendorSelectOptions,
      supplierCurrencyOptions,
    ],
  );

  const productPackagingFormConfig = useMemo(
    () =>
      mergeSelectOptionsForFields(newProductPackagingForm(t), {
        uomId: uomFieldOptions,
      }),
    [t, uomFieldOptions],
  );

  const moduleConfig = useMemo(() => inventoryModuleConfig(t), [t]);

  // Only render the 3D viewer on the client to avoid SSR/hydration tree mismatches
  const [isMounted, setIsMounted] = useState(false);
  useEffect(() => setIsMounted(true), []);

  const scopedQuants = useMemo(() => scopedStockRows(stockQuants, stockScope), [stockQuants, stockScope]);
  const stockQueue = useMemo(
    () => stockReorderQueue(scopedQuants, replenishmentRulesList, stockScope),
    [scopedQuants, replenishmentRulesList, stockScope],
  );
  const categoryByProduct = useMemo(
    () => stockCategoriesByProduct(products, productCategories),
    [products, productCategories],
  );
  const liveSections = useMemo(() => {
    const range = timeRangeToMs(dashboardTimeRange);
    const zeroStock = scopedQuants.filter(
      (quant) => (inventoryQuantity(quant.availableQuantity) ?? Infinity) <= 0,
    ).length;
    const pendingTransfers = transfers.filter((transfer) => isReadyTransfer(transfer) || isWaitingTransfer(transfer)).length;
    const count = (rows: readonly unknown[], status: string) => status === 'ready' ? String(rows.length) : '—';
    const stockQueueReady = stockQuantsRead.state.status === 'ready' && replenishmentRulesListRead.state.status === 'ready';

    return mapDashboardWidgets(moduleConfig, (widget) => {
      if (widget.id === 'inventory-exception-queue-cards' && widget.type === 'stat-cards') {
        const values = [
          count(shortAtpExceptions, shortAtpExceptionsRead.state.status),
          count(expiredLotExceptions, expiredLotExceptionsRead.state.status),
          count(openQcExceptions, openQcExceptionsRead.state.status),
        ];
        return { ...widget, data: { stats: widget.data.stats.map((stat, index) => ({ ...stat, value: values[index] ?? '—' })) } };
      }
      if (widget.id === 'inv-stat-cards' && widget.type === 'stat-cards') {
        return {
          ...widget,
          data: {
            stats: [
              {
                label: t('inventory.dashboard.totalSKUs'),
                value: count(products, productsRead.state.status),
                icon: 'Package',
              },
              {
                label: t('inventory.dashboard.stockValue'),
                value: stockQuantsRead.state.status === 'ready' && currenciesRead.state.status === 'ready'
                  ? inventoryStockValue(scopedQuants, currencyCodeMap(currencyRows), companyCurrency, i18n.resolvedLanguage)
                  : '—',
                icon: 'DollarSign',
              },
              {
                label: t('inventory.dashboard.zeroStockAlerts'),
                value: stockQuantsRead.state.status === 'ready'
                  && scopedQuants.every((row) => inventoryQuantity(row.availableQuantity) != null) ? String(zeroStock) : '—',
                icon: 'AlertTriangle',
              },
              {
                label: t('inventory.dashboard.pendingTransfers'),
                value: transfersRead.state.status === 'ready' ? String(pendingTransfers) : '—',
                icon: 'Truck',
              },
            ],
          },
        };
      }
      if (widget.type === 'quick-actions') {
        const handlers: Record<string, () => void> = {
          create_product: () => setQuickActionForm({ form: productFormConfig, action: 'createProduct' }),
          create_transfer: () => setQuickActionForm({ form: transferFormConfig, action: 'createStockPicking' }),
          create_adjustment: () => setQuickActionForm({ form: adjustmentFormConfig, action: 'createInventoryAdjustment' }),
          view_warehouses: () => router.push('/warehouse?tab=warehouses'),
        };
        return {
          ...widget,
          data: { ...widget.data, actions: widget.data.actions.map((action) => ({ ...action, onClick: handlers[action.id] })) },
        };
      }
      if (widget.id === 'inv-by-category' && widget.type === 'metrics') {
        const counts = inventoryCategoryCounts(scopedQuants, categoryByProduct, t('inventory.dashboard.categoryUnavailable', { defaultValue: 'Category unavailable' }));
        return {
          ...widget,
          type: 'ranked-bars' as const,
          data: {
            items: counts.slice(0, 5).map((row) => ({
              label: row.label,
              value: row.value,
            })),
            maxItems: 5,
            emptyLabel: t('inventory.dashboard.emptyCategoryPositions', {
              defaultValue: 'No stock positions recorded yet.',
            }),
          },
        };
      }
      if (widget.id === 'inv-movements' && widget.type === 'bar-chart') {
        return { ...widget, data: { ...widget.data, values: completedTransferCounts(transfers, range) } };
      }
      if (widget.id === 'inventory-stock-turnover' && widget.type === 'bar-chart') {
        const productNames = new Map(products.map((product) => [String(product.id), product.name]));
        const completedMoves = stockMoves.filter((move) => {
          const date = moduleHistoryTimestampMs(move.date, 'UTC', 'microseconds');
          return normalizedTag(move.state) === 'done' && date != null && date >= range.startMs && date < range.endMs;
        });
        const movesByProduct = groupBy(completedMoves, (move) => String(move.productId ?? ''));
        const values = Object.entries(movesByProduct)
          .map(([id, moves]) => ({
            product: productNames.get(id) ?? t('inventory.dashboard.productFallback', { id }),
            Moves: moves.length,
          }))
          .sort((left, right) => right.Moves - left.Moves).slice(0, 6);
        return { ...widget, title: t('inventory.dashboard.stockTurnover'), data: { ...widget.data, values } };
      }
      if (widget.id === 'inv-low-stock-table' && widget.type === 'table') {
        const productById = new Map(products.map((product) => [String(product.id), product]));
        const rows = stockQueueReady ? stockQueue.entries.slice(0, 5).map((entry) => {
          const product = productById.get(entry.productId);
          return {
            sku: product?.defaultCode ?? '—',
            name: product?.name ?? t('inventory.dashboard.productFallback', { id: entry.productId }),
            location: locationLabelById.get(entry.locationId) ?? `#${entry.locationId}`,
            qty: entry.available,
            reorder: entry.minimum ?? '—',
            status: entry.reason === 'zero-stock'
              ? t('inventory.dashboard.zeroAvailable', { defaultValue: 'Zero available' })
              : t('inventory.dashboard.belowMinimum', { defaultValue: 'Below minimum' }),
          };
        }) : [];
        return {
          ...widget,
          title: stockQueue.incomplete > 0
            ? t('inventory.dashboard.incompleteLowStock', { defaultValue: 'Low Stock Items · incomplete data' })
            : widget.title,
          data: { ...widget.data, rows },
        };
      }
      return widget;
    });
  }, [
    dashboardTimeRange, moduleConfig, scopedQuants, categoryByProduct, stockQueue, products, stockMoves, transfers,
    shortAtpExceptions, expiredLotExceptions, openQcExceptions, productFormConfig, transferFormConfig, adjustmentFormConfig,
    stockQuantsRead.state.status, replenishmentRulesListRead.state.status, productsRead.state.status, transfersRead.state.status,
    shortAtpExceptionsRead.state.status, expiredLotExceptionsRead.state.status, openQcExceptionsRead.state.status,
    currenciesRead.state.status, companyCurrency, currencyRows, locationLabelById, router, t, i18n.resolvedLanguage,
  ]);

  const warehouseView = useMemo(() => {
    if (!selectedWarehouse) return undefined;
    const productLookup = new Map(products.map((product) => [String(product.id), {
      name: product.name,
      sku: product.defaultCode ?? '',
      category: categoryByProduct.get(String(product.id)),
    }]));
    return buildWarehouse3DView(
      BigInt(String(selectedWarehouse.id)), warehouseZonesRead.rows, locations, scopedQuants, productLookup, stockQueue.entries,
    );
  }, [selectedWarehouse, warehouseZonesRead.rows, locations, scopedQuants, products, categoryByProduct, stockQueue]);
  const zones = warehouseView?.zones ?? [];
  const warehouseLowStockLocationIds = useMemo(
    () => new Set(stockQueue.entries.map((entry) => entry.locationId)),
    [stockQueue.entries],
  );
  const canReadWarehouseLots = permissionsReady !== false && checkPermission('stock_production_lot', 'read').allowed;
  const warehouseLots = useMemo(
    () => new Map(canReadWarehouseLots && lotsRead.state.status === 'ready'
      ? scopedStockRows(lots, stockScope).map((lot) => [String(lot.id), lot] as const)
      : []),
    [canReadWarehouseLots, lotsRead.state.status, lots, stockScope],
  );
  const warehouseLot = warehouseLotId === null ? undefined : warehouseLots.get(warehouseLotId);
  const getWarehouseLotAction = useCallback((itemId: string) => {
    const quant = scopedQuants.find((row) => String(row.id) === itemId);
    const lotId = quant && parseStrictU64(unwrapEntityValue(getRowField(quant, 'lotId')));
    if (!lotId || !warehouseLots.has(String(lotId))) return undefined;
    return () => setWarehouseLotId(String(lotId));
  }, [scopedQuants, warehouseLots]);
  const canMoveQuant = permissionsReady !== false && checkPermission('stock_quant', 'write').allowed;
  const canEditWarehouseZone = permissionsReady !== false && checkPermission('warehouse', 'write').allowed;
  const canDeleteWarehouseZone = permissionsReady !== false && checkPermission('warehouse', 'delete').allowed;

  const warehouse3DTab = useMemo(
    () => ({
      id: '3d-view',
      label: t('inventory.3dView'),
      type: 'custom' as const,
      customContent: !isMounted || warehouseViewerState.status === 'loading' ? <InventoryViewLoading /> : activeWarehouses.length === 0 ? (
        <EmptyStateCard compact title={t('inventory.warehouse3d.noWarehouses', { defaultValue: 'No active warehouses in this company.' })} />
      ) : (
        <div className="min-w-0 space-y-(--section-gap)">
          <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
            <label htmlFor="warehouse-3d-selection">{t('inventory.forms.newWarehouse3dZone.fields.warehouseId')}</label>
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
                <SelectValue placeholder={t('inventory.warehouse3d.selectWarehouse', { defaultValue: 'Select a warehouse' })} />
              </SelectTrigger>
              <SelectContent>
                {activeWarehouses.map((warehouse) => (
                  <SelectItem key={String(warehouse.id)} value={String(warehouse.id)}>{warehouse.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {warehouseView && (canEditWarehouseZone || canDeleteWarehouseZone) ? (
            <div className={workspaceStyles.actions}>
              {canEditWarehouseZone && <Button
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
              </Button>}
              {canEditWarehouseZone && <Button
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
              </Button>}
              {canDeleteWarehouseZone && <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={zones.length === 0}
                onClick={async () => {
                  const values = await askForm({
                    title: t('inventory.z3dActions.deleteZone'),
                    submitLabel: t('inventory.byRecord.deactivate', { defaultValue: 'Deactivate' }),
                    fields: [{
                      id: 'zoneId',
                      name: 'zoneId',
                      label: t('inventory.byRecord.zone', { defaultValue: 'Zone' }),
                      type: 'select',
                      required: true,
                      options: recordOptions(zones, (zone) => zone.name || `#${zone.id}`),
                    }],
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
              </Button>}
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
                initialFloorLocationId={warehouseSelection?.warehouseId === String(selectedWarehouse?.id) ? warehouseSelection.locationId : undefined}
                zones={warehouseView.zones}
                slots={warehouseView.slots}
                items={warehouseView.items}
                warehouseName={selectedWarehouse?.name}
                lowStockLocationIds={warehouseLowStockLocationIds}
                getLotAction={getWarehouseLotAction}
                onMoveItem={canMoveQuant ? (itemId) => {
                  const quant = scopedQuants.find((row) => String(row.id) === itemId);
                  if (!quant || (inventoryQuantity(quant.availableQuantity) ?? 0) <= 0) return;
                  setMoveQuantError(null);
                  setMoveQuantRow(quant);
                } : undefined}
              />
            </div>
          ) : warehouseView ? <EmptyStateCard compact title={t('inventory.warehouse3d.noZones', { defaultValue: 'No 3D zones are set up for this warehouse.' })} /> : null}
        </div>
      ),
    }),
    [
      activeWarehouses, selectedWarehouse, warehouseSelection, warehouseView, warehouseViewerState.status, zones, scopedQuants, stockQueue.incomplete,
      warehouseLowStockLocationIds, getWarehouseLotAction,
      canMoveQuant, canEditWarehouseZone, canDeleteWarehouseZone, t, isMounted, warehouse3dZoneFormConfig, updateWarehouse3dZone, deleteWarehouse3dZone, askForm, cancelForm,
    ],
  );

  const cycleCountState = mergeModuleStates([
    locationsRead.state, cycleCountsRead.state, productsRead.state, uomsRead.state,
  ]);
  const cycleCountLoading = cycleCountState.status === 'loading';
  const cycleCountWizardTab = useMemo(
    () => ({
      id: 'cycle-wizard',
      label: t('inventory.cycleCountWizard.tabLabel'),
      type: 'custom' as const,
      customContent: cycleCountLoading ? <InventoryViewLoading /> : (
        <CycleCountWizard
          key={`${organizationId}:${operatingCompanyId ?? ''}:${currentUser?.id ?? ''}`}
          organizationId={organizationId}
          operatingCompanyId={operatingCompanyId}
          locations={locations}
          cycleCounts={cycleCounts}
          categories={referenceCategories}
          users={orgUsers}
          teams={qualityTeams}
          lots={lots}
          products={products}
          uoms={uoms}
          initialCycleCountId={wizardCycleCountId}
        />
      ),
    }),
    [
      t,
      organizationId,
      operatingCompanyId,
      currentUser?.id,
      locations,
      cycleCounts,
      referenceCategories,
      orgUsers,
      qualityTeams,
      lots,
      products,
      uoms,
      wizardCycleCountId,
      cycleCountLoading,
    ],
  );

  const locationsLoading = locationsRead.state.status === 'loading';
  const locationQuants = stockQuantsRead.state.status === 'ready' ? stockQuants : undefined;
  const locationHierarchyTab = useMemo(
    () => ({
      id: 'location-tree',
      label: t('inventory.locationTree.tabLabel'),
      type: 'custom' as const,
      customContent: locationsLoading ? <InventoryViewLoading /> : (
        <LocationHierarchyPanel
          locations={locations}
          quants={locationQuants}
          onViewQuants={(locationId) => navigateToTab('stock', {
            key: STOCK_LOCATION_FILTER_KEY,
            value: locationId,
          })}
        />
      ),
    }),
    [t, locations, locationsLoading, locationQuants, navigateToTab],
  );

  const qualityAlertTableConfig = useQualityAlertTableConfig({
    organizationId,
    operatingCompanyId,
    selectedCompanyId: operatingCompanyId,
    onAssignAlert: setAssignQualityAlertId,
    onSolveAlert: setSolveQualityAlertId,
  });
  const qualityAlertsTab = useMemo(
    () => ({
      id: 'quality-alerts',
      label: t('inventory.qualityAlerts.tabLabel'),
      type: 'entity' as const,
      entityConfig: inventoryOperationalTable(qualityAlertTableConfig, 'quality-alerts', [], t),
    }),
    [t, qualityAlertTableConfig],
  );

  const stockMoveTabActions = useStockMoveTabActions({
    orgId,
    operatingCompanyId,
    askForm,
    productSelectOptions,
    uomFieldOptions,
    stockOnHandLocationOptions,
  });
  const inventoryCountTabActions = useInventoryCountTabActions({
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

  const canStartSavedImport = permissionsReady === true && operatingCompanyId > 0n && checkPermission('module:settings', 'read').allowed;
  const warehouseOps = useWarehouseOperationsSections({ organizationId: orgId, companyId: operatingCompanyId, openTransferHref });
  const config = useMemo(() => {
    const importMenu = { id: 'imports', label: t('common.importMenu') };
    const withTransferActions = (
      tab: (typeof moduleConfig.tabs)[number],
    ): (typeof moduleConfig.tabs)[number] => {
      if (
        tab.type !== 'entity' ||
        !tab.entityConfig ||
        tab.entityConfig.view.mode !== 'table'
      ) {
        return tab;
      }
      const v = tab.entityConfig.view as EntityTableConfig;
      if (tab.id === 'transfers') {
        return {
          ...tab,
          createForm: transferFormConfig,
          entityConfig: {
            ...tab.entityConfig,
            view: {
              ...v,
              actions: pickingRowActions(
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
                  confirm: CheckCircle,
                  assign: UserCircle2,
                  'assign-user': UserPlus,
                  pack: Package,
                  validate: ListChecks,
                  cancel: XCircle,
                },
              ),
            },
          },
        };
      }
      if (tab.id === 'products') {
        return {
          ...tab,
          createForm: productFormConfig,
          entityConfig: {
            ...tab.entityConfig,
            view: {
              ...v,
              onSingleSelectionChange: availability.productSelection,
              actions: [
                ...(workspace === 'products' ? [{
                  id: 'review-catalog-quality',
                  label: t('inventory.catalogReview.title', { defaultValue: 'Review data quality' }),
                  icon: ListChecks,
                  permission: { resource: 'product', action: 'read' as const },
                  onClick: openCatalogReview,
                }] : []),
                {
                  id: 'csv-uom-category',
                  toolbarGroup: importMenu,
                  label: t('inventory.csvImport.toolbarUomCategories'),
                  onClick: () => setCsvKind('uomCategory'),
                },
                {
                  id: 'csv-uom',
                  toolbarGroup: importMenu,
                  label: t('inventory.csvImport.toolbarUoms'),
                  onClick: () => setCsvKind('uom'),
                },
                {
                  id: 'csv-product-category',
                  toolbarGroup: importMenu,
                  label: t('inventory.csvImport.toolbarProductCategories'),
                  onClick: () => setCsvKind('productCategory'),
                },
                ...(canStartSavedImport ? [{
                  id: 'saved-import-products',
                  toolbarGroup: importMenu,
                  label: t('settings.importTask.start'),
                  onClick: () => router.push(savedImportIntakeHref('product')),
                }] : []),
                {
                  id: 'csv-product',
                  toolbarGroup: importMenu,
                  label: t('inventory.csvImport.toolbarProducts'),
                  onClick: () => setCsvKind('product'),
                },
                {
                  id: 'csv-product-variant',
                  toolbarGroup: importMenu,
                  label: t('inventory.csvImport.toolbarVariants'),
                  onClick: () => setCsvKind('productVariant'),
                },
                {
                  id: 'edit-product',
                  label: t('common.edit'),
                  icon: Pencil,
                  requiresSelection: true,
                  onClick: (rows) => {
                    const row = rows[0] as Record<string, unknown> | undefined;
                    if (row) setEditProductRow(row);
                  },
                },
                {
                  id: 'delete-product',
                  label: t('common.delete'),
                  icon: Trash2,
                  variant: 'destructive',
                  requiresSelection: true,
                  successMessage: t('common.actionCompleted', { action: t('common.delete') }),
                  confirm: {
                    title: t('common.delete'),
                    description: t('inventory.productActions.confirmDelete'),
                    confirmLabel: t('common.confirm'),
                    cancelLabel: t('common.cancel'),
                  },
                  onClick: async (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id == null) return;
                    await deleteProduct.mutateAsync(id);
                  },
                },
                {
                  id: 'add-variant',
                  label: t('inventory.productActions.addVariant'),
                  icon: Plus,
                  requiresSelection: true,
                  onClick: (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id != null) setVariantProductId(id);
                  },
                },
                {
                  id: 'add-supplier-line',
                  label: t('inventory.productActions.addSupplierLine'),
                  icon: PackageOpen,
                  requiresSelection: true,
                  onClick: (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id != null) setSupplierLineProductId(id);
                  },
                },
                {
                  id: 'add-packaging',
                  label: t('inventory.productActions.addPackaging'),
                  icon: FolderTree,
                  requiresSelection: true,
                  onClick: (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id != null) setPackagingProductId(id);
                  },
                },
                {
                  id: 'ask-ai',
                  label: 'Ask AI',
                  icon: Sparkles,
                  requiresSelection: true,
                  onClick: (rows) => {
                    const first = rows[0] as
                      | Record<string, unknown>
                      | undefined;
                    if (!first?.id) return;
                    openErpAiChat({
                      selection: buildEntitySelection({
                        activeTab: 'products',
                        entityType: 'product',
                        row: first,
                      }),
                    });
                  },
                },
                {
                  id: 'update-product-pricing',
                  label: t('inventory.productActions.updatePricing'),
                  icon: Pencil,
                  requiresSelection: true,
                  onClick: async (rows) => {
                    const row = rows[0] as Record<string, unknown> | undefined;
                    const productId = row?.id as ScalarId | undefined;
                    if (productId == null) return;
                    const values = await askForm({
                      title: t('inventory.productActions.updatePricing'),
                      fields: [
                        {
                          id: 'standardPrice',
                          name: 'standardPrice',
                          label: t('inventory.productActions.standardPricePrompt'),
                          type: 'number',
                          min: 0,
                          step: 0.01,
                          defaultValue: formNumber(row?.standardPrice),
                        },
                        {
                          id: 'listPrice',
                          name: 'listPrice',
                          label: t('inventory.productActions.listPricePrompt'),
                          type: 'number',
                          min: 0,
                          step: 0.01,
                          defaultValue: formNumber(row?.listPrice),
                        },
                      ],
                    });
                    if (!values) return;
                    const standardPrice = formNumber(values.standardPrice);
                    const listPrice = formNumber(values.listPrice);
                    if (standardPrice == null && listPrice == null) return;
                    await updateProductPricing.mutateAsync({
                      productId,
                      params: { standardPrice, listPrice },
                    });
                  },
                },
                {
                  id: 'update-product-inventory-data',
                  label: t('inventory.productActions.updateInventoryData'),
                  icon: PackageOpen,
                  requiresSelection: true,
                  onClick: async (rows) => {
                    const row = rows[0] as Record<string, unknown> | undefined;
                    const productId = row?.id as ScalarId | undefined;
                    if (productId == null) return;
                    const values = await askForm({
                      title: t('inventory.productActions.updateInventoryData'),
                      fields: [
                        {
                          id: 'qtyAvailable',
                          name: 'qtyAvailable',
                          label: t('inventory.productActions.qtyAvailablePrompt'),
                          type: 'number',
                          defaultValue: formNumber(row?.qtyAvailable),
                        },
                        {
                          id: 'virtualAvailable',
                          name: 'virtualAvailable',
                          label: t('inventory.productActions.virtualAvailablePrompt'),
                          type: 'number',
                          defaultValue: formNumber(row?.virtualAvailable),
                        },
                      ],
                    });
                    if (!values) return;
                    const qtyAvailable = formNumber(values.qtyAvailable);
                    const virtualAvailable = formNumber(values.virtualAvailable);
                    if (qtyAvailable == null && virtualAvailable == null) return;
                    await updateProductInventoryData.mutateAsync({
                      productId,
                      params: { qtyAvailable, virtualAvailable },
                    });
                  },
                },
                {
                  id: 'update-product-variant',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.productActions.updateVariantById'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.productActions.updateVariantById'),
                      fields: [
                        {
                          id: 'recordId',
                          name: 'recordId',
                          label: t('inventory.byRecord.variantId', { defaultValue: 'Variant ID' }),
                          type: 'text',
                          required: true,
                        },
                        { id: 'name', name: 'name', label: t('inventory.byRecord.name', { defaultValue: 'Name' }), type: 'text' },
                        { id: 'defaultCode', name: 'defaultCode', label: t('inventory.forms.newProductVariant.fields.defaultCode'), type: 'text' },
                        { id: 'standardPrice', name: 'standardPrice', label: t('inventory.byRecord.standardPrice', { defaultValue: 'Standard price' }), type: 'number', min: 0, step: 0.01 },
                      ],
                    });
                    if (!values) return;
                    const recordId = formText(values.recordId);
                    const variantId = recordId && /^[1-9]\d*$/.test(recordId) ? catalogQualityProductId(recordId) : undefined;
                    if (!variantId) throw new Error(t('inventory.byRecord.invalidVariantId', { defaultValue: 'Enter a valid variant ID.' }));
                    const name = formText(values.name);
                    const defaultCode = formText(values.defaultCode);
                    const standardPrice = formNumber(values.standardPrice);
                    if (name == null && defaultCode == null && standardPrice == null) return;
                    await updateProductVariant.mutateAsync({
                      variantId,
                      params: { name, defaultCode, standardPrice },
                    });
                  },
                },
                {
                  id: 'create-uom-category',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.uomActions.createCategory'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.uomActions.createCategory'),
                      fields: [
                        {
                          id: 'name',
                          name: 'name',
                          label: t('inventory.uomActions.categoryNamePrompt'),
                          type: 'text',
                          required: true,
                        },
                      ],
                    });
                    const name = formText(values?.name);
                    if (name == null) return;
                    await createUomCategory.mutateAsync({
                      name,
                      description: null,
                      sequence: 10,
                      metadata: null,
                    });
                  },
                },
                {
                  id: 'create-uom',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.uomActions.createUom'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.uomActions.createUom'),
                      fields: [
                        uomCategoryOptions.length > 0
                          ? {
                              id: 'categoryId',
                              name: 'categoryId',
                              label: lbl.category,
                              type: 'select',
                              required: true,
                              options: uomCategoryOptions,
                            }
                          : {
                              // No units exist yet, so there is nothing to pick from.
                              id: 'categoryId',
                              name: 'categoryId',
                              label: t('inventory.uomActions.categoryIdPrompt'),
                              type: 'number',
                              required: true,
                              min: 1,
                            },
                        {
                          id: 'name',
                          name: 'name',
                          label: t('inventory.uomActions.uomNamePrompt'),
                          type: 'text',
                          required: true,
                        },
                        {
                          id: 'symbol',
                          name: 'symbol',
                          label: t('inventory.uomActions.symbolPrompt'),
                          type: 'text',
                          required: true,
                        },
                      ],
                    });
                    if (!values) return;
                    const categoryId = recordIdFromForm(values.categoryId);
                    const name = formText(values.name);
                    const symbol = formText(values.symbol);
                    if (categoryId == null || name == null || symbol == null)
                      return;
                    await createUom.mutateAsync({
                      category_id: categoryId,
                      name,
                      symbol,
                      factor: 1,
                      rounding: 0.01,
                      times_bigger: 1,
                      is_reference_unit: false,
                      is_active: true,
                      metadata: null,
                    });
                  },
                },
                {
                  id: 'create-uom-conversion',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.uomActions.createConversion'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.uomActions.createConversion'),
                      description: t('inventory.byRecord.uomConversionHint', {
                        defaultValue: 'Both units must be in the same category.',
                      }),
                      fields: [
                        {
                          id: 'fromUomId',
                          name: 'fromUomId',
                          label: lbl.fromUom,
                          type: 'select',
                          required: true,
                          options: uomFieldOptions,
                        },
                        {
                          id: 'toUomId',
                          name: 'toUomId',
                          label: lbl.toUom,
                          type: 'select',
                          required: true,
                          options: uomFieldOptions,
                        },
                        {
                          id: 'factor',
                          name: 'factor',
                          label: t('inventory.uomActions.factorPrompt'),
                          type: 'number',
                          required: true,
                          defaultValue: 1,
                          step: 0.000001,
                        },
                      ],
                    });
                    if (!values) return;
                    const fromUom = (uoms as Record<string, unknown>[]).find(
                      (u) => String(u.id) === String(values.fromUomId),
                    );
                    const categoryId = fromUom?.categoryId ?? fromUom?.category_id;
                    const factor = formNumber(values.factor);
                    if (categoryId == null || factor == null) return;
                    await createUomConversion.mutateAsync({
                      categoryId: categoryId as ScalarId,
                      params: {
                        from_uom_id: requiredFormId(values.fromUomId),
                        to_uom_id: requiredFormId(values.toUomId),
                        factor,
                        product_id: null,
                        is_active: true,
                        metadata: null,
                      },
                    });
                  },
                },
                {
                  id: 'update-supplier-line',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.productActions.updateSupplierLineById'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.productActions.updateSupplierLineById'),
                      fields: recordPickerFields(
                        [
                          {
                            id: 'recordId',
                            name: 'recordId',
                            label: t('inventory.byRecord.supplierLineId', { defaultValue: 'Supplier line ID' }),
                            type: 'number',
                            required: true,
                            min: 1,
                          },
                          { id: 'price', name: 'price', label: t('inventory.byRecord.price', { defaultValue: 'Price' }), type: 'number', min: 0, step: 0.01 },
                          { id: 'minQty', name: 'minQty', label: t('inventory.byRecord.minQty', { defaultValue: 'Minimum quantity' }), type: 'number', min: 0 },
                        ],
                        {
                          recordId: linkedRecordOptions(productSupplierInfos as Record<string, unknown>[], (row) =>
                            vendorPriceOptionLabel(row, vendorNameById, productLabelById),
                          ),
                        },
                      ),
                    });
                    if (!values) return;
                    await updateProductSupplierInfo.mutateAsync({
                      supplierInfoId: requiredFormId(values.recordId),
                      params: { price: formNumber(values.price), minQty: formNumber(values.minQty) },
                    });
                  },
                },
                {
                  id: 'update-packaging-row',
                  toolbarGroup: { id: 'manage', label: t('inventory.productActions.manageMenu', { defaultValue: 'Manage catalog' }) },
                  label: t('inventory.productActions.updatePackagingById'),
                  requiresSelection: false,
                  onClick: async () => {
                    const values = await askForm({
                      title: t('inventory.productActions.updatePackagingById'),
                      fields: recordPickerFields(
                        [
                          {
                            id: 'recordId',
                            name: 'recordId',
                            label: t('inventory.byRecord.packagingId', { defaultValue: 'Packaging ID' }),
                            type: 'number',
                            required: true,
                            min: 1,
                          },
                          { id: 'name', name: 'name', label: t('inventory.byRecord.name', { defaultValue: 'Name' }), type: 'text', required: true },
                        ],
                        {
                          recordId: linkedRecordOptions(productPackagings as Record<string, unknown>[], (row) =>
                            packagingOptionLabel(row, productLabelById),
                          ),
                        },
                      ),
                    });
                    if (!values) return;
                    await updateProductPackaging.mutateAsync({
                      packagingId: requiredFormId(values.recordId),
                      params: { name: formText(values.name) },
                    });
                  },
                },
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
            ...tab.entityConfig,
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
                    const row = rows[0] as Record<string, unknown> | undefined;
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
      if (tab.id === 'stock-moves') return stockMoveTabActions.configureTab(tab);
      if (tab.id === 'stock') {
        return {
          ...tab,
          createForm: stockQuantFormConfig,
          entityConfig: {
            ...tab.entityConfig,
            view: {
              ...v,
              onSingleSelectionChange: availability.stockSelection,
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
                  icon: CheckCircle,
                  requiresSelection: true,
                  onClick: async (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id != null)
                      await reserveQuant.mutateAsync({
                        quantId: id,
                        reserveQty: 1,
                      });
                  },
                },
                {
                  id: 'unreserve-qty',
                  label: t('inventory.stockActions.unreserve'),
                  icon: XCircle,
                  requiresSelection: true,
                  onClick: async (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id != null)
                      await unreserveQuant.mutateAsync({
                        quantId: id,
                        unreserveQty: 1,
                      });
                  },
                },
                {
                  id: 'set-quant-qty',
                  label: t('inventory.stockActions.setQuantity'),
                  icon: Pencil,
                  requiresSelection: true,
                  onClick: async (rows) => {
                    const row = rows[0] as Record<string, unknown> | undefined;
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
      if (tab.id === 'adjustments') return inventoryCountTabActions.configureTab(tab);
      if (tab.id === 'locations') {
        return {
          ...tab,
          createForm: stockLocationFormConfig,
          entityConfig: {
            ...tab.entityConfig,
            view: {
              ...v,
              actions: [
                ...(canStartSavedImport ? [{
                  id: 'saved-import-locations',
                  toolbarGroup: importMenu,
                  label: t('settings.importTask.start'),
                  onClick: () => router.push(savedImportIntakeHref('stock_location')),
                }] : []),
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
                    const row = rows[0] as Record<string, unknown> | undefined;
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
      if (tab.id === 'lots') return productionLotTabActions.configureTab(tab);
      if (tab.id === 'serials') return productionSerialTabActions.configureTab(tab);
      if (tab.id === 'cycle-counts') {
        return {
          ...tab,
          entityConfig: {
            ...tab.entityConfig,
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
      // Quality checks actions
      if (tab.id === 'quality') return qualityCheckTabActions.configureTab(tab);
      // Replenishment rules actions
      if (tab.id === 'replenishment') return replenishmentTabActions.configureTab(tab);
      // Picking waves actions
      if (tab.id === 'picking-waves') return pickingWaveTabActions.configureTab(tab);
      // Stock package actions
      if (tab.id === 'stock-packages') return stockPackageTabActions.configureTab(tab);
      // Product categories actions
      if (tab.id === 'product-categories') {
        return {
          ...tab,
          createForm: mergeSelectOptionsForFields(newProductCategoryForm(t), {
            parentId: productCategoryRowsToSelectOptions(productCategories).map(
              (o) => ({ ...o, value: String(o.value) }),
            ),
          }),
          entityConfig: {
            ...tab.entityConfig,
            view: {
              ...v,
              actions: [
                ...(operatingCompanyId > 0n ? [{
                  id: 'offline-category-reader',
                  label: t('inventory.categoryActions.openSavedReader'),
                  permission: { resource: 'product_category', action: 'read' as const },
                  onClick: () => {
                    const url = new URL('/offline/categories/index.html', window.location.origin);
                    url.searchParams.set('companyId', String(operatingCompanyId));
                    window.location.assign(url.href);
                  },
                }] : []),
                {
                  id: 'csv-product-category-tab',
                  label: t('inventory.csvImport.toolbarProductCategories'),
                  onClick: () => setCsvKind('productCategory'),
                },
                {
                  id: 'rename-category',
                  label: t('inventory.categoryActions.rename'),
                  permission: { resource: 'product_category', action: 'write' },
                  requiresSelection: true,
                  onClick: (rows) => { if (permissionsReady !== false && checkPermission('product_category', 'write').allowed && rows.length === 1) { renameCategoryEpoch.current++; setRenameCategoryRow({ id: rows[0]!.id as ScalarId, name: String(rows[0]!.name ?? '') }); } },
                },
                {
                  id: 'delete-category',
                  label: t('common.delete'),
                  icon: Trash2,
                  variant: 'destructive',
                  requiresSelection: true,
                  successMessage: t('common.actionCompleted', { action: t('common.delete') }),
                  confirm: {
                    title: t('common.delete'),
                    description: t('inventory.categoryActions.confirmDelete'),
                    confirmLabel: t('common.confirm'),
                    cancelLabel: t('common.cancel'),
                  },
                  onClick: async (rows) => {
                    const id = rows[0]?.id as ScalarId | undefined;
                    if (id == null) return;
                    await deleteProductCategory.mutateAsync(id);
                  },
                },
                {
                  id: 'restore-category',
                  label: t('inventory.categoryActions.restoreById'),
                  requiresSelection: false,
                  onClick: async () => {
                    const deleted = (productCategories as Record<string, unknown>[]).filter(
                      (row) => row.deletedAt != null || row.deleted_at != null,
                    );
                    const values = await askForm({
                      title: t('inventory.categoryActions.restoreById'),
                      fields: [
                        {
                          id: 'categoryId',
                          name: 'categoryId',
                          label: t('inventory.byRecord.category', { defaultValue: 'Archived category' }),
                          type: 'select',
                          required: true,
                          options: recordOptions(deleted, (row) => String(row.name ?? row.id)),
                        },
                      ],
                    });
                    if (!values) return;
                    await restoreProductCategory.mutateAsync(requiredFormId(values.categoryId));
                  },
                },
              ],
            },
          },
        };
      }
      // Stock routes actions
      if (tab.id === 'routes') return stockRoutingTabActions.configureTab(tab);
      // Stock rules actions
      if (tab.id === 'rules') return stockRoutingTabActions.configureTab(tab);
      // Barcode rules actions
      if (tab.id === 'barcode-rules') return barcodeTabActions.configureTab(tab);
      if (tab.id === 'traceability-records') {
        return {
          ...tab,
          createForm: traceRecordFormConfig,
        };
      }
      if (tab.id === 'barcode-nomenclatures') return barcodeTabActions.configureTab(tab);
      if (tab.id === 'traceability-reports') {
        return {
          ...tab,
          createForm: traceabilityReportFormConfig,
          entityConfig: {
            ...tab.entityConfig,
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
                  successMessage: t('common.actionCompleted', { action: t('inventory.traceabilityReports.actions.runSelected') }),
                  onClick: async (rows) => {
                    const row = rows[0] as Record<string, unknown> | undefined;
                    const id = row?.id as ScalarId | undefined;
                    if (id == null || String(row?.state ?? '') !== 'draft')
                      return;
                    await runTraceabilityReport.mutateAsync(id);
                  },
                },
              ],
            },
          },
        };
      }
      // Warehouse tasks actions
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
              insightSections: [...(tab.insightSections ?? []), ...availability.sections, ...warehouseOps.schedule, ...warehouseOps.stock],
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
              insightSections: [...(tab.insightSections ?? []), ...availability.sections, ...availability.salesSections],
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
          if (tab.id === 'warehouses') return withTransferActions(tab);
          if (tab.id === 'stock-moves') return withTransferActions(tab);
          if (tab.id === 'stock') {
            return withTransferActions({
              ...tab,
              insightSections: [...(tab.insightSections ?? []), ...availability.sections, ...warehouseOps.stock],
              entityConfig: stockEntityConfig,
              recordSheet: stockQuantRecordSheet,
            });
          }
          if (tab.id === 'lots') return withTransferActions({ ...tab, recordSheet: lotRecordSheet });
          if (tab.id === 'serials') return withTransferActions({ ...tab, recordSheet: serialRecordSheet });
          if (tab.id === 'adjustments') return withTransferActions(tab);
          if (tab.id === 'locations') return withTransferActions({ ...tab, recordSheet: locationRecordSheet });
          if (tab.id === 'cycle-counts') return withTransferActions(tab);
          if (tab.id === 'quality') return withTransferActions(tab);
          if (tab.id === 'replenishment') return withTransferActions(tab);
          if (tab.id === 'picking-waves') return withTransferActions(tab);
          if (tab.id === 'stock-packages') return withTransferActions(tab);
          if (tab.id === 'product-categories') return withTransferActions(tab);
          if (tab.id === 'routes') return withTransferActions(tab);
          if (tab.id === 'rules') return withTransferActions(tab);
          if (tab.id === 'barcode-rules') return withTransferActions(tab);
          if (tab.id === 'adjustment-reasons') return withTransferActions(tab);
          if (tab.id === 'barcode-nomenclatures')
            return withTransferActions(tab);
          if (tab.id === 'traceability-records')
            return withTransferActions(tab);
          if (tab.id === 'traceability-reports')
            return withTransferActions(tab);
          if (tab.id === 'warehouse-tasks') return withTransferActions(tab);
          return tab;
        }),
        ...(workspace === 'warehouse' && canReadBackfill ? [{
          id: moduleBackfillTabs.warehouse,
          label: t('moduleRecords.warehouse'),
          type: 'custom' as const,
          customContent: <ModuleBackfillRecords organizationId={organizationId} module="warehouse" />,
        }] : []),
        cycleCountWizardTab,
        locationHierarchyTab,
        qualityAlertsTab,
        warehouse3DTab,
      ],
    };
    if (workspace === 'products') return productCatalogWorkspace(configured, t);
    if (workspace === 'warehouse') return withWarehouseSetup(warehouseWorkspace(configured, t, locations), warehouseCreateReady);
    return {
      ...configured,
      tabs: configured.tabs.map((tab) => tab.entityConfig && INVENTORY_OPERATIONAL_LISTS.has(tab.id)
        ? {
            ...tab,
            entityConfig: inventoryOperationalTable(tab.entityConfig, tab.id, referenceLocations, t),
          }
        : tab),
    };
  }, [
    workspace,
    canReadBackfill,
    canStartSavedImport,
    router,
    openCatalogReview,
    organizationId,
    orgId,
    setup.status,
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
    moduleConfig,
    liveSections,
    cycleCountWizardTab,
    locationHierarchyTab,
    qualityAlertsTab,
    warehouse3DTab,
    lotRecordSheet,
    serialRecordSheet,
    productFormConfig,
    warehouseFormConfig, warehouseCreateReady,
    transferFormConfig,
    adjustmentFormConfig,
    stockLocationFormConfig,
    productsEntityConfig,
    stockEntityConfig,
    transfersEntityConfig,
    availability,
    warehouseOps,
    productRecordSheet,
    stockQuantRecordSheet,
    locationRecordSheet,
    transferRecordSheet,
    t,
    pickingWorkflow,
    reserveQuant,
    unreserveQuant,
    deleteStockLocation,
    deleteProduct,
    openErpAiChat,
    deleteWarehouse,
    updateProductPricing,
    updateProductInventoryData,
    updateProductVariant,
    createUomCategory,
    createUom,
    createUomConversion,
    updateStockLocation,
    // Quality management
    deleteQualityPoint,
    deleteQualityTeam,
    // Picking waves
    // Product categories
    permissionsReady,
    checkPermission,
    deleteProductCategory,
    // Stock routes and rules
    // Barcode
    // Warehouse tasks
    openQualityAlert,
    solveQualityAlert,
    updateStockQuantQuantity,
    upsertWarehouseGeo,
    restoreProductCategory,
    updateProductSupplierInfo,
    updateProductPackaging,
    productSupplierInfos,
    productPackagings,
    vendorNameById,
    productLabelById,
    stockQuantFormConfig,
    traceRecordFormConfig,
    runTraceabilityReport,
    askForm,
    lbl,
    operatingCompanyId,
    uoms,
    uomCategoryOptions,
    stockInventoryOptions,
    stockInventoryStateOptions,
    iotDeviceOptions,
    barcodeRuleOptions,
    warehouseTaskStatusOptions,
    productSelectOptions,
    stockOnHandLocationOptions,
    // Data dependencies for form configs
    products,
    qualityTeamOptions,
    warehouses,
    locations,
    referenceLocations,
    productCategories,
    pricelists,
    uomFieldOptions,
    locationParentOptions,
    setCsvKind,
    transfers,
  ]);

  const scopedStockQuants = useMemo(
    () => lowStockQueue ? stockQueue.entries.flatMap((entry) => entry.rows) : stockQuants,
    [lowStockQueue, stockQueue, stockQuants],
  );

  const data = useMemo(
    () => ({
      products: (workspace === 'warehouse' ? products : productCatalogRows(products, referenceCategories, referenceUoms)).map((row) => ({
        ...row,
        sheetTitle:
          inventoryProductPrimaryLabel(row) || String(row.name ?? row.id ?? ''),
      })),
      stock: warehouseRows(scopedStockQuants, referenceProducts, referenceLocations, referenceUoms).map((row) => ({
        ...row,
        sheetTitle: [row.warehouseProductName, row.warehouseLocationName].filter(Boolean).join(' · ') ||
          String(row.id ?? ''),
      })),
      transfers: warehouseTransferRows(transfers, referenceLocations).map((row) => ({
        ...row,
        sheetTitle: String(row.name ?? row.origin ?? row.id ?? ''),
      })),
      warehouses: warehouses as unknown as Record<string, unknown>[],
      adjustments: adjustments as unknown as Record<string, unknown>[],
      locations: locations as unknown as Record<string, unknown>[],
      lots: warehouseRows(lots, referenceProducts, []),
      serials: warehouseRows(serials, referenceProducts, referenceLocations),
      quality: warehouseRows(qualityChecks, referenceProducts, []),
      'quality-alerts': warehouseRows(qualityAlerts, referenceProducts, []),
      'cycle-counts': warehouseRows(cycleCounts, [], referenceLocations),
      'picking-waves': pickingWaves as unknown as Record<string, unknown>[],
      'stock-packages': stockPackages as unknown as Record<string, unknown>[],
      'warehouse-tasks': warehouseTasks as unknown as Record<string, unknown>[],
      routes: stockRoutes as unknown as Record<string, unknown>[],
      rules: stockRules as unknown as Record<string, unknown>[],
      'stock-moves': warehouseRows(stockMoves, referenceProducts, referenceLocations, referenceUoms),
      valuations: inventoryValuations as unknown as Record<string, unknown>[],
      replenishment: replenishmentRulesList as unknown as Record<
        string,
        unknown
      >[],
      'barcode-rules': barcodeRules as unknown as Record<string, unknown>[],
      'product-categories': workspace === 'products' ? productCatalogCategoryRows(productCategories) : productCategories as unknown as Record<
        string,
        unknown
      >[],
      'adjustment-reasons': adjustmentReasons as unknown as Record<
        string,
        unknown
      >[],
      'barcode-nomenclatures': barcodeNomenclatures as unknown as Record<
        string,
        unknown
      >[],
      'traceability-records': serialLotTraceability as unknown as Record<
        string,
        unknown
      >[],
      'traceability-reports': stockTraceabilityReports as unknown as Record<
        string,
        unknown
      >[],
    }),
    [
      workspace,
      products,
      scopedStockQuants,
      referenceProducts,
      referenceCategories,
      referenceLocations,
      referenceUoms,
      transfers,
      warehouses,
      adjustments,
      locations,
      lots,
      serials,
      qualityChecks,
      qualityAlerts,
      cycleCounts,
      pickingWaves,
      stockPackages,
      warehouseTasks,
      stockRoutes,
      stockRules,
      stockMoves,
      inventoryValuations,
      replenishmentRulesList,
      barcodeRules,
      productCategories,
      adjustmentReasons,
      barcodeNomenclatures,
      serialLotTraceability,
      stockTraceabilityReports,
    ],
  );

  const kpiStrips = useMemo<Record<string, { tiles: KpiTileDef[]; loading?: boolean }>>(
    () => ({
      transfers: {
        tiles: transferKpis(data.transfers, { t, now: new Date(), currencyCodeById: new Map(), sourceState: transfersRead.state }),
        loading: transfersLoading,
      },
    }),
    [data.transfers, transfersLoading, transfersRead.state, t],
  );

  const sourceDataState = {
    dashboard: mergeModuleStates([
      productsRead.state, stockQuantsRead.state, transfersRead.state, adjustmentsRead.state, stockMovesRead.state,
      shortAtpExceptionsRead.state, expiredLotExceptionsRead.state, openQcExceptionsRead.state,
      replenishmentRulesListRead.state, productCategoriesRead.state,
    ]),
    products: workspace === 'products'
      ? mergeModuleStates([productsRead.state, productCategoriesRead.state, uomsRead.state])
      : productsRead.state,
    'product-categories': productCategoriesRead.state,
    uoms: uomsRead.state,
    stock: lowStockQueue
      ? stockQueue.incomplete > 0
        ? { status: 'partial' as const, message: t('inventory.stockReadIncomplete', { defaultValue: 'Stock data incomplete' }) }
        : mergeModuleStates([stockQuantsRead.state, replenishmentRulesListRead.state])
      : stockQuantsRead.state,
    transfers: transfersRead.state,
    'stock-moves': stockMovesRead.state,
    warehouses: warehousesRead.state,
    adjustments: adjustmentsRead.state,
    locations: locationsRead.state,
    lots: lotsRead.state,
    serials: serialsRead.state,
    quality: qualityChecksRead.state,
    'cycle-counts': cycleCountsRead.state,
    'picking-waves': pickingWavesRead.state,
    'stock-packages': stockPackagesRead.state,
    'warehouse-tasks': warehouseTasksRead.state,
    routes: stockRoutesRead.state,
    rules: stockRulesRead.state,
    valuations: inventoryValuationsRead.state,
    replenishment: replenishmentRulesListRead.state,
    'barcode-rules': barcodeRulesRead.state,
    'barcode-nomenclatures': barcodeNomenclaturesRead.state,
    'adjustment-reasons': adjustmentReasonsRead.state,
    'traceability-records': serialLotTraceabilityRead.state,
    'traceability-reports': stockTraceabilityReportsRead.state,
    'cycle-wizard': cycleCountState,
    'location-tree': locationsRead.state,
    'quality-alerts': qualityAlertsRead.state,
    '3d-view': warehouseViewerState,
  };
  const dataState = workspace === 'warehouse' ? warehouseDataStates(sourceDataState) : sourceDataState;
  type InventoryTab = keyof typeof dataState;
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as InventoryTab]);
  const actionTabs: Record<string, InventoryTab> = {
    createProduct: 'products', createTransfer: 'transfers', createStockPicking: 'transfers',
    createStockLocation: 'locations', createWarehouse: 'warehouses', createQualityCheck: 'quality',
    createAdjustment: 'adjustments', createInventoryAdjustment: 'adjustments',
    createQualityAlert: 'quality-alerts', createReplenishmentRule: 'replenishment',
    createPickingWave: 'picking-waves', createProductCategory: 'product-categories',
    createBarcodeRule: 'barcode-rules', createAdjustmentReason: 'adjustment-reasons',
    createTraceabilityRecord: 'traceability-records', createTraceabilityReport: 'traceability-reports',
    createStockQuant: 'stock', createWarehouse3dZone: '3d-view',
  };
  const csvTabs: Partial<Record<InventoryCsvImportKind, InventoryTab>> = {
    productCategory: 'product-categories', product: 'products', productVariant: 'products',
    warehouse: 'warehouses', stockLocation: 'locations', stockQuant: 'stock', lot: 'lots',
  };
  const historyReady = workspace === 'inventory' && permissionsReady !== false && !!currentUser &&
    operatingCompanyId > 0n && String(activeCompanyId) === String(operatingCompanyId) && String(sessionOrganizationId) === String(orgId) &&
    checkPermission('inventory_adjustment', 'create').allowed &&
    [adjustmentsRead, productsRead, locationsRead, adjustmentReasonsRead].every(read => read.state.status === 'ready');
  const stockHistory = useStockHistory(
    { module: 'inventory', organizationId: orgId, companyId: operatingCompanyId, actor: identity },
    historyReady, quickActionForm?.history, adjustmentsQuery.refetch,
  );
  const stockChoices = { products, locations, reasons: adjustmentReasons };
  const quickActionUsable = stockHistory.usable && (quickActionForm == null || tabUsable(actionTabs[quickActionForm.action]));
  const csvSourceTab = csvKind == null ? undefined : csvTabs[csvKind];
  const csvSourceState = csvSourceTab == null ? undefined : dataState[csvSourceTab];
  const productsUsable = tabUsable('products');
  const categoriesUsable = tabUsable('product-categories');
  useEffect(() => { if (!categoriesUsable) setRenameCategoryRow(null); }, [categoriesUsable]);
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
    quickActionUsable, productsUsable, warehousesUsable, stockUsable, transfersUsable,
    qualityUsable, qualityAlertsUsable, activeTabUsable, cancelForm,
  ]);

  const handleFormSubmit = async (
    _tabId: string,
    action: string,
    formData: Record<string, unknown>,
  ) => {
    if (!tabUsable(actionTabs[action])) throw new Error('Required data is unavailable. Refresh and try again.');
    if (action === 'createProduct') {
      const productParams = prepareProductCreate(formData, pricelists, pricelistsRead.state, t);
      await createProduct.mutateAsync(productParams as unknown as CreateProductParams);
    } else if (action === 'createTransfer' || action === 'createStockPicking') {
      const stockPickingParams = toCreateStockPickingParamsFromForm(formData);
      if (!stockPickingParams) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
      await createStockPicking.mutateAsync(
        stockPickingParams as unknown as CreateStockPickingParams,
      );
    } else if (
      action === 'createAdjustment' ||
      action === 'createInventoryAdjustment'
    ) {
      const productRaw = formData.productId;
      if (productRaw === '' || productRaw == null) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
      const productRow = products.find(
        (p) => String(p.id) === String(productRaw),
      );
      const uomFromProduct = recordIdFromForm(productRow?.uomId ?? productRow?.uomPoId);
      if (uomFromProduct == null) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
      const adjustmentParams = toCreateInventoryAdjustmentParamsFromForm(
        formData,
        uomFromProduct,
      );
      if (!adjustmentParams) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
      await createInventoryAdjustment.mutateAsync(
        adjustmentParams as unknown as CreateInventoryAdjustmentParams,
      );
    } else if (action === 'createStockLocation') {
      const stockLocationParams = toCreateStockLocationParamsFromForm(formData);
      if (!stockLocationParams) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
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
        const location = setup.stockLocations?.find(row => String(row.id) === String(formData.lotStockId));
        if (!location) throw setupError();
        await createWarehouse.mutateAsync(buildFirstWarehouseParams(location.id, values) as unknown as CreateWarehouseParams);
      } else {
        const template = setup.templates.find(row => String(row.id) === String(formData.templateWarehouseId));
        if (!template) throw setupError();
        await createWarehouse.mutateAsync(buildCreateWarehouseParamsFromTemplate(template, values) as unknown as CreateWarehouseParams);
      }
    } else if (action === 'createQualityCheck') {
      const productRaw = formData.productId;
      if (productRaw === '' || productRaw == null) return;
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
      if (!name || teamRaw === '' || teamRaw == null) return;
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
        throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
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
      if (!name) return;
      await createPickingWave.mutateAsync(
        pickingWaveCreateParamsFromForm(formData) as unknown as CreatePickingWaveParams,
      );
    } else if (action === 'createProductCategory') {
      const productCategoryParams =
        toCreateProductCategoryParamsFromForm(formData);
      if (productCategoryParams)
        await createProductCategory.mutateAsync(
          productCategoryParams as unknown as CreateProductCategoryParams,
        );
    } else if (action === 'createBarcodeRule') {
      const barcodeRuleParams = toCreateBarcodeRuleParamsFromForm(formData);
      if (barcodeRuleParams)
        await createBarcodeRule.mutateAsync(
          barcodeRuleParams as unknown as CreateBarcodeRuleParams,
        );
    } else if (action === 'createAdjustmentReason') {
      const adjustmentReasonParams =
        toCreateAdjustmentReasonParamsFromForm(formData);
      if (adjustmentReasonParams)
        await createAdjustmentReason.mutateAsync(
          adjustmentReasonParams as unknown as CreateAdjustmentReasonParams,
        );
    } else if (action === 'createTraceabilityRecord') {
      const traceRecordParams =
        toCreateTraceabilityRecordParamsFromForm(formData);
      if (traceRecordParams)
        await createTraceabilityRecord.mutateAsync(
          traceRecordParams as unknown as CreateTraceabilityRecordParams,
        );
    } else if (action === 'createTraceabilityReport') {
      const traceReportParams =
        toCreateStockTraceabilityReportParamsFromForm(formData);
      if (traceReportParams)
        await createTraceabilityReport.mutateAsync(
          traceReportParams as unknown as CreateStockTraceabilityReportParams,
        );
    } else if (action === 'createStockQuant') {
      const stockQuantParams = toCreateStockQuantParamsFromForm(formData);
      if (!stockQuantParams) throw new Error(t('inventory.warehouseWorkspace.requiredValues', { defaultValue: 'Complete the required fields using available records. Your entries have been retained.' }));
      await createStockQuant.mutateAsync(
        stockQuantParams as unknown as CreateStockQuantParams,
      );
    } else if (action === 'createWarehouse3dZone') {
      const wid = formData.warehouseId;
      const lid = formData.locationId;
      if (wid === '' || wid == null || lid === '' || lid == null) return;
      await createWarehouse3dZone.mutateAsync({
        warehouseId: BigInt(String(wid)),
        locationId: BigInt(String(lid)),
        params: warehouse3dZoneParamsFromForm(
          formData,
        ) as unknown as CreateWarehouse3DZoneParams,
      });
    }
  };

  const isFormMutationPending =
    [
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
      createProduct,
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

  return (
    <>
      {activeTabUsable && formDialog}
      {historyReady && <WhatsAppHandoff
        modules={['inventory']}
        onUseLabel={t('inventory.historyDraft.begin', { defaultValue: 'Prepare stock adjustment' })}
        onUse={(item) => {
          const history = stockHistory.open(item);
          if (!history) return;
          const form = adjustmentReportForm(adjustmentFormConfig, history, stockChoices,
            t('inventory.historyDraft.reason', { defaultValue: 'Adjustment reason' }));
          setQuickActionForm({ form, action: 'createInventoryAdjustment', history });
        }}
      />}
      {workspace === 'warehouse' && <WarehouseSetupNotice
        status={setup.status}
        canManage={permissionsReady !== false && setupAccess.warehouse}
        canCreateLocation={permissionsReady !== false && setupAccess.location}
        needsCustomerLocation={setup.needsCustomerLocation}
        onLocations={permissionsReady !== false && checkPermission('stock_location', 'read').allowed ? () => setActiveTab('locations') : undefined}
        onRetry={(('onRetry' in warehousesRead.state && warehousesRead.state.onRetry) ||
          ('onRetry' in locationsRead.state && locationsRead.state.onRetry)) ? () => {
          if ('onRetry' in warehousesRead.state) warehousesRead.state.onRetry?.();
          if ('onRetry' in locationsRead.state) locationsRead.state.onRetry?.();
        } : undefined}
      />}
      {workspace === 'warehouse' && (activeTab === 'stock' || activeTab === 'cycle-counts' || (activeTab === 'cycle-wizard' && searchParams.has('countOrigin')))
        && identity && sessionOrganizationId === organizationId && operatingCompanyId > 0n && (
        <details className="mb-3 rounded-lg border bg-background" key={`offline:${catalogScope}`}
          data-testid="warehouse-offline-panel"
          open={searchParams.has('reviewIntent') || searchParams.has('countOrigin') || undefined}>
          <summary className="cursor-pointer px-4 py-3 text-sm font-medium">
            {t('inventory.offlineWarehouse.title')}
          </summary>
          <div className="px-4 pb-4">
            <WarehouseOfflinePanel
              actorIdentity={identity}
              organizationId={orgId}
              companyId={operatingCompanyId}
              allowCapture={permissionsReady === true && !!currentUser && checkPermission('stock_picking', 'write').allowed}
              warehouses={warehousesRead.state.status === 'ready' ? activeWarehouses : NO_REFERENCE_ROWS}
              cycleCounts={cycleCountsRead.state.status === 'ready' ? cycleCounts : NO_REFERENCE_ROWS}
              products={referenceProducts}
              uoms={referenceUoms}
              locations={referenceLocations}
              stockQuants={stockQuantsRead.state.status === 'ready' ? scopedQuants : undefined}
            />
          </div>
        </details>
      )}
      {lowStockQueue && (
        <div className="mb-3 space-y-2">
          <OwnerQueueScope queue="lowStockProducts" />
          {stockQueue.entries.some((entry) => entry.rows.length === 0) ? (
            <p className="text-sm text-muted-foreground">
              {t('inventory.dashboard.rulesWithoutStock', {
                defaultValue: '{{count}} reorder positions have no stock record. Open Replenishment to review those rules.',
                count: stockQueue.entries.filter((entry) => entry.rows.length === 0).length,
              })}
            </p>
          ) : null}
        </div>
      )}
      {/* A record selection must not outlive its actor, organization, or company. */}
      <ModuleView
        key={catalogScope}
        assistantFormBlocked={showCatalogReview || quickActionForm !== null || editProductRow !== null || editWarehouseRow !== null || partialTransferPicking !== null || assignPickingId !== null || supplierLineProductId !== null || packagingProductId !== null}
        config={config}
        data={data}
        dataLoading={{
          products: productsLoading,
          stock: stockQuantsLoading,
          transfers: transfersLoading,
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
      {workspace === 'inventory' && activeTab === '3d-view' && warehouseLot && (
        <EntityRecordSheet
          open
          onOpenChange={(open) => {
            if (!open) setWarehouseLotId(null);
          }}
          config={warehouseLotRecordSheet}
          record={warehouseLot}
        />
      )}
      {showCatalogReview && (
        <CatalogQualityReviewDialog
          key={`catalog-review:${catalogScope}`}
          organizationId={orgId}
          rows={catalogReviewRows}
          selectedIds={catalogReviewSelection?.scope === catalogScope ? catalogReviewSelection.ids : []}
          onClose={closeCatalogReview}
        />
      )}
      <FormModal
        open={createQualityAlertOpen && qualityUsable && qualityAlertsUsable}
        onOpenChange={setCreateQualityAlertOpen}
        config={qualityAlertCreateFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          await handleFormSubmit('quality-alerts', 'createQualityAlert', fd);
          setCreateQualityAlertOpen(false);
          setActiveTab('quality-alerts');
        }}
      />
      <FormModal
        key={
          assignQualityAlertId != null
            ? `assign-alert-${String(assignQualityAlertId)}`
            : 'assign-alert-closed'
        }
        open={assignQualityAlertId !== null && qualityAlertsUsable}
        onOpenChange={(open) => !open && setAssignQualityAlertId(null)}
        config={assignQualityAlertFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (assignQualityAlertId == null) return;
          const raw = fd.userIdentity;
          const hex =
            raw != null && String(raw).trim() !== ''
              ? String(raw).trim()
              : null;
          await assignQualityAlert.mutateAsync({
            alertId: assignQualityAlertId,
            userId: hex,
          });
          setAssignQualityAlertId(null);
        }}
      />
      <FormModal
        key={
          solveQualityAlertId != null
            ? `solve-alert-${String(solveQualityAlertId)}`
            : 'solve-alert-closed'
        }
        open={solveQualityAlertId !== null && qualityAlertsUsable}
        onOpenChange={(open) => !open && setSolveQualityAlertId(null)}
        config={solveQualityAlertForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (solveQualityAlertId == null) return;
          await solveQualityAlert.mutateAsync({
            alertId: solveQualityAlertId,
            description:
              fd.description != null && String(fd.description).trim() !== ''
                ? String(fd.description).trim()
                : null,
          });
          setSolveQualityAlertId(null);
        }}
      />
      <FormModal
        key={quickActionForm?.history?.reference}
        open={quickActionForm !== null && quickActionUsable}
        onOpenChange={(open) => !open && setQuickActionForm(null)}
        config={quickActionForm?.form ?? productFormConfig}
        isPending={isFormMutationPending}
        draft={quickActionForm?.history ? false : undefined}
        showSubmitSuccessToast={quickActionForm?.history ? false : undefined}
        onSubmit={async (formData) => {
          if (quickActionForm?.history) {
            const params = adjustmentReportParams(formData, quickActionForm.history, stockChoices);
            if (!params) throw new Error(t('inventory.historyDraft.invalid', {
              defaultValue: 'Choose a current product, internal location and active reason. Enter the physical count in the product stock unit.',
            }));
            await stockHistory.save(quickActionForm.history, () => createInventoryAdjustment.mutateAsync(params));
            setQuickActionForm(null);
          } else if (quickActionForm) {
            await handleFormSubmit(
              'dashboard',
              quickActionForm.action,
              formData,
            );
            setQuickActionForm(null);
          }
        }}
      />
      <FormModal
        key={`rename-category-${identity}-${sessionOrganizationId}-${operatingCompanyId}-${String(renameCategoryRow?.id ?? 'closed')}`}
        open={renameCategoryRow !== null && categoriesUsable}
        onOpenChange={(open) => { if (!open) { renameCategoryEpoch.current++; setRenameCategoryRow(null); } }}
        config={{
          ...newProductCategoryForm(t),
          id: 'rename-product-category', title: t('inventory.categoryActions.rename'),
          description: t('inventory.categoryActions.renameDescription'),
          sections: [{ id: 'category-name', fields: [{
            id: 'name', name: 'name', type: 'text', required: true,
            label: t('inventory.forms.newProductCategory.fields.name'),
            defaultValue: String(renameCategoryRow?.name ?? ''),
          }] }],
        }}
        draft={false}
        closeOnSubmit={false}
        showSubmitSuccessToast={false}
        isPending={renameCategory.isPending}
        submissionDisabled={permissionsReady === false || !checkPermission('product_category', 'write').allowed}
        onSubmit={async (fd) => {
          if (!renameCategoryRow || !categoriesUsable || permissionsReady === false || !checkPermission('product_category', 'write').allowed) throw new Error('Category unavailable.');
          const epoch = renameCategoryEpoch.current;
          await renameCategory.mutateAsync({ categoryId: renameCategoryRow.id as ScalarId,
            previousName: String(renameCategoryRow.name ?? ''), name: String(fd.name ?? '') });
          if (epoch === renameCategoryEpoch.current) setRenameCategoryRow(null);
        }}
      />
      <FormModal
        key={
          editProductRow
            ? `edit-product-${String(editProductRow.id)}`
            : 'edit-product-closed'
        }
        open={editProductRow !== null && productsUsable}
        onOpenChange={(open) => !open && setEditProductRow(null)}
        config={editProductModalConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (!editProductRow) return;
          const id = editProductRow.id as ScalarId;
          await updateProduct.mutateAsync({
            productId: id,
            params: {
              name:
                fd.name != null && String(fd.name).trim() !== ''
                  ? String(fd.name)
                  : undefined,
              standardPrice:
                fd.standardPrice != null && fd.standardPrice !== ''
                  ? Number(fd.standardPrice)
                  : undefined,
              listPrice:
                fd.listPrice != null && fd.listPrice !== ''
                  ? Number(fd.listPrice)
                  : undefined,
              description:
                fd.description != null && String(fd.description).trim() !== ''
                  ? String(fd.description)
                  : undefined,
              saleOk: fd.saleOk != null ? Boolean(fd.saleOk) : undefined,
              purchaseOk:
                fd.purchaseOk != null ? Boolean(fd.purchaseOk) : undefined,
              active: fd.active != null ? Boolean(fd.active) : undefined,
              isPublished:
                fd.isPublished != null ? Boolean(fd.isPublished) : undefined,
            },
          });
        }}
      />
      <FormModal
        key={
          variantProductId != null
            ? `variant-${String(variantProductId)}`
            : 'variant-closed'
        }
        open={variantProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setVariantProductId(null)}
        config={newProductVariantForm(t)}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (variantProductId == null) return;
          await createProductVariant.mutateAsync({
            productTmplId: variantProductId,
            params: {
              name: String(fd.name ?? '').trim(),
              attributeValueIds: [],
              standardPrice: Number(fd.standardPrice ?? 0),
              lstPrice: Number(fd.lstPrice ?? fd.standardPrice ?? 0),
              defaultCode: fd.defaultCode ? String(fd.defaultCode) : undefined,
              barcode: fd.barcode ? String(fd.barcode) : undefined,
            },
          });
        }}
      />
      <FormModal
        key={
          editWarehouseRow
            ? `edit-wh-${String(editWarehouseRow.id)}`
            : 'edit-wh-closed'
        }
        open={editWarehouseRow !== null && warehousesUsable}
        onOpenChange={(open) => !open && setEditWarehouseRow(null)}
        config={editWarehouseModalConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (!editWarehouseRow) return;
          const id = editWarehouseRow.id as ScalarId;
          // "Not configured" clears the QC location only when one is set.
          const qcStockLocRaw = fd.whQcStockLocId;
          const whQcStockLocId =
            qcStockLocRaw == null || String(qcStockLocRaw).trim() === ''
              ? undefined
              : scalarToU64(String(qcStockLocRaw));
          const clearWhQcStockLocId =
            whQcStockLocId === undefined && editWarehouseRow.whQcStockLocId != null
              ? true
              : undefined;
          await updateWarehouse.mutateAsync({
            warehouseId: id,
            params: {
              whQcStockLocId,
              clearWhQcStockLocId,
              name:
                fd.name != null && String(fd.name).trim() !== ''
                  ? String(fd.name)
                  : undefined,
              code:
                fd.code != null && String(fd.code).trim() !== ''
                  ? String(fd.code)
                  : undefined,
              active: fd.active != null ? Boolean(fd.active) : undefined,
              receptionSteps:
                fd.receptionSteps != null &&
                String(fd.receptionSteps).trim() !== ''
                  ? String(fd.receptionSteps)
                  : undefined,
              deliverySteps:
                fd.deliverySteps != null &&
                String(fd.deliverySteps).trim() !== ''
                  ? String(fd.deliverySteps)
                  : undefined,
              manufactureSteps:
                fd.manufactureSteps != null &&
                String(fd.manufactureSteps).trim() !== ''
                  ? String(fd.manufactureSteps)
                  : undefined,
              buyToResupply:
                fd.buyToResupply != null
                  ? Boolean(fd.buyToResupply)
                  : undefined,
              manufactureToResupply:
                fd.manufactureToResupply != null
                  ? Boolean(fd.manufactureToResupply)
                  : undefined,
              crossdock:
                fd.crossdock != null ? Boolean(fd.crossdock) : undefined,
              sequence:
                fd.sequence != null && fd.sequence !== ''
                  ? Number(fd.sequence)
                  : undefined,
              metadata:
                fd.metadata != null && String(fd.metadata).trim() !== ''
                  ? String(fd.metadata)
                  : undefined,
            },
          });
        }}
      />
      {moveQuantRow != null && stockUsable && moveQuantFormConfig ? (
        <FormModal
          key={`move-quant-${String(moveQuantRow.id ?? '')}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setMoveQuantRow(null);
              setMoveQuantError(null);
            }
          }}
          config={moveQuantFormConfig}
          closeOnSubmit={false}
          submitError={moveQuantError}
          isPending={stockQuantWorkflow.isPending}
          onSubmit={async (formData) => {
            setMoveQuantError(null);
            const quantId = moveQuantRow.id;
            const targetLocationId = formData.targetLocationId;
            const quant = scopedQuants.find((row) => String(row.id) === String(quantId));
            const target = locations.find((location) => String(location.id) === String(targetLocationId));
            const command = stockQuantMoveInput(quant, target, formData.quantity);
            if (!canMoveQuant || !command) {
              setMoveQuantError(t('inventory.warehouse3d.invalidMove', {
                defaultValue: 'Choose a different active internal location and enter a quantity within available stock.',
              }));
              return;
            }
            try {
              await stockQuantWorkflow.move(command, { navigateToNext: activeTab !== '3d-view' });
              setMoveQuantRow(null);
            } catch (error) {
              setMoveQuantError(
                error instanceof Error ? error.message : String(error),
              );
            }
          }}
        />
      ) : null}
      {partialTransferPicking != null && transfersUsable && partialTransferFormConfig ? (
        <FormModal
          key={`partial-transfer-${String(partialTransferPicking.id ?? '')}`}
          open
          onOpenChange={(open) => {
            if (!open) {
              setPartialTransferPicking(null);
              setPartialTransferError(null);
            }
          }}
          config={partialTransferFormConfig}
          closeOnSubmit={false}
          submitError={partialTransferError}
          isPending={pickingWorkflow.isPending}
          onSubmit={async (formData) => {
            setPartialTransferError(null);
            if (assignedMovesForPartialTransfer.length === 0) {
              setPartialTransferError(
                t('sales.forms.partialDelivery.errors.noAssignedMoves'),
              );
              return;
            }
            const pickingId = partialTransferPicking.id;
            if (pickingId == null) return;
            const plan = planPartialDelivery(
              assignedMovesForPartialTransfer.map((move) => ({
                moveId: String(move.id),
                orderedQty: move.productUomQty,
              })),
              formData,
            );
            if (!plan.ok) {
              setPartialTransferError(
                t(`sales.forms.partialDelivery.errors.${plan.error}`),
              );
              return;
            }
            try {
              await pickingWorkflow.partialValidate.execute(
                {
                  pickingId: String(pickingId),
                  shortMoves: plan.shortMoves,
                  createBackorder: formData.createBackorder === true,
                },
                { navigateToNext: true },
              );
              setPartialTransferPicking(null);
            } catch (error) {
              setPartialTransferError(
                error instanceof Error ? error.message : String(error),
              );
            }
          }}
        />
      ) : null}
      <FormModal
        key={
          assignPickingId != null
            ? `assign-${String(assignPickingId)}`
            : 'assign-closed'
        }
        open={assignPickingId !== null && transfersUsable}
        onOpenChange={(open) => !open && setAssignPickingId(null)}
        config={assignUserFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (assignPickingId == null) return;
          const raw = fd.userIdentity;
          const hex =
            raw != null && String(raw).trim() !== ''
              ? String(raw).trim()
              : null;
          await assignUserToPicking.mutateAsync({
            pickingId: assignPickingId,
            params: { userId: hex },
          });
        }}
      />
      <FormModal
        key={
          supplierLineProductId != null
            ? `supplier-${String(supplierLineProductId)}`
            : 'supplier-closed'
        }
        open={supplierLineProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setSupplierLineProductId(null)}
        config={productSupplierLineFormConfig}
        submissionDisabled={currenciesRead.state.status !== 'ready' || supplierCurrencyOptions.length === 0}
        formLeadingActions={currenciesRead.state.status === 'loading'
          ? <p role="status" className="text-sm text-muted-foreground">{t('inventory.currencyLoading', { defaultValue: 'Loading currencies…' })}</p>
          : currenciesRead.state.status === 'ready' && supplierCurrencyOptions.length === 0
            ? <p role="status" className="text-sm text-muted-foreground">{t('inventory.currencyEmpty', { defaultValue: 'No active currencies are available.' })}</p>
            : <ModuleDataNotice state={currenciesRead.state} />}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (supplierLineProductId == null) return;
          const partnerRaw = fd.partnerId;
          const curRaw = fd.currencyId;
          if (
            partnerRaw === '' ||
            partnerRaw == null ||
            curRaw === '' ||
            curRaw == null
          )
            return;
          const tmplRaw = fd.productTmplId;
          const tmplOpt =
            tmplRaw !== '' && tmplRaw != null && String(tmplRaw).trim() !== ''
              ? requiredFormId(tmplRaw)
              : requiredFormId(supplierLineProductId);
          await createProductSupplierInfo.mutateAsync({
            partnerId: requiredFormId(partnerRaw),
            productTmplId: tmplOpt,
            minQty: Number(fd.minQty ?? 0),
            price: Number(fd.price ?? 0),
            currencyId: requiredFormId(curRaw),
            delay: Math.floor(Number(fd.delay ?? 0)),
            sequence: Math.floor(Number(fd.sequence ?? 10)),
          });
          setSupplierLineProductId(null);
        }}
      />
      <FormModal
        key={
          packagingProductId != null
            ? `pkg-${String(packagingProductId)}`
            : 'pkg-closed'
        }
        open={packagingProductId !== null && productsUsable}
        onOpenChange={(open) => !open && setPackagingProductId(null)}
        config={productPackagingFormConfig}
        isPending={isFormMutationPending}
        onSubmit={async (fd) => {
          if (packagingProductId == null) return;
          const uomRaw = fd.uomId;
          const name = String(fd.name ?? '').trim();
          if (name === '' || uomRaw === '' || uomRaw == null) return;
          await createProductPackaging.mutateAsync({
            productId: packagingProductId,
            params: {
              name,
              qty: Number(fd.qty ?? 1),
              uomId: requiredFormId(uomRaw),
              barcode:
                fd.barcode != null && String(fd.barcode).trim() !== ''
                  ? String(fd.barcode)
                  : undefined,
              length: Number(fd.length ?? 0),
              width: Number(fd.width ?? 0),
              height: Number(fd.height ?? 0),
              weight: Number(fd.weight ?? 0),
              maxWeight: Number(fd.maxWeight ?? 0),
            },
          });
          setPackagingProductId(null);
        }}
      />
      {csvKind === 'product' ? (
        <ImportAssistantWizard
          sourceState={csvSourceState}
          key="product-assistant"
          open
          organizationId={organizationId}
          onOpenChange={(open) => !open && setCsvKind(null)}
          targetEntity="product"
          title={t('inventory.csvImport.productsTitle')}
          isImportPending={csvImports.importProduct.isPending}
          onImport={async (csvData) => {
            const pl = pricelists.find(
              (p) => p.currencyId != null && String(p.currencyId).trim() !== '',
            );
            if (pl == null || pl.currencyId == null) {
              throw new Error(t('inventory.csvImport.noPricelistCurrency'));
            }
            await csvImports.importProduct.mutateAsync({
              csvData,
              currencyId: numericFormId(pl.currencyId),
            });
          }}
        />
      ) : null}
      {csvKind && csvKind !== 'product' && csvFormConfig ? (
        <CsvImportModal
          sourceState={csvSourceState}
          trackedImport={{ companyId: operatingCompanyId }}
          organizationId={orgId}
          tableName={{ uomCategory: "uom_category", uom: "uom", productCategory: "product_category", product: "product", productVariant: "product_variant", warehouse: "warehouse", stockLocation: "stock_location", stockQuant: "stock_quant", lot: "stock_production_lot" }[csvKind]}
          key={csvKind}
          onClose={() => setCsvKind(null)}
          config={csvFormConfig}
          isPending={isFormMutationPending}
          onImport={async (text) => {
            if (csvKind === 'uomCategory')
              await csvImports.importUomCategory.mutateAsync(text);
            else if (csvKind === 'uom')
              await csvImports.importUom.mutateAsync(text);
            else if (csvKind === 'productCategory')
              await csvImports.importProductCategory.mutateAsync(text);
            else if (csvKind === 'productVariant')
              await csvImports.importProductVariant.mutateAsync(text);
            else if (csvKind === 'warehouse')
              await csvImports.importWarehouse.mutateAsync(text);
            else if (csvKind === 'stockLocation')
              await csvImports.importStockLocation.mutateAsync(text);
            else if (csvKind === 'stockQuant')
              await csvImports.importStockQuant.mutateAsync(text);
            else if (csvKind === 'lot')
              await csvImports.importLot.mutateAsync(text);
          }}
        />
      ) : null}
    </>
  );
}
