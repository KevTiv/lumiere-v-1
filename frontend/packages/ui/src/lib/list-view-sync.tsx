"use client"

import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { useWorkspaceView } from "./power-view"
import type { SavedTableFilter } from "./entity-table-view"

export type ListTarget = {
  audience: string
  label: string
  revision: string
  view: SavedTableFilter | null
}

export type ListSnapshot = {
  actor: string
  revision: string
  views: SavedTableFilter[]
  canSave: boolean
  effective: Omit<ListTarget, "label"> | null
  targets: ListTarget[]
}

export type ListChange = {
  expectedRevision: string
  expectedActor: string
  audience: string
  views: SavedTableFilter[]
}

export interface ListViewStore {
  scope: string
  companyId: string
  organizationId: string
  supports: (moduleId: string) => boolean
  request: (
    moduleId: string,
    listId: string,
    signal: AbortSignal,
    change?: ListChange,
  ) => Promise<ListSnapshot>
}

export const ListViewStoreContext = createContext<ListViewStore | null>(null)

export class ListViewError extends Error {
  constructor(readonly status: number) {
    super("List view request failed")
  }
}

interface ListState {
  key: string
  companyId: string
  snapshot?: ListSnapshot
  initial?: SavedTableFilter
  busy: boolean
  error?: number
  save: (target: string, views: SavedTableFilter[]) => Promise<boolean>
  reload: () => void
}

const CurrentList = createContext<ListState | null>(null)
export const useListViews = () => useContext(CurrentList)

// Keep the shared UI independent of the web transport and never derive a server
// identifier from storage keys, search parameters or record IDs.
export function ListViewBoundary({
  children,
  listId,
  company,
  organization,
}: {
  children: ReactNode
  listId?: string
  company?: string
  organization?: string
}) {
  const store = useContext(ListViewStoreContext)
  const { moduleId, tabId } = useWorkspaceView()
  if (
    !store ||
    !listId ||
    !moduleId ||
    !tabId ||
    !store.supports(moduleId) ||
    (company && store.companyId !== company) ||
    (organization && store.organizationId !== organization)
  )
    return <CurrentList.Provider value={null}>{children}</CurrentList.Provider>
  const id = tabId === listId ? tabId : tabId + ":" + listId
  const key = JSON.stringify([store.scope, moduleId, id])
  return (
    <ConnectedList key={key} scopeKey={key} store={store} moduleId={moduleId} id={id}>
      {children}
    </ConnectedList>
  )
}

function ConnectedList({
  children,
  store,
  moduleId,
  id,
  scopeKey,
}: {
  children: ReactNode
  store: ListViewStore
  moduleId: string
  id: string
  scopeKey: string
}) {
  const { t } = useTranslation()
  const [snapshot, setSnapshot] = useState<ListSnapshot>()
  const [error, setError] = useState<number>()
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const initial = useRef<SavedTableFilter | undefined>(undefined)
  const opened = useRef(false)
  const active = useRef<AbortController | null>(null)
  const request = store.request
  const run = useCallback(
    async (change?: ListChange) => {
      if (active.current) return false
      const controller = new AbortController()
      active.current = controller
      setBusy(true)
      try {
        const result = await request(moduleId, id, controller.signal, change)
        if (controller.signal.aborted) return false
        // A late response, another device or an admin change must never reset live work.
        if (!opened.current) initial.current = result.effective?.view ?? undefined
        setSnapshot(result)
        setError(undefined)
        return true
      } catch (reason) {
        if (!controller.signal.aborted) {
          const status = reason instanceof ListViewError ? reason.status : 503
          if (status === 401 || status === 403) {
            setSnapshot(undefined)
            initial.current = undefined
          }
          setError(status)
        }
        return false
      } finally {
        if (active.current === controller) {
          opened.current = true
          active.current = null
          setBusy(false)
          setReady(true)
        }
      }
    },
    [request, moduleId, id],
  )
  useEffect(() => {
    const refresh = () => {
      void run()
    }
    refresh()
    window.addEventListener("focus", refresh)
    return () => {
      active.current?.abort()
      active.current = null
      window.removeEventListener("focus", refresh)
    }
  }, [run])

  const save = async (audience: string, views: SavedTableFilter[]) => {
    if (!snapshot || error) return false
    const expectedRevision =
      audience === "personal"
        ? snapshot.revision
        : snapshot.targets.find((target) => target.audience === audience)?.revision
    if (!expectedRevision) return false
    return run({ audience, expectedRevision, expectedActor: snapshot.actor, views })
  }
  if (!ready)
    return (
      <p role="status" className="px-(--panel-padding) py-(--item-padding) text-sm text-muted-foreground">
        {t("common.loading", { defaultValue: "Loading…" })}
      </p>
    )
  return (
    <CurrentList.Provider
      value={{
        key: "list-view:v2:" + scopeKey,
        companyId: store.companyId,
        initial: initial.current,
        snapshot,
        busy,
        error,
        save,
        reload: () => {
          void run()
        },
      }}
    >
      {children}
    </CurrentList.Provider>
  )
}
