import type { WorkflowSimulationReference } from "./workflow-simulation-trace"

/** Only the lookup key is retained. The API reauthorizes the trace on every reopen. */
export function simulationScope(
  identity: string | null,
  organizationId: number,
  companyId: number | null,
  versionId: string | null,
) {
  if (!identity || !organizationId || !companyId || !versionId) return null
  return JSON.stringify(["workflow-simulation", identity, organizationId, companyId, versionId])
}

export function readSimulation(scope: string | null): WorkflowSimulationReference | null {
  if (!scope) return null
  try {
    const raw = sessionStorage.getItem(scope)
    if (!raw) return null
    const { key, revision } = JSON.parse(raw)
    if (typeof key !== "string" || !/^sim-(?:\d{13}|[a-f0-9-]{36})$/.test(key) ||
      typeof revision !== "string" || !/^\d{1,20}$/.test(revision)) return null
    return { key, revision }
  } catch {
    return null
  }
}

export function saveSimulation(scope: string | null, reference: WorkflowSimulationReference | null) {
  if (!scope) return
  try {
    if (reference) sessionStorage.setItem(scope, JSON.stringify({ key: reference.key, revision: reference.revision }))
    else sessionStorage.removeItem(scope)
  } catch {
    // Private browsing can disable storage. Keep the current result in memory.
  }
}
