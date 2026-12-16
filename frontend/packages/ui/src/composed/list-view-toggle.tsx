"use client"

import type { ComponentType } from "react"
import { Button } from "../components/button"

export interface ListViewOption<T extends string> {
  value: T
  label: string
  icon: ComponentType<{ className?: string }>
}

/** Display names can agree without changing callers' stored mode identifiers. */
export function ListViewToggle<T extends string>({ value, onChange, options, label }: {
  value: T
  onChange: (value: T) => void
  options: readonly ListViewOption<T>[]
  label: string
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex h-8 w-fit min-w-0 max-w-full items-center gap-0.5 rounded-md bg-muted p-0.5"
    >
      {options.map(({ value: choice, label: choiceLabel, icon: Icon }) => (
        <Button
          key={choice}
          variant="ghost"
          size="sm"
          className={
            value === choice
              ? "h-7 pointer-coarse:min-h-11 gap-1.5 rounded-sm bg-card px-2.5 text-[13px] font-medium text-foreground shadow-xs ring-1 ring-border hover:bg-card"
              : "h-7 pointer-coarse:min-h-11 gap-1.5 rounded-sm px-2.5 text-[13px] font-medium text-muted-foreground hover:bg-transparent hover:text-foreground"
          }
          onClick={() => onChange(choice)}
          aria-pressed={value === choice}
        >
          <Icon className="size-3.5 shrink-0" />
          <span className="whitespace-nowrap">{choiceLabel}</span>
        </Button>
      ))}
    </div>
  )
}
