"use client"

import { useState } from "react"
import { Check, ChevronsUpDown, Plus } from "lucide-react"

import { cn } from "../lib/utils"
import { Button } from "./button"
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "./command"
import { Popover, PopoverContent, PopoverTrigger } from "./popover"
import { recordPickerPopupClass } from "./record-picker-layout"

export interface RecordPickerOption {
  value: string
  label: string
  disabled?: boolean
}

export interface RecordPickerProps {
  /** Id of the chosen record; "" when none. */
  value: string
  onChange: (value: string) => void
  options: ReadonlyArray<RecordPickerOption>
  placeholder?: string
  searchPlaceholder?: string
  emptyText?: string
  loadingText?: string
  errorText?: string
  unavailableLabel?: (value: string) => string
  /**
   * Create a record named after the current trimmed search query. The picker stays open and shows the
   * error when this rejects.
   */
  onCreateNew?: (query: string) => void | Promise<void>
  /** Create form opened in a new tab when no inline `onCreateNew` callback is supplied. */
  createHref?: string
  /** Label for the quick-create footer action (e.g. "Create customer"). */
  createLabel?: string
  /** Disable the quick-create footer action (e.g. while a save is pending). */
  createDisabled?: boolean
  disabled?: boolean
  invalid?: boolean
  id?: string
  className?: string
  "data-testid"?: string
  "aria-describedby"?: string
}

/**
 * Choose one linked record from a list long enough that scrolling for it is slow: type to narrow
 * by name (or id), then pick. A drop-in for a plain select that stores the same string value.
 */
export function RecordPicker({
  value,
  onChange,
  options,
  placeholder = "Select...",
  searchPlaceholder = "Search...",
  emptyText = "No matches",
  loadingText,
  errorText,
  unavailableLabel = (missing) => `Unavailable selection: ${missing}`,
  onCreateNew,
  createHref,
  createLabel = "Create new",
  createDisabled,
  disabled,
  invalid,
  id,
  className,
  "data-testid": testId,
  "aria-describedby": describedBy,
}: RecordPickerProps) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState("")
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)
  const selected = options.find((option) => option.value === value)
  const label = selected?.label ?? (value ? unavailableLabel(value) : placeholder)
  const trimmedQuery = query.trim()
  const createTestId = testId ? `${testId}-create` : "record-picker-create"
  const createActionText = trimmedQuery ? `${createLabel} "${trimmedQuery}"` : createLabel

  // A name that is already listed is picked, not created twice.
  const alreadyListed = options.some(
    (option) => option.label.trim().toLowerCase() === trimmedQuery.toLowerCase(),
  )

  const handleOpenChange = (next: boolean) => {
    setOpen(next)
    if (!next) {
      setQuery("")
      setCreateError(null)
    }
  }

  const createFromQuery = async () => {
    if (!onCreateNew || !trimmedQuery || creating) return
    setCreating(true)
    setCreateError(null)
    try {
      await onCreateNew(trimmedQuery)
      handleOpenChange(false)
    } catch (failure) {
      setCreateError(failure instanceof Error ? failure.message : String(failure))
    } finally {
      setCreating(false)
    }
  }

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger
        id={id}
        disabled={disabled}
        render={
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            data-testid={testId}
            className={cn(
              "w-full justify-between border-input bg-card font-normal dark:bg-input/25",
              !selected && "text-muted-foreground",
              className,
            )}
          />
        }
      >
        <span className="min-w-0 truncate" title={label}>{label}</span>
        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className={recordPickerPopupClass}>
        <Command className="min-h-0">
          <CommandInput
            placeholder={searchPlaceholder}
            value={query}
            onValueChange={setQuery}
          />
          <CommandList>
            {errorText ? (
                <p role="alert" className="px-3 py-2 text-sm text-destructive">{errorText}</p>
              ) : loadingText ? (
                <p role="status" className="px-3 py-2 text-sm text-muted-foreground">{loadingText}</p>
              ) : <CommandEmpty>{emptyText}</CommandEmpty>}
            {options.map((option) => (
              <CommandItem
                key={option.value}
                // cmdk excludes empty values from search, even when their keywords match.
                value={option.value || `__lumiere_empty__:${option.label}`}
                keywords={[option.label, `#${option.value}`]}
                disabled={option.disabled}
                onSelect={() => {
                  onChange(option.value)
                  handleOpenChange(false)
                }}
              >
                <Check
                  className={cn("mr-2 h-4 w-4", option.value === value ? "opacity-100" : "opacity-0")}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 whitespace-normal [overflow-wrap:anywhere]">{option.label}</span>
              </CommandItem>
            ))}
          </CommandList>
          {onCreateNew ? (
            <div className="border-t border-border p-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={disabled || createDisabled || creating || !trimmedQuery || alreadyListed}
                aria-busy={creating || undefined}
                data-testid={createTestId}
                className="h-auto min-h-8 w-full justify-start gap-2 px-2 py-1.5 text-left font-medium text-primary hover:text-primary pointer-coarse:min-h-11"
                onClick={() => void createFromQuery()}
              >
                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{createActionText}</span>
              </Button>
              {createError ? (
                <p role="alert" className="px-2 py-1 text-xs text-destructive">{createError}</p>
              ) : null}
            </div>
          ) : createHref && !disabled && !createDisabled ? (
            <div className="border-t border-border p-1">
              <a
                href={createHref}
                target="_blank"
                rel="noreferrer"
                data-testid={createTestId}
                onClick={() => handleOpenChange(false)}
                className="flex min-h-8 w-full items-center gap-2 rounded-sm px-2 py-1.5 text-sm font-medium text-primary transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:min-h-11"
              >
                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="min-w-0 truncate">{createLabel}</span>
              </a>
            </div>
          ) : null}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
