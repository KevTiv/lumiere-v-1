"use client"

import { useEffect, useMemo, useState, type RefObject } from "react"
import type {
  EntityAction,
  EntityRow,
  EntityRowAction,
  EntityTableConfig,
} from "../../lib/entity-view-types"
import { filterEntitySurface } from "../../lib/entity-view-types"
import type { Action, PermissionCheckResult, Resource } from "../../lib/rbac-types"
import { showWorkflowToast } from "../../lib/workflow-toast"
import {
  EMPTY_TABLE_VIEW,
  readSavedFilters,
  readTableView,
  savedFiltersStorageKey,
  tableViewStorageKey,
  type EntityTableViewState,
  type SavedTableFilter,
} from "../../lib/entity-table-view"
import {
  readPersistedFilters,
  type PendingConfirmState,
  type ToolbarActionGroup,
} from "./types"

type CheckPermission = (resource: Resource, action: Action) => PermissionCheckResult

interface UseEntityTablePersistenceOptions {
  legacyKey?: string | null
  defaultList?: SavedTableFilter
  config: EntityTableConfig
  initialFilters?: Record<string, string>
  checkPermission: CheckPermission
  searchInputRef: RefObject<HTMLInputElement | null>
}

export function useEntityTablePersistence({
  config,
  defaultList,
  legacyKey,
  initialFilters,
  checkPermission,
  searchInputRef,
}: UseEntityTablePersistenceOptions) {
  const [localFilters, setLocalFilters] = useState<Record<string, string>>({})
  // A published starting view belongs to this visit. Never write it into
  // personal storage or reapply it when a column or filter is edited.
  const [overriddenFilters, setOverriddenFilters] = useState(() =>
    initialFilters && Object.keys(initialFilters).length ? {} : readPersistedFilters(defaultList?.filters, new Set(config.filters?.map(({key}) => key))),
  )
  const persistedFilters = defaultList ? overriddenFilters : localFilters
  const setPersistedFilters = defaultList ? setOverriddenFilters : setLocalFilters
  const [loadedListViewKey, setLoadedListViewKey] = useState<string | null>(null)

  useEffect(() => {
    if (!config.searchable) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return
      }
      if (searchInputRef.current) {
        event.preventDefault()
        searchInputRef.current.focus()
        searchInputRef.current.select()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [config.searchable, searchInputRef])

  // Keyed by the filter names, not the array: callers rebuild `config` on any
  // render, and a new set would reload saved filters over the current choice.
  const filterKeySignature = JSON.stringify(config.filters?.map((filter) => filter.key) ?? [])
  const persistedFilterKeys = useMemo(
    () => new Set(JSON.parse(filterKeySignature) as string[]),
    [filterKeySignature],
  )

  useEffect(() => {
    const key = config.listViewKey
    if (!key || typeof window === "undefined") {
      setLocalFilters({})
      setLoadedListViewKey(key ?? "")
      return
    }

    let savedFilters: Record<string, string> = {}
    try {
      const raw = window.localStorage.getItem(key)
      if (raw) {
        savedFilters = readPersistedFilters(JSON.parse(raw) as unknown, persistedFilterKeys)
      }
    } catch {
      // ignore corrupt saved filters
    }
    setLocalFilters(savedFilters)
    setLoadedListViewKey(key)
  }, [config.listViewKey, persistedFilterKeys])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || loadedListViewKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(key, JSON.stringify(localFilters))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedListViewKey, localFilters])

  const [savedFilters, setSavedFilters] = useState<SavedTableFilter[]>([])
  const [loadedSavedKey, setLoadedSavedKey] = useState<string | null>(null)
  const [newFilterName, setNewFilterName] = useState("")

  useEffect(() => {
    const key = legacyKey === undefined ? config.listViewKey : legacyKey
    if (!key || typeof window === "undefined") {
      setSavedFilters([])
      setLoadedSavedKey(key ?? "")
      return
    }
    let saved: SavedTableFilter[] = []
    try {
      const raw = window.localStorage.getItem(savedFiltersStorageKey(key))
      if (raw) saved = readSavedFilters(JSON.parse(raw) as unknown, persistedFilterKeys)
    } catch {
      // ignore corrupt saved filters
    }
    setSavedFilters(saved)
    setLoadedSavedKey(key)
  }, [config.listViewKey, persistedFilterKeys, legacyKey])

  useEffect(() => {
    const key = config.listViewKey
    if (legacyKey !== undefined || !key || loadedSavedKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(savedFiltersStorageKey(key), JSON.stringify(savedFilters))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedSavedKey, savedFilters, legacyKey])

  const filters = useMemo(() => {
    const active = { ...persistedFilters, ...initialFilters }
    for (const { key, normalizeValue } of config.filters ?? []) {
      const value = active[key]
      if (normalizeValue && value && value !== "__all__") active[key] = normalizeValue(value)
    }
    return active
  }, [config.filters, initialFilters, persistedFilters])

  const permittedColumns = useMemo(
    () => filterEntitySurface(config.columns, checkPermission),
    [config.columns, checkPermission],
  )
  const groupableFilters = useMemo(
    () => (config.filters ?? []).filter((filter) => (filter.options?.length ?? 0) > 0),
    [config.filters],
  )
  const defaultView = useMemo((): EntityTableViewState => {
    const hiddenColumns = permittedColumns.filter((column) => column.defaultHidden).map((column) => column.key)
    return hiddenColumns.length > 0 && hiddenColumns.length < permittedColumns.length
      ? { ...EMPTY_TABLE_VIEW, hiddenColumns }
      : EMPTY_TABLE_VIEW
  }, [permittedColumns])

  const [localView, setLocalView] = useState<EntityTableViewState>(defaultView)
  const [overriddenView, setOverriddenView] = useState<EntityTableViewState>(() =>
    defaultList?.hiddenColumns ? readTableView(defaultList, permittedColumns.map(col => col.key), []) : defaultView,
  )
  const [loadedViewKey, setLoadedViewKey] = useState<string | null>(null)
  const permittedColumnKeys = useMemo(() => permittedColumns.map((col) => col.key), [permittedColumns])
  const groupKeys = useMemo(() => groupableFilters.map((filter) => filter.key), [groupableFilters])
  const view = useMemo(() => defaultList ? readTableView(overriddenView, permittedColumnKeys, groupKeys) : localView,
    [defaultList, overriddenView, permittedColumnKeys, groupKeys, localView])
  const setView = defaultList ? setOverriddenView : setLocalView

  useEffect(() => {
    const key = config.listViewKey
    if (!key || typeof window === "undefined") {
      setLocalView(defaultView)
      setLoadedViewKey(key ?? "")
      return
    }
    let saved = defaultView
    try {
      const raw = window.localStorage.getItem(tableViewStorageKey(key))
      if (raw) saved = readTableView(JSON.parse(raw) as unknown, permittedColumnKeys, groupKeys)
    } catch {
      // ignore corrupt saved view
    }
    setLocalView(saved)
    setLoadedViewKey(key)
  }, [config.listViewKey, defaultView, permittedColumnKeys, groupKeys])

  useEffect(() => {
    const key = config.listViewKey
    if (!key || loadedViewKey !== key || typeof window === "undefined") return
    try {
      window.localStorage.setItem(tableViewStorageKey(key), JSON.stringify(localView))
    } catch {
      // ignore quota errors
    }
  }, [config.listViewKey, loadedViewKey, localView])

  const columns = useMemo(
    () => permittedColumns.filter((col) => !view.hiddenColumns.includes(col.key)),
    [permittedColumns, view.hiddenColumns],
  )
  const actions = useMemo(
    () => filterEntitySurface(config.actions, checkPermission),
    [config.actions, checkPermission],
  )
  const rowActions = useMemo(
    () => filterEntitySurface(config.rowActions, checkPermission),
    [config.rowActions, checkPermission],
  )

  return {
    persistedFilters,
    setPersistedFilters,
    loadedListViewKey,
    savedFilters,
    setSavedFilters,
    newFilterName,
    setNewFilterName,
    filters,
    permittedColumns,
    permittedColumnKeys,
    groupableFilters,
    view,
    setView,
    loadedViewKey,
    columns,
    actions,
    rowActions,
  }
}

export function useEntityTableActions(actions: EntityAction[], selectedRows: EntityRow[], checkPermission: CheckPermission) {
  const [pendingActionIds, setPendingActionIds] = useState<ReadonlySet<string>>(new Set())
  const [confirmation, setPendingConfirm] = useState<PendingConfirmState | null>(null)
  const permission = confirmation?.permission
  const allowed = !permission || checkPermission(permission.resource, permission.action).allowed
  const pendingConfirm = allowed ? confirmation : null
  useEffect(() => {
    if (!allowed) setPendingConfirm(null)
  }, [allowed])

  /** Runs the action, keeps its button pending until it settles, and reports failures. */
  const executeAction = async (action: EntityAction, rows: EntityRow[]) => {
    if (pendingActionIds.has(action.id)) return
    setPendingActionIds((prev) => new Set(prev).add(action.id))
    try {
      await action.onClick(rows)
      if (action.successMessage) {
        showWorkflowToast({ kind: "success", title: action.successMessage })
      }
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: `${action.label} failed`,
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setPendingActionIds((prev) => {
        const next = new Set(prev)
        next.delete(action.id)
        return next
      })
    }
  }

  const runAction = (action: EntityAction) => {
    const rows = selectedRows
    if (action.confirm) {
      setPendingConfirm({ confirm: action.confirm, permission: action.permission, rows, run: () => void executeAction(action, rows) })
    } else {
      void executeAction(action, rows)
    }
  }

  /** Runs a row menu entry; its pending state is keyed by action and row. */
  const executeRowAction = async (action: EntityRowAction, row: EntityRow, pendingId: string) => {
    if (pendingActionIds.has(pendingId)) return
    setPendingActionIds((prev) => new Set(prev).add(pendingId))
    try {
      await action.onClick(row)
      if (action.successMessage) showWorkflowToast({ kind: "success", title: action.successMessage })
    } catch (error) {
      showWorkflowToast({
        kind: "error",
        title: `${action.label} failed`,
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      setPendingActionIds((prev) => {
        const next = new Set(prev)
        next.delete(pendingId)
        return next
      })
    }
  }

  const runRowAction = (action: EntityRowAction, row: EntityRow, rowId: string) => {
    const pendingId = `row:${rowId}:${action.id}`
    if (action.confirm) {
      setPendingConfirm({ confirm: action.confirm, permission: action.permission, rows: [row], run: () => void executeRowAction(action, row, pendingId) })
    } else {
      void executeRowAction(action, row, pendingId)
    }
  }

  // Row actions only appear once rows are selected; inapplicable ones stay
  // visible but disabled so the selection's state is still explained.
  const selectionActions = actions.filter((action) => action.requiresSelection)
  const toolbarActions = actions.filter((action) => !action.requiresSelection)
  const toolbarGroups = new Map<string, ToolbarActionGroup>()
  for (const action of toolbarActions) {
    if (!action.toolbarGroup) continue
    const group = toolbarGroups.get(action.toolbarGroup.id) ?? { label: action.toolbarGroup.label, actions: [] }
    group.actions.push(action)
    toolbarGroups.set(action.toolbarGroup.id, group)
  }

  return {
    pendingActionIds,
    pendingConfirm,
    setPendingConfirm,
    runAction,
    runRowAction,
    selectionActions,
    toolbarActions,
    toolbarGroups,
  }
}
