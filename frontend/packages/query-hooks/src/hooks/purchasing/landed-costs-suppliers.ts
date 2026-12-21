"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage as parseCallErrorPo } from "@lumiere/api-client/response-error"
import { withCompanyScope } from "@lumiere/erp-shared/org-scoped"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { scalarToU64 as toScalarU64, type ScalarId } from "@lumiere/erp-shared/u64"
import {
  APPLY_LANDED_COST_AFFECTS,
  LANDED_COST_DRAFT_AFFECTS,
  POST_LANDED_COST_AFFECTS,
  SUPPLIER_INTAKE_TRANSITION_AFFECTS,
  WorkflowError,
  workflowErrorFromResponse,
} from "@lumiere/erp-workflows"
import { stdbBffCommandPost } from "@lumiere/stdb/commands"
import type {
  AddLandedCostLineParams,
  CreateLandedCostParams,
  CreatePartnerBankParams,
  UpdateLandedCostParams,
} from "@lumiere/stdb/types"
import { apiFetch, rqBigIntKey, type QueryRow } from "../../http"
import { mergeReducerParams } from "../params-merge-utils"
import { toSubmitSupplierIntakeParams } from "../purchasing-supplier-intake"
import { invalidateQueryResources } from "../workflow"
import { invalidateLandedAndPo, invalidateSupplierIntakes } from "./shared"

type LandedCostReducer = "compute_landed_costs" | "post_landed_costs" | "cancel_landed_cost"

async function landedCostCommand(reducer: LandedCostReducer, landedCostId: ScalarId, fallback: string): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost(reducer, { landedCostId: toScalarU64(landedCostId) })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), fallback)
}

export const computeLandedCostsCommand = (landedCostId: ScalarId) =>
  landedCostCommand("compute_landed_costs", landedCostId, "Failed to compute landed costs")
export const postLandedCostsCommand = (landedCostId: ScalarId) =>
  landedCostCommand("post_landed_costs", landedCostId, "Failed to post landed costs")
export const cancelLandedCostCommand = (landedCostId: ScalarId) =>
  landedCostCommand("cancel_landed_cost", landedCostId, "Failed to cancel landed cost")

export async function applyLandedCostsCommand(
  companyId: bigint | undefined,
  landedCostId: ScalarId,
): Promise<void> {
  if (companyId == null || companyId === 0n) {
    throw new WorkflowError("validation", "companyId is required to apply landed costs")
  }
  const { urlPath, init } = stdbBffCommandPost("apply_landed_costs", {
    companyId: companyId,
    landedCostId: toScalarU64(landedCostId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to apply landed costs")
  }
}

export async function reviewSupplierIntakeCommand({
  intakeId,
  notes,
}: {
  intakeId: ScalarId
  notes?: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("review_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    notes: notes ?? null,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to review supplier intake")
  }
}

export async function approveSupplierIntakeCommand({
  intakeId,
  partnerId,
}: {
  intakeId: ScalarId
  partnerId: ScalarId
}): Promise<void> {
  if (partnerId === "" || Number(partnerId) <= 0) {
    throw new WorkflowError("validation", "Link a vendor partner to the supplier intake before approving it")
  }
  const { urlPath, init } = stdbBffCommandPost("approve_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    partnerId: toScalarU64(partnerId),
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to approve supplier intake")
  }
}

export async function rejectSupplierIntakeCommand({
  intakeId,
  reason,
}: {
  intakeId: ScalarId
  reason: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("reject_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    rejectionReason: reason,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to reject supplier intake")
  }
}

export async function holdSupplierIntakeCommand({
  intakeId,
  reason,
}: {
  intakeId: ScalarId
  reason: string
}): Promise<void> {
  const { urlPath, init } = stdbBffCommandPost("hold_supplier_intake", {
    intakeId: toScalarU64(intakeId),
    notes: reason,
  })
  const r = await apiFetch(urlPath, init)
  if (!r.ok) {
    throw workflowErrorFromResponse(r.status, await r.text().catch(() => ""), "Failed to hold supplier intake")
  }
}

export function useCreateLandedCost(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, CreateLandedCostParams & { companyId?: ScalarId }>({
    mutationFn: async (params) => {
      const scoped = withCompanyScope(params as QueryRow, companyId)
      const cid =
        companyId != null
          ? Number(companyId)
          : scoped.companyId != null
            ? Number(scoped.companyId)
            : undefined
      if (cid == null || !Number.isFinite(cid)) {
        throw new Error("companyId is required to create landed cost")
      }
      const { companyId: _drop, ...payload } = scoped
      const { urlPath, init } = stdbBffCommandPost("create_landed_cost", { companyId: BigInt(cid), params: stdbParamsToJson(payload as object, "CreateLandedCostParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to create landed cost")
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useUpdateLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; params: Partial<UpdateLandedCostParams> }>({
    mutationFn: async ({ landedCostId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_landed_cost", { landedCostId: toScalarU64(landedCostId), params: stdbParamsToJson(params as object, "UpdateLandedCostParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update landed cost")
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useDeleteLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (landedCostId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_landed_cost", { landedCostId: toScalarU64(landedCostId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete landed cost")
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useAddLandedCostLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; params: AddLandedCostLineParams }>({
    mutationFn: async ({ landedCostId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("add_landed_cost_line", { landedCostId: toScalarU64(landedCostId), params: stdbParamsToJson(params as object, "AddLandedCostLineParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to add landed cost line")
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useRemoveLandedCostLine(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; lineId: ScalarId }>({
    mutationFn: async ({ lineId }) => {
      const { urlPath, init } = stdbBffCommandPost("remove_landed_cost_line", { lineId: toScalarU64(lineId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to remove landed cost line")
    },
    onSuccess: () => invalidateLandedAndPo(qc, organizationId),
  })
}

export function useComputeLandedCosts(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: computeLandedCostsCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, LANDED_COST_DRAFT_AFFECTS),
  })
}

export function usePostLandedCosts(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: postLandedCostsCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, POST_LANDED_COST_AFFECTS),
  })
}

export function useApplyLandedCosts(organizationId: bigint, companyId?: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { landedCostId: ScalarId; companyId?: ScalarId }>({
    mutationFn: ({ landedCostId, companyId: rowCompany }) =>
      applyLandedCostsCommand(companyId ?? (rowCompany != null ? BigInt(String(rowCompany)) : undefined), landedCostId),
    onSuccess: () => invalidateQueryResources(qc, organizationId, APPLY_LANDED_COST_AFFECTS),
  })
}

export function useCancelLandedCost(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: cancelLandedCostCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, LANDED_COST_DRAFT_AFFECTS),
  })
}

export function useCreateSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("submit_supplier_intake", {
        params: toSubmitSupplierIntakeParams(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to submit supplier intake")
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useUpdateSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; params: QueryRow }>({
    mutationFn: async ({ intakeId, params }) => {
      const { urlPath, init } = stdbBffCommandPost("update_supplier_intake", { intakeId: toScalarU64(intakeId), params: stdbParamsToJson(params as object) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to update supplier intake")
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useDeleteSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, ScalarId>({
    mutationFn: async (intakeId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_supplier_intake", { intakeId: toScalarU64(intakeId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to delete supplier intake")
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

/** Submits a new supplier intake (same reducer as {@link useCreateSupplierIntake}). */
export function useSubmitSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, QueryRow>({
    mutationFn: async (params) => {
      const { urlPath, init } = stdbBffCommandPost("submit_supplier_intake", {
        params: toSubmitSupplierIntakeParams(params),
      })
      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error("Failed to submit supplier intake")
    },
    onSuccess: () => invalidateSupplierIntakes(qc, organizationId),
  })
}

export function useReviewSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reviewerNotes?: string }>({
    mutationFn: ({ intakeId, reviewerNotes }) => reviewSupplierIntakeCommand({ intakeId, notes: reviewerNotes }),
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useApproveSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; partnerId: ScalarId }>({
    mutationFn: approveSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useRejectSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reason: string }>({
    mutationFn: rejectSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useHoldSupplierIntake(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation<void, Error, { intakeId: ScalarId; reason: string }>({
    mutationFn: holdSupplierIntakeCommand,
    onSuccess: () => invalidateQueryResources(qc, organizationId, SUPPLIER_INTAKE_TRANSITION_AFFECTS),
  })
}

export function useImportPurchaseOrderCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_purchase_order_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ["purchase-orders", k] })
    },
  })
}

export function useImportPurchaseOrderLineCsv(organizationId: bigint, companyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_purchase_order_line_csv", { companyId: companyId, csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      const k = rqBigIntKey(companyId)
      void qc.invalidateQueries({ queryKey: ["purchase-order-lines", k] })
    },
  })
}

export function useImportSupplierInfoCsv(organizationId: bigint, productsQueryKeyId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (csvData: string) => {
      const { urlPath, init } = stdbBffCommandPost("import_supplier_info_csv", { csvData: csvData })

      const res = await apiFetch(urlPath, init)
      if (!res.ok) throw new Error(await parseCallErrorPo(res))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["products", productsQueryKeyId] })
    },
  })
}

export function usePurchasingCsvImportMutations(organizationId: bigint, companyId: bigint) {
  return {
    importPurchaseOrder: useImportPurchaseOrderCsv(organizationId, companyId),
    importPurchaseOrderLine: useImportPurchaseOrderLineCsv(organizationId, companyId),
    importSupplierInfo: useImportSupplierInfoCsv(organizationId, companyId),
  }
}

export function useCreatePartnerBank(
  organizationId: bigint,
  options?: { companyId?: bigint },
) {
  const qc = useQueryClient()
  const scopedCompanyId = options?.companyId
  return useMutation<void, Error, CreatePartnerBankParams>({
    mutationFn: async (params) => {
      const merged = mergeReducerParams(
        scopedCompanyId != null ? { companyId: scopedCompanyId } : {},
        params,
      )
      const { urlPath, init } = stdbBffCommandPost("create_partner_bank", { params: stdbParamsToJson(merged as object, "CreatePartnerBankParams") })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["partner-banks", rqBigIntKey(organizationId)] })
    },
  })
}

export function useUpdatePartnerBank(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (args: { bankId: ScalarId; params: QueryRow }) => {
      const { urlPath, init } = stdbBffCommandPost("update_partner_bank", { bankId: toScalarU64(args.bankId), params: stdbParamsToJson(args.params as object) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["partner-banks", rqBigIntKey(organizationId)] })
    },
  })
}

export function useDeletePartnerBank(organizationId: bigint) {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: async (bankId: ScalarId) => {
      const { urlPath, init } = stdbBffCommandPost("delete_partner_bank", { bankId: toScalarU64(bankId) })

      const r = await apiFetch(urlPath, init)
      if (!r.ok) throw new Error(await parseCallErrorPo(r))
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["partner-banks", rqBigIntKey(organizationId)] })
    },
  })
}
