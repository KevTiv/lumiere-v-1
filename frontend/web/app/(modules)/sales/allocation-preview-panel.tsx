'use client';

import { useMemo } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { Button } from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@lumiere/ui/components/select';
import {
  ALLOCATION_CHANNEL_OPTIONS,
  type AllocationChannel,
  type AllocationPreviewPlan,
} from './allocation-preview';

export interface AllocationPreviewPanelProps {
  plan: AllocationPreviewPlan;
  channel: AllocationChannel;
  allowSplit: boolean;
  allowBackorder: boolean;
  editable: boolean;
  compact?: boolean;
  pending?: boolean;
  error?: string | null;
  onChannelChange?: (channel: AllocationChannel) => void;
  onAllowSplitChange?: (allowSplit: boolean) => void;
  onAllowBackorderChange?: (allowBackorder: boolean) => void;
  onReserveAllocation?: () => void;
  onReleaseReservation?: () => void;
}

const STATUS_BADGE_VARIANT: {
  [K in AllocationPreviewPlan['status']]: 'default' | 'secondary' | 'outline' | 'destructive';
} = {
  preview: 'outline',
  reserved: 'default',
  fulfilled: 'secondary',
  cancelled: 'destructive',
};

export function AllocationPreviewPanel({
  plan,
  channel,
  allowSplit,
  allowBackorder,
  editable,
  compact = false,
  pending = false,
  error = null,
  onChannelChange,
  onAllowSplitChange,
  onAllowBackorderChange,
  onReserveAllocation,
  onReleaseReservation,
}: AllocationPreviewPanelProps) {
  const { t } = useTranslation();

  const distinctWarehouseCount = useMemo(() => {
    const ids = new Set<string>();
    for (const line of plan.lines) {
      for (const slice of line.splits) {
        ids.add(slice.warehouseId);
      }
    }
    return ids.size;
  }, [plan.lines]);

  const statusLabel =
    plan.status === 'reserved'
      ? t('sales.allocation.status.reserved', { defaultValue: 'Reserved' })
      : plan.status === 'fulfilled'
        ? t('sales.allocation.status.fulfilled', { defaultValue: 'Fulfilled' })
        : plan.status === 'cancelled'
          ? t('sales.allocation.status.cancelled', { defaultValue: 'Cancelled' })
          : t('sales.allocation.status.preview', { defaultValue: 'Pre-confirmation preview' });

  return (
    <section
      className={
        compact
          ? 'space-y-3 rounded-lg border border-border bg-muted/20 p-3'
          : 'space-y-4 rounded-lg border border-border bg-card p-4'
      }
      data-testid={compact ? 'sale-order-confirm-allocation-preview' : 'sale-order-allocation-preview'}
      aria-label={t('sales.allocation.title', {
        defaultValue: 'Channel & warehouse allocation plan',
      })}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-foreground">
              {t('sales.allocation.title', {
                defaultValue: 'Channel & warehouse allocation plan',
              })}
            </h3>
            <Badge variant={STATUS_BADGE_VARIANT[plan.status]}>{statusLabel}</Badge>
            <Badge variant={plan.conserved ? 'secondary' : 'destructive'}>
              {plan.conserved
                ? t('sales.allocation.conserved', { defaultValue: 'Qty conserved' })
                : t('sales.allocation.conservationError', { defaultValue: 'Qty mismatch' })}
            </Badge>
          </div>
          <p className="text-xs text-muted-foreground">
            {plan.source === 'persisted'
              ? t('sales.allocation.persistedHint', {
                  defaultValue:
                    'Active reservation plan persisted on this order (request {{requestId}}).',
                  requestId: plan.requestId,
                })
              : t('sales.allocation.previewHint', {
                  defaultValue:
                    'Review the proposed warehouse split, reserved vs backordered quantities, and routing rationale before confirming.',
                })}
          </p>
        </div>

        {editable && !compact && (onReserveAllocation || onReleaseReservation) ? (
          <div className="flex flex-wrap items-center gap-2">
            {plan.source === 'persisted' && plan.status === 'reserved' && !plan.pickingsCreated && onReleaseReservation ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={pending}
                onClick={onReleaseReservation}
                data-testid="sale-order-allocation-release"
              >
                {t('sales.allocation.releaseReservation', { defaultValue: 'Release reservation' })}
              </Button>
            ) : null}
            {onReserveAllocation ? (
              <Button
                type="button"
                size="sm"
                disabled={pending || plan.lines.length === 0 || plan.blockedShortfall}
                onClick={onReserveAllocation}
                data-testid="sale-order-allocation-reserve"
              >
                {plan.source === 'persisted' && plan.status === 'reserved'
                  ? t('sales.allocation.recalculateReserve', { defaultValue: 'Re-reserve allocation' })
                  : t('sales.allocation.reserveNow', { defaultValue: 'Reserve allocation' })}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {editable && !compact && onChannelChange ? (
        <div className="flex flex-wrap items-center gap-4 border-y border-border/60 py-2.5 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-medium text-muted-foreground">
              {t('sales.allocation.channelLabel', { defaultValue: 'Channel' })}
            </span>
            <Select
              value={channel}
              onValueChange={(value) => {
                const option = ALLOCATION_CHANNEL_OPTIONS.find((item) => item.value === value);
                if (option) onChannelChange(option.value);
              }}
            >
              <SelectTrigger
                aria-label={t('sales.allocation.channelLabel', { defaultValue: 'Channel' })}
                className="w-auto gap-2 text-xs"
                data-testid="sale-order-allocation-channel"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ALLOCATION_CHANNEL_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {onAllowSplitChange ? (
            <label className="flex items-center gap-1.5 text-foreground">
              <input
                type="checkbox"
                checked={allowSplit}
                onChange={(event) => onAllowSplitChange(event.target.checked)}
                data-testid="sale-order-allocation-allow-split"
              />
              <span>
                {t('sales.allocation.allowSplit', { defaultValue: 'Allow multi-warehouse split' })}
              </span>
            </label>
          ) : null}
          {onAllowBackorderChange ? (
            <label className="flex items-center gap-1.5 text-foreground">
              <input
                type="checkbox"
                checked={allowBackorder}
                onChange={(event) => onAllowBackorderChange(event.target.checked)}
                data-testid="sale-order-allocation-allow-backorder"
              />
              <span>
                {t('sales.allocation.allowBackorder', {
                  defaultValue: 'Allow bounded backorder',
                })}
              </span>
            </label>
          ) : null}
        </div>
      ) : null}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div className="rounded-md border border-border/60 bg-background/60 px-3 py-2">
          <dt className="text-[11px] text-muted-foreground">
            {t('sales.allocation.requested', { defaultValue: 'Requested' })}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
            {plan.totalRequestedQty}
          </dd>
        </div>
        <div className="rounded-md border border-border/60 bg-background/60 px-3 py-2">
          <dt className="text-[11px] text-muted-foreground">
            {t('sales.allocation.reserved', { defaultValue: 'Reserved' })}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
            {plan.totalAllocatedQty}
          </dd>
        </div>
        <div className="rounded-md border border-border/60 bg-background/60 px-3 py-2">
          <dt className="text-[11px] text-muted-foreground">
            {t('sales.allocation.backordered', { defaultValue: 'Backordered' })}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
            {plan.totalBackorderedQty}
          </dd>
        </div>
        <div className="rounded-md border border-border/60 bg-background/60 px-3 py-2">
          <dt className="text-[11px] text-muted-foreground">
            {t('sales.allocation.warehouses', { defaultValue: 'Warehouses' })}
          </dt>
          <dd className="mt-0.5 text-sm font-semibold tabular-nums text-foreground">
            {distinctWarehouseCount}
          </dd>
        </div>
      </dl>

      {plan.blockedShortfall ? (
        <p role="alert" className="text-xs font-medium text-destructive">
          {t('sales.allocation.shortfallBlocked', {
            defaultValue:
              'Available stock cannot cover requested quantities while backorders are disabled. Enable bounded backorders or adjust quantities.',
          })}
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}

      {plan.lines.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('sales.allocation.noStorableLines', {
            defaultValue: 'Add storable product lines to preview channel and warehouse allocation.',
          })}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.allocation.colProduct', { defaultValue: 'Product' })}
                </th>
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.allocation.colWarehouse', { defaultValue: 'Warehouse / Split' })}
                </th>
                <th className="py-1.5 pr-3 text-right font-medium">
                  {t('sales.allocation.colReserved', { defaultValue: 'Reserved' })}
                </th>
                <th className="py-1.5 pr-3 text-right font-medium">
                  {t('sales.allocation.colBackordered', { defaultValue: 'Backorder' })}
                </th>
                <th className="py-1.5 font-medium">
                  {t('sales.allocation.colRationale', { defaultValue: 'Routing rationale' })}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {plan.lines.map((line) => (
                <tr key={line.lineId} className="align-top">
                  <td className="py-2 pr-3 font-medium text-foreground">
                    <div>{line.productName}</div>
                    <div className="text-[11px] font-normal text-muted-foreground tabular-nums">
                      {t('sales.allocation.reqQty', {
                        defaultValue: 'Req: {{qty}}',
                        qty: String(line.requestedQty),
                      })}
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <ul className="space-y-1">
                      {line.splits.map((slice) => (
                        <li key={`${line.lineId}-${slice.warehouseId}`} className="flex items-center gap-1.5">
                          <Badge variant="outline">#{slice.priorityRank}</Badge>
                          <span className="font-medium text-foreground">
                            {slice.warehouseName || slice.warehouseCode || `WH ${slice.warehouseId}`}
                          </span>
                          {slice.warehouseCode ? (
                            <span className="text-muted-foreground">({slice.warehouseCode})</span>
                          ) : null}
                        </li>
                      ))}
                      {line.backorder ? (
                        <li className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
                          <Badge variant="secondary">BO</Badge>
                          <span>
                            {line.backorder.warehouseName || line.backorder.warehouseCode}
                          </span>
                        </li>
                      ) : null}
                    </ul>
                  </td>
                  <td className="py-2 pr-3 text-right font-medium tabular-nums text-foreground">
                    {line.splits.length > 0 ? (
                      <ul className="space-y-1">
                        {line.splits.map((slice) => (
                          <li key={`${line.lineId}-qty-${slice.warehouseId}`}>
                            {slice.reservedQty}
                          </li>
                        ))}
                        {line.backorder ? <li className="text-muted-foreground">0</li> : null}
                      </ul>
                    ) : (
                      '0'
                    )}
                  </td>
                  <td className="py-2 pr-3 text-right font-medium tabular-nums text-foreground">
                    {line.backorderedQty}
                  </td>
                  <td className="py-2 text-muted-foreground">
                    <ul className="space-y-1">
                      {line.splits.map((slice) => (
                        <li key={`${line.lineId}-why-${slice.warehouseId}`}>{slice.rationale}</li>
                      ))}
                      {line.backorder ? (
                        <li className="text-amber-700 dark:text-amber-400">
                          {line.backorder.rationale}
                        </li>
                      ) : null}
                    </ul>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
