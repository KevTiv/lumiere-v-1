"use client"

import { useLayoutEffect, useState } from "react"
import { useOptionalTheme } from "../components/theme-provider"
import { parseDensity, type Density } from "../lib/workspace-density"

export type TableDensity = Density

/** Only an explicit list preference overrides the workspace. Clearing it resumes live inheritance. */
export function useTableDensity(listKey?: string) {
  const workspace = useOptionalTheme()?.density ?? "comfortable"
  const [override, setOverride] = useState<TableDensity>()
  const [loadedKey, setLoadedKey] = useState<string>()
  const key = listKey ? `${listKey}:density` : undefined

  useLayoutEffect(() => {
    if (key) {
      try {
        setOverride(parseDensity(localStorage.getItem(key)))
        setLoadedKey(key)
        return
      } catch {
        // Keep changes in memory if the saved value cannot be read.
      }
    }
    setOverride(undefined)
    setLoadedKey(undefined)
  }, [key])

  function updateDensity(next: TableDensity | undefined) {
    setOverride(next)
    if (!key || loadedKey !== key) return
    try {
      if (next === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, next)
    } catch {
      setLoadedKey(undefined)
    }
  }

  return [override ?? workspace, updateDensity, override] as const
}
