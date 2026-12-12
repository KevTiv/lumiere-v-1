'use client';

import { AskAboutWorkspaceRecord } from '../../../../../components/ask-about-record-button';
import { useCallback, useMemo, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import {
  Button,
  EntityDetail,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
  FormModal,
  MissingOrganization,
  RecordAuditTab,
  RecordChatter,
  RecordPage,
  StatusBar,
  buildModuleTabHref,
  mergeFieldDefaultValues,
  mergeSelectOptionsForFields,
  posFormConfigs,
  type FormConfig,
} from '@lumiere/ui';
import { Badge } from '@lumiere/ui/components/badge';
import { PageSkeleton, Skeleton } from '@lumiere/ui/components/skeleton';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import {
  useComputePosSessionTotals,
  useOpenPosSession,
  usePosConfigs,
  usePosSessions,
} from '@lumiere/query-hooks/hooks/pos';
import { useDefaultOperatingCompanyBigInt } from '@lumiere/query-hooks/hooks/use-operating-company';
import type { PosConfig, PosSession } from '@lumiere/stdb/types';
import { usePosModuleSubscription } from '@/lib/module-subscription-hooks';
import { useRecordNavigation } from '@/hooks/use-record-navigation';
import { hasValidOrganizationId, orgBigInts } from '@/lib/org-scoped';
import { ModuleDataNotice } from '@lumiere/ui/pages/module-data-notice';
import { PosSessionOrders } from '../../pos-session-orders';
import { SessionOrders } from './session-orders';
import { isPosSessionOpen, posSessionCanClose, posSessionStatusBar } from '../../pos-session';
import { drawerSummary } from '../../pos-effects';
import { CloseSessionForm, DrawerReview } from '../../pos-drawer-actions';
import { DrawerMethods } from './drawer-methods';
import { posSessionOwner } from '../../pos-checkout';

interface PosSessionPageClientProps {
  sessionId: string;
  initialSessions?: PosSession[];
  initialConfigs?: PosConfig[];
  organizationId?: number;
}

type Row = Record<string, unknown>;

const TAB_IDS = ['overview', 'orders', 'discussion', 'audit'] as const;
type TabId = (typeof TAB_IDS)[number];

export function PosSessionPageClient(props: PosSessionPageClientProps) {
  if (!hasValidOrganizationId(props.organizationId)) {
    return <MissingOrganization />;
  }
  return <PosSessionPageLoaded {...props} organizationId={props.organizationId} />;
}

function PosSessionPageLoaded({
  sessionId,
  initialSessions,
  initialConfigs,
  organizationId,
}: PosSessionPageClientProps & { organizationId: number }) {
  usePosModuleSubscription();
  const { t } = useTranslation();
  const { identity, activeCompanyReady } = useErpSession();
  const { permissionsReady, checkPermission } = useRBAC();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { orgId } = orgBigInts(organizationId);
  const operatingCompanyId = useDefaultOperatingCompanyBigInt(organizationId) ?? undefined;

  const configRead = usePosConfigs(orgId, initialConfigs);
  const sessionRead = usePosSessions(orgId, initialSessions);
  const configs = useMemo(() => (configRead.data ?? []).filter((config) =>
    activeCompanyReady && operatingCompanyId != null && parseStrictU64(config.organizationId) === orgId && parseStrictU64(config.companyId) === operatingCompanyId,
  ), [configRead.data, activeCompanyReady, operatingCompanyId, orgId]);
  const sessions = useMemo(() => (sessionRead.data ?? []).filter((row) =>
    parseStrictU64(row.organizationId) === orgId && configs.some((config) => String(config.id) === String(row.configId)),
  ), [sessionRead.data, configs, orgId]);
  const canReadOrders = permissionsReady === true && checkPermission('pos_order', 'read').allowed;
  const canWrite = permissionsReady !== false && checkPermission('pos_session', 'write').allowed;
  const canClose = canWrite && checkPermission('pos_session', 'close').allowed;
  const canOpen = permissionsReady !== false && checkPermission('pos_session', 'create').allowed;
  const computeTotals = useComputePosSessionTotals(orgId);
  const openSession = useOpenPosSession(orgId);

  const [closingId, setClosingId] = useState<string>();
  const [opening, setOpening] = useState(false);
  const [openError, setOpenError] = useState<string | null>(null);

  const session = useMemo(
    () => sessions.find((row) => String(row.id) === sessionId),
    [sessions, sessionId],
  );
  const configName = useMemo(() => {
    const id = String(session?.configId ?? '');
    const config = (configs as unknown as Row[]).find((row) => String(row.id) === id);
    return String(config?.name ?? id);
  }, [configs, session]);

  const navigation = useRecordNavigation<Row>({
    rows: sessions as unknown as Row[],
    currentId: sessionId,
    basePath: '/pos/sessions',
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

  if (sessionRead.error || configRead.error) {
    return (
      <Empty data-testid="pos-session-page-unavailable">
        <EmptyHeader>
          <EmptyTitle>{t('pos.session.unavailable', { defaultValue: 'Session could not be loaded' })}</EmptyTitle>
          <EmptyDescription>{(sessionRead.error ?? configRead.error)?.message}</EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" onClick={() => { void sessionRead.refetch(); void configRead.refetch(); }}>
            {t('common.retry', { defaultValue: 'Retry' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }
  if (!session) {
    if (!activeCompanyReady || sessionRead.isLoading || configRead.isLoading) {
      return (
        <PageSkeleton
          kind="record"
          aria-label={t('common.loading')}
          data-testid="pos-session-page-loading"
        />
      );
    }
    return (
      <Empty data-testid="pos-session-page-not-found">
        <EmptyHeader>
          <EmptyTitle>{t('pos.session.notFound', { defaultValue: 'Session not found' })}</EmptyTitle>
          <EmptyDescription>
            {t('pos.session.notFoundHint', { defaultValue: 'It may have been deleted, or belong to another organization.' })}
          </EmptyDescription>
        </EmptyHeader>
        <EmptyContent>
          <Button variant="outline" render={<Link href={buildModuleTabHref('pos', 'admin')} />} nativeButton={false}>
            {t('pos.session.backToSessions', { defaultValue: 'Back to sessions' })}
          </Button>
        </EmptyContent>
      </Empty>
    );
  }

  const id = BigInt(sessionId);
  const label = String(session.name || '').trim() || `#${sessionId}`;
  const status = posSessionStatusBar(session, t);
  const open = isPosSessionOpen(session);
  const drawer = drawerSummary(session);
  const config = configs.find((row) => String(row.id) === String(session.configId));
  const canCount = !!config && posSessionCanClose(session, config);
  const canCloseThisSession = canClose && canCount && posSessionOwner(session, identity);
  const currencyId = config?.currencyId;

  const configId = String(session.configId ?? '');
  const openForm: FormConfig = mergeFieldDefaultValues(
    mergeSelectOptionsForFields(posFormConfigs(t).openSession, {
      configId: [{ value: configId, label: configName || configId }],
    }),
    { configId },
  );

  const detailConfig = {
    mode: 'detail' as const,
    sections: [
      {
        id: 'session',
        fields: [
          { key: 'configName', label: t('pos.admin.sessions.columns.configId') },
          { key: 'state', label: t('pos.admin.sessions.columns.state') },
          { key: 'orderCount', label: t('pos.admin.sessions.columns.orderCount'), type: 'number' as const },
          { key: 'startAt', label: t('pos.session.startAt', { defaultValue: 'Opened' }), type: 'datetime' as const },
          { key: 'stopAt', label: t('pos.session.stopAt', { defaultValue: 'Closed' }), type: 'datetime' as const },
          { key: 'cashRegisterBalanceStart', label: t('pos.session.cashStart', { defaultValue: 'Opening cash' }), type: 'currency' as const, currencyKey: 'currencyId' },
          ...('expected' in drawer ? [
            { key: 'cashRegisterTotalEntryEncoding', label: t('pos.session.netCash', { defaultValue: 'Net cash payments' }), type: 'currency' as const, currencyKey: 'currencyId' },
            { key: 'expectedCash', label: t('pos.session.expectedCash', { defaultValue: 'Expected drawer cash' }), type: 'currency' as const, currencyKey: 'currencyId' },
          ] : []),
          { key: 'countedCash', label: t('pos.session.cashEnd', { defaultValue: 'Counted cash' }), type: 'currency' as const, currencyKey: 'currencyId' },
          ...(drawer.status === 'closed' ? [
            { key: 'variance', label: t('pos.session.variance', { defaultValue: 'Cash variance' }), type: 'currency' as const, currencyKey: 'currencyId' },
          ] : []),
        ],
      },
    ],
  };

  return (
    <>
      <RecordPage
        testIdPrefix="pos-session"
        breadcrumbs={[
          { label: t('nav.pos', { defaultValue: 'Point of sale' }), href: '/pos' },
          { label: t('pos.admin.sessions.title'), href: buildModuleTabHref('pos', 'admin') },
          { label },
        ]}
        title={label}
        subtitle={configName || undefined}
        badge={<Badge variant={open ? 'default' : 'secondary'}>{status.steps.find((step) => step.id === status.current)?.label ?? ''}</Badge>}
        statusBar={<StatusBar steps={status.steps} current={status.current} />}
        navigation={navigation}
        actions={
          <>
            <AskAboutWorkspaceRecord actionKey="pos.session.open" recordId={sessionId}
              companyId={operatingCompanyId} label={label} activeTab={activeTab} />
            {open ? (
              <>
                {canWrite && canCount ? <Button
                  variant="outline"
                  size="sm"
                  disabled={computeTotals.isPending}
                  data-testid="pos-session-compute-totals"
                  onClick={() =>
                    void computeTotals.mutateAsync(id).catch((error: unknown) =>
                      showWorkflowToast({
                        kind: 'error',
                        title: t('pos.admin.forms.computeTotals.title'),
                        description: error instanceof Error ? error.message : String(error),
                      }),
                    )
                  }
                >
                  {t('pos.admin.forms.computeTotals.title')}
                </Button> : null}
                {canCloseThisSession ? <Button size="sm" data-testid="pos-session-close" onClick={() => setClosingId(sessionId)}>
                  {t('pos.admin.forms.closeSession.title')}
                </Button> : null}
              </>
            ) : configId && canOpen ? (
              <Button variant="outline" size="sm" data-testid="pos-session-open-new" onClick={() => setOpening(true)}>
                {t('pos.session.openNew', { defaultValue: 'Open a new session' })}
              </Button>
            ) : null}
          </>
        }
        activeTab={activeTab}
        onTabChange={setActiveTab}
        tabs={[
          {
            id: 'overview',
            label: t('common.overview', { defaultValue: 'Overview' }),
            content: (
              <div className="space-y-4">
                {config && operatingCompanyId && (
                  <DrawerReview key={`${sessionId}:${identity}`} session={session} config={config}
                    organizationId={orgId} companyId={operatingCompanyId} />
                )}
                <EntityDetail config={detailConfig} data={{
                  ...session, configName, currencyId,
                  countedCash: status.current === 'closed' ? session.cashRegisterBalanceEndReal : null,
                  expectedCash: 'expected' in drawer ? drawer.expected : null,
                  variance: drawer.status === 'closed' ? drawer.variance : null,
                }} />
                {drawer.status === 'legacy' || drawer.status === 'unknown' ? (
                  <p className="text-sm text-muted-foreground" data-testid="pos-session-drawer-notice">
                    {drawer.status === 'legacy'
                      ? t('pos.session.legacyDrawer', { defaultValue: 'This historical session has no verified cash breakdown.' })
                      : t('pos.session.unverifiedDrawer', { defaultValue: 'The cash breakdown could not be verified. Review the session audit.' })}
                  </p>
                ) : null}
                {drawer.status === 'closed' && drawer.methods.length > 0 && operatingCompanyId ? (
                  <DrawerMethods
                    organizationId={orgId}
                    companyId={operatingCompanyId}
                    currencyId={currencyId}
                    methods={drawer.methods}
                    showNames={permissionsReady !== false && checkPermission('pos_payment_method', 'read').allowed}
                  />
                ) : null}
              </div>
            ),
          },
          {
            id: 'orders',
            label: t('pos.session.orders', { defaultValue: 'Orders' }),
            content: activeTab === 'orders' && operatingCompanyId ? (
              !permissionsReady ? <Skeleton className="h-40 w-full" /> : !canReadOrders ? (
                <ModuleDataNotice state={{ status: 'denied' }} />
              ) : (
                <div className="space-y-3">
                  <Button size="sm" variant="outline" nativeButton={false}
                    render={<Link href={searchParams.get('view') === 'hourly' ? '?tab=orders' : '?tab=orders&view=hourly'} />}>
                    {searchParams.get('view') === 'hourly'
                      ? t('pos.orders.details', { defaultValue: 'Order details' })
                      : t('pos.orders.hourlySales', { defaultValue: 'Hourly sales' })}
                  </Button>
                  {searchParams.get('view') === 'hourly' ? (
                    <PosSessionOrders
                      showHourly
                      key={`${orgId}:${operatingCompanyId}:${id}`}
                      scope={{ organizationId: orgId, companyId: operatingCompanyId, sessionId: id, configId: parseStrictU64(configId) ?? 0n }}
                      currencyId={currencyId}
                      orderIds={session.orderIds ?? session.order_ids}
                      orderCount={session.orderCount ?? session.order_count}
                    />
                  ) : (
                    <SessionOrders key={`${orgId}:${operatingCompanyId}:${id}`}
                      organizationId={orgId} companyId={operatingCompanyId} session={session} currencyId={currencyId} />
                  )}
                </div>
              )
            ) : null,
          },
          {
            id: 'discussion',
            label: t('pos.session.discussion', { defaultValue: 'Discussion' }),
            content: (
              <div className="max-w-2xl" data-testid="pos-session-discussion">
                <RecordChatter organizationId={organizationId} resModel="pos_session" resId={id} recordTitle={label} />
              </div>
            ),
          },
          {
            id: 'audit',
            label: t('common.audit', { defaultValue: 'Audit' }),
            content: <RecordAuditTab tableName="pos_session" recordId={sessionId} />,
          },
        ]}
      />

      {opening && canOpen ? (
        <FormModal
          open
          onOpenChange={(next) => {
            if (!next) {
              setOpening(false);
              setOpenError(null);
            }
          }}
          config={openForm}
          isPending={openSession.isPending}
          closeOnSubmit={false}
          submitError={openError}
          onSubmit={async (formData) => {
            setOpenError(null);
            try {
              await openSession.mutateAsync({ configId, openingBalance: Number(formData.openingBalance) || 0 });
              setOpening(false);
            } catch (error) {
              setOpenError(error instanceof Error ? error.message : String(error));
            }
          }}
        />
      ) : null}

      {closingId === sessionId && canCloseThisSession && config && operatingCompanyId && (
        <CloseSessionForm key={`${sessionId}:${identity}`} session={session} config={config}
          organizationId={orgId} companyId={operatingCompanyId} dismiss={() => setClosingId(undefined)} />
      )}
    </>
  );
}
