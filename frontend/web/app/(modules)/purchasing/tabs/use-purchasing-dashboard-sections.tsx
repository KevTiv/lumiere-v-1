'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useTranslation } from '@lumiere/i18n';
import {
  previousPeriodMs,
  timeRangeToMs,
  useRBAC,
  type EntityRow,
  type ModuleConfig,
  type TimeRangeValue,
} from '@lumiere/ui';
import { mapDashboardWidgets } from '@lumiere/ui/lib/dashboard-sections';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { createPageContentSection } from '@lumiere/ui/lib/page-composition';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import { purchaseOrderLabels } from '@lumiere/i18n/state-labels';
import { purchasingFinancialSummary, purchasingReviewCounts } from '../purchasing-financial-summary';
import { VendorPerformancePanel } from '../vendor-performance-panel';
import type { PurchasingConfigurationKind } from '../purchasing-configuration';
import type { PurchasingQuickActionState } from '../lib/purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';
import type { PurchasingFormsState } from '../hooks/use-purchasing-forms';

export interface UsePurchasingDashboardSectionsParams {
  moduleConfig: ModuleConfig;
  dashboardTimeRange: TimeRangeValue;
  orgId: bigint;
  operatingCompanyId: bigint;
  financialLocale: string;
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
  setQuickActionForm: (value: PurchasingQuickActionState | null) => void;
  setActiveTab: (tab: string) => void;
  openBlanketOrderCreate: () => Promise<void>;
  openPurchasingConfiguration: (kind: PurchasingConfigurationKind) => Promise<void>;
}

export function usePurchasingDashboardSections({
  moduleConfig,
  dashboardTimeRange,
  orgId,
  operatingCompanyId,
  financialLocale,
  purchasingData,
  purchasingForms,
  setQuickActionForm,
  setActiveTab,
  openBlanketOrderCreate,
  openPurchasingConfiguration,
}: UsePurchasingDashboardSectionsParams) {
  const { t } = useTranslation();
  const { permissionsReady, checkPermission } = useRBAC();
  const {
    ordersRead,
    orders,
    ordersToApproveRead,
    ordersToApprove,
    ordersPartialReceiptRead,
    ordersPartialReceipt,
    linesOverBilledRead,
    linesOverBilled,
    lines,
    products,
    uoms,
    currenciesQuery,
    currencies,
    vendorLabelById,
  } = purchasingData;
  const {
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    receiveLineFormConfig,
  } = purchasingForms;

  const liveSections = useMemo(() => {
    const now = new Date();
    const { startMs, endMs } = timeRangeToMs(dashboardTimeRange, now);
    const previousRange = previousPeriodMs(dashboardTimeRange, now);
    const scope = { organizationId: orgId, companyId: operatingCompanyId };
    const review = purchasingReviewCounts(
      {
        orders: { rows: orders, state: ordersRead.state },
        toApprove: { rows: ordersToApprove, state: ordersToApproveRead.state },
        partialReceipt: { rows: ordersPartialReceipt, state: ordersPartialReceiptRead.state },
        overBilled: { rows: linesOverBilled, state: linesOverBilledRead.state },
      },
      scope,
      { startMs, endMs },
      previousRange,
      now.getTime(),
    );
    const financial = purchasingFinancialSummary(
      orders,
      currencyCodeMap(currencies),
      scope,
      { startMs, endMs },
      previousRange,
      financialLocale,
      { orders: ordersRead.state, currencies: moduleQueryState(currenciesQuery) },
    );
    const vendorLabel = (id: string) =>
      vendorLabelById.get(id) ??
      (id
        ? t('purchasing.dashboard.exactVendor', { defaultValue: 'Vendor #{{id}}', id })
        : t('purchasing.dashboard.vendorUnavailable', { defaultValue: 'Vendor unavailable' }));

    return mapDashboardWidgets(moduleConfig, (w) => {
      if (w.type === 'stat-cards') {
        return {
          ...w,
          data: {
            stats: [
              {
                label: t('purchasing.dashboard.openPOs'),
                value: review.open?.toString() ?? '—',
                change: review.change,
                icon: 'FileText',
              },
              {
                label: t('purchasing.dashboard.confirmedOrderValue', {
                  defaultValue: 'Confirmed order value',
                }),
                value: financial.value,
                change: financial.change,
                icon: 'DollarSign',
              },
              {
                label: t('purchasing.dashboard.pendingReceipt'),
                value: review.pendingReceipt?.toString() ?? '—',
                icon: 'Truck',
              },
              {
                label: t('purchasing.dashboard.awaitingApproval'),
                value: review.toApprove?.toString() ?? '—',
                icon: 'Clock',
              },
              {
                label: t('purchasing.dashboard.partialReceipt', {
                  defaultValue: 'Partial receipt',
                }),
                value: review.partialReceipt?.toString() ?? '—',
                icon: 'Package',
              },
              {
                label: t('purchasing.dashboard.overBilled', {
                  defaultValue: 'Over-billed lines',
                }),
                value: review.overBilled?.toString() ?? '—',
                icon: 'AlertTriangle',
              },
              {
                label: t('purchasing.dashboard.receivedOrNotDue', {
                  defaultValue: 'Received or not yet due',
                }),
                value: review.receivedOrNotDue == null ? '—' : `${review.receivedOrNotDue}%`,
                icon: 'Gauge',
              },
            ],
          },
        };
      }
      if (w.type === 'quick-actions') {
        const handlers: Record<string, () => void> = {
          create_purchase_order: () =>
            setQuickActionForm({ form: purchaseOrderFormConfig, action: 'createPurchaseOrder' }),
          create_requisition: () =>
            setQuickActionForm({
              form: purchaseRequisitionFormConfig,
              action: 'createPurchaseRequisition',
            }),
          receive_goods: () =>
            setQuickActionForm({
              form: receiveLineFormConfig,
              action: 'receivePurchaseOrderLine',
            }),
          view_vendors: () => setActiveTab('vendors'),
          create_purchase_blanket_order: () => {
            void openBlanketOrderCreate().catch((e: unknown) => {
              toast.error(e instanceof Error ? e.message : String(e));
            });
          },
          create_purchase_contract: () => {
            void openPurchasingConfiguration('contract');
          },
          create_purchasing_integration_intent: () => {
            void openPurchasingConfiguration('integrationIntent');
          },
        };
        return {
          ...w,
          data: {
            ...w.data,
            actions: w.data.actions.map((a) => ({ ...a, onClick: handlers[a.id] })),
          },
        };
      }
      if (w.id === 'pur-by-vendor') {
        return {
          ...w,
          type: 'table' as const,
          title: t('purchasing.dashboard.vendorValueByCurrency', {
            defaultValue: 'Confirmed order value by vendor and currency',
          }),
          data: {
            columns: [
              { key: 'vendor', label: t('purchasing.dashboard.vendor', { defaultValue: 'Vendor' }) },
              {
                key: 'currency',
                label: t('purchasing.dashboard.currency', { defaultValue: 'Currency' }),
              },
              {
                key: 'value',
                label: t('purchasing.dashboard.orderValue', { defaultValue: 'Order value' }),
                align: 'right' as const,
              },
            ],
            rows:
              financial.status === 'ready' && financial.vendorsStatus === 'ready'
                ? financial.vendors.map((vendor) => ({
                    vendor: vendorLabel(vendor.vendorId),
                    currency: vendor.currency,
                    value: vendor.value,
                  }))
                : [{ vendor: t('common.recordsUnavailable'), currency: '—', value: '—' }],
          },
        };
      }
      if (w.id === 'pur-po-table') {
        const dateLabel = (date: Date | null) =>
          date
            ? new Intl.DateTimeFormat(financialLocale, {
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              }).format(date)
            : '—';
        const openRows =
          financial.status === 'ready'
            ? financial.openOrders.map((order) => ({
                po: order.name,
                vendor: vendorLabel(order.vendorId),
                amount: order.value,
                ordered: dateLabel(order.ordered),
                expected: dateLabel(order.expected),
                status: purchaseOrderLabels.label(order.state, t),
              }))
            : [
                {
                  po: t('common.recordsUnavailable'),
                  vendor: '—',
                  amount: '—',
                  ordered: '—',
                  expected: '—',
                  status: '—',
                },
              ];
        return { ...w, data: { ...(w.data as EntityRow), rows: openRows } };
      }
      return w;
    });
  }, [
    orders,
    ordersToApprove,
    ordersPartialReceipt,
    linesOverBilled,
    lines,
    moduleConfig,
    t,
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    receiveLineFormConfig,
    setActiveTab,
    setQuickActionForm,
    openBlanketOrderCreate,
    openPurchasingConfiguration,
    dashboardTimeRange,
    orgId,
    operatingCompanyId,
    ordersRead.state,
    ordersToApproveRead.state,
    ordersPartialReceiptRead.state,
    linesOverBilledRead.state,
    currencies,
    currenciesQuery,
    financialLocale,
    vendorLabelById,
  ]);

  const vendorInsights = useMemo(() => {
    if (
      operatingCompanyId <= 0n ||
      !permissionsReady ||
      !['purchase_order', 'purchase_order_line'].every((key) => checkPermission(key, 'read').allowed)
    ) {
      return [];
    }
    return [
      createPageContentSection({
        id: 'purchasing-vendor-performance',
        title: t('operationalWorkspaces.purchasing.title'),
        shortcut: t('operationalWorkspaces.purchasing.shortcut', {
          defaultValue: 'Vendor performance',
        }),
        content: (
          <VendorPerformancePanel
            key={String(orgId) + '/' + String(operatingCompanyId)}
            scope={{ organizationId: orgId, companyId: operatingCompanyId }}
            vendors={vendorLabelById}
            products={
              new Map(
                products.map((row) => [String(row.id), String(row.displayName ?? row.name ?? row.id)]),
              )
            }
            units={new Map(uoms.map((row) => [String(row.id), String(row.name ?? row.id)]))}
            currencies={currencyCodeMap(currencies)}
          />
        ),
      }),
    ];
  }, [
    permissionsReady,
    checkPermission,
    t,
    orgId,
    operatingCompanyId,
    vendorLabelById,
    products,
    uoms,
    currencies,
  ]);

  return { liveSections, vendorInsights };
}
