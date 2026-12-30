'use client';

import { useMemo } from 'react';
import { toast } from 'sonner';
import { useTranslation } from '@lumiere/i18n';
import {
  EntityView,
  deliveriesTableConfig,
  getRowField,
  pickingRowActions,
  pricelistItemsTableConfig,
  pricelistsTableConfig,
  returnOrderLinesTableConfig,
  runRecordActionForRows,
  saleOrderLinesTableConfig,
  saleOrderStatusBadges,
  saleOrdersTableConfig,
  salesFulfillmentTableConfig,
  salesReturnsTableConfig,
  workflowActionsToEntityActions,
} from '@lumiere/ui';
import type {
  EntityRecordSheetConfig,
  EntityRow,
  EntityTableConfig,
  EntityViewConfig,
} from '@lumiere/ui';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import {
  isSaleOrderConfirmed,
  isSaleOrderEditable,
  isSaleOrderQuotation,
} from '@lumiere/erp-workflows';
import { orderHandoffs } from '@lumiere/query-hooks/hooks/order-to-cash';
import { OrderHandoffLinks } from '../../../../components/order-handoff-links';
import { RecordDocumentAttachments } from '../../../../components/record-document-attachments';
import { orderCustomColumns } from '../sale-order-custom-columns';
import { saleOrderDetailWithPartners, saleOrderRecordHref } from '../sale-order-record';
import { parseCommissionRatePercent } from '../sales-ops-panel';
import {
  deliveryBatchState,
  returnOrderRowId,
  type SalesQuotationDocumentTarget,
} from '../lib/sales-row-helpers';
import type { SalesDataState } from '../hooks/use-sales-data';
import type { SalesFormsState } from '../hooks/use-sales-forms';

export interface UseSalesEntityConfigsParams {
  organizationId: number;
  orgId: bigint;
  operatingCompanyId: bigint;
  activeCompanyId: number | null | undefined;
  identity: string | null | undefined;
  canPreviewQuotation: boolean;
  saleOrdersTableRuntime: EntityTableConfig;
  orderSummaryHref: string | undefined;
  orderHref: (order: Parameters<typeof saleOrderRecordHref>[0]) => string | undefined;
  openCreateSaleOrder: () => void;
  onImportOrderCsv: () => void;
  setQuotationDocument: (target: SalesQuotationDocumentTarget | null) => void;
  setPartialDeliveryPicking: (row: EntityRow | null) => void;
  setPartialDeliveryError: (err: string | null) => void;
  setCancelPickingTarget: (row: EntityRow | null) => void;
  setCancelPickingError: (err: string | null) => void;
  setCreditReturnOrderId: (id: bigint | null) => void;
  setCreditReturnOrderError: (err: string | null) => void;
  salesData: SalesDataState;
  salesForms: SalesFormsState;
}

export function useSalesEntityConfigs({
  organizationId,
  orgId,
  operatingCompanyId,
  activeCompanyId,
  identity,
  canPreviewQuotation,
  saleOrdersTableRuntime,
  orderSummaryHref,
  orderHref,
  openCreateSaleOrder,
  onImportOrderCsv,
  setQuotationDocument,
  setPartialDeliveryPicking,
  setPartialDeliveryError,
  setCancelPickingTarget,
  setCancelPickingError,
  setCreditReturnOrderId,
  setCreditReturnOrderError,
  salesData,
  salesForms,
}: UseSalesEntityConfigsParams) {
  const { t } = useTranslation();
  const {
    orderLines,
    stockPickings,
    accountMoves,
    returnOrders,
    accountPayments,
    orderFields,
    orderFieldsEnabled,
    saleOrderWorkflow,
    returnOrderWorkflow,
    pickingWorkflow,
    applySaleOrderOptions,
    accrueSaleCommission,
    updatePricelist,
    deletePricelist,
    deletePricelistItem,
    startPickingBatch,
    completePickingBatch,
    cancelPickingBatch,
  } = salesData;
  const { partnerLabelById } = salesForms;

  const saleOrderRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = saleOrderStatusBadges(t);
    const linesConfig = saleOrderLinesTableConfig(t);
    const detailConfig = saleOrderDetailWithPartners(t, partnerLabelById);
    return {
      titleKey: 'sheetTitle',
      statusKey: 'state',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: 'sale_order',
      discussion: {
        attachments: (record) => (
          <RecordDocumentAttachments
            organizationId={orgId}
            resModel="sale_order"
            resId={BigInt(String(record.id))}
            title="Attachments"
          />
        ),
      },
      openHref: orderHref,
      customTabs: [
        {
          id: 'lines',
          label: t('sales.orderLines.title'),
          content: (record) => {
            const orderId = String(record.id ?? '');
            const lines = (orderLines as EntityRow[]).filter(
              (line) => String(line.orderId ?? line.order_id) === orderId,
            );
            return (
              <EntityView
                config={{
                  ...linesConfig,
                  title: '',
                  description: undefined,
                }}
                data={lines}
                useCard={false}
              />
            );
          },
        },
        {
          // COV-25: link the order straight to the deliveries and invoices it generated.
          id: 'handoffs',
          label: t('sales.order.handoffs', { defaultValue: 'Deliveries & invoices' }),
          content: (record) => {
            const orderId = BigInt(String(record.id ?? 0));
            return (
              <div className="p-(--panel-padding)" data-testid="sale-order-handoffs">
                <OrderHandoffLinks
                  testIdPrefix="sale-order-handoff"
                  handoffs={orderHandoffs(
                    orderId,
                    { organizationId: orgId, companyId: operatingCompanyId },
                    stockPickings as EntityRow[],
                    accountMoves as unknown as EntityRow[],
                    returnOrders as unknown as EntityRow[],
                    accountPayments as unknown as EntityRow[],
                  )}
                />
              </div>
            );
          },
        },
      ],
    };
  }, [
    t,
    orderHref,
    orderLines,
    partnerLabelById,
    orgId,
    operatingCompanyId,
    stockPickings,
    accountMoves,
    returnOrders,
    accountPayments,
  ]);

  const returnOrderLinesEntityConfig = useMemo(() => returnOrderLinesTableConfig(t), [t]);

  const pickingActions = useMemo(
    (): EntityTableConfig['actions'] =>
      pickingRowActions(t, {
        confirm: (rows) => runRecordActionForRows(pickingWorkflow.confirm, rows),
        assign: (rows) => runRecordActionForRows(pickingWorkflow.assign, rows),
        'partial-validate': (rows) => {
          setPartialDeliveryError(null);
          setPartialDeliveryPicking(rows[0] as EntityRow);
        },
        pack: (rows) => runRecordActionForRows(pickingWorkflow.pack, rows),
        validate: (rows) => runRecordActionForRows(pickingWorkflow.validate, rows),
        cancel: (rows) => {
          setCancelPickingError(null);
          setCancelPickingTarget(rows[0] as EntityRow);
        },
      }),
    [
      t,
      pickingWorkflow,
      setPartialDeliveryError,
      setPartialDeliveryPicking,
      setCancelPickingError,
      setCancelPickingTarget,
    ],
  );

  const fulfillmentEntityConfig = useMemo((): EntityViewConfig => {
    const base = salesFulfillmentTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: pickingActions,
      },
    };
  }, [t, pickingActions]);

  const returnsEntityConfig = useMemo((): EntityViewConfig => {
    const base = salesReturnsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActionsToEntityActions(returnOrderWorkflow.actions, {
            ids: {
              'sales.return.confirm': 'confirm-return',
              'sales.return.receive': 'receive-return',
              'sales.return.exchange': 'create-exchange-order',
              'sales.return.cancel': 'cancel-return',
            },
            confirmation: {
              description: t('erpWorkflow.confirm.description'),
              confirmLabel: t('erpWorkflow.confirm.confirm'),
              cancelLabel: t('erpWorkflow.confirm.dismiss'),
            },
          }),
          {
            id: 'create-return-credit-note',
            label: t('sales.returnOrders.actions.createCreditNote'),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 &&
              returnOrderWorkflow.createCreditNote.canPresent(rows[0] as EntityRow),
            onClick: (rows) => {
              if (rows.length !== 1) return;
              const row = rows[0] as EntityRow;
              if (!returnOrderWorkflow.createCreditNote.canPresent(row)) return;
              const id = returnOrderRowId(row);
              if (id == null) return;
              setCreditReturnOrderError(null);
              setCreditReturnOrderId(BigInt(id));
            },
          },
        ],
      },
    };
  }, [
    t,
    returnOrderWorkflow.actions,
    returnOrderWorkflow.createCreditNote,
    setCreditReturnOrderError,
    setCreditReturnOrderId,
  ]);

  const ordersEntityConfig = useMemo((): EntityViewConfig => {
    const base = saleOrdersTableConfig(t, {
      formatSaleOrderDisplayName: saleOrderPrimaryLabel,
      onEmptyAction: openCreateSaleOrder,
    });
    const runtimeView = orderFields
      ? orderCustomColumns(saleOrdersTableRuntime, orderFields.fields)
      : {
          ...saleOrdersTableRuntime,
          // Wait for dynamic columns before applying and saving the stored view.
          listViewKey: orderFieldsEnabled ? undefined : saleOrdersTableRuntime.listViewKey,
        };
    return {
      ...base,
      view: {
        ...runtimeView,
        emptyState: {
          ...runtimeView.emptyState,
          onAction: openCreateSaleOrder,
          relatedLink: orderSummaryHref
            ? {
                href: orderSummaryHref,
                label: t('moduleRecords.browseCustomerSales'),
                description: t('moduleRecords.customerSalesEmptyOrdersHint'),
              }
            : undefined,
        },
        actions: [
          {
            id: 'csv-sale-orders',
            label: t('sales.csvImport.toolbarOrders'),
            onClick: onImportOrderCsv,
          },
          ...(canPreviewQuotation
            ? [
                {
                  id: 'quotation-document',
                  label: t('sales.quotationDocument.action'),
                  requiresSelection: true,
                  selection: 'single' as const,
                  isApplicable: (rows: EntityRow[]) =>
                    rows.length === 1 &&
                    isSaleOrderQuotation(rows[0]!) &&
                    String(getRowField(rows[0]!, 'companyId')) === String(activeCompanyId),
                  onClick: (rows: EntityRow[]) => {
                    const row = rows[0];
                    if (
                      rows.length !== 1 ||
                      !row ||
                      !isSaleOrderQuotation(row) ||
                      !identity ||
                      typeof activeCompanyId !== 'number' ||
                      String(getRowField(row, 'companyId')) !== String(activeCompanyId) ||
                      !/^[1-9]\d*$/.test(String(row.id))
                    ) {
                      return;
                    }
                    setQuotationDocument({
                      orderId: String(row.id),
                      companyId: activeCompanyId,
                      identity,
                    });
                  },
                },
              ]
            : []),
          // Legacy id keeps the existing e2e selector while the action runs through the workflow seam.
          ...workflowActionsToEntityActions(saleOrderWorkflow.actions, {
            ids: {
              'sales.order.confirm': 'confirm-orders',
              'sales.order.send-quotation': 'send-quotation',
            },
          }),
          {
            id: 'apply-options',
            label: t('sales.actions.applyOptions', { defaultValue: 'Apply CPQ options' }),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some(isSaleOrderEditable),
            onClick: (rows) => {
              for (const r of rows) {
                if (!isSaleOrderEditable(r)) continue;
                void applySaleOrderOptions
                  .mutateAsync(r.id as string | number | bigint)
                  .catch((e: unknown) => {
                    toast.error(e instanceof Error ? e.message : String(e));
                  });
              }
            },
          },
          ...workflowActionsToEntityActions([saleOrderWorkflow.cancel], {
            ids: { 'sales.order.cancel': 'cancel-orders' },
          }),
          ...workflowActionsToEntityActions([saleOrderWorkflow.totals], {
            ids: { 'sales.order.compute-totals': 'recompute-totals' },
          }),
          {
            id: 'accrue-commission',
            label: t('sales.actions.accrueCommission', {
              defaultValue: 'Accrue commission',
            }),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some(isSaleOrderConfirmed),
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.accrueCommission', {
                defaultValue: 'Accrue commission',
              }),
            }),
            onClick: async (rows) => {
              for (const row of rows) {
                if (!isSaleOrderConfirmed(row)) continue;
                const rate = parseCommissionRatePercent(row);
                if (rate <= 0) continue;
                await accrueSaleCommission.mutateAsync({
                  orderId: row.id as string | number | bigint,
                  ratePercent: rate,
                });
              }
            },
          },
          ...workflowActionsToEntityActions([saleOrderWorkflow.lock, saleOrderWorkflow.unlock], {
            ids: { 'sales.order.lock': 'lock-orders', 'sales.order.unlock': 'unlock-orders' },
          }),
        ],
      },
    };
  }, [
    t,
    saleOrdersTableRuntime,
    orderFields,
    orderFieldsEnabled,
    openCreateSaleOrder,
    saleOrderWorkflow.actions,
    saleOrderWorkflow.cancel,
    saleOrderWorkflow.totals,
    saleOrderWorkflow.lock,
    saleOrderWorkflow.unlock,
    applySaleOrderOptions,
    accrueSaleCommission,
    onImportOrderCsv,
    canPreviewQuotation,
    orderSummaryHref,
    activeCompanyId,
    identity,
    organizationId,
    setQuotationDocument,
  ]);

  const pricelistsEntityConfig = useMemo((): EntityViewConfig => {
    const base = pricelistsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'toggle-active',
            label: t('sales.actions.togglePricelistActive'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.togglePricelistActive'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                const id = r.id as string | number | bigint;
                const active = Boolean(r.active);
                await updatePricelist.mutateAsync({ pricelistId: id, isActive: !active });
              }
            },
          },
          {
            id: 'delete-pricelists',
            label: t('sales.actions.deletePricelists'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.deletePricelists'),
            }),
            confirm: {
              title: t('sales.actions.deletePricelists'),
              description: (rows) =>
                t('sales.actions.deletePricelistsConfirm', { count: rows.length }),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePricelist.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
        ],
      },
    };
  }, [t, updatePricelist, deletePricelist]);

  const pricelistItemsEntityConfig = useMemo((): EntityViewConfig => {
    const base = pricelistItemsTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'delete-pricelist-rules',
            label: t('sales.actions.deletePricelistRules'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.deletePricelistRules'),
            }),
            confirm: {
              title: t('sales.actions.deletePricelistRules'),
              description: (rows) =>
                t('sales.actions.deletePricelistRulesConfirm', { count: rows.length }),
              confirmLabel: t('common.confirm'),
              cancelLabel: t('common.cancel'),
            },
            onClick: async (rows) => {
              for (const r of rows) {
                await deletePricelistItem.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
        ],
      },
    };
  }, [t, deletePricelistItem]);

  const deliveriesEntityConfig = useMemo((): EntityViewConfig => {
    const base = deliveriesTableConfig(t);
    const view = base.view as EntityTableConfig;
    return {
      ...base,
      view: {
        ...view,
        actions: [
          {
            id: 'start-batches',
            label: t('sales.actions.startBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) === 'Draft'),
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.startBatches'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (deliveryBatchState(r) === 'Draft') {
                  await startPickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
          {
            id: 'complete-batches',
            label: t('sales.actions.completeBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) === 'InProgress'),
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.completeBatches'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                if (deliveryBatchState(r) === 'InProgress') {
                  await completePickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
          {
            id: 'cancel-batches',
            label: t('sales.actions.cancelBatches'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.some((r) => deliveryBatchState(r) !== 'Done'),
            successMessage: t('common.actionCompleted', {
              action: t('sales.actions.cancelBatches'),
            }),
            variant: 'destructive',
            onClick: async (rows) => {
              for (const r of rows) {
                const st = deliveryBatchState(r);
                if (st !== 'Done') {
                  await cancelPickingBatch.mutateAsync(r.id as string | number | bigint);
                }
              }
            },
          },
        ],
      },
    };
  }, [t, startPickingBatch, completePickingBatch, cancelPickingBatch]);

  return {
    saleOrderRecordSheet,
    returnOrderLinesEntityConfig,
    fulfillmentEntityConfig,
    returnsEntityConfig,
    ordersEntityConfig,
    pricelistsEntityConfig,
    pricelistItemsEntityConfig,
    deliveriesEntityConfig,
  };
}

export type SalesEntityConfigs = ReturnType<typeof useSalesEntityConfigs>;
