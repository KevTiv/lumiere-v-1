"use client"

import { phCapture } from "@/lib/posthog-browser"
import { useProposalsModuleSubscription } from "@/lib/module-subscription-hooks"
import { apiFetch } from "@/lib/api-fetch"
import { useDefaultOperatingCompanyBigInt } from "@lumiere/query-hooks/hooks/use-operating-company"
import { useApplyProposalAnalysis } from "@lumiere/query-hooks/hooks/proposals"
import { toast } from "sonner"
import { ProposalWorkspaceWrapper } from "./proposal-workspace-wrapper"
import type { AIAnalysis } from "@lumiere/ui"

interface WorkspaceClientProps {
  proposalId: string
  proposalTitle: string
  organizationId: number
}

function extractErrorMessage(raw: string, fallback: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return fallback
  try {
    const parsed = JSON.parse(trimmed) as unknown
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const record = parsed as Record<string, unknown>
      if (typeof record.error === "string" && record.error.trim()) return record.error
      if (typeof record.message === "string" && record.message.trim()) return record.message
    }
  } catch {
    // Non-JSON error body; fall back to raw text below.
  }
  return trimmed
}

export function WorkspaceClient({ proposalId, proposalTitle, organizationId }: WorkspaceClientProps) {
  useProposalsModuleSubscription()
  const orgId = BigInt(organizationId)
  const companyId = useDefaultOperatingCompanyBigInt(organizationId) ?? 0n
  const applyAnalysis = useApplyProposalAnalysis(orgId, companyId)

  const handleAnalyze = async (text: string): Promise<AIAnalysis> => {
    phCapture("proposal_analysis_requested", { proposal_id: proposalId, organization_id: organizationId })
    const response = await apiFetch("/api/proposals/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, proposalId }),
    })

    if (!response.ok) {
      const errText = await response.text()
      throw new Error(extractErrorMessage(errText, `Analysis request failed (${response.status})`))
    }

    const result = (await response.json()) as AIAnalysis

    // Persist analysis + materialize compliance (Wave D). UI still shows result if persist fails,
    // but warn the user explicitly when compliance rows could not be saved.
    try {
      await applyAnalysis.mutateAsync({
        proposalId,
        source: "analyze_api",
        isMock: false,
        findingsJson: JSON.stringify(result.keyFindings ?? []),
        requirementsJson: JSON.stringify(result.requirements ?? []),
        evaluationCriteriaJson: JSON.stringify(result.evaluationCriteria ?? []),
        suggestedSectionsJson: JSON.stringify(result.suggestedSections ?? []),
        scoreJson: null,
        materializeCompliance: true,
      })
    } catch (error) {
      toast.error("Analysis completed, but failed to save compliance rows.", {
        description: error instanceof Error ? error.message : "Please retry saving or check your connection.",
      })
    }

    return result
  }

  return (
    <ProposalWorkspaceWrapper
      proposalId={proposalId}
      proposalTitle={proposalTitle}
      organizationId={orgId}
      companyId={companyId}
      onAnalyze={handleAnalyze}
    />
  )
}
