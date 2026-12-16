"use client"

import { useCallback, useEffect, useState } from "react"
import { usePathname, useSearchParams } from "next/navigation"
import { parseHistoryPeriod, serializeHistoryPeriod, type HistoryPeriod } from "@lumiere/erp-shared/history-period"

const WORKSPACE_PERIOD_STORAGE_KEY = "lumiere:workspace-period"

function readStoredPeriod(): HistoryPeriod | null {
  if (typeof window === "undefined") return null
  try {
    return parseHistoryPeriod(window.sessionStorage.getItem(WORKSPACE_PERIOD_STORAGE_KEY))
  } catch {
    return null
  }
}

function writeStoredPeriod(period: HistoryPeriod): void {
  if (typeof window === "undefined") return
  try {
    window.sessionStorage.setItem(WORKSPACE_PERIOD_STORAGE_KEY, serializeHistoryPeriod(period))
  } catch {
    /* Session storage may be unavailable. */
  }
}

/** Keep a selected period in a shareable link and carry it smoothly across pages in the same session. */
export function useHistoryPeriod(fallback: HistoryPeriod = "all") {
  const searchParams = useSearchParams()
  const pathname = usePathname()
  // Next's snapshot can lag its native History integration by a transition.
  // A company-keyed remount must read the already-committed URL on its first render.
  // useSearchParams still subscribes us to subsequent URL/Back navigation updates.
  const raw = typeof window === "undefined"
    ? searchParams?.get("period")
    : new URLSearchParams(window.location.search).get("period")
  const fallbackKey = serializeHistoryPeriod(fallback)
  const invalidPeriod = raw != null && parseHistoryPeriod(raw) === null
  const resolveInitial = () => {
    const fromUrl = parseHistoryPeriod(raw)
    if (fromUrl) return fromUrl
    if (raw != null) return parseHistoryPeriod(fallbackKey)!
    return readStoredPeriod() ?? parseHistoryPeriod(fallbackKey)!
  }
  const [period, setPeriod] = useState<HistoryPeriod>(resolveInitial)
  useEffect(() => {
    const fromUrl = parseHistoryPeriod(raw)
    if (fromUrl) {
      setPeriod(fromUrl)
      return
    }
    if (raw != null) {
      setPeriod(parseHistoryPeriod(fallbackKey)!)
      return
    }
    setPeriod(readStoredPeriod() ?? parseHistoryPeriod(fallbackKey)!)
  }, [raw, fallbackKey])
  const changePeriod = useCallback((next: HistoryPeriod) => {
    setPeriod(next)
    writeStoredPeriod(next)
    const params = new URLSearchParams(window.location.search)
    params.set("period", serializeHistoryPeriod(next))
    // Client-only filtering must commit the URL before a company-keyed remount.
    // Next integrates native history updates with useSearchParams without an RSC request.
    window.history.replaceState(null, "", `${pathname}?${params.toString()}${window.location.hash}`)
  }, [pathname])
  return [period, changePeriod, invalidPeriod] as const
}
