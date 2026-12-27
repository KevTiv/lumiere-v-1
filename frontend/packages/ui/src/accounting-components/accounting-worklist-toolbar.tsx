"use client"
import type { PowerListTools } from "../composed/power-list-toolbar"
import { useListViews } from "../lib/list-view-sync"
import { activeFilterEntries } from "../lib/entity-table-view"
import { useWorkspaceView } from "../lib/power-view"

import { Search, X } from "lucide-react"
import { useId, useRef, useState, type ReactNode } from "react"
import {
  ListToolbar,
  ListToolbarFields,
  ListToolbarField,
  ListToolbarActions,
  ListToolbarSettings,
  ListToolbarSettingsTrigger,
} from "../composed/list-toolbar"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "../components/button"
import { Input } from "../components/input"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuTrigger,
} from "../components/dropdown-menu"
import { workspaceStyles } from "../lib/workspace-styles"
import { toggleHiddenColumn } from "../lib/entity-table-view"
import type { EntityColumn } from "../lib/entity-view-types"
import type { AccountingListDisplayProps } from "./accounting-list-display"
import {
  WORKLIST_COLUMNS,
  readAccountingWorklistPreferences,
  type AccountingWorklistView,
  type NamedAccountingWorklist,
} from "./accounting-worklist-model"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../components/select"

interface AccountingWorklistToolbarProps extends Pick<
  AccountingListDisplayProps,
  "initialFilters" | "onInitialFilterClear"
> {
  value: AccountingWorklistView
  onChange: (value: AccountingWorklistView) => void
  saved: NamedAccountingWorklist[]
  onSave: (name: string) => void
  onRemove: (name: string) => void
  columns: EntityColumn[]
  currencies: readonly { value: string; label: string }[]
  statuses: readonly { value: string; label: string }[]
  viewSettings?: ReactNode
  persistent: boolean
  activeFilterCount: number
  onClearFilters: () => void
  selectedCount: number
  onExport?: () => void
  onClearSelection: () => void
}

export function AccountingWorklistToolbar({
  value,
  onChange,
  saved: localSaved,
  onSave,
  onRemove,
  columns,
  currencies,
  statuses,
  persistent,
  viewSettings,
  initialFilters = {},
  onInitialFilterClear,
  activeFilterCount,
  onClearFilters,
  selectedCount,
  onExport,
  onClearSelection,
}: AccountingWorklistToolbarProps) {
  const sync = useListViews()
  const power = useWorkspaceView().power || !!sync
  const saved = sync ? readAccountingWorklistPreferences({version:1,saved:sync.snapshot?.views}).saved : localSaved
  const { t } = useTranslation()
  const [name, setName] = useState("")
  const [chosenView, setChosenView] = useState("")
  const updateFilter = (key: keyof AccountingWorklistView["filters"], next: string) =>
    onChange({ ...value, filters: { ...value.filters, [key]: next } })
  const filterLabels: Record<string, string> = {
    search: t("common.search", { defaultValue: "Search" }),
    status: t("accounting.journalEntries.state"),
    currencyId: t("accounting.worklists.currency", {
      defaultValue: "Currency",
    }),
    queue: t("accounting.worklists.queue", { defaultValue: "Balance queue" }),
    id: t("accounting.worklists.documentId", { defaultValue: "Document ID" }),
    partner_id: t("accounting.worklists.partner", { defaultValue: "Partner" }),
    partnerId: t("accounting.worklists.partner", { defaultValue: "Partner" }),
    payment_state: t("accounting.worklists.paymentStatus", {
      defaultValue: "Payment status",
    }),
    move_type: t("accounting.worklists.documentType", {
      defaultValue: "Document type",
    }),
  }
  const filterLabel = (key: string) => filterLabels[key] ?? key
  const filterValueLabel = (key: string, filterValue: string) => {
    if (key === "currencyId")
      return (
        currencies.find((currency) => currency.value === filterValue)?.label ?? filterValue
      )
    if (key === "status")
      return statuses.find((status) => status.value === filterValue)?.label ?? filterValue
    if (key === "queue") {
      if (filterValue === "open")
        return t("accounting.worklists.open", {
          defaultValue: "Posted · balance due",
        })
      if (filterValue === "overdue") return t("accounting.states.overdue")
      if (filterValue === "pending") return t("accounting.states.pending")
    }
    return filterValue
  }
  const searchId = useId()
  const searchRef = useRef<HTMLInputElement>(null)
  const localFilters = (
    Object.keys(value.filters) as (keyof AccountingWorklistView["filters"])[]
  ).filter((key) => value.filters[key] && initialFilters[key] === undefined)
  const hasLinked = Object.keys(initialFilters).length > 0
  const canClear = localFilters.length > 0 || (hasLinked && Boolean(onInitialFilterClear))
  const applyView = (viewName: string) => {
    const view = saved.find((item) => item.name === viewName)
    if (view)
      onChange({
        search: view.search,
        filters: { ...view.filters },
        hiddenColumns: [...view.hiddenColumns],
      })
  }
  const storageHint = persistent
    ? t("accounting.worklists.savedLocally", {
        defaultValue: "Views are saved in this browser for your account and company.",
      })
    : t("accounting.worklists.sessionOnly", {
        defaultValue:
          "Views are available for this session only. Browser persistence is unavailable.",
      })
  const linkedHint = t("accounting.worklists.linkedFilters", {
    defaultValue:
      "Linked filters remain active when you apply a saved view. Clear a linked filter to change it.",
  })
  const statusHint = t("accounting.worklists.statusHint", {
    defaultValue: "Open describes the balance only. CSV exports include the currency.",
  })
  const current = {
    search: initialFilters.search === undefined ? value.search : "",
    filters: activeFilterEntries(Object.fromEntries(localFilters.map(key=>[key,value.filters[key]]))),
    hiddenColumns: value.hiddenColumns,
  }
  const powerTools: PowerListTools | undefined = power
    ? {
        filterHint:
          (initialFilters.queue ?? value.filters.queue) === "open" &&
          t("accounting.worklists.balanceHint", {
            defaultValue: "Includes overdue and partially paid documents with a balance due.",
          }),
        onClearFilters: canClear ? onClearFilters : undefined,
        activeFilters:
          localFilters.length > 0 &&
          localFilters.map((key) => (
            <Button
              key={key}
              type="button"
              size="sm"
              variant="ghost"
              className="h-auto max-w-full rounded-md bg-primary/10 px-2 py-1 text-xs text-primary hover:bg-primary/15"
              aria-label={t("accounting.worklists.clearLinkedFilter", {
                defaultValue: `Clear ${filterLabel(key)} filter`,
                field: filterLabel(key),
              })}
              onClick={() => updateFilter(key, "")}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                <span className="text-primary/80">{filterLabel(key)}</span>
                <span>{filterValueLabel(key, value.filters[key])}</span>
              </span>
              <X className="size-3.5" aria-hidden />
            </Button>
          )),
        saved: {
          label: t("accounting.worklists.savedViews", { defaultValue: "Saved views" }),
          draft: {
            current,
            apply: entry => onChange(readAccountingWorklistPreferences({version:1,current:entry}).current),
            legacy: localSaved.map(item=>({...item, filters:{...item.filters}})),
            summary: [
              current.search,
              ...Object.entries(current.filters).map(([key,v]) => filterLabel(key) + " · " + filterValueLabel(key,v)),
              columns.filter(col=>!current.hiddenColumns.includes(col.key)).map(col=>col.label).join(", "),
            ].filter(Boolean).join(" · "),
          },
          entries: saved.map((view) => ({
            name: view.name,
            matches:
              view.search === value.search &&
              Object.entries(view.filters).every(
                ([key, filter]) => value.filters[key as keyof typeof value.filters] === filter
              ) &&
              WORKLIST_COLUMNS.every(
                (key) => view.hiddenColumns.includes(key) === value.hiddenColumns.includes(key)
              ),
            summary: [
              view.search,
              ...Object.entries(view.filters)
                .filter(([, filter]) => filter)
                .map(([key, filter]) => filterValueLabel(key, filter)),
              t("common.listToolbar.visibleColumns", {
                defaultValue: "{{visible}} of {{total}} columns",
                visible: columns.length - view.hiddenColumns.length,
                total: columns.length,
              }),
            ]
              .filter(Boolean)
              .join(" · "),
          })),
          description: (
            <>
              {t("common.listToolbar.savesLayout", {
                defaultValue: "Includes your search, filters and visible columns.",
              })}{" "}
              {!sync && storageHint}
              {hasLinked && <p className="mt-1">{linkedHint}</p>}
            </>
          ),
          onApply: applyView,
          onRemove,
          onSave,
        },
        columns: {
          items: columns,
          hidden: value.hiddenColumns,
          required: ["name"],
          density: viewSettings,
          presets: [
            {
              label: t("accounting.worklists.outstanding", {
                defaultValue: "Outstanding balances",
              }),
              columns: WORKLIST_COLUMNS.filter(
                (key) => key !== "issueDate" && key !== "amountTotal"
              ),
            },
            {
              label: t("accounting.worklists.totals", { defaultValue: "Document totals" }),
              columns: WORKLIST_COLUMNS.filter(
                (key) => key !== "dueDate" && key !== "amountResidual"
              ),
            },
          ],
          onChange: (hiddenColumns) => onChange({ ...value, hiddenColumns }),
        },
      }
    : undefined
  return (
    <ListToolbar data-testid="accounting-worklist-toolbar">
      <ListToolbarFields
        activeFilterCount={activeFilterCount}
        powerTools={powerTools}
        actions={
          (!power || Boolean(onExport && !selectedCount)) && (
            <ListToolbarActions>
              {!power && (
                <Button variant="ghost" onClick={onClearFilters}>
                  {t("common.entityView.noResults.clear", {
                    defaultValue: "Clear filters",
                  })}
                </Button>
              )}
              {onExport && selectedCount === 0 && (
                <Button variant="outline" onClick={onExport}>
                  {t("accounting.worklists.exportCsv", { defaultValue: "Export CSV" })}
                </Button>
              )}
            </ListToolbarActions>
          )
        }
        settings={<ListToolbarSettingsTrigger />}
        search={
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor={searchId} className="ui-list-caption text-xs font-medium">
              {t("common.search", { defaultValue: "Search" })}
            </label>
            <div className="relative min-w-0">
              {power && (
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                />
              )}
              <Input
                id={searchId}
                ref={searchRef}
                className={power ? "pl-9 pr-9" : undefined}
                value={initialFilters.search ?? value.search}
                disabled={initialFilters.search !== undefined}
                maxLength={200}
                onChange={(event) => onChange({ ...value, search: event.target.value })}
                placeholder={t("accounting.worklists.search", {
                  defaultValue: "Document or partner",
                })}
              />
              {power && value.search && initialFilters.search === undefined && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  type="button"
                  className="absolute right-0 top-1/2 -translate-y-1/2"
                  aria-label={t("common.clearSearch", { defaultValue: "Clear search" })}
                  onClick={() => {
                    onChange({ ...value, search: "" })
                    searchRef.current?.focus()
                  }}
                >
                  <X aria-hidden />
                </Button>
              )}
            </div>
          </div>
        }
      >
        <ListToolbarField label={t("accounting.journalEntries.state")}>
          <Select
            value={String(initialFilters.status ?? value.filters.status ?? "") || "__none__"}
            onValueChange={(selectValue) => {
              const nextValue = selectValue === "__none__" ? "" : selectValue
              updateFilter("status", nextValue)
            }}
            disabled={Boolean(initialFilters.status)}
          >
            <SelectTrigger aria-label={t("accounting.journalEntries.state")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={"__none__"}>
                  {t("accounting.invoices.allStatus")}
                </SelectItem>
                {statuses.map((status) => (
                  <SelectItem key={status.value} value={String(status.value)}>
                    {status.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </ListToolbarField>
        <ListToolbarField
          label={t("accounting.worklists.currency", { defaultValue: "Currency" })}
        >
          <Select
            value={
              String(initialFilters.currencyId ?? value.filters.currencyId ?? "") || "__none__"
            }
            onValueChange={(selectValue) => {
              const nextValue = selectValue === "__none__" ? "" : selectValue
              updateFilter("currencyId", nextValue)
            }}
            disabled={Boolean(initialFilters.currencyId)}
          >
            <SelectTrigger
              aria-label={t("accounting.worklists.currency", {
                defaultValue: "Currency",
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={"__none__"}>
                  {t("accounting.worklists.allCurrencies", {
                    defaultValue: "All currencies",
                  })}
                </SelectItem>
                {currencies.map((currency) => (
                  <SelectItem key={currency.value} value={String(currency.value)}>
                    {currency.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </ListToolbarField>
        <ListToolbarField
          label={t("accounting.worklists.queue", { defaultValue: "Balance queue" })}
        >
          <Select
            value={String(initialFilters.queue ?? value.filters.queue ?? "") || "__none__"}
            onValueChange={(selectValue) => {
              const nextValue = selectValue === "__none__" ? "" : selectValue
              updateFilter("queue", nextValue)
            }}
            disabled={Boolean(initialFilters.queue)}
          >
            <SelectTrigger
              aria-label={t("accounting.worklists.queue", {
                defaultValue: "Balance queue",
              })}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectItem value={"__none__"}>
                  {t("accounting.worklists.allBalances", {
                    defaultValue: "All balances",
                  })}
                </SelectItem>
                <SelectItem value={"open"}>
                  {t("accounting.worklists.open", {
                    defaultValue: "Posted · balance due",
                  })}
                </SelectItem>
                <SelectItem value={"overdue"}>{t("accounting.states.overdue")}</SelectItem>
                {(initialFilters.queue ?? value.filters.queue) === "pending" && (
                  <SelectItem value={"pending"}>{t("accounting.states.pending")}</SelectItem>
                )}
              </SelectGroup>
            </SelectContent>
          </Select>
        </ListToolbarField>
      </ListToolbarFields>
      {Object.keys(initialFilters).length > 0 && (
        <div className="space-y-2">
          <div
            className="flex min-w-0 flex-wrap gap-2"
            aria-label={t("accounting.worklists.linkedFilterLabel", {
              defaultValue: "Linked record filters",
            })}
          >
            {Object.entries(initialFilters).map(([key, filterValue]) => (
              <span
                key={key}
                className="inline-flex min-w-0 max-w-full items-center rounded-md border bg-muted/30 pl-3 text-xs"
              >
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {filterLabel(key)}: {filterValueLabel(key, filterValue)}
                </span>
                {onInitialFilterClear && (
                  <Button
                    className="min-w-8 shrink-0 pointer-coarse:min-w-11"
                    variant="ghost"
                    aria-label={t("accounting.worklists.clearLinkedFilter", {
                      defaultValue: `Clear ${filterLabel(key)} filter`,
                      field: filterLabel(key),
                    })}
                    onClick={() => onInitialFilterClear(key)}
                  >
                    ×
                  </Button>
                )}
              </span>
            ))}
          </div>
        </div>
      )}
      {!power && (
        <ListToolbarSettings>
          <div className="grid min-w-0 items-end gap-3 @min-[32rem]/worklist:grid-cols-2 @min-[60rem]/worklist:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
            <ListToolbarField
              label={t("accounting.worklists.savedViews", {
                defaultValue: "Saved views",
              })}
            >
              <Select
                value={chosenView === "" ? "__none__" : `saved:${chosenView}`}
                onValueChange={(selectValue) => {
                  const nextValue = selectValue === "__none__" ? "" : selectValue.slice(6)
                  setChosenView(nextValue)
                  applyView(nextValue)
                }}
              >
                <SelectTrigger
                  aria-label={t("accounting.worklists.savedViews", {
                    defaultValue: "Saved views",
                  })}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    <SelectItem value={"__none__"}>
                      {t("accounting.worklists.chooseView", {
                        defaultValue: "Choose a saved view",
                      })}
                    </SelectItem>
                    {saved.map((view) => (
                      <SelectItem key={view.name} value={`saved:${view.name}`}>
                        {view.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </ListToolbarField>
            <ListToolbarField
              label={t("accounting.worklists.viewName", {
                defaultValue: "View name",
              })}
            >
              <Input
                value={name}
                maxLength={60}
                onChange={(event) => setName(event.target.value)}
                placeholder={t("accounting.worklists.viewNamePlaceholder", {
                  defaultValue: "e.g. Overdue customers",
                })}
              />
            </ListToolbarField>
            <div className={workspaceStyles.actions}>
              <Button
                variant="outline"
                disabled={!name.trim()}
                onClick={() => {
                  onSave(name)
                  setChosenView(name.trim())
                  setName("")
                }}
              >
                {t("accounting.worklists.saveView", {
                  defaultValue: "Save view",
                })}
              </Button>
              {chosenView && saved.some((view) => view.name === chosenView) && (
                <Button
                  variant="ghost"
                  onClick={() => {
                    onRemove(chosenView)
                    setChosenView("")
                  }}
                >
                  {t("common.delete", { defaultValue: "Delete" })}
                </Button>
              )}
            </div>
          </div>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <p className={workspaceStyles.sectionDescription}>{storageHint}</p>
            <div className={workspaceStyles.actions}>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline">
                    {t("accounting.worklists.columns", {
                      defaultValue: "Columns",
                    })}
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="max-h-[min(70vh,28rem)] overflow-y-auto"
                >
                  <DropdownMenuGroup>
                    {columns.map((column) => (
                      <DropdownMenuCheckboxItem
                        className="min-h-11"
                        key={column.key}
                        checked={!value.hiddenColumns.includes(column.key)}
                        disabled={column.key === "name"}
                        onSelect={(event) => event.preventDefault()}
                        onCheckedChange={() =>
                          onChange({
                            ...value,
                            hiddenColumns: toggleHiddenColumn(
                              value.hiddenColumns,
                              column.key,
                              WORKLIST_COLUMNS
                            ),
                          })
                        }
                      >
                        {column.label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
              {viewSettings}
            </div>
          </div>
          <p className={workspaceStyles.sectionDescription}>{linkedHint}</p>
          <p className={workspaceStyles.sectionDescription}>{statusHint}</p>
        </ListToolbarSettings>
      )}
      {selectedCount > 0 && (
        <ListToolbarActions>
          {onExport && (
            <Button variant="outline" onClick={onExport}>
              {t("accounting.worklists.exportSelected", {
                defaultValue: "Export selected",
              })}
            </Button>
          )}
          <Button variant="ghost" onClick={onClearSelection}>
            {t("accounting.worklists.clearSelection", {
              defaultValue: "Clear selection",
            })}{" "}
            ({selectedCount})
          </Button>
        </ListToolbarActions>
      )}
    </ListToolbar>
  )
}
