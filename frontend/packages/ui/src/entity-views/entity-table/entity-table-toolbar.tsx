"use client"

import { useMemo, useRef, type Dispatch, type RefObject, type SetStateAction } from "react"
import { useTranslation } from "@lumiere/i18n"
import {
  ChevronDown,
  FileDown,
  Loader2,
  Search,
  X,
} from "lucide-react"
import type { TableDensity } from "../../hooks/use-table-density"
import {
  ListToolbar,
  ListToolbarActions,
  ListToolbarField,
  ListToolbarFields,
  ListToolbarSettingsTrigger,
} from "../../composed/list-toolbar"
import { cn } from "../../lib/utils"
import type {
  EntityAction,
  EntityColumn,
  EntityFilter,
  EntityRow,
  EntityTableConfig,
} from "../../lib/entity-view-types"
import { Button } from "../../components/button"
import { Input } from "../../components/input"
import { Kbd } from "../../components/kbd"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu"
import { EntityFacetFilter } from "../entity-facet-filter"
import {
  radixSelectControlledValue,
  radixSelectItemValue,
  storedValueFromRadixSelect,
} from "../../forms/utils/radix-select-empty-value"
import { decodeFacetValues, rowFilterValue } from "../../lib/entity-table-engine"
import type {
  EntityTableViewState,
  SavedTableFilter,
} from "../../lib/entity-table-view"
import { EntityTableViewSettings } from "./entity-table-view-settings"
import {
  allFilterLabel,
  type ActiveFilterChip,
  type ToolbarActionGroup,
} from "./types"

interface EntityActionButtonProps {
  action: EntityAction
  selectedRows: EntityRow[]
  pendingActionIds: ReadonlySet<string>
  runAction: (action: EntityAction) => void
  inDarkBar?: boolean
}

export function EntityActionButton({
  action,
  selectedRows,
  pendingActionIds,
  runAction,
  inDarkBar = false,
}: EntityActionButtonProps) {
  const Icon = action.icon
  const isPending = pendingActionIds.has(action.id)
  const needsSingleRow =
    action.requiresSelection === true &&
    (action.selection ?? "single") === "single" &&
    selectedRows.length > 1
  const darkBarClasses = inDarkBar
    ? action.variant === "destructive"
      ? "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90"
      : action.variant === "default"
        ? "border-transparent bg-background text-foreground hover:bg-background/90"
        : "border-background/25 bg-background/10 text-background hover:bg-background/20 hover:text-background"
    : undefined

  return (
    <Button
      variant={action.variant ?? "outline"}
      size="sm"
      disabled={
        isPending ||
        needsSingleRow ||
        (selectedRows.length > 0 && action.isApplicable?.(selectedRows) === false)
      }
      title={needsSingleRow ? "Select a single record to use this action" : undefined}
      aria-busy={isPending || undefined}
      onClick={() => runAction(action)}
      className={cn("h-auto min-h-7 max-w-full whitespace-normal text-left", darkBarClasses)}
      data-testid={`entity-action-${action.id}`}
    >
      {isPending ? (
        <Loader2 className="size-4 motion-safe:animate-spin" />
      ) : (
        Icon && <Icon className="size-4" />
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">{action.label}</span>
    </Button>
  )
}

interface EntityTableToolbarProps {
  config: EntityTableConfig
  data: EntityRow[]
  sortedLength: number
  search: string
  setSearch: (value: string) => void
  searchInputRef: RefObject<HTMLInputElement | null>
  filters: Record<string, string>
  initialFilters?: Record<string, string>
  onInitialFilterClear?: (key: string) => void
  setPersistedFilters: Dispatch<SetStateAction<Record<string, string>>>
  savedFilters: SavedTableFilter[]
  setSavedFilters: Dispatch<SetStateAction<SavedTableFilter[]>>
  newFilterName: string
  setNewFilterName: (value: string) => void
  view: EntityTableViewState
  setView: Dispatch<SetStateAction<EntityTableViewState>>
  permittedColumns: EntityColumn[]
  permittedColumnKeys: string[]
  groupableFilters: EntityFilter[]
  hasActions: boolean
  toolbarActions: EntityAction[]
  toolbarGroups: Map<string, ToolbarActionGroup>
  selectedRows: EntityRow[]
  pendingActionIds: ReadonlySet<string>
  runAction: (action: EntityAction) => void
  canExport: boolean
  exportCsv: () => void
  canClearFilters: boolean
  clearAllFilters: () => void
  hasViewSettings: boolean
  financeProfile: boolean
  densityOverride: TableDensity | undefined
  setDensity: (density: TableDensity | undefined) => void
}

export function EntityTableToolbar({
  config,
  data,
  sortedLength,
  search,
  setSearch,
  searchInputRef,
  filters,
  initialFilters,
  onInitialFilterClear,
  setPersistedFilters,
  savedFilters,
  setSavedFilters,
  newFilterName,
  setNewFilterName,
  view,
  setView,
  permittedColumns,
  permittedColumnKeys,
  groupableFilters,
  hasActions,
  toolbarActions,
  toolbarGroups,
  selectedRows,
  pendingActionIds,
  runAction,
  canExport,
  exportCsv,
  canClearFilters,
  clearAllFilters,
  hasViewSettings,
  financeProfile,
  densityOverride,
  setDensity,
}: EntityTableToolbarProps) {
  const { t } = useTranslation()
  const pendingToolbarActionRef = useRef<EntityAction | undefined>(undefined)

  // Filters with no toolbar control (e.g. `id` from a record link) would otherwise be invisible
  // and impossible to clear.
  const hiddenFilters = Object.entries(filters).filter(
    ([key, value]) => value && value !== "__all__" && !config.filters?.some((f) => f.key === key),
  )

  const statusSegmentFilter = useMemo(
    () =>
      config.filters?.find(
        (f) =>
          (f.key === "state" || f.key === "status") &&
          (!f.type || f.type === "select") &&
          !f.faceted &&
          (f.options?.length ?? 0) > 0 &&
          (f.options?.length ?? 0) <= 8,
      ) ?? null,
    [config.filters],
  )
  const remainingFilters = useMemo(
    () => (config.filters ?? []).filter((f) => f !== statusSegmentFilter),
    [config.filters, statusSegmentFilter],
  )
  const statusSegmentCounts = useMemo(() => {
    if (!statusSegmentFilter) return null
    const byValue = new Map<string, number>()
    for (const row of data) {
      const key = rowFilterValue(row, statusSegmentFilter.key).toLowerCase()
      byValue.set(key, (byValue.get(key) ?? 0) + 1)
    }
    return byValue
  }, [data, statusSegmentFilter])

  const activeFilterChips = (() => {
    const chips: ActiveFilterChip[] = []

    const trimmedSearch = search.trim()
    if (trimmedSearch) {
      const searchLabel = t("common.search", { defaultValue: "Search" })
      chips.push({
        reactKey: "__search__",
        testIdKey: "search",
        label: `${searchLabel}: ${trimmedSearch}`,
        ariaLabel: `Clear filter ${searchLabel}`,
        disabled: false,
        onClear: () => setSearch(""),
      })
    }

    for (const f of config.filters ?? []) {
      const value = filters[f.key]
      if (!value || value === "__all__") continue
      const optionLabel = (rawVal: string) =>
        f.options?.find((o) => o.value.toLowerCase() === rawVal.toLowerCase())?.label ?? rawVal
      const displayValue = f.faceted
        ? decodeFacetValues(value).map(optionLabel).join(", ")
        : optionLabel(value)
      const isRouteOwned = Object.hasOwn(initialFilters ?? {}, f.key)
      chips.push({
        reactKey: `filter:${f.key}`,
        testIdKey: f.key,
        label: `${f.label}: ${displayValue}`,
        ariaLabel: `Clear filter ${f.label}`,
        disabled: isRouteOwned && !onInitialFilterClear,
        onClear: () => {
          if (isRouteOwned) {
            onInitialFilterClear?.(f.key)
            return
          }
          setPersistedFilters((prev) => {
            const { [f.key]: _removed, ...rest } = prev
            return rest
          })
        },
      })
    }

    for (const [key, value] of hiddenFilters) {
      const isRouteOwned = Object.hasOwn(initialFilters ?? {}, key)
      chips.push({
        reactKey: `hidden:${key}`,
        testIdKey: key,
        label: `${key}: ${value}`,
        ariaLabel: `Clear filter ${key}`,
        disabled: isRouteOwned && !onInitialFilterClear,
        onClear: () => {
          if (isRouteOwned) {
            onInitialFilterClear?.(key)
            return
          }
          setPersistedFilters((prev) => {
            const { [key]: _removed, ...rest } = prev
            return rest
          })
        },
      })
    }

    return chips
  })()

  const statusSegmentsControl = statusSegmentFilter ? (() => {
    const rawValue = filters[statusSegmentFilter.key] ?? "__all__"
    const normalizedValue = rawValue.toLowerCase()
    const isAll = !rawValue || rawValue === "__all__"
    const isDisabled = Object.hasOwn(initialFilters ?? {}, statusSegmentFilter.key) && !onInitialFilterClear
    const selectSegment = (nextValue: string) => {
      if (Object.hasOwn(initialFilters ?? {}, statusSegmentFilter.key)) {
        onInitialFilterClear?.(statusSegmentFilter.key)
      }
      setPersistedFilters((prev) => ({
        ...prev,
        [statusSegmentFilter.key]: nextValue,
      }))
    }
    return (
      <div
        role="group"
        aria-label={statusSegmentFilter.label}
        data-testid={`entity-status-segments-${statusSegmentFilter.key}`}
        className="inline-flex h-8 pointer-coarse:h-11 max-w-full items-center gap-0.5 rounded-md bg-muted p-0.5 pointer-coarse:p-0"
      >
        <button
          type="button"
          data-slot="status-segment"
          data-testid={`entity-status-segment-${statusSegmentFilter.key}-__all__`}
          aria-pressed={isAll}
          disabled={isDisabled}
          onClick={() => selectSegment("__all__")}
          className={cn(
            "inline-flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
            isAll
              ? "bg-card text-foreground shadow-xs ring-1 ring-border"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          <span>{t("common.all", { defaultValue: "All" })}</span>
          <span className={cn("tabular-nums text-[11px]", isAll ? "text-muted-foreground" : "text-muted-foreground/75")}>
            {data.length}
          </span>
        </button>
        {statusSegmentFilter.options?.map((option) => {
          const isActive = !isAll && normalizedValue === option.value.toLowerCase()
          const count = statusSegmentCounts?.get(option.value.toLowerCase()) ?? 0
          return (
            <button
              key={option.value}
              type="button"
              data-slot="status-segment"
              data-testid={`entity-status-segment-${statusSegmentFilter.key}-${option.value}`}
              aria-pressed={isActive}
              disabled={isDisabled}
              onClick={() => selectSegment(option.value)}
              className={cn(
                "inline-flex h-7 pointer-coarse:h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                isActive
                  ? "bg-card text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              <span>{option.label}</span>
              <span className={cn("tabular-nums text-[11px]", isActive ? "text-muted-foreground" : "text-muted-foreground/75")}>
                {count}
              </span>
            </button>
          )
        })}
      </div>
    )
  })() : null

  const exportLabel = t("common.entityView.export", { defaultValue: "Export" })
  const showExport = canExport && sortedLength > 0
  const listActions = (canClearFilters || showExport || toolbarActions.length > 0) && (
    <ListToolbarActions>
      {canClearFilters && (
        <Button
          variant="ghost"
          size="sm"
          onClick={clearAllFilters}
          className="ui-list-clear"
          data-testid="entity-clear-filters"
        >
          {t("common.entityView.noResults.clear", { defaultValue: "Clear filters" })}
        </Button>
      )}
      {showExport && (
        <Button
          variant="outline"
          size="sm"
          onClick={exportCsv}
          aria-label={exportLabel}
          className="h-auto min-h-7 max-w-full whitespace-normal"
          data-testid="entity-table-export"
        >
          <FileDown className="size-4" />
          {exportLabel}
        </Button>
      )}
      {toolbarActions
        .filter((action) => !action.toolbarGroup)
        .map((action) => (
          <EntityActionButton
            key={action.id}
            action={action}
            selectedRows={selectedRows}
            pendingActionIds={pendingActionIds}
            runAction={runAction}
          />
        ))}
      {Array.from(toolbarGroups, ([id, group]) => (
        <DropdownMenu key={id}>
          <DropdownMenuTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-auto max-w-full whitespace-normal text-start"
              data-testid={`entity-action-group-${id}`}
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{group.label}</span>
              <ChevronDown aria-hidden="true" data-icon="inline-end" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="max-h-80 max-w-[calc(100vw-2rem)] overflow-y-auto"
            onCloseAutoFocus={(event) => {
              const action = pendingToolbarActionRef.current
              pendingToolbarActionRef.current = undefined
              if (!action) return
              const activeBefore = document.activeElement
              void runAction(action)
              if (document.activeElement && document.activeElement !== activeBefore && document.activeElement !== document.body) {
                event.preventDefault()
              }
            }}
          >
            {group.actions.map((action) => {
              const Icon = action.icon
              const pending = pendingActionIds.has(action.id)
              return (
                <DropdownMenuItem
                  key={action.id}
                  className="min-h-11"
                  disabled={pending || (selectedRows.length > 0 && action.isApplicable?.(selectedRows) === false)}
                  aria-busy={pending || undefined}
                  variant={action.variant === "destructive" ? "destructive" : "default"}
                  onSelect={() => { pendingToolbarActionRef.current = action }}
                  data-testid={`entity-action-${action.id}`}
                >
                  {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon ? <Icon className="h-4 w-4" /> : null}
                  <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">{action.label}</span>
                </DropdownMenuItem>
              )
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      ))}
    </ListToolbarActions>
  )

  return (
    <>
      {activeFilterChips.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="entity-active-filters">
          {activeFilterChips.map((chip) => (
            <button
              key={chip.reactKey}
              type="button"
              data-slot="filter-chip"
              aria-label={chip.ariaLabel}
              data-testid={`entity-active-filter-${chip.testIdKey}`}
              disabled={chip.disabled}
              onClick={chip.onClear}
              className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border border-dashed border-primary/50 bg-accent/50 px-2 text-xs font-medium text-accent-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
            >
              <span className="min-w-0 truncate [overflow-wrap:anywhere]">{chip.label}</span>
              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
            </button>
          ))}
        </div>
      )}

      {(config.searchable || (config.filters?.length ?? 0) > 0 || hasActions || hasViewSettings || canExport) && (
        <ListToolbar data-testid="entity-table-toolbar">
          <ListToolbarFields
            leading={statusSegmentsControl}
            searchHasValue={Boolean(search)}
            search={config.searchable && (
              <ListToolbarField label={t("common.search", { defaultValue: "Search" })}>
                <div className="relative min-w-0 w-full">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    aria-label="Search records"
                    placeholder={config.searchPlaceholder ?? "Search…"}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    className={cn("text-ellipsis pl-9", search ? "pr-10 pointer-coarse:pr-12" : "pr-2 sm:pr-10")}
                  />
                  {search ? (
                    <button
                      type="button"
                      aria-label={t("common.clearSearch", { defaultValue: "Clear search" })}
                      onClick={() => {
                        setSearch("")
                        searchInputRef.current?.focus()
                      }}
                      className="absolute inset-y-0 right-0 flex w-9 pointer-coarse:w-11 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  ) : (
                    <Kbd className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 sm:inline-flex">
                      /
                    </Kbd>
                  )}
                </div>
              </ListToolbarField>
            )}
            settings={hasViewSettings && <ListToolbarSettingsTrigger />}
            activeFilterCount={config.filters?.filter(({ key }) => filters[key] && filters[key] !== "__all__").length}
            pinFilters={!onInitialFilterClear && config.filters?.some(({ key }) => Boolean(initialFilters?.[key]))}
            actions={listActions}
          >
            {remainingFilters.map((f) => {
              const raw = filters[f.key] ?? "__all__"
              if (f.faceted && (f.options?.length ?? 0) > 0) {
                return (
                  <ListToolbarField key={f.key} label={f.label}>
                    <EntityFacetFilter
                      filter={f}
                      value={raw}
                      rows={data}
                      disabled={Object.hasOwn(initialFilters ?? {}, f.key) && !onInitialFilterClear}
                      onChange={(val) => {
                        if (Object.hasOwn(initialFilters ?? {}, f.key)) onInitialFilterClear?.(f.key)
                        setPersistedFilters((prev) => ({ ...prev, [f.key]: val }))
                      }}
                    />
                  </ListToolbarField>
                )
              }
              const selectValue =
                raw === "__all__" ? "__all__" : radixSelectControlledValue(raw, f.options)
              return (
                <ListToolbarField key={f.key} label={f.label}>
                  <Select
                    value={selectValue}
                    disabled={Object.hasOwn(initialFilters ?? {}, f.key) && !onInitialFilterClear}
                    onValueChange={(val) => {
                      if (Object.hasOwn(initialFilters ?? {}, f.key)) {
                        onInitialFilterClear?.(f.key)
                      }
                      setPersistedFilters((prev) => ({
                        ...prev,
                        [f.key]: val === "__all__" ? "__all__" : storedValueFromRadixSelect(val),
                      }))
                    }}
                  >
                    <SelectTrigger className="max-w-full" aria-label={f.label}>
                      <SelectValue placeholder={f.placeholder ?? f.label} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__all__">{allFilterLabel(f.label)}</SelectItem>
                      {f.options?.map((o, idx) => (
                        <SelectItem
                          key={`${radixSelectItemValue(o, idx)}-${idx}`}
                          value={radixSelectItemValue(o, idx)}
                        >
                          {o.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </ListToolbarField>
              )
            })}
          </ListToolbarFields>
          {hasViewSettings ? (
            <EntityTableViewSettings
              config={config}
              search={search}
              setSearch={setSearch}
              filters={filters}
              setPersistedFilters={setPersistedFilters}
              savedFilters={savedFilters}
              setSavedFilters={setSavedFilters}
              newFilterName={newFilterName}
              setNewFilterName={setNewFilterName}
              view={view}
              setView={setView}
              permittedColumns={permittedColumns}
              permittedColumnKeys={permittedColumnKeys}
              groupableFilters={groupableFilters}
              financeProfile={financeProfile}
              densityOverride={densityOverride}
              setDensity={setDensity}
            />
          ) : null}
        </ListToolbar>
      )}
    </>
  )
}
