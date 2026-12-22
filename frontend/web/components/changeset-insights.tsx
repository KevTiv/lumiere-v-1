"use client"

import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { useErpSession } from "@lumiere/erp-session"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { apiFetch } from "../lib/api-fetch"
import { moduleBackfillReadScope } from "../lib/module-backfill-navigation"
import { insightLabels } from "../lib/changeset-insights/labels"
import {
  coverageUrl,
  evidenceLinks,
  exactAmount,
  readCoverage,
  type Coverage,
  type Period,
  type Scope,
} from "../lib/changeset-insights/model"

type Surface = "sales" | "accounting" | "reports"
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
          <li key={currency} className="space-y-1 rounded-md bg-muted/50 p-3 tabular-nums">
            <div className="text-lg font-semibold">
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

export function ChangesetInsights({ surface, ...scope }: Props) {
  const { i18n } = useTranslation()
  const label = insightLabels(i18n.language)
  const [period, setPeriod] = useState<Period>({ from: "", through: "" })
  const [draft, setDraft] = useState(period)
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
          onClick={() => void result.refetch()}
        >
          {label("refresh")}
        </button>
      </div>
      {status !== "verified" && <p role="status">{label(status)}</p>}
      {data && data !== "denied" && data.status === "verified" && (
        <Verified data={data} companyId={scope.companyId} />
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
    ["sales", "accounting", surface].every(
      (name) => checkPermission(`module:${name}`, "read").allowed,
    )
  const scope = moduleBackfillReadScope(session, organizationId, canRead)
  if (!scope) return null
  return (
    <details
      className="max-h-[45vh] shrink-0 overflow-y-auto border-b px-4 open:pb-3"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="cursor-pointer py-2 text-sm font-medium">
        {label(surface === "accounting" ? "ledger" : "title")}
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
