"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { phCapture } from "../lib/posthog-browser"
import { isWorkflowSearchKey, reachedWorkflowDestination } from "../lib/workflow-search-events"

type Pending = { key: string; href: string; scope: string; started: number; from: string }
const arrivalWindowMs = 15_000

/** Match only the next navigation in this shell. A route arrival is distinct from a saved change. */
export function useWorkflowSearchEvents(scope: string | null) {
  const pathname = usePathname()
  const search = useSearchParams()
  const [pending, setPending] = useState<Pending | null>(null)
  const reported = useRef(false)
  const current = `${pathname}?${search}`

  const onWorkflowSelect = useCallback((key: string, href: string) => {
    if (!scope || !isWorkflowSearchKey(key)) return
    phCapture("workflow_search_selected", { workflow_key: key })
    reported.current = false
    setPending({ key, href, scope, started: performance.now(), from: current })
  }, [scope, current])
  const onEmptySearch = useCallback(() => phCapture("workflow_search_empty"), [])

  useEffect(() => {
    if (!pending) return
    const remaining = arrivalWindowMs - (performance.now() - pending.started)
    if (pending.scope !== scope || remaining <= 0) {
      setPending(null)
      return
    }
    if (reachedWorkflowDestination(pending.href, pathname, search)) {
      if (!reported.current) {
        reported.current = true
        phCapture("workflow_search_arrived", { workflow_key: pending.key })
      }
      setPending(null)
      return
    }
    if (pending.from !== current) {
      setPending(null)
      return
    }
    const timer = setTimeout(() => setPending(null), remaining)
    return () => clearTimeout(timer)
  }, [pending, scope, pathname, search, current])

  return { onWorkflowSelect, onEmptySearch }
}
