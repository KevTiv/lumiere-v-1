'use client';

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '@lumiere/i18n';
import type { EntityRow } from '@lumiere/ui';
import {
  canUseModuleData,
  mergeModuleStates,
  moduleCollection,
  moduleQueryState,
} from '@lumiere/ui/lib/module-data-state';
import { phCapture } from '@/lib/posthog-browser';
import { fetchSaleOrderCustomFields } from '@/lib/sale-order-custom-fields';
import { useWarehouseChoice } from '@/lib/use-warehouse-choice';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import type { TransitionNotice } from '@lumiere/erp-workflows';
import {
  useSaleOrders,
  useSaleOrderLines,
  usePricelists,
  usePickingBatches,
  useCreateSaleOrder,
  useCreatePricelist,
  useCreatePricelistItem,
  useCreatePickingBatch,
  useApplySaleOrderOptions,
  useUpdatePricelist,
  useDeletePricelist,
  useDeletePricelistItem,
  useStartPickingBatch,
  useCompletePickingBatch,
  useCancelPickingBatch,
  usePricelistItems,
  useImportSaleOrderCsv,
  useImportSaleOrderLineCsv,
  useDeliveryCarriers,
  useDeliveryPriceRules,
  useShippingMethods,
  usePosPaymentMethods,
  usePosLoyaltyPrograms,
  usePosLoyaltyCards,
  useCreateDeliveryCarrier,
  useCreateDeliveryPriceRule,
  useCreateShippingMethod,
  useCreatePaymentMethod,
  useCreateLoyaltyProgram,
  useCreateLoyaltyCard,
  useReturnOrders,
  useReturnOrderLines,
  useSaleCommissions,
  useSaleOrdersToApprove,
  useSaleCommissionsPending,
  useSettleSaleCommissions,
  useCancelSaleCommission,
  useReverseSaleCommissionSettlement,
  useAccrueSaleCommission,
  useCreateSaleCommissionPlan,
  useSaleCommissionPlans,
  useCreateSaleCommissionPlanSplit,
  useCreateSaleContract,
  useCreateSaleCpqConstraint,
  useCreateSalesIntegrationIntent,
  useRecordSalesIntegrationResult,
  useScheduleSalesSlaEscalation,
} from '@lumiere/query-hooks/hooks/sales';
import {
  useAccountMoves,
  useAccountPayments,
  useAccountJournals,
  useAccountAccounts,
  useAccountPaymentTerms,
  useAccountTaxes,
  useComputeInvoiceTotals,
  usePartnerCreditControls,
  usePartnerCreditHolds,
} from '@lumiere/query-hooks/hooks/accounting';
import {
  useStockPickings,
  useStockMoves,
  useProducts,
  useUoms,
  useProductCategories,
} from '@lumiere/query-hooks/hooks/inventory';
import { useContacts, useUsers } from '@lumiere/query-hooks/hooks/crm';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useSaleOrderWorkflow } from '@lumiere/query-hooks/hooks/sales-order-workflow';
import { useReturnOrderWorkflow } from '@lumiere/query-hooks/hooks/return-order-workflow';
import { useSaleOrderLineWorkflow } from '@lumiere/query-hooks/hooks/sale-order-line-workflow';
import { usePickingWorkflow } from '@lumiere/query-hooks/hooks/picking-workflow';
import { companySaleOrderIds } from '../sale-order-custom-columns';
import { useInvoiceFormConfig } from '../sale-order-dialogs';
import {
  INLINE_ERROR_TRANSITIONS,
  type SalesClientLoadedProps,
} from '../lib/sales-row-helpers';

export interface UseSalesDataParams {
  props: SalesClientLoadedProps;
  orgId: bigint;
  operatingCompanyId: bigint;
  activeTab: string;
  orderFieldCompany: string | undefined;
  identity: string | null | undefined;
  roles: string[] | undefined;
}

export function useSalesData({
  props,
  orgId,
  operatingCompanyId,
  activeTab,
  orderFieldCompany,
  identity,
  roles,
}: UseSalesDataParams) {
  const { t } = useTranslation();
  const { organizationId } = props;

  const ordersRead = moduleCollection(useSaleOrders(orgId, props.initialOrders));
  const orders = ordersRead.rows;
  const ordersLoading = ordersRead.state.status === 'loading';
  const orderLinesRead = moduleCollection(useSaleOrderLines(orgId, props.initialOrderLines));
  const orderLines = orderLinesRead.rows;
  const pricelistsQuery = usePricelists(orgId, props.initialPricelists);
  const pricelistsRead = moduleCollection(pricelistsQuery);
  const pricelists = pricelistsRead.rows;
  const pricelistItemsRead = moduleCollection(usePricelistItems(orgId, props.initialPricelistItems));
  const pricelistItems = pricelistItemsRead.rows;
  const deliveriesRead = moduleCollection(usePickingBatches(orgId, props.initialDeliveries));
  const deliveries = deliveriesRead.rows;
  const deliveryCarriersRead = moduleCollection(useDeliveryCarriers(orgId, props.initialDeliveryCarriers));
  const deliveryCarriers = deliveryCarriersRead.rows;
  const deliveryPriceRulesRead = moduleCollection(useDeliveryPriceRules(orgId, props.initialDeliveryPriceRules));
  const deliveryPriceRules = deliveryPriceRulesRead.rows;
  const shippingMethodsRead = moduleCollection(useShippingMethods(orgId, props.initialShippingMethods));
  const shippingMethods = shippingMethodsRead.rows;
  const posPaymentMethodsRead = moduleCollection(usePosPaymentMethods(operatingCompanyId, props.initialPosPaymentMethods));
  const posPaymentMethods = posPaymentMethodsRead.rows;
  const loyaltyProgramsRead = moduleCollection(usePosLoyaltyPrograms(orgId, props.initialLoyaltyPrograms));
  const loyaltyPrograms = loyaltyProgramsRead.rows;
  const loyaltyCardsRead = moduleCollection(usePosLoyaltyCards(orgId, props.initialLoyaltyCards));
  const loyaltyCards = loyaltyCardsRead.rows;
  const contactsRead = moduleCollection(useContacts(orgId, props.initialContacts));
  const contacts = contactsRead.rows;
  const { data: users = [] } = useUsers(orgId);
  const {
    options: warehouseFieldOptions,
    help: warehouseChoiceHelp,
    status: warehouseStatus,
  } = useWarehouseChoice(orgId, operatingCompanyId);
  const productsRead = moduleCollection(useProducts(orgId));
  const products = productsRead.rows;
  const { data: productCategories = [] } = useProductCategories(orgId);
  const uomsRead = moduleCollection(useUoms(orgId));
  const uoms = uomsRead.rows;
  const accountMovesRead = moduleCollection(useAccountMoves(orgId));
  const accountMoves = accountMovesRead.rows;
  const { data: accountPayments = [] } = useAccountPayments(orgId);
  const accountJournalsRead = moduleCollection(useAccountJournals(orgId));
  const accountJournals = accountJournalsRead.rows;
  const accountAccountsRead = moduleCollection(useAccountAccounts(orgId));
  const accountAccounts = accountAccountsRead.rows;
  const { data: paymentTerms = [] } = useAccountPaymentTerms(orgId);
  const { data: accountTaxes = [] } = useAccountTaxes(orgId);
  const { data: partnerCreditControls = [] } = usePartnerCreditControls(orgId);
  const partnerCreditHoldsRead = moduleCollection(usePartnerCreditHolds(orgId));
  const partnerCreditHolds = partnerCreditHoldsRead.rows;
  const currenciesQuery = useCurrencies();
  const { data: currencies = [] } = currenciesQuery;
  const stockPickingsRead = moduleCollection(useStockPickings(orgId, props.initialStockPickings));
  const stockPickings = stockPickingsRead.rows;
  const { data: stockMoves = [] } = useStockMoves(orgId);
  const returnOrdersRead = moduleCollection(useReturnOrders(orgId, props.initialReturnOrders));
  const returnOrders = returnOrdersRead.rows;
  const returnOrderLinesRead = moduleCollection(useReturnOrderLines(orgId, props.initialReturnOrderLines));
  const returnOrderLines = returnOrderLinesRead.rows;
  const saleCommissionsRead = moduleCollection(useSaleCommissions(orgId));
  const saleCommissions = saleCommissionsRead.rows;
  const { data: saleCommissionPlans = [] } = useSaleCommissionPlans(orgId);
  const saleOrdersToApproveRead = moduleCollection(useSaleOrdersToApprove(orgId));
  const saleOrdersToApprove = saleOrdersToApproveRead.rows;
  const saleCommissionsPendingRead = moduleCollection(useSaleCommissionsPending(orgId));
  const saleCommissionsPending = saleCommissionsPendingRead.rows;

  const settleSaleCommissions = useSettleSaleCommissions(orgId, operatingCompanyId);
  const cancelSaleCommission = useCancelSaleCommission(orgId, operatingCompanyId);
  const reverseSaleCommissionSettlement = useReverseSaleCommissionSettlement(orgId, operatingCompanyId);
  const accrueSaleCommission = useAccrueSaleCommission(orgId);
  const createSaleCommissionPlan = useCreateSaleCommissionPlan(orgId, operatingCompanyId);
  const createSaleCommissionPlanSplit = useCreateSaleCommissionPlanSplit(orgId, operatingCompanyId);
  const createSaleContract = useCreateSaleContract(orgId, operatingCompanyId);
  const createSaleCpqConstraint = useCreateSaleCpqConstraint(orgId, operatingCompanyId);
  const createSalesIntegrationIntent = useCreateSalesIntegrationIntent(orgId, operatingCompanyId);
  const recordSalesIntegrationResult = useRecordSalesIntegrationResult(orgId, operatingCompanyId);
  const scheduleSalesSlaEscalation = useScheduleSalesSlaEscalation(orgId, operatingCompanyId);

  const createSaleOrder = useCreateSaleOrder(orgId, operatingCompanyId);
  const createPricelist = useCreatePricelist(orgId);
  const createPricelistItem = useCreatePricelistItem(orgId);
  const createPickingBatch = useCreatePickingBatch(orgId, operatingCompanyId);

  const workflowSurface = useWorkflowSurface({ organizationId });
  const workflowCallbacks = {
    navigate: workflowSurface.navigate,
    record: workflowSurface.record,
    notify: (notice: TransitionNotice) => {
      // These forms render their own failure inline.
      if (notice.kind === 'error' && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return;
      workflowSurface.notify(notice);
      if (notice.kind === 'success' && notice.transitionId === 'sales.order.confirm') {
        phCapture('sale_order_confirmed', { organization_id: organizationId });
      }
      if (notice.kind === 'success' && notice.transitionId === 'sales.order.cancel') {
        phCapture('sale_order_cancelled', { organization_id: organizationId });
      }
    },
  };

  const saleOrderWorkflow = useSaleOrderWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('sales.actions.confirmSelected'),
      createInvoice: t('sales.actions.createInvoice'),
      sendQuotation: t('sales.actions.sendQuotation'),
      acceptQuotation: t('sales.actions.acceptQuotation', { defaultValue: 'Accept quotation' }),
      cancel: t('sales.actions.cancelOrders'),
      recalculateTotals: t('sales.actions.recalculateTotals'),
      lock: t('sales.actions.lockOrders'),
      unlock: t('sales.actions.unlockOrders'),
      edit: t('sales.actions.editOrder'),
    },
    workflowCallbacks,
  );
  const saleOrderLineWorkflow = useSaleOrderLineWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.actions.newSaleOrderLine'),
      update: t('sales.actions.editOrderLine', { defaultValue: 'Edit line' }),
      delete: t('sales.actions.deleteOrderLines', { defaultValue: 'Delete lines' }),
    },
    workflowCallbacks,
  );
  const applySaleOrderOptions = useApplySaleOrderOptions(orgId);
  const updatePricelist = useUpdatePricelist(orgId);
  const deletePricelist = useDeletePricelist(orgId);
  const deletePricelistItem = useDeletePricelistItem(orgId);
  const startPickingBatch = useStartPickingBatch(orgId);
  const completePickingBatch = useCompletePickingBatch(orgId);
  const cancelPickingBatch = useCancelPickingBatch(orgId);

  const importSaleOrderCsv = useImportSaleOrderCsv(orgId, operatingCompanyId);
  const importSaleOrderLineCsv = useImportSaleOrderLineCsv(orgId, operatingCompanyId);

  const createDeliveryCarrier = useCreateDeliveryCarrier(orgId, operatingCompanyId);
  const createDeliveryPriceRule = useCreateDeliveryPriceRule(orgId, operatingCompanyId);
  const createShippingMethod = useCreateShippingMethod(orgId, operatingCompanyId);
  const createPaymentMethod = useCreatePaymentMethod(orgId, operatingCompanyId);
  const createLoyaltyProgram = useCreateLoyaltyProgram(orgId, operatingCompanyId);
  const createLoyaltyCard = useCreateLoyaltyCard(orgId, operatingCompanyId);
  const createInvoiceFormConfig = useInvoiceFormConfig(organizationId);
  const returnOrderWorkflow = useReturnOrderWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.returnOrders.actions.create'),
      confirm: t('sales.returnOrders.actions.confirm'),
      receive: t('sales.returnOrders.actions.receive'),
      exchange: t('sales.returnOrders.actions.createExchange', {
        defaultValue: 'Create exchange order',
      }),
      cancel: t('sales.returnOrders.actions.cancel'),
      createCreditNote: t('sales.returnOrders.actions.createCreditNote'),
      notReceivable: t('sales.returnOrders.errors.notReceivable'),
    },
    workflowCallbacks,
  );
  const computeInvoiceTotals = useComputeInvoiceTotals(organizationId, operatingCompanyId);
  const pickingWorkflow = usePickingWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('inventory.transferActions.confirm'),
      assign: t('inventory.transferActions.assign'),
      validate: t('inventory.transferActions.validate'),
      partialValidate: t('sales.fulfillment.actions.partialValidate'),
      pack: t('sales.fulfillment.actions.pack'),
      cancel: t('inventory.transferActions.cancel'),
    },
    workflowCallbacks,
  );

  const orderFieldIds = useMemo(
    () => (orderFieldCompany ? companySaleOrderIds(orders as EntityRow[], orderFieldCompany) : []),
    [orderFieldCompany, orders],
  );
  const orderFieldsEnabled =
    activeTab === 'orders' && orderFieldCompany !== undefined && ordersRead.state.status === 'ready';
  const orderFieldsQuery = useQuery({
    queryKey: [
      'sale-order-custom-fields',
      organizationId,
      orderFieldCompany,
      identity,
      roles,
      orderFieldIds,
    ],
    queryFn: ({ signal }) => {
      if (!orderFieldCompany) throw new Error('An active company is required to read order fields');
      return fetchSaleOrderCustomFields(orderFieldCompany, orderFieldIds, signal);
    },
    enabled: orderFieldsEnabled,
    gcTime: 0,
    staleTime: 30_000,
    refetchOnWindowFocus: 'always',
    retry: false,
  });
  const orderFields =
    orderFieldsEnabled && orderFieldsQuery.isSuccess ? orderFieldsQuery.data : undefined;
  const orderFieldsState = orderFieldsEnabled
    ? moduleQueryState({ ...orderFieldsQuery, data: orderFields?.values })
    : undefined;

  const dataState = {
    dashboard: mergeModuleStates([
      ordersRead.state,
      orderLinesRead.state,
      returnOrdersRead.state,
      stockPickingsRead.state,
      saleCommissionsRead.state,
      saleOrdersToApproveRead.state,
      saleCommissionsPendingRead.state,
    ]),
    ops: mergeModuleStates([ordersRead.state, orderLinesRead.state]),
    orders: ordersRead.state,
    'order-lines': orderLinesRead.state,
    pricelists: pricelistsRead.state,
    'pricelist-items': pricelistItemsRead.state,
    deliveries: deliveriesRead.state,
    fulfillment: stockPickingsRead.state,
    returns: mergeModuleStates([returnOrdersRead.state, returnOrderLinesRead.state]),
    invoices: accountMovesRead.state,
    'delivery-price-rules': deliveryPriceRulesRead.state,
    'delivery-carriers': deliveryCarriersRead.state,
    'shipping-methods': shippingMethodsRead.state,
    'pos-payment-methods': posPaymentMethodsRead.state,
    'loyalty-programs': loyaltyProgramsRead.state,
    'loyalty-cards': loyaltyCardsRead.state,
  };
  type SalesTab = keyof typeof dataState;
  const tabUsable = (tab: string | undefined) =>
    tab == null || !(tab in dataState) || canUseModuleData(dataState[tab as SalesTab]);
  const actionTabs: Record<string, SalesTab> = {
    createSaleOrder: 'orders',
    createPricelist: 'pricelists',
    createPricelistItem: 'pricelist-items',
    createSaleOrderLine: 'order-lines',
    updateSaleOrderLine: 'order-lines',
    createReturnOrder: 'returns',
    createPickingBatch: 'deliveries',
    createDeliveryPriceRule: 'delivery-price-rules',
    createDeliveryCarrier: 'delivery-carriers',
    createShippingMethod: 'shipping-methods',
    createPaymentMethod: 'pos-payment-methods',
    createLoyaltyProgram: 'loyalty-programs',
    createLoyaltyCard: 'loyalty-cards',
  };

  const isFormMutationPending =
    createSaleOrder.isPending ||
    createPricelist.isPending ||
    createPricelistItem.isPending ||
    createPickingBatch.isPending ||
    saleOrderWorkflow.isPending ||
    saleOrderLineWorkflow.isPending ||
    updatePricelist.isPending ||
    deletePricelist.isPending ||
    deletePricelistItem.isPending ||
    startPickingBatch.isPending ||
    completePickingBatch.isPending ||
    cancelPickingBatch.isPending ||
    createDeliveryCarrier.isPending ||
    createDeliveryPriceRule.isPending ||
    createShippingMethod.isPending ||
    createPaymentMethod.isPending ||
    createLoyaltyProgram.isPending ||
    createLoyaltyCard.isPending ||
    returnOrderWorkflow.isPending ||
    importSaleOrderCsv.isPending ||
    importSaleOrderLineCsv.isPending ||
    computeInvoiceTotals.isPending ||
    pickingWorkflow.isPending;

  return {
    ordersRead,
    orders,
    ordersLoading,
    orderLinesRead,
    orderLines,
    pricelistsQuery,
    pricelistsRead,
    pricelists,
    pricelistItemsRead,
    pricelistItems,
    deliveriesRead,
    deliveries,
    deliveryCarriersRead,
    deliveryCarriers,
    deliveryPriceRulesRead,
    deliveryPriceRules,
    shippingMethodsRead,
    shippingMethods,
    posPaymentMethodsRead,
    posPaymentMethods,
    loyaltyProgramsRead,
    loyaltyPrograms,
    loyaltyCardsRead,
    loyaltyCards,
    contactsRead,
    contacts,
    users,
    warehouseFieldOptions,
    warehouseChoiceHelp,
    warehouseStatus,
    productsRead,
    products,
    productCategories,
    uomsRead,
    uoms,
    accountMovesRead,
    accountMoves,
    accountPayments,
    accountJournalsRead,
    accountJournals,
    accountAccountsRead,
    accountAccounts,
    paymentTerms,
    accountTaxes,
    partnerCreditControls,
    partnerCreditHoldsRead,
    partnerCreditHolds,
    currenciesQuery,
    currencies,
    stockPickingsRead,
    stockPickings,
    stockMoves,
    returnOrdersRead,
    returnOrders,
    returnOrderLinesRead,
    returnOrderLines,
    saleCommissionsRead,
    saleCommissions,
    saleCommissionPlans,
    saleOrdersToApproveRead,
    saleOrdersToApprove,
    saleCommissionsPendingRead,
    saleCommissionsPending,
    settleSaleCommissions,
    cancelSaleCommission,
    reverseSaleCommissionSettlement,
    accrueSaleCommission,
    createSaleCommissionPlan,
    createSaleCommissionPlanSplit,
    createSaleContract,
    createSaleCpqConstraint,
    createSalesIntegrationIntent,
    recordSalesIntegrationResult,
    scheduleSalesSlaEscalation,
    createSaleOrder,
    createPricelist,
    createPricelistItem,
    createPickingBatch,
    saleOrderWorkflow,
    saleOrderLineWorkflow,
    applySaleOrderOptions,
    updatePricelist,
    deletePricelist,
    deletePricelistItem,
    startPickingBatch,
    completePickingBatch,
    cancelPickingBatch,
    importSaleOrderCsv,
    importSaleOrderLineCsv,
    createDeliveryCarrier,
    createDeliveryPriceRule,
    createShippingMethod,
    createPaymentMethod,
    createLoyaltyProgram,
    createLoyaltyCard,
    createInvoiceFormConfig,
    returnOrderWorkflow,
    computeInvoiceTotals,
    pickingWorkflow,
    orderFieldsEnabled,
    orderFields,
    orderFieldsState,
    dataState,
    tabUsable,
    actionTabs,
    isFormMutationPending,
  };
}

export type SalesDataState = ReturnType<typeof useSalesData>;
