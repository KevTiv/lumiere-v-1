"use client"

import { useEffect, useState } from "react"
import { useWorkspaceView } from "../lib/power-view"
export type TableDensity = "comfortable" | "compact"

/** Browser-local presentation preference; never changes row selection, queries, or filters. */
export function useTableDensity(key?: string) {
  const { power, listScope } = useWorkspaceView()
  const listKey = key && power && listScope ? `${listScope}:power:${key}` : key
  const [density, setDensity] = useState<TableDensity>("comfortable")
  const [loadedKey, setLoadedKey] = useState<string | undefined>()
  useEffect(() => {
    let next: TableDensity = power ? "compact" : "comfortable"
    let readableKey: string | undefined
    try {
      if (listKey) {
        const stored = localStorage.getItem(`${listKey}:density`)
        if (stored === "compact" || stored === "comfortable") next = stored
        readableKey = listKey
      }
    } catch { /* Storage can be unavailable. */ }
    setDensity(next)
    setLoadedKey(readableKey)
  }, [listKey, power])
  const updateDensity = (next: TableDensity) => {
    setDensity(next)
    if (!listKey || loadedKey !== listKey) return
    try { localStorage.setItem(`${listKey}:density`, next) }
    catch { setLoadedKey(undefined) /* Keep the in-memory choice. */ }
  }
  return [density, updateDensity] as const
}
