import type { PlanActorScope, PlanFlowKind } from "./types"

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

export interface PersistedPlanPointer {
  planId: string
  organizationId: number
  companyId: number
  actorIdentity: string
  flow: PlanFlowKind
  lastKnownSequence: number
  lastPendingRequestKey?: string
  savedAtMs: number
}

const STORAGE_PREFIX = "lumiere:reviewed-plan:v1"

function scopeStorageKey(scope: PlanActorScope): string {
  return `${STORAGE_PREFIX}:${scope.organizationId}:${scope.companyId}:${scope.actorIdentity}`
}

function isValidPointer(
  value: unknown,
  scope: PlanActorScope,
): value is PersistedPlanPointer {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false
  const candidate = value as Partial<PersistedPlanPointer>
  return (
    typeof candidate.planId === "string" &&
    candidate.planId.trim().length > 0 &&
    candidate.organizationId === scope.organizationId &&
    candidate.companyId === scope.companyId &&
    candidate.actorIdentity === scope.actorIdentity &&
    typeof candidate.flow === "string" &&
    typeof candidate.lastKnownSequence === "number" &&
    Number.isInteger(candidate.lastKnownSequence) &&
    candidate.lastKnownSequence >= 0 &&
    typeof candidate.savedAtMs === "number" &&
    Number.isFinite(candidate.savedAtMs)
  )
}

export function saveActivePlanPointer(
  storage: StorageLike,
  pointer: PersistedPlanPointer,
): void {
  const key = scopeStorageKey(pointer)
  storage.setItem(key, JSON.stringify(pointer))
}

export function loadActivePlanPointer(
  storage: StorageLike,
  scope: PlanActorScope,
): PersistedPlanPointer | null {
  if (
    !Number.isSafeInteger(scope.organizationId) ||
    scope.organizationId <= 0 ||
    !Number.isSafeInteger(scope.companyId) ||
    scope.companyId <= 0 ||
    !scope.actorIdentity.trim()
  ) {
    return null
  }
  const raw = storage.getItem(scopeStorageKey(scope))
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return isValidPointer(parsed, scope) ? parsed : null
  } catch {
    return null
  }
}

export function clearActivePlanPointer(
  storage: StorageLike,
  scope: PlanActorScope,
): void {
  storage.removeItem(scopeStorageKey(scope))
}

export class MemoryPlanStorage implements StorageLike {
  private readonly entries = new Map<string, string>()

  getItem(key: string): string | null {
    return this.entries.get(key) ?? null
  }

  setItem(key: string, value: string): void {
    this.entries.set(key, value)
  }

  removeItem(key: string): void {
    this.entries.delete(key)
  }
}
