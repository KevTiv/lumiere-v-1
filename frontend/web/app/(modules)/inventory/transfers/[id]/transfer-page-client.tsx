'use client';

import { RelatedProductionJobs } from '../../../../../components/related-production-jobs';
import { useCallback, useMemo, useRef, useState } from 'react';
import { useErpSession } from '@lumiere/erp-session';
import Link from 'next/link';
import { AskAboutRecordButton } from '../../../../../components/ask-about-record-button';
import { RecordHeaderActions } from '../../../../../components/record-header-actions';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeftRight, ListChecks, ListOrdered, Plus, ShoppingCart } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import {
  addTransferLineForm,
  Button,
  EntityDetail,
  EntityView,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FormModal,
  mergeSelectOptionsForFields,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordNextStepCard,
  RecordPage,
  RecordWorkflowActions,
  SmartButtons,
  StatusBar,
  stockMovesTableConfig,
  transferDetailConfig,
  transfersTableConfig,
  transferStatusBadges,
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
import { Badge } from '@lumiere/ui/components/badge';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { canUseModuleData, moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { useWorkspaceProfile } from '@lumiere/ui/lib/workspace-profile-context';
import { usePermission } from '@lumiere/ui/lib/rbac-context';
import { presentableActions, variantTag, type AnyWorkflowAction, type RowValueMap, type TransitionNotice } from '@lumiere/erp-workflows';
import {
  useCreateStockMove,
  useProducts,
  useProductionLots,
  useStockLocations,
  useStockMoveLines,
  useStockMoves,
  useStockPickings,
  useUoms,
} from '@lumiere/query-hooks/hooks/inventory';
import { inventoryProductPrimaryLabel } from '@lumiere/stdb/read-models';
import { usePickingWorkflow } from '@lumiere/query-hooks/hooks/picking-workflow';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useWorkflowSurface } from '@/hooks/use-workflow-surface';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { productRowsToSelectOptions, uomRowsToSelectOptions } from '@/lib/form-lookup';
import { useInventoryModuleSubscription } from '@/lib/module-subscription-hooks';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { RecordDocumentAttachments } from '../../../../../components/record-document-attachments';
import { ReadOnlyRows } from '../../../../../components/read-only-rows';
import { transferBackorders, transferWorkspaceNavigation } from '../../transfer-record';
import {
  buildTransferLineMoveParams,
  detailedOperationRows,
  moveLinesForTransfer,
} from '../../transfer-move-lines';
import { transferStatusBar } from '../../transfer-status';

interface TransferPageClientProps {
  transferId: string;
  organizationId?: number;
}

type Row = Record<string, unknown>;
type WorkflowAction = AnyWorkflowAction<RowValueMap>;

const PRIMARY_ACTION_IDS: ReadonlySet<string> = new Set([
  'inventory.picking.validate',
  'inventory.picking.assign',
  'inventory.picking.confirm',
]);

const TAB_IDS = ['overview', 'moves', 'operations', 'backorders', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function TransferPageClient(props: TransferPageClientProps) {
  const { t } = useTranslation();
  const { identity, activeCompanyReady } = useErpSession();
  const companyId = useDefaultOperatingCompanyBigInt(props.organizationId);
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  if (!activeCompanyReady) {
    return (
      <PageSkeleton
        kind="record"
        aria-label={t('availableHistory.loadingCompany', { defaultValue: 'Loading the current company…' })}
      />
    );
  }
  if (companyId == null) {
    return (
      <div
        role="status"
        className="rounded-(--panel-radius) border border-dashed p-(--panel-padding) text-sm text-muted-foreground"
      >
        {t('inventory.transfers.selectCompany', { defaultValue: 'Select an operating company to open this transfer.' })}
      </div>
    );
  }
  return <TransferPageLoaded key={`${identity}:${props.organizationId}:${companyId}:${props.transferId}`}
    transferId={props.transferId} organizationId={props.organizationId} operatingCompanyId={companyId} />;
}

function TransferPageLoaded({
  transferId,
  organizationId,
  operatingCompanyId,
}: { transferId: string; organizationId: number; operatingCompanyId: bigint }) {
  const { t } = useTranslation();
  const workspaceProfile = useWorkspaceProfile();
  useInventoryModuleSubscription(workspaceProfile === 'finance-alpha' ? 'warehouse' : 'inventory');
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const returnTo = searchParams.get('returnTo');
  const workspaceNavigation = transferWorkspaceNavigation(workspaceProfile, returnTo);
  const { orgId } = orgBigInts(organizationId);

  const { rows: pickings, state: pickingState } = moduleCollection(useStockPickings(orgId, undefined, true, operatingCompanyId));
  const { rows: moves, state: movesState } = moduleCollection(useStockMoves(orgId, undefined, true, operatingCompanyId));
  const { rows: locations, state: locationsState } = moduleCollection(
    useStockLocations(orgId, undefined, true, operatingCompanyId),
  );
  const { rows: moveLines, state: moveLineState } = moduleCollection(useStockMoveLines(orgId, operatingCompanyId));
  const { data: products = [] } = useProducts(orgId);
  const { data: uoms = [] } = useUoms(orgId);
  const { data: lots = [] } = useProductionLots(orgId, undefined, true, operatingCompanyId);
  const createStockMove = useCreateStockMove(orgId, operatingCompanyId);
  const canCreateMove = usePermission('stock_move', 'create').allowed;
  const [addLineOpen, setAddLineOpen] = useState(false);
  const [addLineError, setAddLineError] = useState<string | null>(null);

  const handoffRef = useRef<{
    label: string;
    ready: boolean;
    saleId: unknown;
    purchaseId: unknown;
    runAssign: () => void;
    runValidate: () => void;
  }>({
    label: `#${transferId}`,
    ready: false,
    saleId: null,
    purchaseId: null,
    runAssign: () => undefined,
    runValidate: () => undefined,
  });

  const workflowSurface = useWorkflowSurface({ organizationId });
  const workflow = usePickingWorkflow(
    orgId,
    operatingCompanyId,
    {
      confirm: t('inventory.transferActions.confirm'),
      assign: t('inventory.transferActions.assign'),
      validate: t('inventory.transferActions.validate'),
      // Partial delivery is a Sales fulfillment form; the page validates in full, packs or cancels.
      partialValidate: t('sales.fulfillment.actions.partialValidate'),
      pack: t('sales.fulfillment.actions.pack'),
      cancel: t('inventory.transferActions.cancel'),
    },
    {
      navigate: workflowSurface.navigate,
      record: workflowSurface.record,
      notify: (notice: TransitionNotice) => {
        if (notice.kind === 'success' && notice.transitionId === 'inventory.picking.confirm') {
          const ctx = handoffRef.current;
          showWorkflowToast({
            kind: 'success',
            title: t('inventory.transfers.confirmedToast', { defaultValue: 'Transfer confirmed' }),
            description: ctx.label,
            action: ctx.ready
              ? {
                  label: t('inventory.transferActions.assign'),
                  onClick: ctx.runAssign,
                }
              : undefined,
          });
          return;
        }
        if (notice.kind === 'success' && notice.transitionId === 'inventory.picking.assign') {
          const ctx = handoffRef.current;
          showWorkflowToast({
            kind: 'success',
            title: t('inventory.transfers.assignedToast', { defaultValue: 'Availability checked' }),
            description: ctx.label,
            action: ctx.ready
              ? {
                  label: t('inventory.transferActions.validate'),
                  onClick: ctx.runValidate,
                }
              : undefined,
          });
          return;
        }
        if (
          notice.kind === 'success' &&
          notice.transitionId === 'inventory.picking.validate' &&
          !notice.result?.next &&
          !(notice.result?.createdRecords?.length)
        ) {
          const ctx = handoffRef.current;
          if (ctx.saleId != null || ctx.purchaseId != null) {
            const targetHref =
              ctx.saleId != null
                ? `/sales/orders/${String(ctx.saleId)}`
                : `/purchasing/orders/${String(ctx.purchaseId)}`;
            const actionLabel =
              ctx.saleId != null
                ? t('inventory.transfers.saleOrder', { defaultValue: 'Sales order' })
                : t('inventory.transfers.purchaseOrder', { defaultValue: 'Purchase order' });
            showWorkflowToast({
              kind: 'success',
              title: t('inventory.transfers.validatedToast', { defaultValue: 'Transfer validated' }),
              description: ctx.label,
              action: {
                label: actionLabel,
                onClick: () => router.push(targetHref),
              },
            });
            return;
          }
        }
        workflowSurface.notify(notice);
      },
    },
  );

  const [pendingConfirm, setPendingConfirm] = useState<WorkflowAction | null>(null);

  const transfer = useMemo(
    () => (pickings as unknown as Row[]).find((row) => String(row.id) === transferId),
    [pickings, transferId],
  );
  const transferMoves = useMemo(
    () => (moves as unknown as Row[]).filter((move) => String(move.pickingId ?? move.picking_id) === transferId),
    [moves, transferId],
  );
  const operationRows = useMemo(() => {
    const productNameById = new Map<string, string>();
    for (const product of products as unknown as Row[]) {
      const name = inventoryProductPrimaryLabel(product) || String(product.name ?? '').trim();
      if (product.id != null && name) productNameById.set(String(product.id), name);
    }
    const locationNameById = new Map<string, string>();
    for (const location of locations as unknown as Row[]) {
      const name = String(location.completeName ?? location.name ?? '').trim();
      if (location.id != null && name) locationNameById.set(String(location.id), name);
    }
    const lotNameById = new Map<string, string>();
    for (const lot of lots as unknown as Row[]) {
      const name = String(lot.name ?? '').trim();
      if (lot.id != null && name) lotNameById.set(String(lot.id), name);
    }
    const moveIds = new Set(transferMoves.map((move) => String(move.id)));
    const lines = moveLinesForTransfer(transferId, moveLines as Row[], moveIds);
    return detailedOperationRows(lines, { productNameById, locationNameById, lotNameById });
  }, [products, locations, lots, transferMoves, transferId, moveLines]);
  const backorders = useMemo(
    () => transferBackorders(transfer ?? {}, pickings as unknown as Row[]),
    [transfer, pickings],
  );
  const locationLabelById = useMemo(() => {
    const map = new Map<string, string>();
    for (const location of locations as unknown as Row[]) {
      map.set(String(location.id), String(location.completeName ?? location.name ?? location.id));
    }
    return map;
  }, [locations]);

  const addLineFormConfig = useMemo(() => {
    const prodOptions = productRowsToSelectOptions(products as unknown as Row[]);
    const uomOptions = uomRowsToSelectOptions(uoms as unknown as Row[]);
    return mergeSelectOptionsForFields(addTransferLineForm(t), {
      productId:
        prodOptions.length > 0
          ? prodOptions
          : [{ value: '', label: t('common.lookup.noProducts'), disabled: true }],
      productUom: [
        {
          value: '',
          label: t('inventory.forms.addTransferLine.fields.productUomPlaceholder', {
            defaultValue: 'Use product default unit',
          }),
        },
        ...uomOptions,
      ],
    });
  }, [products, uoms, t]);

  // Previous / next follow the list the record was opened from, else newest first.
  const navigation = useRecordNavigation<Row>({
    rows: pickings as unknown as Row[],
    currentId: transferId,
    basePath: '/inventory/transfers',
    returnHref: returnTo ? workspaceNavigation.transfersHref : undefined,
    labelOf: (row) => String(row.name || row.id),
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

  const headerActions = useMemo(
    (): WorkflowAction[] => [workflow.pack, workflow.confirm, workflow.assign, workflow.validate, workflow.cancel],
    [workflow.pack, workflow.confirm, workflow.assign, workflow.validate, workflow.cancel],
  );

  const runWorkflowAction = useCallback(async (action: WorkflowAction, record: RowValueMap) => {
    if (action.kind === 'destructive' || action.kind === 'confirm') {
      setPendingConfirm(action);
      return;
    }
    // The workflow surface reports a typed failure.
    await action.execute(action.prepare?.(record)).catch(() => undefined);
  }, []);

  if (pickingState.status === 'denied' || pickingState.status === 'error') {
    return <ModuleDataNotice state={pickingState} />;
  }
  if (!transfer) {
    if (pickingState.status === 'partial') return <ModuleDataNotice state={pickingState} />;
    if (pickingState.status === 'loading') {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="transfer-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="transfer-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('inventory.transfers.notFound', { defaultValue: 'Transfer not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('inventory.transfers.notFoundHint', {
              defaultValue: 'It may have been removed or belong to another company.',
            })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={workspaceNavigation.transfersHref} />} nativeButton={false}>
            {t('inventory.transfers.backToTransfers', { defaultValue: 'Back to transfers' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const record = transfer as RowValueMap;
  const label = String(transfer.name || '').trim() || `#${transferId}`;
  const status = transferStatusBar(transfer, t);
  const stateTag = variantTag(transfer.state).toLowerCase();
  const badges = transferStatusBadges(t);
  const statusLabel = (badges.badgeLabels as Record<string, string>)[stateTag] ?? stateTag;
  const saleId = transfer.saleId ?? transfer.sale_id;
  const purchaseId = transfer.purchaseId ?? transfer.purchase_id;
  const backorderId = transfer.backorderId ?? transfer.backorder_id;
  const sourceLocationId = transfer.locationId ?? transfer.location_id;
  const destLocationId = transfer.locationDestId ?? transfer.location_dest_id;
  const sourceLocationLabel = sourceLocationId == null ? '—' : (locationLabelById.get(String(sourceLocationId)) ?? `#${String(sourceLocationId)}`);
  const destLocationLabel = destLocationId == null ? '—' : (locationLabelById.get(String(destLocationId)) ?? `#${String(destLocationId)}`);
  const moveTypeLabel = variantTag(transfer.moveType ?? transfer.move_type) || String(transfer.moveType ?? transfer.move_type ?? '').trim() || '—';
  const formatTransferDate = (value: unknown) =>
    formatTimestampLike(value)?.toLocaleDateString(undefined, { dateStyle: 'medium' }) ?? '—';

  const locationCell = (keys: string[]) => (_value: unknown, row: Row) => {
    const id = keys.map((key) => row[key]).find((value) => value != null);
    if (id == null) return '—';
    return locationLabelById.get(String(id)) ?? `#${String(id)}`;
  };
  const baseDetail = transferDetailConfig(t);
  const detailConfig = {
    ...baseDetail,
    sections: baseDetail.sections.map((section) =>
      section.id === 'locations'
        ? {
            ...section,
            fields: section.fields.map((field) =>
              field.key === 'locationId'
                ? { ...field, render: locationCell(['locationId', 'location_id']) }
                : field.key === 'locationDestId'
                  ? { ...field, render: locationCell(['locationDestId', 'location_dest_id']) }
                  : field,
            ),
          }
        : section,
    ),
  };
  const movesConfig = stockMovesTableConfig(t);
  const backordersConfig = transfersTableConfig(t);

  handoffRef.current = {
    label,
    ready: pickingState.status === 'ready',
    saleId,
    purchaseId,
    runAssign: () => void runWorkflowAction(workflow.assign, { ...record, state: 'confirmed' }),
    runValidate: () => void runWorkflowAction(workflow.validate, { ...record, state: 'assigned' }),
  };

  const presentableHeader = pickingState.status === 'ready' ? presentableActions(headerActions, record) : [];
  const canAddLine = pickingState.status === 'ready' && stateTag === 'draft' && canCreateMove;
  const activeMovesCount = transferMoves.filter(
    (move) => variantTag(move.state).toLowerCase() !== 'cancel',
  ).length;
  const confirmAction = presentableHeader.find((action) => action.id === 'inventory.picking.confirm' && action.blockedReason?.(record) == null);
  const assignAction = presentableHeader.find((action) => action.id === 'inventory.picking.assign' && action.blockedReason?.(record) == null);
  const validateAction = presentableHeader.find((action) => action.id === 'inventory.picking.validate' && action.blockedReason?.(record) == null);

  const railNextStep =
    canAddLine && activeMovesCount === 0
      ? {
          title: t('inventory.transfers.nextStep.addLineTitle', {
            defaultValue: 'Add products to transfer',
          }),
          description: t('inventory.transfers.nextStep.addLineDesc', {
            defaultValue: 'Add at least one product line before confirming this draft transfer.',
          }),
          actionLabel: t('inventory.transfers.nextStep.addLineAction', {
            defaultValue: 'Add product',
          }),
          onAction: () => {
            setAddLineError(null);
            setAddLineOpen(true);
          },
        }
      : confirmAction
        ? {
            title: t('inventory.transfers.nextStep.confirmTitle', { defaultValue: 'Confirm transfer' }),
            description: t('inventory.transfers.nextStep.confirmDesc', { defaultValue: 'Confirm this draft transfer so inventory can be checked and reserved.' }),
            actionLabel: confirmAction.label,
            onAction: () => void runWorkflowAction(confirmAction, record),
          }
        : assignAction
          ? {
              title: t('inventory.transfers.nextStep.assignTitle', { defaultValue: 'Check availability' }),
              description: t('inventory.transfers.nextStep.assignDesc', { defaultValue: 'Reserve available on-hand inventory for the moves in this transfer.' }),
              actionLabel: assignAction.label,
              onAction: () => void runWorkflowAction(assignAction, record),
            }
          : validateAction
            ? {
                title: t('inventory.transfers.nextStep.validateTitle', { defaultValue: 'Validate transfer' }),
                description: t('inventory.transfers.nextStep.validateDesc', { defaultValue: 'Complete stock moves and update inventory quantities.' }),
                actionLabel: validateAction.label,
                onAction: () => void runWorkflowAction(validateAction, record),
              }
            : null;

  return (
    <>
      <div className="min-w-0 space-y-(--section-gap)">
      <ModuleDataNotice state={pickingState} />
      {pickingState.status === 'ready' && <RelatedProductionJobs source="transfer" recordId={String(transferId)} companyId={operatingCompanyId} />}
      <RecordPage
        testIdPrefix="transfer"
        breadcrumbs={[
          {
            label: workspaceNavigation.moduleId === 'warehouse'
              ? t('modules.tabGroups.warehouse', { defaultValue: 'Warehouse' })
              : t('nav.inventory', { defaultValue: 'Inventory' }),
            href: workspaceNavigation.rootHref,
          },
          { label: t('inventory.transfers.title'), href: workspaceNavigation.transfersHref },
          { label },
        ]}
        title={label}
        subtitle={String(transfer.origin ?? '').trim() || undefined}
        badge={
          <Badge variant={(badges.badgeVariants as Record<string, 'default' | 'secondary' | 'outline' | 'destructive'>)[stateTag] ?? 'secondary'}>
            {(badges.badgeLabels as Record<string, string>)[stateTag] ?? stateTag}
          </Badge>
        }
        statusBar={<StatusBar steps={status.steps} current={status.current} terminal={status.terminal} />}
        pager={pager}
        smartButtons={
          <SmartButtons
            testIdPrefix="transfer"
            buttons={[
              {
                id: 'moves',
                label: t('inventory.stockMoves.title'),
                count: transferMoves.length,
                icon: <ListOrdered className="h-4 w-4" />,
                onClick: () => setActiveTab('moves'),
              },
              {
                id: 'operations',
                label: t('inventory.transfers.detailedOperations', { defaultValue: 'Detailed operations' }),
                count: operationRows.length,
                icon: <ListChecks className="h-4 w-4" />,
                onClick: () => setActiveTab('operations'),
              },
              ...(saleId != null
                ? [
                    {
                      id: 'sale-order',
                      label: t('inventory.transfers.saleOrder', { defaultValue: 'Sales order' }),
                      count: 1,
                      icon: <ShoppingCart className="h-4 w-4" />,
                      href: `/sales/orders/${String(saleId)}`,
                    },
                  ]
                : []),
              ...(purchaseId != null
                ? [
                    {
                      id: 'purchase-order',
                      label: t('inventory.transfers.purchaseOrder', { defaultValue: 'Purchase order' }),
                      count: 1,
                      icon: <ShoppingCart className="h-4 w-4" />,
                      href: `/purchasing/orders/${String(purchaseId)}`,
                    },
                  ]
                : []),
              ...(backorders.length > 0
                ? [
                    {
                      id: 'backorders',
                      label: t('inventory.transfers.backorders', { defaultValue: 'Backorders' }),
                      count: backorders.length,
                      icon: <ArrowLeftRight className="h-4 w-4" />,
                      onClick: () => setActiveTab('backorders'),
                    },
                  ]
                : []),
              ...(backorderId != null
                ? [
                    {
                      id: 'backorder-of',
                      label: t('inventory.transfers.backorderOf', { defaultValue: 'Backorder of' }),
                      count: 1,
                      icon: <ArrowLeftRight className="h-4 w-4" />,
                      href: `/inventory/transfers/${String(backorderId)}`,
                    },
                  ]
                : []),
            ]}
          />
        }
        actions={
          <>
          {pickingState.status === 'ready' ? <AskAboutRecordButton entityType="stock_picking" recordId={transferId} label={label} activeTab={activeTab} /> : null}
          {pickingState.status === 'ready' ? <RecordHeaderActions model="transfer" record={transfer} organizationId={orgId} companyId={operatingCompanyId} /> : null}
          {canAddLine ? (
            <Button
              type="button"
              size="sm"
              variant={activeMovesCount === 0 ? 'default' : 'outline'}
              data-testid="transfer-add-product"
              disabled={createStockMove.isPending}
              onClick={() => {
                setAddLineError(null);
                setAddLineOpen(true);
              }}
            >
              <Plus className="mr-1.5 h-4 w-4" />
              {t('inventory.transferActions.addProduct', { defaultValue: 'Add product' })}
            </Button>
          ) : null}
          {pickingState.status === 'ready' ? <RecordWorkflowActions
            actions={headerActions}
            record={record}
            onRun={(action, row) => void runWorkflowAction(action, row)}
            primaryActionIds={PRIMARY_ACTION_IDS}
            pendingActionIds={workflow.isPending ? new Set(headerActions.map((action) => action.id)) : undefined}
          /> : null}
          </>
        }
        rail={
          <>
            {railNextStep ? (
              <RecordNextStepCard
                testId="transfer-rail-next-step"
                title={railNextStep.title}
                description={railNextStep.description}
                actionLabel={railNextStep.actionLabel}
                onAction={railNextStep.onAction}
                disabled={workflow.isPending}
              />
            ) : null}
            <section
              className={workspaceStyles.surface}
              aria-label={t('inventory.transfers.summary', { defaultValue: 'Transfer summary' })}
            >
              <div className="border-b border-divider px-4 py-3">
                <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                  {t('inventory.transfers.summary', { defaultValue: 'Transfer summary' })}
                </h2>
              </div>
              <dl className="divide-y divide-divider px-4 text-[13px]">
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.status', { defaultValue: 'Status' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">{statusLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.columns.origin')}</dt>
                  <dd className="min-w-0 truncate text-right font-medium text-foreground">
                    {String(transfer.origin ?? '').trim() || '—'}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.columns.moveType')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{moveTypeLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.detail.locationFrom')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{sourceLocationLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.detail.locationTo')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{destLocationLabel}</dd>
                </div>
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.columns.scheduledDate')}</dt>
                  <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                    {formatTransferDate(transfer.scheduledDate ?? transfer.scheduled_date)}
                  </dd>
                </div>
                {(transfer.dateDone ?? transfer.date_done) != null ? (
                  <div className="flex items-baseline justify-between gap-3 py-2.5">
                    <dt className="shrink-0 text-muted-foreground">{t('inventory.transfers.columns.dateDone')}</dt>
                    <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                      {formatTransferDate(transfer.dateDone ?? transfer.date_done)}
                    </dd>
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
                  onClick={() => setActiveTab('moves')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('inventory.stockMoves.title')}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{transferMoves.length}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('operations')}
                  className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                >
                  <span className="truncate text-muted-foreground">{t('inventory.transfers.detailedOperations', { defaultValue: 'Detailed operations' })}</span>
                  <span className="shrink-0 font-medium tabular-nums text-foreground">{operationRows.length}</span>
                </button>
                {backorders.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => setActiveTab('backorders')}
                    className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('inventory.transfers.backorders', { defaultValue: 'Backorders' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-foreground">{backorders.length}</span>
                  </button>
                ) : null}
                {saleId != null ? (
                  <Link
                    href={`/sales/orders/${String(saleId)}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('inventory.transfers.saleOrder', { defaultValue: 'Sales order' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-primary">#{String(saleId)}</span>
                  </Link>
                ) : null}
                {purchaseId != null ? (
                  <Link
                    href={`/purchasing/orders/${String(purchaseId)}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('inventory.transfers.purchaseOrder', { defaultValue: 'Purchase order' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-primary">#{String(purchaseId)}</span>
                  </Link>
                ) : null}
                {backorderId != null ? (
                  <Link
                    href={`/inventory/transfers/${String(backorderId)}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors hover:bg-muted/40"
                  >
                    <span className="truncate text-muted-foreground">{t('inventory.transfers.backorderOf', { defaultValue: 'Backorder of' })}</span>
                    <span className="shrink-0 font-medium tabular-nums text-primary">#{String(backorderId)}</span>
                  </Link>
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
              <>
                <ModuleDataNotice state={locationsState} />
                <EntityDetail config={detailConfig} data={transfer} />
              </>
            ),
          },
          {
            id: 'moves',
            label: t('inventory.stockMoves.title'),
            content: (
              <div className="space-y-3">
                {canAddLine ? (
                  <div className="flex justify-end">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="transfer-moves-add-product"
                      disabled={createStockMove.isPending}
                      onClick={() => {
                        setAddLineError(null);
                        setAddLineOpen(true);
                      }}
                    >
                      <Plus className="mr-1.5 h-4 w-4" />
                      {t('inventory.transferActions.addProduct', { defaultValue: 'Add product' })}
                    </Button>
                  </div>
                ) : null}
                <ModuleDataNotice state={movesState} />
                {canUseModuleData(movesState) ? <EntityView config={{ ...movesConfig, title: '', description: undefined }} data={transferMoves} isLoading={movesState.status === 'loading'} useCard={false} /> : null}
              </div>
            ),
          },
          {
            id: 'operations',
            label: t('inventory.transfers.detailedOperations', { defaultValue: 'Detailed operations' }),
            content: (
              <>
                <ModuleDataNotice state={moveLineState} />
                {canUseModuleData(moveLineState) ? <ReadOnlyRows
                  id="transfer-detailed-operations"
                  testId="transfer-detailed-operations"
                  isLoading={moveLineState.status === 'loading'}
                  error={null}
                  rows={operationRows}
                  emptyMessage={t('inventory.transfers.detailedOperationsEmpty', {
                    defaultValue: 'No detailed operations yet. They appear once the transfer is reserved or processed.',
                  })}
                  columns={[
                    { key: 'product', label: t('inventory.transfers.ops.product', { defaultValue: 'Product' }), width: 'min-w-40' },
                    { key: 'lot', label: t('inventory.transfers.ops.lot', { defaultValue: 'Lot / Serial' }) },
                    { key: 'fromLocation', label: t('inventory.transfers.ops.from', { defaultValue: 'From' }), width: 'min-w-32' },
                    { key: 'toLocation', label: t('inventory.transfers.ops.to', { defaultValue: 'To' }), width: 'min-w-32' },
                    { key: 'quantityReserved', label: t('inventory.transfers.ops.reserved', { defaultValue: 'Reserved' }), type: 'number', align: 'right' },
                    { key: 'quantityDone', label: t('inventory.transfers.ops.done', { defaultValue: 'Done' }), type: 'number', align: 'right' },
                  ]}
                /> : null}
              </>
            ),
          },
          {
            id: 'backorders',
            label: t('inventory.transfers.backorders', { defaultValue: 'Backorders' }),
            content: (
              <EntityView
                config={{ ...backordersConfig, title: '', description: undefined }}
                data={backorders}
                useCard={false}
                onRowClick={(row) => router.push(`/inventory/transfers/${String((row as Row).id)}`)}
              />
            ),
          },
          {
            id: 'discussion',
            label: t('inventory.transfers.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="grid gap-(--group-gap) lg:grid-cols-2" data-testid="transfer-discussion">
                <RecordChatter
                  organizationId={organizationId}
                  resModel="stock_picking"
                  resId={BigInt(transferId)}
                  recordTitle={label}
                />
                <RecordDocumentAttachments
                  organizationId={orgId}
                  resModel="stock_picking"
                  resId={BigInt(transferId)}
                  title={t('inventory.transfers.attachments', { defaultValue: 'Attachments' })}
                />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('businessHistory.title', { defaultValue: 'History & sources' }),
            content: <RecordAuditTab tableName="stock_picking" recordId={transferId} />,
          },
        ]}
      />
      </div>

      <AlertDialog open={pendingConfirm != null && pickingState.status === 'ready'} onOpenChange={(open) => !open && setPendingConfirm(null)}>
        <AlertDialogContent data-testid="transfer-action-confirm">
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
                if (action && pickingState.status === 'ready') void action.execute(action.prepare?.(record)).catch(() => undefined);
              }}
            >
              {t('erpWorkflow.confirm.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {canAddLine ? (
        <FormModal
          open={addLineOpen}
          onOpenChange={(open) => {
            setAddLineOpen(open);
            if (!open) setAddLineError(null);
          }}
          config={addLineFormConfig}
          closeOnSubmit={false}
          submitError={addLineError}
          isPending={createStockMove.isPending}
          onSubmit={async (formData) => {
            setAddLineError(null);
            try {
              const params = buildTransferLineMoveParams({
                companyId: operatingCompanyId,
                transfer,
                productId: formData.productId,
                quantity: formData.quantity,
                productUom: formData.productUom,
                products: products as unknown as Row[],
              });
              await createStockMove.mutateAsync(params);
              setAddLineOpen(false);
            } catch (error) {
              setAddLineError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}
    </>
  );
}
