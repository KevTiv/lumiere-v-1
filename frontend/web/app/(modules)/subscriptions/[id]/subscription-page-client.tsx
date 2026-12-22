'use client';

import { AskAboutRecordButton } from '../../../../components/ask-about-record-button';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ListOrdered, MoreHorizontal } from 'lucide-react';
import { useTranslation } from '@lumiere/i18n';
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
  SmartButtons,
  StatusBar,
  buildModuleTabHref,
  FormModal,
  useRBAC,
  subscriptionAmendmentsTableConfig,
  subscriptionLinesTableConfig,
  subscriptionsTableConfig,
} from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@lumiere/ui/components/dropdown-menu';
import { PageSkeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { useAccountMoves, useAccountPayments } from '@lumiere/query-hooks/hooks/accounting';
import { subscriptionRecordLinks } from '@lumiere/query-hooks/hooks/cross-record-links';
import {
  useSubscriptionAmendments,
  useSubscriptionBillingRuns,
  useCreateSubscriptionPaymentIntent,
  useSubscriptionLines,
  useSubscriptions,
  type Subscription,
} from '@lumiere/query-hooks/hooks/subscriptions';
import { CurrencyFormatProvider } from '@lumiere/ui';
import { entityScalarText, formatTimestampLike } from '@lumiere/ui/lib/entity-row-values';
import { formatCurrencyAmount, resolveCurrencyCode } from '@lumiere/ui/lib/entity-row-utils';
import { workspaceStyles } from '@lumiere/ui/lib/workspace-styles';
import { useCurrencies } from '@lumiere/query-hooks/hooks/settings';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import { useSubscriptionsModuleSubscription } from '@/lib/module-subscription-hooks';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { currencyOptionsFromRows } from '@/lib/form-lookup';
import { RecordDocumentAttachments } from '../../../../components/record-document-attachments';
import { CrossRecordLinks } from '../../../../components/order-handoff-links';
import { subscriptionStateOf, subscriptionStatusBar } from '../subscription-status';
import { subscriptionPageActions, type SubscriptionActionId } from '../subscription-actions';
import { useSubscriptionActions } from '../use-subscription-actions';
import { useErpSession } from '@lumiere/erp-session';
import { inSubscriptionScope, subscriptionHandoffsLoading, subscriptionInvoices, invoiceOutstanding, nextSubscriptionAction, ADVANCED_SUBSCRIPTION_ACTIONS, subscriptionActionPermissions } from '../subscription-workflow';
import { moduleCollection } from '@lumiere/ui/lib/module-data-state';
import { SubscriptionSourceNotice } from '../subscription-overview';
import { SubscriptionAmendmentReview } from '../subscription-amendment-review';
import { SubscriptionLifecycleSummary } from '../subscription-lifecycle-summary';
import { PAYMENT_INTENT_TYPES, newIdempotencyKey, toPaymentIntentParams } from '../subscription-payment-intent';

interface SubscriptionPageClientProps {
  subscriptionId: string;
  initialSubscriptions?: Subscription[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'lines', 'amendments', 'billing', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function SubscriptionPageClient(props: SubscriptionPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <SubscriptionPageLoaded {...props} organizationId={props.organizationId} />;
}

function SubscriptionPageLoaded({
  subscriptionId,
  initialSubscriptions,
  organizationId,
}: SubscriptionPageClientProps & { organizationId: number }) {
  useSubscriptionsModuleSubscription();
  const { t } = useTranslation();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { activeCompanyReady } = useErpSession();
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n;

  const subscriptionsQuery = useSubscriptions(orgId, initialSubscriptions);
  const { rows: subscriptions, state: subscriptionsState } = moduleCollection(subscriptionsQuery);
  const isLoading = subscriptionsQuery.isLoading;
  const linesQuery = useSubscriptionLines(orgId);
  const { rows: lines, state: linesState } = moduleCollection(linesQuery);
  const amendmentsQuery = useSubscriptionAmendments(orgId);
  const { rows: amendments, state: amendmentsState } = moduleCollection(amendmentsQuery);
  const { data: billingRuns = [], isPending: runsPending, isLoading: runsLoading, isError: runsError } = useSubscriptionBillingRuns(orgId);
  const { data: accountMoves = [], isPending: movesPending, isLoading: movesLoading, isError: movesError } = useAccountMoves(orgId);
  const { data: accountPayments = [], isPending: paymentsPending, isLoading: paymentsLoading, isError: paymentsError } = useAccountPayments(orgId);

  const subscriptionActions = useSubscriptionActions(orgId, operatingCompanyId, subscriptionsState.status === 'ready');
  const { checkPermission, permissionsReady } = useRBAC();
  const [requestOpen, setRequestOpen] = useState(false);
  const [requestKey, setRequestKey] = useState('');
  const createPaymentIntent = useCreateSubscriptionPaymentIntent(orgId, operatingCompanyId);
  const { data: currencies = [] } = useCurrencies();
  const currencyOptions = useMemo(
    () => currencyOptionsFromRows(currencies as unknown as Row[]),
    [currencies],
  );

  const subscription = useMemo(
    () => (subscriptions as unknown as Row[]).find((row) => String(row.id) === subscriptionId && inSubscriptionScope(row, { organizationId: orgId, companyId: operatingCompanyId })),
    [subscriptions, subscriptionId, orgId, operatingCompanyId],
  );
  const ownRows = useCallback(
    (rows: unknown) =>
      (rows as Row[]).filter((row) => inSubscriptionScope(row, { organizationId: orgId, companyId: operatingCompanyId }) && String(row.subscriptionId ?? row.subscription_id ?? '') === subscriptionId),
    [subscriptionId, orgId, operatingCompanyId],
  );
  const ownLines = useMemo(() => ownRows(lines), [lines, ownRows]);
  const ownAmendments = useMemo(() => ownRows(amendments), [amendments, ownRows]);

  const navigation = useRecordNavigation<Row>({
    rows: (subscriptions as unknown as Row[]).filter((row) => inSubscriptionScope(row, { organizationId: orgId, companyId: operatingCompanyId })),
    currentId: subscriptionId,
    basePath: '/subscriptions',
    labelOf: (row) => String(row.code || row.id),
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

  const pendingActionRef = useRef<{ subscriptionId: string; fromState: string; action: SubscriptionActionId } | null>(null);
  const prevStateRef = useRef<{ subscriptionId: string; state: string }>({ subscriptionId, state: '' });
  const handoffRef = useRef<{ canGenerateInvoice: boolean; generateInvoiceLabel: string; runGenerateInvoice: () => void }>({
    canGenerateInvoice: false,
    generateInvoiceLabel: '',
    runGenerateInvoice: () => undefined,
  });
  const currentState = subscription ? subscriptionStateOf(subscription) : '';

  useEffect(() => {
    if (prevStateRef.current.subscriptionId !== subscriptionId) {
      pendingActionRef.current = null;
      prevStateRef.current = { subscriptionId, state: currentState };
      return;
    }
    const prevState = prevStateRef.current.state;
    prevStateRef.current = { subscriptionId, state: currentState };
    const pending = pendingActionRef.current;
    if (!subscription || !pending || pending.subscriptionId !== subscriptionId || prevState !== pending.fromState || currentState === prevState) {
      return;
    }
    pendingActionRef.current = null;
    const toastLabel = entityScalarText(subscription.code) ?? `#${subscriptionId}`;
    if (pending.action === 'activate' && currentState === 'active') {
      const ctx = handoffRef.current;
      showWorkflowToast({
        kind: 'success',
        title: t('subscriptions.page.activatedHandoffTitle', { defaultValue: 'Subscription activated' }),
        description: toastLabel,
        action: ctx.canGenerateInvoice
          ? {
              label: ctx.generateInvoiceLabel,
              onClick: ctx.runGenerateInvoice,
            }
          : {
              label: t('subscriptions.page.viewInvoices', { defaultValue: 'View invoices' }),
              onClick: () => setActiveTab('billing'),
            },
      });
    }
  }, [subscriptionId, currentState, subscription, setActiveTab, t]);

  if (subscriptionsState.status === 'denied' || subscriptionsState.status === 'error') return <SubscriptionSourceNotice state={subscriptionsState} />;

  if (!subscription) {
    if (isLoading) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="subscription-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="subscription-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('subscriptions.notFound', { defaultValue: 'Subscription not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('subscriptions.notFoundHint', {
              defaultValue: 'It may have been deleted, or belong to another organization.',
            })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={buildModuleTabHref('subscriptions', 'subscriptions')} />} nativeButton={false}>
            {t('subscriptions.backToSubscriptions', { defaultValue: 'Back to subscriptions' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const state = subscriptionStateOf(subscription);
  const label = entityScalarText(subscription.code) ?? `#${subscriptionId}`;
  const status = subscriptionStatusBar(subscription, t);
  const tableConfig = subscriptionsTableConfig(t);
  const columns = tableConfig.view.mode === 'table' ? tableConfig.view.columns : [];
  const stateColumn = columns.find((column) => column.key === 'state');
  const stateBadge = stateColumn
    ? {
        variant: (stateColumn.badgeVariants?.[state] ?? 'secondary') as 'default' | 'secondary' | 'outline' | 'destructive',
        label: stateColumn.badgeLabels?.[state] ?? t('subscriptions.workflow.statusUnavailable', { defaultValue: 'Status unavailable' }),
      }
    : { variant: 'secondary' as const, label: state };
  const detailConfig = {
    mode: 'detail' as const,
    sections: [{ id: 'subscription', fields: columns.map(({ width: _width, ...field }) => field) }],
  };
  const billingLinks = subscriptionRecordLinks(
    subscription as never,
    { organizationId: orgId, companyId: operatingCompanyId },
    billingRuns as never,
    accountMoves as never,
    paymentsError || paymentsLoading || paymentsPending ? undefined : (accountPayments as never),
  );

  const busy = subscriptionActions.pending;
  const actionLabels: Record<SubscriptionActionId, string> = {
    activate: t('subscriptions.actions.activate'),
    pause: t('subscriptions.actions.pause', { defaultValue: 'Pause' }),
    resume: t('subscriptions.actions.resume', { defaultValue: 'Resume' }),
    close: t('subscriptions.actions.close'),
    'generate-invoice': t('subscriptions.actions.generateInvoice'),
    'pay-invoice': t('subscriptions.actions.payInvoice', { defaultValue: 'Apply payment' }),
    amend: t('subscriptions.actions.amend', { defaultValue: 'Amend' }),
    renew: t('subscriptions.actions.renew', { defaultValue: 'Renew' }),
    cancel: t('subscriptions.actions.cancel', { defaultValue: 'Cancel + credit' }),
    'ingest-usage': t('subscriptions.actions.ingestUsage', { defaultValue: 'Ingest usage' }),
    'rate-usage': t('subscriptions.actions.rateUsage', { defaultValue: 'Rate usage' }),
    'set-commitment': t('subscriptions.actions.setCommitment', { defaultValue: 'Set commitment' }),
    'record-failure': t('subscriptions.actions.recordFailure', { defaultValue: 'Record payment fail' }),
    'advance-dunning': t('subscriptions.actions.advanceDunning', { defaultValue: 'Advance dunning' }),
    'refresh-flags': t('subscriptions.actions.refreshFlags', { defaultValue: 'Refresh exception flags' }),
  };
  const runAction = (action: SubscriptionActionId) => {
    pendingActionRef.current = { subscriptionId, fromState: state, action };
    subscriptionActions.openDialog(action, BigInt(subscriptionId));
  };
  const billingReady = !runsLoading && !runsError && !movesLoading && !movesError;
  const invoices = billingReady ? subscriptionInvoices(subscription, billingRuns, accountMoves, { organizationId: orgId, companyId: operatingCompanyId }) : [];
  const unpaidInvoices = invoices.filter((invoice) => (invoiceOutstanding(invoice) ?? 0) > 0);
  const canAct = (action: SubscriptionActionId) => permissionsReady !== false && subscriptionsState.status === 'ready'
    && subscriptionActionPermissions(action).every(([resource, verb]) => checkPermission(resource, verb).allowed);
  const canRequestPayment = permissionsReady !== false && subscriptionsState.status === 'ready' && checkPermission('subscription', 'write').allowed;
  const nextAction = nextSubscriptionAction(subscription, { linesReady: linesState.status === 'ready', lines: ownLines, billingReady, invoices });
  const headerActions = subscriptionPageActions(state).filter((action) => canAct(action.id)
    && (action.id !== 'activate' || (linesState.status === 'ready' && ownLines.length > 0))
    && (action.id !== 'pay-invoice' || (billingReady && unpaidInvoices.length > 0)));
  const primaryActions = headerActions.filter((action) => action.id === nextAction);
  const moreActions = headerActions.filter((action) => action.id !== nextAction);
  const paymentRequestForm = {
    id: 'subscription-payment-request', title: t('subscriptions.workflow.requestPayment'),
    description: t('subscriptions.workflow.requestExplanation'), submitLabel: t('subscriptions.workflow.requestPayment'),
    sections: [{ id: 'request', fields: [
      { id: 'intentType', name: 'intentType', type: 'select' as const, label: t('subscriptions.paymentIntent.intentType'), required: true, defaultValue: 'card_charge', options: PAYMENT_INTENT_TYPES.map((value) => ({ value, label: t(`subscriptions.paymentIntent.types.${value}`, { defaultValue: value }) })) },
      { id: 'invoiceMoveId', name: 'invoiceMoveId', type: 'select' as const, label: t('subscriptions.workflow.invoice'), defaultValue: unpaidInvoices.length === 1 ? String(unpaidInvoices[0]!.id) : '', required: true,
        options: unpaidInvoices.map((invoice) => ({ value: String(invoice.id), label: String(invoice.name ?? invoice.id) })) },
      { id: 'amount', name: 'amount', type: 'money' as const, label: t('subscriptions.paymentIntent.amount'), required: true, validation: { min: 0.01 }, defaultValue: unpaidInvoices.length === 1 ? invoiceOutstanding(unpaidInvoices[0]!) ?? undefined : undefined },
      { id: 'currencyId', name: 'currencyId', type: 'select' as const, label: t('subscriptions.paymentIntent.currency'), required: true, disabled: true, defaultValue: String(subscription.currencyId ?? subscription.currency_id ?? ''),
        options: currencyOptions.filter((option) => option.value === String(subscription.currencyId ?? subscription.currency_id)) },
    ] }],
  };
  const id = BigInt(subscriptionId);
  const subCurrencyId = subscription.currencyId ?? subscription.currency_id;
  const subCurrencyRow = (currencies as unknown as Row[]).find((row) => String(row.id) === String(subCurrencyId));
  const subCurrencyCode = resolveCurrencyCode(subCurrencyRow?.code ?? subCurrencyId);
  const rawMrr = subscription.recurringMonthly ?? subscription.recurring_monthly;
  const mrrLabel =
    rawMrr != null && rawMrr !== '' && Number.isFinite(Number(rawMrr))
      ? formatCurrencyAmount(Number(rawMrr), subCurrencyCode)
      : '—';
  const formatSubDate = (value: unknown) =>
    formatTimestampLike(value)?.toLocaleDateString(undefined, { dateStyle: 'medium' }) ?? '—';
  const healthLabel = entityScalarText(subscription.health);
  const subPartnerId = subscription.partnerId ?? subscription.partner_id;
  const partnerSummary = entityScalarText(subscription.partnerName ?? subscription.partner_name)
    ?? (subPartnerId != null ? `#${String(subPartnerId)}` : '—');
  const pendingRenewal = subscriptionActions.hasPendingRenewal(BigInt(subscriptionId));
  const primaryAction = primaryActions[0];
  handoffRef.current = {
    canGenerateInvoice: canAct('generate-invoice'),
    generateInvoiceLabel: actionLabels['generate-invoice'],
    runGenerateInvoice: () => runAction('generate-invoice'),
  };

  const railNextStep = pendingRenewal
    ? {
        title: t('subscriptions.lifecycle.checkRenewal', { defaultValue: 'Review renewal' }),
        description: t('subscriptions.page.nextStep.renewalDesc', { defaultValue: 'A renewal attempt is pending verification for this subscription.' }),
        actionLabel: t('subscriptions.lifecycle.checkRenewal'),
        onAction: () => runAction('renew'),
      }
    : primaryAction
      ? {
          title: actionLabels[primaryAction.id],
          description: t(`subscriptions.workflow.next.${primaryAction.id}`, {
            defaultValue: 'Run the next permitted workflow step for this subscription.',
          }),
          actionLabel: actionLabels[primaryAction.id],
          onAction: () => runAction(primaryAction.id),
        }
      : null;

  return (
    <CurrencyFormatProvider currencies={currencies} rowCurrencyKey="currencyId">
    <RecordPage
      testIdPrefix="subscription"
      breadcrumbs={[
        { label: t('nav.subscriptions', { defaultValue: 'Subscriptions' }), href: '/subscriptions' },
        { label: t('subscriptions.subscriptions.title'), href: buildModuleTabHref('subscriptions', 'subscriptions') },
        { label },
      ]}
      title={label}
      subtitle={String(subscription.description ?? '').trim() || undefined}
      badge={<Badge variant={stateBadge.variant}>{stateBadge.label}</Badge>}
      statusBar={<StatusBar steps={status.steps} current={status.current} />}
      pager={pager}
      smartButtons={
        <SmartButtons
          testIdPrefix="subscription"
          buttons={[
            {
              id: 'lines',
              label: t('subscriptions.lines.title', { defaultValue: 'Lines' }),
              count: ownLines.length,
              icon: <ListOrdered className="h-4 w-4" />,
              onClick: () => setActiveTab('lines'),
            },
            {
              id: 'amendments',
              label: t('subscriptions.amendments.title', { defaultValue: 'Amendments' }),
              count: ownAmendments.length,
              onClick: () => setActiveTab('amendments'),
              hideWhenZero: true,
            },
          ]}
        />
      }
      actions={
        <>
          {subscriptionActions.dialogs}
          <FormModal key={`${orgId}:${operatingCompanyId}:${subscriptionId}:${requestKey}`} open={requestOpen} onOpenChange={setRequestOpen} config={paymentRequestForm} draft={false}
            isPending={createPaymentIntent.isPending} submissionDisabled={!billingReady || !canRequestPayment || unpaidInvoices.length === 0}
            showSubmitSuccessToast={false}
            onSubmit={async (values) => {
              const invoice = unpaidInvoices.find((row) => String(row.id) === String(values.invoiceMoveId));
              const amount = Number(values.amount);
              if (!billingReady || !canRequestPayment || !invoice || !Number.isFinite(amount) || amount <= 0 || amount > (invoiceOutstanding(invoice) ?? 0)
                || String(values.currencyId) !== String(subscription.currencyId ?? subscription.currency_id)) throw new Error(t('subscriptions.workflow.invalidPayment'));
              const params = toPaymentIntentParams(values, requestKey);
              if (!params) throw new Error(t('subscriptions.workflow.invalidPayment'));
              await createPaymentIntent.mutateAsync({ subscriptionId: BigInt(subscriptionId), params });
              showWorkflowToast({
                kind: 'success',
                title: t('subscriptions.workflow.requestCreated'),
                description: t('subscriptions.workflow.requestExplanation'),
                action: {
                  label: t('subscriptions.page.viewInvoices', { defaultValue: 'View invoices' }),
                  onClick: () => setActiveTab('billing'),
                },
              });
            }} />
          <AskAboutRecordButton entityType="subscription" recordId={subscriptionId} label={label} activeTab={activeTab} />
          {subscriptionActions.hasPendingRenewal(BigInt(subscriptionId)) && <Button variant="outline" size="sm" disabled={busy} data-testid="subscription-review-renewal" onClick={() => runAction('renew')}>{t('subscriptions.lifecycle.checkRenewal')}</Button>}
          {state === 'active' && canRequestPayment && billingReady && unpaidInvoices.length > 0 ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || createPaymentIntent.isPending}
              data-testid="subscription-create-payment-intent"
              onClick={() => { setRequestKey(newIdempotencyKey()); setRequestOpen(true); }}
            >
              {t('subscriptions.workflow.requestPayment')}
            </Button>
          ) : null}
          {primaryActions.map((action) => (
            <Button
              key={action.id}
              size="sm"
              disabled={busy}
              data-testid={`subscription-action-${action.id}`}
              onClick={() => runAction(action.id)}
            >
              {actionLabels[action.id]}
            </Button>
          ))}
          {moreActions.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm" disabled={busy} data-testid="subscription-more-actions">
                  <MoreHorizontal className="mr-1 h-4 w-4" />
                  {t('subscriptions.workflow.manageSubscription')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {[...moreActions.filter((action) => !ADVANCED_SUBSCRIPTION_ACTIONS.includes(action.id)), ...moreActions.filter((action) => ADVANCED_SUBSCRIPTION_ACTIONS.includes(action.id))].map((action, index, ordered) => (
                  <div key={action.id}>
                    {index > 0 && (action.id === 'cancel' || (ADVANCED_SUBSCRIPTION_ACTIONS.includes(action.id) && !ADVANCED_SUBSCRIPTION_ACTIONS.includes(ordered[index - 1]!.id))) ? <DropdownMenuSeparator /> : null}
                    {ADVANCED_SUBSCRIPTION_ACTIONS.includes(action.id) && (index === 0 || !ADVANCED_SUBSCRIPTION_ACTIONS.includes(ordered[index - 1]!.id)) && <p className="px-2 py-1.5 text-xs text-muted-foreground">{t('subscriptions.workflow.advanced')}</p>}
                    <DropdownMenuItem
                      data-testid={`subscription-action-${action.id}`}
                      onSelect={() => runAction(action.id)}
                    >
                      {actionLabels[action.id]}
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
              testId="subscription-rail-next-step"
              title={railNextStep.title}
              description={railNextStep.description}
              actionLabel={railNextStep.actionLabel}
              onAction={railNextStep.onAction}
              disabled={busy}
            />
          ) : null}
          <section
            className={workspaceStyles.surface}
            aria-label={t('subscriptions.page.summary', { defaultValue: 'Subscription summary' })}
          >
            <div className="border-b border-divider px-4 py-3">
              <h2 className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
                {t('subscriptions.page.summary', { defaultValue: 'Subscription summary' })}
              </h2>
            </div>
            <dl className="divide-y divide-divider px-4 text-[13px]">
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.customer', { defaultValue: 'Customer' })}</dt>
                <dd className="min-w-0 truncate text-right font-medium text-foreground">{partnerSummary}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.state')}</dt>
                <dd className="min-w-0 truncate text-right font-medium text-foreground">{stateBadge.label}</dd>
              </div>
              {healthLabel ? (
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.health')}</dt>
                  <dd className="min-w-0 truncate text-right text-foreground">{healthLabel}</dd>
                </div>
              ) : null}
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.recurringMonthly')}</dt>
                <dd className="min-w-0 truncate text-right font-semibold tabular-nums text-foreground">{mrrLabel}</dd>
              </div>
              {subCurrencyCode ? (
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('common.currency', { defaultValue: 'Currency' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{subCurrencyCode}</dd>
                </div>
              ) : null}
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.dateStart')}</dt>
                <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                  {formatSubDate(subscription.dateStart ?? subscription.date_start)}
                </dd>
              </div>
              <div className="flex items-baseline justify-between gap-3 py-2.5">
                <dt className="shrink-0 text-muted-foreground">{t('subscriptions.subscriptions.columns.recurringNextDate')}</dt>
                <dd className="min-w-0 truncate text-right tabular-nums text-foreground">
                  {formatSubDate(subscription.recurringNextDate ?? subscription.recurring_next_date)}
                </dd>
              </div>
              {billingReady ? (
                <div className="flex items-baseline justify-between gap-3 py-2.5">
                  <dt className="shrink-0 text-muted-foreground">{t('subscriptions.page.unpaidInvoices', { defaultValue: 'Unpaid invoices' })}</dt>
                  <dd className="min-w-0 truncate text-right font-medium tabular-nums text-foreground">{unpaidInvoices.length}</dd>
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
                onClick={() => setActiveTab('lines')}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
              >
                <span className="truncate text-muted-foreground">{t('subscriptions.lines.title', { defaultValue: 'Lines' })}</span>
                <span className="shrink-0 font-medium tabular-nums text-foreground">{ownLines.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('amendments')}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
              >
                <span className="truncate text-muted-foreground">{t('subscriptions.amendments.title', { defaultValue: 'Amendments' })}</span>
                <span className="shrink-0 font-medium tabular-nums text-foreground">{ownAmendments.length}</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('billing')}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors hover:bg-muted/40"
              >
                <span className="truncate text-muted-foreground">{t('subscriptions.page.billing', { defaultValue: 'Invoices & payments' })}</span>
                <span className="shrink-0 font-medium tabular-nums text-foreground">
                  {billingReady ? invoices.length : '—'}
                </span>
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
          content: <div className="space-y-5">
            <section className="space-y-2 rounded-lg border p-4" data-testid="subscription-next-step">
              <h2 className="font-medium">{t('subscriptions.workflow.nextStep')}</h2>
              <p className="text-sm text-muted-foreground">{t(nextAction && !canAct(nextAction) ? 'subscriptions.workflow.operatorNeeded' : nextAction ? `subscriptions.workflow.next.${nextAction}` : state === 'closed' ? 'subscriptions.workflow.next.closed' : state === 'draft' && linesState.status === 'ready' && ownLines.length === 0 ? 'subscriptions.workflow.noLines' : !billingReady || linesState.status !== 'ready' ? 'subscriptions.workflow.next.verify' : 'subscriptions.workflow.next.scheduled')}</p>
              <Button variant="outline" size="sm" onClick={() => setActiveTab('billing')}>{t('subscriptions.workflow.reviewBilling')}</Button>
            </section>
            <SubscriptionLifecycleSummary subscription={subscription} amendments={ownAmendments} amendmentsState={amendmentsState} scope={{ organizationId: orgId, companyId: operatingCompanyId }} />
            <EntityDetail config={detailConfig} data={subscription} />
          </div>,
        },
        {
          id: 'lines',
          label: t('subscriptions.lines.title', { defaultValue: 'Lines' }),
          content: (
            <EntityView
              config={{ ...subscriptionLinesTableConfig(t), title: '', description: undefined }}
              data={ownLines}
              useCard={false}
            />
          ),
        },
        {
          id: 'amendments',
          label: t('subscriptions.amendments.title', { defaultValue: 'Amendments' }),
          content: amendmentsState.status !== 'ready' ? <SubscriptionSourceNotice state={amendmentsState} /> : (
            <div className="space-y-5">
              {activeCompanyReady && subscriptionsState.status === 'ready' && permissionsReady === true
                && checkPermission('subscription', 'read').allowed && checkPermission('subscription_amendment', 'read').allowed && (
                <SubscriptionAmendmentReview
                  key={subscriptionId}
                  scope={{ organizationId: orgId, companyId: operatingCompanyId }}
                  subscription={subscription}
                  amendments={ownAmendments}
                  lines={linesState.status === 'ready' && checkPermission('subscription_line', 'read').allowed ? ownLines : []}
                />
              )}
              <EntityView
                config={{ ...subscriptionAmendmentsTableConfig(t), title: '', description: undefined }}
                data={ownAmendments}
                useCard={false}
              />
            </div>
          ),
        },
        {
          id: 'billing',
          label: t('subscriptions.page.billing', { defaultValue: 'Invoices & payments' }),
          content:
            subscriptionHandoffsLoading({
              activeCompanyReady,
              companyId: operatingCompanyId,
              billingRunsPending: runsPending,
              billingRunsLoading: runsLoading,
              billingRunsError: runsError,
              accountMovesPending: movesPending,
              accountMovesLoading: movesLoading,
              accountMovesError: movesError,
            }) ? (
              <p role="status">{t('common.loading', { defaultValue: 'Loading…' })}</p>
            ) : (
              <CrossRecordLinks
                testIdPrefix="subscription-handoff"
                result={
                  runsError || movesError
                    ? { status: 'unavailable', links: [], reason: 'Linked billing records are unavailable' }
                    : billingLinks
                }
              />
            ),
        },
        {
          id: 'discussion',
          label: t('subscriptions.page.discussion', { defaultValue: 'Discussion' }),
          content: (
            <div className="grid gap-(--group-gap) lg:grid-cols-2" data-testid="subscription-discussion">
              <RecordChatter
                organizationId={organizationId}
                resModel="subscription"
                resId={id}
                recordTitle={label}
              />
              <RecordDocumentAttachments
                organizationId={orgId}
                resModel="subscription"
                resId={id}
                title={t('subscriptions.page.attachments', { defaultValue: 'Attachments' })}
              />
            </div>
          ),
        },
        {
          id: 'audit',
          label: t('businessHistory.title', { defaultValue: 'History & sources' }),
          content: <RecordAuditTab tableName="subscription" recordId={subscriptionId} />,
        },
      ]}
    />
    </CurrencyFormatProvider>
  );
}
