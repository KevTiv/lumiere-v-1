"use client"
import { i18n, useTranslation } from "@lumiere/i18n"


import { useState } from "react"
import { Check, ChevronsUpDown } from "lucide-react"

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
  emptyText = i18n.t("ui.components.recordPicker.noMatches"),
  loadingText,
  errorText,
  unavailableLabel = (missing) => `Unavailable selection: ${missing}`,
  disabled,
  invalid,
  id,
  className,
  "data-testid": testId,
  "aria-describedby": describedBy,
}: RecordPickerProps) {
  useTranslation()
  const [open, setOpen] = useState(false)
  const selected = options.find((option) => option.value === value)
  const label = selected?.label ?? (value ? unavailableLabel(value) : placeholder)

  return (
    <Popover open={open} onOpenChange={setOpen}>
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
              "w-full justify-between font-normal",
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
          <CommandInput placeholder={searchPlaceholder} />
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
                  setOpen(false)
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
        </Command>
      </PopoverContent>
    </Popover>
  )
}
