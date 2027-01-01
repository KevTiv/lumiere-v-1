"use client"

/**
 * Generic SpacetimeDB hooks
 *
 * useStdbReducer  — call any named operation via POST /api/operations/:operation
 * useStdbQuery    — fetch any resource via GET /api/query/:resource
 *
 * These provide access to the full SpacetimeDB surface area without
 * requiring individual domain-specific hook files.
 */

import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useErpSession } from '@lumiere/erp-session'
import { httpResponseError } from '@lumiere/api-client/response-error'

import {
  stdbBffCommandPost,
  type StdbBffCommandInput,
  type StdbBffReducerKey,
} from "@lumiere/stdb/commands"
import type { OperationInputMap } from "@lumiere/contracts/generated/operation-inputs"
import { isSubscriptionReady, useSubscriptionCache } from "@lumiere/stdb/live"
import type { QueryResourceKey } from "@lumiere/stdb/generated/query-registry"
import type { QueryRowFor, QueryRowResourceKey } from "@lumiere/stdb/query-row-map"
import {
  decodeTypedResourceQueryResponse,
  type ResourceQueryRowMap,
  type TypedResourceReadKey,
} from "@lumiere/stdb/resource-reads"

import { apiFetch, coalesceQueryInitialData } from "../http"
import { stdbInvalidationFor } from "@lumiere/contracts/stdb-reducer-invalidation"

export function stdbQueryKey(
  resource: string,
  organizationId: bigint | number,
  companyId?: number | null,
) {
  return companyId != null && companyId > 0
    ? (['stdb', resource, organizationId.toString(), 'company', companyId] as const)
    : (['stdb', resource, organizationId.toString()] as const)
}

/** Cache namespace for rows that passed a generated HTTP projection decoder. */
export function typedStdbQueryKey(
  resource: string,
  organizationId: bigint | number,
  companyId?: number | null,
) {
  return companyId != null && companyId > 0
    ? (['typed-stdb', resource, organizationId.toString(), 'company', companyId] as const)
    : (['typed-stdb', resource, organizationId.toString()] as const)
}

function hasPositiveOrganizationId(value: bigint | number): boolean {
  return typeof value === 'bigint' ? value > 0n : value > 0
}

const AUTHORITY_RESOURCES = new Set([
  'auth', 'user-profile', 'user-role-assignment', 'user-roles',
  'user-organization', 'roles', 'auth-role-table', 'org-permissions',
  'field-permissions', 'policy-snapshot', 'policy-snapshots',
  'delegated-admin-scopes',
])
const WORK_MEMBERSHIP_RESOURCES = new Set(['companies', 'departments', 'employees'])
const WORK_SOURCE_RESOURCES = new Set([
  'purchase-orders', 'sale-orders', 'account-moves', 'account-payments', 'expense-sheets',
])
const WORKFLOW_MEMBERSHIP_RESOURCES = new Set([
  'workflow-candidate-group-members', 'workflow-delegations', 'purchase-approval-delegates',
])
const WORKFLOW_ASSIGNMENT_RESOURCES = new Set([
  'workflow-human-tasks', 'workflow-human-tasks-inbox', 'workflow-human-task-events',
  'workflow-instances', 'workflow-versions', 'workflows',
  ...WORKFLOW_MEMBERSHIP_RESOURCES,
])

/** Authorized HTTP projections are not replaced by the direct table-row cache. */
function workProjectionQueryKeysForResource(
  resource: string,
  organizationId: bigint | number,
): QueryKey[] {
  const orgString = organizationId.toString()
  const keys: QueryKey[] = []
  const authorityChanged = AUTHORITY_RESOURCES.has(resource)
  const sharedDependencyChanged = authorityChanged
    || WORK_MEMBERSHIP_RESOURCES.has(resource)
    || WORK_SOURCE_RESOURCES.has(resource)

  if (authorityChanged || WORKFLOW_MEMBERSHIP_RESOURCES.has(resource)) {
    // RBACBridge uses a numeric organization ID, followed by the session actor.
    const orgNumber = Number(organizationId)
    if (Number.isSafeInteger(orgNumber) && orgNumber > 0) {
      keys.push(['auth-access', orgNumber])
    }
  }
  if (sharedDependencyChanged || WORKFLOW_ASSIGNMENT_RESOURCES.has(resource)) {
    keys.push(['workflow-human-tasks', 'work-board', orgString])
  }
  if (sharedDependencyChanged || resource === 'activities') {
    keys.push(['activities', 'work-board', orgString])
  }
  // Calendar's actor/company/policy-bound HTTP projections cannot be replaced
  // by the organization-wide direct SDK cache. Invalidate their prefixes even
  // while the subscription cache is active.
  for (const calendarResource of ['calendar-events', 'activities', 'contacts']) {
    if (authorityChanged || WORK_MEMBERSHIP_RESOURCES.has(resource) || resource === calendarResource) {
      keys.push([calendarResource, orgString, 'calendar-workspace'])
    }
  }
  return keys
}

/**
 * Query keys affected by an api-server realtime resource.
 *
 * Most BFF-backed hooks use resource-specific keys (`[resource, org]`), while
 * generic STDB queries use `["stdb", resource, org]`. Keep both forms here so
 * realtime invalidation can move toward domain keys without touching every hook.
 */
export function realtimeQueryKeysForResource(
  resource: string,
  organizationId: bigint | number,
): QueryKey[] {
  const orgString = organizationId.toString()
  const keys: QueryKey[] = []
  const appendResourceKeys = (resourceKey: string) => {
    keys.push(stdbQueryKey(resourceKey, organizationId), [resourceKey, orgString])
    if (typeof organizationId === 'number') {
      keys.push(['stdb', resourceKey, organizationId])
    }
  }

  appendResourceKeys(resource)

  for (const resourceAlias of BUNDLE_RESOURCE_ALIASES[resource] ?? []) {
    appendResourceKeys(resourceAlias)
  }

  // HR hooks (`hooks/hr.ts`) deviate from the `[resource, org]` convention and
  // use hand-rolled `hr-<resource>` query keys. Without this alias, realtime
  // table updates (e.g. a payslip created/confirmed via a direct reducer call
  // that bypasses the app's own mutation hooks) never reach `usePayslips` and
  // similar HR reads — the row exists but silently never appears in the UI.
  const hrAlias = HR_RESOURCE_QUERY_KEY_ALIASES[resource]
  if (hrAlias) {
    keys.push([hrAlias, orgString])
  }

  if (resource === 'auth') {
    keys.push(
      ['settings-roles', orgString],
      ['settings-users', orgString],
      ['user-role-assignments', orgString],
      ['user-organizations', orgString],
      ['current-user-profile'],
    )
  }

  keys.push(...workProjectionQueryKeysForResource(resource, organizationId))

  return keys
}

/** Concrete BFF resource caches covered by invalidation-only subscription bundles. */
const BUNDLE_RESOURCE_ALIASES: Record<string, readonly string[]> = {
  auth: [
    'user-profile',
    'user-role-assignment',
    'user-organization',
    'roles',
    'field-permissions',
  ],
  'form-configuration': [
    'form-configs',
    'form-config-fields',
    'form-role-configs',
    'user-custom-fields',
    'form-field-labels',
  ],
}

export function isInvalidationOnlyResource(resource: string): boolean {
  return Object.prototype.hasOwnProperty.call(BUNDLE_RESOURCE_ALIASES, resource)
}

/** Maps `HR_WORKSPACE_RESOURCE_KEYS` resource names to the custom query key prefix used in `hooks/hr.ts`. */
const HR_RESOURCE_QUERY_KEY_ALIASES: Record<string, string> = {
  contracts: 'hr-contracts',
  departments: 'hr-departments',
  'employee-documents': 'hr-employee-documents',
  'leave-requests': 'hr-leave-requests',
  'leaves-to-approve': 'hr-leaves-to-approve',
  'leave-types': 'hr-leave-types',
  'onboarding-progress': 'hr-onboarding-progress',
  'onboarding-template-items': 'hr-onboarding-template-items',
  'onboarding-templates': 'hr-onboarding-templates',
  'performance-cycles': 'hr-performance-cycles',
  'performance-goals': 'hr-performance-goals',
  'performance-reviews': 'hr-performance-reviews',
  'benefit-plans': 'hr-benefit-plans',
  'benefit-enrollments': 'hr-benefit-enrollments',
  'payroll-structures': 'hr-payroll-structures',
  payslips: 'hr-payslips',
  'payslips-to-export': 'hr-payslips-to-export',
  'salary-rules': 'hr-salary-rules',
  attendance: 'hr-attendance',
  'compensation-events': 'hr-compensation-events',
  'work-schedules': 'hr-work-schedules',
  'labor-cost-snapshots': 'hr-labor-cost-snapshots',
  'shift-opt-jobs': 'hr-shift-opt-jobs',
  'global-assignments': 'hr-global-assignments',
  'hr-integration-intents': 'hr-integration-intents-pending',
}

// Recovery can acknowledge hundreds of resources. Index their primitive prefixes
// once so TanStack scans the cache once per phase, not once per prefix.
type PrefixIndex = Map<unknown, PrefixIndex | true>

function recoveryPredicate(prefixes: Iterable<QueryKey>) {
  const root: PrefixIndex = new Map()
  for (const prefix of prefixes) {
    let node = root
    for (let i = 0; i < prefix.length; i++) {
      const part = prefix[i]
      const child = node.get(part)
      if (child === true) break
      if (i === prefix.length - 1) {
        node.set(part, true)
      } else {
        const next: PrefixIndex = child ?? new Map()
        if (!child) node.set(part, next)
        node = next
      }
    }
  }

  return ({ queryKey }: { queryKey: QueryKey }) => {
    let node = root
    for (const part of queryKey) {
      const child = node.get(part)
      if (child === true) return true
      if (!child) return false
      node = child
    }
    return false
  }
}

/** Invalidate `useStdbQuery` caches for the given resource names (same `organizationId` as the query). */
export function invalidateStdbQueryResources(
  qc: QueryClient,
  organizationId: bigint | number,
  resources: readonly string[],
  options?: { cancelRefetch?: boolean },
) {
  const invalidateHttpCaches =
    !isSubscriptionReady() || resources.some(isInvalidationOnlyResource)
  const uniqueKeys = new Map<string, QueryKey>()
  for (const resource of resources) {
    // Keep typed HTTP rows separate from unprojected direct-SDK rows.
    const keys = [
      typedStdbQueryKey(resource, organizationId),
      ...(invalidateHttpCaches
        ? realtimeQueryKeysForResource(resource, organizationId)
        : workProjectionQueryKeysForResource(resource, organizationId)),
    ]
    for (const queryKey of keys) uniqueKeys.set(JSON.stringify(queryKey), queryKey)
  }
  // Only recovery coalesces overlapping prefixes. Ordinary changes must
  // retain their existing cancellation and refetch behavior.
  if (options?.cancelRefetch === false && uniqueKeys.size > 1) {
    void qc.invalidateQueries({ predicate: recoveryPredicate(uniqueKeys.values()) }, options)
    return
  }
  for (const queryKey of uniqueKeys.values()) {
    void qc.invalidateQueries({ queryKey }, options)
  }
}

/**
 * POST `/api/operations/:operation` and invalidate listed `stdb` query resources on success.
 * When `invalidateResources` is omitted or empty, uses `STDB_REDUCER_INVALIDATION` from codegen manifest.
 */
type NamedReducerKey = Extract<StdbBffReducerKey, keyof OperationInputMap>


/** Execute one generated named operation through the authenticated BFF transport. */
export async function callStdbOperation<K extends NamedReducerKey>(
  reducerName: K,
  input: StdbBffCommandInput<K>,
): Promise<Response> {
  const { urlPath, init } = stdbBffCommandPost(reducerName, input)
  return apiFetch(urlPath, init)
}

export function useStdbCallMutation<K extends NamedReducerKey>(
  reducerName: K,
  organizationId: bigint | number,
  invalidateResources?: readonly string[],
) {
  const qc = useQueryClient()
  const resources =
    invalidateResources != null && invalidateResources.length > 0
      ? invalidateResources
      : stdbInvalidationFor(reducerName)
  return useMutation<void, Error, StdbBffCommandInput<K>>({
    mutationFn: async (input) => {
      const r = await callStdbOperation(reducerName, input)
      if (!r.ok) {
        const json = await r.json().catch(() => ({})) as Record<string, unknown>
        throw new Error((json.error as string | undefined) ?? `Reducer ${reducerName} failed`)
      }
    },
    onSuccess: () => {
      if (resources.length > 0) {
        invalidateStdbQueryResources(qc, organizationId, resources)
      }
    },
  })
}

/**
 * Call any SpacetimeDB reducer by name.
 *
 * @example
 * const confirm = useStdbReducer('confirm_sales_order')
 * confirm.mutate({ companyId, orderId })
 */
export function useStdbReducer<K extends NamedReducerKey>(reducerName: K) {
  return useMutation<void, Error, StdbBffCommandInput<K>>({
    mutationFn: async (input) => {
      const r = await callStdbOperation(reducerName, input)
      if (!r.ok) {
        const json = await r.json().catch(() => ({})) as Record<string, unknown>
        throw new Error((json.error as string | undefined) ?? `Reducer ${reducerName} failed`)
      }
    },
  })
}

/**
 * Fetch any server query resource by name.
 * Automatically scoped to the authenticated user's organization.
 *
 * @param resource - Resource name (e.g. "leads", "sale-orders", "employees")
 * @param organizationId - Used as part of the React Query cache key
 * @param options - Optional React Query options
 *
 * @example
 * const { data } = useStdbQuery('leads', orgId)
 * const { data } = useStdbQuery('mrp-productions', orgId, { staleTime: 60_000 })
 */
export function useStdbQuery<K extends QueryRowResourceKey>(
  resource: K,
  organizationId: bigint | number,
  options?: {
    staleTime?: number
    enabled?: boolean
    /** SSR / hydration seed until the first fetch completes */
    initialData?: QueryRowFor<K>[]
  },
) {
  const qc = useQueryClient()
  const { subscriptionReady } = useSubscriptionCache()
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId = activeCompanyReady ? activeCompanyId : null
  const queryKey = stdbQueryKey(resource, organizationId, companyId)

  return useQuery({
    queryKey,
    queryFn: async (): Promise<QueryRowFor<K>[]> => {
      if (subscriptionReady) {
        for (const key of realtimeQueryKeysForResource(resource, organizationId)) {
          const cached = qc.getQueryData(key)
          if (Array.isArray(cached)) return cached as QueryRowFor<K>[]
        }
      }
      const companyQuery = companyId != null && companyId > 0
        ? `?companyId=${encodeURIComponent(String(companyId))}`
        : ''
      const r = await apiFetch(`/api/query/${resource}${companyQuery}`)
      if (!r.ok) {
        const json = await r.json().catch(() => ({})) as Record<string, unknown>
        throw new Error((json.error as string | undefined) ?? `Query ${resource} failed`)
      }
      const json = await r.json() as { data: QueryRowFor<K>[] }
      return json.data ?? []
    },
    staleTime: subscriptionReady ? Number.POSITIVE_INFINITY : (options?.staleTime ?? 30_000),
    refetchOnMount: !subscriptionReady,
    refetchOnWindowFocus: !subscriptionReady,
    enabled: options?.enabled,
    initialData: coalesceQueryInitialData(options?.initialData),
  })
}

/**
 * Fetch a company-scoped resource through a generated projection decoder.
 * The loader owns transport and decoding; this hook owns selected-company
 * readiness, cache identity, and React Query lifecycle only.
 */
export function useCompanyScopedTypedQuery<Row>(
  resource: QueryResourceKey,
  organizationId: bigint | number,
  loadRows: (companyId: bigint) => Promise<Row[]>,
  options?: {
    staleTime?: number
    enabled?: boolean
  },
) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId = activeCompanyReady ? activeCompanyId : null
  return useQuery<Row[]>({
    queryKey: typedStdbQueryKey(resource, organizationId, companyId),
    queryFn: () => {
      if (companyId == null || companyId <= 0) {
        throw new Error(`An active company is required to query ${resource}`)
      }
      return loadRows(BigInt(companyId))
    },
    enabled:
      (options?.enabled ?? true) &&
      hasPositiveOrganizationId(organizationId) &&
      companyId != null &&
      companyId > 0,
    staleTime: options?.staleTime ?? 120_000,
  })
}

/** Fetch and decode one company-scoped resource while retaining HTTP failure status. */
export async function fetchTypedStdbQueryRows<Resource extends TypedResourceReadKey>(
  resource: Resource,
  companyId: bigint | number,
  fetcher: typeof apiFetch = apiFetch,
): Promise<ResourceQueryRowMap[Resource][]> {
  const companyQuery = `?companyId=${encodeURIComponent(String(companyId))}`
  const response = await fetcher(`/api/query/${resource}${companyQuery}`)
  if (!response.ok) {
    throw await httpResponseError(response, `Query ${resource} failed`)
  }
  return decodeTypedResourceQueryResponse(resource, await response.json())
}

/** Fetch and decode any resource in the reviewed generated typed-read set. */
export function useTypedStdbQuery<Resource extends TypedResourceReadKey>(
  resource: Resource,
  organizationId: bigint | number,
  options?: {
    staleTime?: number
    enabled?: boolean
    initialData?: ResourceQueryRowMap[Resource][]
  },
) {
  const { activeCompanyId, activeCompanyReady } = useErpSession()
  const companyId = activeCompanyReady ? activeCompanyId : null
  return useQuery<ResourceQueryRowMap[Resource][]>({
    queryKey: typedStdbQueryKey(resource, organizationId, companyId),
    queryFn: async () => {
      if (companyId == null || companyId <= 0) {
        throw new Error(`An active company is required to query ${resource}`)
      }
      return fetchTypedStdbQueryRows(resource, companyId)
    },
    enabled:
      (options?.enabled ?? true) &&
      hasPositiveOrganizationId(organizationId) &&
      activeCompanyReady &&
      companyId != null &&
      companyId > 0,
    staleTime: options?.staleTime ?? 120_000,
    initialData: coalesceQueryInitialData(options?.initialData),
  })
}

/**
 * Call a reducer and automatically invalidate a query resource on success.
 *
 * @example
 * const create = useStdbReducerWithInvalidation('create_lead', 'leads', orgId)
 * create.mutate([orgId, { name: 'New Lead' }])
 */
export function useStdbReducerWithInvalidation<K extends NamedReducerKey>(
  reducerName: K,
  invalidateResource: string,
  organizationId: bigint | number,
) {
  return useStdbCallMutation(reducerName, organizationId, [invalidateResource])
}
