import { helpdeskTicketState, ticketPriority } from "@lumiere/erp-shared/state-registry"
/** Normalize SpacetimeDB algebraic / string enums for helpdesk tables and filters. */

/** Stable hex for comparing `user_id` / profile `identity` (lowercase, no 0x). */
export function identityToHex(v: unknown): string {
  if (v == null || v === "") return ""
  if (typeof v === "string") {
    return v.trim().replace(/^0x/i, "").toLowerCase()
  }
  if (typeof v === "object" && v !== null && "__identity__" in (v as object)) {
    return String((v as { __identity__: string }).__identity__)
      .trim()
      .replace(/^0x/i, "")
      .toLowerCase()
  }
  return String(v)
    .trim()
    .replace(/^0x/i, "")
    .toLowerCase()
}

export function ticketIsClosable(row: { state?: unknown }): boolean {
  const state = helpdeskTicketState.id(row.state)
  return state === "New" || state === "InProgress" || state === "OnHold"
}

export function ticketIsReopenable(row: { state?: unknown }): boolean {
  const state = helpdeskTicketState.id(row.state)
  return state === "Closed" || state === "Cancelled"
}

/** Maps ticket row for table badges/filters (priority keys match `priorityBadges` in entity config). */
export function normalizeHelpdeskTicketRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    state: helpdeskTicketState.id(row.state) ?? "",
    priority: ticketPriority.id(row.priority)?.toLowerCase() ?? "",
  }
}
