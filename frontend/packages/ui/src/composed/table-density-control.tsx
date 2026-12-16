"use client"

import { useTranslation } from "@lumiere/i18n"
import { ToggleGroup, ToggleGroupItem } from "../components/toggle-group"
import type { TableDensity } from "../hooks/use-table-density"

export function TableDensityControl({
  value,
  onChange,
}: {
  value: TableDensity | undefined
  onChange: (value: TableDensity | undefined) => void
}) {
  const { t } = useTranslation()
  const options = [
    ["workspace", t("financeReview.workspaceDensity", { defaultValue: "Use workspace" })],
    ["comfortable", t("financeReview.comfortable", { defaultValue: "Comfortable" })],
    ["compact", t("financeReview.compact", { defaultValue: "Compact" })],
  ] as const

  return (
    <ToggleGroup
      value={[value ?? "workspace"]}
      onValueChange={(values) => {
        const next = values[0]
        if (next === "workspace") onChange(undefined)
        if (next === "comfortable" || next === "compact") onChange(next)
      }}
      variant="default"
      size="sm"
      spacing={1}
      className="max-w-full flex-wrap rounded-lg border border-input bg-muted/40 p-0.5"
      aria-label={t("financeReview.density", { defaultValue: "Row density" })}
      data-testid="table-density"
    >
      {options.map(([id, label]) => (
        <ToggleGroupItem
          key={id}
          value={id}
          className="h-auto min-h-7 max-w-full whitespace-normal py-1 [overflow-wrap:anywhere] aria-pressed:bg-background aria-pressed:shadow-sm pointer-coarse:min-h-11"
        >
          {label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}
