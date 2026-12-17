export type PlannerScope = { organizationId: number; companyIds: number[] }

// No wildcard or global default. Only send the current organization's pilot to the client.
export function plannerScope(
  organizationId: number,
  entries = process.env.LUMIERE_CHAT_READ_PLANNER_COMPANIES,
): PlannerScope {
  const companyIds = new Set<number>()
  for (const entry of entries?.split(",") ?? []) {
    const pair = /^([1-9]\d*):([1-9]\d*)$/.exec(entry.trim())
    if (pair?.[1] !== String(organizationId) || !Number.isSafeInteger(organizationId)) continue
    const id = Number(pair[2])
    if (Number.isSafeInteger(id)) companyIds.add(id)
  }
  return { organizationId, companyIds: [...companyIds] }
}
