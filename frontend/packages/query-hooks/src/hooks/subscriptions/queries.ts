'use client';

import { useQuery } from '@tanstack/react-query';
import type {
  DeferredRevenueLine,
  DeferredRevenueSchedule,
  RevenueRecognitionRule,
  Subscription,
  SubscriptionLine,
  SubscriptionPlan,
} from '@lumiere/stdb/types';
import { fetchQueryList, rqBigIntKey, type QueryRows } from '../../http';
import type { SubscriptionBillingRunProjection } from './billing-invoicing';

export function useSubscriptions(
  organizationId: bigint,
  initialData?: Subscription[],
) {
  return useQuery<Subscription[]>({
    queryKey: ['subscriptions', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscriptions',
        'Failed to fetch subscriptions',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionBillingRuns(
  organizationId: bigint,
  initialData?: SubscriptionBillingRunProjection[],
) {
  return useQuery<SubscriptionBillingRunProjection[]>({
    queryKey: ['subscription-billing-runs', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-billing-runs',
        'Failed to fetch subscription billing runs',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionPlans(
  organizationId: bigint,
  initialData?: SubscriptionPlan[],
) {
  return useQuery<SubscriptionPlan[]>({
    queryKey: ['subscription-plans', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-plans',
        'Failed to fetch subscription plans',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionLines(
  organizationId: bigint,
  initialData?: SubscriptionLine[],
) {
  return useQuery<SubscriptionLine[]>({
    queryKey: ['subscription-lines', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-lines',
        'Failed to fetch subscription lines',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionAmendments(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-amendments', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-amendments',
        'Failed to fetch subscription amendments',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useDeferredRevenueSchedules(
  organizationId: bigint,
  initialData?: DeferredRevenueSchedule[],
) {
  return useQuery<DeferredRevenueSchedule[]>({
    queryKey: ['deferred-revenue-schedules', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/deferred-revenue-schedules',
        'Failed to fetch deferred revenue schedules',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useDeferredRevenueLines(
  organizationId: bigint,
  initialData?: DeferredRevenueLine[],
) {
  return useQuery<DeferredRevenueLine[]>({
    queryKey: ['deferred-revenue-lines', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/deferred-revenue-lines',
        'Failed to fetch deferred revenue lines',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useRevenueRecognitionRules(
  organizationId: bigint,
  initialData?: RevenueRecognitionRule[],
) {
  return useQuery<RevenueRecognitionRule[]>({
    queryKey: ['revenue-recognition-rules', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/revenue-recognition-rules',
        'Failed to fetch revenue recognition rules',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionUsageEvents(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-usage-events', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-usage-events',
        'Failed to fetch usage events',
      ),
    staleTime: 15_000,
    initialData,
  });
}

export function useSubscriptionUsageCharges(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-usage-charges', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-usage-charges',
        'Failed to fetch usage charges',
      ),
    staleTime: 15_000,
    initialData,
  });
}

export function useSubscriptionRatingBacklog(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-rating-backlog', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-rating-backlog',
        'Failed to fetch rating backlog',
      ),
    staleTime: 10_000,
    initialData,
  });
}

export function useSubscriptionPriceTiers(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-price-tiers', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-price-tiers',
        'Failed to fetch price tiers',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionCommitments(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-commitments', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-commitments',
        'Failed to fetch commitments',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionBundles(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-bundles', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-bundles',
        'Failed to fetch bundles',
      ),
    staleTime: 30_000,
    initialData,
  });
}

export function useSubscriptionCollections(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-collections', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-collections',
        'Failed to fetch collections',
      ),
    staleTime: 15_000,
    initialData,
  });
}

export function useSubscriptionEntitlements(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-entitlements', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-entitlements',
        'Failed to fetch entitlements',
      ),
    staleTime: 15_000,
    initialData,
  });
}

export function useSubscriptionPastDue(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-past-due', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-past-due',
        'Failed to fetch past-due queue',
      ),
    staleTime: 10_000,
    initialData,
  });
}

export function useSubscriptionDueToBill(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-due-to-bill', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-due-to-bill',
        'Failed to fetch due-to-bill queue',
      ),
    staleTime: 10_000,
    initialData,
  });
}

export function useSubscriptionPaymentIntents(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['subscription-payment-intents', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/subscription-payment-intents',
        'Failed to fetch payment intents',
      ),
    staleTime: 15_000,
    initialData,
  });
}
