'use client';

import type { useQueryClient } from '@tanstack/react-query';
import { rqBigIntKey } from '../../http';

export function requireSelectedCompany(companyId: bigint | undefined): bigint {
  if (companyId == null || companyId <= 0n) {
    throw new Error(
      'A selected company is required for this subscription operation',
    );
  }
  return companyId;
}

export function invalidateSubscriptionLifecycle(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  return Promise.all([
    qc.invalidateQueries({
      queryKey: ['subscriptions', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-lines', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-amendments', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['stdb', 'account-moves', rqBigIntKey(organizationId)],
    }),
  ]);
}

export function invalidateUsageQueries(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  return Promise.all([
    qc.invalidateQueries({
      queryKey: ['subscription-usage-events', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-usage-charges', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-rating-backlog', rqBigIntKey(organizationId)],
    }),
  ]);
}

export function invalidateCollections(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  return Promise.all([
    qc.invalidateQueries({
      queryKey: ['subscription-collections', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-past-due', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-due-to-bill', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscription-entitlements', rqBigIntKey(organizationId)],
    }),
    qc.invalidateQueries({
      queryKey: ['subscriptions', rqBigIntKey(organizationId)],
    }),
  ]);
}
