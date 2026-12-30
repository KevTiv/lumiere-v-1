'use client';

import { useTranslation } from '@lumiere/i18n';
import { Button } from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import {
  formatUtcMsInTimezone,
  type EscalationStatus,
  type OrderDeadlineEscalationView,
  type WatchlistSeverity,
} from './deadline-escalation';

const STATUS_VARIANT: {
  [K in EscalationStatus]: 'default' | 'secondary' | 'outline' | 'destructive';
} = {
  scheduled: 'outline',
  escalated: 'destructive',
  acknowledged: 'default',
  reassigned: 'default',
  resolved: 'secondary',
  suppressed: 'secondary',
};

const SEVERITY_LABEL: { [K in WatchlistSeverity]: string } = {
  escalated: 'Escalated',
  overdue_pending: 'Overdue (pending sweep)',
  at_risk: 'Due within 4h',
  on_track: 'Scheduled',
  suppressed: 'Suppressed early',
  resolved: 'Resolved',
};

export interface OrderDeadlineEscalationCardProps {
  escalation: OrderDeadlineEscalationView;
}

export function OrderDeadlineEscalationCard({ escalation }: OrderDeadlineEscalationCardProps) {
  const { t } = useTranslation();
  const utcFormatted = formatUtcMsInTimezone(escalation.policy.cutoffUtcMicros / 1000, 'UTC');

  return (
    <section
      className="space-y-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)"
      data-testid="sale-order-deadline-escalation"
      aria-label={t('sales.escalation.title', { defaultValue: 'Deadline & SLA escalation' })}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          {t('sales.escalation.title', { defaultValue: 'Deadline & SLA escalation' })}
        </h3>
        <div className="flex items-center gap-2">
          <Badge variant="outline">{escalation.policy.timezone}</Badge>
          <Badge variant={STATUS_VARIANT[escalation.status]}>{escalation.status}</Badge>
        </div>
      </div>

      <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-muted-foreground">
            {t('sales.escalation.owner', { defaultValue: 'Escalation owner' })}
          </dt>
          <dd className="mt-0.5 font-medium text-foreground">
            {escalation.policy.ownerLabel || escalation.policy.ownerId || '—'}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {t('sales.escalation.cutoffLocal', { defaultValue: 'Cutoff (configured zone)' })}
          </dt>
          <dd className="mt-0.5 font-medium tabular-nums text-foreground">
            {escalation.policy.cutoffLocal}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">
            {t('sales.escalation.cutoffUtc', { defaultValue: 'Cutoff (UTC)' })}
          </dt>
          <dd className="mt-0.5 font-medium tabular-nums text-foreground">{utcFormatted}</dd>
        </div>
      </dl>

      {escalation.notification ? (
        <div
          className="rounded-(--panel-radius) bg-muted/30 p-2.5 text-xs"
          data-testid="sale-order-escalation-notification"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">{escalation.notification.subject}</span>
            <Badge variant="secondary">
              {escalation.notification.status} ({escalation.notification.channel})
            </Badge>
          </div>
          <p className="mt-1 text-muted-foreground">{escalation.notification.body}</p>
          <p className="mt-1 font-mono text-[11px] text-muted-foreground">
            {t('sales.escalation.dedupKey', {
              defaultValue: 'Dedup key: {{key}}',
              key: escalation.notification.dedupKey,
            })}
            {escalation.notification.deliveryRef
              ? ` · ${escalation.notification.deliveryRef}`
              : ''}
          </p>
        </div>
      ) : null}

      {escalation.history.length > 0 ? (
        <div className="space-y-1.5">
          <h4 className="text-xs font-medium text-muted-foreground">
            {t('sales.escalation.resolutionHistory', { defaultValue: 'Resolution history' })}
          </h4>
          <ol className="space-y-1.5 text-xs" data-testid="sale-order-escalation-history">
            {escalation.history.map((entry) => (
              <li
                key={entry.seq}
                className="flex flex-wrap items-baseline justify-between gap-2 rounded-(--panel-radius) bg-muted/30 px-2.5 py-1.5"
              >
                <div className="space-y-0.5">
                  <span className="font-medium text-foreground">
                    {entry.fromStatus} → {entry.toStatus}
                  </span>
                  <span className="ml-2 text-muted-foreground">{entry.reason}</span>
                </div>
                <span className="text-[11px] tabular-nums text-muted-foreground">
                  {entry.atLocal} · {entry.actor}
                </span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

export interface SalesDeadlineWatchlistProps {
  items: readonly OrderDeadlineEscalationView[];
  onScheduleSweep?: () => void;
  onSelectOrder?: (orderId: string) => void;
  pending?: boolean;
}

export function SalesDeadlineWatchlist({
  items,
  onScheduleSweep,
  onSelectOrder,
  pending = false,
}: SalesDeadlineWatchlistProps) {
  const { t } = useTranslation();

  return (
    <section
      className="space-y-3 rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)"
      data-testid="sales-deadline-watchlist"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-foreground">
            {t('sales.escalation.watchlistTitle', {
              defaultValue: 'Sales deadline escalation watchlist',
            })}
          </h3>
          <p className="text-xs text-muted-foreground">
            {t('sales.escalation.watchlistSubtitle', {
              defaultValue:
                'Tracks explicit owner, cutoff timezone, single-dispatch deduplication, early suppression, and resolution history.',
            })}
          </p>
        </div>
        {onScheduleSweep ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending}
            onClick={onScheduleSweep}
          >
            {t('sales.ops.scheduleSlaEscalation', { defaultValue: 'Schedule SLA escalation' })}
          </Button>
        ) : null}
      </div>

      {items.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t('sales.escalation.watchlistEmpty', {
            defaultValue: 'No sales orders currently carry deadline escalation policies.',
          })}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.escalation.colOrder', { defaultValue: 'Order' })}
                </th>
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.escalation.colOwner', { defaultValue: 'Owner' })}
                </th>
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.escalation.colCutoff', { defaultValue: 'Cutoff (TZ)' })}
                </th>
                <th className="py-1.5 pr-3 font-medium">
                  {t('sales.escalation.colStatus', { defaultValue: 'Status' })}
                </th>
                <th className="py-1.5 font-medium">
                  {t('sales.escalation.colDispatch', { defaultValue: 'Notification / History' })}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/50">
              {items.slice(0, 12).map((item) => (
                <tr key={item.orderId}>
                  <td className="py-2 pr-3 font-medium">
                    {onSelectOrder ? (
                      <button
                        type="button"
                        onClick={() => onSelectOrder(item.orderId)}
                        className="text-left text-primary hover:underline"
                      >
                        {item.orderReference}
                      </button>
                    ) : (
                      item.orderReference
                    )}
                  </td>
                  <td className="py-2 pr-3 text-foreground">
                    {item.policy.ownerLabel || item.policy.ownerId || '—'}
                  </td>
                  <td className="py-2 pr-3 tabular-nums text-foreground">
                    <div>{item.policy.cutoffLocal}</div>
                    <div className="text-[11px] text-muted-foreground">{item.policy.timezone}</div>
                  </td>
                  <td className="py-2 pr-3">
                    <Badge variant={STATUS_VARIANT[item.status]}>
                      {SEVERITY_LABEL[item.severity]}
                    </Badge>
                  </td>
                  <td className="py-2 text-muted-foreground">
                    {item.notification
                      ? `${item.notification.status} (${item.history.length} events)`
                      : `${item.history.length} events`}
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
