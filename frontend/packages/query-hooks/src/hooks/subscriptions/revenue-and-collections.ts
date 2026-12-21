'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { stdbParamsToJson } from '@lumiere/erp-shared/stdb-params-json';
import { stdbBffCommandPost } from '@lumiere/stdb/commands';
import type {
  CreateDeferredRevenueScheduleParams,
  CreateRevenueRecognitionRuleParams,
  CreateSubscriptionPaymentIntentParams,
  RecognizeDeferredRevenueParams,
} from '@lumiere/stdb/types';
import { apiFetch, rqBigIntKey, type QueryRow } from '../../http';
import { invalidateStdbQueryResources } from '../stdb';
import {
  invalidateCollections,
  requireSelectedCompany,
} from './shared';

export function useCreateDeferredRevenueSchedule(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateDeferredRevenueScheduleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_deferred_revenue_schedule',
        {
          companyId: requireSelectedCompany(companyId),
          params: stdbParamsToJson(
            params as object,
            'CreateDeferredRevenueScheduleParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create deferred revenue schedule');
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({
          queryKey: ['deferred-revenue-schedules', rqBigIntKey(organizationId)],
        }),
        qc.invalidateQueries({
          queryKey: ['deferred-revenue-lines', rqBigIntKey(organizationId)],
        }),
      ]);
    },
  });
}

export function useRecognizeDeferredRevenue(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { lineId: bigint; params: RecognizeDeferredRevenueParams }
  >({
    mutationFn: async ({ lineId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'recognize_deferred_revenue',
        {
          companyId: requireSelectedCompany(companyId),
          lineId: lineId,
          params: stdbParamsToJson(
            params as object,
            'RecognizeDeferredRevenueParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to recognize deferred revenue');
    },
    onSuccess: async () => {
      invalidateStdbQueryResources(qc, organizationId, [
        'account-moves',
        'account-move-lines',
      ]);
      await Promise.all([
        qc.invalidateQueries({
          queryKey: ['deferred-revenue-lines', rqBigIntKey(organizationId)],
        }),
        qc.invalidateQueries({
          queryKey: ['deferred-revenue-schedules', rqBigIntKey(organizationId)],
        }),
      ]);
    },
  });
}

export function useCreateRevenueRecognitionRule(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateRevenueRecognitionRuleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_revenue_recognition_rule',
        {
          companyId: requireSelectedCompany(companyId),
          params: stdbParamsToJson(
            params as object,
            'CreateRevenueRecognitionRuleParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create revenue recognition rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['revenue-recognition-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useActivateRevenueRecognitionRule(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { ruleId: bigint }>({
    mutationFn: async ({ ruleId }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'activate_revenue_recognition_rule',
        { companyId: requireSelectedCompany(companyId), ruleId: ruleId },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to activate rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['revenue-recognition-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useDeactivateRevenueRecognitionRule(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { ruleId: bigint }>({
    mutationFn: async ({ ruleId }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'deactivate_revenue_recognition_rule',
        { companyId: requireSelectedCompany(companyId), ruleId: ruleId },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to deactivate rule');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['revenue-recognition-rules', rqBigIntKey(organizationId)],
      }),
  });
}

export function useImportSubscriptionPlanCsv(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { csvData: string }>({
    mutationFn: async ({ csvData }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'import_subscription_plan_csv',
        { companyId: requireSelectedCompany(companyId), csvData: csvData },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok)
        throw new Error('Failed to import subscription plans from CSV');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
      }),
  });
}

export function useImportSubscriptionCsv(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { csvData: string }>({
    mutationFn: async ({ csvData }) => {
      const { urlPath, init } = stdbBffCommandPost('import_subscription_csv', {
        companyId: requireSelectedCompany(companyId),
        csvData: csvData,
      });
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to import subscriptions from CSV');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscriptions', rqBigIntKey(organizationId)],
      }),
  });
}

export function useAdvanceSubscriptionDunning(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params?: QueryRow }
  >({
    mutationFn: async ({ subscriptionId, params = {} }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'advance_subscription_dunning',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            {
              pastDueDays:
                params.pastDueDays != null
                  ? Number(params.pastDueDays)
                  : undefined,
              suspendAfterDays:
                params.suspendAfterDays != null
                  ? Number(params.suspendAfterDays)
                  : undefined,
            },
            'AdvanceSubscriptionDunningParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to advance dunning');
    },
    onSuccess: async () => {
      await invalidateCollections(qc, organizationId);
    },
  });
}

export function useRecordSubscriptionPaymentFailure(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params?: QueryRow }
  >({
    mutationFn: async ({ subscriptionId, params = {} }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'record_subscription_payment_failure',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            {
              invoiceMoveId:
                params.invoiceMoveId != null &&
                String(params.invoiceMoveId) !== ''
                  ? BigInt(String(params.invoiceMoveId))
                  : undefined,
              reason:
                params.reason != null && String(params.reason).trim() !== ''
                  ? String(params.reason)
                  : undefined,
              pastDueDays:
                params.pastDueDays != null
                  ? Number(params.pastDueDays)
                  : undefined,
            },
            'RecordSubscriptionPaymentFailureParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to record payment failure');
    },
    onSuccess: async () => {
      await invalidateCollections(qc, organizationId);
    },
  });
}

export function useRefreshSubscriptionExceptionFlags(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, { subscriptionId: bigint }>({
    mutationFn: async ({ subscriptionId }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'refresh_subscription_exception_flags',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to refresh exception flags');
    },
    onSuccess: async () => {
      await invalidateCollections(qc, organizationId);
    },
  });
}

export function useCreateSubscriptionPaymentIntent(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: CreateSubscriptionPaymentIntentParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_subscription_payment_intent',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            params as object,
            'CreateSubscriptionPaymentIntentParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create payment intent');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-payment-intents', rqBigIntKey(organizationId)],
      }),
  });
}
