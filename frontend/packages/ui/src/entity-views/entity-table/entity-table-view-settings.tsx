"use client"

import type { Dispatch, SetStateAction } from "react"
import { useWorkspaceView } from "../../lib/power-view"
import { useTranslation } from "@lumiere/i18n"
import { Bookmark, Columns3, Trash2 } from "lucide-react"
import { TableDensityControl } from "../../composed/table-density-control"
import type { TableDensity } from "../../hooks/use-table-density"
import { ListToolbarField, ListToolbarSettings } from "../../composed/list-toolbar"
import type {
  EntityColumn,
  EntityFilter,
  EntityTableConfig,
} from "../../lib/entity-view-types"
import { Button } from "../../components/button"
import { Input } from "../../components/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/select"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "../../components/popover"
import {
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
  const { power, presets } = useWorkspaceView()
  const { t } = useTranslation()

  return (
    <ListToolbarSettings>
      {power && presets?.length && permittedColumnKeys.length > 1 ? (
        <div role="group" aria-label="Column presets" className="flex flex-wrap gap-1">
          {presets.map(preset => {
            const hiddenColumns = permittedColumnKeys.filter(key => !preset.columns.includes(key))
            return hiddenColumns.length === permittedColumnKeys.length ? null : (
              <Button key={preset.label} variant="outline" size="sm"
                onClick={() => setView(prev => ({ ...prev, hiddenColumns }))}>{preset.label}</Button>
            )
          })}
          <Button variant="outline" size="sm" onClick={() => setView(prev => ({ ...prev, hiddenColumns: [] }))}>All columns</Button>
        </div>
      ) : null}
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
                  setSavedFilters((prev) =>
                    upsertSavedFilter(prev, { name: newFilterName, search, filters }),
                  )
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
        {groupableFilters.length > 0 && (
          <ListToolbarField label={t("common.entityView.groupBy", { defaultValue: "Group by" })}>
            <Select
              value={view.groupBy ?? "__none__"}
              onValueChange={(val) =>
                setView((prev) => ({ ...prev, groupBy: val === "__none__" ? null : String(val) }))
              }
            >
              <SelectTrigger className="w-40 min-w-0 max-w-full" aria-label="Group by" data-testid="entity-group-by">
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
        )}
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
            <DropdownMenuContent align="end" className="max-h-[min(70vh,28rem)] max-w-[calc(100vw-2rem)] overflow-y-auto">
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
