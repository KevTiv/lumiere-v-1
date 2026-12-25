'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useTranslation } from '@lumiere/i18n';
import {
  dashboardActivityRanges,
  percentChange,
  type EntityRow,
  type FormConfig,
  type ModuleConfig,
  type TimeRangeValue,
} from '@lumiere/ui';
import { mapDashboardWidgets } from '@lumiere/ui/lib/dashboard-sections';
import type { SaleOrderStateId } from '@lumiere/erp-shared/state-registry';
import { isSaleOrderConfirmed, isSaleOrderSent } from '@lumiere/erp-workflows';
import { groupBy, groupByMonth } from '@/lib/utils';
import { identityToHex } from '@/lib/helpdesk-display';
import { saleOrderStateChart } from '../sale-order-state-chart';
import { parseCommissionRatePercent } from '../sales-ops-panel';
import type { SalesDataState } from '../hooks/use-sales-data';
import type { SalesFormsState } from '../hooks/use-sales-forms';
import type { SalesOpsPrompts } from '../hooks/use-sales-ops-prompts';

export interface UseSalesDashboardSectionsParams {
  moduleConfig: ModuleConfig;
  dashboardTimeRange: TimeRangeValue;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
  opsPrompts: SalesOpsPrompts;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
  pushRoute: (href: string) => void;
  navigateToOrdersByState: (state: SaleOrderStateId) => void;
  navigateToSalesTab: (tab: string, filters?: Record<string, string>) => void;
}

export function useSalesDashboardSections({
  moduleConfig,
  dashboardTimeRange,
  salesData,
  salesForms,
  opsPrompts,
  setQuickActionForm,
  pushRoute,
  navigateToOrdersByState,
  navigateToSalesTab,
}: UseSalesDashboardSectionsParams) {
  const { t } = useTranslation();
  const {
    orders,
    orderLines,
    partnerCreditControls,
    partnerCreditHolds,
    returnOrders,
    stockPickings,
    saleCommissions,
    saleOrdersToApprove,
    saleCommissionsPending,
  } = salesData;
  const {
    saleOrderFormConfig,
    pricelistFormConfig,
    pickingBatchFormConfig,
    salesRepLabelByIdentity,
  } = salesForms;
  const {
    promptCreateCommissionPlan,
    promptCreateSaleContract,
    promptCreateIntegrationIntent,
  } = opsPrompts;

  const confirmedOrders = useMemo(() => orders.filter(isSaleOrderConfirmed), [orders]);

  return useMemo(() => {
    const { previousRange, inCurrentRange, inPreviousRange } =
      dashboardActivityRanges(dashboardTimeRange);

    const currentConfirmed = confirmedOrders.filter((o) => inCurrentRange(o as EntityRow));
    const previousConfirmed = confirmedOrders.filter((o) => inPreviousRange(o as EntityRow));

    const revenue = currentConfirmed.reduce((s, o) => s + Number(o.amountTotal ?? 0), 0);
    const previousRevenue = previousConfirmed.reduce((s, o) => s + Number(o.amountTotal ?? 0), 0);
    const orderCount = currentConfirmed.length;
    const previousOrderCount = previousConfirmed.length;
    const avgDeal = orderCount > 0 ? revenue / orderCount : 0;
    const previousAvgDeal = previousOrderCount > 0 ? previousRevenue / previousOrderCount : 0;
    const outstanding = orders.reduce((s, o) => s + Number(o.amountResidual ?? 0), 0);

    return mapDashboardWidgets(moduleConfig, (w) => {
      if (w.type === 'stat-cards') {
        if (w.id === 'sales-exception-queue-cards') {
          const awaitingApproval = saleOrdersToApprove.length;
          const sentQuotes = orders.filter(isSaleOrderSent).length;
          const creditHolds = partnerCreditHolds.length;
          const returnsToReceive = returnOrders.filter((r) => {
            const st = String((r as EntityRow).state ?? '').toLowerCase();
            return st === 'confirmed' || st === 'draft';
          }).length;
          const openDeliveries = stockPickings.filter((p) => {
            const row = p as EntityRow;
            if (Boolean(row.isReturn ?? row.is_return)) return false;
            const st = String(row.state ?? '').toLowerCase();
            return st !== 'done' && st !== 'cancel' && st !== 'cancelled';
          }).length;
          return {
            ...w,
            title: t('sales.dashboard.exceptionQueues', {
              defaultValue: 'Exception queues',
            }),
            data: {
              stats: [
                {
                  label: t('sales.dashboard.queues.awaitingApproval', {
                    defaultValue: 'Awaiting approval',
                  }),
                  value: String(awaitingApproval),
                  icon: 'FileText',
                  testId: 'sales-queue-to-approve',
                  onClick: () => navigateToSalesTab('ops', { queue: 'to_approve' }),
                },
                {
                  label: t('sales.dashboard.queues.sentQuotations', {
                    defaultValue: 'Sent quotations',
                  }),
                  value: String(sentQuotes),
                  icon: 'CheckCircle',
                  testId: 'sales-queue-sent',
                  onClick: () => navigateToSalesTab('ops', { queue: 'sent_quotes' }),
                },
                {
                  label: t('sales.dashboard.queues.creditHolds', {
                    defaultValue: 'Credit holds',
                  }),
                  value: String(creditHolds),
                  icon: 'AlertCircle',
                  testId: 'sales-queue-credit',
                  onClick: () => navigateToSalesTab('ops', { queue: 'credit_holds' }),
                },
                {
                  label: t('sales.dashboard.queues.returnsToReceive', {
                    defaultValue: 'Returns to receive',
                  }),
                  value: String(returnsToReceive),
                  icon: 'package',
                  testId: 'sales-queue-returns',
                  onClick: () => navigateToSalesTab('ops', { queue: 'returns_receive' }),
                },
                {
                  label: t('sales.dashboard.queues.openDeliveries', {
                    defaultValue: 'Open deliveries',
                  }),
                  value: String(openDeliveries),
                  icon: 'cart',
                  testId: 'sales-queue-pickings',
                  onClick: () => navigateToSalesTab('ops', { queue: 'open_deliveries' }),
                },
                {
                  label: t('sales.dashboard.queues.commissionsToAccrue', {
                    defaultValue: 'To accrue',
                  }),
                  value: String(
                    confirmedOrders.filter((o) => {
                      const rate = parseCommissionRatePercent(o as EntityRow);
                      if (rate <= 0) return false;
                      const oid = String((o as EntityRow).id ?? '');
                      return !saleCommissions.some((c) => {
                        const row = c as EntityRow;
                        const stc = String(row.state ?? '').toLowerCase();
                        if (stc === 'cancelled') return false;
                        return String(row.saleOrderId ?? row.sale_order_id ?? '') === oid;
                      });
                    }).length,
                  ),
                  icon: 'FileText',
                  testId: 'sales-queue-commissions-to-accrue',
                  onClick: () =>
                    navigateToSalesTab('ops', {
                      queue: 'commissions_to_accrue',
                    }),
                },
                {
                  label: t('sales.dashboard.queues.commissionsAccrued', {
                    defaultValue: 'Commissions accrued',
                  }),
                  value: String(saleCommissionsPending.length),
                  icon: 'FileText',
                  testId: 'sales-queue-commissions',
                  onClick: () =>
                    navigateToSalesTab('ops', {
                      queue: 'commissions_accrued',
                    }),
                },
                {
                  label: t('sales.dashboard.queues.commissionsSettled', {
                    defaultValue: 'Commissions settled',
                  }),
                  value: String(
                    saleCommissions.filter(
                      (c) => String((c as EntityRow).state ?? '').toLowerCase() === 'settled',
                    ).length,
                  ),
                  icon: 'CheckCircle',
                  testId: 'sales-queue-commissions-settled',
                  onClick: () =>
                    navigateToSalesTab('ops', {
                      queue: 'commissions_settled',
                    }),
                  },
              ],
            },
          };
        }
        return {
          ...w,
          data: {
            stats: [
              {
                label: 'Revenue MTD',
                value: `$${revenue.toLocaleString()}`,
                change: previousRange ? percentChange(revenue, previousRevenue) : undefined,
                icon: 'TrendingUp',
              },
              {
                label: 'Orders Confirmed',
                value: String(orderCount),
                change: previousRange ? percentChange(orderCount, previousOrderCount) : undefined,
                icon: 'ShoppingCart',
              },
              {
                label: 'Avg Deal Size',
                value: `$${Math.round(avgDeal).toLocaleString()}`,
                change: previousRange ? percentChange(avgDeal, previousAvgDeal) : undefined,
                icon: 'DollarSign',
              },
              {
                label: 'Outstanding AR',
                value: `$${Math.round(outstanding).toLocaleString()}`,
                icon: 'AlertCircle',
              },
            ],
          },
        };
      }
      if (w.type === 'quick-actions') {
        const handlers: Record<string, () => void> = {
          create_sale_order: () =>
            setQuickActionForm({
              form: saleOrderFormConfig,
              action: 'createSaleOrder',
            }),
          create_pricelist: () =>
            setQuickActionForm({
              form: pricelistFormConfig,
              action: 'createPricelist',
            }),
          new_delivery: () =>
            setQuickActionForm({
              form: pickingBatchFormConfig,
              action: 'createPickingBatch',
            }),
          view_pipeline: () => pushRoute('/crm'),
          create_commission_plan: () => {
            void promptCreateCommissionPlan().catch((e: unknown) => {
              toast.error(e instanceof Error ? e.message : String(e));
            });
          },
          create_sale_contract: () => {
            void promptCreateSaleContract().catch((e: unknown) => {
              toast.error(e instanceof Error ? e.message : String(e));
            });
          },
          create_integration_intent: () => {
            void promptCreateIntegrationIntent().catch((e: unknown) => {
              toast.error(e instanceof Error ? e.message : String(e));
            });
          },
        };
        return {
          ...w,
          data: {
            ...w.data,
            actions: w.data.actions.map((a) => ({
              ...a,
              onClick: handlers[a.id],
            })),
          },
        };
      }
      if (w.id === 'sales-revenue-trend') {
        const monthlyRevenue = groupByMonth(
          confirmedOrders,
          (o) => Number(o.dateOrder ?? 0) / 1000,
          (o) => Number(o.amountTotal ?? 0),
          'Revenue',
          6,
        );
        return {
          ...w,
          data: {
            ...(w.data as EntityRow),
            values: monthlyRevenue,
          },
        };
      }
      if (w.id === 'sales-by-rep') {
        const byRep = groupBy(confirmedOrders, (o) => {
          const key = identityToHex(o.userId);
          return salesRepLabelByIdentity.get(key) ?? 'Unassigned';
        });
        const repMetrics = Object.entries(byRep)
          .map(([rep, repOrders]) => ({
            label: rep,
            value: Math.round(repOrders.reduce((s, o) => s + Number(o.amountTotal ?? 0), 0)),
            max: 0,
            color: 'hsl(var(--chart-1))',
          }))
          .sort((a, b) => b.value - a.value)
          .slice(0, 4);
        const maxVal = repMetrics[0]?.value ?? 1;
        const metricsWithMax = repMetrics.map((m) => ({ ...m, max: maxVal }));
        return { ...w, data: { metrics: metricsWithMax } };
      }
      if (w.id === 'sales-by-product') {
        const byProduct = groupBy(orderLines, (l) => String(l.name ?? `Product ${l.productId}`));
        const productValues = Object.entries(byProduct)
          .map(([product, lines]) => ({
            product,
            Revenue: Math.round(lines.reduce((s, l) => s + Number(l.priceSubtotal ?? 0), 0)),
          }))
          .sort((a, b) => b.Revenue - a.Revenue)
          .slice(0, 4);
        return {
          ...w,
          data: {
            ...(w.data as EntityRow),
            values: productValues,
          },
        };
      }
      if (w.type === 'donut-chart' && w.id === 'sales-orders-by-state') {
        return {
          ...w,
          title: t('sales.dashboard.ordersByState'),
          data: saleOrderStateChart(orders, t, navigateToOrdersByState),
        };
      }
      return w;
    });
  }, [
    orders,
    confirmedOrders,
    orderLines,
    moduleConfig,
    t,
    saleOrderFormConfig,
    pricelistFormConfig,
    pickingBatchFormConfig,
    pushRoute,
    salesRepLabelByIdentity,
    navigateToOrdersByState,
    navigateToSalesTab,
    partnerCreditControls,
    partnerCreditHolds,
    returnOrders,
    stockPickings,
    saleCommissions,
    saleOrdersToApprove,
    saleCommissionsPending,
    dashboardTimeRange,
    setQuickActionForm,
    promptCreateCommissionPlan,
    promptCreateSaleContract,
    promptCreateIntegrationIntent,
  ]);
}
