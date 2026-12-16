import type { CaptureResult } from "posthog-js"
import { isWorkflowSearchKey } from "./workflow-search-events"

const productEvents = new Set([
  "$pageview",
  "ai_action_draft_approved",
  "ai_import_analyzed",
  "ai_import_completed",
  "application_error",
  "assistant_opened",
  "assistant_turn_submitted",
  "assistant_recovery_clicked",
  "crm_follow_up_scheduled",
  "crm_record_action",
  "helpdesk_ticket_closed",
  "lead_created",
  "onboarding_completed",
  "opportunity_converted_to_order",
  "proposal_analysis_requested",
  "sale_order_cancelled",
  "sale_order_confirmed",
  "sale_order_created",
  "user_sign_in_failed",
  "user_sign_up_failed",
  "user_signed_in",
  "user_signed_up",
  "workflow_transition",
  "workflow_search_selected",
  "workflow_search_arrived",
  "workflow_search_empty",
])

// Only established terminal operations are useful when measuring follow-through after search.
const transitionKeys = new Set([
  "inventory.cycle-count.post", "inventory.stock-quant.move", "inventory.replenishment.schedule",
  "accounting.invoice.post", "accounting.payment.register", "accounting.payment.post", "accounting.payment.reconcile",
])

const routeGroups = new Set([
  "accounting", "ai-harness", "approvals", "crm", "documents", "expenses",
  "fleet", "helpdesk", "hr", "inventory", "manufacturing", "messages",
  "onboarding", "overview", "pos", "projects", "proposals", "purchasing",
  "reports", "sales", "settings", "sign-in", "sign-up", "subscriptions", "tasks",
])

export function analyticsRouteGroup(pathname: string): string {
  const group = pathname.split("/")[1]
  return group && routeGroups.has(group) ? group : "other"
}

function boundedCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
}

const anonymousId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i

type ProductEventProperties = {
  distinct_id: string
  $geoip_disable: true
  route_group?: string
  mapped_columns?: number
  rows_imported?: number
  duplicates_skipped?: number
  ai_mapped?: boolean
  status?: "applied" | "approval_pending" | "failed"
  durationMs?: number
  workflow_key?: string
  transition_key?: string
}

/** Allow explicit business events and their coarse metrics at the SDK send boundary. */
export function privateProductEvent(event: CaptureResult | null): CaptureResult | null {
  if (!event || !productEvents.has(event.event)) return null

  const input = event.properties
  if (typeof input.distinct_id !== "string" || !anonymousId.test(input.distinct_id)) return null
  const properties: ProductEventProperties = {
    distinct_id: input.distinct_id,
    $geoip_disable: true,
  }
  if (event.event === "$pageview") {
    const group = input.route_group
    properties.route_group = typeof group === "string" && routeGroups.has(group) ? group : "other"
  } else if (event.event === "ai_import_analyzed") {
    if (boundedCount(input.mapped_columns)) properties.mapped_columns = input.mapped_columns
  } else if (event.event === "ai_import_completed") {
    if (boundedCount(input.rows_imported)) properties.rows_imported = input.rows_imported
    if (boundedCount(input.duplicates_skipped)) properties.duplicates_skipped = input.duplicates_skipped
    if (typeof input.ai_mapped === "boolean") properties.ai_mapped = input.ai_mapped
  } else if (event.event === "workflow_search_selected" || event.event === "workflow_search_arrived") {
    if (!isWorkflowSearchKey(input.workflow_key)) return null
    properties.workflow_key = input.workflow_key
  } else if (event.event === "workflow_transition") {
    if (typeof input.transitionId === "string" && transitionKeys.has(input.transitionId)) {
      properties.transition_key = input.transitionId
    }
    if (input.status === "applied" || input.status === "approval_pending" || input.status === "failed") {
      properties.status = input.status
    }
    if (boundedCount(input.durationMs)) properties.durationMs = input.durationMs
  }
  return { event: event.event, uuid: event.uuid, timestamp: event.timestamp, properties }
}
