'use client';

import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { decodeOperationDispatch } from '@lumiere/api-client';
import { type ClearablePatch } from '@lumiere/erp-shared/accounting-create-params';
import { withCompanyScope } from '@lumiere/erp-shared/org-scoped';
import { stdbParamsToJson } from '@lumiere/erp-shared/stdb-params-json';
import { stdbBffCommandPost } from '@lumiere/stdb/commands';
import type {
  AmendSubscriptionParams,
  CancelSubscriptionParams,
  CloseSubscriptionParams,
  CreateSubscriptionFromSaleOrderParams,
  CreateSubscriptionPlanParams,
  PauseSubscriptionParams,
  RenewSubscriptionParams,
  ResumeSubscriptionParams,
  UpdateSubscriptionPlanParams,
} from '@lumiere/stdb/types';
import { apiFetch, fetchQueryList, rqBigIntKey } from '../../http';
import { resolveExactRecordState } from '../exact-record-state';
import {
  executeOperationWithCanonicalReadback,
  requireResolvedOperationEffect,
  type ResolvedOperationEffectOutcome,
} from '../operation-effect';
import {
  executeSubscriptionRenewal,
  requireMatchingRenewalCommand,
  resolveSubscriptionRenewalEffect,
  type RenewalRequest,
  type SubscriptionRenewalEffectRef,
} from '../subscription-renewal';
import {
  invalidateSubscriptionLifecycle,
  requireSelectedCompany,
} from './shared';

export function useCreateSubscriptionPlan(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateSubscriptionPlanParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost('create_subscription_plan', {
        params: stdbParamsToJson(
          withCompanyScope(params, companyId),
          'CreateSubscriptionPlanParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create subscription plan');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCreateSubscriptionFromSaleOrder(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateSubscriptionFromSaleOrderParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_subscription_from_sale_order',
        {
          params: stdbParamsToJson(
            withCompanyScope(params, companyId),
            'CreateSubscriptionFromSaleOrderParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok)
        throw new Error('Failed to create subscription from sale order');
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({
          queryKey: ['subscriptions', rqBigIntKey(organizationId)],
        }),
        qc.invalidateQueries({
          queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
        }),
        qc.invalidateQueries({
          queryKey: ['subscription-lines', rqBigIntKey(organizationId)],
        }),
      ]);
    },
  });
}

export function useCreateSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  return useCreateSubscriptionFromSaleOrder(organizationId, companyId);
}

export function useActivateSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { subscriptionId: bigint }>({
    mutationFn: async ({ subscriptionId }) => {
      const { urlPath, init } = stdbBffCommandPost('activate_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to activate subscription');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscriptions', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCloseSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: CloseSubscriptionParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('close_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
        params: stdbParamsToJson(params as object, 'CloseSubscriptionParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to close subscription');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscriptions', rqBigIntKey(organizationId)],
      }),
  });
}

export function useAmendSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: AmendSubscriptionParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('amend_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
        params: stdbParamsToJson(params as object, 'AmendSubscriptionParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to amend subscription');
    },
    onSuccess: async () => {
      await invalidateSubscriptionLifecycle(qc, organizationId);
    },
  });
}

export function usePauseSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params?: PauseSubscriptionParams }
  >({
    mutationFn: async ({ subscriptionId, params = {} }) => {
      const { urlPath, init } = stdbBffCommandPost('pause_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
        params: stdbParamsToJson(params as object, 'PauseSubscriptionParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to pause subscription');
    },
    onSuccess: async () => {
      await invalidateSubscriptionLifecycle(qc, organizationId);
    },
  });
}

export function useResumeSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params?: ResumeSubscriptionParams }
  >({
    mutationFn: async ({ subscriptionId, params = {} }) => {
      const { urlPath, init } = stdbBffCommandPost('resume_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
        params: stdbParamsToJson(params as object, 'ResumeSubscriptionParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to resume subscription');
    },
    onSuccess: async () => {
      await invalidateSubscriptionLifecycle(qc, organizationId);
    },
  });
}

export function useRenewSubscription(
  organizationId: bigint,
  companyId?: bigint,
  actorIdentity?: string | null,
  admitted = true,
) {
  const qc = useQueryClient();
  const stamp = `${organizationId}:${companyId}:${actorIdentity ?? ''}:${admitted}`;
  const live = useRef({ stamp, mounted: false });
  if (live.current.stamp !== stamp) live.current = { stamp, mounted: false };
  const lifetime = live.current;
  useEffect(() => {
    lifetime.mounted = true;
    return () => { lifetime.mounted = false; };
  }, [lifetime]);
  return useMutation<
    ResolvedOperationEffectOutcome<SubscriptionRenewalEffectRef>,
    Error,
    { subscriptionId: bigint; params: RenewSubscriptionParams; request: RenewalRequest; reconcileOnly?: boolean }
  >({
    retry: false,
    mutationFn: async ({ subscriptionId, params, request, reconcileOnly }) => {
      const assertScope = () => {
        if (!admitted || !lifetime.mounted || live.current !== lifetime) throw new Error('Renewal actor, company or admission changed. The retained request has been kept.');
      };
      assertScope();
      const activeCompanyId = requireSelectedCompany(companyId);
      if (!actorIdentity) throw new Error('The authenticated actor is required for renewal recovery');
      const encodedParams = stdbParamsToJson(params as object, 'RenewSubscriptionParams');
      requireMatchingRenewalCommand(encodedParams, request);
      const resolveEffect = async () => {
        assertScope();
        const rows = await fetchQueryList('/api/query/subscription-amendments', 'Renewal history could not be verified');
        assertScope();
        return resolveSubscriptionRenewalEffect(rows, organizationId, activeCompanyId, subscriptionId, actorIdentity, request);
      };
      const outcome = await executeSubscriptionRenewal({
        resolveEffect,
        reconcileOnly,
        dispatch: async () => {
          assertScope();
          const { urlPath, init } = stdbBffCommandPost('renew_subscription', {
            companyId: activeCompanyId, subscriptionId,
            params: encodedParams,
          });
          return decodeOperationDispatch(await apiFetch(urlPath, init), 'Failed to renew subscription');
        },
        afterDispatch: async () => {
          await invalidateSubscriptionLifecycle(qc, organizationId);
        },
        readbackAttempts: 6, readbackDelayMs: 150,
      });
      assertScope();
      return outcome;
    },
  });
}

export function useCancelSubscription(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: CancelSubscriptionParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('cancel_subscription', {
        companyId: requireSelectedCompany(companyId),
        subscriptionId: subscriptionId,
        params: stdbParamsToJson(params as object, 'CancelSubscriptionParams'),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to cancel subscription');
    },
    onSuccess: async () => {
      await invalidateSubscriptionLifecycle(qc, organizationId);
    },
  });
}

export function useUpdateSubscriptionPlan(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { planId: bigint; params: ClearablePatch<UpdateSubscriptionPlanParams> }
  >({
    mutationFn: async ({ planId, params }) => {
      const { urlPath, init } = stdbBffCommandPost('update_subscription_plan', {
        companyId: requireSelectedCompany(companyId),
        planId: planId,
        params: stdbParamsToJson(
          params as object,
          'UpdateSubscriptionPlanParams',
        ),
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to update subscription plan');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
      }),
  });
}

export function useDeactivateSubscriptionPlan(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId }: { planId: bigint }) => {
      const selectedCompany = requireSelectedCompany(companyId);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveExactRecordState(
            await fetchQueryList('/api/query/subscription-plans', 'Failed to read subscription plan'),
            organizationId,
            planId,
            'subscription-plans',
            (row) => Boolean(row.isActive ?? row.is_active) === false,
            `/subscriptions?tab=plans&recordId=${planId}`,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost(
            'deactivate_subscription_plan',
            { companyId: selectedCompany, planId },
          );
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to deactivate subscription plan',
          );
        },
        afterDispatch: () =>
          qc.invalidateQueries({
            queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
          }),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  });
}

export function useActivateSubscriptionPlan(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ planId }: { planId: bigint }) => {
      const selectedCompany = requireSelectedCompany(companyId);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveExactRecordState(
            await fetchQueryList('/api/query/subscription-plans', 'Failed to read subscription plan'),
            organizationId,
            planId,
            'subscription-plans',
            (row) => Boolean(row.isActive ?? row.is_active) === true,
            `/subscriptions?tab=plans&recordId=${planId}`,
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost(
            'activate_subscription_plan',
            { companyId: selectedCompany, planId },
          );
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to activate subscription plan',
          );
        },
        afterDispatch: () =>
          qc.invalidateQueries({
            queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
          }),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  });
}
