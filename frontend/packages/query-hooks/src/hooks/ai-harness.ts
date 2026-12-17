"use client"

import { useMutation } from "@tanstack/react-query"

import type { AiUiContext } from "../ai-ui-context"
import type {
  PolicyControlledRequest,
  PolicyResult,
} from "@lumiere/erp-shared/ai-policy-schemas"
import { apiFetch } from "../http"
import {
  normalizeGatewayActionDraftResponse,
  type GatewayActionDraft,
  type GatewayActionDraftWireDto,
} from "./ai-action-drafts"

export type { AiUiContext } from "../ai-ui-context"

import { HttpResponseError, httpResponseError, responseErrorMessage as parseAiError } from "@lumiere/api-client/response-error"

export function useAiActionDraft() {
  return useMutation({
    mutationFn: async (args: {
      companyId: number
      turnId: string
      recoverOnly?: boolean
      query: string
      uiContext?: AiUiContext
      allowedReducers?: string[]
      allowedEntityTypes?: string[]
      agentId?: number
      teamMemberId?: number
    }) => {
      const r = await apiFetch("/api/ai/actions/draft", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: args.companyId,
          query: args.query,
          turn_id: args.turnId,
          recover_only: args.recoverOnly === true,
          ...(args.uiContext ? { ui_context: args.uiContext } : {}),
          ...(args.allowedReducers?.length ? { allowed_reducers: args.allowedReducers } : {}),
          ...(args.allowedEntityTypes?.length
            ? { allowed_entity_types: args.allowedEntityTypes }
            : {}),
          ...(args.agentId != null ? { agent_id: args.agentId } : {}),
          ...(args.teamMemberId != null ? { team_member_id: args.teamMemberId } : {}),
        }),
      })
      if (!r.ok) throw await httpResponseError(r)
      const wire = (await r.json()) as { drafts?: GatewayActionDraftWireDto[]; run_id?: unknown; recovered_draft_id?: unknown }
      return normalizeGatewayActionDraftResponse(wire)
    },
    // A transport retry keeps the original turn UUID even when the response
    // was lost after the approval request committed.
    retry: (count, error) => count < 1 && (!(error instanceof HttpResponseError) || error.status >= 500 || error.status === 408),
  })
}

export type { GatewayActionDraft } from "./ai-action-drafts"
export type { PolicyControlledRequest, PolicyResult }

export interface AiActionDraftBridgeResponse {
  decision: PolicyResult["decision"]
  draftId?: number
  error?: string
}

export function useAiActionDraftBridge() {
  return useMutation({
    mutationFn: async (args: { companyId: number; input: Record<string, unknown> }) => {
      const correlationId =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `action-draft-${Date.now()}`
      const r = await apiFetch("/api/ai/action-draft/bridge", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          execution: {
            skill: { skill_key: "create_sale_order_draft", version: 1 },
            company_id: args.companyId,
            correlation_id: correlationId,
            input: args.input,
            plan: {
              named_resources: [],
              tool_calls: [
                {
                  tool_name: "create_sale_order",
                  capability: "action_draft",
                },
              ],
              steps: 1,
              expected_rows: 0,
              output_type: "action_draft.create_sale_order.v1",
            },
          },
          candidate_output: null,
        }),
      })
      if (!r.ok) throw new Error(await parseAiError(r))
      const result = (await r.json()) as AiActionDraftBridgeResponse
      if (result.error || result.draftId == null) throw new Error(result.error ?? "No approval draft was created.")
      return result
    },
  })
}

export interface AiPolicyEvaluationInput {
  companyId: number
  skill: PolicyControlledRequest["execution"]["skill"]
  correlationId: string
  input: unknown
  plan: PolicyControlledRequest["execution"]["plan"]
  candidateOutput: unknown
}

export function useAiPolicyEvaluation() {
  return useMutation({
    mutationFn: async (args: AiPolicyEvaluationInput) => {
      const r = await apiFetch("/api/ai/policy/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          companyId: args.companyId,
          skill: args.skill,
          correlationId: args.correlationId,
          input: args.input,
          plan: args.plan,
          candidateOutput: args.candidateOutput,
        }),
      })
      if (!r.ok) throw new Error(await parseAiError(r))
      return (await r.json()) as PolicyResult
    },
  })
}
