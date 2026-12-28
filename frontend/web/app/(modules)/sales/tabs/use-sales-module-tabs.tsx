'use client';

import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { toast } from 'sonner';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  EntityView,
  InvoiceListView,
  saleOrdersWithBoard,
} from '@lumiere/ui';
import { quickCreateHref } from '@lumiere/ui/lib/quick-create';
import type { EntityRow, EntityTableConfig, FormConfig, ModuleConfig } from '@lumiere/ui';
import { createPageContentSection } from '@lumiere/ui/lib/page-composition';
import { withDashboardSections } from '@lumiere/ui/lib/dashboard-sections';
import {
  canUseModuleData,
  mergeModuleStates,
  moduleQueryState,
} from '@lumiere/ui/lib/module-data-state';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import { chatterTargetFromRow, type ChatterTarget } from '@/lib/record-chatter';
import { CustomerActivityPanel } from '../customer-activity-panel';
import type { customerActivity } from '../customer-activity';
import { CommissionPlansTab } from '../commission-plans-tab';
import { orderCustomPivotGroups } from '../sale-order-custom-columns';
import { saleOrderLineCanBeDeleted } from '../sale-order-line-gates';
import type { saleOrderRecordHref } from '../sale-order-record';
import {
  SalesOpsPanel,
  parseOpsQueueFilter,
  type SalesOpsQueueId,
} from '../sales-ops-panel';
import { moveTypeTag, returnOrderRowId } from '../lib/sales-row-helpers';
import type { SalesDataState } from '../hooks/use-sales-data';
import type { SalesFormsState } from '../hooks/use-sales-forms';
import type { SalesOpsPrompts } from '../hooks/use-sales-ops-prompts';
import type { SalesEntityConfigs } from './use-sales-entity-configs';

export interface UseSalesModuleTabsParams {
  moduleConfig: ModuleConfig;
  liveSections: Parameters<typeof withDashboardSections>[1];
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  currentUserId: string | undefined;
  urlFilters: Record<string, string>;
  activityAllowed: boolean;
  activity: ReturnType<typeof customerActivity> | null;
  canReadLines: boolean;
  selectedReturnOrderId: string | null;
  orderHref: (order: Parameters<typeof saleOrderRecordHref>[0]) => string | undefined;
  pushRoute: (href: string) => void;
  navigateToSalesTab: (tab: string, filters?: Record<string, string>) => void;
  onImportOrderLineCsv: () => void;
  setQuickActionForm: (value: { form: FormConfig; action: string } | null) => void;
  setOpenReturnForm: (open: boolean) => void;
  setSelectedReturnOrderId: (id: string | null) => void;
  setChatterTarget: (target: ChatterTarget | null) => void;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
  opsPrompts: SalesOpsPrompts;
  entityConfigs: SalesEntityConfigs;
}

export function useSalesModuleTabs({
  moduleConfig,
  liveSections,
  organizationId,
  orgId,
  operatingCompanyId,
  currentUserId,
  urlFilters,
  activityAllowed,
  activity,
  canReadLines,
  selectedReturnOrderId,
  orderHref,
  pushRoute,
  navigateToSalesTab,
  onImportOrderLineCsv,
  setQuickActionForm,
  setOpenReturnForm,
  setSelectedReturnOrderId,
  setChatterTarget,
  salesData,
  salesForms,
  opsPrompts,
  entityConfigs,
}: UseSalesModuleTabsParams) {
  const { t } = useTranslation();
  const {
    ordersRead,
    orders,
    orderLinesRead,
    orderLines,
    accountMovesRead,
    accountMoves,
    accountJournalsRead,
    accountJournals,
    accountAccountsRead,
    accountAccounts,
    partnerCreditControls,
    partnerCreditHoldsRead,
    partnerCreditHolds,
    currenciesQuery,
    stockPickingsRead,
    stockPickings,
    returnOrdersRead,
    returnOrders,
    returnOrderLines,
    saleCommissionsRead,
    saleCommissions,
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
    saleOrderLineWorkflow,
    computeInvoiceTotals,
    orderFields,
  } = salesData;
  const {
    pricelistFormConfig,
    deliveryCarrierFormConfig,
    shippingMethodFormConfig,
    posPaymentMethodFormConfig,
    loyaltyProgramFormConfig,
    addSaleOrderLineFormConfig,
    editSaleOrderLineFormConfig,
    pricelistItemFormConfig,
    saleOrderFormConfig,
    pickingBatchFormConfig,
    loyaltyCardFormConfig,
    partnerNameById,
    invoiceCurrencyOptions,
  } = salesForms;
  const {
    promptCreateCommissionPlan,
    promptCreateCommissionPlanSplit,
    promptCreateSaleContract,
    promptCreateCpqConstraint,
    promptCreateIntegrationIntent,
    promptRecordIntegrationResult,
    promptScheduleSlaEscalation,
  } = opsPrompts;
  const {
    saleOrderRecordSheet,
    returnOrderLinesEntityConfig,
    fulfillmentEntityConfig,
    returnsEntityConfig,
    ordersEntityConfig,
    pricelistsEntityConfig,
    pricelistItemsEntityConfig,
    deliveriesEntityConfig,
  } = entityConfigs;

  const salesInvoices = useMemo(
    () => accountMoves.filter((m) => moveTypeTag(m as unknown as EntityRow) === 'OutInvoice'),
    [accountMoves],
  );

  const linesForSelectedReturn = useMemo(() => {
    if (selectedReturnOrderId == null) return [];
    return (returnOrderLines as EntityRow[]).filter(
      (line) => String(line.returnOrderId ?? line.return_order_id) === selectedReturnOrderId,
    );
  }, [returnOrderLines, selectedReturnOrderId]);

  return useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
          if (tab.id === 'orders' && tab.type === 'entity') {
            return {
              ...tab,
              insightSections: [
                ...(tab.insightSections ?? []),
                ...(activityAllowed
                  ? [
                      createPageContentSection({
                        id: 'sales-customer-activity',
                        title: t('operationalWorkspaces.p1.salesActivity', {
                          defaultValue: 'Customer orders and delivery risks',
                        }),
                        shortcut: t('operationalWorkspaces.p1.customerActivity', {
                          defaultValue: 'Customer activity',
                        }),
                        content: (
                          <CustomerActivityPanel
                            model={activity}
                            companyId={operatingCompanyId}
                            orderHref={orderHref}
                            canReadLines={canReadLines}
                          />
                        ),
                      }),
                    ]
                  : []),
              ],
              entityConfig: saleOrdersWithBoard(
                t,
                ordersEntityConfig,
                saleOrderPrimaryLabel,
                orderCustomPivotGroups(orderFields?.fields ?? []),
              ),
              createForm: saleOrderFormConfig,
              recordSheet: saleOrderRecordSheet,
            };
          }
          if (tab.id === 'order-lines' && tab.type === 'entity' && tab.entityConfig) {
            const base = tab.entityConfig;
            const view = base.view as EntityTableConfig;
            return {
              ...tab,
              createForm: addSaleOrderLineFormConfig,
              createLabel: t('sales.actions.newSaleOrderLine'),
              createAction: 'createSaleOrderLine',
              entityConfig: {
                ...base,
                view: {
                  ...view,
                  rowSelectionToggleOnClick: false,
                  actions: [
                    {
                      id: 'csv-sale-order-lines',
                      toolbarGroup: {
                        id: 'more-line-actions',
                        label: t('common.moreActions', { defaultValue: 'More actions' }),
                      },
                      label: t('sales.csvImport.toolbarOrderLines'),
                      onClick: onImportOrderLineCsv,
                    },
                    {
                      id: 'edit-sale-order-line',
                      toolbarGroup: {
                        id: 'more-line-actions',
                        label: t('common.moreActions', { defaultValue: 'More actions' }),
                      },
                      label: t('sales.actions.editOrderLine', {
                        defaultValue: 'Edit line',
                      }),
                      onClick: () =>
                        setQuickActionForm({
                          form: editSaleOrderLineFormConfig,
                          action: 'updateSaleOrderLine',
                        }),
                    },
                    {
                      id: 'delete-sale-order-lines',
                      label: t('sales.actions.deleteOrderLines', {
                        defaultValue: 'Delete lines',
                      }),
                      requiresSelection: true,
                      selection: 'multiple',
                      variant: 'destructive' as const,
                      isApplicable: (rows) =>
                        rows.every((r) => saleOrderLineCanBeDeleted(r, orders as EntityRow[])),
                      onClick: (rows) => {
                        for (const r of rows) {
                          // The workflow surface already reports the typed failure.
                          saleOrderLineWorkflow.remove.execute(String(r.id)).catch(() => undefined);
                        }
                      },
                    },
                    ...(view.actions ?? []),
                  ],
                },
              },
            };
          }
          if (tab.id === 'pricelists' && tab.type === 'entity') {
            return { ...tab, entityConfig: pricelistsEntityConfig, createForm: pricelistFormConfig };
          }
          if (tab.id === 'pricelist-items' && tab.type === 'entity') {
            return {
              ...tab,
              entityConfig: pricelistItemsEntityConfig,
              createForm: pricelistItemFormConfig,
              createLabel: t('sales.actions.newPricelistItem'),
              createAction: 'createPricelistItem',
            };
          }
          if (tab.id === 'deliveries' && tab.type === 'entity') {
            return {
              ...tab,
              entityConfig: deliveriesEntityConfig,
              createForm: pickingBatchFormConfig,
            };
          }
          if (tab.id === 'fulfillment' && tab.type === 'entity') {
            return { ...tab, entityConfig: fulfillmentEntityConfig };
          }
          if (tab.id === 'returns') {
            return {
              ...tab,
              type: 'custom' as const,
              primaryAction: (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setOpenReturnForm(true)}
                  data-testid="module-create-sales-returns"
                >
                  <Plus className="size-4" aria-hidden="true" />
                  {t('sales.actions.newReturnOrder')}
                </Button>
              ),
              customContent: (
                <div className="space-y-(--group-gap)">
                  <EntityView
                    config={returnsEntityConfig}
                    data={returnOrders as unknown as EntityRow[]}
                    onRowClick={(row) => {
                      const id = returnOrderRowId(row);
                      setSelectedReturnOrderId(id);
                      const target = chatterTargetFromRow('sales', 'returns', row);
                      if (target) setChatterTarget(target);
                    }}
                  />
                  <EntityView
                    config={returnOrderLinesEntityConfig}
                    data={linesForSelectedReturn as unknown as EntityRow[]}
                  />
                </div>
              ),
            };
          }
          if (tab.id === 'commission-plans') {
            const canCreateCommissionPlan = canUseModuleData(
              mergeModuleStates([ordersRead.state, orderLinesRead.state]),
            );
            return {
              ...tab,
              type: 'custom' as const,
              primaryAction: canCreateCommissionPlan ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => {
                    void promptCreateCommissionPlan().catch((e: unknown) => {
                      toast.error(e instanceof Error ? e.message : String(e));
                    });
                  }}
                  data-testid="module-create-sales-commission-plans"
                >
                  <Plus className="size-4" aria-hidden="true" />
                  {t('sales.ops.createCommissionPlan', { defaultValue: 'New commission plan' })}
                </Button>
              ) : undefined,
              customContent: <CommissionPlansTab orgId={orgId} partnerNameById={partnerNameById} />,
            };
          }
          if (tab.id === 'invoices') {
            return {
              ...tab,
              type: 'custom' as const,
              customContent: (
                <InvoiceListView
                  invoices={salesInvoices}
                  onSelectInvoice={(inv) =>
                    pushRoute(`/accounting/invoices/${encodeURIComponent(String(inv.id))}`)
                  }
                  onCreateInvoice={() => pushRoute(quickCreateHref('invoice'))}
                  worklistScope={{
                    organizationId,
                    companyId: operatingCompanyId,
                    userId: currentUserId,
                  }}
                  sourceState={mergeModuleStates([
                    accountMovesRead.state,
                    moduleQueryState(currenciesQuery),
                  ])}
                  currencyOptions={invoiceCurrencyOptions}
                  onRecalculateTotals={(inv) =>
                    void computeInvoiceTotals
                      .mutateAsync(inv.id as string | number | bigint)
                      .catch((error: unknown) => {
                        showWorkflowToast({
                          kind: 'error',
                          title: t('common.error.title'),
                          description: error instanceof Error ? error.message : String(error),
                        });
                      })
                  }
                />
              ),
            };
          }
          if (tab.id === 'ops') {
            const opsQueue = parseOpsQueueFilter(urlFilters);
            return {
              ...tab,
              type: 'custom' as const,
              customContent: (
                <SalesOpsPanel
                  queueStates={{
                    to_approve: saleOrdersToApproveRead.state,
                    sent_quotes: ordersRead.state,
                    credit_holds: partnerCreditHoldsRead.state,
                    open_deliveries: stockPickingsRead.state,
                    returns_receive: returnOrdersRead.state,
                    commissions_to_accrue: mergeModuleStates([
                      ordersRead.state,
                      saleCommissionsRead.state,
                    ]),
                    commissions_accrued: mergeModuleStates([
                      saleCommissionsPendingRead.state,
                      accountJournalsRead.state,
                      accountAccountsRead.state,
                    ]),
                    commissions_settled: saleCommissionsRead.state,
                  }}
                  activeQueue={opsQueue}
                  onQueueChange={(queue: SalesOpsQueueId) =>
                    navigateToSalesTab('ops', { queue })
                  }
                  orders={orders as unknown as EntityRow[]}
                  orderLines={orderLines as unknown as EntityRow[]}
                  partnerCreditControls={partnerCreditControls as unknown as EntityRow[]}
                  stockPickings={stockPickings as unknown as EntityRow[]}
                  returnOrders={returnOrders as unknown as EntityRow[]}
                  commissions={saleCommissions as unknown as EntityRow[]}
                  ordersToApprove={saleOrdersToApprove as unknown as EntityRow[]}
                  creditHolds={partnerCreditHolds as unknown as EntityRow[]}
                  commissionsPending={saleCommissionsPending as unknown as EntityRow[]}
                  accountMoves={accountMoves as unknown as EntityRow[]}
                  accountJournals={accountJournals}
                  accountAccounts={accountAccounts}
                  settlePending={settleSaleCommissions.isPending}
                  cancelPending={cancelSaleCommission.isPending}
                  reversePending={reverseSaleCommissionSettlement.isPending}
                  accruePending={accrueSaleCommission.isPending}
                  onSettleCommissions={async (input) => {
                    await settleSaleCommissions.mutateAsync({
                      commissionIds: input.commissionIds,
                      journalId: input.journalId,
                      expenseAccountId: input.expenseAccountId,
                      payableAccountId: input.payableAccountId,
                    });
                  }}
                  onCancelCommissions={async (commissionIds) => {
                    for (const commissionId of commissionIds) {
                      await cancelSaleCommission.mutateAsync({ commissionId });
                    }
                  }}
                  onReverseCommissions={async (commissionIds) => {
                    for (const commissionId of commissionIds) {
                      await reverseSaleCommissionSettlement.mutateAsync({
                        commissionId,
                      });
                    }
                  }}
                  onAccrueCommissions={async (items) => {
                    for (const item of items) {
                      await accrueSaleCommission.mutateAsync(item);
                    }
                  }}
                  onCreateCommissionPlan={promptCreateCommissionPlan}
                  onCreateCommissionPlanSplit={promptCreateCommissionPlanSplit}
                  onCreateSaleContract={promptCreateSaleContract}
                  onCreateCpqConstraint={promptCreateCpqConstraint}
                  onCreateIntegrationIntent={promptCreateIntegrationIntent}
                  onRecordIntegrationResult={promptRecordIntegrationResult}
                  onScheduleSlaEscalation={promptScheduleSlaEscalation}
                  advancedPending={
                    createSaleCommissionPlan.isPending ||
                    createSaleCommissionPlanSplit.isPending ||
                    createSaleContract.isPending ||
                    createSaleCpqConstraint.isPending ||
                    createSalesIntegrationIntent.isPending ||
                    recordSalesIntegrationResult.isPending ||
                    scheduleSalesSlaEscalation.isPending
                  }
                  onOpenOrdersTab={() => navigateToSalesTab('orders')}
                  onOpenFulfillment={() => navigateToSalesTab('fulfillment')}
                  onOpenReturns={() => navigateToSalesTab('returns')}
                />
              ),
            };
          }
          if (tab.id === 'loyalty-cards' && tab.type === 'entity') {
            return { ...tab, createForm: loyaltyCardFormConfig };
          }
          if (tab.id === 'delivery-carriers' && tab.type === 'entity') {
            return { ...tab, createForm: deliveryCarrierFormConfig };
          }
          if (tab.id === 'shipping-methods' && tab.type === 'entity') {
            return { ...tab, createForm: shippingMethodFormConfig };
          }
          if (tab.id === 'pos-payment-methods' && tab.type === 'entity') {
            return { ...tab, createForm: posPaymentMethodFormConfig };
          }
          if (tab.id === 'loyalty-programs' && tab.type === 'entity') {
            return { ...tab, createForm: loyaltyProgramFormConfig };
          }
          return tab;
        }),
      }) as ModuleConfig,
    [
      moduleConfig,
      liveSections,
      orderHref,
      activityAllowed,
      activity,
      canReadLines,
      saleOrderFormConfig,
      addSaleOrderLineFormConfig,
      editSaleOrderLineFormConfig,
      ordersEntityConfig,
      orderFields,
      saleOrderRecordSheet,
      pricelistsEntityConfig,
      pricelistItemsEntityConfig,
      pricelistItemFormConfig,
      pricelistFormConfig,
      deliveryCarrierFormConfig,
      shippingMethodFormConfig,
      posPaymentMethodFormConfig,
      loyaltyProgramFormConfig,
      deliveriesEntityConfig,
      pickingBatchFormConfig,
      fulfillmentEntityConfig,
      returnsEntityConfig,
      returnOrderLinesEntityConfig,
      returnOrders,
      linesForSelectedReturn,
      salesInvoices,
      pushRoute,
      invoiceCurrencyOptions,
      accountMovesRead,
      currenciesQuery,
      organizationId,
      operatingCompanyId,
      currentUserId,
      computeInvoiceTotals,
      loyaltyCardFormConfig,
      t,
      onImportOrderLineCsv,
      urlFilters,
      navigateToSalesTab,
      orders,
      orderLines,
      partnerCreditControls,
      partnerCreditHolds,
      stockPickings,
      saleCommissions,
      saleOrdersToApprove,
      saleCommissionsPending,
      partnerNameById,
      orgId,
      accountMoves,
      accountJournals,
      accountAccounts,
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
      saleOrderLineWorkflow.remove,
      saleOrdersToApproveRead.state,
      ordersRead.state,
      orderLinesRead.state,
      partnerCreditHoldsRead.state,
      stockPickingsRead.state,
      returnOrdersRead.state,
      saleCommissionsRead.state,
      saleCommissionsPendingRead.state,
      accountJournalsRead.state,
      accountAccountsRead.state,
      setQuickActionForm,
      setOpenReturnForm,
      setSelectedReturnOrderId,
      setChatterTarget,
      promptCreateCommissionPlan,
      promptCreateCommissionPlanSplit,
      promptCreateSaleContract,
      promptCreateCpqConstraint,
      promptCreateIntegrationIntent,
      promptRecordIntegrationResult,
      promptScheduleSlaEscalation,
    ],
  );
}
