"use client"

import { useMutation, useQueryClient } from "@tanstack/react-query"
import { responseErrorMessage } from "@lumiere/api-client/response-error"
import { stdbParamsToJson } from "@lumiere/erp-shared/stdb-params-json"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { OperationRequestError } from "@lumiere/api-client"
import { workflowVersionStatus } from "@lumiere/erp-shared/state-registry"
import { dispatchNamedOperation } from "../operation-dispatch"
import { apiFetch, fetchQueryList, rqBigIntKey } from "../http"

export const builderModels = [
  "sale_order",
  "purchase_order",
  "account_move",
  "account_payment",
  "stock_picking",
] as const
export type BuilderModel = (typeof builderModels)[number]
export interface BuilderNode {
  key: string
  name: string
  kind: "Start" | "Decision" | "Timer" | "Action" | "End"
  delaySeconds: number
}
export interface BuilderEdge {
  key: string
  source: string
  target: string
  signal: string
  state: string
}
export interface BuilderDraft {
  workflowKey: string
  name: string
  model: BuilderModel
  automatic: boolean
  nodes: BuilderNode[]
  edges: BuilderEdge[]
}
export interface BuilderRevision {
  versionId: string
  revision: string
  workflowId: string
  workflowKey: string
  model: BuilderModel
  name: string
}

export function isBuilderModel(value: unknown): value is BuilderModel {
  return builderModels.some((model) => model === value)
}

interface ScopedRow {
  id?: unknown
  companyId?: unknown
  company_id?: unknown
  organizationId?: unknown
  organization_id?: unknown
}

export interface BuilderWorkflowRow extends ScopedRow {
  workflowKey?: unknown
  workflow_key?: unknown
  model?: unknown
}

export interface BuilderVersionRow extends ScopedRow {
  workflowId?: unknown
  workflow_id?: unknown
  draftRevision?: unknown
  draft_revision?: unknown
  statusTag?: unknown
  status?: unknown
  metadata?: unknown
  name?: unknown
}

export function builderRevisions(
  workflows: readonly BuilderWorkflowRow[],
  versions: readonly BuilderVersionRow[],
  org: bigint,
  company: number,
): BuilderRevision[] {
  const scoped = (row: ScopedRow) =>
    parseStrictU64(row.companyId ?? row.company_id) === BigInt(company) &&
    parseStrictU64(row.organizationId ?? row.organization_id) === org
  const byId = new Map(workflows.filter(scoped).map((w) => [parseStrictU64(w.id), w]))
  const drafts: BuilderRevision[] = []
  for (const row of versions.filter(scoped)) {
    const id = parseStrictU64(row.id)
    const parentId = parseStrictU64(row.workflowId ?? row.workflow_id)
    const revision = parseStrictU64(row.draftRevision ?? row.draft_revision)
    const parent = byId.get(parentId)
    const key = parent?.workflowKey ?? parent?.workflow_key
    const status = workflowVersionStatus.decode(row.statusTag ?? row.status)
    if (
      !id ||
      !parentId ||
      !revision ||
      typeof key !== "string" ||
      !isBuilderModel(parent?.model) ||
      status.kind !== "known" ||
      status.id !== "Draft" ||
      typeof row.metadata !== "string"
    )
      continue
    try {
      const marker = JSON.parse(row.metadata)
      if (marker?.builder_version !== 1 || parseStrictU64(marker.builder_revision) !== revision) continue
    } catch {
      continue
    }
    drafts.push({
      versionId: id.toString(),
      revision: revision.toString(),
      workflowId: parentId.toString(),
      workflowKey: key,
      model: parent.model,
      name: String(row.name ?? key),
    })
  }
  return drafts
}

export class DraftConflict extends Error {}

export async function fetchWorkflowDraft(
  companyId: number,
  ref: BuilderRevision,
  signal?: AbortSignal,
): Promise<unknown> {
  const query = new URLSearchParams({
    companyId: String(companyId),
    workflowVersionId: ref.versionId,
    draftRevision: ref.revision,
  })
  const response = await apiFetch(`/api/query/workflow-draft-detail?${query}`, { signal })
  if (response.status === 409) throw new DraftConflict()
  if (!response.ok) throw new Error(await responseErrorMessage(response, "Workflow draft unavailable"))
  return response.json()
}

export function useSaveWorkflowBuilderDraft(org: bigint, companyId: number) {
  const qc = useQueryClient()
  return useMutation({
    retry: false,
    mutationFn: async ({ draft, base }: { draft: BuilderDraft; base: BuilderRevision | null }) => {
      const params = stdbParamsToJson({
        ...draft,
        versionId: BigInt(base?.versionId ?? 0),
        expectedRevision: BigInt(base?.revision ?? 0),
      })
      try {
        await dispatchNamedOperation(
          "save_workflow_builder_draft",
          { companyId, params },
          "Unable to save draft",
        )
      } catch (error) {
        if (
          error instanceof OperationRequestError &&
          (error.status === 409 || error.message.includes("stale workflow draft revision"))
        )
          throw new DraftConflict(error.message)
        throw error
      }
      // Never infer success from the command response. Read the scoped graph
      // back for content comparison, including the first server-assigned ID.
      const [workflows, versions] = await Promise.all([
        fetchQueryList("/api/query/workflows", "Unable to verify workflow"),
        fetchQueryList("/api/query/workflow-versions", "Unable to verify revision"),
      ])
      const matches = builderRevisions(workflows, versions, org, companyId).filter(
        (ref) =>
          ref.workflowKey === draft.workflowKey &&
          (!base || (ref.versionId === base.versionId && BigInt(ref.revision) > BigInt(base.revision))),
      )
      if (matches.length !== 1) throw new DraftConflict()
      const ref = matches[0]!
      return { ref, detail: await fetchWorkflowDraft(companyId, ref) }
    },
    onSettled: async () => {
      await Promise.all(
        ["workflows", "workflow-versions", "workflow-nodes", "workflow-edges"].map((key) =>
          qc.invalidateQueries({ queryKey: [key, rqBigIntKey(org)] }),
        ),
      )
    },
  })
}
