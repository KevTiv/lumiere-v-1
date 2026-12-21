"use client"

import { useEffect, useEffectEvent, useLayoutEffect, useRef } from "react"
import { usePathname } from "next/navigation"
import { useErpSession } from "@lumiere/erp-session"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { useCalendarEvents, useUpdateCalendarEvent } from "@lumiere/query-hooks/hooks/calendar"
import { calendarSyncScope, syncStatus, type Provider, type SyncScope } from "./calendar-sync"
import { reconcileCalendar, setWorkspaceProvider, useWorkspaceProvider, withCalendarLock, workspaceProvider } from "./calendar-sync-workspace"

export function WorkspaceCalendarChecks() {
  const pathname = usePathname()
  const session = useErpSession()
  const { currentUser, roles, policies, permissionsReady, checkPermission } = useRBAC()
  const { organizationId, identity, activeCompanyId } = session
  const allowed = pathname && pathname.split("/")[1] !== "calendar"
    && session.activeCompanyReady && identity && currentUser?.id === identity && permissionsReady
    && checkPermission("calendar_event", "read").allowed && checkPermission("calendar_event", "write").allowed
    && checkPermission("activity", "read").allowed
  const scope = allowed && organizationId && organizationId > 0 && Number.isSafeInteger(organizationId)
    ? calendarSyncScope(BigInt(organizationId), activeCompanyId, identity) : null
  const provider = useWorkspaceProvider(scope)
  if (!scope || !provider) return null
  const key = JSON.stringify([scope, provider, currentUser, roles, policies])
  return <Checks key={key} scope={scope} provider={provider} scopeKey={key} />
}

function Checks({ scope, provider, scopeKey }: { scope: SyncScope; provider: Provider; scopeKey: string }) {
  const orgId = BigInt(scope.organizationId)
  // Never start a calendar read just because a signed-in workspace mounted.
  const events = useCalendarEvents(orgId, undefined, { key: scopeKey, enabled: false })
  const update = useUpdateCalendarEvent(orgId)
  const active = useRef<AbortController | null>(null)
  useLayoutEffect(() => () => active.current?.abort(), [])

  const check = useEffectEvent(async () => {
    const ready = () => document.visibilityState === "visible" && navigator.onLine !== false && workspaceProvider(scope) === provider
    if (!ready()) {
      active.current?.abort()
      return
    }
    if (active.current && !active.current.signal.aborted) return
    const controller = new AbortController()
    active.current = controller
    const { signal } = controller
    function guard() {
      if (!ready()) controller.abort()
      signal.throwIfAborted()
    }
    async function authorized() {
      guard()
      // The server verifies the current session, exact scope and connection.
      const current = await syncStatus(scope, signal)
      guard()
      if (!current.enabled || current.provider !== provider) {
        setWorkspaceProvider(scope, null)
        controller.abort()
        signal.throwIfAborted()
      }
    }
    try {
      await withCalendarLock(scope, signal, true, async () => {
        await authorized()
        await reconcileCalendar({
          scope, provider, signal, check: guard, refetch: events.refetch,
          update: async input => {
            await authorized()
            await update.mutateAsync(input)
          },
        })
      })
    } catch {
      // Retry at the next normal interval. Failed writes are re-read from
      // both sides and only Calendar can offer an explicit conflict choice.
    } finally {
      if (active.current === controller) active.current = null
    }
  })
  useEffect(() => {
    void check()
    const timer = window.setInterval(check, 120_000)
    document.addEventListener("visibilitychange", check)
    window.addEventListener("online", check)
    window.addEventListener("offline", check)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("online", check)
      window.removeEventListener("offline", check)
    }
  }, [])

  return null
}
