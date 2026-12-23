'use client';

import { RelatedProductionJobs } from '../../../../../components/related-production-jobs';
import { OrderFlowActions, useOrderTabs } from '../../../../../components/order-flow-actions';
import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';
import { useCallback, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { FileText, ListOrdered, MoreHorizontal, PackagePlus, Truck } from 'lucide-react';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { companyCustomerDestination } from '@/lib/first-sale-readiness';
import { warehouseSetupAccess } from '@/lib/warehouse-choice';
import { useTranslation } from '@lumiere/i18n';
import {
  Button,
  EntityDetail,
  EmptyContent,
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordNextStepCard,
  RecordPage,
  RecordWorkflowActions,
  SaleOrderLineGrid,
  StatusBar,
  buildModuleTabHref,
  useFormDialog,
  useCurrencyFormat,
} from '@lumiere/ui';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lumiere/ui/components/dropdown-menu';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { buttonVariants } from '@lumiere/ui/components/button';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { moduleQueryState } from '@lumiere/ui/lib/module-data-state';
import { formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import {
  isSaleOrderConfirmed,
  isSaleOrderLocked,
  presentableActions,
  isSaleOrderEditable,
  withAvailableOrderCashSummary,
  type AnyWorkflowAction,
  type RowValueMap,
  type TransitionNotice,
} from '@lumiere/erp-workflows';
import { saleOrderPrimaryLabel } from '@lumiere/stdb/read-models';
import type { StockPicking } from '@lumiere/stdb/types';
import { useAccountMoves, useAccountPayments } from '@lumiere/query-hooks/hooks/accounting';
import { useContacts, type Contact } from '@lumiere/query-hooks/hooks/crm';

import { useStockLocations, useProducts, useStockPickings, useStockQuants, useWarehouses } from '@lumiere/query-hooks/hooks/inventory';
import {
  useAccrueSaleCommission,
  useApplyOmnichannelAllocation,
  useApplySaleOrderOptions,
  useApplySalePromotion,
  useSaleOrderLines,
  useSaleOrderOptions,
  useSaleOrders,
  useReturnOrders,
  type SaleOrder,
  type SaleOrderLine,
} from '@lumiere/query-hooks/hooks/sales';
import { useReturnOrderWorkflow } from '@lumiere/query-hooks/hooks/return-order-workflow';
import { useSaleOrderLineWorkflow } from '@lumiere/query-hooks/hooks/sale-order-line-workflow';
import { useSaleOrderWorkflow } from '@lumiere/query-hooks/hooks/sales-order-workflow';
import { downloadDocumentPdf } from '@lumiere/query-hooks/hooks/templates';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { recordListRoute } from '@/lib/record-list-route';
import { approvalInboxHref } from '../../../approvals/approval-inbox-view';
import { archiveRenderedPdfAsDocument } from '@/lib/archive-document-pdf';
import { useManagedDocumentUpload } from "@/lib/use-managed-document-upload";
import { useSalesModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { canPreviewLine, saleOrderLinePreview } from '../../sale-order-line-preview';
import { toCreateSaleOrderLineParams, toUpdateSaleOrderLineParams } from '@/lib/sales-create-params';
import { phCapture } from '@/lib/posthog-browser';
import { RecordDocumentAttachments } from '../../../../../components/record-document-attachments';
import { ReadOnlyRows } from '../../../../../components/read-only-rows';
import { OrderHandoffLinks } from '../../../../../components/order-handoff-links';
import { CreateInvoiceFromOrderDialog, EditSaleOrderDialog } from '../../sale-order-dialogs';
import {
  downloadCommercialPacket,
  linesOfOrder,
  saleOrderDetailWithPartners,
} from '../../sale-order-record';
import { buildReturnParams, canCreateReturn, returnQtyFieldId, returnableLines } from '../../sale-order-return';
import { saleOrderStatusBar } from '../../sale-order-status';
import { parseCommissionRatePercent } from '../../sales-ops-panel';
import { optionRowsForOrder } from '../../commission-plans';
import { saleOrderNextStep, nextStepActionIds } from '../../sale-order-next-step';
import { projectSaleOrderRelatedRecords, saleOrderFlowSummary } from '../../sale-order-related-records';
import { SaleOrderNextAction, SaleOrderWorkspace } from '../../sale-order-workspace';
import { OrderSummaryNotices } from '../../order-summary-notices';
import {
  buildAllocationRequestId,
  buildOmnichannelAllocationMetadata,
  parsePersistedAllocationPlan,
  planOrderAllocation,
  type AllocationChannel,
  type AllocationLineInput,
  type AllocationQuantInput,
  type AllocationWarehouseInput,
} from '../../allocation-preview';
import { AllocationPreviewPanel } from '../../allocation-preview-panel';
import { parseOrderDeadlineEscalation } from '../../deadline-escalation';
import { OrderDeadlineEscalationCard } from '../../deadline-escalation-panel';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';

interface SaleOrderPageClientProps {
  orderId: string;
  initialOrders?: SaleOrder[];
  initialOrderLines?: SaleOrderLine[];
  initialStockPickings?: StockPicking[];
  initialContacts?: Contact[];
  organizationId?: number;
}

type OrderRow = Record<string, unknown>;
type WorkflowAction = AnyWorkflowAction<RowValueMap>;

/** These render their own failure inline in their dialog, so the toast stays quiet. */
const INLINE_ERROR_TRANSITIONS: ReadonlySet<string> = new Set([
  'sales.order.create-invoice',
  'sales.order.update',
]);

const EMPTY_ROWS: never[] = [];
const TAB_IDS = ['overview', 'lines', 'options', 'handoffs', 'discussion', 'audit'] as const;

const SaleOrderRelatedRecords = dynamic(
  () => import('../../sale-order-related-records-view').then((module) => module.SaleOrderRelatedRecords),
  { ssr: false },
);

export function SaleOrderPageClient(props: SaleOrderPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <SaleOrderPageLoaded {...props} organizationId={props.organizationId} />;
}

function SaleOrderPageLoaded({
  orderId,
  initialOrders,
  initialOrderLines,
  initialStockPickings,
  initialContacts,
  organizationId,
}: SaleOrderPageClientProps & { organizationId: number }) {
  useSalesModuleSubscription();
  const { t } = useTranslation();
  const { locale } = useCurrencyFormat();
  const router = useRouter();
  const { activeTab, setActiveTab, selectRelatedRecord } = useOrderTabs(TAB_IDS);
  const searchParams = useSearchParams();
  const ordersHref = buildModuleTabHref('sales', 'orders');
  const ordersReturnHref = recordListRoute(searchParams.get('returnTo'), ordersHref);
  const { askForm, formDialog } = useFormDialog();
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;
  const { checkPermission, permissionsReady } = useRBAC();
  const canReadLocations = permissionsReady === true && checkPermission('stock_location', 'read').allowed;
  const canSetUpDestination = canReadLocations && checkPermission('module:inventory', 'read').allowed &&
    warehouseSetupAccess(checkPermission).location;
  const locationsQuery = useStockLocations(orgId, undefined, canReadLocations, operatingCompanyId);
  const canReadWarehouses = permissionsReady === true && checkPermission('warehouse', 'read').allowed;
  const canReadQuants = permissionsReady === true && checkPermission('stock_quant', 'read').allowed;
  const warehousesQuery = useWarehouses(orgId, undefined, canReadWarehouses, operatingCompanyId);
  const stockQuantsQuery = useStockQuants(orgId, undefined, canReadQuants, operatingCompanyId);

  const ordersQuery = useSaleOrders(orgId, initialOrders);
  const { data: orders = [], isLoading: ordersLoading } = ordersQuery;
  const linesQuery = useSaleOrderLines(orgId, initialOrderLines);
  const { data: orderLines = [] } = linesQuery;
  const stockPickingsQuery = useStockPickings(orgId, initialStockPickings);
  const stockPickings = stockPickingsQuery.isSuccess && !stockPickingsQuery.isError ? stockPickingsQuery.data ?? EMPTY_ROWS : EMPTY_ROWS;
  const accountMovesQuery = useAccountMoves(orgId);
  const accountMoves = accountMovesQuery.isSuccess && !accountMovesQuery.isError ? accountMovesQuery.data ?? EMPTY_ROWS : EMPTY_ROWS;
  const accountPaymentsQuery = useAccountPayments(orgId);
  const accountPayments = accountPaymentsQuery.isSuccess && !accountPaymentsQuery.isError ? accountPaymentsQuery.data ?? EMPTY_ROWS : EMPTY_ROWS;
  const returnOrdersQuery = useReturnOrders(orgId);
  const returnOrders = returnOrdersQuery.isSuccess && !returnOrdersQuery.isError ? returnOrdersQuery.data ?? EMPTY_ROWS : EMPTY_ROWS;
  const { data: contacts = [] } = useContacts(orgId, initialContacts);
  const productRowsQuery = useProducts(orgId);
  const productRows = productRowsQuery.isSuccess && !productRowsQuery.isError ? productRowsQuery.data ?? [] : [];
  const currenciesQuery = useCurrencies();
  const orderOptionsQuery = useSaleOrderOptions(orgId);

  const applySalePromotion = useApplySalePromotion(orgId);
  const applySaleOrderOptions = useApplySaleOrderOptions(orgId);
  const accrueSaleCommission = useAccrueSaleCommission(orgId);
  const applyOmnichannelAllocation = useApplyOmnichannelAllocation(orgId, operatingCompanyId);
  const documentUploads = useManagedDocumentUpload(orgId, operatingCompanyId);

  const [transitionError, setTransitionError] = useState<string>();
  const handoffRef = useRef<{
    label: string;
    canCreateInvoice: boolean;
    canConfirm: boolean;
    canAccept: boolean;
    openDeliveries: () => void;
    openInvoice: () => void;
    runConfirm: () => void;
    runAccept: () => void;
  }>({
    label: `#${orderId}`,
    canCreateInvoice: false,
    canConfirm: false,
    canAccept: false,
    openDeliveries: () => undefined,
    openInvoice: () => undefined,
    runConfirm: () => undefined,
    runAccept: () => undefined,
  });
  const workflowSurface = useWorkflowSurface({ organizationId });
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
    {
      navigate: workflowSurface.navigate,
      record: workflowSurface.record,
      notify: (notice: TransitionNotice) => {
        if (notice.kind === 'error' && INLINE_ERROR_TRANSITIONS.has(notice.transitionId)) return;
        if (notice.kind === 'error') setTransitionError(notice.error?.message);
        else setTransitionError(undefined);
        if (notice.kind === 'success' && notice.transitionId === 'sales.order.confirm') {
          phCapture('sale_order_confirmed', { organization_id: organizationId });
          const ctx = handoffRef.current;
          const hasDeliveries = (notice.result?.createdRecords?.length ?? 0) > 0;
          showWorkflowToast({
            kind: 'success',
            title: t('sales.order.confirmedToast', { defaultValue: 'Sales order confirmed' }),
            description: ctx.label,
            action: hasDeliveries
              ? {
                  label: t('sales.actions.viewDeliveries', { defaultValue: 'View deliveries' }),
                  onClick: ctx.openDeliveries,
                }
              : ctx.canCreateInvoice
                ? {
                    label: t('sales.actions.createInvoice', { defaultValue: 'Create invoice' }),
                    onClick: ctx.openInvoice,
                  }
                : {
                    label: t('sales.actions.viewDeliveries', { defaultValue: 'View deliveries' }),
                    onClick: ctx.openDeliveries,
                  },
          });
          return;
        }
        if (notice.kind === 'success' && notice.transitionId === 'sales.order.send-quotation') {
          const ctx = handoffRef.current;
          showWorkflowToast({
            kind: 'success',
            title: t('sales.order.quotationSentToast', { defaultValue: 'Quotation sent' }),
            description: ctx.label,
            action: ctx.canAccept
              ? {
                  label: t('sales.actions.acceptQuotation', { defaultValue: 'Accept quotation' }),
                  onClick: ctx.runAccept,
                }
              : ctx.canConfirm
                ? {
                    label: t('sales.actions.confirmSelected', { defaultValue: 'Confirm order' }),
                    onClick: ctx.runConfirm,
                  }
                : undefined,
          });
          return;
        }
        if (notice.kind === 'success' && notice.transitionId === 'sales.order.accept-quotation') {
          const ctx = handoffRef.current;
          showWorkflowToast({
            kind: 'success',
            title: t('sales.order.quotationAcceptedToast', { defaultValue: 'Quotation accepted' }),
            description: ctx.label,
            action: ctx.canConfirm
              ? {
                  label: t('sales.actions.confirmSelected', { defaultValue: 'Confirm order' }),
                  onClick: ctx.runConfirm,
                }
              : undefined,
          });
          return;
        }
        workflowSurface.notify(notice);
        if (notice.kind === 'success' && notice.transitionId === 'sales.order.cancel') {
          phCapture('sale_order_cancelled', { organization_id: organizationId });
        }
      },
    },
  );

  const lineWorkflow = useSaleOrderLineWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.orderLines.add', { defaultValue: 'Add line' }),
      update: t('sales.orderLines.update', { defaultValue: 'Update line' }),
      delete: t('sales.orderLines.delete', { defaultValue: 'Remove line' }),
    },
    { navigate: workflowSurface.navigate, record: workflowSurface.record, notify: workflowSurface.notify },
  );

  const returnWorkflow = useReturnOrderWorkflow(
    orgId,
    operatingCompanyId,
    {
      create: t('sales.returnOrders.actions.create'),
      confirm: t('sales.returnOrders.actions.confirm'),
      receive: t('sales.returnOrders.actions.receive'),
      exchange: t('sales.returnOrders.actions.createExchange', { defaultValue: 'Create exchange order' }),
      cancel: t('sales.returnOrders.actions.cancel'),
      createCreditNote: t('sales.returnOrders.actions.createCreditNote'),
      notReceivable: t('sales.returnOrders.errors.notReceivable'),
    },
    { navigate: workflowSurface.navigate, record: workflowSurface.record, notify: workflowSurface.notify },
  );

  const [dialog, setDialog] = useState<'invoice' | 'edit' | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<WorkflowAction | null>(null);
  const [allocationChannel, setAllocationChannel] = useState<AllocationChannel>('direct');
  const [allocationAllowSplit, setAllocationAllowSplit] = useState(true);
  const [allocationAllowBackorder, setAllocationAllowBackorder] = useState(true);
  const [allocationError, setAllocationError] = useState<string | null>(null);

  const order = useMemo(
    () => (orders as unknown as OrderRow[]).find((row) => String(row.id) === orderId),
    [orders, orderId],
  );
  const relatedRecords = useMemo(
    () => projectSaleOrderRelatedRecords(order ?? {}, { organizationId: orgId, companyId: operatingCompanyId }, {
      pickings: stockPickings,
      returns: returnOrders,
      moves: accountMoves,
      payments: accountPayments,
    }),
    [order, orgId, operatingCompanyId, stockPickings, returnOrders, accountMoves, accountPayments],
  );
  const lines = useMemo(
    () => linesOfOrder(orderLines as unknown as OrderRow[], orderId),
    [orderLines, orderId],
  );
  const gridProducts = useMemo(
    () =>
      (productRows as unknown as OrderRow[]).map((row) => ({
        id: String(row.id),
        label: String(row.displayName ?? row.name ?? row.defaultCode ?? row.code ?? row.id),
        uomId: row.uomId == null ? undefined : String(row.uomId),
        listPrice: typeof row.listPrice === 'number' ? row.listPrice : undefined,
      })),
    [productRows],
  );
  const optionRows = useMemo(() => {
    const productNameById = new Map<string, string>();
    for (const product of gridProducts) {
      if (product.label) productNameById.set(product.id, product.label);
    }
    return optionRowsForOrder(orderId, (orderOptionsQuery.data ?? []) as OrderRow[], productNameById);
  }, [orderId, orderOptionsQuery.data, gridProducts]);
  const partnerLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const contact of contacts as unknown as OrderRow[]) {
      map.set(String(contact.id), String(contact.name ?? contact.displayName ?? contact.id));
    }
    return map;
  }, [contacts]);

  const persistedAllocationPlan = useMemo(
    () => parsePersistedAllocationPlan(order?.metadata),
    [order?.metadata],
  );

  const liveAllocationPreview = useMemo(() => {
    const rawWarehouses = warehousesQuery.isSuccess && !warehousesQuery.isError ? warehousesQuery.data ?? [] : [];
    const rawQuants = stockQuantsQuery.isSuccess && !stockQuantsQuery.isError ? stockQuantsQuery.data ?? [] : [];
    const warehousesInput: AllocationWarehouseInput[] = rawWarehouses.map((wh) => ({
      id: String(wh.id),
      code: String(wh.code ?? ''),
      name: String(wh.name ?? wh.code ?? `WH ${String(wh.id)}`),
      lotStockId: String(wh.lotStockId ?? ''),
      sequence: Number(wh.sequence ?? 0),
      active: Boolean(wh.active ?? true) && Boolean(wh.isActive ?? true),
      resupplyWhIds: Array.isArray(wh.resupplyWhIds) ? wh.resupplyWhIds.map((id: unknown) => String(id)) : [],
    }));
    const quantsInput: AllocationQuantInput[] = rawQuants.map((q) => ({
      productId: String(q.productId),
      locationId: String(q.locationId),
      quantity: Number(q.quantity ?? 0),
      reservedQuantity: Number(q.reservedQuantity ?? 0),
      availableQuantity: q.availableQuantity == null ? undefined : Number(q.availableQuantity),
      ownerId: q.ownerId == null ? null : String(q.ownerId),
    }));
    const linesInput: AllocationLineInput[] = lines.map((line) => ({
      lineId: String(line.id),
      productId: String(line.productId ?? line.product_id ?? ''),
      productName: String(line.name ?? line.productName ?? `Product ${String(line.productId ?? '')}`),
      requestedQty: Number(line.productUomQty ?? line.product_uom_qty ?? 0),
      sequence: Number(line.sequence ?? 10),
      isService: Boolean(line.isService ?? line.is_service ?? false),
      displayType: line.displayType == null ? null : String(line.displayType),
    }));
    return planOrderAllocation({
      orderId,
      primaryWarehouseId: String(order?.warehouseId ?? order?.warehouse_id ?? ''),
      channel: allocationChannel,
      allowSplit: allocationAllowSplit,
      allowBackorder: allocationAllowBackorder,
      warehouses: warehousesInput,
      quants: quantsInput,
      lines: linesInput,
    });
  }, [
    warehousesQuery.isSuccess,
    warehousesQuery.isError,
    warehousesQuery.data,
    stockQuantsQuery.isSuccess,
    stockQuantsQuery.isError,
    stockQuantsQuery.data,
    lines,
    orderId,
    order?.warehouseId,
    order?.warehouse_id,
    allocationChannel,
    allocationAllowSplit,
    allocationAllowBackorder,
  ]);

  const activeAllocationPlan = useMemo(() => {
    if (
      persistedAllocationPlan &&
      persistedAllocationPlan.status === 'reserved' &&
      persistedAllocationPlan.channel === allocationChannel &&
      persistedAllocationPlan.allowSplit === allocationAllowSplit &&
      persistedAllocationPlan.allowBackorder === allocationAllowBackorder
    ) {
      return persistedAllocationPlan;
    }
    if (persistedAllocationPlan && order && isSaleOrderConfirmed(order as RowValueMap)) {
      return persistedAllocationPlan;
    }
    return liveAllocationPreview;
  }, [
    persistedAllocationPlan,
    liveAllocationPreview,
    allocationChannel,
    allocationAllowSplit,
    allocationAllowBackorder,
    order,
  ]);

  const deadlineEscalation = useMemo(() => {
    if (!order) return null;
    const toMs = (raw: unknown): number | null => {
      const date = formatTimestampLike(raw);
      return date ? date.getTime() : null;
    };
    return parseOrderDeadlineEscalation({
      id: orderId,
      organizationId: String(organizationId),
      companyId: String(operatingCompanyId),
      reference: String(order.reference ?? order.name ?? `#${orderId}`),
      state: typeof order.state === 'string' ? order.state : undefined,
      ownerId: order.activityUserId != null
        ? String(order.activityUserId)
        : order.userId != null
          ? String(order.userId)
          : undefined,
      commitmentDateMs: toMs(order.commitmentDate ?? order.commitment_date),
      validityDateMs: toMs(order.validityDate ?? order.validity_date),
      activityDateDeadlineMs: toMs(order.activityDateDeadline ?? order.activity_date_deadline),
      metadata: typeof order.metadata === 'string' ? order.metadata : null,
    });
  }, [order, orderId, organizationId, operatingCompanyId]);

  // Previous / next follow the list the record was opened from, else newest first.
  const scopedOrders = useMemo(() => {
    const rows = orders as unknown as OrderRow[];
    if (operatingCompanyId <= 0n) return rows;
    const filtered = rows.filter((row) => {
      const cid = row.companyId ?? row.company_id;
      return cid == null || String(cid) === String(operatingCompanyId);
    });
    return filtered.some((row) => String(row.id) === orderId) ? filtered : rows;
  }, [orders, operatingCompanyId, orderId]);
  const navigation = useRecordNavigation<OrderRow>({
    rows: scopedOrders,
    currentId: orderId,
    basePath: '/sales/orders',
    returnHref: ordersReturnHref === ordersHref ? undefined : ordersReturnHref,
    labelOf: (row) => saleOrderPrimaryLabel(row as never) || String(row.id),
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

  const report = useCallback((error: unknown, title: string) => {
    showWorkflowToast({
      kind: 'error',
      title,
      description: error instanceof Error ? error.message : String(error),
    });
  }, []);

  const headerActions = useMemo(
    (): WorkflowAction[] => [
      ...saleOrderWorkflow.actions.filter((action) => action.id !== 'sales.order.create-invoice'),
      saleOrderWorkflow.acceptQuotation,
      saleOrderWorkflow.createInvoice,
      saleOrderWorkflow.update,
      saleOrderWorkflow.lock,
      saleOrderWorkflow.unlock,
      saleOrderWorkflow.totals,
      saleOrderWorkflow.cancel,
    ],
    [saleOrderWorkflow],
  );

  const runWorkflowAction = useCallback(
    async (action: WorkflowAction, record: RowValueMap) => {
      setTransitionError(undefined);
      switch (action.id) {
        case 'sales.order.create-invoice':
          setDialog('invoice');
          return;
        case 'sales.order.update':
          setDialog('edit');
          return;
        case 'sales.order.accept-quotation': {
          const values = await askForm({
            title: action.label,
            fields: [
              {
                id: 'signedBy',
                name: 'signedBy',
                label: t('sales.actions.acceptQuotationPrompt', { defaultValue: 'Accepted by (name)' }),
                type: 'text',
                required: true,
              },
            ],
          });
          const signedBy = typeof values?.signedBy === 'string' ? values.signedBy.trim() : '';
          if (!signedBy) return;
          // The workflow surface reports a typed failure.
          await saleOrderWorkflow.acceptQuotation.execute({ orderId, signedBy }).catch(() => undefined);
          return;
        }
      }
      if (action.kind === 'destructive' || action.kind === 'confirm' || action.id === 'sales.order.confirm') {
        setPendingConfirm(action);
        return;
      }
      await action.execute(action.prepare?.(record)).catch(() => undefined);
    },
    [askForm, orderId, saleOrderWorkflow, t],
  );

  if (ordersQuery.isError) {
    return <div role="alert" className="space-y-3 p-4"><p>{t('sales.workspace.orderReadFailed', { defaultValue: 'The order could not be loaded. Refresh to try again.' })}</p><Button variant="outline" onClick={() => void ordersQuery.refetch()}>{t('common.retry', { defaultValue: 'Retry' })}</Button></div>;
  }

  if (!order) {
    if (ordersLoading) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="sale-order-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="sale-order-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('sales.order.notFound', { defaultValue: 'Order not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('sales.order.notFoundHint', {
              defaultValue: 'It may have been deleted, or belong to another organization.',
            })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={ordersReturnHref} />} nativeButton={false}>
            {t('sales.order.backToOrders', { defaultValue: 'Back to orders' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const record = order as RowValueMap;
  const label = saleOrderPrimaryLabel(order as never) || String(order.reference ?? `#${orderId}`);
  const partnerId = order.partnerId ?? order.partner_id;
  const customer =
    String(order.partnerName ?? order.partner_name ?? '').trim() ||
    (partnerId != null ? (partnerLabelById.get(String(partnerId)) ?? '') : '');
  const status = saleOrderStatusBar(order, t);
  const editable = isSaleOrderEditable(record) && linesQuery.isSuccess;
  const rate = parseCommissionRatePercent(order);
  const createReturnLabel = t('sales.order.createReturn', { defaultValue: 'Create return' });
  const createReturn = async () => {
    const values = await askForm({
      title: createReturnLabel,
      description: t('sales.order.createReturnHint', {
        defaultValue: 'Enter the quantity to return per delivered line; leave a line blank to keep it.',
      }),
      fields: [
        ...returnableLines(lines).map((line) => ({
          id: returnQtyFieldId(line),
          name: returnQtyFieldId(line),
          label: t('sales.order.createReturnLine', {
            defaultValue: '{{name}} (delivered {{qty}})',
            name: String(line.name ?? line.id),
            qty: String(line.qtyDelivered ?? line.qty_delivered ?? 0),
          }),
          type: 'number' as const,
          min: 0,
        })),
        {
          id: 'reason',
          name: 'reason',
          label: t('sales.order.createReturnReason', { defaultValue: 'Reason (optional)' }),
          type: 'text' as const,
        },
      ],
    });
    if (!values) return;
    const params = buildReturnParams(order, lines, values);
    if (!params) {
      showWorkflowToast({
        kind: 'error',
        title: t('sales.order.createReturnFailed', { defaultValue: 'Create return failed' }),
        description: t('sales.order.createReturnInvalid', {
          defaultValue: 'Enter a quantity above 0 for at least one line, no more than what was delivered.',
        }),
      });
      return;
    }
    // The workflow surface reports a typed failure.
    await returnWorkflow.create.execute({ saleOrderId: orderId, params }).catch(() => undefined);
  };

  const moreActions: Array<{ id: string; label: string; show: boolean; run: () => Promise<void> | void }> = [
    {
      id: 'view-deliveries',
      label: t('sales.actions.viewDeliveries'),
      show: isSaleOrderConfirmed(record),
      run: () => router.push(buildModuleTabHref('sales', 'fulfillment', { saleId: orderId })),
    },
    {
      id: 'create-return',
      label: createReturnLabel,
      show: canCreateReturn(order, lines),
      run: createReturn,
    },
    {
      id: 'apply-promotion',
      label: t('sales.actions.applyPromotion', { defaultValue: 'Apply promotion' }),
      show: editable,
      run: async () => {
        const values = await askForm({
          title: t('sales.actions.applyPromotion', { defaultValue: 'Apply promotion' }),
          fields: [
            {
              id: 'code',
              name: 'code',
              label: t('sales.actions.applyPromotionPrompt', { defaultValue: 'Promotion code' }),
              type: 'text',
              required: true,
            },
          ],
        });
        const code = typeof values?.code === 'string' ? values.code.trim() : '';
        if (!code) return;
        await applySalePromotion.mutateAsync({ orderId: order.id as string | number | bigint, promotionCode: code });
      },
    },
    {
      id: 'apply-options',
      label: t('sales.actions.applyOptions', { defaultValue: 'Apply CPQ options' }),
      show: editable,
      run: async () => {
        await applySaleOrderOptions.mutateAsync(order.id as string | number | bigint);
      },
    },
    {
      id: 'apply-omnichannel',
      label: t('sales.actions.applyOmnichannel', { defaultValue: 'Apply omnichannel allocation' }),
      show: true,
      run: async () => {
        const values = await askForm({
          title: t('sales.actions.applyOmnichannel', { defaultValue: 'Apply omnichannel allocation' }),
          fields: [
            {
              id: 'channel',
              name: 'channel',
              label: t('sales.actions.omnichannelChannelPrompt', {
                defaultValue: 'Channel (optional, e.g. web, store)',
              }),
              type: 'text',
            },
            {
              id: 'route',
              name: 'route',
              label: t('sales.actions.omnichannelRoutePrompt', { defaultValue: 'Preferred route id (optional)' }),
              type: 'number',
              min: 1,
            },
          ],
        });
        if (!values) return;
        const channel = typeof values.channel === 'string' && values.channel.trim() ? values.channel.trim() : undefined;
        const route = values.route === '' || values.route == null ? undefined : BigInt(String(values.route));
        await applyOmnichannelAllocation.mutateAsync({
          orderId: order.id as string | number | bigint,
          params: { preferredRouteId: route, channel, metadata: undefined },
        });
      },
    },
    {
      id: 'accrue-commission',
      label: t('sales.actions.accrueCommission', { defaultValue: 'Accrue commission' }),
      show: isSaleOrderConfirmed(record) && rate > 0,
      run: async () => {
        await accrueSaleCommission.mutateAsync({
          orderId: order.id as string | number | bigint,
          ratePercent: rate,
        });
      },
    },
    {
      id: 'download-pdf',
      label: t('sales.actions.downloadPdf', { defaultValue: 'Download PDF' }),
      show: true,
      run: async () => {
        await downloadDocumentPdf('sale-order', Number(orderId));
      },
    },
    {
      id: 'archive-pdf-dms',
      label: t('sales.actions.archivePdfToDocuments', { defaultValue: 'Archive PDF to Documents' }),
      show: true,
      run: async () => {
        await archiveRenderedPdfAsDocument({
          kind: 'sale-order',
          recordId: Number(orderId),
          saveGenerated: documentUploads.submitGenerated,
          name: String(order.name ?? `Sale order ${orderId}`),
        });
      },
    },
    {
      id: 'export-commercial-packet',
      label: t('sales.actions.exportCommercialPacket', { defaultValue: 'Export commercial packet' }),
      show: true,
      run: () => downloadCommercialPacket(order, lines),
    },
  ].filter((action) => action.show);

  const { handoffs } = relatedRecords;
  const hasFlow = relatedRecords.edges.length > 0;
  const summary = saleOrderFlowSummary(relatedRecords, currenciesQuery.isSuccess ? currenciesQuery.data : [], locale);
  const deliveryLabel = {
    backorder: summary.deliveryCount === 1 ? t('sales.relatedRecords.pendingBackorder') : t('sales.relatedRecords.pendingBackorders'),
    pending: summary.deliveryCount === 1 ? t('sales.relatedRecords.deliveryPending') : t('sales.relatedRecords.deliveriesPending'),
    delivered: t('sales.relatedRecords.delivered'),
    delivery: t('sales.order.deliveries', { defaultValue: 'Deliveries' }),
  }[summary.deliveryKind];
  const invoiceLabel = summary.outstanding ? t('sales.relatedRecords.outstanding')
    : summary.paid ? (summary.invoiceCount === 1 ? t('sales.relatedRecords.paidInvoice') : t('sales.relatedRecords.paidInvoices'))
    : t('sales.order.invoices', { defaultValue: 'Invoices' });

  const linesReady = linesQuery.isSuccess && !linesQuery.isError;
  const linesUnavailable = t('sales.workspace.linesReadFailed', { defaultValue: 'Order lines are unavailable. Wait for loading to finish or refresh to try again.' });
  const step = saleOrderNextStep(record, lines, linesReady);
  const recommendedActionId = nextStepActionIds[step];
  const recordActions = headerActions.map((action) => ({ ...action, blockedReason: (row: RowValueMap) => {
    if (['sales.order.confirm', 'sales.order.send-quotation'].includes(action.id) && linesReady && lines.length === 0) return t('sales.workspace.productsRequired', { defaultValue: 'Add at least one product before continuing.' });
    if (isSaleOrderLocked(row) && ['sales.order.confirm', 'sales.order.send-quotation', 'sales.order.accept-quotation'].includes(action.id)) return t('sales.workspace.unlockRequired', { defaultValue: 'Unlock this order before continuing.' });
    return action.blockedReason?.(row);
  } }));
  const recommendedAction = linesReady || step === 'locked' ? presentableActions(recordActions, record).find((action) => action.id === recommendedActionId) : undefined;
  const blockedReason = recommendedAction?.blockedReason?.(record);
  const continueStep = recommendedAction
    ? () => void runWorkflowAction(recommendedAction, record)
    : step === 'add-products' ? () => setActiveTab('lines')
    : step === 'approval' ? () => router.push(approvalInboxHref('sale_order', orderId))
    : step === 'delivery' ? () => selectRelatedRecord(summary.deliveryId)
    : step === 'review' ? () => selectRelatedRecord(null)
    : undefined;
  const destinationMissing = canReadLocations && locationsQuery.isSuccess && !locationsQuery.isError &&
    locationsQuery.fetchStatus === 'idle' && String(order.companyId) === String(operatingCompanyId) &&
    order.isDropship === false && recordActions.some((action) => action.id === 'sales.order.confirm' && action.canPresent(record)) &&
    companyCustomerDestination(locationsQuery.data, orgId, operatingCompanyId) === 'not-listed';
  const destinationSetup = destinationMissing ? (
    <div className="mt-3 space-y-2" data-testid="sale-order-destination-setup">
      <p className="text-sm text-muted-foreground">{t(canSetUpDestination
        ? 'sales.workspace.deliveryDestination.setup'
        : 'sales.workspace.deliveryDestination.ask')}</p>
      {canSetUpDestination && <div className="flex flex-wrap gap-2">
        <Link
          href={`${buildModuleTabHref('warehouse', 'locations')}&companyId=${operatingCompanyId}`}
          target="_blank"
          rel="noopener noreferrer"
          className={buttonVariants({ size: 'sm', variant: 'outline' })}
        >
          {t('sales.workspace.deliveryDestination.openLocations')}
        </Link>
        <Button size="sm" variant="ghost" onClick={() => void locationsQuery.refetch()}>
          {t('sales.workspace.deliveryDestination.refresh')}
        </Button>
      </div>}
    </div>
  ) : undefined;
  const nextAction = <SaleOrderNextAction step={step} actionLabel={recommendedAction?.label}
    setup={destinationSetup} blockedReason={blockedReason} error={transitionError} pending={saleOrderWorkflow.isPending} onContinue={continueStep} />;
  const lineGrid = !linesReady ? <p role="status" className="text-sm text-muted-foreground">{linesUnavailable}</p> : (
    <SaleOrderLineGrid
      lines={lines}
      products={gridProducts}
      editable={editable}
      renderLinePreview={ordersQuery.isSuccess && currenciesQuery.isSuccess &&
        canPreviewLine(permissionsReady, checkPermission)
        ? (lineId, edit) => saleOrderLinePreview(t, {
            organizationId: orgId,
            companyId: operatingCompanyId,
            orders,
            lines,
            currencies: currenciesQuery.data ?? [],
            lineId,
            edit,
            locale,
            inline: true,
          })
        : undefined}
      onUpdateLine={async (lineId, patch) => {
        const params = toUpdateSaleOrderLineParams(patch as Record<string, unknown>);
        if (!params) throw new Error('Enter a valid quantity, price or discount.');
        await lineWorkflow.update.execute({ lineId, params });
      }}
      onCreateLine={async (line) => {
        const params = toCreateSaleOrderLineParams({
          productId: line.productId,
          uomId: line.uomId,
          quantity: line.quantity,
          priceUnit: line.priceUnit,
          discount: line.discount,
        });
        if (!params) throw new Error('Choose a product and a quantity above zero.');
        await lineWorkflow.create.execute({ orderId, params });
      }}
      onDeleteLine={async (lineId) => {
        await lineWorkflow.remove.execute(lineId);
      }}
    />
  );
  const handoffQueries = [stockPickingsQuery, accountMovesQuery, accountPaymentsQuery, returnOrdersQuery];
  const handoffLinks = handoffQueries.some((query) => !query.isSuccess || query.isError)
    ? <p role="status" className="text-sm text-muted-foreground">{t('sales.workspace.handoffsUnavailable', { defaultValue: 'Linked records are unavailable. Wait for loading to finish or refresh to try again.' })}</p>
    : <div data-testid="sale-order-handoffs"><OrderHandoffLinks testIdPrefix="sale-order-handoff" handoffs={handoffs} /></div>;
  const currencyId = order.currencyId ?? order.currency_id;
  const currency = currenciesQuery.data?.find((row) => String(row.id) === String(currencyId));
  const code = currenciesQuery.isSuccess && typeof currency?.code === 'string' ? currency.code : undefined;
  const money = (raw: unknown, amountCurrencyId: unknown = currencyId): string => {
    const currency = currenciesQuery.data?.find((row) => String(row.id) === String(amountCurrencyId));
    const code = currenciesQuery.isSuccess && typeof currency?.code === 'string' ? currency.code : undefined;
    if (raw == null || raw === '' || !Number.isFinite(Number(raw)) || !code) return t('sales.workspace.amountUnavailable', { defaultValue: 'Unavailable' });
    try { return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(Number(raw)); }
    catch { return t('sales.workspace.amountUnavailable', { defaultValue: 'Unavailable' }); }
  };
  const lineState = moduleQueryState(linesQuery);
  const deliveryState = moduleQueryState(stockPickingsQuery);
  const invoiceState = moduleQueryState(accountMovesQuery);
  const [orderWithSummary] = withAvailableOrderCashSummary([record], {
    lines: lineState.status === 'ready' ? lines : undefined,
    moves: invoiceState.status === 'ready' ? accountMoves as unknown as RowValueMap[] : undefined,
    pickings: deliveryState.status === 'ready' ? stockPickings as unknown as RowValueMap[] : undefined,
  });
  const detailConfig = saleOrderDetailWithPartners(t, partnerLabelById);
  const workspaceDetailConfig = {
    ...detailConfig,
    sections: detailConfig.sections.map((section) => ({
      ...section,
      fields: section.fields.map((field) => field.type === 'currency'
        ? { ...field, render: (_value: unknown, row: OrderRow) => money(row[field.key]) }
        : field),
    })),
  };
  const totals = [
    { label: t('sales.workspace.subtotal', { defaultValue: 'Subtotal' }), value: money(order.amountUntaxed ?? order.amount_untaxed) },
    { label: t('sales.workspace.tax', { defaultValue: 'Tax' }), value: money(order.amountTax ?? order.amount_tax) },
    { label: t('sales.workspace.total', { defaultValue: 'Total' }), value: money(order.amountTotal ?? order.amount_total) },
  ];
  const formatOrderDate = (value: unknown) =>
    formatTimestampLike(value)?.toLocaleDateString(locale, { dateStyle: 'medium' }) ?? '—';
  const statusLabel = status.terminal?.label ?? status.steps.find((s) => s.id === status.current)?.label ?? '—';
  const confirmWorkflowAction = recordActions.find((action) => action.id === 'sales.order.confirm');
  const sentRecordPreview = { ...record, state: 'Sent' } as RowValueMap;
  const saleRecordPreview = { ...record, state: 'Sale', invoiceStatus: 'ToInvoice' } as RowValueMap;
  handoffRef.current = {
    label,
    canCreateInvoice: saleOrderWorkflow.createInvoice.canPresent(saleRecordPreview),
    canConfirm: Boolean(confirmWorkflowAction?.canPresent(sentRecordPreview) && confirmWorkflowAction.blockedReason?.(sentRecordPreview) == null),
    canAccept: saleOrderWorkflow.acceptQuotation.canPresent(sentRecordPreview) && saleOrderWorkflow.acceptQuotation.blockedReason?.(sentRecordPreview) == null,
    openDeliveries: () => setActiveTab('handoffs'),
    openInvoice: () => setDialog('invoice'),
    runConfirm: () => {
      if (confirmWorkflowAction) void runWorkflowAction(confirmWorkflowAction, sentRecordPreview);
    },
    runAccept: () => {
      void runWorkflowAction(saleOrderWorkflow.acceptQuotation, sentRecordPreview);
    },
  };

  const railNextStep =
    continueStep && !blockedReason
      ? step === 'add-products'
        ? {
            title: t('sales.workspace.steps.add-products.title', { defaultValue: 'Add products to this quotation' }),
            description: t('sales.workspace.steps.add-products.description', { defaultValue: 'Add at least one product line before sending or confirming.' }),
            actionLabel: t('sales.workspace.steps.add-products.action', { defaultValue: 'Add products' }),
            onAction: continueStep,
          }
        : step === 'send' && recommendedAction
          ? {
              title: t('sales.workspace.steps.send.title', { defaultValue: 'Send quotation' }),
              description: t('sales.workspace.steps.send.description', { defaultValue: 'Review prices and send this draft quotation to the customer.' }),
              actionLabel: recommendedAction.label,
              onAction: continueStep,
            }
          : step === 'accept' && recommendedAction
            ? {
                title: t('sales.workspace.steps.accept.title', { defaultValue: 'Record customer acceptance' }),
                description: t('sales.workspace.steps.accept.description', { defaultValue: 'Record who accepted the quotation before confirming.' }),
                actionLabel: recommendedAction.label,
                onAction: continueStep,
              }
            : step === 'confirm' && recommendedAction
              ? {
                  title: t('sales.workspace.steps.confirm.title', { defaultValue: 'Confirm sales order' }),
                  description: t('sales.workspace.steps.confirm.description', { defaultValue: 'Confirm the order to unlock delivery and invoicing.' }),
                  actionLabel: recommendedAction.label,
                  onAction: continueStep,
                }
              : step === 'approval'
                ? {
                    title: t('sales.workspace.steps.approval.title', { defaultValue: 'Awaiting approval' }),
                    description: t('sales.workspace.steps.approval.description', { defaultValue: 'Review the pending approval request before continuing.' }),
                    actionLabel: t('sales.workspace.steps.approval.action', { defaultValue: 'View approvals' }),
                    onAction: continueStep,
                  }
                : step === 'delivery'
                  ? {
                      title: t('sales.workspace.steps.delivery.title', { defaultValue: 'Complete delivery' }),
                      description: t('sales.workspace.steps.delivery.description', { defaultValue: 'Open linked deliveries before invoicing delivered quantities.' }),
                      actionLabel: t('sales.workspace.steps.delivery.action', { defaultValue: 'View deliveries' }),
                      onAction: continueStep,
                    }
                  : step === 'invoice' && recommendedAction
                    ? {
                        title: t('sales.workspace.steps.invoice.title', { defaultValue: 'Create customer invoice' }),
                        description: t('sales.workspace.steps.invoice.description', { defaultValue: 'Generate an invoice for the confirmed quantities on this order.' }),
                        actionLabel: recommendedAction.label,
                        onAction: continueStep,
                      }
                    : step === 'locked' && recommendedAction
                      ? {
                          title: t('sales.workspace.steps.locked.title', { defaultValue: 'Unlock order' }),
                          description: t('sales.workspace.steps.locked.description', { defaultValue: 'Unlock this order to resume workflow actions.' }),
                          actionLabel: recommendedAction.label,
                          onAction: continueStep,
                        }
                      : null
      : null;

  return (
    <>
      <RelatedProductionJobs source="sale" recordId={String(orderId)} companyId={operatingCompanyId} />
      <RecordPage
        testIdPrefix="sale-order"
        breadcrumbs={[
          { label: t('nav.sales'), href: '/sales' },
          { label: t('sales.salesOrders.title'), href: ordersReturnHref },
          { label },
        ]}
        title={label}
        subtitle={customer || undefined}
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        pager={pager}
        smartButtons={
          <div className="space-y-4">
          <OrderFlowActions
            testIdPrefix="sale-order"
            onViewFlow={hasFlow && activeTab !== 'handoffs' ? () => selectRelatedRecord(null) : undefined}
            buttons={[
              {
                id: 'lines',
                label: t('sales.orderLines.title'),
                count: lines.length,
                icon: <ListOrdered className="h-4 w-4" />,
                onClick: () => setActiveTab('lines'),
              },
              {
                id: 'options',
                label: t('sales.order.optionalProducts', { defaultValue: 'Optional products' }),
                count: optionRows.length,
                icon: <PackagePlus className="h-4 w-4" />,
                onClick: () => setActiveTab('options'),
                hideWhenZero: true,
              },
              {
                id: 'deliveries',
                label: deliveryLabel,
                count: summary.deliveryCount,
                icon: <Truck className="h-4 w-4" />,
                onClick: () => selectRelatedRecord(summary.deliveryId),
                hideWhenZero: true,
              },
              {
                id: 'invoices',
                label: invoiceLabel,
                count: summary.outstanding ?? summary.invoiceCount,
                icon: <FileText className="h-4 w-4" />,
                onClick: () => selectRelatedRecord(summary.invoiceId),
                hideWhenZero: true,
              },
            ]}
          />
          {step === 'review' && hasFlow && !transitionError ? null : nextAction}
          </div>
        }
        actions={
          <>
            <AskAboutRecordButton entityType="sale_order" recordId={orderId} label={label} activeTab={activeTab} />
            <RecordWorkflowActions
              actions={recordActions.filter((action) => action.id !== recommendedAction?.id && (linesReady || !['sales.order.confirm', 'sales.order.send-quotation', 'sales.order.create-invoice', 'sales.order.accept-quotation'].includes(action.id)))}
              record={record}
              onRun={(action, row) => void runWorkflowAction(action, row)}
              pendingActionIds={
                saleOrderWorkflow.isPending ? new Set(headerActions.map((action) => action.id)) : undefined
              }
            />
            {moreActions.length > 0 ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" data-testid="sale-order-more-actions">
                    <MoreHorizontal className="mr-1 h-4 w-4" />
                    {t('sales.order.moreActions', { defaultValue: 'More' })}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {moreActions.map((action, index) => (
                    <div key={action.id}>
                      {index === moreActions.length - 3 && index > 0 ? <DropdownMenuSeparator /> : null}
                      <DropdownMenuItem
                        data-testid={`sale-order-action-${action.id}`}
                        onSelect={() => {
                          void Promise.resolve(action.run()).catch((error: unknown) => report(error, action.label));
                        }}
                      >
                        {action.label}
                      </DropdownMenuItem>
                    </div>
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
                testId="sale-order-rail-next-step"
                title={railNextStep.title}
                description={railNextStep.description}
                actionLabel={railNextStep.actionLabel}
                onAction={railNextStep.onAction}
                disabled={saleOrderWorkflow.isPending}
              />
            ) : null}
            <section
              className={workspaceStyles.surface}
              aria-label={t('sales.order.summary', { defaultValue: 'Order summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('sales.order.summary', { defaultValue: 'Order summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('sales.salesOrders.columns.partnerName', { defaultValue: 'Customer' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{customer || '—'}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('sales.salesOrders.columns.dateOrder', { defaultValue: 'Order date' })}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatOrderDate(order.dateOrder ?? order.date_order)}
                  </dd>
                </div>
                {(order.validityDate ?? order.validity_date ?? order.commitmentDate ?? order.commitment_date) != null ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">
                      {(order.commitmentDate ?? order.commitment_date) != null
                        ? t('sales.salesOrders.columns.commitmentDate', { defaultValue: 'Delivery date' })
                        : t('sales.salesOrders.columns.validityDate', { defaultValue: 'Valid until' })}
                    </dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                      {formatOrderDate(order.commitmentDate ?? order.commitment_date ?? order.validityDate ?? order.validity_date)}
                    </dd>
                  </div>
                ) : null}
                {code ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('common.currency', { defaultValue: 'Currency' })}</dt>
                    <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{code}</dd>
                  </div>
                ) : null}
                {totals.map((item, idx) => (
                  <div key={item.label} className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{item.label}</dt>
                    <dd
                      className={`min-w-0 truncate text-right tabular-nums text-foreground ${
                        idx === totals.length - 1 ? 'font-semibold' : 'font-medium'
                      }`}
                    >
                      {item.value}
                    </dd>
                  </div>
                ))}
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
                  <span className="truncate text-muted-foreground">{t('sales.orderLines.title')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{lines.length}</span>
                </button>
                {optionRows.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('options')}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('sales.order.optionalProducts', { defaultValue: 'Optional products' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-foreground">{optionRows.length}</span>
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => setActiveTab('handoffs')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('sales.order.deliveries', { defaultValue: 'Deliveries' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{handoffs.pickings.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('handoffs')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('sales.order.invoices', { defaultValue: 'Invoices' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{handoffs.invoices.length}</span>
                </button>
                {(handoffs.returns?.length ?? 0) > 0 ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('handoffs')}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('sales.returnOrders.title', { defaultValue: 'Returns' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-foreground">{handoffs.returns?.length ?? 0}</span>
                  </button>
                ) : null}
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
              <SaleOrderWorkspace nextAction={null} totals={totals} lines={lineGrid} handoffs={handoffLinks}
                details={<div className="space-y-4">
                  <OrderSummaryNotices lines={lineState} transfers={deliveryState} invoices={invoiceState} />
                  {(!isSaleOrderConfirmed(record) || persistedAllocationPlan != null) ? (
                    <AllocationPreviewPanel
                      plan={activeAllocationPlan}
                      channel={allocationChannel}
                      allowSplit={allocationAllowSplit}
                      allowBackorder={allocationAllowBackorder}
                      editable={editable}
                      pending={applyOmnichannelAllocation.isPending}
                      error={allocationError}
                      onChannelChange={setAllocationChannel}
                      onAllowSplitChange={setAllocationAllowSplit}
                      onAllowBackorderChange={setAllocationAllowBackorder}
                      onReserveAllocation={() => {
                        setAllocationError(null);
                        const requestId = buildAllocationRequestId(
                          orderId,
                          allocationChannel,
                          undefined,
                          allocationAllowSplit,
                          allocationAllowBackorder,
                        );
                        void applyOmnichannelAllocation
                          .mutateAsync({
                            orderId: order.id as string | number | bigint,
                            params: {
                              preferredRouteId: undefined,
                              channel: allocationChannel,
                              metadata: buildOmnichannelAllocationMetadata({
                                requestId,
                                action: 'allocate',
                                allowSplit: allocationAllowSplit,
                                allowBackorder: allocationAllowBackorder,
                              }),
                            },
                          })
                          .catch((err: unknown) => {
                            setAllocationError(err instanceof Error ? err.message : String(err));
                          });
                      }}
                      onReleaseReservation={() => {
                        setAllocationError(null);
                        void applyOmnichannelAllocation
                          .mutateAsync({
                            orderId: order.id as string | number | bigint,
                            params: {
                              preferredRouteId: undefined,
                              channel: allocationChannel,
                              metadata: buildOmnichannelAllocationMetadata({
                                requestId: activeAllocationPlan.requestId,
                                action: 'cancel',
                                allowSplit: allocationAllowSplit,
                                allowBackorder: allocationAllowBackorder,
                              }),
                            },
                          })
                          .catch((err: unknown) => {
                            setAllocationError(err instanceof Error ? err.message : String(err));
                          });
                      }}
                    />
                  ) : null}
                  {deadlineEscalation ? (
                    <OrderDeadlineEscalationCard escalation={deadlineEscalation} />
                  ) : null}
                  <EntityDetail config={workspaceDetailConfig} data={orderWithSummary ?? order} />
                </div>} />
            ),
          },
          {
            id: 'lines',
            label: t('sales.orderLines.title'),
            content: (
              <div className="space-y-3">
                {searchParams.get('created') === '1' && <p role="status" className="text-sm text-muted-foreground">{t('sales.workspace.savedAddProducts', { defaultValue: 'Draft quotation saved. Add products below to continue.' })}</p>}
                {lineGrid}
              </div>
            ),
          },
          {
            id: 'options',
            label: t('sales.order.optionalProducts', { defaultValue: 'Optional products' }),
            content: (
              <ReadOnlyRows
                id="sale-order-options"
                testId="sale-order-options"
                isLoading={orderOptionsQuery.isLoading}
                error={orderOptionsQuery.error}
                rows={optionRows}
                emptyMessage={t('sales.order.optionalProductsEmpty', {
                  defaultValue: 'No optional products offered on this order.',
                })}
                columns={[
                  { key: 'product', label: t('sales.order.options.product', { defaultValue: 'Product' }), width: 'min-w-40' },
                  { key: 'description', label: t('sales.order.options.description', { defaultValue: 'Description' }), width: 'min-w-48' },
                  { key: 'quantity', label: t('sales.order.options.quantity', { defaultValue: 'Quantity' }), type: 'number', align: 'right' },
                  { key: 'priceUnit', label: t('sales.order.options.priceUnit', { defaultValue: 'Unit price' }), type: 'number', align: 'right' },
                  { key: 'discount', label: t('sales.order.options.discount', { defaultValue: 'Discount %' }), type: 'number', align: 'right' },
                  { key: 'subtotal', label: t('sales.order.options.subtotal', { defaultValue: 'Subtotal' }), type: 'number', align: 'right' },
                  { key: 'isPresent', label: t('sales.order.options.added', { defaultValue: 'Added to order' }), type: 'boolean' },
                ]}
              />
            ),
          },
          {
            id: 'handoffs',
            fullWidth: true,
            label: t('sales.relatedRecords.title', { defaultValue: 'Related records' }),
            content: hasFlow || searchParams.has('relatedRecord') ? (
              <SaleOrderRelatedRecords
                graph={relatedRecords}
                selectedId={searchParams.get('relatedRecord')}
                onSelect={selectRelatedRecord}
                formatBalance={money}
                status={handoffQueries.some((query) => query.isPending) ? 'loading'
                  : relatedRecords.incompleteInvoices || handoffQueries.some((query) => query.isError) ? 'partial' : 'ready'}
              />
            ) : handoffLinks,
          },
          {
            id: 'discussion',
            label: t('sales.order.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="grid gap-(--group-gap) lg:grid-cols-2" data-testid="sale-order-discussion">
                <RecordChatter
                  organizationId={organizationId}
                  resModel="sale_order"
                  resId={BigInt(orderId)}
                  recordTitle={label}
                />
                <RecordDocumentAttachments
                  organizationId={orgId}
                  resModel="sale_order"
                  resId={BigInt(orderId)}
                  title={t('sales.order.attachments', { defaultValue: 'Attachments' })}
                />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="sale_order" recordId={orderId} />,
          },
        ]}
      />

      {dialog === 'invoice' ? (
        <CreateInvoiceFromOrderDialog
          order={order}
          organizationId={organizationId}
          workflow={saleOrderWorkflow}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === 'edit' ? (
        <EditSaleOrderDialog
          order={order}
          organizationId={organizationId}
          operatingCompanyId={operatingCompanyId}
          workflow={saleOrderWorkflow}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {formDialog}

      <AlertDialog open={pendingConfirm != null} onOpenChange={(open) => !open && setPendingConfirm(null)}>
        <AlertDialogContent
          className={pendingConfirm?.id === 'sales.order.confirm' ? 'max-w-2xl' : undefined}
          data-testid="sale-order-action-confirm"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>{pendingConfirm?.label}</AlertDialogTitle>
            <AlertDialogDescription>{pendingConfirm?.id === 'sales.order.confirm'
              ? t('sales.workspace.confirmHelp', { defaultValue: 'Confirming checks stock availability and credit rules, and may request approval. Review the products, prices and delivery details before continuing.' })
              : t('erpWorkflow.confirm.description')}</AlertDialogDescription>
          </AlertDialogHeader>
          {pendingConfirm?.id === 'sales.order.confirm' ? (
            <AllocationPreviewPanel
              plan={activeAllocationPlan}
              channel={allocationChannel}
              allowSplit={allocationAllowSplit}
              allowBackorder={allocationAllowBackorder}
              editable={false}
              compact
            />
          ) : null}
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
