'use client';

import { useMemo } from 'react';
import { isInventoryWorkspaceReadEnabled } from '@lumiere/stdb/subscriptions';
import { mergeModuleStates, moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { scopedStockRows, stockReorderQueue } from '@lumiere/erp-shared/replenishment-stock';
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
  useWarehouse3DZones,
  useOrgUsers,
  useProductPackagings,
  useProductSupplierInfos,
  useStockInventories,
} from '@lumiere/query-hooks/hooks/inventory';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useCompanies } from '@lumiere/query-hooks/hooks/organization-company';
import { operatingCompanyCurrencyCode } from '@/lib/operating-company-currency';
import { useIotDevices } from '@lumiere/query-hooks/hooks/iot';
import { usePricelists, type ProductPricelist } from '@lumiere/query-hooks/hooks/sales';
import { useContacts } from '@lumiere/query-hooks/hooks/crm';
import { useDocuments } from '@lumiere/query-hooks/hooks/documents';
import type { Product, Uom } from '@lumiere/stdb/types';
import { warehouseSetup } from '../warehouse-setup';
import { stockCategoriesByProduct } from '../inventory-dashboard-data';
import {
  NO_REFERENCE_ROWS,
  type InventoryWorkspace,
} from '../lib/inventory-client-helpers';

export interface UseInventoryQueriesOptions {
  workspace: InventoryWorkspace;
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  activeTab: string;
  initialProducts?: Product[];
  initialPricelists?: ProductPricelist[];
  initialUoms?: Uom[];
}

export function useInventoryQueries({
  workspace,
  organizationId,
  orgId,
  operatingCompanyId,
  activeTab,
  initialProducts,
  initialPricelists,
  initialUoms,
}: UseInventoryQueriesOptions) {
  const readEnabled = (resource: string) => isInventoryWorkspaceReadEnabled(workspace, resource);

  const productsRead = moduleCollection(useProducts(orgId, initialProducts, readEnabled('products')));
  const products = productsRead.rows;
  const productsLoading = productsRead.state.status === 'loading';
  const productCategoriesRead = moduleCollection(
    useProductCategories(orgId, undefined, readEnabled('product-categories') || activeTab === 'cycle-wizard', operatingCompanyId),
  );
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

  const stockScope = useMemo(
    () => ({ organizationId: orgId, companyId: operatingCompanyId }),
    [orgId, operatingCompanyId],
  );
  const activeWarehouses = useMemo(
    () =>
      scopedStockRows(warehouses, stockScope).filter(
        (warehouse) => warehouse.active !== false && warehouse.isActive !== false,
      ),
    [warehouses, stockScope],
  );
  const warehouseZonesRead = moduleCollection(
    useWarehouse3DZones(orgId, operatingCompanyId, workspace === 'inventory' && activeTab === '3d-view'),
  );
  const warehouseViewerState = mergeModuleStates([
    warehousesRead.state,
    warehouseZonesRead.state,
    locationsRead.state,
    stockQuantsRead.state,
    productsRead.state,
    productCategoriesRead.state,
    replenishmentRulesListRead.state,
  ]);
  const cycleCountState = mergeModuleStates([
    locationsRead.state,
    cycleCountsRead.state,
    productsRead.state,
    uomsRead.state,
  ]);

  const scopedQuants = useMemo(
    () => scopedStockRows(stockQuants, stockScope),
    [stockQuants, stockScope],
  );
  const stockQueue = useMemo(
    () => stockReorderQueue(scopedQuants, replenishmentRulesList, stockScope),
    [scopedQuants, replenishmentRulesList, stockScope],
  );
  const categoryByProduct = useMemo(
    () => stockCategoriesByProduct(products, productCategories),
    [products, productCategories],
  );

  return {
    productsRead,
    products,
    productsLoading,
    productCategoriesRead,
    productCategories,
    uomsRead,
    uoms,
    stockInventories,
    iotDevices,
    stockQuantsRead,
    stockQuants,
    stockQuantsLoading,
    transfersRead,
    transfers,
    transfersLoading,
    warehousesRead,
    warehouses,
    adjustmentsQuery,
    adjustmentsRead,
    adjustments,
    locationsRead,
    locations,
    referenceProducts,
    referenceCategories,
    referenceLocations,
    referenceUoms,
    setup,
    lotsRead,
    lots,
    serialsRead,
    serials,
    qualityChecksRead,
    qualityChecks,
    qualityAlertsRead,
    qualityAlerts,
    qualityTeams,
    cycleCountsRead,
    cycleCounts,
    pickingWavesRead,
    pickingWaves,
    stockPackagesRead,
    stockPackages,
    warehouseTasksRead,
    warehouseTasks,
    stockRoutesRead,
    stockRoutes,
    stockRulesRead,
    stockRules,
    stockMovesRead,
    stockMoves,
    inventoryValuationsRead,
    inventoryValuations,
    replenishmentRulesListRead,
    replenishmentRulesList,
    barcodeRulesRead,
    barcodeRules,
    adjustmentReasonsRead,
    adjustmentReasons,
    barcodeNomenclaturesRead,
    barcodeNomenclatures,
    serialLotTraceabilityRead,
    serialLotTraceability,
    stockTraceabilityReportsRead,
    stockTraceabilityReports,
    shortAtpExceptionsRead,
    shortAtpExceptions,
    expiredLotExceptionsRead,
    expiredLotExceptions,
    openQcExceptionsRead,
    openQcExceptions,
    orgUsers,
    pricelistsRead,
    pricelists,
    currenciesRead,
    currencyRows,
    companyCurrency,
    contacts,
    productSupplierInfos,
    productPackagings,
    erpDocuments,
    stockScope,
    activeWarehouses,
    warehouseZonesRead,
    warehouseViewerState,
    cycleCountState,
    scopedQuants,
    stockQueue,
    categoryByProduct,
  };
}

export type InventoryQueriesResult = ReturnType<typeof useInventoryQueries>;
