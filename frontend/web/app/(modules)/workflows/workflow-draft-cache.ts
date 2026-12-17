import { models, readDesign, type Draft } from "./workflow-design"

// Session-only recovery, scoped to the exact editor, company and base revision.
// No record samples, simulation results, credentials or other server data.
export function draftStorageKey(scope: string, actorId: string | undefined, initial: Draft) {
  return actorId && scope
    ? JSON.stringify(["workflow-draft-v1", actorId, scope, initial.versionId, initial.revision])
    : null
}

export function recoverDraft(raw: string | null, base: Draft): Draft | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    if (!value || value.versionId !== base.versionId || value.revision !== base.revision ||
      typeof value.name !== "string" || typeof value.workflowKey !== "string" || !Object.hasOwn(models, value.model) ||
      (base.versionId !== null && (value.workflowKey !== base.workflowKey || value.model !== base.model))) return null
    const design = readDesign({ automation_v1: value }, true)
    if (!design) return null
    return { ...base, ...design, name: value.name, workflowKey: value.workflowKey, model: value.model }
  } catch {
    return null
  }
}
