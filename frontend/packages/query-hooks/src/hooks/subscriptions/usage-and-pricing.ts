'use client';

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { stdbParamsToJson } from '@lumiere/erp-shared/stdb-params-json';
import { stdbBffCommandPost } from '@lumiere/stdb/commands';
import type {
  CreateSubscriptionBundleParams,
  CreateSubscriptionPriceTierParams,
  IngestSubscriptionUsageEventParams,
  SetSubscriptionCommitmentParams,
} from '@lumiere/stdb/types';
import { apiFetch, rqBigIntKey, type QueryRow } from '../../http';
import {
  invalidateUsageQueries,
  requireSelectedCompany,
} from './shared';

export function useIngestSubscriptionUsageEvent(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: IngestSubscriptionUsageEventParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'ingest_subscription_usage_event',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            params as object,
            'IngestSubscriptionUsageEventParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to ingest usage event');
    },
    onSuccess: async () => {
      await invalidateUsageQueries(qc, organizationId);
    },
  });
}

export function useRateSubscriptionUsageEvents(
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
        'rate_subscription_usage_events',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            {
              limit: Number(params.limit ?? 100),
              fallbackUnitPrice:
                params.fallbackUnitPrice != null &&
                String(params.fallbackUnitPrice) !== ''
                  ? Number(params.fallbackUnitPrice)
                  : undefined,
            },
            'RateSubscriptionUsageEventsParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to rate usage events');
    },
    onSuccess: async () => {
      await invalidateUsageQueries(qc, organizationId);
    },
  });
}

export function useCreateSubscriptionPriceTier(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateSubscriptionPriceTierParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_subscription_price_tier',
        {
          companyId: requireSelectedCompany(companyId),
          params: stdbParamsToJson(
            params as object,
            'CreateSubscriptionPriceTierParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create price tier');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-price-tiers', rqBigIntKey(organizationId)],
      }),
  });
}

export function useSetSubscriptionCommitment(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<
    void,
    Error,
    { subscriptionId: bigint; params: SetSubscriptionCommitmentParams }
  >({
    mutationFn: async ({ subscriptionId, params }) => {
      const { urlPath, init } = stdbBffCommandPost(
        'set_subscription_commitment',
        {
          companyId: requireSelectedCompany(companyId),
          subscriptionId: subscriptionId,
          params: stdbParamsToJson(
            params as object,
            'SetSubscriptionCommitmentParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to set commitment');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-commitments', rqBigIntKey(organizationId)],
      }),
  });
}

export function useCreateSubscriptionBundle(
  organizationId: bigint,
  companyId?: bigint,
) {
  const qc = useQueryClient();
  return useMutation<void, Error, CreateSubscriptionBundleParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost(
        'create_subscription_bundle',
        {
          companyId: requireSelectedCompany(companyId),
          params: stdbParamsToJson(
            params as object,
            'CreateSubscriptionBundleParams',
          ),
        },
      );
      const r = await apiFetch(urlPath, init);
      if (!r.ok) throw new Error('Failed to create bundle');
    },
    onSuccess: () =>
      qc.invalidateQueries({
        queryKey: ['subscription-bundles', rqBigIntKey(organizationId)],
      }),
  });
}
