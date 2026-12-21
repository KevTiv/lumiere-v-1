"use client"

import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import type { QueryRowFor } from "@lumiere/stdb/query-row-map"
import type {
  Activity,
  Contact,
  ContactSegment,
  ContactTag,
  Lead,
  Opportunity,
  OpportunityStage,
} from "@lumiere/stdb/types"
import { fetchQueryList, rqBigIntKey, type QueryRows } from "../../http"
import { useSubscriptionAwareQuery } from "../../subscription-query"
import { fetchOrganizationUserProfiles } from "../auth"

export function useLeads(
  organizationId: bigint,
  initialData?: Lead[],
) {
  return useSubscriptionAwareQuery("leads", organizationId, { initialData })
}

export function useOpportunities(
  organizationId: bigint,
  initialData?: Opportunity[],
) {
  return useSubscriptionAwareQuery("opportunities", organizationId, { initialData })
}

export function useOpportunityLines(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ["opportunity-lines", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/opportunity-lines", "Failed to fetch opportunity lines"),
    staleTime: 30_000,
    initialData,
  })
}

export function useOpportunityStages(
  organizationId: bigint,
  initialData?: OpportunityStage[],
) {
  return useSubscriptionAwareQuery("opportunity-stages", organizationId, {
    initialData,
    staleTime: 60_000,
  })
}

export function useContacts(
  organizationId: bigint,
  initialData?: Contact[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery("contacts", organizationId, { initialData, scopeKey })
}

/** Phone, WhatsApp, and mobile-money identities for CRM contacts. */
export function useContactPhoneIdentities(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-phone-identities">[],
) {
  return useSubscriptionAwareQuery("contact-phone-identities", organizationId, {
    initialData,
  })
}

/** Explicit commercial and operational roles assigned to CRM contacts. */
export function useContactRoleAssignments(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-role-assignments">[],
) {
  return useSubscriptionAwareQuery("contact-role-assignments", organizationId, {
    initialData,
  })
}

export function useContactTags(
  organizationId: bigint,
  initialData?: ContactTag[],
) {
  return useQuery<ContactTag[]>({
    queryKey: ["contact-tags", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/contact-tags", "Failed to fetch contact tags"),
    staleTime: 30_000,
    initialData,
  })
}

export function useContactCategories(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  return useQuery<QueryRows>({
    queryKey: ["contact-categories", rqBigIntKey(organizationId)],
    queryFn: () =>
      fetchQueryList("/api/query/contact-categories", "Failed to fetch contact categories"),
    staleTime: 30_000,
    initialData,
  })
}

export function useContactSegments(
  organizationId: bigint,
  initialData?: ContactSegment[],
) {
  return useQuery<ContactSegment[]>({
    queryKey: ["contact-segments", rqBigIntKey(organizationId)],
    queryFn: () => fetchQueryList("/api/query/contact-segments", "Failed to fetch contact segments"),
    staleTime: 30_000,
    initialData,
  })
}

export function useActivities(
  organizationId: bigint,
  initialData?: Activity[],
) {
  return useSubscriptionAwareQuery("activities", organizationId, { initialData })
}

export function useUsers(
  organizationId: bigint,
  initialData?: QueryRows,
) {
  const session = useErpSession()
  const orgKey = rqBigIntKey(organizationId)
  const enabled =
    !!session.identity &&
    session.identity !== "unknown" &&
    organizationId > 0n &&
    orgKey === String(session.organizationId)

  return useQuery<QueryRows>({
    queryKey: ["users", orgKey, enabled ? session.identity : null],
    queryFn: () => fetchOrganizationUserProfiles(),
    enabled,
    retry: (failureCount, error) => {
      const status = "status" in error ? error.status : undefined
      if (status === 401 || status === 403) return false
      return failureCount < 3
    },
    staleTime: 60_000,
    initialData: enabled ? initialData : undefined,
  })
}

export function usePrivacyConsents(
  organizationId: bigint,
  initialData?: QueryRowFor<"privacy-consent">[],
) {
  return useSubscriptionAwareQuery("privacy-consent", organizationId, { initialData })
}

export function useContactRelationships(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-relationships">[],
) {
  return useSubscriptionAwareQuery("contact-relationships", organizationId, { initialData })
}

export function useOpportunityPresence(
  organizationId: bigint,
  initialData?: QueryRowFor<"opportunity-presence">[],
) {
  return useSubscriptionAwareQuery("opportunity-presence", organizationId, { initialData })
}

export function useCrmForecastSnapshots(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-forecast-snapshots">[],
) {
  return useSubscriptionAwareQuery("crm-forecast-snapshots", organizationId, { initialData })
}

export function useAssignmentRules(
  organizationId: bigint,
  initialData?: QueryRowFor<"assignment-rules">[],
) {
  return useSubscriptionAwareQuery("assignment-rules", organizationId, { initialData })
}

export function useLeadSources(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-sources">[],
) {
  return useSubscriptionAwareQuery("lead-sources", organizationId, {
    initialData,
    staleTime: 60_000,
  })
}

export function useLeadLostReasons(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-lost-reasons">[],
) {
  return useSubscriptionAwareQuery("lead-lost-reasons", organizationId, {
    initialData,
    staleTime: 60_000,
  })
}

export function useLeadScores(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-scores">[],
) {
  return useSubscriptionAwareQuery("lead-scores", organizationId, { initialData })
}

export function useLeadScoreFactors(
  organizationId: bigint,
  initialData?: QueryRowFor<"lead-score-factors">[],
) {
  return useSubscriptionAwareQuery("lead-score-factors", organizationId, { initialData })
}

export function useContactSegmentRules(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-segment-rules">[],
) {
  return useSubscriptionAwareQuery("contact-segment-rules", organizationId, { initialData })
}

export function useContactRelationshipInsights(
  organizationId: bigint,
  initialData?: QueryRowFor<"contact-relationship-insights">[],
) {
  return useSubscriptionAwareQuery("contact-relationship-insights", organizationId, {
    initialData,
  })
}

export function useCrmConversations(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-conversations">[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery("crm-conversations", organizationId, { initialData, scopeKey })
}

export function useCrmConversationMessages(
  organizationId: bigint,
  initialData?: QueryRowFor<"crm-conversation-messages">[],
  scopeKey?: string,
) {
  return useSubscriptionAwareQuery("crm-conversation-messages", organizationId, {
    initialData,
    scopeKey,
  })
}
