"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { sourceReviewHistoryHref } from "@lumiere/query-hooks/hooks/source-review-navigation"
import { reviewLabels } from "../lib/changeset-review/labels"
import { apiFetch } from "../lib/api-fetch"
import { moduleBackfillReadScope } from "../lib/module-backfill-navigation"
import { insightLabels } from "../lib/changeset-insights/labels"
import {
  coverageUrl,
  evidenceLinks,
  exactAmount,
  readCoverage,
  readObservations,
  type Coverage,
  type Period,
  type Scope,
} from "../lib/changeset-insights/model"

type Surface = "sales" | "accounting" | "reports" | "inventory" | "overview"
type Props = Scope & { surface: Surface | "harness" }
const pageSize = 5
const button = "rounded-md border bg-background px-2 py-1 text-sm disabled:opacity-50"
const link = "underline underline-offset-4"

function Verified({ data, companyId }: { data: Coverage; companyId: number }) {
  const { i18n } = useTranslation()
  const label = insightLabels(i18n.language)
  const [offset, setOffset] = useState(0)
  const locale = formattingLocale(i18n.language)
  const number = (value: string) => exactAmount(value, locale)
  const last = Math.min(offset + pageSize, data.details.length)
  return (
    <>
      <p className="text-muted-foreground">{label("scope")}</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {data.totals.map(({ currency, amount, from, through, lines, journals }) => (
          <li key={currency} className="space-y-1 rounded-(--panel-radius) bg-muted/50 px-(--panel-padding) py-(--item-padding) tabular-nums">
            <div className="text-xl font-semibold">
              {currency} {number(amount)}
            </div>
            <div>
              {from}
              {through !== from && ` – ${through}`}
            </div>
            <div className="text-muted-foreground">
              {label("lines")} {lines} · {label("entries")} {journals}
            </div>
          </li>
        ))}
      </ul>
      {data.asOf && (
        <p className="text-xs text-muted-foreground">
          {label("asOf")}{" "}
          <time dateTime={data.asOf}>{new Date(data.asOf).toLocaleString(locale)}</time>
        </p>
      )}
      {data.details.length > 0 && (
        <ul className="divide-y">
          {data.details.slice(offset, last).map((line) => {
            const urls = evidenceLinks(companyId, line)
            return (
              <li
                key={line.recordId}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0 break-words">
                  <div className="font-medium">
                    {line.product} · {line.sku} · {line.shop}
                  </div>
                  <div className="text-muted-foreground tabular-nums">
                    {line.day} · {number(line.quantity)} {line.unit} × {number(line.unitPrice)} ·{" "}
                    {line.currency} {number(line.amount)}
                  </div>
                </div>
                <div className="flex flex-wrap gap-3">
                  <a className={link} href={urls.record}>
                    {label("record")} #{line.recordId}
                  </a>
                  <a className={link} href={urls.journal}>
                    {label("journal")} #{line.journalId}
                  </a>
                  {urls.source && (
                    <a className={link} href={urls.source}>
                      {label("source")} #{line.itemId}
                    </a>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {data.details.length > pageSize && (
        <div className="flex items-center gap-2">
          <button
            className={button}
            type="button"
            disabled={!offset}
            onClick={() => setOffset(offset - pageSize)}
          >
            {label("previous")}
          </button>
          {offset + 1}–{last} / {data.details.length}
          <button
            className={button}
            type="button"
            disabled={last === data.details.length}
            onClick={() => setOffset(last)}
          >
            {label("next")}
          </button>
        </div>
      )}
    </>
  )
}

function Observations({ scope, period }: { scope: Scope; period: Period }) {
  const { i18n } = useTranslation()
  const label = insightLabels(i18n.language)
  const review = reviewLabels(i18n.language)
  const [offset, setOffset] = useState(0)
  const result = useQuery({
    queryKey: ["changeset-observations", scope, period],
    queryFn: async ({ signal }) => {
      const response = await apiFetch(
        coverageUrl(scope, period).replace("changeset-insights", "changeset-observations"),
        { signal, cache: "no-store" },
      )
      if ([401, 403, 404].includes(response.status)) return null
      if (!response.ok) throw new Error("Observation history unavailable")
      return readObservations(await response.json(), scope, period)
    },
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })
  if (result.isFetching || result.isPending || result.data === null) return null
  const data = result.data
  if (result.isError || !data || data.status !== "verified")
    return (
      <p role="status">
        {label("observations")} ·{" "}
        {label(data?.status === "empty" ? "noObservations" : "incomplete")}
      </p>
    )
  const number = (s: string) => exactAmount(s, formattingLocale(i18n.language))
  const start = offset >= data.details.length ? 0 : offset
  const end = Math.min(start + pageSize, data.details.length)
  return (
    <section className="space-y-2 border-t pt-3">
      <h3 className="font-semibold">{label("observations")}</h3>
      <p>{review("observationOnly")}</p>
      <ul className="grid gap-2 sm:grid-cols-2">
        {data.totals.map(({ adapter, currency, amount }) => (
          <li className="rounded-(--panel-radius) bg-muted/50 px-(--panel-padding) py-(--item-padding)" key={adapter + currency}>
            {review(adapter)} ·{" "}
            <strong>
              {currency} {number(amount)}
            </strong>
          </li>
        ))}
        {data.counts > 0 && (
          <li className="rounded-(--panel-radius) bg-muted/50 px-(--panel-padding) py-(--item-padding)">
            {review("physical_count")} · <strong>{data.counts}</strong>
          </li>
        )}
      </ul>
      {data.partial > 0 && (
        <p>
          {label("partial")} · {data.partial}
        </p>
      )}
      {data.overlaps > 0 && (
        <p>
          {label("overlap")} · {data.overlaps}
        </p>
      )}
      <ul className="divide-y">
        {data.details.slice(start, end).map((row) => (
          <li key={row.id} className="space-y-1 break-words py-2">
            <div className="font-medium">
              {[review(row.adapter), row.product, row.shop, row.customer, row.location]
                .filter(Boolean)
                .join(" · ")}
            </div>
            <p>
              {row.start} · {review("endExclusive")} {row.endExclusive}
            </p>
            <p>
              {[
                row.quantity && row.unit && number(row.quantity) + " " + row.unit,
                row.unitPrice && "× " + number(row.unitPrice),
                row.pieces && number(row.pieces) + " " + review("pieces"),
                row.kilograms && number(row.kilograms) + " kg",
                row.amount && row.currency + " " + number(row.amount),
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            <span>{label(row.coverage)}</span>
            {" · "}
            <a
              className={link}
              href={sourceReviewHistoryHref(String(scope.companyId), {
                batchId: row.batchId,
                itemId: row.itemId,
                revision: row.revision,
              })}
            >
              {label("source")} #{row.itemId}
            </a>
          </li>
        ))}
      </ul>
      {data.details.length > pageSize && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={button}
            disabled={start === 0}
            onClick={() => setOffset(start - pageSize)}
          >
            {label("previous")}
          </button>
          {start + 1}–{end} / {data.details.length}
          <button
            type="button"
            className={button}
            disabled={end === data.details.length}
            onClick={() => setOffset(end)}
          >
            {label("next")}
          </button>
        </div>
      )}
    </section>
  )
}

export function ChangesetInsights({ surface, ...scope }: Props) {
  const { i18n } = useTranslation()
  const label = insightLabels(i18n.language)
  const [period, setPeriod] = useState<Period>({ from: "", through: "" })
  const [draft, setDraft] = useState(period)
  const [refresh, setRefresh] = useState(0)
  const result = useQuery({
    queryKey: ["changeset-insights", scope, period],
    queryFn: async ({ signal }) => {
      const response = await apiFetch(coverageUrl(scope, period), { signal, cache: "no-store" })
      if ([401, 403, 404].includes(response.status)) return "denied" as const
      if (!response.ok) throw new Error("Coverage unavailable")
      return readCoverage(await response.json(), scope, period)
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  })
  const loading = result.isFetching || result.isPending
  const data = result.isError || loading ? undefined : result.data
  const status = loading
    ? "loading"
    : !data
      ? "unavailable"
      : data === "denied"
        ? "denied"
        : data.status
  return (
    <section className="space-y-3 text-sm" aria-busy={loading} data-coverage={surface}>
      <div className="flex flex-wrap items-end gap-2">
        {(["from", "through"] as const).map((key) => (
          <label key={key} className="grid gap-1">
            {label(key)}
            <input
              type="date"
              className={button}
              value={draft[key]}
              min={key === "through" ? draft.from : undefined}
              max={key === "from" ? draft.through : undefined}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
            />
          </label>
        ))}
        <button
          type="button"
          className={button}
          disabled={loading || Boolean(draft.from && draft.through && draft.from > draft.through)}
          onClick={() => setPeriod(draft)}
        >
          {label("apply")}
        </button>
        <button
          type="button"
          className={button}
          disabled={loading}
          onClick={() => {
            void result.refetch()
            setRefresh((n) => n + 1)
          }}
        >
          {label("refresh")}
        </button>
      </div>
      {status !== "verified" && <p role="status">{label(status)}</p>}
      {data && data !== "denied" && data.status === "verified" && (
        <Verified data={data} companyId={scope.companyId} />
      )}
      {!scope.taskId && surface !== "harness" && data && data !== "denied" && (
        <Observations
          key={JSON.stringify([scope, period, refresh])}
          scope={scope}
          period={period}
        />
      )}
    </section>
  )
}

// Keep this optional read independent of personal dashboards and their saved layouts.
export function PageChangesetInsights({
  organizationId,
  surface,
}: {
  organizationId: number
  surface: Surface
}) {
  const session = useErpSession()
  const { permissionsReady, checkPermission } = useRBAC()
  const { i18n } = useTranslation()
  const label = insightLabels(i18n.language)
  const [open, setOpen] = useState(false)
  const canRead =
    permissionsReady === true &&
    [
      "sales",
      "accounting",
      ...(surface === "overview" ? [] : [surface]),
    ].every((name) => checkPermission(`module:${name}`, "read").allowed)
  const scope = moduleBackfillReadScope(session, organizationId, canRead)
  if (!scope) return null
  return (
    <details
      className="mb-3 max-h-[45vh] shrink-0 overflow-y-auto rounded-(--panel-radius) border border-border bg-card px-3.5 py-2 open:pb-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-2 text-sm font-medium">
        {label(surface === "accounting" ? "ledger" : surface === "sales" ? "title" : "history")}
      </summary>
      {open && (
        <ChangesetInsights
          key={JSON.stringify(scope)}
          {...scope}
          organizationId={organizationId}
          surface={surface}
        />
      )}
    </details>
  )
}
