'use client'

import { useMemo, useState } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { SHOP_SALES_MODEL } from '@lumiere/ui/lib/stored-dashboard-drill-target'
import { useRBAC } from '@lumiere/ui/lib/rbac-context'
import { moduleBackfillReadScope } from '../lib/module-backfill-navigation'
import { fetchShopSalesDashboard } from './shop-sales-dashboard'
import { useErpSession } from '@lumiere/erp-session'
import { currenciesQueryOptions } from '@lumiere/query-hooks/hooks/settings-currencies'
import {
  RESOURCE_REGISTRY,
  type QueryResourceKey,
} from '@lumiere/stdb/generated/query-registry'
import {
  dashboardModelLookupKeys,
  resourceKeysForDashboardModels,
  tableNameForResourceKey,
} from '@lumiere/stdb/stored-dashboard-model-registry'
import { useModuleSubscription, useSubscriptionCache } from '@lumiere/stdb/live'
import { apiFetch } from '@lumiere/query-hooks/http'
import { stdbQueryKey } from '@lumiere/query-hooks/hooks/stdb'
import {
  exactSaleOrderId,
  fetchSaleOrderCustomFields,
  type SaleOrderCustomField,
  type SaleOrderCustomFields,
} from '../lib/sale-order-custom-fields'
import type { StoredDashboardCustomDimensions } from '@lumiere/ui/lib/stored-dashboard-resolver'
import {
  fetchStoredDashboardResource,
  type StoredDashboardIncompleteReason,
} from './stored-dashboard-resource'
import type {
  StoredDashboardDataSources,
  StoredDashboardSourceStates,
} from '@lumiere/ui'
import {
  shouldRetryStoredDashboardSource,
  storedDashboardSourceIssue,
  storedDashboardSourceState,
  type StoredDashboardSourceIssue,
} from './stored-dashboard-source-state'

const CURRENCY_SOURCE_KEYS = ['currency', 'currencies', 'res_currency']

function indexRowsForResource(
  sources: StoredDashboardDataSources,
  resourceKey: QueryResourceKey,
  rows: Record<string, unknown>[],
): void {
  const entry = RESOURCE_REGISTRY[resourceKey]
  const table = tableNameForResourceKey(resourceKey)

  sources[table] = rows
  sources[resourceKey] = rows
  if (!entry) return

  for (const alias of entry.aliases) {
    sources[alias] = rows
    sources[alias.replace(/-/g, '_')] = rows
  }
}

const incompleteSourceMessages: Record<
  StoredDashboardIncompleteReason,
  string
> = {
  'company-scope':
    'The company scope of this source could not be verified. Its complete total is unavailable.',
  'read-limit':
    'This source exceeds the widget read limit. Its complete total is unavailable.',
  'source-incomplete':
    'This source returned incomplete coverage. Its complete total is unavailable.',
}

function indexStateForResource(
  states: StoredDashboardSourceStates,
  resourceKey: QueryResourceKey,
  state: StoredDashboardSourceStates[string],
): void {
  const entry = RESOURCE_REGISTRY[resourceKey]
  const table = tableNameForResourceKey(resourceKey)

  states[table] = state
  states[resourceKey] = state
  if (!entry) return

  for (const alias of entry.aliases) {
    states[alias] = state
    states[alias.replace(/-/g, '_')] = state
  }
}

/**
 * Hydrate stored dashboard widgets from any ERP model referenced in widget rows.
 * Subscribes to and queries only the resources needed for the given models.
 */
export function useStoredDashboardDataSources(
  organizationId: bigint,
  models: string[],
  options?: {
    companyId?: string
    identity?: string
    enabled?: boolean
    includeSaleOrderCustomFields?: boolean
  },
): {
  dataSources: StoredDashboardDataSources
  sourceStates: StoredDashboardSourceStates
  customDimensions: StoredDashboardCustomDimensions
  canReadShopSales: boolean
  saleOrderCustomFields: SaleOrderCustomField[]
  isLoading: boolean
  isRefreshing: boolean
  issue: StoredDashboardSourceIssue | null
  retry: () => Promise<void>
} {
  const { subscriptionReady } = useSubscriptionCache()
  const session = useErpSession()
  const [isManualRetrying, setIsManualRetrying] = useState(false)
  const resourceKeys = useMemo(
    () => resourceKeysForDashboardModels(models),
    [models],
  )
  const enabled = options?.enabled !== false && organizationId > 0n
  const { permissionsReady, isAdmin, checkPermission } = useRBAC()
  const backfill = moduleBackfillReadScope(
    session, Number(organizationId),
    permissionsReady === true && isAdmin() && checkPermission('module:sales', 'read').allowed,
  )
  const canReadShopSales = Boolean(enabled && backfill &&
    backfill.identity === options?.identity && String(backfill.companyId) === options?.companyId)
  const wantsShopSales = models.includes(SHOP_SALES_MODEL)
  const shopSales = useQuery({
    queryKey: ['module-backfill', Number(organizationId), backfill?.companyId, backfill?.identity, 'shop_sales', 'dashboard-rwf'],
    queryFn: ({ signal }) => {
      if (!backfill || !canReadShopSales) throw new Error('Shop Sales are unavailable.')
      return fetchShopSalesDashboard(apiFetch, String(backfill.companyId), signal)
    },
    enabled: canReadShopSales && wantsShopSales,
    staleTime: 30_000,
    retry: false,
  })
  const currencies = useQuery({
    // Currency IDs are tenant-local. Never reuse the legacy unscoped currency cache.
    ...currenciesQueryOptions({ organizationId, identity: options?.identity ?? session.identity }),
    enabled: enabled && resourceKeys.length > 0,
    retry: shouldRetryStoredDashboardSource,
  })

  useModuleSubscription(enabled ? resourceKeys : [])

  const queries = useQueries({
    queries: resourceKeys.map((resource) => ({
      queryKey: [
        ...stdbQueryKey(resource, organizationId),
        'dashboard-source-v2',
        options?.identity ?? null,
        options?.companyId ?? null,
      ],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        fetchStoredDashboardResource(apiFetch, resource, {
          companyId: options?.companyId,
          signal,
        }),
      // Scoped cursor envelopes cannot be populated by the legacy direct row cache.
      // API invalidations share the resource-key prefix; direct-cache deployments poll.
      staleTime: 30_000,
      refetchInterval: subscriptionReady ? 30_000 : (false as const),
      enabled: enabled && resourceKeys.length > 0,
      retry: shouldRetryStoredDashboardSource,
    })),
  })

  const salesQuery = queries[resourceKeys.indexOf('sale-orders')]
  const companyId = options?.companyId
  const hasCustomFields = Boolean(
    enabled && companyId && options?.includeSaleOrderCustomFields && salesQuery,
  )
  const orderIds = useMemo(() => {
    if (!hasCustomFields || salesQuery?.data?.complete !== true) return null
    const ids = salesQuery.data.rows.map((row) => exactSaleOrderId(row.id))
    return ids.every((id) => id !== null) && new Set(ids).size === ids.length ? ids : null
  }, [hasCustomFields, salesQuery?.data])
  const customQuery = useQuery({
    queryKey: [
      ...stdbQueryKey('record-custom-field-values', organizationId),
      'dashboard-sale-order-fields',
      options?.identity ?? session.identity ?? null,
      companyId,
      orderIds,
    ],
    queryFn: ({ signal }) => {
      if (!companyId || !orderIds) throw new Error('Sales custom fields require complete company-scoped order data.')
      return fetchSaleOrderCustomFields(companyId, orderIds, signal)
    },
    enabled: hasCustomFields && orderIds !== null && !salesQuery?.error,
    staleTime: 0,
    refetchInterval: 30_000,
    retry: shouldRetryStoredDashboardSource,
  })
  const customData = hasCustomFields && orderIds && !salesQuery?.error && !customQuery.error
    ? customQuery.data
    : undefined
  const saleOrderCustomFields = useMemo(
    () => customData?.fields.filter(({ type }) => type === 'Text' || type === 'Select' || type === 'Radio') ?? [],
    [customData],
  )
  const customDimensions = useMemo((): StoredDashboardCustomDimensions => {
    if (!hasCustomFields) return {}
    const state = !orderIds && !salesQuery?.isLoading
      ? { status: 'unavailable' as const, rowCount: 0, message: 'Sales custom fields require complete company-scoped order data.' }
      : storedDashboardSourceState({
          isLoading: Boolean(salesQuery?.isLoading || customQuery.isLoading),
          error: customQuery.error,
          rowCount: saleOrderCustomFields.length,
        })
    const entry = { fields: saleOrderCustomFields.map(({ key }) => key), state }
    return Object.fromEntries(models
      .filter((model) => resourceKeysForDashboardModels([model]).includes('sale-orders'))
      .flatMap((model) => dashboardModelLookupKeys(model).map((key) => [key, entry])))
  }, [hasCustomFields, orderIds, salesQuery?.isLoading, customQuery.isLoading, customQuery.error, saleOrderCustomFields, models])
  const salesFieldsByOrder = useMemo(() => {
    const values = new Map<string, Record<string, SaleOrderCustomFields["values"][number]["value"]>>()
    const keys = new Set(saleOrderCustomFields.map(({ key }) => key))
    for (const { recordId, key, value } of customData?.values ?? []) {
      if (!keys.has(key)) continue
      const current = values.get(recordId) ?? {}
      current[key] = value
      values.set(recordId, current)
    }
    return values
  }, [customData, saleOrderCustomFields])

  const dataSources = useMemo(() => {
    const sources: StoredDashboardDataSources = {}
    for (const key of CURRENCY_SOURCE_KEYS) sources[key] = !enabled || currencies.error ? [] : currencies.data ?? []

    resourceKeys.forEach((resourceKey, index) => {
      const rows = !enabled || queries[index]?.error ? [] : queries[index]?.data?.rows ?? []
      indexRowsForResource(sources, resourceKey,
        resourceKey === 'sale-orders' && salesFieldsByOrder.size
          ? rows.map((row) => ({ ...row, ...salesFieldsByOrder.get(String(row.id)) }))
          : rows)
    })

    for (const model of models) {
      const resourceKey = resourceKeysForDashboardModels([model])[0]
      if (!resourceKey) continue
      const rows = sources[tableNameForResourceKey(resourceKey)] ?? []
      for (const alias of dashboardModelLookupKeys(model)) {
        sources[alias] = rows
      }
    }

    if (wantsShopSales) {
      sources[SHOP_SALES_MODEL] = canReadShopSales && !shopSales.error ? shopSales.data ?? [] : []
    }
    return sources
  }, [enabled, resourceKeys, queries, models, currencies.data, currencies.error, salesFieldsByOrder,
    wantsShopSales, canReadShopSales, shopSales.data, shopSales.error])

  const sourceStates = useMemo(() => {
    const states: StoredDashboardSourceStates = {}
    const currencyState = !enabled || resourceKeys.length === 0
      ? { status: 'unavailable' as const, rowCount: 0 }
      : storedDashboardSourceState({ isLoading: currencies.isLoading, error: currencies.error, rowCount: currencies.error ? 0 : currencies.data?.length ?? 0 })
    for (const key of CURRENCY_SOURCE_KEYS) states[key] = currencyState

    resourceKeys.forEach((resourceKey, index) => {
      if (!enabled) {
        indexStateForResource(states, resourceKey, {
          status: 'unavailable',
          rowCount: 0,
          message: 'Widget data is unavailable in the current page context.',
        })
        return
      }
      const query = queries[index]
      const state = storedDashboardSourceState({
        isLoading: query?.isLoading ?? false,
        error: query?.error,
        rowCount: query?.error ? 0 : (query?.data?.rows.length ?? 0),
      })
      indexStateForResource(
        states,
        resourceKey,
        !query?.error && query?.data?.complete === false
          ? {
              status: 'partial',
              rowCount: query.data.rows.length,
              message:
                incompleteSourceMessages[
                  query.data.incompleteReason ?? 'source-incomplete'
                ],
            }
          : state,
      )
    })

    for (const model of models) {
      const resourceKey = resourceKeysForDashboardModels([model])[0]
      if (model === SHOP_SALES_MODEL) {
        states[model] = canReadShopSales
          ? storedDashboardSourceState({
            isLoading: shopSales.isLoading,
            error: shopSales.error,
            rowCount: shopSales.error ? 0 : shopSales.data?.length ?? 0,
          })
          : { status: 'denied', rowCount: 0 }
        continue
      }
      if (!resourceKey) {
        states[model] = {
          status: 'unavailable',
          rowCount: 0,
          message: `Dashboard model ${model} is not registered.`,
        }
        continue
      }
      const state = states[tableNameForResourceKey(resourceKey)]
      if (!state) continue
      for (const alias of dashboardModelLookupKeys(model)) states[alias] = state
    }

    return states
  }, [enabled, resourceKeys, queries, models, currencies.isLoading, currencies.error, currencies.data,
    canReadShopSales, shopSales.isLoading, shopSales.error, shopSales.data])

  // Reference-data readiness belongs to each monetary widget. It must not hide
  // unrelated counts or tables while their own source is already available.
  const shopActive = wantsShopSales && canReadShopSales
  const isLoading = (shopActive && shopSales.isLoading) || resourceKeys.some(
    (resource) => sourceStates[tableNameForResourceKey(resource)]?.status === 'loading',
  )
  const isRefreshing =
    isManualRetrying || (shopActive && !isLoading && shopSales.isFetching) ||
    (!isLoading && (queries.some((query) => query.isFetching) || currencies.isFetching || customQuery.isFetching))
  const issue = storedDashboardSourceIssue(
    queries.find((query) => query.error != null)?.error ?? (shopActive ? shopSales.error : undefined),
  )
  const retry = async () => {
    if (!enabled) return
    setIsManualRetrying(true)
    try {
      await Promise.all([
        ...queries.map((query) => query.refetch()),
        ...(shopActive ? [shopSales.refetch()] : []),
        ...(resourceKeys.length ? [currencies.refetch()] : []),
        ...(hasCustomFields && orderIds ? [customQuery.refetch()] : []),
      ])
    } finally {
      setIsManualRetrying(false)
    }
  }

  return { dataSources, sourceStates, customDimensions, canReadShopSales, saleOrderCustomFields, isLoading, isRefreshing, issue, retry }
}
