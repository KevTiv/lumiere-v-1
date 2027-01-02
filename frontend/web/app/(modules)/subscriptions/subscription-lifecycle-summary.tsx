'use client';

import { CalendarClock, CalendarRange, History, Lock, RefreshCw } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
import type { ModuleDataState } from '@lumiere/ui/lib/module-data-state';
import {
  ProcessBranch,
  ProcessCard,
  ProcessGroup,
  ProcessStep,
} from '@lumiere/ui/components/process-tree';
import { subscriptionLifecycle } from './subscription-lifecycle';
import { SubscriptionSourceNotice } from './subscription-overview';
import type { SubscriptionScope, WorkflowRow } from './subscription-workflow';

export function SubscriptionLifecycleSummary({ subscription, amendments, amendmentsState, scope }: {
  subscription: WorkflowRow; amendments: readonly WorkflowRow[];
  amendmentsState: ModuleDataState; scope: SubscriptionScope;
}) {
  const { t } = useTranslation();
  const lifecycle = subscriptionLifecycle(subscription, amendments, scope, amendmentsState.status === 'ready');
  const formatDate = (value: Date) => new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' }).format(value);
  const title = t('subscriptions.lifecycle.title');
  const renewalLabel = t(`subscriptions.lifecycle.renewalState.${lifecycle.renewal}`);
  const closureDetail = lifecycle.closedAt
    ? formatDate(lifecycle.closedAt)
    : t(`subscriptions.lifecycle.closure.${lifecycle.closure}`);
  const lastRenewalDetail = lifecycle.lastRenewal
    ? t('subscriptions.lifecycle.renewalRecorded', {
        date: formatDate(lifecycle.lastRenewal.effectiveDate),
        version: lifecycle.lastRenewal.version,
      })
    : t(`subscriptions.lifecycle.history.${lifecycle.renewalHistory}`);

  return (
    <section aria-label={title} data-testid="subscription-lifecycle" className="min-w-0">
      <ProcessCard>
        <ProcessGroup
          monogram="SB"
          tone={lifecycle.closedAt ? 'neutral' : 'category-1'}
          title={title}
          summary={renewalLabel}
          status={lifecycle.closedAt ? 'done' : amendmentsState.status !== 'ready' ? 'unavailable' : 'attention'}
          statusLabel={renewalLabel}
          defaultOpen
          bodyClassName="space-y-3"
        >
          <ProcessBranch title={title} summary={t('subscriptions.lifecycle.dateMeaning')}>
            <ProcessStep
              icon={<CalendarClock />}
              iconTone={lifecycle.nextInvoiceDate ? 'category-1' : 'neutral'}
              title={t('subscriptions.workflow.currentNextInvoice')}
              detail={lifecycle.nextInvoiceDate ? formatDate(lifecycle.nextInvoiceDate) : t('subscriptions.lifecycle.dateUnavailable')}
              status={lifecycle.nextInvoiceDate ? 'attention' : 'unavailable'}
              statusLabel={lifecycle.nextInvoiceDate ? 'Scheduled' : 'Unavailable'}
            />
            <ProcessStep
              icon={<CalendarRange />}
              iconTone="neutral"
              title={t('subscriptions.lifecycle.contractEnd')}
              detail={t('subscriptions.lifecycle.contractEndUnavailable')}
              status="unavailable"
              statusLabel="Unavailable"
            />
            <ProcessStep
              icon={<Lock />}
              iconTone={lifecycle.closedAt ? 'success' : 'neutral'}
              title={t('subscriptions.lifecycle.closedAt')}
              detail={closureDetail}
              status={lifecycle.closedAt ? 'done' : 'idle'}
              statusLabel={lifecycle.closedAt ? 'Closed' : 'Open'}
            />
            <ProcessStep
              icon={<RefreshCw />}
              iconTone="category-3"
              title={t('subscriptions.lifecycle.renewal')}
              detail={renewalLabel}
              status={lifecycle.closedAt ? 'idle' : 'attention'}
              statusLabel={renewalLabel}
            />
            <ProcessStep
              icon={<History />}
              iconTone={lifecycle.lastRenewal ? 'success' : 'neutral'}
              title={t('subscriptions.lifecycle.lastRenewal')}
              detail={lastRenewalDetail}
              status={lifecycle.lastRenewal ? 'done' : amendmentsState.status !== 'ready' ? 'unavailable' : 'idle'}
              statusLabel={lifecycle.lastRenewal ? 'Recorded' : 'None'}
            />
          </ProcessBranch>
          {amendmentsState.status !== 'ready' && <SubscriptionSourceNotice state={amendmentsState} />}
        </ProcessGroup>
      </ProcessCard>
    </section>
  );
}
