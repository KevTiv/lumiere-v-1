"use client"

import type { Dispatch, SetStateAction } from "react"
import { useListViews } from "../../lib/list-view-sync"
import { useWorkspaceView } from "../../lib/power-view"
import { useTranslation } from "@lumiere/i18n"
import { Bookmark, Columns3, Trash2 } from "lucide-react"
import { TableDensityControl } from "../../composed/table-density-control"
import type { PowerListTools } from "../../composed/power-list-toolbar"
import type { TableDensity } from "../../hooks/use-table-density"
import { ListToolbarField, ListToolbarSettings } from "../../composed/list-toolbar"
import type { EntityColumn, EntityFilter, EntityTableConfig } from "../../lib/entity-view-types"
import { Button } from "../../components/button"
import { Input } from "../../components/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/select"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/popover"
import {
  activeFilterEntries,
  readTableView,
  readSavedFilters,
  removeSavedFilter,
  toggleHiddenColumn,
  upsertSavedFilter,
  type EntityTableViewState,
  type SavedTableFilter,
} from "../../lib/entity-table-view"

interface EntityTableViewSettingsProps {
  config: EntityTableConfig
  search: string
  setSearch: (value: string) => void
  filters: Record<string, string>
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
  financeProfile: boolean
  densityOverride: TableDensity | undefined
  setDensity: (density: TableDensity | undefined) => void
}

export function EntityTableViewSettings({
  config,
  search,
  setSearch,
  filters,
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
  financeProfile,
  densityOverride,
  setDensity,
}: EntityTableViewSettingsProps) {
  return (
    <ListToolbarSettings>
      <div className="flex min-w-0 max-w-full flex-wrap items-end gap-3">
        {financeProfile ? <TableDensityControl value={densityOverride} onChange={setDensity} /> : null}
        {config.listViewKey && ((config.filters?.length ?? 0) > 0 || config.searchable) && (
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="outline"
                  size="sm"
                  className="h-auto min-h-7 max-w-full whitespace-normal"
                  aria-label="Saved filters"
                  data-testid="entity-saved-filters"
                />
              }
            >
              <Bookmark className="mr-2 h-4 w-4" />
              Saved filters
            </PopoverTrigger>
            <PopoverContent align="end" className="w-72 max-w-[calc(100vw-2rem)] space-y-3">
              {savedFilters.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No saved filters yet. Set a search or filters, then save them under a name.
                </p>
              ) : (
                <ul className="space-y-1" data-testid="entity-saved-filter-list">
                  {savedFilters.map((saved) => (
                    <li key={saved.name} className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="min-h-11 min-w-0 flex-1 justify-start"
                        data-testid={`entity-saved-filter-apply-${saved.name}`}
                        onClick={() => {
                          setSearch(saved.search)
                          setPersistedFilters((prev) => ({
                            ...Object.fromEntries(Object.keys(prev).map((key) => [key, "__all__"])),
                            ...saved.filters,
                          }))
                        }}
                      >
                        <span className="truncate">{saved.name}</span>
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="min-h-11 min-w-11"
                        aria-label={`Delete saved filter ${saved.name}`}
                        data-testid={`entity-saved-filter-delete-${saved.name}`}
                        onClick={() => setSavedFilters((prev) => removeSavedFilter(prev, saved.name))}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <form
                className="flex items-center gap-2"
                onSubmit={(event) => {
                  event.preventDefault()
                  setSavedFilters((prev) => upsertSavedFilter(prev, { name: newFilterName, search, filters }))
                  setNewFilterName("")
                }}
              >
                <Input
                  className="min-h-11 min-w-0"
                  aria-label="Name for the current filters"
                  placeholder="Name for current filters"
                  value={newFilterName}
                  onChange={(event) => setNewFilterName(event.target.value)}
                  data-testid="entity-saved-filter-name"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!newFilterName.trim()}
                  className="min-h-11"
                  data-testid="entity-saved-filter-save"
                >
                  Save
                </Button>
              </form>
            </PopoverContent>
          </Popover>
        )}
        <GroupBy groupableFilters={groupableFilters} view={view} setView={setView} />
        {permittedColumns.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                className="h-auto min-h-7 max-w-full whitespace-normal"
                aria-label="Choose columns"
                data-testid="entity-columns"
              >
                <Columns3 className="mr-2 h-4 w-4" />
                Columns
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="max-h-[min(70vh,28rem)] max-w-[calc(100vw-2rem)] overflow-y-auto"
            >
              <DropdownMenuLabel>Show columns</DropdownMenuLabel>
              {permittedColumns.map((col) => (
                <DropdownMenuCheckboxItem
                  className="min-h-11"
                  key={col.key}
                  checked={!view.hiddenColumns.includes(col.key)}
                  onSelect={(event) => event.preventDefault()}
                  onCheckedChange={() =>
                    setView((prev) => ({
                      ...prev,
                      hiddenColumns: toggleHiddenColumn(prev.hiddenColumns, col.key, permittedColumnKeys),
                    }))
                  }
                  data-testid={`entity-column-toggle-${col.key}`}
                >
                  {col.label}
                </DropdownMenuCheckboxItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </ListToolbarSettings>
  )
}

function GroupBy({
  groupableFilters,
  view,
  setView,
}: Pick<EntityTableViewSettingsProps, "groupableFilters" | "view" | "setView">) {
  const { t } = useTranslation()
  if (!groupableFilters.length) return null
  return (
    <ListToolbarField label={t("common.entityView.groupBy", { defaultValue: "Group by" })}>
      <Select
        value={view.groupBy ?? "__none__"}
        onValueChange={(val) =>
          setView((prev) => ({ ...prev, groupBy: val === "__none__" ? null : String(val) }))
        }
      >
        <SelectTrigger
          className="w-40 min-w-0 max-w-full"
          aria-label="Group by"
          data-testid="entity-group-by"
        >
          <SelectValue placeholder="Group by" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none__">No grouping</SelectItem>
          {groupableFilters.map((filter) => (
            <SelectItem key={filter.key} value={filter.key}>
              Group by {filter.label.toLowerCase()}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </ListToolbarField>
  )
}

export function useEntityPowerTools(
  {
    config,
    search,
    setSearch,
    filters,
    setPersistedFilters,
    savedFilters,
    setSavedFilters,
    permittedColumns,
    permittedColumnKeys,
    view,
    setView,
    groupableFilters,
    densityOverride,
    setDensity,
  }: EntityTableViewSettingsProps,
  initialFilters?: Record<string, string>,
): PowerListTools | undefined {
  const { power, presets } = useWorkspaceView()
  const { t } = useTranslation()
  const sync = useListViews()
  if (!power && !sync) return undefined
  const allowed = new Set((config.filters ?? []).map((f) => f.key))
  const entries = sync ? readSavedFilters(sync.snapshot?.views, allowed) : savedFilters

  // Exclude route constraints and IDs from saved preferences. Link filters still take priority on apply.
  const local = activeFilterEntries(
    Object.fromEntries(
      (config.filters ?? [])
        .filter(({ key }) => !Object.hasOwn(initialFilters ?? {}, key))
        .map(({ key }) => [key, filters[key] ?? ""]),
    ),
  )
  const hidden = (entry: SavedTableFilter) => readTableView(entry, permittedColumnKeys, []).hiddenColumns
  const apply = (entry: SavedTableFilter) => {
    const clean = readSavedFilters([entry], allowed)[0]
    if (!clean) return
    if (config.searchable) setSearch(clean.search)
    setPersistedFilters((prev) => ({
      ...Object.fromEntries(Object.keys(prev).map((key) => [key, "__all__"])),
      ...clean.filters,
    }))
    if (clean.hiddenColumns) setView((prev) => ({ ...prev, hiddenColumns: hidden(clean) }))
  }
  const detail = (key: string, value: string) => {
    const field = config.filters?.find((f) => f.key === key)
    return field?.options?.find((option) => option.value === value)?.label ?? value
  }
  const saved = config.listViewKey
    ? {
        label: t("common.listToolbar.savedViews", { defaultValue: "Saved views" }),
        draft: {
          current: { search, filters: local, hiddenColumns: view.hiddenColumns },
          legacy: savedFilters,
          apply,
          summary: [
            search,
            ...Object.entries(local).map(
              ([key, value]) =>
                (config.filters?.find((f) => f.key === key)?.label ?? key) + " · " + detail(key, value),
            ),
            permittedColumns
              .filter((col) => !view.hiddenColumns.includes(col.key))
              .map((col) => col.label)
              .join(", "),
          ]
            .filter(Boolean)
            .join(" · "),
        },
        entries: entries.map((entry) => {
          const active = Object.entries(activeFilterEntries(entry.filters))
          const columns = entry.hiddenColumns && hidden(entry)
          return {
            name: entry.name,
            summary: [
              entry.search,
              ...active.map(([key, value]) => detail(key, value)),
              columns &&
                t("common.listToolbar.visibleColumns", {
                  defaultValue: "{{visible}} of {{total}} columns",
                  visible: permittedColumnKeys.length - columns.length,
                  total: permittedColumnKeys.length,
                }),
            ]
              .filter(Boolean)
              .join(" · "),
            matches:
              entry.search === search.trim() &&
              Object.keys(local).length === active.length &&
              active.every(([key, value]) => local[key] === value) &&
              (!columns ||
                permittedColumnKeys.every(
                  (key) => view.hiddenColumns.includes(key) === columns.includes(key),
                )),
          }
        }),
        description: t("common.listToolbar.savesLayout", {
          defaultValue: "Includes your search, filters and visible columns.",
        }),
        onApply: (name: string) => {
          const entry = entries.find((item) => item.name === name)
          if (entry) apply(entry)
        },
        onSave: (name: string) =>
          setSavedFilters((prev) =>
            upsertSavedFilter(prev, {
              name,
              search,
              filters: local,
              hiddenColumns: view.hiddenColumns,
            }),
          ),
        onRemove: (name: string) => setSavedFilters((prev) => removeSavedFilter(prev, name)),
      }
    : undefined
  return {
    saved,
    columns: {
      items: permittedColumns,
      hidden: view.hiddenColumns,
      onChange: (hiddenColumns) => setView((prev) => ({ ...prev, hiddenColumns })),
      presets,
      density: <TableDensityControl value={densityOverride} onChange={setDensity} />,
      grouping: <GroupBy groupableFilters={groupableFilters} view={view} setView={setView} />,
    },
  }
}
