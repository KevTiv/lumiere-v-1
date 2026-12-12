import "server-only"

import type { ApiSession } from "@/lib/api-session"
import { resolveApiServerBaseUrl } from "@/lib/api-server-forward"
import { sessionAllowsPermission } from "@/lib/session-permissions"

const unavailable = { farmOperations: false, distributor: false }

/** Fetch both optional company packs once. A route or a browser hint never enables a pack. */
export async function serverAssistantPacks(
  session: ApiSession,
  companyId: number,
) {
  const canReadFarm = sessionAllowsPermission(session, "farm_batch", "read")
  const canReadDistributor =
    sessionAllowsPermission(session, "module:inventory", "read") &&
    sessionAllowsPermission(session, "sale_order", "read")
  if (!canReadFarm && !canReadDistributor) return unavailable
  const base = resolveApiServerBaseUrl()
  if (!base) return unavailable
  try {
    const response = await fetch(`${base}/v1/vertical-packs/${companyId}`, {
      cache: "no-store",
      headers: {
        Authorization: `Bearer ${session.stdbToken}`,
        "x-stdb-identity": session.identityHex,
      },
      signal: AbortSignal.timeout(2_000),
    })
    if (!response.ok) return unavailable
    const { data }: { data?: unknown } = await response.json()
    if (!Array.isArray(data)) return unavailable
    const enabled = (key: string) =>
      data.some(
        (pack) =>
          pack?.packKey === key &&
          String(pack.companyId) === String(companyId) &&
          pack.enabled === true,
      )
    return {
      farmOperations: canReadFarm && enabled("farm_operations"),
      distributor: canReadDistributor && enabled("distributor_wholesaler"),
    }
  } catch {
    return unavailable
  }
}
