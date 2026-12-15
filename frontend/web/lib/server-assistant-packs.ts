import "server-only"

import type { ApiSession } from "@/lib/api-session"
import { sessionAllowsPermission } from "@/lib/session-permissions"

/** Called after membership validation in the selected company. */
export function serverAssistantPacks(session: ApiSession, companyId: number) {
  const scoped = Number.isSafeInteger(companyId) && companyId > 0
  return {
    farmOperations: scoped && sessionAllowsPermission(session, "farm_batch", "read"),
    distributor: scoped &&
      sessionAllowsPermission(session, "module:inventory", "read") &&
      sessionAllowsPermission(session, "sale_order", "read"),
  }
}
