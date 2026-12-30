import type { TFunction } from 'i18next';
import { mergeModuleStates } from '@lumiere/ui/lib/module-data-state';
import type { EntityRow } from '@lumiere/ui/lib/entity-view-types';
import type { KpiTileDef } from '@lumiere/ui/lib/kpi-tiles';
import { inventoryProductPrimaryLabel } from '@lumiere/stdb/read-models';
import { productCatalogCategoryRows, productCatalogRows } from '../product-catalog';
import { warehouseDataStates, warehouseRows, warehouseTransferRows } from '../warehouse-workspace';
import { transferKpis } from '../transfer-kpis';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryWorkspace } from './inventory-client-helpers';

export function buildInventoryTabData(args: {
  workspace: InventoryWorkspace;
  queries: InventoryQueriesResult;
  scopedStockQuants: InventoryQueriesResult['stockQuants'];
}) {
  const { workspace, queries, scopedStockQuants } = args;
  const {
    products,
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
  } = queries;

  return {
    products: (
      workspace === 'warehouse'
        ? products
        : productCatalogRows(products, referenceCategories, referenceUoms)
    ).map((row) => ({
      ...row,
      sheetTitle:
        inventoryProductPrimaryLabel(row) || String(row.name ?? row.id ?? ''),
    })),
    stock: warehouseRows(scopedStockQuants, referenceProducts, referenceLocations, referenceUoms).map((row) => ({
      ...row,
      sheetTitle:
        [row.warehouseProductName, row.warehouseLocationName].filter(Boolean).join(' · ') ||
        String(row.id ?? ''),
    })),
    transfers: warehouseTransferRows(transfers, referenceLocations).map((row) => ({
      ...row,
      sheetTitle: String(row.name ?? row.origin ?? row.id ?? ''),
    })),
    warehouses: warehouses as unknown as EntityRow[],
    adjustments: adjustments as unknown as EntityRow[],
    locations: locations as unknown as EntityRow[],
    lots: warehouseRows(lots, referenceProducts, []),
    serials: warehouseRows(serials, referenceProducts, referenceLocations),
    quality: warehouseRows(qualityChecks, referenceProducts, []),
    'quality-alerts': warehouseRows(qualityAlerts, referenceProducts, []),
    'cycle-counts': warehouseRows(cycleCounts, [], referenceLocations),
    'picking-waves': pickingWaves as unknown as EntityRow[],
    'stock-packages': stockPackages as unknown as EntityRow[],
    'warehouse-tasks': warehouseTasks as unknown as EntityRow[],
    routes: stockRoutes as unknown as EntityRow[],
    rules: stockRules as unknown as EntityRow[],
    'stock-moves': warehouseRows(stockMoves, referenceProducts, referenceLocations, referenceUoms),
    valuations: inventoryValuations as unknown as EntityRow[],
    replenishment: warehouseRows(replenishmentRulesList, referenceProducts, referenceLocations),
    'barcode-rules': barcodeRules as unknown as EntityRow[],
    'product-categories':
      workspace === 'products' || workspace === 'inventory'
        ? productCatalogCategoryRows(productCategories)
        : (productCategories as unknown as EntityRow[]),
    'adjustment-reasons': adjustmentReasons as unknown as EntityRow[],
    'barcode-nomenclatures': barcodeNomenclatures as unknown as EntityRow[],
    'traceability-records': serialLotTraceability as unknown as EntityRow[],
    'traceability-reports': stockTraceabilityReports as unknown as EntityRow[],
  };
}

export function buildInventoryKpiStrips(args: {
  transferRows: EntityRow[];
  transfersLoading: boolean;
  transfersState: InventoryQueriesResult['transfersRead']['state'];
  t: TFunction;
}): Record<string, { tiles: KpiTileDef[]; loading?: boolean }> {
  const { transferRows, transfersLoading, transfersState, t } = args;
  return {
    transfers: {
      tiles: transferKpis(transferRows, {
        t,
        now: new Date(),
        currencyCodeById: new Map(),
        sourceState: transfersState,
      }),
      loading: transfersLoading,
    },
  };
}

export function buildInventoryDataState(args: {
  workspace: InventoryWorkspace;
  queries: InventoryQueriesResult;
  lowStockQueue: boolean;
  t: TFunction;
}) {
  const { workspace, queries, lowStockQueue, t } = args;
  const sourceDataState = {
    dashboard: mergeModuleStates([
      queries.productsRead.state,
      queries.stockQuantsRead.state,
      queries.transfersRead.state,
      queries.adjustmentsRead.state,
      queries.stockMovesRead.state,
      queries.shortAtpExceptionsRead.state,
      queries.expiredLotExceptionsRead.state,
      queries.openQcExceptionsRead.state,
      queries.replenishmentRulesListRead.state,
      queries.productCategoriesRead.state,
    ]),
    products: queries.productsRead.state,
    'product-categories': queries.productCategoriesRead.state,
    uoms: queries.uomsRead.state,
    stock: lowStockQueue
      ? queries.stockQueue.incomplete > 0
        ? {
            status: 'partial' as const,
            message: t('inventory.stockReadIncomplete', {
              defaultValue: 'Stock data incomplete',
            }),
          }
        : mergeModuleStates([
            queries.stockQuantsRead.state,
            queries.replenishmentRulesListRead.state,
          ])
      : queries.stockQuantsRead.state,
    transfers: queries.transfersRead.state,
    'stock-moves': queries.stockMovesRead.state,
    warehouses: queries.warehousesRead.state,
    adjustments: queries.adjustmentsRead.state,
    locations: queries.locationsRead.state,
    lots: queries.lotsRead.state,
    serials: queries.serialsRead.state,
    quality: queries.qualityChecksRead.state,
    'cycle-counts': queries.cycleCountsRead.state,
    'picking-waves': queries.pickingWavesRead.state,
    'stock-packages': queries.stockPackagesRead.state,
    'warehouse-tasks': queries.warehouseTasksRead.state,
    routes: queries.stockRoutesRead.state,
    rules: queries.stockRulesRead.state,
    valuations: queries.inventoryValuationsRead.state,
    replenishment: queries.replenishmentRulesListRead.state,
    'barcode-rules': queries.barcodeRulesRead.state,
    'barcode-nomenclatures': queries.barcodeNomenclaturesRead.state,
    'adjustment-reasons': queries.adjustmentReasonsRead.state,
    'traceability-records': queries.serialLotTraceabilityRead.state,
    'traceability-reports': queries.stockTraceabilityReportsRead.state,
    'cycle-wizard': queries.cycleCountState,
    'location-tree': queries.locationsRead.state,
    'quality-alerts': queries.qualityAlertsRead.state,
    '3d-view': queries.warehouseViewerState,
  };

  if (workspace === 'warehouse') return warehouseDataStates(sourceDataState);
  // Catalog rows also join categories and units; stock lists depend on products alone.
  const products = mergeModuleStates([
    queries.productsRead.state,
    queries.productCategoriesRead.state,
    queries.uomsRead.state,
  ]);
  return {
    ...(workspace === 'inventory' ? warehouseDataStates(sourceDataState) : sourceDataState),
    products,
  };
}
