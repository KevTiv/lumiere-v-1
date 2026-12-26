"use client"

import { useCallback, useState } from "react"
import type { RunnerView } from "@/lib/local-runner-controls"

const maxRunnerViews = 4

export type ScopedRunnerView = { scope: string; view: RunnerView }

export function useRunnerViews(owner: string, historyScope: string) {
  const [state, setState] = useState(() => ({ owner, views: new Map<string, RunnerView>() }))
  const sameOwner = state.owner === owner
  if (!sameOwner) setState({ owner, views: new Map() })

  const setRunnerView = useCallback(({ scope, view }: ScopedRunnerView) => {
    setState(previous => {
      if (previous.owner !== owner) return previous
      const views = new Map(previous.views)
      views.delete(scope)
      views.set(scope, view)
      const oldest = views.keys().next().value
      if (views.size > maxRunnerViews && oldest !== undefined) views.delete(oldest)
      return { owner, views }
    })
  }, [owner])

  return { currentRunnerView: sameOwner ? state.views.get(historyScope) : undefined, setRunnerView }
}
