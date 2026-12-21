import type { TFunction } from 'i18next';
import {
  timeRangeToMs,
  type ModuleConfig,
  type TimeRangeValue,
} from '@lumiere/ui';
import { mapDashboardWidgets } from '@lumiere/ui/lib/dashboard-sections';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import { moduleHistoryTimestampMs } from '@lumiere/ui/lib/module-history-filter';
import { inventoryQuantity } from '@lumiere/erp-shared/replenishment-stock';
import { normalizedTag } from '@lumiere/erp-workflows';
import { groupBy } from '@/lib/utils';
import { isReadyTransfer, isWaitingTransfer } from '../transfer-kpis';
import {
  completedTransferCounts,
  inventoryCategoryCounts,
  inventoryStockValue,
} from '../inventory-dashboard-data';
import type { QuickActionFormState } from '../lib/inventory-client-helpers';
import type { InventoryQueriesResult } from '../hooks/use-inventory-queries';
import type { InventoryFormConfigsResult } from '../hooks/use-inventory-form-configs';

export interface BuildLiveDashboardSectionsArgs {
  t: TFunction;
  language: string | undefined;
  dashboardTimeRange: TimeRangeValue;
  moduleConfig: ModuleConfig;
  queries: InventoryQueriesResult;
  formConfigs: InventoryFormConfigsResult;
  setQuickActionForm: (state: QuickActionFormState | null) => void;
  navigateToWarehouses: () => void;
}

export function buildLiveDashboardSections({
  t,
  language,
  dashboardTimeRange,
  moduleConfig,
  queries,
  formConfigs,
  setQuickActionForm,
  navigateToWarehouses,
}: BuildLiveDashboardSectionsArgs) {
  const {
    scopedQuants,
    categoryByProduct,
    stockQueue,
    products,
    stockMoves,
    transfers,
    shortAtpExceptions,
    expiredLotExceptions,
    openQcExceptions,
    stockQuantsRead,
    replenishmentRulesListRead,
    productsRead,
    transfersRead,
    shortAtpExceptionsRead,
    expiredLotExceptionsRead,
    openQcExceptionsRead,
    currenciesRead,
    companyCurrency,
    currencyRows,
  } = queries;
  const {
    productFormConfig,
    transferFormConfig,
    adjustmentFormConfig,
    locationLabelById,
  } = formConfigs;

  const range = timeRangeToMs(dashboardTimeRange);
  const zeroStock = scopedQuants.filter(
    (quant) => (inventoryQuantity(quant.availableQuantity) ?? Infinity) <= 0,
  ).length;
  const pendingTransfers = transfers.filter(
    (transfer) => isReadyTransfer(transfer) || isWaitingTransfer(transfer),
  ).length;
  const count = (rows: readonly unknown[], status: string) =>
    status === 'ready' ? String(rows.length) : '—';
  const stockQueueReady =
    stockQuantsRead.state.status === 'ready' &&
    replenishmentRulesListRead.state.status === 'ready';

  return mapDashboardWidgets(moduleConfig, (widget) => {
    if (widget.id === 'inventory-exception-queue-cards' && widget.type === 'stat-cards') {
      const values = [
        count(shortAtpExceptions, shortAtpExceptionsRead.state.status),
        count(expiredLotExceptions, expiredLotExceptionsRead.state.status),
        count(openQcExceptions, openQcExceptionsRead.state.status),
      ];
      return {
        ...widget,
        data: {
          stats: widget.data.stats.map((stat, index) => ({
            ...stat,
            value: values[index] ?? '—',
          })),
        },
      };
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
              value:
                stockQuantsRead.state.status === 'ready' &&
                currenciesRead.state.status === 'ready'
                  ? inventoryStockValue(
                      scopedQuants,
                      currencyCodeMap(currencyRows),
                      companyCurrency,
                      language,
                    )
                  : '—',
              icon: 'DollarSign',
            },
            {
              label: t('inventory.dashboard.zeroStockAlerts'),
              value:
                stockQuantsRead.state.status === 'ready' &&
                scopedQuants.every((row) => inventoryQuantity(row.availableQuantity) != null)
                  ? String(zeroStock)
                  : '—',
              icon: 'AlertTriangle',
            },
            {
              label: t('inventory.dashboard.pendingTransfers'),
              value:
                transfersRead.state.status === 'ready'
                  ? String(pendingTransfers)
                  : '—',
              icon: 'Truck',
            },
          ],
        },
      };
    }
    if (widget.type === 'quick-actions') {
      const handlers: Record<string, () => void> = {
        create_product: () =>
          setQuickActionForm({ form: productFormConfig, action: 'createProduct' }),
        create_transfer: () =>
          setQuickActionForm({ form: transferFormConfig, action: 'createStockPicking' }),
        create_adjustment: () =>
          setQuickActionForm({ form: adjustmentFormConfig, action: 'createInventoryAdjustment' }),
        view_warehouses: navigateToWarehouses,
      };
      return {
        ...widget,
        data: {
          ...widget.data,
          actions: widget.data.actions.map((action) => ({
            ...action,
            onClick: handlers[action.id],
          })),
        },
      };
    }
    if (widget.id === 'inv-by-category' && widget.type === 'metrics') {
      const counts = inventoryCategoryCounts(
        scopedQuants,
        categoryByProduct,
        t('inventory.dashboard.categoryUnavailable', {
          defaultValue: 'Category unavailable',
        }),
      );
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
      return {
        ...widget,
        data: { ...widget.data, values: completedTransferCounts(transfers, range) },
      };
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
        .sort((left, right) => right.Moves - left.Moves)
        .slice(0, 6);
      return {
        ...widget,
        title: t('inventory.dashboard.stockTurnover'),
        data: { ...widget.data, values },
      };
    }
    if (widget.id === 'inv-low-stock-table' && widget.type === 'table') {
      const productById = new Map(products.map((product) => [String(product.id), product]));
      const rows = stockQueueReady
        ? stockQueue.entries.slice(0, 5).map((entry) => {
            const product = productById.get(entry.productId);
            return {
              sku: product?.defaultCode ?? '—',
              name: product?.name ?? t('inventory.dashboard.productFallback', { id: entry.productId }),
              location: locationLabelById.get(entry.locationId) ?? `#${entry.locationId}`,
              qty: entry.available,
              reorder: entry.minimum ?? '—',
              status:
                entry.reason === 'zero-stock'
                  ? t('inventory.dashboard.zeroAvailable', { defaultValue: 'Zero available' })
                  : t('inventory.dashboard.belowMinimum', { defaultValue: 'Below minimum' }),
            };
          })
        : [];
      return {
        ...widget,
        title:
          stockQueue.incomplete > 0
            ? t('inventory.dashboard.incompleteLowStock', {
                defaultValue: 'Low Stock Items · incomplete data',
              })
            : widget.title,
        data: { ...widget.data, rows },
      };
    }
    return widget;
  });
}
