'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { getRowField, useCurrencyFormat } from '@lumiere/ui';
import type { EntityRow } from '@lumiere/ui';
import {
  filterModuleHistoryRows,
  type ModuleHistoryFilter,
} from '@lumiere/ui/lib/module-history-filter';
import { currencyCodeMap } from '@lumiere/ui/lib/kpi-tiles';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import { saleOrderState, withAvailableOrderCashSummary } from '@lumiere/erp-workflows';
import type { customerActivity } from '../customer-activity';
import { rowsWithOrderCustomFields } from '../sale-order-custom-columns';
import { saleOrderKpiHref, saleOrderKpiSelection, saleOrderKpis } from '../sale-order-kpis';
import { pickingIsFulfillment } from '../lib/sales-row-helpers';
import type { SalesDataState } from './use-sales-data';
import type { SalesFormsState } from './use-sales-forms';

export interface UseSalesTableDataParams {
  orgId: bigint;
  operatingCompanyId: bigint;
  orderFieldCompany: string | undefined;
  orderQuery: string;
  orderHistory: ModuleHistoryFilter;
  activity: ReturnType<typeof customerActivity> | null;
  canReadLines: boolean;
  replaceRoute: (href: string) => void;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
}

export function useSalesTableData({
  orgId,
  operatingCompanyId,
  orderFieldCompany,
  orderQuery,
  orderHistory,
  activity,
  canReadLines,
  replaceRoute,
  salesData,
  salesForms,
}: UseSalesTableDataParams) {
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const {
    orders,
    ordersLoading,
    orderLinesRead,
    orderLines,
    pricelists,
    pricelistItems,
    deliveries,
    deliveryCarriers,
    deliveryPriceRules,
    shippingMethods,
    posPaymentMethods,
    loyaltyPrograms,
    loyaltyCards,
    accountMovesRead,
    accountMoves,
    currencies,
    stockPickingsRead,
    stockPickings,
    returnOrders,
    orderFields,
  } = salesData;
  const { partnerNameById } = salesForms;

  const fulfillmentPickings = useMemo(
    () => (stockPickings as EntityRow[]).filter((p) => pickingIsFulfillment(p)),
    [stockPickings],
  );

  const ordersForTable = useMemo(
    () =>
      orderFieldCompany && orderFields
        ? rowsWithOrderCustomFields(orders as EntityRow[], orderFieldCompany, orderFields)
        : (orders as EntityRow[]),
    [orderFieldCompany, orderFields, orders],
  );

  const data = useMemo(
    () => ({
      // Delivery / invoice / payment / balance are derived from canonical lines and invoices.
      orders: withAvailableOrderCashSummary(ordersForTable, {
        lines:
          orderLinesRead.state.status === 'ready'
            ? (orderLines as unknown as EntityRow[])
            : undefined,
        moves:
          accountMovesRead.state.status === 'ready'
            ? (accountMoves as unknown as EntityRow[])
            : undefined,
        pickings:
          stockPickingsRead.state.status === 'ready'
            ? (stockPickings as unknown as EntityRow[])
            : undefined,
      }).map((row) => ({
        ...row,
        state: saleOrderState(row),
        partnerName: partnerNameById.get(String(getRowField(row, 'partnerId'))) ?? '',
        sheetTitle: saleOrderPrimaryLabel(row) || String(row.reference ?? row.id ?? ''),
      })) as unknown as EntityRow[],
      'order-lines': orderLines as unknown as EntityRow[],
      pricelists: pricelists as unknown as EntityRow[],
      'pricelist-items': pricelistItems as unknown as EntityRow[],
      deliveries: deliveries as unknown as EntityRow[],
      fulfillment: fulfillmentPickings as unknown as EntityRow[],
      returns: returnOrders as unknown as EntityRow[],
      'delivery-price-rules': deliveryPriceRules as unknown as EntityRow[],
      'delivery-carriers': deliveryCarriers as unknown as EntityRow[],
      'shipping-methods': shippingMethods as unknown as EntityRow[],
      'pos-payment-methods': posPaymentMethods as unknown as EntityRow[],
      'loyalty-programs': loyaltyPrograms as unknown as EntityRow[],
      'loyalty-cards': loyaltyCards as unknown as EntityRow[],
    }),
    [
      ordersForTable,
      orderLines,
      accountMoves,
      stockPickings,
      orderLinesRead.state.status,
      accountMovesRead.state.status,
      stockPickingsRead.state.status,
      partnerNameById,
      pricelists,
      pricelistItems,
      deliveries,
      fulfillmentPickings,
      returnOrders,
      deliveryPriceRules,
      deliveryCarriers,
      shippingMethods,
      posPaymentMethods,
      loyaltyPrograms,
      loyaltyCards,
    ],
  );

  const selectedOrderKpi = saleOrderKpiSelection(orderQuery, orgId, operatingCompanyId);
  const kpiStrips = useMemo(
    () => ({
      orders: {
        tiles: saleOrderKpis(
          filterModuleHistoryRows(data.orders, orderHistory),
          {
            t,
            now: new Date(),
            locale,
            currencyCodeById: currencyCodeMap(currencies as EntityRow[]),
          },
          activity && canReadLines
            ? { orgId, companyId: operatingCompanyId, overdue: activity.overdue }
            : undefined,
        ),
        loading:
          ordersLoading ||
          (selectedOrderKpi === 'deliveryRisk' && orderLinesRead.state.status === 'loading'),
        selection: {
          key: selectedOrderKpi,
          onChange: (key: string | null) =>
            replaceRoute(saleOrderKpiHref(orderQuery, orgId, operatingCompanyId, key)),
        },
      },
    }),
    [
      data.orders,
      orderHistory,
      currencies,
      ordersLoading,
      selectedOrderKpi,
      orderLinesRead.state.status,
      t,
      locale,
      activity,
      canReadLines,
      orgId,
      operatingCompanyId,
      orderQuery,
      replaceRoute,
    ],
  );

  return { data, kpiStrips };
}
