"use client"

import { useRef, useState, type FormEvent } from "react"
import { Ship } from "lucide-react"
import { useTranslation } from "@lumiere/i18n"
import { useErpSession } from "@lumiere/erp-session"
import { paymentMinorUnitsText } from "@lumiere/erp-shared/payment-allocation-projection"
import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { inventoryQuantity } from "@lumiere/erp-shared/replenishment-stock"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useCurrencyFormat } from "../lib/currency-context"
import { kpiDate } from "../lib/kpi-tiles"
import {
  bookingKey,
  checkImport,
  checkShipmentPlan,
  remainingShipmentQuantity,
  type ShipmentAllocation,
  importWatchKey,
  type ImportCursor,
  type ImportResult,
  type ImportScope,
  type CurrencyRule,
  type ArrivalRule,
} from "../lib/purchase-import-watch"
import { Button } from "./button"
import { Input } from "./input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./select"
import { ValidatedForm } from "./validated-form"

type Props = { scope: Omit<ImportScope, "orderId">; order: RowValueMap; lines: readonly RowValueMap[] }
type OpenLine = { id: bigint; quantity: number; promisedAt?: number; product: string }
type Accepted = Exclude<ImportResult, { kind: "ignored" }>

export function PurchaseImportChecks({ scope, order, lines }: Props) {
  const { codeFor, defaultCode } = useCurrencyFormat()
  const { identity } = useErpSession()
  const { organizationId, companyId } = scope
  const orderId = parseStrictU64(order.id)
  const inScope = (row: RowValueMap) =>
    parseStrictU64(getRowField(row, "organizationId")) === organizationId &&
    parseStrictU64(getRowField(row, "companyId")) === companyId
  if (!orderId || !inScope(order) || organizationId <= 0n || companyId <= 0n) return null
  const base = codeFor(getRowField(order, "currencyId"))
  const pair = base && defaultCode && base !== defaultCode ? { base, quote: defaultCode } : undefined
  const rate = getRowField(order, "currencyRate")
  const baseline = inventoryQuantity(rate)
  const openLines = lines.flatMap((line): OpenLine[] => {
    const id = parseStrictU64(line.id)
    if (!id || !inScope(line) || parseStrictU64(getRowField(line, "orderId")) !== orderId) return []
    const ordered = inventoryQuantity(getRowField(line, "productQty"))
    const received = inventoryQuantity(getRowField(line, "qtyReceived"))
    if (ordered == null || received == null || received < 0 || ordered <= received) return []
    const planned = getRowField(line, "datePlanned") ?? getRowField(order, "datePlanned")
    return [
      {
        id,
        quantity: ordered - received,
        promisedAt: kpiDate(planned)?.getTime(),
        product: String(line.name ?? getRowField(line, "productId") ?? id),
      },
    ]
  })
  if (!pair && !openLines.length) return null
  return (
    <ManualChecks
      key={JSON.stringify([
        identity,
        String(organizationId),
        String(companyId),
        String(orderId),
        pair,
        baseline,
        openLines.map((line) => [String(line.id), line.quantity, line.promisedAt]),
      ])}
      scope={{ ...scope, orderId }}
      pair={pair}
      lines={openLines}
      baseline={baseline && baseline > 0 ? String(rate) : ""}
    />
  )
}

function ManualChecks({
  scope,
  pair,
  lines,
  baseline,
}: {
  scope: ImportScope
  pair?: { base: string; quote: string }
  lines: OpenLine[]
  baseline: string
}) {
  const { t } = useTranslation()
  const { locale } = useCurrencyFormat()
  const [mode, setMode] = useState<"shipment" | "fx">(pair ? "fx" : "shipment")
  const [lineId, setLineId] = useState(String(lines[0]?.id))
  const line = lines.find((entry) => String(entry.id) === lineId)
  const [arrived, setArrived] = useState(false)
  const [direction, setDirection] = useState<CurrencyRule["direction"]>("up")
  const [result, setResult] = useState<ImportResult>()
  const [recent, setRecent] = useState<Accepted[]>([])
  const [allocations, setAllocations] = useState<readonly ShipmentAllocation[]>([])
  const assigned = allocations.filter((entry) => entry.event.lineId === line?.id)
  const unassigned = line ? remainingShipmentQuantity(line.quantity, assigned) : null
  const cursors = useRef(new Map<string, ImportCursor>())
  const quoteDigits = pair
    ? (new Intl.NumberFormat(locale, { style: "currency", currency: pair.quote }).resolvedOptions()
        .maximumFractionDigits ?? 2)
    : 2
  const utc = (ms: number) => new Date(ms).toISOString().slice(0, 16)

  function evaluate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    const value = (name: string) => String(values.get(name) ?? "").trim()
    const time = (name: string) => Date.parse(value(name) + "Z")
    const observedAt = Date.now()
    const publishedAt = time("published")
    const target = { ...scope, source: value("source"), maxAgeHours: Number(value("age")) }
    const observation = { ...target, publishedAt, observedAt, eventId: `manual:${publishedAt}` }
    let check: ImportResult
    if (mode === "fx" && pair) {
      const rule: CurrencyRule = {
        ...target,
        ...pair,
        kind: "fx",
        direction,
        baseline: value("baseline"),
        thresholdPercent: value("threshold"),
        commitment: value("amount"),
        quoteDigits,
        cooldownHours: Number(value("cooldown")),
      }
      check = checkImport(
        rule,
        { ...observation, ...pair, kind: "fx", rate: value("rate") },
        observedAt,
        cursors.current.get(importWatchKey(rule)),
      )
    } else if (line && mode === "shipment") {
      const cargo = { lineId: line.id, shipment: value("shipment") }
      const rule: ArrivalRule = {
        ...target,
        ...cargo,
        kind: "shipment",
        openQuantity: line.quantity,
        promisedAt: time("promised"),
        thresholdHours: Number(value("threshold")),
        customsHours: Number(value("customs")),
        inlandHours: Number(value("inland")),
        coveredUntil: value("cover") ? time("cover") : undefined,
      }
      const plan = checkShipmentPlan(
        allocations,
        rule,
        {
          ...observation,
          ...cargo,
          kind: "shipment",
          sourceType: "manual",
          milestone: arrived ? "port_arrival" : "port_eta",
          quantity: Number(value("quantity")),
          portTime: time("eta"),
          vessel: value("vessel") || undefined,
        },
        observedAt,
      )
      check = plan.result
      setAllocations(plan.allocations)
    } else return
    setResult(check)
    if (check.kind !== "ignored") {
      if (check.kind === "fx") cursors.current.set(check.cursor.key, check.cursor)
      setRecent((entries) => [check, ...entries].slice(0, 5))
    }
  }

  return (
    <details className="rounded-(--panel-radius) border border-border bg-card p-(--panel-padding)" data-testid="purchase-import-checks">
      <summary className="cursor-pointer text-sm font-medium">
        <Ship aria-hidden="true" className="mx-2 inline size-4" />
        {t("purchasing.checks.title")}
      </summary>
      <p className="my-3 text-xs text-muted-foreground">{t("purchasing.checks.note")}</p>
      <div className="mb-3 flex flex-wrap gap-2">
        {pair && (
          <Button
            size="sm"
            variant={mode === "fx" ? "secondary" : "ghost"}
            type="button"
            aria-pressed={mode === "fx"}
            onClick={() => {
              setMode("fx")
              setResult(undefined)
            }}
          >
            {t("purchasing.checks.fx")} · {pair.base} → {pair.quote}
          </Button>
        )}
        {lines.length > 0 && (
          <Button
            size="sm"
            variant={mode === "shipment" ? "secondary" : "ghost"}
            type="button"
            aria-pressed={mode === "shipment"}
            onClick={() => {
              setMode("shipment")
              setResult(undefined)
            }}
          >
            {t("purchasing.checks.shipment")}
          </Button>
        )}
      </div>
      {mode === "shipment" && line && assigned.length > 0 && (
        <section
          className="mb-(--section-gap) rounded-(--panel-radius) bg-muted/30 p-(--panel-padding) text-xs"
          aria-label={t("purchasing.checks.allocations")}
        >
          <div className="flex flex-wrap justify-between gap-2 font-medium">
            <span>
              {t("purchasing.checks.allocations")} · #{lineId}
            </span>
            <span>
              {t("purchasing.checks.remaining")} ·{" "}
              {unassigned?.toLocaleString(locale, { maximumFractionDigits: 6 })}
            </span>
          </div>
          <ul className="mt-1 max-h-52 divide-y overflow-auto">
            {assigned.map((entry) => (
              <li
                key={bookingKey(entry.event)}
                className="flex flex-wrap items-center justify-between gap-2 py-2"
              >
                <div className="min-w-0 space-y-1 break-words">
                  <p>
                    {entry.event.shipment} × {entry.event.quantity} · {entry.event.source}
                    {entry.event.vessel ? " · " + entry.event.vessel : ""}
                  </p>
                  <p className="text-muted-foreground">
                    {entry.cursor.originalPortTime &&
                      entry.cursor.originalPortTime !== entry.event.portTime && (
                        <>
                          {t("purchasing.checks.initialPort")} {utc(entry.cursor.originalPortTime)} UTC ·{" "}
                        </>
                      )}
                    {t(entry.cursor.actualArrival ? "purchasing.checks.actual" : "purchasing.checks.eta")}{" "}
                    {utc(entry.event.portTime)} UTC
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label={t("purchasing.checks.removeSplit") + " · " + entry.event.shipment}
                  onClick={() => {
                    setAllocations((rows) => rows.filter((row) => row !== entry))
                    setResult(undefined)
                    setRecent((rows) =>
                      rows.filter(
                        (row) => row.kind !== "shipment" || bookingKey(row.event) !== bookingKey(entry.event),
                      ),
                    )
                  }}
                >
                  {t("purchasing.checks.removeSplit")}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}
      <ValidatedForm
        key={mode + lineId}
        onSubmit={evaluate}
        onChange={() => setResult(undefined)}
        className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-3 [&_label]:grid [&_label]:min-w-0 [&_label]:gap-1 [&_label]:grid-cols-1"
      >
        <label>
          {t("purchasing.checks.source")}
          <Input name="source" maxLength={120} required />
        </label>
        <label>
          {t("purchasing.checks.published")}
          <Input name="published" type="datetime-local" required />
        </label>
        <label>
          {t("purchasing.checks.age")}
          <Input name="age" type="number" defaultValue="24" min="1" max="8760" required />
        </label>
        {mode === "fx" && pair ? (
          <>
            <label>
              {t("purchasing.checks.baseline")} · {pair.quote}/{pair.base}
              <Input name="baseline" inputMode="decimal" maxLength={32} defaultValue={baseline} required />
            </label>
            <label>
              {t("purchasing.checks.rate")} · {pair.quote}/{pair.base}
              <Input name="rate" inputMode="decimal" maxLength={32} required />
            </label>
            <label>
              {t("purchasing.checks.amount")} · {pair.base}
              <Input name="amount" inputMode="decimal" maxLength={32} required />
            </label>
            <label>
              {t("purchasing.checks.direction")}
              <Select
                value={direction}
                onValueChange={(next) => {
                  if (next === "up" || next === "down" || next === "either") {
                    setDirection(next)
                    setResult(undefined)
                  }
                }}
              >
                <SelectTrigger aria-label={t("purchasing.checks.direction")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="up">{t("purchasing.checks.up")}</SelectItem>
                  <SelectItem value="down">{t("purchasing.checks.down")}</SelectItem>
                  <SelectItem value="either">{t("purchasing.checks.either")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label>
              {t("purchasing.checks.threshold")} (%)
              <Input name="threshold" type="number" defaultValue="2" step="0.01" min="0.01" required />
            </label>
            <label>
              {t("purchasing.checks.cooldownHours")}
              <Input name="cooldown" type="number" defaultValue="0" min="0" max="8760" required />
            </label>
          </>
        ) : line ? (
          <>
            <label>
              {t("purchasing.checks.line")}
              <Select
                value={lineId}
                onValueChange={(id) => {
                  setLineId(id)
                  setResult(undefined)
                }}
              >
                <SelectTrigger aria-label={t("purchasing.checks.line")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {lines.map((entry) => (
                    <SelectItem key={String(entry.id)} value={String(entry.id)}>
                      #{String(entry.id)} · {entry.product}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <label>
              {t("purchasing.checks.booking")}
              <Input name="shipment" maxLength={120} required />
            </label>
            <label>
              {t("purchasing.checks.vessel")}
              <Input name="vessel" maxLength={120} />
            </label>
            <label>
              {t("purchasing.checks.quantity")}
              <Input
                key={lineId}
                name="quantity"
                type="number"
                min="0"
                step="any"
                max={line.quantity}
                defaultValue={line.quantity}
                required
              />
            </label>
            <label>
              {t("purchasing.checks.promised")}
              <Input
                key={lineId}
                name="promised"
                type="datetime-local"
                defaultValue={line.promisedAt ? utc(line.promisedAt) : ""}
                required
              />
            </label>
            <label>
              {t("purchasing.checks.milestone")}
              <Select
                value={arrived ? "actual" : "estimated"}
                onValueChange={(next) => {
                  setArrived(next === "actual")
                  setResult(undefined)
                }}
              >
                <SelectTrigger aria-label={t("purchasing.checks.milestone")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="estimated">{t("purchasing.checks.eta")}</SelectItem>
                  <SelectItem value="actual">{t("purchasing.checks.actual")}</SelectItem>
                </SelectContent>
              </Select>
            </label>
            <label>
              {t("purchasing.checks.time")}
              <Input key={String(arrived)} name="eta" type="datetime-local" required />
            </label>
            <label>
              {t("purchasing.checks.customs")}
              <Input name="customs" type="number" min="0" max="8760" required />
            </label>
            <label>
              {t("purchasing.checks.inland")}
              <Input name="inland" type="number" min="0" max="8760" required />
            </label>
            <label>
              {t("purchasing.checks.threshold")} (h)
              <Input name="threshold" type="number" min="1" max="8760" defaultValue="48" required />
            </label>
            <label>
              {t("purchasing.checks.cover")}
              <Input name="cover" type="datetime-local" />
            </label>
          </>
        ) : null}
        <Button className="w-fit self-end" type="submit">
          {t("purchasing.checks.evaluate")}
        </Button>
      </ValidatedForm>
      {result && (
        <div role="status" className="mt-4 space-y-1 rounded-(--panel-radius) bg-muted px-(--panel-padding) py-(--item-padding) text-sm tabular-nums">
          {result.kind === "ignored" ? (
            t(`purchasing.checks.${result.reason}`)
          ) : (
            <>
              <p className="font-medium">{t(`purchasing.checks.${result.incident}`)}</p>
              {result.kind === "fx" ? (
                <p>
                  {t("purchasing.checks.impact")} · {paymentMinorUnitsText(result.changeBps, 2, locale)}% ·{" "}
                  {paymentMinorUnitsText(result.impactMinor, quoteDigits, locale)} {result.event.quote}
                </p>
              ) : (
                <>
                  <p>
                    {t("purchasing.checks.ready")} · {utc(result.readyAt)} UTC ·{" "}
                    {t("purchasing.checks.delay")} {result.delayHours.toFixed(1)} h
                  </p>
                  {result.shortage && (
                    <p>
                      {t("purchasing.checks.shortage")} · {t(`purchasing.checks.${result.shortage}`)}
                    </p>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
      {recent.length > 0 && (
        <ol className="mt-3 divide-y divide-border text-xs text-muted-foreground">
          {recent.map((entry) => (
            <li className="break-words py-2" key={JSON.stringify([entry.cursor.key, entry.event.eventId])}>
              {utc(entry.event.publishedAt)} UTC · {entry.event.source} ·{" "}
              {entry.kind === "fx"
                ? `${entry.event.rate} ${entry.event.quote}/${entry.event.base}`
                : `${entry.event.shipment} · #${entry.event.lineId} × ${entry.event.quantity} · ${entry.event.vessel ?? ""} · ${entry.event.milestone === "port_arrival" ? t("purchasing.checks.actual") : t("purchasing.checks.eta")} ${utc(entry.event.portTime)} UTC`}{" "}
              · {t(`purchasing.checks.${entry.incident}`)}
            </li>
          ))}
        </ol>
      )}
    </details>
  )
}
