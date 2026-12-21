import { useSyncExternalStore } from "react"
import {
  applySyncStep, planCalendarSync, providerNames, pullCalendar, resolveConflict, syncWindow,
  type Provider, type Resolution, type SyncScope, type SyncStep,
} from "./calendar-sync"
import type { CalendarEventCells } from "./calendar-event"

const changed = "lumiere:calendar-workspace-checks"
const scopeKey = ({ organizationId, companyId, actor }: SyncScope) =>
  [changed, "v1", organizationId, companyId, actor].join(":")

// Store only the opted-in provider for this exact user and company in this
// browser. A stored choice never authorizes or enables a provider connection.
export function workspaceProvider(scope: SyncScope): Provider | null {
  try {
    const value = window.localStorage.getItem(scopeKey(scope))
    return value && Object.hasOwn(providerNames, value) ? value as Provider : null
  } catch {
    return null
  }
}

export function setWorkspaceProvider(scope: SyncScope, provider: Provider | null) {
  try {
    if (provider) window.localStorage.setItem(scopeKey(scope), provider)
    else window.localStorage.removeItem(scopeKey(scope))
    window.dispatchEvent(new Event(changed))
    return workspaceProvider(scope) === provider
  } catch {
    return false
  }
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener)
  window.addEventListener(changed, listener)
  return () => {
    window.removeEventListener("storage", listener)
    window.removeEventListener(changed, listener)
  }
}

export function useWorkspaceProvider(scope: SyncScope | null) {
  return useSyncExternalStore(subscribe, () => scope && workspaceProvider(scope), () => null)
}

// An automatic poll skips a simultaneous check. Foreground actions wait
// their turn. Browsers without Web Locks still use the server's write leases.
export async function withCalendarLock(scope: SyncScope, signal: AbortSignal, background: boolean, run: () => Promise<void>) {
  if (!navigator.locks?.request) return run()
  await navigator.locks.request(scopeKey(scope), background ? { ifAvailable: true } : { signal }, async lock => {
    if (lock && !signal.aborted) await run()
  })
}

type Reconciliation = {
  scope: SyncScope
  provider: Provider
  signal: AbortSignal
  refetch: (options: { throwOnError: true }) => Promise<{ isSuccess: boolean; data?: readonly CalendarEventCells[] }>
  update: Parameters<typeof applySyncStep>[4]
  choice?: Resolution
  check?: () => void
}

export async function reconcileCalendar({ scope, provider, signal, refetch, update, choice, check }: Reconciliation): Promise<SyncStep[]> {
  const window = syncWindow(new Date())
  const snapshot = await pullCalendar(scope, provider, window, signal)
  async function loadPlan() {
    signal.throwIfAborted()
    check?.()
    const result = await refetch({ throwOnError: true })
    signal.throwIfAborted()
    check?.()
    if (!result.isSuccess || !result.data) throw new Error("Calendar read failed")
    return planCalendarSync(result.data, scope.actor, snapshot, window)
  }
  const plan = await loadPlan()
  const steps = choice ? [resolveConflict(plan, choice)] : plan
  for (const step of steps) {
    if (step.action === "conflict") continue
    if (step.action === "receive" || step.action === "merge") {
      // A previous step or an edit in another tab may have changed availability.
      const current = await loadPlan()
      const stillCurrent = choice ? resolveConflict(current, choice) : current.find(row => row.localId === step.localId)
      if (stillCurrent?.action !== step.action) throw new Error("Reservation changed")
    }
    check?.()
    await applySyncStep(scope, provider, step, signal, update)
    signal.throwIfAborted()
  }
  return plan.filter(step => step.action === "conflict" && step.localId !== choice?.step.localId)
}
