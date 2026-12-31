"use client"

import { useEffect, useState, type ReactNode } from "react"
import { useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"

/** Advance long-lived workspaces when UTC dates change, including after a suspended tab wakes. */
export function useOperationalDay() {
  const today = () => new Date().toISOString().slice(0, 10)
  const [day, setDay] = useState(today)
  useEffect(() => {
    const update = () => setDay(today())
    const timer = window.setInterval(update, 60_000)
    document.addEventListener("visibilitychange", update)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", update)
    }
  }, [])
  return day
}

interface FollowupGroup<Row> {
  id: string
  label: string
  rows: readonly Row[]
}

export function OperationalFollowups<Row extends { id: string }>({
  title,
  groups,
  renderRow,
  note,
  summary,
}: {
  title: string
  groups: readonly FollowupGroup<Row>[]
  renderRow: (row: Row) => ReactNode
  note?: ReactNode
  summary?: (rows: readonly Row[]) => ReactNode
}) {
  const { t } = useTranslation()
  const [selected, setSelected] = useState<string>()
  const active =
    groups.find((group) => group.id === selected) ?? groups.find((group) => group.rows.length) ?? groups[0]
  const pager = usePagedRows(active?.rows ?? [], active?.id, 5)
  return (
    <section aria-label={title} className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding) text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        <div className="flex min-w-0 max-w-full flex-wrap gap-1">
          {groups.map((group) => (
            <Button
              key={group.id}
              type="button"
              size="sm"
              variant={group === active ? "secondary" : "ghost"}
              className="h-auto min-h-8 max-w-full py-1 text-left whitespace-normal"
              aria-pressed={group === active}
              onClick={() => setSelected(group.id)}
            >
              {group.label} <span className="tabular-nums">{group.rows.length}</span>
            </Button>
          ))}
        </div>
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {pager.total === 0 ? (
        <p role="status" className="text-muted-foreground">
          {t("operationalWorkspaces.p3.empty", {
            defaultValue: "No verified matches in the loaded records.",
          })}
        </p>
      ) : (
        <>
          {active && summary?.(active.rows)}
          <ul className="divide-y">
            {pager.pageRows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5">
                {renderRow(row)}
              </li>
            ))}
          </ul>
          <div className="overflow-x-auto">
            <TablePager {...pager} />
          </div>
        </>
      )}
    </section>
  )
}
