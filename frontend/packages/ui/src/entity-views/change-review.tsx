"use client"

import { useState, type ReactNode } from "react"
import { Search } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { Badge } from "../components/badge"
import { Button } from "../components/button"
import { Input } from "../components/input"
import { HistoryFieldDiff, type HistoryDiffValue } from "./history-field-diff"

/** Only pass visible, changed fields. Undefined means absent, null means present with no value. */
export interface ChangeReviewField {
  id: string
  label: string
  before: string | null | undefined
  after: string | null | undefined
  action?: ReactNode
}

interface Props {
  fields: readonly ChangeReviewField[]
  beforeLabel?: string
  afterLabel?: string
  valueTestIdPrefix?: string
}

const variants = { added: "success", changed: "secondary", removed: "destructive" } as const
type Kind = keyof typeof variants

function kind({ before, after }: ChangeReviewField): Kind {
  if (before == null) return "added"
  return after == null ? "removed" : "changed"
}

function captured(value: ChangeReviewField["before"]): HistoryDiffValue {
  return value === undefined ? { kind: "absent" } : { kind: "value", value }
}

function useChangeLabels() {
  const { t } = useTranslation()
  return {
    all: t("common.all"),
    added: t("recordChanges.valueAdded"),
    changed: t("recordChanges.valueChanged"),
    removed: t("recordChanges.valueRemoved"),
  }
}

function ReviewRows({ fields, ...labels }: Props) {
  const names = useChangeLabels()
  return (
    <HistoryFieldDiff
      {...labels}
      fields={fields.map(field => {
        const change = kind(field)
        return {
          ...field,
          before: captured(field.before),
          after: captured(field.after),
          status: <Badge variant={variants[change]}>{names[change]}</Badge>,
        }
      })}
    />
  )
}

function FilterableReview({ fields, ...labels }: Props) {
  const { t } = useTranslation()
  const [filter, setFilter] = useState<Kind | "all">("all")
  const [search, setSearch] = useState("")
  const query = search.trim().toLowerCase()
  const counts = { all: fields.length, added: 0, changed: 0, removed: 0 }
  for (const field of fields) counts[kind(field)]++
  const visible = fields.filter(field =>
    (filter === "all" || kind(field) === filter) &&
    (!query || [field.label, field.before, field.after].some(text => text?.toLowerCase().includes(query)))
  )
  const names = useChangeLabels()
  return (
    <div className="@container/review min-w-0 space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t("recordChanges.title")}
          className="flex min-w-0 flex-wrap gap-1 @max-[20rem]/review:grid @max-[20rem]/review:w-full @max-[20rem]/review:grid-cols-2">
          {(["all", "added", "changed", "removed"] as const).map(key =>
            (counts[key] > 0 || filter === key) && (
              <Button key={key} type="button" size="sm" aria-pressed={filter === key}
                className="h-auto min-h-(--control-height-sm) min-w-0 whitespace-normal wrap-anywhere"
                variant={filter === key ? "default" : "ghost"} onClick={() => setFilter(key)}>
                {names[key]} <span className="tabular-nums">{counts[key]}</span>
              </Button>
            )
          )}
        </div>
        <div className="relative min-w-0 flex-[1_1_11rem]">
          <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="w-full ps-8" aria-label={t("recordChanges.search")}
            placeholder={t("recordChanges.search")} value={search} onChange={event => setSearch(event.target.value)} />
        </div>
      </div>
      {(filter !== "all" || search) && (
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
          <span role="status">{t("recordChanges.showing", { shown: visible.length, total: fields.length })}</span>
          <Button type="button" size="sm" variant="link" onClick={() => { setSearch(""); setFilter("all") }}>
            {t("common.entityView.noResults.clear")}
          </Button>
        </div>
      )}
      <ReviewRows {...labels} fields={visible} />
    </div>
  )
}

/** Keep short comparisons inline and scope filters to one revision pair or history event. */
export function ChangeReview(props: Props) {
  return props.fields.length >= 4 ? <FilterableReview {...props} /> : <ReviewRows {...props} />
}
