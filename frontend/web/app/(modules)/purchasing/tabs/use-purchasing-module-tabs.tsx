'use client';

import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  CSV_IMPORT_CONTRACTS,
  purchaseRfqsTableConfig,
  type DashboardSection,
  type EntityRecordSheetConfig,
  type EntityRow,
  type EntityTableConfig,
  type EntityViewConfig,
  type ModuleConfig,
} from '@lumiere/ui';
import { withDashboardSections } from '@lumiere/ui/lib/dashboard-sections';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { currencyCodeMap, type KpiTileDef } from '@lumiere/ui/lib/kpi-tiles';
import {
  purchaseInvoiceStatus,
  purchaseOrderLineState,
  purchaseOrderState,
  purchaseRequisitionState,
} from '@lumiere/erp-shared/state-registry';
import { PurchaseDiscrepancyPanel } from '../purchase-discrepancy-panel';
import { PurchasingBlanketWorkspace } from '../purchasing-blanket-workspace';
import { PurchasingConfigurationWorkspace } from '../purchasing-configuration-workspace';
import type { PurchasingConfigurationKind } from '../purchasing-configuration';
import type { PurchasingOperationDialogRequest } from '../purchasing-operation-dialogs';
import { PurchasingOpsSod } from '../purchasing-ops-sod';
import { purchaseMatchRecovery } from '../purchase-match-recovery';
import { purchaseOrderKpis } from '../purchase-order-kpis';
import { isDropshipPo, type PurchasingQuickActionState } from '../lib/purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';
import type { PurchasingFormsState } from '../hooks/use-purchasing-forms';

export interface UsePurchasingModuleTabsParams {
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  financialLocale: string;
  moduleConfig: ModuleConfig;
  liveSections: Parameters<typeof withDashboardSections>[1];
  vendorInsights: DashboardSection[];
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
  ordersEntityConfig: EntityViewConfig;
  purchaseOrderRecordSheet: EntityRecordSheetConfig;
  linesEntityConfig: EntityViewConfig;
  requisitionsEntityConfig: EntityViewConfig;
  landedCostsEntityConfig: EntityViewConfig;
  rfqBidsEntityConfig: EntityViewConfig;
  purchaseReturnsEntityConfig: EntityViewConfig;
  supplierIntakesEntityConfig: EntityViewConfig;
  blanketActionRequest: {
    kind: 'create' | 'release';
    token: number;
    targetTab?: 'blanket-orders' | 'operations';
  } | null;
  configurationActionRequest: { kind: PurchasingConfigurationKind; token: number } | null;
  onImportSupplierInfoCsv: () => void;
  setQuickActionForm: (value: PurchasingQuickActionState | null) => void;
  setOperationDialogRequest: (request: PurchasingOperationDialogRequest | null) => void;
  openCreateRfqFromRequisition: (requisitionId?: string) => Promise<void>;
  openAddRfqBid: () => Promise<void>;
  openAwardRfqBid: () => Promise<void>;
  openCreatePurchaseReturn: () => Promise<void>;
  openPurchaseReturns: () => Promise<void>;
  openVendorCreditFromReturn: () => Promise<void>;
  openBlanketOrderCreate: () => Promise<void>;
  openBlanketRelease: () => Promise<void>;
  openPurchasingConfiguration: (kind: PurchasingConfigurationKind) => Promise<void>;
  promptRecordIntegrationResult: () => Promise<void>;
  releaseBlanket: (
    blanketOrderId: bigint,
    params: Parameters<
      PurchasingDataState['purchasingWorkflow']['releaseBlanket']['execute']
    >[0]['params'],
  ) => Promise<void>;
  openPurchaseOrder: (purchaseOrderId: string) => void;
}

export function usePurchasingModuleTabs({
  organizationId,
  orgId,
  operatingCompanyId,
  financialLocale,
  moduleConfig,
  liveSections,
  vendorInsights,
  purchasingData,
  purchasingForms,
  ordersEntityConfig,
  purchaseOrderRecordSheet,
  linesEntityConfig,
  requisitionsEntityConfig,
  landedCostsEntityConfig,
  rfqBidsEntityConfig,
  purchaseReturnsEntityConfig,
  supplierIntakesEntityConfig,
  blanketActionRequest,
  configurationActionRequest,
  onImportSupplierInfoCsv,
  setQuickActionForm,
  setOperationDialogRequest,
  openCreateRfqFromRequisition,
  openAddRfqBid,
  openAwardRfqBid,
  openCreatePurchaseReturn,
  openPurchaseReturns,
  openVendorCreditFromReturn,
  openBlanketOrderCreate,
  openBlanketRelease,
  openPurchasingConfiguration,
  promptRecordIntegrationResult,
  releaseBlanket,
  openPurchaseOrder,
}: UsePurchasingModuleTabsParams) {
  const { t } = useTranslation();
  const {
    ordersRead,
    orders,
    ordersLoading,
    ordersToApprove,
    ordersPartialReceiptRead,
    ordersPartialReceipt,
    linesOverBilledRead,
    linesOverBilled,
    linesRead,
    lines,
    requisitions,
    products,
    uoms,
    receiptQuery,
    stockPickings,
    billQuery,
    accountMoves,
    landedCosts,
    supplierIntakes,
    rfqs,
    rfqBids,
    purchaseReturns,
    partnerBanks,
    currencies,
    blanketOrders,
    blanketOrderLines,
    blanketReleases,
    warehouses,
    vendors,
    deletePartnerBank,
    createPurchaseBlanketOrder,
    createPurchaseContract,
    upsertVendorScorecard,
    setVendorRiskFlag,
    setPurchaseApprovalDelegate,
    setCommodityPriceIndex,
    createConsignmentAgreement,
    createPurchasingIntegrationIntent,
  } = purchasingData;
  const {
    purchaseOrderFormConfig,
    purchaseRequisitionFormConfig,
    partnerBankFormConfig,
    editPartnerBankFormConfig,
    landedCostFormConfig,
    supplierIntakeFormConfig,
  } = purchasingForms;

  const config = useMemo(
    () =>
      ({
        ...moduleConfig,
        tabs: [
          ...withDashboardSections(moduleConfig, liveSections).tabs.map((tab) => {
            if (tab.type === 'dashboard') {
              return { ...tab, insightSections: [...(tab.insightSections ?? []), ...vendorInsights] };
            }
            if (tab.id === 'orders' && tab.type === 'entity') {
              return {
                ...tab,
                insightSections: [...(tab.insightSections ?? []), ...vendorInsights],
                entityConfig: ordersEntityConfig,
                createForm: purchaseOrderFormConfig,
                recordSheet: purchaseOrderRecordSheet,
              };
            }
            if (tab.id === 'lines' && tab.type === 'entity') {
              return { ...tab, entityConfig: linesEntityConfig };
            }
            if (tab.id === 'requisitions' && tab.type === 'entity') {
              return {
                ...tab,
                entityConfig: requisitionsEntityConfig,
                createForm: purchaseRequisitionFormConfig,
              };
            }
            if (tab.id === 'vendors' && tab.type === 'entity' && tab.entityConfig) {
              const base = tab.entityConfig;
              const view = base.view as EntityTableConfig;
              return {
                ...tab,
                entityConfig: {
                  ...base,
                  view: {
                    ...view,
                    rowSelectionToggleOnClick: false,
                    actions: [
                      {
                        id: 'csv-supplier-info',
                        label: t('purchasing.csvImport.toolbarSupplierInfo'),
                        permission: {
                          resource: CSV_IMPORT_CONTRACTS.supplierInfo.resource,
                          action: 'create',
                        },
                        onClick: onImportSupplierInfoCsv,
                      },
                      ...(view.actions ?? []),
                    ],
                  },
                },
              };
            }
            if (tab.id === 'partner-banks' && tab.type === 'entity' && tab.entityConfig) {
              const base = tab.entityConfig;
              const view = base.view as EntityTableConfig;
              return {
                ...tab,
                createForm: partnerBankFormConfig,
                entityConfig: {
                  ...base,
                  view: {
                    ...view,
                    actions: [
                      {
                        id: 'pb-edit-form',
                        label: t('purchasing.partnerBanks.editForm'),
                        onClick: () =>
                          setQuickActionForm({
                            form: editPartnerBankFormConfig,
                            action: 'updatePartnerBank',
                          }),
                      },
                      {
                        id: 'pb-delete',
                        label: t('common.delete'),
                        requiresSelection: true,
                        selection: 'multiple',
                        variant: 'destructive',
                        successMessage: t('common.actionCompleted', { action: t('common.delete') }),
                        confirm: {
                          title: t('common.delete'),
                          description: (rows: EntityRow[]) =>
                            t('purchasing.partnerBanks.deleteConfirm', { count: rows.length }),
                          confirmLabel: t('common.confirm'),
                          cancelLabel: t('common.cancel'),
                        },
                        onClick: async (rows: EntityRow[]) => {
                          for (const r of rows) {
                            await deletePartnerBank.mutateAsync(r.id as string | number | bigint);
                          }
                        },
                      },
                      ...(view.actions ?? []),
                    ],
                  },
                },
              };
            }
            return tab;
          }),
          {
            id: 'discrepancies',
            label: t('purchasing.discrepancies.title', { defaultValue: 'Discrepancies' }),
            type: 'custom' as const,
            customContent: (
              <PurchaseDiscrepancyPanel
                scope={{ organizationId: orgId, companyId: operatingCompanyId }}
                partialQueue={ordersPartialReceipt}
                overBilledQueue={linesOverBilled}
                orders={orders}
                lines={lines}
                pickings={stockPickings}
                bills={accountMoves}
                states={{
                  partial: ordersPartialReceiptRead.state,
                  overBilled: linesOverBilledRead.state,
                  orders: ordersRead.state,
                  lines: linesRead.state,
                  receipts: moduleQueryState(receiptQuery),
                  bills: moduleQueryState(billQuery),
                }}
              />
            ),
          },
          {
            id: 'blanket-orders',
            label: t('purchasing.blanketOrders.tab', { defaultValue: 'Blanket Orders' }),
            type: 'custom' as const,
            customContent: (
              <PurchasingBlanketWorkspace
                actionRequest={
                  blanketActionRequest?.targetTab === 'blanket-orders' ? blanketActionRequest : null
                }
                blanketOrders={blanketOrders as EntityRow[]}
                blanketLines={blanketOrderLines as EntityRow[]}
                blanketReleases={blanketReleases as EntityRow[]}
                vendors={vendors as EntityRow[]}
                products={products as EntityRow[]}
                uoms={uoms as EntityRow[]}
                currencies={currencies as EntityRow[]}
                createBlanket={(params) => createPurchaseBlanketOrder.mutateAsync(params)}
                releaseBlanket={releaseBlanket}
                onOpenPurchaseOrder={openPurchaseOrder}
              />
            ),
          },
          {
            id: 'rfqs',
            label: t('purchasing.rfqs.title'),
            type: 'entity',
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: 'create-rfq' })}
                data-testid="module-create-purchasing-rfqs"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('purchasing.actions.createRfq', { defaultValue: 'Create RFQ' })}
              </Button>
            ),
            entityConfig: purchaseRfqsTableConfig(t),
          },
          {
            id: 'rfq-bids',
            label: t('purchasing.rfqBids.title'),
            type: 'entity',
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: 'add-rfq-bid' })}
                data-testid="module-create-purchasing-rfq-bids"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('purchasing.ops.addRfqBid', { defaultValue: 'Add RFQ bid' })}
              </Button>
            ),
            entityConfig: rfqBidsEntityConfig,
          },
          {
            id: 'purchase-returns',
            label: t('purchasing.purchaseReturns.title', { defaultValue: 'Purchase returns' }),
            type: 'entity',
            primaryAction: (
              <Button
                type="button"
                size="sm"
                onClick={() => setOperationDialogRequest({ kind: 'create-purchase-return' })}
                data-testid="module-create-purchasing-purchase-returns"
              >
                <Plus className="size-4" aria-hidden="true" />
                {t('purchasing.ops.createPurchaseReturn', {
                  defaultValue: 'Create purchase return',
                })}
              </Button>
            ),
            entityConfig: purchaseReturnsEntityConfig,
          },
          {
            id: 'landed-costs',
            label: t('purchasing.landedCosts.title'),
            type: 'entity',
            entityConfig: landedCostsEntityConfig,
            createForm: landedCostFormConfig,
            createLabel: t('purchasing.actions.newLandedCost', {
              defaultValue: 'Create landed cost',
            }),
            createAction: 'createLandedCost',
          },
          {
            id: 'supplier-intakes',
            label: t('purchasing.supplierIntakes.title'),
            type: 'entity',
            entityConfig: supplierIntakesEntityConfig,
            createForm: supplierIntakeFormConfig,
            createLabel: t('purchasing.actions.newSupplierIntake', {
              defaultValue: 'Submit supplier intake',
            }),
            createAction: 'submitSupplierIntake',
          },
        ],
      }) as ModuleConfig,
    [
      moduleConfig,
      liveSections,
      purchaseOrderFormConfig,
      purchaseRequisitionFormConfig,
      ordersEntityConfig,
      vendorInsights,
      purchaseOrderRecordSheet,
      linesEntityConfig,
      requisitionsEntityConfig,
      landedCostsEntityConfig,
      rfqBidsEntityConfig,
      purchaseReturnsEntityConfig,
      supplierIntakesEntityConfig,
      landedCostFormConfig,
      supplierIntakeFormConfig,
      partnerBankFormConfig,
      blanketActionRequest,
      blanketOrders,
      blanketOrderLines,
      blanketReleases,
      vendors,
      products,
      uoms,
      currencies,
      orgId,
      operatingCompanyId,
      ordersPartialReceipt,
      linesOverBilled,
      orders,
      lines,
      stockPickings,
      accountMoves,
      ordersPartialReceiptRead.state,
      linesOverBilledRead.state,
      ordersRead.state,
      linesRead.state,
      receiptQuery,
      billQuery,
      createPurchaseBlanketOrder,
      editPartnerBankFormConfig,
      deletePartnerBank,
      onImportSupplierInfoCsv,
      setQuickActionForm,
      setOperationDialogRequest,
      releaseBlanket,
      openPurchaseOrder,
      t,
    ],
  );

  const enrichedLines = useMemo(
    () =>
      (lines as EntityRow[]).map((line) => {
        const order = (orders as EntityRow[]).find(
          (o) => String(o.id) === String(line.orderId ?? line.order_id),
        );
        const match = purchaseMatchRecovery(line, order);
        return {
          ...line,
          state: purchaseOrderLineState.id(line.state) ?? '',
          orderState: order?.state,
          matchStatus: match.status,
          matchTooltip: `purchasing.orderLines.matchStatus.tooltips.${match.status}${match.variance !== 0 ? `:var=${match.variance.toFixed(4)}` : ''}`,
        };
      }),
    [lines, orders],
  );

  const enrichedOrders = useMemo(
    () =>
      (orders as EntityRow[]).map((order) => {
        const dropship = isDropshipPo(order);
        const saleOrderId = (() => {
          const metaRaw = order.metadata;
          if (typeof metaRaw === 'string' && metaRaw.trim()) {
            try {
              const parsed = JSON.parse(metaRaw) as EntityRow;
              if (parsed.sale_order_id != null) return String(parsed.sale_order_id);
            } catch {
              /* ignore */
            }
          }
          const origin = String(order.origin ?? '');
          const m = origin.match(/^dropship:SO\/(.+)$/i);
          return m?.[1] ?? null;
        })();
        return {
          ...order,
          state: purchaseOrderState.id(order.state) ?? '',
          invoiceStatus: purchaseInvoiceStatus.id(order.invoiceStatus ?? order.invoice_status) ?? '',
          fulfillmentLabel: dropship ? 'Dropship' : 'Standard',
          dropshipSaleOrderRef: saleOrderId,
          originDisplay:
            dropship && saleOrderId
              ? `${String(order.origin ?? 'dropship')} → SO ${saleOrderId}`
              : String(order.origin ?? ''),
        };
      }),
    [orders],
  );

  const data = useMemo(
    () => ({
      orders: enrichedOrders,
      lines: enrichedLines,
      requisitions: requisitions.map((row) => ({
        ...row,
        state: purchaseRequisitionState.id(row.state) ?? '',
      })),
      vendors: vendors as unknown as EntityRow[],
      rfqs: rfqs as unknown as EntityRow[],
      'rfq-bids': rfqBids as unknown as EntityRow[],
      'purchase-returns': purchaseReturns,
      'landed-costs': landedCosts as unknown as EntityRow[],
      'supplier-intakes': supplierIntakes as unknown as EntityRow[],
      'partner-banks': partnerBanks as unknown as EntityRow[],
    }),
    [
      enrichedOrders,
      enrichedLines,
      requisitions,
      vendors,
      rfqs,
      rfqBids,
      purchaseReturns,
      landedCosts,
      supplierIntakes,
      partnerBanks,
    ],
  );

  const kpiStrips = useMemo<Record<string, { tiles: KpiTileDef[]; loading?: boolean }>>(
    () => ({
      orders: {
        tiles: purchaseOrderKpis(enrichedOrders as EntityRow[], {
          t,
          now: new Date(),
          locale: financialLocale,
          currencyCodeById: currencyCodeMap(currencies),
        }),
        loading: ordersLoading,
      },
    }),
    [enrichedOrders, currencies, ordersLoading, t, financialLocale],
  );

  // RFQs, returns, blanket orders and supplier configuration get their own
  // tab instead of a toolbar above the module header.
  const configWithOperations = {
    ...config,
    tabs: [
      ...config.tabs,
      {
        id: 'operations',
        label: t('purchasing.operationsTab', { defaultValue: 'Operations' }),
        type: 'custom' as const,
        description: t('purchasing.operationsTabDescription', {
          defaultValue: 'RFQs, returns, blanket orders and supplier configuration',
        }),
        customContent: (
          <PurchasingOpsSod
            orders={enrichedOrders}
            ordersToApprove={
              ordersToApprove.length > 0 ? (ordersToApprove as EntityRow[]) : undefined
            }
            onCreatePurchaseRfq={() => openCreateRfqFromRequisition()}
            onAddPurchaseRfqBid={openAddRfqBid}
            onAwardPurchaseRfqBid={openAwardRfqBid}
            onCreatePurchaseReturn={openCreatePurchaseReturn}
            onConfirmPurchaseReturn={openPurchaseReturns}
            onCreateVendorCreditFromReturn={openVendorCreditFromReturn}
            onCreateBlanketOrder={openBlanketOrderCreate}
            onReleaseBlanketToPo={openBlanketRelease}
            onCreatePurchaseContract={() => openPurchasingConfiguration('contract')}
            onUpsertVendorScorecard={() => openPurchasingConfiguration('scorecard')}
            onSetVendorRiskFlag={() => openPurchasingConfiguration('riskFlag')}
            onCreateConsignmentAgreement={() => openPurchasingConfiguration('consignment')}
            onSetApprovalDelegate={() => openPurchasingConfiguration('approvalDelegate')}
            onSetCommodityPriceIndex={() => openPurchasingConfiguration('commodityIndex')}
            onCreateIntegrationIntent={() => openPurchasingConfiguration('integrationIntent')}
            onRecordIntegrationResult={promptRecordIntegrationResult}
          >
            <>
              <PurchasingBlanketWorkspace
                embedded
                actionRequest={
                  blanketActionRequest && blanketActionRequest.targetTab !== 'blanket-orders'
                    ? blanketActionRequest
                    : null
                }
                blanketOrders={blanketOrders as EntityRow[]}
                blanketLines={blanketOrderLines as EntityRow[]}
                blanketReleases={blanketReleases as EntityRow[]}
                vendors={vendors as EntityRow[]}
                products={products as EntityRow[]}
                uoms={uoms as EntityRow[]}
                currencies={currencies as EntityRow[]}
                createBlanket={(params) => createPurchaseBlanketOrder.mutateAsync(params)}
                releaseBlanket={releaseBlanket}
                onOpenPurchaseOrder={openPurchaseOrder}
              />
              <PurchasingConfigurationWorkspace
                organizationId={organizationId}
                embedded
                actionRequest={configurationActionRequest}
                vendors={vendors as EntityRow[]}
                products={products as EntityRow[]}
                warehouses={warehouses as EntityRow[]}
                purchaseOrders={orders as EntityRow[]}
                onCreateContract={(params) => createPurchaseContract.mutateAsync(params)}
                onUpsertScorecard={(params) => upsertVendorScorecard.mutateAsync(params)}
                onSetRiskFlag={(params) => setVendorRiskFlag.mutateAsync(params)}
                onSetApprovalDelegate={(params) => setPurchaseApprovalDelegate.mutateAsync(params)}
                onSetCommodityIndex={(params) => setCommodityPriceIndex.mutateAsync(params)}
                onCreateConsignment={(params) => createConsignmentAgreement.mutateAsync(params)}
                onCreateIntegrationIntent={(params) =>
                  createPurchasingIntegrationIntent.mutateAsync(params)
                }
              />
            </>
          </PurchasingOpsSod>
        ),
      },
    ],
  } as ModuleConfig;

  return { configWithOperations, data, kpiStrips };
}
