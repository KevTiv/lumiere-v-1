"use client"

import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { invalidateCapacity } from "../capacity-refresh"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import { apiFetch, fetchQueryList, type QueryRows, rqBigIntKey } from "../../http"
import type {
  CreateLeaveRequestParams,
  CreateLeaveTypeParams,
  HrLeave,
  HrLeaveType,
  UpdateLeaveTypeParams,
} from "@lumiere/stdb/types"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import {
  finalizeCreateLeaveRequestParams,
  finalizeUpdateLeaveTypeParams,
} from "../hr-params-merge"
import { dispatchNamedOperation } from "../../operation-dispatch"
import { executeOperationWithCanonicalReadback, type CanonicalRecordRef } from "../operation-effect"
import { cancellationReason, resolveLeaveStateEffect, type HrLeaveStateTag } from "../hr-leave-approval"
import { responseErrorMessage } from "@lumiere/api-client/response-error"

async function readLeaveStateEffect(
  organizationId: bigint,
  companyId: bigint,
  leaveId: bigint,
  expected: readonly HrLeaveStateTag[],
  failure: string,
): Promise<CanonicalRecordRef> {
  const rows = await fetchQueryList("/api/query/leave-requests", "Failed to read leave request")
  const effect = resolveLeaveStateEffect(rows, organizationId, companyId, leaveId, expected)
  if (!effect) throw new Error(failure)
  return effect
}


export function useLeaveRequests(
  organizationId: bigint,
  initialData?: HrLeave[],
) {
  return useQuery<HrLeave[]>({
    queryKey: ['hr-leave-requests', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/leave-requests', 'Failed to fetch leave requests'),
    staleTime: 30_000,
    initialData,
  })
}

/** Bounded queue: leave requests awaiting approval (Confirm | ValidatedOne). */
export function useLeavesToApprove(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ['hr-leaves-to-approve', rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList('/api/query/leaves-to-approve', 'Failed to fetch leaves to approve'),
    staleTime: 15_000,
    initialData,
  })
}


export function useLeaveTypes(
  organizationId: bigint,
  initialData?: HrLeaveType[],
) {
  return useQuery<HrLeaveType[]>({
    queryKey: ['hr-leave-types', rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList('/api/query/leave-types', 'Failed to fetch leave types'),
    staleTime: 30_000,
    initialData,
  })
}


export function useCreateLeaveRequest(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, Partial<CreateLeaveRequestParams>>({
    mutationFn: async (params) => {
      const finalized = finalizeCreateLeaveRequestParams(params)
      const { urlPath, init } = stdbBffCommandPost("create_leave_request", { companyId: companyId, params: stdbParamsToJson(finalized) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create leave request')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['hr-leave-requests', rqBigIntKey(organizationId)] }),
  })
}


export function useCreateLeaveType(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLeaveTypeParams>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("create_leave_type", { companyId: companyId, params: stdbParamsToJson(params, "CreateLeaveTypeParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to create leave type')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['hr-leave-types', rqBigIntKey(organizationId)] }),
  })
}

export function useUpdateLeaveType(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { leaveTypeId: ScalarId; params: Partial<UpdateLeaveTypeParams> }>({
    mutationFn: async ({ leaveTypeId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_leave_type", { companyId: companyId, leaveTypeId: toScalarU64(leaveTypeId), params: stdbParamsToJson(finalizeUpdateLeaveTypeParams(params)) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error('Failed to update leave type')
    },
    onSuccess: () =>
      qc.invalidateQueries({ queryKey: ['hr-leave-types', rqBigIntKey(organizationId)] }),
  })
}

function invalidateLeaveWorklists(queryClient: QueryClient, organizationId: bigint) {
  const key = rqBigIntKey(organizationId)
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: ['hr-leave-requests', key] }),
    queryClient.invalidateQueries({ queryKey: ['hr-leaves-to-approve', key] }),
    queryClient.invalidateQueries({ queryKey: ['hr-leave-allocations', key] }),
    invalidateCapacity(queryClient, organizationId, "schedule"),
  ])
}

export function useSubmitLeave(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, ScalarId>({
    mutationFn: async (leaveId) => {
      const id = toScalarU64(leaveId)
      const { urlPath, init } = stdbBffCommandPost("submit_leave", { companyId: companyId, leaveId: id })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await responseErrorMessage(r))
      return readLeaveStateEffect(organizationId, companyId, id, ["Confirm"], "Leave did not read back as submitted")
    },
    onSuccess: () => invalidateLeaveWorklists(qc, organizationId),
  })
}

export function useApproveLeave(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, ScalarId>({
    mutationFn: async (leaveId) => {
      const id = toScalarU64(leaveId)
      const { urlPath, init } = stdbBffCommandPost("approve_leave", { companyId: companyId, leaveId: id })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await responseErrorMessage(r))
      return readLeaveStateEffect(organizationId, companyId, id, ["ValidatedOne", "Validated"], "Leave approval did not take effect; it may be waiting on a workflow review")
    },
    onSuccess: () => invalidateLeaveWorklists(qc, organizationId),
  })
}

export function useCancelApprovedLeave(
  organizationId: bigint,
  companyId: bigint,
  unverified: string,
) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, { leaveId: bigint; reason: string }>({
    retry: false,
    networkMode: "always",
    gcTime: 0,
    mutationFn: async ({ leaveId, reason }) => {
      const normalized = cancellationReason(reason)
      if (!normalized || leaveId <= 0n || organizationId <= 0n || companyId <= 0n) {
        throw new Error("A scoped leave request and a reason of 1 to 500 characters are required")
      }
      const outcome = await executeOperationWithCanonicalReadback({
        resolveBeforeDispatch: false,
        dispatch: () => dispatchNamedOperation("cancel_approved_leave", {
          companyId, leaveId, reason: normalized,
        }, "Leave cancellation was rejected."),
        resolveEffect: async () => resolveLeaveStateEffect(
          await fetchQueryList("/api/query/leave-requests", unverified),
          organizationId, companyId, leaveId, ["Cancelled"],
        ),
      })
      if (outcome.kind === "rejected") throw outcome.error
      if (outcome.kind === "outcome-unknown") throw new Error(unverified)
      return outcome.ref
    },
    // An interrupted response may have committed the reversal. Refresh even on error.
    onSettled: () => invalidateLeaveWorklists(qc, organizationId),
  })
}

export function useRefuseLeave(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<CanonicalRecordRef, Error, ScalarId>({
    mutationFn: async (leaveId) => {
      const id = toScalarU64(leaveId)
      const { urlPath, init } = stdbBffCommandPost("refuse_leave", { companyId: companyId, leaveId: id })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await responseErrorMessage(r))
      return readLeaveStateEffect(organizationId, companyId, id, ["Refused"], "Leave did not read back as refused")
    },
    onSuccess: () => invalidateLeaveWorklists(qc, organizationId),
  })
}

export function useResetLeaveToDraft(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (leaveId) => {
      const id = toScalarU64(leaveId)
      const { urlPath, init } = stdbBffCommandPost("reset_leave_to_draft", { companyId, leaveId: id })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await responseErrorMessage(r))
      await readLeaveStateEffect(organizationId, companyId, id, ["Draft"], "Leave did not return to draft")
    },
    onSuccess: () => invalidateLeaveWorklists(qc, organizationId),
  })
}

// ── Mutations: Contract Workflow ────────────────────────────────────────────

