"use client"

import { useId, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import type { ChartRecord, ChartRecordGroups } from "../../lib/stored-dashboard-drill-target"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/select"
import { Button } from "../../components/button"

const PAGE_SIZE = 25

/** Same records as the bars and segments. Keyboard users can choose a group without touching a chart. */
export function ChartSourceRecords({
  source,
  selected,
  onSelect,
}: {
  source: ChartRecordGroups
  selected: string | null
  onSelect: (name: string | null) => void
}) {
  const { t } = useTranslation()
  const id = useId()
  const categories = [...source.byCategory.keys()]
  const records = selected === null ? undefined : source.byCategory.get(selected)
  return (
    <div className="mt-2 min-w-0 text-sm">
      {source.shopSales && (
        <p className="mb-2 text-xs text-muted-foreground" role="status">
          {source.shopSales.totalRwf != null && t("reports.placement.total", {
            total: source.shopSales.totalRwf.toLocaleString(),
          })}
          {source.shopSales.visibleGroups < categories.length && " " + t("reports.placement.groups", {
            visible: source.shopSales.visibleGroups, total: categories.length,
          })}
        </p>
      )}
      <div className="flex min-w-0 items-center gap-2">
        <label className="shrink-0 text-muted-foreground" htmlFor={id}>
          {t("reports.chartRecords.title")}
        </label>
        <Select
          value={records ? `group:${selected}` : "none"}
          onValueChange={(value) =>
            onSelect(value === "none" ? null : value.slice("group:".length))
          }
        >
          <SelectTrigger id={id} className="flex-1">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">{t("reports.chartRecords.choose")}</SelectItem>
            {categories.map((name) => (
              <SelectItem key={name} value={`group:${name}`}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {records && <RecordList key={selected} records={records} />}
    </div>
  )
}

function RecordList({ records }: { records: readonly ChartRecord[] }) {
  const { t } = useTranslation()
  const [offset, setOffset] = useState(0)
  const start = offset < records.length ? offset : 0
  return (
    <>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span role="status">
          {t("reports.chartRecords.range", {
            first: start + 1,
            last: Math.min(start + PAGE_SIZE, records.length),
            total: records.length,
          })}
        </span>
        {records.length > PAGE_SIZE && (
          <div className="flex gap-1">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!start}
              onClick={() => setOffset(start - PAGE_SIZE)}
            >
              {t("common.previous")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={start + PAGE_SIZE >= records.length}
              onClick={() => setOffset(start + PAGE_SIZE)}
            >
              {t("common.next")}
            </Button>
          </div>
        )}
      </div>
      <ul className="mt-1 max-h-56 divide-y overflow-auto">
        {records.slice(start, start + PAGE_SIZE).map(({ id, label, href }) => (
          <li key={id}>
            <a
              className="block break-words py-2 text-primary underline-offset-4 hover:underline"
              href={href}
            >
              {label}
              {label !== `#${id}` && (
                <span className="ml-1 text-xs text-muted-foreground">#{id}</span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </>
  )
}
