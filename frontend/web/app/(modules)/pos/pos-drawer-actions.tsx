'use client';

import { useState } from 'react';
import { useTranslation } from '@lumiere/i18n';
import { useErpSession } from '@lumiere/erp-session';
import { parseStrictU64 } from '@lumiere/erp-shared/u64';
import { UnresolvedOperationEffectError } from '@lumiere/query-hooks/hooks/operation-effect';
import { useClosePosSession, usePosDrawerChange } from '@lumiere/query-hooks/hooks/pos';
import {
  canCountDrawer,
  canReviewDrawer,
  cashVarianceLimit,
  drawerDecision,
  drawerVariance,
  posActorHex,
  type DrawerDecision,
} from '@lumiere/query-hooks/hooks/pos-drawer';
import type { PosConfig, PosSession } from '@lumiere/stdb/types';
import { Button, FormModal, useCurrencyFormat, type FormConfig } from '@lumiere/ui';
import { storedNumericValue } from '@lumiere/ui/lib/numeric-format';
import { useRBAC } from '@lumiere/ui/lib/rbac-context';
import { showWorkflowToast } from '@lumiere/ui/lib/workflow-toast';
import { drawerSummary } from './pos-effects';
import { posSessionOwner } from './pos-checkout';
import { closingCashAmount } from './pos-cash-review';
import { canManageDrawer } from './pos-session';

type Register = { organizationId: bigint; companyId: bigint; config: PosConfig };
type Session = Register & { session: PosSession };

function useDrawerForm({ organizationId, companyId, config }: Register) {
  const { t } = useTranslation();
  const { codeFor } = useCurrencyFormat();
  const { identity, activeCompanyId, activeCompanyReady } = useErpSession();
  const rbac = useRBAC();
  const { permissionsReady, checkPermission } = rbac;
  const mutation = usePosDrawerChange(organizationId, companyId);
  const ready =
    !!identity &&
    activeCompanyReady &&
    parseStrictU64(activeCompanyId) === companyId &&
    permissionsReady !== false;
  const manager = ready && canManageDrawer(rbac);
  const canClose = ready && checkPermission('pos_session', 'close').allowed;
  const [unresolved, setUnresolved] = useState(false);
  const stale = t('pos.drawer.stale', {
    defaultValue: 'The drawer changed or is unavailable. Refresh before continuing.',
  });
  async function submit(action: () => Promise<unknown>) {
    if (unresolved || mutation.isPending) throw new Error(stale);
    try {
      await action();
    } catch (error) {
      if (error instanceof UnresolvedOperationEffectError) {
        setUnresolved(true);
        throw new Error(
          t('pos.drawer.unconfirmed', {
            defaultValue: 'Could not confirm the result. Refresh the session before trying again.',
          }),
        );
      }
      throw new Error(stale);
    }
  }
  return {
    identity,
    currency: codeFor(config.currencyId),
    mutation,
    submit,
    stale,
    unresolved,
    manager,
    canCount: canClose && checkPermission('pos_session', 'write').allowed,
    canReview: canClose && manager,
  };
}

function DrawerFigures({
  expected,
  counted,
  limit,
  currencyId,
  preview,
}: {
  expected: number;
  counted?: number | null;
  limit?: number;
  currencyId: bigint;
  preview?: boolean;
}) {
  const { t } = useTranslation();
  const { money } = useCurrencyFormat();
  const check = counted != null && counted >= 0 ? drawerVariance(counted, expected, limit ?? 0) : null;
  return (
    <div className="space-y-2 text-sm" aria-live="polite">
      <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 tabular-nums">
        <dt>{t('pos.session.expectedCash')}</dt>
        <dd>{money(expected, currencyId)}</dd>
        {check && counted != null && (
          <>
            <dt>{t('pos.session.cashEnd')}</dt>
            <dd>{money(counted, currencyId)}</dd>
            <dt>{t('pos.session.variance')}</dt>
            <dd>{money(check.variance, currencyId)}</dd>
          </>
        )}
        {limit != null && (
          <>
            <dt>{t('pos.drawer.limit', { defaultValue: 'Cash variance limit' })}</dt>
            <dd>{money(limit, currencyId)}</dd>
          </>
        )}
      </dl>
      {preview && limit != null && check?.needsReview && (
        <p>
          {t('pos.drawer.aboveLimit', {
            defaultValue: 'A different manager must approve this count. Sales will pause until review.',
          })}
        </p>
      )}
    </div>
  );
}

export function CloseSessionForm(props: Session & { dismiss: () => void; reviewedCount?: number }) {
  const { t } = useTranslation();
  const { organizationId, companyId, session, config, dismiss, reviewedCount } = props;
  const form = useDrawerForm(props);
  const legacy = useClosePosSession(organizationId, companyId);
  const [baseline] = useState({ session, config });
  const drawer = drawerSummary(baseline.session);
  const limit = cashVarianceLimit(baseline.config);
  const integrated = typeof limit === 'number';
  const expected = drawer.status === 'open' ? drawer.expected : undefined;
  const current =
    form.canCount &&
    posSessionOwner(session, form.identity) &&
    canCountDrawer(session, config) &&
    String(session.id) === String(baseline.session.id) &&
    String(session.configId) === String(baseline.session.configId) &&
    drawerDecision(baseline.session)?.requestId === drawerDecision(session)?.requestId &&
    baseline.session.orderCount === session.orderCount &&
    baseline.session.cashRegisterTotalEntryEncoding === session.cashRegisterTotalEntryEncoding &&
    cashVarianceLimit(config) === limit &&
    limit !== null &&
    (!integrated || expected != null);

  const fields: FormConfig['sections'][number]['fields'] = [
    {
      id: 'closing-balance',
      type: 'money',
      currency: form.currency,
      name: 'closingBalance',
      defaultValue: reviewedCount,
      label: t('pos.admin.forms.fields.closingBalance'),
      required: true,
      validation: { min: 0 },
    },
  ];
  if (integrated)
    fields.push({
      id: 'variance-reason',
      type: 'textarea',
      name: 'varianceReason',
      label: t('pos.drawer.reason', { defaultValue: 'Reason for the difference' }),
      description: t('pos.drawer.reasonHint', {
        defaultValue: 'Required whenever counted and expected cash differ.',
      }),
      validation: { maxLength: 500 },
    });
  return (
    <FormModal
      open
      draft={false}
      onOpenChange={(open) => !open && dismiss()}
      isPending={legacy.isPending || form.mutation.isPending}
      submissionDisabled={!current || form.unresolved}
      submitError={!current ? form.stale : null}
      showSubmitSuccessToast={false}
      config={{
        id: 'pos-close-session-page',
        title: t('pos.admin.forms.closeSession.title'),
        description: session.name,
        submitLabel: integrated
          ? t('pos.drawer.submit', { defaultValue: 'Submit count' })
          : t('pos.admin.forms.closeSession.submit'),
        sections: [{ id: 'session', fields }],
      }}
      renderPreview={(values) =>
        expected != null ? (
          <DrawerFigures
            preview
            expected={expected}
            counted={closingCashAmount(values.closingBalance)}
            limit={limit ?? undefined}
            currencyId={config.currencyId}
          />
        ) : null
      }
      onSubmit={async (values) => {
        const counted = closingCashAmount(values.closingBalance);
        if (!current || form.unresolved) throw new Error(form.stale);
        if (counted == null) {
          throw new Error(t('pos.cash.invalidClose', { defaultValue: 'Enter a valid non-negative counted balance.' }));
        }
        if (reviewedCount != null && counted !== reviewedCount) {
          throw new Error(t('pos.cash.changed', { defaultValue: 'The count changed. Return to Cash review to check the revised amount.' }));
        }
        if (limit === undefined) {
          await form.submit(() => legacy.mutateAsync({ sessionId: session.id, closingBalance: counted }));
          return;
        }
        if (limit == null || expected == null) throw new Error(form.stale);
        const { variance, needsReason, needsReview } = drawerVariance(counted, expected, limit);
        const reason = String(values.varianceReason ?? '').trim();
        if (needsReason && !reason)
          throw new Error(
            t('pos.drawer.reasonRequired', {
              defaultValue: 'Explain the cash difference before submitting.',
            }),
          );
        const decision: DrawerDecision = {
          status: needsReview ? 'pending' : 'closed',
          requestId: crypto.randomUUID(),
          counted,
          expected: Number(expected.toFixed(6)),
          limit,
          variance,
          reason,
          requestedBy: posActorHex(form.identity),
        };
        await form.submit(() =>
          form.mutation.mutateAsync({
            kind: 'request',
            sessionId: session.id,
            configId: config.id,
            orderCount: session.orderCount,
            previousId: drawerDecision(baseline.session)?.requestId,
            decision,
          }),
        );
        if (needsReview)
          showWorkflowToast({
            kind: 'info',
            title: t('pos.drawer.pending', { defaultValue: 'Awaiting manager review' }),
          });
      }}
    />
  );
}

export function VarianceLimitForm(props: Register & { dismiss: () => void; busy: boolean }) {
  const { t } = useTranslation();
  const { config, dismiss, busy } = props;
  const form = useDrawerForm(props);
  const [previous] = useState(() => cashVarianceLimit(config));
  const ready = !busy && form.manager && previous != null && previous === cashVarianceLimit(config);
  return (
    <FormModal
      open
      draft={false}
      onOpenChange={(open) => !open && dismiss()}
      isPending={form.mutation.isPending}
      submissionDisabled={!ready || form.unresolved}
      submitError={ready ? null : form.stale}
      config={{
        id: 'pos-variance-limit',
        title: t('pos.drawer.limit', { defaultValue: 'Cash variance limit' }),
        description: config.name,
        sections: [
          {
            id: 'limit',
            fields: [
              {
                id: 'variance-limit',
                type: 'money',
                currency: form.currency,
                name: 'limit',
                required: true,
                validation: { min: 0 },
                defaultValue: previous ?? undefined,
                label: t('pos.drawer.maximum', { defaultValue: 'Maximum difference without approval' }),
                description: t('pos.drawer.limitHint', {
                  defaultValue: 'Applies to shortages and overages. Zero requires approval for every difference.',
                }),
              },
            ],
          },
        ],
      }}
      onSubmit={async (values) => {
        const limit = storedNumericValue(values.limit);
        if (!ready || previous == null || limit == null || limit < 0 || form.unresolved)
          throw new Error(form.stale);
        await form.submit(() =>
          form.mutation.mutateAsync({ kind: 'limit', configId: config.id, previous, limit }),
        );
      }}
    />
  );
}

export function DrawerReview(props: Session) {
  const { t } = useTranslation();
  const { session, config } = props;
  const form = useDrawerForm(props);
  const [review, setReview] = useState<{ pending: DrawerDecision; approve: boolean } | null>(null);
  const decision = drawerDecision(session);
  if (decision === null || (decision === undefined && cashVarianceLimit(config) === null))
    return <p role="alert">{form.stale}</p>;
  if (decision === undefined) return null;
  const allowed =
    form.canReview && canReviewDrawer(decision, form.identity) && cashVarianceLimit(config) === decision.limit;
  const approve = t('pos.drawer.approve', { defaultValue: 'Approve and close' });
  const reject = t('pos.drawer.reject', { defaultValue: 'Reject and reopen' });
  const headings = {
    pending: t('pos.drawer.pending', { defaultValue: 'Awaiting manager review' }),
    rejected: t('pos.drawer.rejected', { defaultValue: 'Count rejected. Recount the drawer.' }),
    approved: t('pos.drawer.approved', { defaultValue: 'Manager approved the count' }),
    closed: t('pos.drawer.closed', { defaultValue: 'Count within the approval limit' }),
  };
  return (
    <section className="space-y-3 rounded-(--panel-radius) border p-(--panel-padding)" data-testid="pos-drawer-decision">
      <h3 className="font-semibold">{headings[decision.status]}</h3>
      <DrawerFigures {...decision} currencyId={config.currencyId} />
      {decision.reason && (
        <p className="break-words text-sm">
          <strong>{t('pos.drawer.reason', { defaultValue: 'Reason for the difference' })}</strong>{' '}
          {decision.reason}
        </p>
      )}
      {decision.reviewReason && (
        <p className="break-words text-sm">
          <strong>{t('pos.drawer.reviewReason', { defaultValue: 'Review note' })}</strong> {decision.reviewReason}
        </p>
      )}
      {allowed && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => setReview({ pending: decision, approve: true })}>
            {approve}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setReview({ pending: decision, approve: false })}>
            {reject}
          </Button>
        </div>
      )}
      {allowed && review && review.pending.requestId === decision.requestId && (
        <FormModal
          open
          draft={false}
          onOpenChange={(open) => !open && setReview(null)}
          isPending={form.mutation.isPending}
          submissionDisabled={form.unresolved}
          config={{
            id: 'pos-review-count',
            title: review.approve ? approve : reject,
            description: `${session.name} · ${review.pending.reason}`,
            submitLabel: review.approve ? approve : reject,
            sections: [
              {
                id: 'review',
                fields: [
                  {
                    id: 'review-reason',
                    type: 'textarea',
                    name: 'reviewReason',
                    required: !review.approve,
                    label: t('pos.drawer.reviewReason', { defaultValue: 'Review note' }),
                    validation: { maxLength: 500 },
                  },
                ],
              },
            ],
          }}
          renderPreview={() => <DrawerFigures {...review.pending} currencyId={config.currencyId} />}
          onSubmit={async (values) => {
            const reason = String(values.reviewReason ?? '').trim();
            if (!review.approve && !reason)
              throw new Error(
                t('pos.drawer.rejectReason', { defaultValue: 'Explain why the cashier needs to recount.' }),
              );
            await form.submit(() =>
              form.mutation.mutateAsync({
                kind: 'review',
                sessionId: session.id,
                configId: config.id,
                ...review,
                actor: posActorHex(form.identity),
                reason,
              }),
            );
          }}
        />
      )}
    </section>
  );
}
