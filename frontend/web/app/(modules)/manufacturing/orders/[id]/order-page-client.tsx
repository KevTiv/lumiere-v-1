'use client';

import { RelatedProductionJobs } from '../../../../../components/related-production-jobs';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { RecordHeaderActions } from '../../../../../components/record-header-actions';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ClipboardList } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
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
  RecordPage,
  SmartButtons,
  StatusBar,
  buildModuleTabHref,
  useFormDialog,
  usePermission,
  manufacturingOrdersTableConfig,
  workordersTableConfig,
} from '@lumiere/ui';
import type { EntityAction, EntityTableConfig } from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import { useConfirmDialog } from '@lumiere/ui/hooks/use-confirm-dialog';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import {
  useCancelManufacturingOrder,
  useConfirmManufacturingOrder,
  useConsumeMoMaterials,
  useFinishManufacturingOrder,
  useManufacturingMutations,
  useMrpProductions,
  useMrpWorkcenters,
  useMrpWorkorders,
  useProduceManufacturingOrder,
  useQualityChecks,
  useStartManufacturingOrder,
  type MrpProduction,
  type MrpWorkcenter,
  type MrpWorkorder,
} from '@lumiere/query-hooks/hooks/manufacturing';
import { useFinishWorkorder, useStartWorkorder } from '@lumiere/query-hooks/hooks/manufacturing-workorder-execution';
import { useProducts } from '@lumiere/query-hooks/hooks/inventory';
import { useIotDevices } from '@lumiere/query-hooks/hooks/iot';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import type { Product } from '@lumiere/stdb/types';
import { productRowsToSelectOptions } from '@/lib/form-lookup';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { recordListRoute } from '@/lib/record-list-route';
import { useManufacturingModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { processingReturnHref } from '../../../farm-batches/farm-processing-navigation';
import { ManufacturingRowDialog } from '../../manufacturing-row-dialog';
import { ManufacturingActionResult } from '../../manufacturing-action-result';
import { ManufacturingCostReadback } from '../../manufacturing-cost-readback';
import { ManufacturingStockMoveReadback } from '../../manufacturing-stock-move-readback';
import { ManufacturingTrackingPanel } from '../../manufacturing-tracking-panel';
import { resolvedManufacturingResultLinks, type ManufacturingResultLink } from '@/lib/manufacturing-result-links';
import {
  canCancelOrder,
  canConfirmOrder,
  canConsumeMaterials,
  canFinishOrder,
  canFinishWorkorder,
  canProduceOrder,
  canStartOrder,
  canStartWorkorder,
  parseProduceQty,
  remainingQty,
} from '../../manufacturing-order-actions';
import { manufacturingOrderStatusBar, producedPercent, workordersOfOrder } from '../../manufacturing-order';

interface ManufacturingOrderPageClientProps {
  orderId: string;
  initialProductions?: MrpProduction[];
  initialWorkorders?: MrpWorkorder[];
  initialWorkcenters?: MrpWorkcenter[];
  initialProducts?: Product[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'materials', 'workorders', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function ManufacturingOrderPageClient(props: ManufacturingOrderPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <ManufacturingOrderPageLoaded {...props} organizationId={props.organizationId} />;
}

function ManufacturingOrderPageLoaded({
  orderId,
  initialProductions,
  initialWorkorders,
  initialWorkcenters,
  initialProducts,
  organizationId,
}: ManufacturingOrderPageClientProps & { organizationId: number }) {
  useManufacturingModuleSubscription();
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { orgId } = orgBigInts(organizationId);
  const { activeCompanyReady } = useErpSession();
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;

  const productionsRead = moduleCollection(useMrpProductions(orgId, initialProductions));
  const farmOrigin = processingReturnHref(searchParams, organizationId, operatingCompanyId);
  const canReadFarm = usePermission('farm_batch', 'read').allowed;
  const canWriteOrder = usePermission('mrp_production', 'write').allowed;
  const canWriteWorkorders = usePermission('mrp_workorder', 'write').allowed;
  const companyProductions = useMemo(() =>
    productionsRead.rows.filter((row) =>
      parseStrictU64(row.companyId) === operatingCompanyId &&
      parseStrictU64(row.organizationId) === orgId,
    ),
    [productionsRead.rows, operatingCompanyId, orgId],
  );
  const production = companyProductions.find((row) => String(row.id) === orderId);
  const { data: workorders = [] } = useMrpWorkorders(orgId, initialWorkorders);
  const { data: workcenters = [] } = useMrpWorkcenters(orgId, initialWorkcenters);
  const iotDevicesQuery = useIotDevices(orgId);
  const { data: qualityChecks = [] } = useQualityChecks(orgId);
  const { rows: products } = moduleCollection(useProducts(orgId, initialProducts));
  const mutations = useManufacturingMutations(orgId, operatingCompanyId);
  const confirmMo = useConfirmManufacturingOrder(orgId, operatingCompanyId);
  const startMo = useStartManufacturingOrder(orgId, operatingCompanyId);
  const consumeMaterials = useConsumeMoMaterials(orgId, operatingCompanyId);
  const produceMo = useProduceManufacturingOrder(orgId, operatingCompanyId);
  const finishMo = useFinishManufacturingOrder(orgId, operatingCompanyId);
  const cancelMo = useCancelManufacturingOrder(orgId, operatingCompanyId);
  const startWorkorder = useStartWorkorder(orgId, operatingCompanyId);
  const finishWorkorder = useFinishWorkorder(orgId, operatingCompanyId);
  const { confirm: confirmAction, dialog: confirmDialog } = useConfirmDialog();
  const { askForm, formDialog } = useFormDialog();

  const [actionsOpen, setActionsOpen] = useState(false);
  const [resultLinks, setResultLinks] = useState<ManufacturingResultLink[]>([]);
  useEffect(() => {
    setResultLinks([]);
    setActionsOpen(false);
  }, [orgId, operatingCompanyId, orderId]);

  const order = useMemo((): Row | undefined => {
    if (!production) return undefined;
    const product = (products as unknown as Row[]).find((candidate) => String(candidate.id) === String(production.productId));
    return {
      ...production,
      name: String((production as unknown as Row).name ?? `MO-${orderId.slice(-6)}`),
      productName: String(product?.name ?? production.productId ?? '—'),
    };
  }, [production, products, orderId]);
  const ownWorkorders = useMemo(() => workordersOfOrder(workorders as unknown as Row[], orderId), [workorders, orderId]);
  const productOptions = useMemo(() => productRowsToSelectOptions(products as unknown as Row[]), [products]);

  const ordersFallbackHref = buildModuleTabHref('manufacturing', 'orders');
  const ordersReturnHref = recordListRoute(searchParams.get('returnTo'), ordersFallbackHref);
  const navigation = useRecordNavigation<Row>({
    rows: companyProductions as unknown as Row[],
    currentId: orderId,
    basePath: '/manufacturing/orders',
    returnHref: ordersReturnHref === ordersFallbackHref ? undefined : ordersReturnHref,
    labelOf: (row) => String(row.name || row.id),
  });

  const requestedTab = searchParams.get('tab');
  const activeTab: TabId = (TAB_IDS as readonly string[]).includes(requestedTab ?? '')
    ? (requestedTab as TabId)
    : 'overview';
  const setActiveTab = useCallback(
    (tab: string) => {
      const next = new URLSearchParams(searchParams.toString());
      if (tab === 'overview') next.delete('tab');
      else next.set('tab', tab);
      const query = next.toString();
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    },
    [pathname, router, searchParams],
  );

  if (!order || !production || (searchParams.has('farmBatch') && !farmOrigin)) {
    if (productionsRead.state.status === 'denied' || productionsRead.state.status === 'error') {
      return <ModuleDataNotice state={productionsRead.state} />;
    }
    if (productionsRead.state.status === 'loading' || activeCompanyReady === false) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="manufacturing-order-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="manufacturing-order-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('manufacturing.page.notFound', { defaultValue: 'Manufacturing order not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('manufacturing.page.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another company.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" size="sm" render={<Link href={ordersReturnHref} />} nativeButton={false}>
            {t('manufacturing.page.backToOrders', { defaultValue: 'Back to manufacturing orders' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(orderId);
  const label = String(order.name || '').trim() || `#${orderId}`;
  const status = manufacturingOrderStatusBar(order, t);
  const statusLabel = status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? '—';
  const percent = producedPercent(order);
  const plannedQtyRaw = order.productQty ?? order.product_qty;
  const plannedQty =
    plannedQtyRaw != null && plannedQtyRaw !== '' && Number.isFinite(Number(plannedQtyRaw))
      ? Number(plannedQtyRaw)
      : null;
  const producedQtyRaw = order.qtyProduced ?? order.qty_produced;
  const producedQty =
    producedQtyRaw != null && producedQtyRaw !== '' && Number.isFinite(Number(producedQtyRaw))
      ? Number(producedQtyRaw)
      : 0;
  const remaining = remainingQty(order);
  const scheduledDate = formatTimestampLike(
    order.dateStart ?? order.date_start ?? order.datePlannedStart ?? order.date_planned_start,
  )?.toLocaleDateString();
  const deadlineDate = formatTimestampLike(order.dateDeadline ?? order.date_deadline)?.toLocaleDateString();
  const originText = String(order.origin ?? '').trim();
  const table = manufacturingOrdersTableConfig(t);
  const columns = table.view.mode === 'table' ? table.view.columns : [];
  const detailConfig = {
    mode: 'detail' as const,
    sections: [{ id: 'order', fields: columns.filter((column) => column.key !== 'name').map(({ width: _width, ...field }) => field) }],
  };
  const iotReferenceStatus = iotDevicesQuery.status === 'success' ? undefined : iotDevicesQuery.status === 'error' ? 'Unavailable' : 'Loading';

  const busy =
    confirmMo.isPending ||
    startMo.isPending ||
    consumeMaterials.isPending ||
    produceMo.isPending ||
    finishMo.isPending ||
    cancelMo.isPending;

  /** Run one lifecycle command; the reducer re-validates, so failures surface as an error toast. */
  const runAction = async (title: string, work: () => Promise<unknown>) => {
    setResultLinks([]);
    try {
      const outcome = await work();
      setResultLinks(resolvedManufacturingResultLinks(outcome));
      showWorkflowToast({ kind: 'success', title: t('manufacturing.page.actionDone', { defaultValue: '{{action}} completed', action: title }) });
    } catch (error) {
      showWorkflowToast({
        kind: 'error',
        title: t('manufacturing.page.actionFailed', { defaultValue: '{{action}} failed', action: title }),
        description: error instanceof Error ? error.message : String(error),
      });
    }
  };
  const confirmThenRun = async (title: string, description: string, work: () => Promise<unknown>) => {
    if (!(await confirmAction({ title, description }))) return;
    await runAction(title, work);
  };

  const confirmLabel = t('manufacturing.page.actions.confirm', { defaultValue: 'Confirm' });
  const startLabel = t('manufacturing.page.actions.start', { defaultValue: 'Start' });
  const consumeLabel = t('manufacturing.page.actions.consume', { defaultValue: 'Consume materials' });
  const produceLabel = t('manufacturing.page.actions.produce', { defaultValue: 'Record output' });
  const finishLabel = t('manufacturing.page.actions.finish', { defaultValue: 'Finish' });
  const cancelLabel = t('manufacturing.page.actions.cancel', { defaultValue: 'Cancel order' });

  const produce = async () => {
    const remaining = remainingQty(order);
    const values = await askForm({
      title: produceLabel,
      description: t('manufacturing.page.actions.produceHint', {
        defaultValue: 'Quantity produced now. {{remaining}} remaining.',
        remaining,
      }),
      fields: [
        {
          id: 'qty',
          name: 'qty',
          label: t('manufacturing.page.actions.produceQty', { defaultValue: 'Quantity produced' }),
          type: 'number',
          required: true,
          defaultValue: remaining,
        },
      ],
    });
    if (!values) return;
    const qty = parseProduceQty(values.qty, order);
    if (qty == null) {
      showWorkflowToast({
        kind: 'error',
        title: t('manufacturing.page.actionFailed', { defaultValue: '{{action}} failed', action: produceLabel }),
        description: t('manufacturing.page.actions.produceInvalid', {
          defaultValue: 'Enter a quantity above 0 and no more than the {{remaining}} remaining.',
          remaining,
        }),
      });
      return;
    }
    await runAction(produceLabel, () => produceMo.mutateAsync({ moId: id, qty }));
  };

  const workorderActions: EntityAction[] = canWriteWorkorders ? [
    {
      id: 'workorder-start',
      label: t('manufacturing.page.workorderActions.start', { defaultValue: 'Start work order' }),
      requiresSelection: true,
      isApplicable: (rows) => rows.length === 1 && canStartWorkorder(rows[0] as Row, order, ownWorkorders),
      onClick: (rows) =>
        runAction(t('manufacturing.page.workorderActions.start', { defaultValue: 'Start work order' }), () =>
          startWorkorder.mutateAsync(BigInt(String((rows[0] as Row).id))),
        ),
    },
    {
      id: 'workorder-finish',
      label: t('manufacturing.page.workorderActions.finish', { defaultValue: 'Finish work order' }),
      requiresSelection: true,
      isApplicable: (rows) => rows.length === 1 && canFinishWorkorder(rows[0] as Row, order),
      onClick: async (rows) => {
        const title = t('manufacturing.page.workorderActions.finish', { defaultValue: 'Finish work order' });
        await confirmThenRun(
          title,
          t('manufacturing.page.workorderActions.finishConfirm', {
            defaultValue: 'Stop the clock and mark this work order done. Open quality checks must already pass.',
          }),
          () => finishWorkorder.mutateAsync(BigInt(String((rows[0] as Row).id))),
        );
      },
    },
  ] : [];
  const workordersBase = workordersTableConfig(t);
  const workordersView = workordersBase.view as EntityTableConfig;
  const workordersConfig = {
    ...workordersBase,
    title: '',
    description: undefined,
    view: { ...workordersView, actions: [...(workordersView.actions ?? []), ...workorderActions] },
  };

  return (
    <>
      <div className="min-w-0 space-y-(--section-gap)">
      <ModuleDataNotice state={productionsRead.state} />
      {canReadFarm && farmOrigin && (
        <Link className="text-sm font-medium text-primary hover:underline" href={farmOrigin} data-testid="manufacturing-back-to-processing">
          {t('farmBatches.backToProcessing', { id: searchParams.get('processingEvent') })}
        </Link>
      )}
      <ManufacturingActionResult links={resultLinks} onDismiss={() => setResultLinks([])} />
      {canWriteOrder && (
        <ManufacturingTrackingPanel
          key={`${orgId}-${operatingCompanyId}-${orderId}`}
          order={order}
          organizationId={orgId}
          companyId={operatingCompanyId}
        />
      )}
      <RelatedProductionJobs source="manufacturing" recordId={String(orderId)} companyId={operatingCompanyId} />
      <RecordPage
        testIdPrefix="manufacturing-order"
        breadcrumbs={[
          { label: t('nav.manufacturing', { defaultValue: 'Manufacturing' }), href: '/manufacturing' },
          { label: t('manufacturing.manufacturingOrders.title'), href: ordersReturnHref },
          { label },
        ]}
        title={label}
        subtitle={[String(order.productName ?? ''), percent != null ? `${percent}% ${t('manufacturing.page.produced', { defaultValue: 'produced' })}` : '']
          .filter(Boolean)
          .join(' · ')}
        badge={
          <Badge variant={status.terminal ? 'destructive' : 'secondary'}>
            {status.terminal?.label ?? status.steps.find((step) => step.id === status.current)?.label ?? ''}
          </Badge>
        }
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        navigation={navigation}
        smartButtons={
          <SmartButtons
            testIdPrefix="manufacturing-order"
            buttons={[
              {
                id: 'workorders',
                label: t('manufacturing.workOrders.title', { defaultValue: 'Work orders' }),
                count: ownWorkorders.length,
                icon: <ClipboardList className="h-4 w-4" />,
                onClick: () => setActiveTab('workorders'),
              },
            ]}
          />
        }
        actions={
          <>
          {canWriteOrder && canConfirmOrder(order) ? (
            <Button size="sm" disabled={busy} data-testid="manufacturing-order-confirm" onClick={() => void runAction(confirmLabel, () => confirmMo.mutateAsync(id))}>
              {confirmLabel}
            </Button>
          ) : null}
          {canWriteOrder && canStartOrder(order) ? (
            <Button size="sm" disabled={busy} data-testid="manufacturing-order-start" onClick={() => void runAction(startLabel, () => startMo.mutateAsync(id))}>
              {startLabel}
            </Button>
          ) : null}
          {canWriteOrder && canProduceOrder(order) ? (
            <Button size="sm" disabled={busy} data-testid="manufacturing-order-produce" onClick={() => void produce()}>
              {produceLabel}
            </Button>
          ) : null}
          {canWriteOrder && canFinishOrder(order) ? (
            <Button size="sm" disabled={busy} data-testid="manufacturing-order-finish" onClick={() => void runAction(finishLabel, () => finishMo.mutateAsync(id))}>
              {finishLabel}
            </Button>
          ) : null}
          {canWriteOrder && canConsumeMaterials(order) ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              data-testid="manufacturing-order-consume"
              onClick={() =>
                void confirmThenRun(
                  consumeLabel,
                  t('manufacturing.page.actions.consumeConfirm', { defaultValue: 'Consume the bill-of-materials components for this order from stock.' }),
                  () => consumeMaterials.mutateAsync(id),
                )
              }
            >
              {consumeLabel}
            </Button>
          ) : null}
          {canWriteOrder && canCancelOrder(order) ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              data-testid="manufacturing-order-cancel"
              onClick={() =>
                void confirmThenRun(
                  cancelLabel,
                  t('manufacturing.page.actions.cancelConfirm', { defaultValue: 'Cancel this manufacturing order? A done order cannot be cancelled.' }),
                  () => cancelMo.mutateAsync(id),
                )
              }
            >
              {cancelLabel}
            </Button>
          ) : null}
          <RecordHeaderActions model="manufacturing" record={order} organizationId={orgId} companyId={operatingCompanyId ?? undefined} />
          {canWriteOrder && <Button size="sm" data-testid="manufacturing-order-actions" onClick={() => { setResultLinks([]); setActionsOpen(true); }}>
            {t('manufacturing.rowActions.titleOrder')}
          </Button>}
          </>
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        rail={
          <>
            <section
              className={workspaceStyles.surface}
              aria-label={t('common.summary', { defaultValue: 'Summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('common.summary', { defaultValue: 'Summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('manufacturing.manufacturingOrders.columns.product', { defaultValue: 'Product' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{String(order.productName ?? '—')}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.plannedQty', { defaultValue: 'Planned qty' })}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {plannedQty != null ? plannedQty.toLocaleString() : '—'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.produced', { defaultValue: 'Produced' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">
                    {`${producedQty.toLocaleString()}${percent != null ? ` (${percent}%)` : ''}`}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.remainingQty', { defaultValue: 'Remaining' })}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{remaining.toLocaleString()}</dd>
                </div>
                {scheduledDate ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.scheduledStart', { defaultValue: 'Scheduled' })}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{scheduledDate}</dd>
                  </div>
                ) : null}
                {deadlineDate ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.deadline', { defaultValue: 'Deadline' })}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">{deadlineDate}</dd>
                  </div>
                ) : null}
                {originText ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('manufacturing.page.origin', { defaultValue: 'Origin' })}</dt>
                    <dd className="min-w-0 truncate text-right text-foreground">{originText}</dd>
                  </div>
                ) : null}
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
                  onClick={() => setActiveTab('workorders')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('manufacturing.workOrders.title', { defaultValue: 'Work orders' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{ownWorkorders.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('discussion')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('manufacturing.page.discussion', { defaultValue: 'Discussion' })}</span>
                  <span className="shrink-0 font-medium text-primary">→</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('audit')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('common.audit', { defaultValue: 'Audit' })}</span>
                  <span className="shrink-0 font-medium text-primary">→</span>
                </button>
                <Link
                  href={buildModuleTabHref('manufacturing', 'orders')}
                  className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('manufacturing.page.backToOrders', { defaultValue: 'All manufacturing orders' })}</span>
                  <span className="shrink-0 font-medium text-primary">→</span>
                </Link>
              </div>
            </section>
          </>
        }
        tabs={[
          {
            id: 'overview',
            label: t('common.overview', { defaultValue: 'Overview' }),
            content: <div className="space-y-(--group-gap)"><EntityDetail config={detailConfig} data={order} /><ManufacturingCostReadback organizationId={orgId} companyId={operatingCompanyId} productionId={id} /></div>,
          },
          {
            id: 'materials',
            label: t('manufacturing.page.materials', { defaultValue: 'Materials and output' }),
            content: (
              <ManufacturingStockMoveReadback
                order={production}
                organizationId={orgId}
                companyId={operatingCompanyId}
                products={products}
              />
            ),
          },
          {
            id: 'workorders',
            label: t('manufacturing.workOrders.title', { defaultValue: 'Work orders' }),
            content: (
              <EntityView config={workordersConfig} data={ownWorkorders} useCard={false} />
            ),
          },
          {
            id: 'discussion',
            label: t('manufacturing.page.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="manufacturing-order-discussion">
                <RecordChatter organizationId={organizationId} resModel="mrp_production" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('common.audit', { defaultValue: 'Audit' }),
            content: <RecordAuditTab tableName="mrp_production" recordId={orderId} />,
          },
        ]}
      />
      </div>

      {confirmDialog}
      {formDialog}
      <ManufacturingRowDialog
        onActionResult={(outcome) => setResultLinks(resolvedManufacturingResultLinks(outcome))}
        open={actionsOpen && canWriteOrder}
        onOpenChange={setActionsOpen}
        tabId="orders"
        row={order}
        workcenters={workcenters as never}
        iotDevices={(iotDevicesQuery.data ?? []) as never}
        iotReferenceStatus={iotReferenceStatus}
        qualityChecks={qualityChecks}
        productOptions={productOptions}
        mutations={mutations}
        t={t}
      />
    </>
  );
}
