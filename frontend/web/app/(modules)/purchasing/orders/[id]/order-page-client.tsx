'use client';

import { RelatedProductionJobs } from '../../../../../components/related-production-jobs';
import { PurchaseImportChecks } from '@lumiere/ui/components/purchase-import-checks';
import { OrderFlowActions, useOrderTabs } from '../../../../../components/order-flow-actions';
import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FileText, ListOrdered, MoreHorizontal, PackageCheck } from 'lucide-react';
import { purchaseOrderLineState, purchaseOrderState } from '@lumiere/erp-shared/state-registry';
import { useTranslation } from '@lumiere/i18n';
import type { EntityAction, EntityTableConfig } from '@lumiere/ui';
import {
  Button,
  EntityDetail,
  EntityView,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordNextStepCard,
  RecordPage,
  RecordWorkflowActions,
  StatusBar,
  buildModuleTabHref,
  purchaseOrderDetailConfig,
  purchaseOrderLinesTableConfig,
  purchaseOrderStatusBadges,
  useCurrencyFormat,
} from '@lumiere/ui';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@lumiere/ui/components/alert-dialog';
import { Badge } from '@lumiere/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@lumiere/ui/components/dropdown-menu';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import {
  presentableActions,
  variantTag,
  type AnyWorkflowAction,
  type RowValueMap,
  type TransitionNotice,
} from '@lumiere/erp-workflows';
import type { StockPicking } from '@lumiere/stdb/types';
import { useAccountMoves, useAccountPayments } from '@lumiere/query-hooks/hooks/accounting';
import { useContacts, type Contact } from '@lumiere/query-hooks/hooks/crm';
import { moduleQueryState, type ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import type { CrossRecordLinks as HandoffLinksResult } from '@lumiere/query-hooks/hooks/cross-record-links';
import { useStockPickings } from '@lumiere/query-hooks/hooks/inventory';
import {
  purchaseRequisitionsQueryOptions,
  useComputePurchaseOrderTotals,
  useLockPurchaseOrder,
  usePurchaseOrderLines,
  usePurchaseOrders,
  useRemovePurchaseOrderLine,
  useUnlockPurchaseOrder,
  useUpdatePoInvoiceStatus,
  useUpdatePoReceiptStatus,
  type PurchaseOrder,
  type PurchaseOrderLine,
} from '@lumiere/query-hooks/hooks/purchasing';
import { usePurchasingWorkflow } from '@lumiere/query-hooks/hooks/purchasing-workflow';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { recordListRoute } from '@/lib/record-list-route';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { usePurchasingModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { RecordDocumentAttachments } from '../../../../../components/record-document-attachments';
import { CrossRecordLinks } from '../../../../../components/order-handoff-links';
import {
  CreateBillFromPurchaseOrderDialog,
  PurchaseOrderFormDialog,
  type PurchaseOrderDialogKind,
} from '../../purchase-order-dialogs';
import {
  canAddPurchaseOrderLine,
  canInvoicePurchaseOrderLine,
  canEditPurchaseOrder,
  canLockPurchaseOrder,
  canRemovePurchaseOrderLine,
  canUnlockPurchaseOrder,
  linesOfOrder,
} from '../../purchase-order-forms';
import { projectPurchaseOrderRelatedRecords, purchaseFlowTarget } from '../../purchase-order-related-records';
import { purchaseOrderStatusBar } from '../../purchase-order-status';
import { purchaseDiscrepancyBills, purchaseDiscrepancyReceipts, purchaseHandoffSectionData, scopedPurchaseReviewRows } from '../../purchase-discrepancies';

interface PurchaseOrderPageClientProps {
  orderId: string;
  initialOrders?: PurchaseOrder[];
  initialOrderLines?: PurchaseOrderLine[];
  initialStockPickings?: StockPicking[];
  initialContacts?: Contact[];
  organizationId?: number;
}

type Row = Record<string, unknown>;
type WorkflowAction = AnyWorkflowAction<RowValueMap>;

/** The bill form renders its own failure inline in its dialog, so the toast stays quiet. */
const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set(['purchasing.order.create-bill']);

const PRIMARY_ACTION_IDS: ReadonlySet<string> = new Set([
  'purchasing.order.send',
  'purchasing.order.confirm',
  'purchasing.order.create-bill',
]);

const TAB_IDS = ['overview', 'lines', 'handoffs', 'discussion', 'audit'] as const;

const PurchaseOrderRelatedRecords = dynamic(
  () => import('../../purchase-order-related-records-view').then((module) => module.PurchaseOrderRelatedRecords),
  { ssr: false },
);

function PurchaseHandoffSection({ title, emptyLabel, state, result, id }: {
  title: string;
  emptyLabel: string;
  state: ModuleDataState;
  result?: HandoffLinksResult;
  id: string;
}) {
  const { t } = useTranslation();
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-2">
      <h3 id={`${id}-title`} className="text-sm font-semibold">{title}</h3>
      {state.status === 'loading' ? (
        <p role="status" className="text-sm text-muted-foreground">{t('common.loading')}</p>
      ) : result ? (
        <CrossRecordLinks testIdPrefix={id} result={result} emptyLabel={emptyLabel} />
      ) : (
        <ModuleDataNotice state={state} />
      )}
    </section>
  );
}


export function PurchaseOrderPageClient(props: PurchaseOrderPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <PurchaseOrderPageLoaded {...props} organizationId={props.organizationId} />;
}

function PurchaseOrderPageLoaded({
  orderId,
  initialOrders,
  initialOrderLines,
  initialStockPickings,
  initialContacts,
  organizationId,
}: PurchaseOrderPageClientProps & { organizationId: number }) {
  usePurchasingModuleSubscription();
  const { t } = useTranslation();
  const currencyFormat = useCurrencyFormat();
  const router = useRouter();
  const { activeTab, setActiveTab, selectRelatedRecord } = useOrderTabs(TAB_IDS);
  const searchParams = useSearchParams();
  const ordersHref = buildModuleTabHref('purchasing', 'orders');
  const ordersReturnHref = recordListRoute(searchParams.get('returnTo'), ordersHref);
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;

  const ordersQuery = usePurchaseOrders(orgId, initialOrders);
  const linesQuery = usePurchaseOrderLines(orgId, initialOrderLines);
  const pickingsQuery = useStockPickings(orgId, initialStockPickings);
  const movesQuery = useAccountMoves(orgId);
  const ordersState = moduleQueryState(ordersQuery);
  const linesState = moduleQueryState(linesQuery);
  const scope = useMemo(() => ({ organizationId: orgId, companyId: operatingCompanyId }), [orgId, operatingCompanyId]);
  const orders = useMemo(() => ordersState.status === 'ready' ? scopedPurchaseReviewRows(ordersQuery.data ?? [], scope) : [], [ordersState.status, ordersQuery.data, scope]);
  const orderLines = useMemo(() => linesState.status === 'ready' ? scopedPurchaseReviewRows(linesQuery.data ?? [], scope) : [], [linesState.status, linesQuery.data, scope]);
  const contactsQuery = useContacts(orgId, initialContacts);
  const contacts = moduleQueryState(contactsQuery).status === 'ready' ? contactsQuery.data ?? [] : [];

  const handoffRef = useRef<{
    label: string;
    hasUnreceivedLines: boolean;
    confirmAction?: WorkflowAction;
    record?: RowValueMap;
    runAction?: (action: WorkflowAction, row: RowValueMap) => void;
  }>({ label: `#${orderId}`, hasUnreceivedLines: false });

  const workflowSurface = useWorkflowSurface({ organizationId });
  const workflow = usePurchasingWorkflow(
    orgId,
    operatingCompanyId,
    {
      submitRequisition: t('purchasing.actions.submitSelected'),
      approveRequisition: t('purchasing.actions.approveSelected'),
      convertRequisition: t('purchasing.actions.convertToPo', { defaultValue: 'Convert to PO' }),
      closeRequisition: t('purchasing.actions.closeSelected'),
      cancelRequisition: t('purchasing.actions.cancelRequisitions'),
      sendOrder: t('purchasing.actions.sendSelected'),
      confirmOrder: t('purchasing.actions.confirmSelected'),
      cancelOrder: t('purchasing.actions.cancelSelected'),
      createBill: t('purchasing.order.createBill', { defaultValue: 'Create bill' }),
      receiveLine: t('purchasing.actions.receiveFullOpenQty'),
      awardBid: t('purchasing.ops.awardRfqBid', { defaultValue: 'Award RFQ bid' }),
      reviewIntake: t('purchasing.actions.reviewSelected', { defaultValue: 'Start review' }),
      approveIntake: t('purchasing.actions.approveSelected'),
      holdIntake: t('purchasing.actions.holdSelected'),
      rejectIntake: t('purchasing.actions.rejectSelected'),
      holdIntakeReason: '',
      rejectIntakeReason: '',
      computeLandedCost: t('purchasing.actions.recalculateTotals'),
      postLandedCost: t('purchasing.actions.postSelected'),
      applyLandedCost: t('purchasing.actions.applySelected'),
      cancelLandedCost: t('purchasing.actions.cancelSelected'),
      confirmReturn: t('purchasing.ops.confirmPurchaseReturn', { defaultValue: 'Confirm purchase return' }),
      createVendorCredit: t('purchasing.ops.createVendorCredit', { defaultValue: 'Create vendor credit' }),
      releaseBlanket: t('purchasing.blanketOrders.release', { defaultValue: 'Release to PO' }),
    },
    {
      navigate: workflowSurface.navigate,
      record: workflowSurface.record,
      notify: (notice: TransitionNotice) => {
        if (notice.kind === 'error' && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return;
        if (notice.kind === 'success' && notice.transitionId === 'purchasing.order.confirm') {
          const ctx = handoffRef.current;
          showWorkflowToast({
            kind: 'success',
            title: t('purchasing.order.confirmedToast', { defaultValue: 'Purchase order confirmed' }),
            description: ctx.label,
            action: ctx.hasUnreceivedLines
              ? {
                  label: t('purchasing.actions.receiveGoodsForm', { defaultValue: 'Receive goods' }),
                  onClick: () => setFormDialog({ kind: 'receive' }),
                }
              : undefined,
          });
          return;
        }
        if (notice.kind === 'success' && notice.transitionId === 'purchasing.order.send') {
          const ctx = handoffRef.current;
          const nextConfirm = ctx.confirmAction;
          const nextRecord = ctx.record ? { ...ctx.record, state: 'Sent' } : undefined;
          showWorkflowToast({
            kind: 'success',
            title: t('purchasing.order.sentToast', { defaultValue: 'RFQ sent to vendor' }),
            description: ctx.label,
            action:
              nextConfirm && nextRecord && ctx.runAction && nextConfirm.canPresent(nextRecord)
                ? {
                    label: nextConfirm.label,
                    onClick: () => ctx.runAction?.(nextConfirm, nextRecord),
                  }
                : undefined,
          });
          return;
        }
        workflowSurface.notify(notice);
      },
    },
  );

  const [billDialogOpen, setBillDialogOpen] = useState(false);
  const [formDialog, setFormDialog] = useState<{ kind: PurchaseOrderDialogKind; line?: Row } | null>(null);
  const lockOrder = useLockPurchaseOrder(orgId);
  const unlockOrder = useUnlockPurchaseOrder(orgId);
  const computeTotals = useComputePurchaseOrderTotals(orgId);
  const refreshReceiptStatus = useUpdatePoReceiptStatus(orgId);
  const refreshInvoiceStatus = useUpdatePoInvoiceStatus(orgId);
  const removeLine = useRemovePurchaseOrderLine(orgId);
  const [pendingConfirm, setPendingConfirm] = useState<WorkflowAction | null>(null);

  const order = useMemo(
    () => {
      const matches = (orders as unknown as Row[]).filter((row) => String(row.id) === orderId);
      return matches.length === 1 ? matches[0] : undefined;
    },
    [orders, orderId],
  );
  const lines = useMemo(() => linesOfOrder(orderLines as unknown as Row[], orderId)
    .map((line): Row => ({ ...line, state: purchaseOrderLineState.id(line.state) ?? '' })), [orderLines, orderId]);
  const vendorLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts as unknown as Row[]) {
      map.set(String(contact.id), String(contact.name ?? contact.displayName ?? contact.id));
    }
    return map;
  }, [contacts]);

  // Previous / next follow the list the record was opened from, else newest first.
  const navigation = useRecordNavigation<Row>({
    rows: orders as unknown as Row[],
    currentId: orderId,
    basePath: '/purchasing/orders',
    returnHref: ordersReturnHref === ordersHref ? undefined : ordersReturnHref,
    labelOf: (row) => String(row.name ?? row.id),
  });
  const pager = useMemo(
    () =>
      navigation && navigation.total > 1
        ? {
            current: navigation.position,
            total: navigation.total,
            onPrev: navigation.previous ? () => router.push(navigation.previous!.href) : undefined,
            onNext: navigation.next ? () => router.push(navigation.next!.href) : undefined,
          }
        : undefined,
    [navigation, router],
  );

  const requisitionsQuery = useQuery({ ...purchaseRequisitionsQueryOptions(orgId), enabled: activeTab === 'handoffs' });
  const paymentsQuery = useAccountPayments(orgId, { enabled: activeTab === 'handoffs' });

  const headerActions = useMemo(
    (): WorkflowAction[] => [...workflow.orderActions, workflow.createBill],
    [workflow.orderActions, workflow.createBill],
  );

  const runWorkflowAction = useCallback(
    async (action: WorkflowAction, record: RowValueMap) => {
      if (action.id === 'purchasing.order.create-bill') {
        setBillDialogOpen(true);
        return;
      }
      if (action.kind === 'destructive' || action.kind === 'confirm') {
        setPendingConfirm(action);
        return;
      }
      // The workflow surface reports a typed failure.
      await action.execute(action.prepare?.(record)).catch(() => undefined);
    },
    [],
  );

  if (!order) {
    if (ordersState.status === 'loading') {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="purchase-order-page-loading"
        />
      );
    }
    if (ordersState.status !== 'ready') return <ModuleDataNotice state={ordersState} />;
    return (
      <Empty data-testid="purchase-order-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('purchasing.order.notFound', { defaultValue: 'Purchase order not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('purchasing.order.notFoundHint', {
              defaultValue: 'It may have been deleted, or belong to another organization.',
            })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={ordersReturnHref} />} nativeButton={false}>
            {t('purchasing.order.backToOrders', { defaultValue: 'Back to purchase orders' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const record = order as RowValueMap;
  const label = String(order.name ?? `#${orderId}`);
  const partnerId = order.partnerId ?? order.partner_id;
  const vendor = partnerId != null ? (vendorLabelById.get(String(partnerId)) ?? '') : '';
  const status = purchaseOrderStatusBar(order, t);
  const stateTag = purchaseOrderState.id(order.state) ?? '';
  const badges = purchaseOrderStatusBadges(t);
  const statusLabel = (badges.badgeLabels as Record<string, string>)[stateTag] ?? stateTag;
  const formatPoDate = (value: unknown) =>
    formatTimestampLike(value)?.toLocaleDateString(undefined, { dateStyle: 'medium' }) ?? '—';
  const formatPoMoney = (value: unknown) => {
    const amount = Number(value);
    return value != null && value !== '' && Number.isFinite(amount)
      ? currencyFormat.money(amount, order.currencyId ?? order.currency_id)
      : '—';
  };
  const invoiceStatusTag = variantTag(order.invoiceStatus ?? order.invoice_status);
  const receiptStatusTag = variantTag(order.receiptStatus ?? order.receipt_status) || String(order.receiptStatus ?? order.receipt_status ?? '').trim();

  const receipts = purchaseHandoffSectionData(pickingsQuery, (rows) => purchaseDiscrepancyReceipts(order, scope, rows));
  const bills = purchaseHandoffSectionData(movesQuery, (rows) => purchaseDiscrepancyBills(order, scope, rows));
  const hasFlow = !!(receipts.result?.links.length || bills.result?.links.length);
  const projectedGraph = activeTab === 'handoffs'
    ? projectPurchaseOrderRelatedRecords(order, scope, {
        receipts: receipts.result,
        bills: bills.result,
        requisitions: moduleQueryState(requisitionsQuery).status === 'ready' ? requisitionsQuery.data ?? [] : [],
        payments: moduleQueryState(paymentsQuery).status === 'ready' ? paymentsQuery.data ?? [] : [],
      })
    : null;
  const graph = projectedGraph && (projectedGraph.edges.length > 0 || searchParams.has('relatedRecord'))
    ? projectedGraph
    : null;
  const relatedCount = ({ state, result }: ReturnType<typeof purchaseHandoffSectionData>) => {
    if (result?.status === 'ready') return result.links.length;
    if (state.status === 'loading') return t('common.loading');
    if (state.status === 'denied') return t('purchasing.order.relatedAccessRestricted', { defaultValue: 'Access restricted' });
    return t('purchasing.order.relatedUnavailable', { defaultValue: 'Unavailable' });
  };

  const detail = purchaseOrderDetailConfig(t);
  const detailConfig = {
    ...detail,
    sections: detail.sections.map((section) =>
      section.id === 'vendor'
        ? {
            ...section,
            fields: section.fields.map((field) =>
              field.key === 'partnerId'
                ? {
                    ...field,
                    render: () =>
                      partnerId == null ? '—' : (vendorLabelById.get(String(partnerId)) ?? `Vendor ${String(partnerId)}`),
                  }
                : field,
            ),
          }
        : section,
    ),
  };
  const linesBase = purchaseOrderLinesTableConfig(t);
  const editable = canEditPurchaseOrder(order);
  const report = (error: unknown, title: string) =>
    showWorkflowToast({
      kind: 'error',
      title,
      description: error instanceof Error ? error.message : String(error),
    });
  const receivable = lines.filter((line) => workflow.receiveLine.canPresent(line as RowValueMap));
  const invoiceable = lines.filter(canInvoicePurchaseOrderLine);
  const asRow = (row: unknown) => row as Row;

  const lineActions: EntityAction[] = [
    {
      id: 'pol-resolve-receipt',
      label: t('purchasing.actions.resolveReceipt'),
      requiresSelection: true,
      selection: 'single',
      isApplicable: (rows) => rows.length === 1 && workflow.canResolveReceipt(String(rows[0].id)),
      onClick: async (rows) => {
        if (rows[0]) await workflow.resolveReceipt(String(rows[0].id)).catch(() => undefined);
      },
    },
    ...(canAddPurchaseOrderLine(order)
      ? [
          {
            id: 'pol-add-form',
            label: t('purchasing.actions.addLineForm'),
            onClick: () => setFormDialog({ kind: 'addLine' }),
          },
        ]
      : []),
    ...(editable
      ? [
          {
            id: 'pol-edit-form',
            label: t('purchasing.actions.editLineForm'),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && purchaseOrderLineState.id(rows[0]?.state) === 'Draft',
            onClick: (rows) => setFormDialog({ kind: 'editLine', line: asRow(rows[0]) }),
          } satisfies EntityAction,
        ]
      : []),
    ...(receivable.length > 0
      ? [
          {
            id: 'pol-receive-form',
            label: t('purchasing.actions.receiveGoodsForm'),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && workflow.receiveLine.canPresent(rows[0] as RowValueMap),
            onClick: (rows) => setFormDialog({ kind: 'receive', line: asRow(rows[0]) }),
          } satisfies EntityAction,
          {
            id: 'pol-receive-qty',
            label: t('purchasing.actions.receiveFullOpenQty'),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && workflow.receiveLine.canPresent(rows[0] as RowValueMap),
            onClick: async (rows) => {
              const line = rows[0] as RowValueMap | undefined;
              if (!line || !workflow.receiveLine.prepare) return;
              // The workflow surface reports a typed failure.
              await workflow.receiveLine.execute(workflow.receiveLine.prepare(line), { navigateToNext: true }).catch(() => undefined);
            },
          } satisfies EntityAction,
        ]
      : []),
    ...(invoiceable.length > 0
      ? [
          {
            id: 'pol-invoice-form',
            label: t('purchasing.actions.invoiceQtyForm'),
            requiresSelection: true,
            isApplicable: (rows) => rows.length === 1 && canInvoicePurchaseOrderLine(rows[0] as Row),
            onClick: (rows) => setFormDialog({ kind: 'invoiceLine', line: asRow(rows[0]) }),
          } satisfies EntityAction,
        ]
      : []),
    ...(canRemovePurchaseOrderLine(order)
      ? [
          {
            id: 'pol-remove',
            label: t('common.delete'),
            requiresSelection: true,
            selection: 'multiple',
            variant: 'destructive',
            confirm: {
              title: t('purchasing.order.removeLinesTitle', { defaultValue: 'Remove the selected lines?' }),
              description: t('purchasing.order.removeLinesDescription', {
                defaultValue: 'The lines are deleted from this order and its totals are recomputed.',
              }),
              confirmLabel: t('common.delete'),
              cancelLabel: t('erpWorkflow.confirm.dismiss'),
            },
            successMessage: t('common.actionCompleted', { action: t('common.delete') }),
            onClick: async (rows) => {
              for (const row of rows) await removeLine.mutateAsync(row.id as string | number | bigint);
            },
          } satisfies EntityAction,
        ]
      : []),
  ];
  const linesView = linesBase.view as EntityTableConfig;
  const linesConfig = { ...linesBase, view: { ...linesView, actions: [...(linesView.actions ?? []), ...lineActions] } };

  const moreActions: Array<{ id: string; label: string; show: boolean; run: () => Promise<unknown> }> = [
    {
      id: 'recalc',
      label: t('purchasing.actions.recalculateTotals'),
      show: true,
      run: () => computeTotals.mutateAsync(orderId),
    },
    {
      id: 'refresh-receipt-status',
      label: t('purchasing.actions.refreshReceiptStatus'),
      show: true,
      run: () => refreshReceiptStatus.mutateAsync(orderId),
    },
    {
      id: 'refresh-invoice-status',
      label: t('purchasing.actions.refreshInvoiceStatus'),
      show: true,
      run: () => refreshInvoiceStatus.mutateAsync(orderId),
    },
    {
      id: 'lock',
      label: t('purchasing.actions.lockSelected'),
      show: canLockPurchaseOrder(order),
      run: () => lockOrder.mutateAsync(orderId),
    },
    {
      id: 'unlock',
      label: t('purchasing.actions.unlockSelected'),
      show: canUnlockPurchaseOrder(order),
      run: () => unlockOrder.mutateAsync(orderId),
    },
  ].filter((action) => action.show);

  const presentableHeader = presentableActions(headerActions, record);
  const sendAction = presentableHeader.find((action) => action.id === 'purchasing.order.send' && action.blockedReason?.(record) == null);
  const confirmAction = presentableHeader.find((action) => action.id === 'purchasing.order.confirm' && action.blockedReason?.(record) == null);
  const createBillAction = presentableHeader.find((action) => action.id === 'purchasing.order.create-bill' && action.blockedReason?.(record) == null);
  const hasUnreceivedLines = lines.some(
    (line) => Number(line.productQty ?? line.product_qty ?? 0) > Number(line.qtyReceived ?? line.qty_received ?? 0),
  );
  handoffRef.current = {
    label,
    hasUnreceivedLines,
    confirmAction: workflow.orderActions.find((action) => action.id === 'purchasing.order.confirm'),
    record,
    runAction: (action, row) => void runWorkflowAction(action, row),
  };

  const railNextStep =
    stateTag === 'Draft' && sendAction
      ? {
          title: t('purchasing.order.nextStep.sendTitle', { defaultValue: 'Send RFQ to vendor' }),
          description: t('purchasing.order.nextStep.sendDesc', { defaultValue: 'Send this draft quotation request to the vendor before confirming.' }),
          actionLabel: sendAction.label,
          onAction: () => void runWorkflowAction(sendAction, record),
        }
      : confirmAction
        ? {
            title: t('purchasing.order.nextStep.confirmTitle', { defaultValue: 'Confirm purchase order' }),
            description: t('purchasing.order.nextStep.confirmDesc', { defaultValue: 'Confirm this order to lock pricing and enable goods receipt.' }),
            actionLabel: confirmAction.label,
            onAction: () => void runWorkflowAction(confirmAction, record),
          }
        : receivable.length > 0
          ? {
              title: t('purchasing.order.nextStep.receiveTitle', { defaultValue: 'Receive goods' }),
              description: t('purchasing.order.nextStep.receiveDesc', {
                defaultValue: '{{count}} order line(s) still have open quantities to receive.',
                count: receivable.length,
              }),
              actionLabel: t('purchasing.actions.receiveGoodsForm'),
              onAction: () => setFormDialog({ kind: 'receive' }),
            }
          : createBillAction
            ? {
                title: t('purchasing.order.nextStep.billTitle', { defaultValue: 'Create vendor bill' }),
                description: t('purchasing.order.nextStep.billDesc', { defaultValue: 'Generate a vendor bill from the confirmed quantities on this order.' }),
                actionLabel: createBillAction.label,
                onAction: () => void runWorkflowAction(createBillAction, record),
              }
            : null;

  return (
    <>
      <div className="min-w-0 space-y-(--section-gap)">
      <RelatedProductionJobs source="purchase" recordId={String(orderId)} companyId={operatingCompanyId} />
      <RecordPage
        testIdPrefix="purchase-order"
        breadcrumbs={[
          { label: t('nav.purchasing', { defaultValue: 'Purchasing' }), href: '/purchasing' },
          {
            label: t('purchasing.purchaseOrders.title'),
            href: ordersReturnHref,
          },
          { label },
        ]}
        title={label}
        subtitle={vendor || undefined}
        badge={
          <Badge variant={stateTag ? badges.badgeVariants[stateTag] : 'secondary'}>
            {stateTag ? badges.badgeLabels[stateTag] : '—'}
          </Badge>
        }
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        pager={pager}
        smartButtons={
          <OrderFlowActions
            testIdPrefix="purchase-order"
            onViewFlow={hasFlow && activeTab !== 'handoffs' ? () => selectRelatedRecord(null) : undefined}
            buttons={[
              {
                id: 'lines',
                label: t('purchasing.orderLines.title'),
                count: linesState.status === 'ready' && linesQuery.data ? lines.length : relatedCount({ state: linesState }),
                icon: <ListOrdered className="h-4 w-4" />,
                onClick: () => setActiveTab('lines'),
              },
              {
                id: 'receipts',
                label: t('purchasing.order.receipts', { defaultValue: 'Receipts' }),
                count: relatedCount(receipts),
                icon: <PackageCheck className="h-4 w-4" />,
                onClick: () => selectRelatedRecord(purchaseFlowTarget(receipts.result)),
                hideWhenZero: true,
              },
              {
                id: 'bills',
                label: t('purchasing.order.bills', { defaultValue: 'Vendor bills' }),
                count: relatedCount(bills),
                icon: <FileText className="h-4 w-4" />,
                onClick: () => selectRelatedRecord(purchaseFlowTarget(bills.result)),
                hideWhenZero: true,
              },
            ]}
          />
        }
        actions={
          <>
            <AskAboutRecordButton entityType="purchase_order" recordId={orderId} label={label} activeTab={activeTab} />
            {editable ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="purchase-order-edit-header"
                onClick={() => setFormDialog({ kind: 'header' })}
              >
                {t('purchasing.actions.editHeader', { defaultValue: 'Edit header' })}
              </Button>
            ) : null}
            {receivable.length > 0 ? (
              <Button
                size="sm"
                variant="outline"
                data-testid="purchase-order-receive-goods"
                onClick={() => setFormDialog({ kind: 'receive' })}
              >
                <PackageCheck className="mr-1 h-4 w-4" />
                {t('purchasing.actions.receiveGoodsForm')}
              </Button>
            ) : null}
            <RecordWorkflowActions
              actions={headerActions}
              record={record}
              onRun={(action, row) => void runWorkflowAction(action, row)}
              primaryActionIds={PRIMARY_ACTION_IDS}
              pendingActionIds={workflow.isPending ? new Set(headerActions.map((action) => action.id)) : undefined}
            />
            {moreActions.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" data-testid="purchase-order-more-actions">
                    <MoreHorizontal className="mr-1 h-4 w-4" />
                    {t('purchasing.order.moreActions', { defaultValue: 'More' })}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {moreActions.map((action) => (
                    <DropdownMenuItem
                      key={action.id}
                      data-testid={`purchase-order-action-${action.id}`}
                      onSelect={() => {
                        void Promise.resolve(action.run()).catch((error: unknown) => report(error, action.label));
                      }}
                    >
                      {action.label}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </>
        }
        rail={
          <>
            {railNextStep ? (
              <RecordNextStepCard
                testId="purchase-order-rail-next-step"
                title={railNextStep.title}
                description={railNextStep.description}
                actionLabel={railNextStep.actionLabel}
                onAction={railNextStep.onAction}
                disabled={workflow.isPending}
              />
            ) : null}
            <section
              className={workspaceStyles.surface}
              aria-label={t('purchasing.order.summary', { defaultValue: 'Order summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('purchasing.order.summary', { defaultValue: 'Order summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.partnerId')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">
                    {vendor || (partnerId != null ? `Vendor ${String(partnerId)}` : '—')}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.dateOrder')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatPoDate(order.dateOrder ?? order.date_order)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.datePlanned')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatPoDate(order.datePlanned ?? order.date_planned)}
                  </dd>
                </div>
                {receiptStatusTag ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.receiptStatus')}</dt>
                    <dd className="min-w-0 truncate text-right text-foreground">{receiptStatusTag}</dd>
                  </div>
                ) : null}
                {invoiceStatusTag ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.invoiceStatus')}</dt>
                    <dd className="min-w-0 truncate text-right text-foreground">{invoiceStatusTag}</dd>
                  </div>
                ) : null}
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.amountUntaxed')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">
                    {formatPoMoney(order.amountUntaxed ?? order.amount_untaxed)}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('purchasing.purchaseOrders.columns.amountTotal')}</dt>
                  <dd className="min-w-0 truncate text-right font-semibold tabular-nums text-foreground">
                    {formatPoMoney(order.amountTotal ?? order.amount_total)}
                  </dd>
                </div>
              </dl>
            </section>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.related', { defaultValue: 'Related' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.related', { defaultValue: 'Related' })}
                </h2>
              </div>
              <div className="divide-y divide-divider text-[13px]">
                <button
                  type="button"
                  onClick={() => setActiveTab('lines')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('purchasing.orderLines.title')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">
                    {linesState.status === 'ready' && linesQuery.data ? lines.length : relatedCount({ state: linesState })}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('handoffs')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('purchasing.order.receipts', { defaultValue: 'Receipts' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{relatedCount(receipts)}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('handoffs')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('purchasing.order.bills', { defaultValue: 'Vendor bills' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{relatedCount(bills)}</span>
                </button>
              </div>
            </section>
          </>
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={[
          {
            id: 'overview',
            label: t('common.overview', { defaultValue: 'Overview' }),
            content: (
              <div className="space-y-(--group-gap)">
                <EntityDetail config={detailConfig} data={order} />
                <PurchaseImportChecks scope={scope} order={order} lines={lines} />
              </div>
            ),
          },
          {
            id: 'lines',
            label: t('purchasing.orderLines.title'),
            content: linesState.status === 'loading' ? <p role="status">{t('common.loading')}</p> : linesState.status !== 'ready' ? <ModuleDataNotice state={linesState} /> : (
              <EntityView
                config={{ ...linesConfig, title: '', description: undefined }}
                data={lines}
                useCard={false}
              />
            ),
          },
          {
            id: 'handoffs',
            fullWidth: true,
            label: t('purchasing.relatedRecords.title', { defaultValue: 'Related records' }),
            content: (
              <div className="space-y-(--group-gap)" data-testid="purchase-order-handoff-sections">
                {graph?.records.length ? (
                  <PurchaseOrderRelatedRecords
                    graph={graph}
                    selectedId={searchParams.get('relatedRecord')}
                    onSelect={selectRelatedRecord}
                    loading={pickingsQuery.isPending || movesQuery.isPending || requisitionsQuery.isPending || paymentsQuery.isPending}
                    extraSourcesUnavailable={requisitionsQuery.isError || paymentsQuery.isError}
                    orderDetails={lines.length > 0 ? (
                      <ul className="space-y-3">
                        {lines.map((line) => (
                          <li key={String(line.id)} className="space-y-1">
                            <p className="text-sm font-medium">{String(line.name ?? line.id)}</p>
                            <dl className="grid grid-cols-3 gap-2 text-sm">
                              <div>
                                <dt className="text-muted-foreground">{t('purchasing.discrepancies.ordered')}</dt>
                                <dd>{String(line.productQty ?? line.product_qty ?? '—')}</dd>
                              </div>
                              <div>
                                <dt className="text-muted-foreground">{t('purchasing.discrepancies.received')}</dt>
                                <dd>{String(line.qtyReceived ?? line.qty_received ?? '—')}</dd>
                              </div>
                              <div>
                                <dt className="text-muted-foreground">{t('purchasing.discrepancies.billed')}</dt>
                                <dd>{String(line.qtyInvoiced ?? line.qty_invoiced ?? '—')}</dd>
                              </div>
                            </dl>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  />
                ) : null}
                <PurchaseHandoffSection
                  id="purchase-order-handoff-receipts"
                  title={t('purchasing.order.receipts', { defaultValue: 'Receipts' })}
                  emptyLabel={t('purchasing.order.noReceipts', { defaultValue: 'No linked receipts yet' })}
                  {...receipts}
                />
                <PurchaseHandoffSection
                  id="purchase-order-handoff-bills"
                  title={t('purchasing.order.bills', { defaultValue: 'Vendor bills' })}
                  emptyLabel={t('purchasing.order.noBills', { defaultValue: 'No linked vendor bills yet' })}
                  {...bills}
                />
              </div>
            ),
          },
          {
            id: 'discussion',
            label: t('purchasing.order.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="grid gap-(--group-gap) lg:grid-cols-2" data-testid="purchase-order-discussion">
                <RecordChatter
                  organizationId={organizationId}
                  resModel="purchase_order"
                  resId={BigInt(orderId)}
                  recordTitle={label}
                />
                <RecordDocumentAttachments
                  organizationId={orgId}
                  resModel="purchase_order"
                  resId={BigInt(orderId)}
                  title={t('purchasing.order.attachments', { defaultValue: 'Attachments' })}
                />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="purchase_order" recordId={orderId} />,
          },
        ]}
      />
      </div>

      {billDialogOpen ? (
        <CreateBillFromPurchaseOrderDialog
          order={order}
          organizationId={organizationId}
          workflow={workflow}
          onClose={() => setBillDialogOpen(false)}
        />
      ) : null}

      {formDialog ? (
        <PurchaseOrderFormDialog
          kind={formDialog.kind}
          order={order}
          lines={lines}
          line={formDialog.line}
          organizationId={organizationId}
          operatingCompanyId={operatingCompanyId}
          workflow={workflow}
          onClose={() => setFormDialog(null)}
        />
      ) : null}

      <AlertDialog open={pendingConfirm != null} onOpenChange={(open) => !open && setPendingConfirm(null)}>
        <AlertDialogContent data-testid="purchase-order-action-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingConfirm?.label}</AlertDialogTitle>
            <AlertDialogDescription>{t('erpWorkflow.confirm.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('erpWorkflow.confirm.dismiss')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const action = pendingConfirm;
                setPendingConfirm(null);
                if (action) void action.execute(action.prepare?.(record)).catch(() => undefined);
              }}
            >
              {t('erpWorkflow.confirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
