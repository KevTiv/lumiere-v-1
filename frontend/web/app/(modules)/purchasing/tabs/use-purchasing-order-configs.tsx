'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { Badge } from '@lumiere/ui/components/badge';
import {
  CSV_IMPORT_CONTRACTS,
  EntityView,
  mergeFieldDefaultValues,
  purchaseOrderDetailConfig,
  purchaseOrderLinesTableConfig,
  purchaseOrderStatusBadges,
  purchaseOrdersTableConfig,
  workflowActionsToEntityActions,
} from '@lumiere/ui';
import type {
  EntityRecordSheetConfig,
  EntityRow,
  EntityTableConfig,
  EntityViewConfig,
} from '@lumiere/ui';
import { entityColumnLayouts } from '@lumiere/ui/lib/entity-column-layouts';
import { purchaseOrderLineStatusBadges } from '@lumiere/ui/lib/purchasing-entity-configs';
import { purchaseOrderHandoffs } from '@lumiere/query-hooks/hooks/purchase-order-handoffs';
import { OrderHandoffLinks } from '../../../../components/order-handoff-links';
import { RecordDocumentAttachments } from '../../../../components/record-document-attachments';
import { purchaseMatchRecovery, type PoLineMatchStatus } from '../purchase-match-recovery';
import {
  purchaseOrderLineCanBeReceived,
  purchaseOrderLineCanBeRemoved,
} from '../purchasing-action-gates';
import { purchaseOrderRecordHref } from '../purchase-order-record';
import {
  canEditPurchaseOrder,
  canLockPurchaseOrder,
  canUnlockPurchaseOrder,
  purchaseOrderHeaderDefaults,
} from '../purchase-order-forms';
import {
  WORKFLOW_CONFIRMATION,
  poLineMatchBadges,
  poLineMatchTooltip,
  type PurchasingQuickActionState,
} from '../lib/purchasing-row-helpers';
import type { PurchasingDataState } from '../hooks/use-purchasing-data';
import type { PurchasingFormsState } from '../hooks/use-purchasing-forms';

export interface UsePurchasingOrderConfigsParams {
  orgId: bigint;
  operatingCompanyId: bigint;
  purchaseOrdersTableRuntime: EntityTableConfig;
  orderHref: (order: Parameters<typeof purchaseOrderRecordHref>[0]) => string | undefined;
  openCreatePurchaseOrder: () => void;
  onImportOrderCsv: () => void;
  onImportOrderLineCsv: () => void;
  setQuickActionForm: (value: PurchasingQuickActionState | null) => void;
  setBillOrderId: (id: bigint | null) => void;
  purchasingData: PurchasingDataState;
  purchasingForms: PurchasingFormsState;
}

export function usePurchasingOrderConfigs({
  orgId,
  operatingCompanyId,
  purchaseOrdersTableRuntime,
  orderHref,
  openCreatePurchaseOrder,
  onImportOrderCsv,
  onImportOrderLineCsv,
  setQuickActionForm,
  setBillOrderId,
  purchasingData,
  purchasingForms,
}: UsePurchasingOrderConfigsParams) {
  const { t } = useTranslation();
  const {
    orders,
    lines,
    receiptQuery,
    stockPickings,
    billQuery,
    accountMoves,
    vendorLabelById,
    purchasingWorkflow,
    computePoTotals,
    computePoLineTotals,
    updatePoReceiptStatus,
    updatePoInvoiceStatus,
    lockPurchaseOrder,
    unlockPurchaseOrder,
    updatePurchaseOrderLine,
    removePurchaseOrderLine,
  } = purchasingData;
  const {
    editPurchaseOrderFormConfig,
    addLineFormConfig,
    editLineFormConfig,
    receiveLineFormConfig,
    invoiceLineFormConfig,
  } = purchasingForms;

  const purchaseOrderRecordSheet = useMemo((): EntityRecordSheetConfig => {
    const status = purchaseOrderStatusBadges(t);
    const linesConfig = purchaseOrderLinesTableConfig(t);
    const baseDetail = purchaseOrderDetailConfig(t);
    const detailConfig = {
      ...baseDetail,
      sections: baseDetail.sections.map((section) =>
        section.id === 'vendor'
          ? {
              ...section,
              fields: section.fields.map((field) =>
                field.key === 'partnerId'
                  ? {
                      ...field,
                      render: (_value: unknown, record: EntityRow) => {
                        const partnerId = record.partnerId ?? record.partner_id;
                        if (partnerId == null) return '—';
                        return (
                          vendorLabelById.get(String(partnerId)) ?? `Vendor ${String(partnerId)}`
                        );
                      },
                    }
                  : field,
              ),
            }
          : section,
      ),
    };
    return {
      titleKey: 'name',
      statusKey: 'state',
      statusBadgeVariants: status.badgeVariants,
      statusBadgeLabels: status.badgeLabels,
      detailConfig,
      auditTableName: 'purchase_order',
      openHref: orderHref,
      discussion: {
        attachments: (record) => (
          <RecordDocumentAttachments
            organizationId={orgId}
            resModel="purchase_order"
            resId={BigInt(String(record.id))}
            title="Attachments"
          />
        ),
      },
      customTabs: [
        {
          id: 'lines',
          label: t('purchasing.orderLines.title'),
          content: (record) => {
            const orderId = String(record.id ?? '');
            const orderLines = (lines as EntityRow[]).filter(
              (line) => String(line.orderId ?? line.order_id) === orderId,
            );
            return (
              <EntityView
                config={{
                  ...linesConfig,
                  title: '',
                  description: undefined,
                }}
                data={orderLines}
                useCard={false}
              />
            );
          },
        },
        {
          id: 'handoffs',
          label: t('purchasing.handoffs.title'),
          content: (record) => (
            <div className="p-(--panel-padding)" data-testid="purchase-order-handoffs">
              {receiptQuery.isError || billQuery.isError ? (
                <p role="alert">{t('purchasing.handoffs.error')}</p>
              ) : receiptQuery.isPending || billQuery.isPending ? (
                <p role="status">{t('purchasing.handoffs.loading')}</p>
              ) : (
                <OrderHandoffLinks
                  testIdPrefix="purchase-order-handoff"
                  emptyLabel={t('purchasing.handoffs.empty')}
                  pickingLabel={t('purchasing.handoffs.receipt')}
                  invoiceLabel={t('purchasing.handoffs.bill')}
                  handoffs={purchaseOrderHandoffs(
                    record,
                    { organizationId: orgId, companyId: operatingCompanyId },
                    stockPickings,
                    accountMoves,
                  )}
                />
              )}
            </div>
          ),
        },
      ],
    };
  }, [
    t,
    orderHref,
    lines,
    vendorLabelById,
    orgId,
    operatingCompanyId,
    stockPickings,
    accountMoves,
    receiptQuery.isError,
    receiptQuery.isPending,
    billQuery.isError,
    billQuery.isPending,
  ]);

  const ordersEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseOrdersTableConfig(t, {
      onEmptyAction: openCreatePurchaseOrder,
      recordHref: orderHref,
    });
    const runtimeView = purchaseOrdersTableRuntime;
    const maintenanceGroup = { id: 'po-maintenance', label: 'Maintenance' };
    return {
      ...base,
      view: {
        ...runtimeView,
        emptyState: {
          ...runtimeView.emptyState,
          onAction: openCreatePurchaseOrder,
        },
        actions: [
          {
            id: 'csv-purchase-orders',
            label: t('purchasing.csvImport.toolbarOrders'),
            permission: { resource: CSV_IMPORT_CONTRACTS.purchaseOrder.resource, action: 'create' },
            onClick: onImportOrderCsv,
          },
          {
            id: 'po-edit-header',
            label: t('purchasing.actions.editHeader', {
              defaultValue: 'Edit header',
            }),
            requiresSelection: true,
            isApplicable: (rows) => rows.every(canEditPurchaseOrder),
            onClick: (rows) => {
              const first = rows[0];
              if (!first || !canEditPurchaseOrder(first)) return;
              setQuickActionForm({
                form: mergeFieldDefaultValues(
                  editPurchaseOrderFormConfig,
                  purchaseOrderHeaderDefaults(first),
                ),
                action: 'updatePurchaseOrder',
                preserveForm: true,
              });
            },
          },
          // Legacy ids keep the existing e2e selectors while the actions run through the workflow seam.
          ...workflowActionsToEntityActions(purchasingWorkflow.orderActions, {
            ids: {
              'purchasing.order.send': 'po-send',
              'purchasing.order.confirm': 'po-confirm',
              'purchasing.order.cancel': 'po-cancel',
            },
            confirmation: WORKFLOW_CONFIRMATION(t),
          }),
          {
            id: 'po-recalc',
            toolbarGroup: maintenanceGroup,
            label: t('purchasing.actions.recalculateTotals'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.recalculateTotals'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                await computePoTotals.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-recalc-lines',
            toolbarGroup: maintenanceGroup,
            label: t('purchasing.actions.recalculateLineTotals'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.recalculateLineTotals'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                await computePoLineTotals.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-refresh-receipt-status',
            toolbarGroup: maintenanceGroup,
            label: t('purchasing.actions.refreshReceiptStatus'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.refreshReceiptStatus'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                await updatePoReceiptStatus.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-refresh-invoice-status',
            toolbarGroup: maintenanceGroup,
            label: t('purchasing.actions.refreshInvoiceStatus'),
            requiresSelection: true,
            selection: 'multiple',
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.refreshInvoiceStatus'),
            }),
            onClick: async (rows) => {
              for (const r of rows) {
                await updatePoInvoiceStatus.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-lock',
            label: t('purchasing.actions.lockSelected'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.every(canLockPurchaseOrder),
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.lockSelected'),
            }),
            onClick: async (rows) => {
              if (!rows.every(canLockPurchaseOrder)) return;
              for (const r of rows) {
                await lockPurchaseOrder.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-unlock',
            label: t('purchasing.actions.unlockSelected'),
            requiresSelection: true,
            selection: 'multiple',
            isApplicable: (rows) => rows.every(canUnlockPurchaseOrder),
            successMessage: t('common.actionCompleted', {
              action: t('purchasing.actions.unlockSelected'),
            }),
            onClick: async (rows) => {
              if (!rows.every(canUnlockPurchaseOrder)) return;
              for (const r of rows) {
                await unlockPurchaseOrder.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'po-create-bill',
            label: t('purchasing.actions.createBillsFromSelected'),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 && purchasingWorkflow.createBill.canPresent(rows[0] as EntityRow),
            onClick: (rows) => {
              if (rows.length !== 1) return;
              if (!purchasingWorkflow.createBill.canPresent(rows[0] as EntityRow)) return;
              const id = rows[0]?.id;
              if (id == null) return;
              setBillOrderId(BigInt(String(id)));
            },
          },
        ],
      },
    };
  }, [
    t,
    purchaseOrdersTableRuntime,
    orderHref,
    openCreatePurchaseOrder,
    onImportOrderCsv,
    editPurchaseOrderFormConfig,
    purchasingWorkflow.orderActions,
    purchasingWorkflow.createBill,
    computePoTotals,
    computePoLineTotals,
    updatePoReceiptStatus,
    updatePoInvoiceStatus,
    lockPurchaseOrder,
    unlockPurchaseOrder,
    updatePurchaseOrderLine,
    setQuickActionForm,
    setBillOrderId,
  ]);

  const linesEntityConfig = useMemo((): EntityViewConfig => {
    const base = purchaseOrderLinesTableConfig(t);
    const view = base.view as EntityTableConfig;
    const matchBadges = poLineMatchBadges(t);
    const hasReceivableLines = (lines as EntityRow[]).some((line) =>
      purchaseOrderLineCanBeReceived(line, orders as EntityRow[]),
    );
    return {
      ...base,
      view: {
        ...view,
        columns: [
          {
            key: 'orderId',
            label: t('purchasing.orderLines.columns.orderId'),
            layout: entityColumnLayouts.reference,
          },
          {
            key: 'productId',
            label: t('purchasing.orderLines.columns.productId'),
            layout: entityColumnLayouts.identity,
          },
          {
            key: 'productQty',
            label: t('purchasing.orderLines.columns.productQty'),
            type: 'number',
            align: 'right',
          },
          {
            key: 'qtyReceived',
            label: t('purchasing.orderLines.columns.qtyReceived'),
            type: 'number',
            align: 'right',
          },
          {
            key: 'qtyInvoiced',
            label: t('purchasing.orderLines.columns.qtyBilled'),
            type: 'number',
            align: 'right',
          },
          {
            key: 'matchStatus',
            label: t('purchasing.orderLines.columns.matchStatus'),
            type: 'badge',
            ...matchBadges,
            render: (value, row) => {
              const status = String(value ?? '') as PoLineMatchStatus;
              const variant = (matchBadges.badgeVariants[status] ?? 'secondary') as
                | 'default'
                | 'secondary'
                | 'destructive'
                | 'outline';
              const label = matchBadges.badgeLabels[status] ?? status;
              const tooltip = poLineMatchTooltip(
                t,
                String(row.matchTooltip ?? `purchasing.orderLines.matchStatus.tooltips.${status}`),
              );
              return (
                <span
                  title={tooltip}
                  className={
                    status === 'over_billed' || status === 'over_received'
                      ? 'inline-flex rounded-sm ring-1 ring-destructive/40'
                      : undefined
                  }
                >
                  <Badge variant={variant}>{label}</Badge>
                </span>
              );
            },
          },
          {
            key: 'matchRecovery',
            label: t('purchasing.orderLines.recovery.title'),
            render: (_value, row) => {
              const order = (orders as EntityRow[]).find(
                (o) => String(o.id) === String(row.orderId ?? row.order_id),
              );
              const recovery = purchaseMatchRecovery(row, order);
              return (
                <div
                  className="max-w-xs space-y-1"
                  data-testid={`po-match-recovery-${String(row.id)}`}
                >
                  <p className="text-sm">
                    {t(`purchasing.orderLines.recovery.${recovery.guidance}`)}
                  </p>
                  {order ? (
                    <a
                      className="text-sm font-medium text-primary underline-offset-4 hover:underline"
                      href={purchaseOrderRecordHref(order)}
                    >
                      {t('purchasing.orderLines.recovery.reviewOrder')}
                    </a>
                  ) : null}
                </div>
              );
            },
          },
          {
            key: 'qtyToInvoice',
            label: t('purchasing.orderLines.columns.qtyToInvoice'),
            type: 'number',
            align: 'right',
          },
          {
            key: 'priceUnit',
            label: t('purchasing.orderLines.columns.priceUnit'),
            type: 'currency',
            align: 'right',
          },
          {
            key: 'priceSubtotal',
            label: t('purchasing.orderLines.columns.priceSubtotal'),
            type: 'currency',
            align: 'right',
          },
          {
            key: 'state',
            label: t('purchasing.orderLines.columns.state'),
            type: 'badge',
            layout: entityColumnLayouts.status,
            ...purchaseOrderLineStatusBadges(t),
          },
          {
            key: 'datePlanned',
            label: t('purchasing.orderLines.columns.datePlanned'),
            type: 'date',
          },
        ],
        actions: [
          {
            id: 'csv-purchase-order-lines',
            toolbarGroup: {
              id: 'more-line-actions',
              label: t('common.moreActions', { defaultValue: 'More actions' }),
            },
            label: t('purchasing.csvImport.toolbarOrderLines'),
            permission: {
              resource: CSV_IMPORT_CONTRACTS.purchaseOrderLine.resource,
              action: 'create',
            },
            onClick: onImportOrderLineCsv,
          },
          {
            id: 'pol-add-form',
            label: t('purchasing.actions.addLineForm'),
            onClick: () =>
              setQuickActionForm({ form: addLineFormConfig, action: 'addPurchaseOrderLine' }),
          },
          {
            id: 'pol-edit-form',
            toolbarGroup: {
              id: 'more-line-actions',
              label: t('common.moreActions', { defaultValue: 'More actions' }),
            },
            label: t('purchasing.actions.editLineForm'),
            onClick: () =>
              setQuickActionForm({
                form: editLineFormConfig,
                action: 'updatePurchaseOrderLine',
              }),
          },
          ...(hasReceivableLines
            ? [
                {
                  id: 'pol-receive-form',
                  label: t('purchasing.actions.receiveGoodsForm'),
                  onClick: () =>
                    setQuickActionForm({
                      form: receiveLineFormConfig,
                      action: 'receivePurchaseOrderLine',
                    }),
                },
              ]
            : []),
          {
            id: 'pol-invoice-form',
            toolbarGroup: {
              id: 'more-line-actions',
              label: t('common.moreActions', { defaultValue: 'More actions' }),
            },
            label: t('purchasing.actions.invoiceQtyForm'),
            onClick: () =>
              setQuickActionForm({
                form: invoiceLineFormConfig,
                action: 'invoicePurchaseOrderLine',
              }),
          },
          {
            id: 'pol-remove',
            label: t('common.delete'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            isApplicable: (rows) =>
              rows.every((r) => purchaseOrderLineCanBeRemoved(r, orders as EntityRow[])),
            successMessage: t('common.actionCompleted', { action: t('common.delete') }),
            onClick: async (rows) => {
              for (const r of rows) {
                await removePurchaseOrderLine.mutateAsync(r.id as string | number | bigint);
              }
            },
          },
          {
            id: 'pol-recover-match',
            label: t('purchasing.orderLines.recovery.receiveMissing'),
            requiresSelection: true,
            selection: 'single',
            isApplicable: (rows) =>
              rows.length === 1 &&
              purchaseOrderLineCanBeReceived(rows[0] as EntityRow, orders as EntityRow[]) &&
              purchasingWorkflow.receiveLine.canPresent(rows[0] as EntityRow) &&
              purchaseMatchRecovery(
                rows[0],
                (orders as EntityRow[]).find(
                  (o) => String(o.id) === String(rows[0].orderId ?? rows[0].order_id),
                ),
              ).receiptQty != null,
            onClick: (rows) => {
              const selected = rows[0];
              // Re-read the current query row rather than the selection's older snapshot.
              const line =
                selected && (lines as EntityRow[]).find((l) => String(l.id) === String(selected.id));
              if (
                !line ||
                !purchaseOrderLineCanBeReceived(line as EntityRow, orders as EntityRow[]) ||
                !purchasingWorkflow.receiveLine.canPresent(line as EntityRow)
              ) {
                return;
              }
              const order = (orders as EntityRow[]).find(
                (o) => String(o.id) === String(line.orderId ?? line.order_id),
              );
              const recovery = purchaseMatchRecovery(line, order);
              if (recovery.receiptQty == null) return;
              setQuickActionForm({
                form: mergeFieldDefaultValues(
                  {
                    ...receiveLineFormConfig,
                    description: t('purchasing.orderLines.recovery.confirmReceipt'),
                  },
                  { lineId: String(line.id), qty: recovery.receiptQty },
                ),
                action: 'receivePurchaseOrderLine',
                preserveForm: true,
              });
            },
          },
          {
            id: 'pol-receive-qty',
            label: t('purchasing.actions.receiveFullOpenQty'),
            requiresSelection: true,
            isApplicable: (rows) =>
              rows.length === 1 &&
              purchaseOrderLineCanBeReceived(rows[0] as EntityRow, orders as EntityRow[]) &&
              purchasingWorkflow.receiveLine.canPresent(rows[0] as EntityRow),
            onClick: async (rows) => {
              const first = rows[0] as EntityRow | undefined;
              const receiveLine = purchasingWorkflow.receiveLine;
              if (
                !first ||
                !purchaseOrderLineCanBeReceived(first, orders as EntityRow[]) ||
                !receiveLine.canPresent(first) ||
                !receiveLine.prepare
              ) {
                return;
              }
              await receiveLine
                .execute(receiveLine.prepare(first), { navigateToNext: true })
                .catch(() => undefined);
            },
          },
          {
            id: 'pol-resolve-receipt',
            label: t('purchasing.actions.resolveReceipt'),
            requiresSelection: true,
            selection: 'single',
            isApplicable: (rows) =>
              rows.length === 1 && purchasingWorkflow.canResolveReceipt(String(rows[0].id)),
            onClick: async (rows) => {
              if (rows[0]) {
                await purchasingWorkflow.resolveReceipt(String(rows[0].id)).catch(() => undefined);
              }
            },
          },
        ],
      },
    };
  }, [
    t,
    onImportOrderLineCsv,
    addLineFormConfig,
    editLineFormConfig,
    receiveLineFormConfig,
    invoiceLineFormConfig,
    removePurchaseOrderLine,
    orders,
    lines,
    purchasingWorkflow.receiveLine,
    purchasingWorkflow.canResolveReceipt,
    purchasingWorkflow.resolveReceipt,
    setQuickActionForm,
  ]);

  return {
    purchaseOrderRecordSheet,
    ordersEntityConfig,
    linesEntityConfig,
  };
}
