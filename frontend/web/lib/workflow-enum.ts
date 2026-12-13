import {
  workflowInstanceState,
  workflowVersionStatus,
  type WorkflowInstanceStateId,
  type WorkflowVersionStatusId,
} from "@lumiere/erp-shared/state-registry"

/** SpacetimeDB sum types serialize as `{ Tag: ... }` or `{ tag: "Tag" }`. */

export function enumTag(value: unknown): string {
  if (value == null) return ""
  if (typeof value === "string") return value
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>
    if (typeof obj.tag === "string") return obj.tag
    const keys = Object.keys(obj)
    return keys.length === 1 ? (keys[0] ?? "") : ""
  }
  return ""
}

export type InstanceStateTag = WorkflowInstanceStateId | ""

export function instanceStateTag(state: unknown): InstanceStateTag {
  const decoded = workflowInstanceState.decode(state)
  return decoded.kind === "known" ? decoded.id : ""
}

export function versionStatusTag(status: unknown): WorkflowVersionStatusId | "" {
  const decoded = workflowVersionStatus.decode(status)
  return decoded.kind === "known" ? decoded.id : ""
}

/** @deprecated workitems removed */
export function workitemStateTag(
  state: unknown,
): "Active" | "Complete" | "Exception" | "Dummy" | "" {
  const k = enumTag(state)
  if (k === "Active" || k === "Complete" || k === "Exception" || k === "Dummy") return k
  return ""
}
