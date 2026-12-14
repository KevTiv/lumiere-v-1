'use client';

import { useState } from 'react';
import Link from 'next/link';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import { accountMoveDetailHref, stockTransferRecordPageHref } from '@lumiere/erp-shared/record-links';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { useAccountMoves } from '@lumiere/query-hooks/hooks/accounting';
import { useStockPickings } from '@lumiere/query-hooks/hooks/inventory';
import { usePosOrders } from '@lumiere/query-hooks/hooks/pos-orders';
import type { PosSession } from '@lumiere/stdb/types';
import {
  Button,
  EntityView,
  entityTableConfigFromView,
  posOrdersTableConfig,
  type EntityColumn,
} from '@lumiere/ui';
import { Skeleton } from '@lumiere/ui/components/skeleton';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { posEffectsReport, sessionReceipts, type PosEffects } from '../../pos-effects';
import { posOrderDisplayRow } from '../../pos-order-rows';
import { PosRefundAction } from '../../pos-refund-action';

interface SessionOrdersProps {
  organizationId: bigint;
  companyId: bigint;
  session: PosSession;
  currencyId?: bigint;
}

export function SessionOrders(props: SessionOrdersProps) {
  const { t } = useTranslation();
  const { permissionsReady, checkPermission } = useRBAC();
  if (permissionsReady === false) return <Skeleton className="h-40 w-full" />;
  if (!checkPermission('pos_order', 'read').allowed) {
    return <p>{t('pos.orders.denied', { defaultValue: 'You do not have access to receipts.' })}</p>;
  }
  return <ScopedOrders {...props} />;
}

function ScopedOrders({ organizationId, companyId, session, currencyId }: SessionOrdersProps) {
  const { t } = useTranslation();
  const { checkPermission } = useRBAC();
  const { activeCompanyId } = useErpSession();
  const [reviewOnly, setReviewOnly] = useState(false);
  const scope = { organizationId, companyId };
  const orders = usePosOrders(organizationId, companyId);
  const sessionId = parseStrictU64(session.id);
  const { receipts, recent } = sessionReceipts(orders.error ? [] : orders.rows, scope, sessionId);
  const needsMoves = receipts.some((r) => r.moveId);
  const needsStock = receipts.some((r) => r.pickingId);
  const readMoves =
    needsMoves &&
    parseStrictU64(activeCompanyId) === companyId &&
    checkPermission('account_move', 'read').allowed;
  const readStock = needsStock && checkPermission('stock_picking', 'read').allowed;
  const moves = useAccountMoves(organizationId, { enabled: readMoves });
  const pickings = useStockPickings(organizationId, undefined, readStock, companyId);
  const retry = t('common.retry', { defaultValue: 'Retry' });
  if (orders.error) {
    return (
      <div data-testid="pos-session-orders-error">
        <p role="alert">{t('pos.orders.error', { defaultValue: 'Orders could not be loaded' })}</p>
        <Button variant="outline" size="sm" onClick={orders.refetch}>
          {retry}
        </Button>
      </div>
    );
  }
  if (orders.isLoading) return <Skeleton className="h-40 w-full" />;

  // Disabled and failed queries can retain cached data, including after a permission change.
  const report = posEffectsReport(
    receipts,
    scope,
    readMoves && moves.isSuccess && !moves.isFetching ? moves.data : [],
    readStock && pickings.isSuccess && !pickings.isFetching ? pickings.data : [],
  );
  const checking = (readMoves && moves.isFetching) || (readStock && pickings.isFetching);
  const failed = (readMoves && moves.isError) || (readStock && pickings.isError);
  const limited = (needsMoves && !readMoves) || (needsStock && !readStock);
  const incomplete = orders.hasNextPage || report.length !== session.orderCount;
  const reviewCount = report.filter((r) => r.review).length;
  const base = posOrdersTableConfig(t);
  const view = entityTableConfigFromView(base.view);
  const shared = {
    unknown: t('pos.effects.unknown', { defaultValue: 'Unverified' }),
    mismatch: t('pos.effects.mismatch', { defaultValue: 'Link mismatch' }),
    notRequired: t('pos.effects.notRequired', { defaultValue: 'Not required' }),
  };
  const posting = {
    ...shared,
    posted: t('pos.effects.posted', { defaultValue: 'Posted' }),
    incomplete: t('pos.effects.notPosted', { defaultValue: 'Not posted' }),
    missing: t('pos.effects.noEntry', { defaultValue: 'Missing entry link' }),
  };
  const stock = {
    ...shared,
    delivered: t('pos.effects.delivered', { defaultValue: 'Delivered' }),
    restocked: t('pos.effects.restocked', { defaultValue: 'Restocked' }),
    incomplete: t('pos.effects.pending', { defaultValue: 'Transfer incomplete' }),
    missing: t('pos.effects.noTransfer', { defaultValue: 'Missing transfer link' }),
    noLink: t('pos.effects.checkStock', { defaultValue: 'No link · check if stock was required' }),
  };
  const invoice = {
    issued: t('pos.effects.issued', { defaultValue: 'Invoiced' }),
    unresolved: t('pos.effects.invoicePending', { defaultValue: 'Invoice unresolved' }),
    unknown: t('pos.effects.invoiceUnknown', { defaultValue: 'Invoice status unknown' }),
    notRequested: '',
  };
  const kind = {
    sale: t('pos.effects.sale', { defaultValue: 'Sale' }),
    legacy: t('pos.effects.legacy', { defaultValue: 'Historical' }),
    refund: t('pos.effects.refund', { defaultValue: 'Refund' }),
    unknown: shared.unknown,
    inactive: shared.notRequired,
  };
  const byId = new Map(report.map((r) => [String(r.receipt.id), r]));
  const data = report
    .filter((r) => !reviewOnly || r.review)
    .map((r) => ({
      ...posOrderDisplayRow(r.receipt.order),
      currencyId,
      receipt: [kind[r.receipt.kind], r.receipt.originalId ? `#${r.receipt.originalId}` : '']
        .filter(Boolean)
        .join(' '),
      posting: [posting[r.posting], invoice[r.invoice]].filter(Boolean).join(' · '),
      stock: stock[r.stock],
    }));
  const effectColumn = (
    key: 'posting' | 'stock',
    label: string,
    href: (r: PosEffects) => string | undefined,
  ): EntityColumn => ({
    key,
    label,
    layout: { min: 9, wrap: 'wrap' },
    render(value, row) {
      const effect = byId.get(String(row.id));
      const target = effect && href(effect);
      if (!effect || !target) return String(value);
      const id = key === 'posting' ? effect.receipt.moveId : effect.receipt.pickingId;
      return (
        <Link className="underline underline-offset-2" href={target} prefetch={false}>
          {String(value)} #{String(id)}
        </Link>
      );
    },
  });
  const columns: EntityColumn[] = [
    { key: 'receipt', label: t('pos.effects.receipt', { defaultValue: 'Receipt' }) },
    effectColumn('posting', t('pos.effects.accounting', { defaultValue: 'Accounting' }), (r) =>
      r.receipt.moveId && ['posted', 'incomplete'].includes(r.posting)
        ? accountMoveDetailHref(r.receipt.moveId)
        : undefined,
    ),
    effectColumn('stock', t('pos.effects.stock', { defaultValue: 'Inventory' }), (r) =>
      r.receipt.pickingId && ['delivered', 'restocked', 'incomplete'].includes(r.stock)
        ? stockTransferRecordPageHref(r.receipt.pickingId)
        : undefined,
    ),
  ];
  if (
    checkPermission('pos_order', 'write').allowed &&
    checkPermission('pos_order', 'create').allowed &&
    report.some((r) => r.refundEligible)
  ) {
    columns.push({
      key: 'refund',
      label: kind.refund,
      type: 'custom',
      sortable: false,
      render(_value, row) {
        const result = byId.get(String(row.id));
        return result?.refundEligible ? (
          <PosRefundAction
            order={result.receipt.order}
            organizationId={organizationId}
            companyId={companyId}
            session={session}
            recent={recent}
          />
        ) : null;
      },
    });
  }
  const config = {
    ...base,
    view: {
      ...view,
      columns: [...view.columns.slice(0, 2), ...columns, ...view.columns.slice(2)],
      searchKeys: [...(view.searchKeys ?? []), 'receipt', 'posting', 'stock'],
      emptyMessage: reviewOnly
        ? t('pos.effects.noIssues', { defaultValue: 'No loaded receipts need review.' })
        : incomplete
          ? t('pos.orders.loadMoreHint', {
              defaultValue: 'No orders for this session in the pages loaded so far.',
            })
          : view.emptyMessage,
    },
  };

  function refresh() {
    orders.refetch();
    if (readMoves) void moves.refetch();
    if (readStock) void pickings.refetch();
  }

  return (
    <div className="space-y-3" data-testid="pos-session-orders">
      <div className="flex flex-wrap items-center gap-2" data-testid="pos-session-effects">
        <p className="me-auto text-sm font-medium" aria-live="polite">
          {checking
            ? t('pos.effects.checking', { defaultValue: 'Checking receipt links…' })
            : t('pos.effects.summary', {
                defaultValue: '{{review}} of {{loaded}} loaded receipts need review',
                review: reviewCount,
                loaded: report.length,
              })}
        </p>
        <Button
          variant={reviewOnly ? 'secondary' : 'outline'}
          size="sm"
          aria-pressed={reviewOnly}
          onClick={() => setReviewOnly(!reviewOnly)}
        >
          {t('pos.effects.reviewOnly', { defaultValue: 'Needs review only' })}
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={checking || orders.isFetchingNextPage}
          onClick={refresh}
        >
          {failed ? retry : t('common.refresh', { defaultValue: 'Refresh' })}
        </Button>
      </div>
      {failed || limited || incomplete ? (
        <p className="text-sm text-muted-foreground" data-testid="pos-session-orders-note" role="status">
          {failed
            ? t('pos.effects.failed', { defaultValue: 'Some linked records could not be loaded.' })
            : null}{' '}
          {limited
            ? t('pos.effects.limited', {
                defaultValue: 'Some linked records are unavailable with your current access.',
              })
            : null}{' '}
          {incomplete
            ? t('pos.effects.partial', {
                defaultValue: 'This report covers only the receipts loaded so far.',
              })
            : null}
        </p>
      ) : null}
      <EntityView config={config} data={data} />
      {orders.hasNextPage ? (
        <Button
          variant="outline"
          size="sm"
          disabled={orders.isFetchingNextPage}
          data-testid="pos-session-orders-load-more"
          onClick={orders.fetchNextPage}
        >
          {orders.isFetchingNextPage
            ? t('common.loading', { defaultValue: 'Loading...' })
            : t('pos.orders.loadMore', { defaultValue: 'Load more' })}
        </Button>
      ) : null}
    </div>
  );
}
