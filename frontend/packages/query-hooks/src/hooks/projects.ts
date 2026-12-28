"use client"


import { dispatchNamedOperation } from "../operation-dispatch"
import { projectDeliveryEffect, projectDeliveryInput, type DeliveryForm, type DeliveryProject, type DeliveryScope, type DeliveryType } from "./project-delivery"
import { invalidateCapacity } from "./capacity-refresh"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
/**
 * Projects hooks — Phase 4 of API Gateway Refactor
 *
 * Wraps REST API calls with React Query for the Projects module.
 * All hooks accept organizationId: bigint matching the stdb hooks interface.
 */


import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'

import { apiFetch, fetchQueryList, type QueryRows, rqBigIntKey } from "../http"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { parseStrictU64, scalarToU64 as toScalarU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampFromDate } from "@lumiere/erp-shared/stb-timestamp"
import { decodeOperationDispatch, stringifyReducerCommandBody } from '@lumiere/api-client'
import { executeOperationWithCanonicalReadback, requireResolvedOperationEffect, type CanonicalRecordRef, type ResolvedOperationEffectOutcome } from './operation-effect'
import { resolveTimesheetBillingEffect, resolveTimesheetStatusEffect } from './partial-slice-effects'
import type { ProjectTaskStateId } from "@lumiere/erp-shared/state-registry"
import { buildTaskStateCommand } from './task-state-command'
import { buildTaskAssignmentCommand, resolveTaskAssignmentEffect, taskAssigneeOptions } from './task-assignment'
import type {
  HrResource,
  ProjectProject,
  ProjectTask,
  ProjectTimesheet,
} from "@lumiere/stdb/types"

function invalidateTimesheetQueues(
  qc: ReturnType<typeof useQueryClient>,
  organizationId: bigint,
) {
  const k = rqBigIntKey(organizationId)
  void qc.invalidateQueries({ queryKey: ['submission-review', k] })
  void qc.invalidateQueries({ queryKey: ['timesheets', k] })
  void qc.invalidateQueries({ queryKey: ['timesheets-to-validate', k] })
  void qc.invalidateQueries({ queryKey: ['timesheets-unbilled', k] })
  void qc.invalidateQueries({ queryKey: ['project-timesheet-approvals', k] })
  void qc.invalidateQueries({ queryKey: ['project-margin-by-project', k] })
  void invalidateCapacity(qc, organizationId, "timesheet")
}

function resolveTimesheetBatchStatus(
  rows: readonly ProjectTimesheet[],
  organizationId: bigint,
  companyId: bigint | null,
  timesheetIds: readonly bigint[],
  status: 'draft' | 'validated' | 'rejected',
): CanonicalRecordRef | null {
  return timesheetIds.every((id) =>
    resolveTimesheetStatusEffect(rows, organizationId, companyId, id, status),
  )
    ? { resource: 'timesheets', id: timesheetIds.join(',') }
    : null;
}

function requireUniqueTimesheetIds(ids: readonly bigint[]) {
  if (ids.length === 0) throw new Error('Select at least one timesheet');
  if (new Set(ids.map(String)).size !== ids.length) {
    throw new Error('Timesheet selection contains duplicates');
  }
}

// ── Reads ────────────────────────────────────────────────────────────────────

export function useProjects(
  organizationId: bigint,
  initialData?: ProjectProject[],
) {
  return useQuery<ProjectProject[]>({
    queryKey: ['projects', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/projects', 'Failed to fetch projects'),
    staleTime: 30_000,
    initialData,
  })
}

export function useTasks(
  organizationId: bigint,
  initialData?: ProjectTask[],
  options?: { enabled?: boolean },
) {
  return useQuery<ProjectTask[]>({
    queryKey: ['tasks', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/tasks', 'Failed to fetch tasks'),
    staleTime: 30_000,
    initialData,
    enabled: options?.enabled ?? true,
  })
}

/** Minimal directory authorized for task assignment in the selected company. */
export function useTaskAssignees(
  organizationId: bigint,
  companyId: bigint | null | undefined,
  taskId?: string | number | bigint,
  enabled = true,
  authorization?: { actorIdentity: string; authorizationKey: string },
) {
  const company = companyId?.toString()
  const task = taskId == null ? undefined : toScalarU64(taskId).toString()
  return useQuery({
    queryKey: ['task-assignees', rqBigIntKey(organizationId), company, task, authorization?.actorIdentity, authorization?.authorizationKey],
    enabled: enabled && organizationId > 0n && companyId != null && companyId > 0n && !!authorization?.actorIdentity && !!authorization.authorizationKey,
    queryFn: async () => {
      const params = new URLSearchParams({ companyId: company ?? '' })
      if (task) params.set('taskId', task)
      return taskAssigneeOptions(await fetchQueryList(
        `/api/query/task-assignees?${params.toString()}`,
        'Failed to fetch eligible task assignees',
      ))
    },
    staleTime: 0,
    retry: false,
  })
}

export function useTimesheets(
  organizationId: bigint,
  initialData?: ProjectTimesheet[],
) {
  return useQuery<ProjectTimesheet[]>({
    queryKey: ['timesheets', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/timesheets', 'Failed to fetch timesheets'),
    staleTime: 30_000,
    initialData,
  })
}

/** Server-bounded: draft timesheets not yet invoiced. */
export function useTimesheetsToValidate(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['timesheets-to-validate', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/timesheets-to-validate',
        'Failed to fetch timesheets awaiting validation',
      ),
    staleTime: 30_000,
    initialData,
  })
}

/** Server-bounded: validated billable timesheets with no invoice link. */
export function useTimesheetsUnbilled(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['timesheets-unbilled', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/timesheets-unbilled',
        'Failed to fetch unbilled timesheets',
      ),
    staleTime: 30_000,
    initialData,
  })
}

export function useTimesheetApprovals(organizationId: bigint) {
  return useQuery<QueryRows>({
    queryKey: ['project-timesheet-approvals', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/project-timesheet-approvals',
        'Failed to fetch timesheet approvals',
      ),
    staleTime: 30_000,
  })
}

export function useProjectRateCards(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['project-rate-cards', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/project-rate-cards', 'Failed to fetch project rate cards'),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectRateCardLines(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['project-rate-card-lines', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/project-rate-card-lines',
        'Failed to fetch project rate card lines',
      ),
    staleTime: 30_000,
    initialData,
  })
}

export function useResourceAllocations(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['resource-allocations', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/resource-allocations', 'Failed to fetch resource allocations'),
    staleTime: 30_000,
    initialData,
  })
}

/** Materialised remaining capacity (available − leave − allocations − actual). */
export function useResourceCapacityByEmployee(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['resource-capacity-by-employee', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/resource-capacity-by-employee',
        'Failed to fetch resource capacity',
      ),
    staleTime: 30_000,
    initialData,
  })
}

/** Materialised project margin (billed/unbilled revenue, labor, expenses). */
export function useProjectMarginByProject(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['project-margin-by-project', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/project-margin-by-project',
        'Failed to fetch project margin',
      ),
    staleTime: 30_000,
    initialData,
  })
}

/** Materialised utilisation (available vs billable/non-billable). */
export function useResourceUtilisationByEmployee(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['resource-utilisation-by-employee', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/resource-utilisation-by-employee',
        'Failed to fetch resource utilisation',
      ),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectMilestones(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['project-milestones', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/project-milestones', 'Failed to fetch project milestones'),
    staleTime: 30_000,
    initialData,
  })
}

export function useHrResources(organizationId: bigint, initialData?: HrResource[]) {
  return useQuery<HrResource[]>({
    queryKey: ['hr-resources', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/hr-resources', 'Failed to fetch HR resources'),
    staleTime: 30_000,
    initialData,
  })
}

export function useHrSkills(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['hr-skills', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/hr-skills', 'Failed to fetch HR skills'),
    staleTime: 30_000,
    initialData,
  })
}

export function useHrEmployeeSkills(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['hr-employee-skills', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/hr-employee-skills', 'Failed to fetch employee skills'),
    staleTime: 30_000,
    initialData,
  })
}

export function useCreateResourceAllocation(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for allocations')
      const { urlPath, init } = stdbBffCommandPost("create_resource_allocation", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) {
        const body = await r.text().catch(() => '')
        throw new Error(body || 'Failed to create resource allocation')
      }
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['resource-allocations', k] })
      void invalidateCapacity(qc, organizationId, "booking")
    },
  })
}

export function useCreateProjectMilestone(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for milestones')
      const { urlPath, init } = stdbBffCommandPost("create_project_milestone", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create project milestone')
    },
    onSuccess: () =>
      void qc.invalidateQueries({
        queryKey: ['project-milestones', rqBigIntKey(organizationId)],
      }),
  })
}

export function useCreateProjectRateCard(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for rate cards')
      const { urlPath, init } = stdbBffCommandPost("create_project_rate_card", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create project rate card')
    },
    onSuccess: () =>
      void qc.invalidateQueries({
        queryKey: ['project-rate-cards', rqBigIntKey(organizationId)],
      }),
  })
}

export function useCreateProjectRateCardLine(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for rate card lines')
      const { urlPath, init } = stdbBffCommandPost("create_project_rate_card_line", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create project rate card line')
    },
    onSuccess: () =>
      void qc.invalidateQueries({
        queryKey: ['project-rate-card-lines', rqBigIntKey(organizationId)],
      }),
  })
}

// ── Mutations ────────────────────────────────────────────────────────────────

export function useCreateProject(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_project", {
        params: stdbParamsToJson(withCompanyScope(params, companyId), "CreateProjectParams"),
      })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create project')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects', rqBigIntKey(organizationId)] }),
  })
}

export function useCreateTask(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_task", {
        params: stdbParamsToJson(withCompanyScope(params, companyId), "CreateTaskParams"),
      })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create task')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
  })
}

export function useCreateTimesheet(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("log_timesheet", {
        params: stdbParamsToJson(withCompanyScope(params, companyId), "LogTimesheetParams"),
      })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create timesheet')
    },
    onSuccess: () => invalidateTimesheetQueues(qc, organizationId),
  })
}

export function useUpdateProject(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      projectId,
      params,
    }: {
      projectId: string | number | bigint
      params: Record<string, unknown>
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_project", { projectId: projectId, params: stdbParamsToJson(withCompanyScope(params, companyId)) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update project')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdateTask(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      taskId,
      params,
    }: {
      taskId: string | number | bigint
      params: Record<string, unknown>
    }) => {
      const { urlPath, init } = stdbBffCommandPost("update_task", { taskId: taskId, params: stdbParamsToJson(withCompanyScope(params, companyId)) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update task')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdateTaskState(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      taskId,
      state,
    }: {
      taskId: string | number | bigint
      state: ProjectTaskStateId | { tag: ProjectTaskStateId }
    }) => {
      const { urlPath, init } = buildTaskStateCommand(taskId, state)

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update task state')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
  })
}

export function useStartTimesheetTimer(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("start_timesheet_timer", { params: stdbParamsToJson(withCompanyScope(params, companyId)) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to start timesheet timer')
    },
    onSuccess: () => invalidateTimesheetQueues(qc, organizationId),
  })
}

export function useStopTimesheetTimer(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (timesheetId: string | number | bigint) => {
      const { urlPath, init } = stdbBffCommandPost("stop_timesheet_timer", { timesheetId: timesheetId })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to stop timesheet timer')
    },
    onSuccess: () => invalidateTimesheetQueues(qc, organizationId),
  })
}

// ── Additional Project Lifecycle Mutations ───────────────────────────────────

export function useSetProjectActive(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      projectId,
      active,
    }: {
      projectId: string | number | bigint
      active: boolean
    }) => {
      const { urlPath, init } = stdbBffCommandPost("set_project_active", { projectId: projectId, active: active })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to set project active state')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects', rqBigIntKey(organizationId)] }),
  })
}

export function useToggleProjectFavorite(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (projectId: string | number | bigint) => {
      const { urlPath, init } = stdbBffCommandPost("toggle_project_favorite", { projectId: projectId })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to toggle project favorite')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['projects', rqBigIntKey(organizationId)] }),
  })
}

export function useSetTaskParent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      taskId,
      parentId,
    }: {
      taskId: string | number | bigint
      parentId: string | number | bigint | null
    }) => {
      const { urlPath, init } = stdbBffCommandPost("set_task_parent", { taskId: taskId, parentId: parentId ?? null })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to set task parent')
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
  })
}

export function useAssignTaskUsers(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async ({
      taskId,
      userIds,
      companyId,
    }: {
      taskId: string | number | bigint
      userIds: readonly string[]
      companyId: string | number | bigint
    }) => {
      const id = toScalarU64(taskId)
      const company = toScalarU64(companyId)
      if (organizationId <= 0n || company === 0n) throw new Error('Select an active company')
      const command = buildTaskAssignmentCommand(taskId, userIds)
      return requireResolvedOperationEffect(await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: async () => decodeOperationDispatch(await apiFetch(command.urlPath, command.init)),
        resolveEffect: async () => resolveTaskAssignmentEffect(
          await fetchQueryList('/api/query/tasks', 'Failed to read task assignment'),
          organizationId,
          company,
          id,
          userIds,
        ),
        afterDispatch: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
      }))
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] }),
  })
}

/** A guarded decision must reach the reducer even if a different reviewer
 * has already moved the row into the target state. Only reconcile its status
 * once the revision-bound command has returned successfully. */
export function useReviewedTimesheetCommand(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<ResolvedOperationEffectOutcome, Error, {
    companyId: bigint
    timesheetIds: string[]
    status: 'draft' | 'validated' | 'rejected'
    submit: () => Promise<void>
  }>({
    mutationFn: async ({ companyId, timesheetIds, status, submit }) => {
      const ids = timesheetIds.map((id) => toScalarU64(id))
      requireUniqueTimesheetIds(ids)
      await submit()
      return requireResolvedOperationEffect(await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: async () => ({ kind: 'accepted' }),
        resolveEffect: async () => resolveTimesheetBatchStatus(
          await fetchQueryList('/api/query/timesheets', 'Failed to read timesheets'),
          organizationId, companyId, ids, status,
        ),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      }))
    },
    onSettled: (_data, _error, { status }) => {
      invalidateTimesheetQueues(qc, organizationId)
      if (status === 'draft') void qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(organizationId)] })
    },
  })
}

export type ValidateTimesheetsInput = {
  companyId: bigint | number | string | null
  timesheetIds: (string | number | bigint)[]
  /** Optional WIP JE — only applied when project.allow_wip_je. */
  wipJournalId?: bigint | number | string | null
  wipAccountId?: bigint | number | string | null
  wipLaborAccountId?: bigint | number | string | null
}

export function useValidateTimesheets(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<ResolvedOperationEffectOutcome, Error, ValidateTimesheetsInput>({
    mutationFn: async ({
      timesheetIds,
      companyId,
      wipJournalId,
      wipAccountId,
      wipLaborAccountId,
    }) => {
      const scope = companyId != null ? toScalarU64(companyId) : null;
      const ids = timesheetIds.map((id) => toScalarU64(id));
      requireUniqueTimesheetIds(ids);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveTimesheetBatchStatus(
            await fetchQueryList(
            '/api/query/timesheets',
            'Failed to read timesheets',
          ),
            organizationId,
            scope,
            ids,
            'validated',
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost('validate_timesheets', {
            params: stdbParamsToJson(
              {
                companyId: scope,
                timesheetIds: ids,
                wipJournalId:
                  wipJournalId != null && wipJournalId !== ''
                    ? toScalarU64(wipJournalId)
                    : null,
                wipAccountId:
                  wipAccountId != null && wipAccountId !== ''
                    ? toScalarU64(wipAccountId)
                    : null,
                wipLaborAccountId:
                  wipLaborAccountId != null && wipLaborAccountId !== ''
                    ? toScalarU64(wipLaborAccountId)
                    : null,
              },
              'ValidateTimesheetsParams',
            ),
          });
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to validate timesheets',
          );
        },
        afterDispatch: () => invalidateTimesheetQueues(qc, organizationId),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  });
}

export type RejectTimesheetsInput = {
  companyId: bigint | number | string | null
  timesheetIds: (string | number | bigint)[]
  reason: string
}

export function useRejectTimesheets(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<ResolvedOperationEffectOutcome, Error, RejectTimesheetsInput>({
    mutationFn: async ({ timesheetIds, companyId, reason }) => {
      const scope = companyId != null ? toScalarU64(companyId) : null
      const ids = timesheetIds.map((id) => toScalarU64(id))
      requireUniqueTimesheetIds(ids)
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () =>
          resolveTimesheetBatchStatus(
            await fetchQueryList(
            '/api/query/timesheets',
            'Failed to read timesheets',
          ),
            organizationId,
            scope,
            ids,
            'rejected',
          ),
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost('reject_timesheets', {
            params: stdbParamsToJson(
              { companyId: scope, timesheetIds: ids, reason },
              'RejectTimesheetsParams',
            ),
          })
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to reject timesheets',
          )
        },
        afterDispatch: () => invalidateTimesheetQueues(qc, organizationId),
        readbackAttempts: 6,
        readbackDelayMs: 150,
      })
      return requireResolvedOperationEffect(outcome)
    },
  })
}

export type ReopenTimesheetsInput = {
  companyId: bigint | number | string | null
  timesheetIds: (string | number | bigint)[]
  reason?: string | null
}

export function useReopenTimesheets(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ReopenTimesheetsInput>({
    mutationFn: async ({ timesheetIds, companyId, reason }) => {
      const { urlPath, init } = stdbBffCommandPost("reopen_timesheets", { params: stdbParamsToJson({
          companyId: companyId != null ? toScalarU64(companyId) : null,
          timesheetIds: timesheetIds.map((id) => toScalarU64(id)),
          reason: reason ?? null,
        }, "ReopenTimesheetsParams") })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to reopen timesheets')
    },
    onSuccess: () => invalidateTimesheetQueues(qc, organizationId),
  })
}

export type BillTimesheetsInput = {
  companyId: bigint | number | string
  timesheetIds: (string | number | bigint)[]
  journalId: bigint | number | string
  incomeAccountId: bigint | number | string
  partnerId: bigint | number | string
  invoiceDate: Date | string | number
  /** Optional sale tax IDs; empty lets the server pick company Sale tax (pack GST/VAT). */
  taxIds?: (string | number | bigint)[]
  fiscalPositionId?: bigint | number | string | null
}

export function useBillTimesheets(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<ResolvedOperationEffectOutcome, Error, BillTimesheetsInput>({
    mutationFn: async ({
      timesheetIds,
      companyId,
      journalId,
      incomeAccountId,
      partnerId,
      invoiceDate,
      taxIds,
      fiscalPositionId,
    }) => {
      const scope = toScalarU64(companyId);
      const ids = timesheetIds.map((id) => toScalarU64(id));
      requireUniqueTimesheetIds(ids);
      const outcome = await executeOperationWithCanonicalReadback({
        resolveEffect: async () => {
          const rows = await fetchQueryList(
            '/api/query/timesheets',
            'Failed to read timesheets',
          );
          const effects = ids.map((id) =>
            resolveTimesheetBillingEffect(rows, organizationId, scope, id),
          );
          if (effects.some((effect) => effect == null)) return null;
          const invoiceIds = new Set(
            effects.map((effect) => effect?.invoiceId),
          );
          if (invoiceIds.size !== 1) return null;
          const invoiceId = BigInt([...invoiceIds][0]!);
          const invoices = await fetchQueryList(
            '/api/query/account-moves',
            'Failed to read billing invoice',
          );
          const matchingInvoices = invoices.filter(
            (invoice) =>
              parseStrictU64(invoice.id) === invoiceId &&
              parseStrictU64(invoice.organizationId) === organizationId &&
              parseStrictU64(invoice.companyId) === scope,
          );
          if (matchingInvoices.length !== 1) return null;
          return { resource: 'account-moves', id: invoiceId.toString() };
        },
        dispatch: async () => {
          const { urlPath, init } = stdbBffCommandPost('bill_timesheets', {
            params: stdbParamsToJson(
              {
                companyId: scope,
                timesheetIds: ids,
                journalId: toScalarU64(journalId),
                incomeAccountId: toScalarU64(incomeAccountId),
                partnerId: toScalarU64(partnerId),
                invoiceDate: stbTimestampFromDate(
                  invoiceDate instanceof Date
                    ? invoiceDate
                    : new Date(invoiceDate),
                ),
                taxIds: (taxIds ?? []).map((id) => toScalarU64(id)),
                fiscalPositionId:
                  fiscalPositionId != null &&
                  String(fiscalPositionId).trim() !== ''
                    ? toScalarU64(fiscalPositionId)
                    : null,
              },
              'BillTimesheetsParams',
            ),
          });
          return decodeOperationDispatch(
            await apiFetch(urlPath, init),
            'Failed to bill timesheets',
          );
        },
        afterDispatch: async () => {
          invalidateTimesheetQueues(qc, organizationId);
          await Promise.all([
            qc.invalidateQueries({
              queryKey: ['sale-orders', rqBigIntKey(organizationId)],
            }),
            qc.invalidateQueries({
              queryKey: ['account-moves', rqBigIntKey(organizationId)],
            }),
          ]);
        },
        readbackAttempts: 6,
        readbackDelayMs: 150,
      });
      return requireResolvedOperationEffect(outcome);
    },
  })
}

// ── CSV imports (organization_id, company_id, csv_data) ───────────────────────

import { responseErrorMessage as parseCallErrorProjects } from "@lumiere/api-client/response-error"

export function useImportProjectCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_project_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorProjects(res))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['projects', rqBigIntKey(companyId)] }),
  })
}

export function useImportTaskCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_task_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorProjects(res))
    },
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ['tasks', rqBigIntKey(companyId)] }),
  })
}

export function useImportTimesheetCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_timesheet_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorProjects(res))
    },
    onSuccess: () => invalidateTimesheetQueues(qc, organizationId),
  })
}

/** Projects / tasks / timesheet CSV import mutations. */
export function useProjectsCsvImportMutations(organizationId: bigint, companyId: bigint) {
  return {
    importProject: useImportProjectCsv(organizationId, companyId),
    importTask: useImportTaskCsv(organizationId, companyId),
    importTimesheet: useImportTimesheetCsv(organizationId, companyId),
  }
}

export type ProjectsCsvImportMutations = ReturnType<typeof useProjectsCsvImportMutations>

// ── Wave E reads / mutations ─────────────────────────────────────────────────

export function useCapacityForecastByEmployee(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['capacity-forecast-by-employee', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/capacity-forecast-by-employee',
        'Failed to fetch capacity forecast',
      ),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectChangeOrders(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['project-change-orders', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/project-change-orders', 'Failed to fetch change orders'),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectBaselines(organizationId: bigint, initialData?: QueryRows) {
  return useQuery<QueryRows>({
    queryKey: ['project-baselines', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/project-baselines', 'Failed to fetch project baselines'),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectEarnedValueByProject(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['project-earned-value-by-project', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/project-earned-value-by-project',
        'Failed to fetch earned value',
      ),
    staleTime: 30_000,
    initialData,
  })
}

export function useProjectIntegrationIntents(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['project-integration-intents', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList(
        '/api/query/project-integration-intents',
        'Failed to fetch project integration intents',
      ),
    refetchInterval: (query) => query.state.data?.some((row) =>
      row.status === "delivery_queued" || row.status === "delivery_claimed") ? 15_000 : false,
    staleTime: 30_000,
    initialData,
  })
}

export function useCreateProjectChangeOrder(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for change orders')
      const { urlPath, init } = stdbBffCommandPost("create_project_change_order", {
        companyId: companyId,
        params: stdbParamsToJson(params, "CreateProjectChangeOrderParams"),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error((await parseCallErrorProjects(r)) || 'Failed to create change order')
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['project-change-orders', k] })
      void qc.invalidateQueries({ queryKey: ['project-margin-by-project', k] })
    },
  })
}

export type ApplyProjectChangeOrderInput = {
  changeOrderId: bigint | number | string
  metadata?: string | null
}

export function useApplyProjectChangeOrder(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ApplyProjectChangeOrderInput>({
    mutationFn: async ({ changeOrderId, metadata }) => {
      if (companyId == null || companyId <= 0n) {
        throw new Error('companyId is required to apply a change order')
      }
      const r = await apiFetch('/api/operations/erp.apply_project_change_order', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: stringifyReducerCommandBody({
          companyId: toScalarU64(companyId),
          changeOrderId: toScalarU64(changeOrderId),
          params: stdbParamsToJson(
            { metadata: metadata ?? null },
            'ApplyProjectChangeOrderParams',
          ),
        }),
      })
      if (!r.ok) {
        throw new Error((await parseCallErrorProjects(r)) || 'Failed to apply change order')
      }
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['project-change-orders', k] })
      void qc.invalidateQueries({ queryKey: ['project-baselines', k] })
      void qc.invalidateQueries({ queryKey: ['project-earned-value-by-project', k] })
      void qc.invalidateQueries({ queryKey: ['project-margin-by-project', k] })
      void qc.invalidateQueries({ queryKey: ['tasks', k] })
      void qc.invalidateQueries({ queryKey: ['projects', k] })
    },
  })
}

export function useLinkSubcontractorCost(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for subcontractor link')
      const { urlPath, init } = stdbBffCommandPost("link_subcontractor_cost_to_project", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) {
        throw new Error((await r.text().catch(() => '')) || 'Failed to link subcontractor cost')
      }
    },
    onSuccess: () => {
      const k = rqBigIntKey(organizationId)
      void qc.invalidateQueries({ queryKey: ['project-subcontractor-costs', k] })
      void qc.invalidateQueries({ queryKey: ['project-margin-by-project', k] })
      void qc.invalidateQueries({ queryKey: ['project-earned-value-by-project', k] })
    },
  })
}

export function useCreateProjectIntegrationIntent(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_project_integration_intent", { params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) {
        throw new Error('Failed to save the integration request.')
      }
    },
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ['project-integration-intents', rqBigIntKey(organizationId)],
      })
    },
  })
}

/** Only this explicit action authorizes delivery. Never replay a queued command automatically. */
export function useQueueProjectDelivery(
  scope: DeliveryScope,
  projects: readonly DeliveryProject[],
  allowed: readonly DeliveryType[],
) {
  const qc = useQueryClient()
  return useMutation({
    retry: false,
    networkMode: "always",
    gcTime: 0,
    mutationFn: async (form: DeliveryForm) => {
      const input = projectDeliveryInput(scope, projects, allowed, form)
      const outcome = await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: () => dispatchNamedOperation("queue_project_delivery", input, "Delivery was rejected."),
        resolveEffect: async () => projectDeliveryEffect(
          await fetchQueryList("/api/query/project-integration-intents", "Could not read delivery status."),
          scope,
          input,
        ),
      })
      if (outcome.kind === "rejected") {
        throw new Error("Delivery was rejected. Check permissions, project, document details and request key.")
      }
      if (outcome.kind === "outcome-unknown") {
        throw new Error("Delivery is unverified. Check the original request and provider before retrying.")
      }
      return outcome.ref
    },
    onSettled: () => qc.invalidateQueries({
      queryKey: ["project-integration-intents", rqBigIntKey(scope.organizationId)],
    }),
  })
}

export function useRefreshCapacityForecast(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for forecast refresh')
      const { urlPath, init } = stdbBffCommandPost("refresh_capacity_forecast", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error((await r.text().catch(() => '')) || 'Failed to refresh forecast')
    },
    onSuccess: () => invalidateCapacity(qc, organizationId, "booking"),
  })
}

export function useRefreshProjectEarnedValue(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Record<string, unknown>>({
    mutationFn: async (params) => {
      if (companyId == null) throw new Error('companyId is required for EVM refresh')
      const { urlPath, init } = stdbBffCommandPost("refresh_project_earned_value", { companyId: companyId, params: stdbParamsToJson(params) })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error((await r.text().catch(() => '')) || 'Failed to refresh EVM')
    },
    onSuccess: () => {
      void qc.invalidateQueries({
        queryKey: ['project-earned-value-by-project', rqBigIntKey(organizationId)],
      })
    },
  })
}

// Re-export cross-domain dependency so callers import from one place
export { useEmployees } from "./hr"

// ── Types (re-exported so client components import from one place) ────────────
export type {
  CreateProjectParams,
  CreateTaskParams,
  HrResource,
  ProjectProject,
  ProjectTask,
  ProjectTimesheet,
} from '@lumiere/stdb/types'
