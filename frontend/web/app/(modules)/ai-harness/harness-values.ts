import type { DecisionOutcome } from "@lumiere/erp-shared/ai-policy-schemas"
import type { JsonObject } from '@lumiere/api-client/json-object'

export function record(value: unknown): JsonObject | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : null
}

export function decisionBadgeVariant(outcome: DecisionOutcome): "default" | "secondary" | "destructive" {
  switch (outcome) {
    case "allow":
      return "default"
    case "draft_only":
      return "secondary"
    case "deny":
      return "destructive"
    default:
      return "secondary"
  }
}
