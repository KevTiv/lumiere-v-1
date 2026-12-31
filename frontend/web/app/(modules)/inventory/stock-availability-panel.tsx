"use client"

import { useId, useMemo, useState } from "react"
import { moduleTabHref, stockTransferRecordPageHref } from "@lumiere/erp-shared/record-links"
import {
  projectStockAvailability,
  type StockAvailability,
  type StockAvailabilityInput,
} from "@lumiere/erp-shared/stock-availability"
import { formattingLocale, useTranslation } from "@lumiere/i18n"
import { Button } from "@lumiere/ui/components/button"
import { DatePicker } from "@lumiere/ui/components/date-picker"
import { NumericInput } from "@lumiere/ui/components/numeric-input"
import { RecordPicker } from "@lumiere/ui/components/record-picker"
import { Skeleton } from "@lumiere/ui/components/skeleton"
import { TablePager, usePagedRows } from "@lumiere/ui/components/table-pager"
import { useRBAC } from "@lumiere/ui/lib/rbac-context"
import { workspaceStyles } from "@lumiere/ui/lib/workspace-styles"
import { ModuleDataNotice } from "@lumiere/ui/pages/module-data-notice"
import { useOperationalDay } from "../../../components/operational-followups"
import { NewTabLink } from "../../../components/new-tab-link"
import {
  planningLocations,
  planningProducts,
  planningVariants,
  resolveStockFocus,
  type StockFocus,
} from "./stock-availability-selection"
import { StockDraftSession } from "./stock-draft-session"
import { SupplyOptions } from "./supply-options"
import { stockMinimum } from "./supply-options-model"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope,
} from "./use-availability-source"

const grid = "grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,13rem),1fr))] gap-3"

interface StockAvailabilityProps {
  scope: AvailabilityScope
  focus?: StockFocus
  componentDemand?: { productId: string; locationId: string; uomId: string; required: number }
}

export function StockAvailabilityPanel({ scope, focus, componentDemand }: StockAvailabilityProps) {
  const { t } = useTranslation()
  const { checkPermission, permissionsReady } = useRBAC()
  const id = useId()
  const today = useOperationalDay()
  const pickerLabels = {
    searchPlaceholder: t("operationalWorkspaces.availability.search", { defaultValue: "Search…" }),
    emptyText: t("operationalWorkspaces.availability.noMatches", { defaultValue: "No matches" }),
  }
  const [selectedProduct, setProduct] = useState("")
  const [selectedLocation, setLocation] = useState("")
  const [selectedVariant, setVariant] = useState("")
  const [quantity, setQuantity] = useState<number | string>(componentDemand?.required ?? "")
  const [dueDate, setDueDate] = useState(today)
  const products = useAvailabilitySource("products", scope)
  const units = useAvailabilitySource("uoms", scope)
  const locations = useAvailabilitySource("stock-locations", scope)
  const warehouses = useAvailabilitySource("warehouses", scope)
  const quants = useAvailabilitySource("stock-quants", scope, !!focus || !!selectedProduct)
  const selection = focus ? resolveStockFocus(focus, quants.data?.rows ?? [], scope) : null
  const productId = selection?.productId ?? selectedProduct
  const locationId = selection?.locationId ?? selectedLocation
  const productOptions = useMemo(
    () => planningProducts(products.data?.rows ?? [], units.data?.rows ?? [], scope),
    [products.data, units.data, scope],
  )
  const locationOptions = useMemo(
    () => planningLocations(locations.data?.rows ?? [], warehouses.data?.rows ?? [], scope),
    [locations.data, warehouses.data, scope],
  )
  const product = productOptions.find((option) => option.value === productId)
  const location = locationOptions.find((option) => option.value === locationId)
  const moves = useAvailabilitySource("stock-moves", scope, !!product)
  const pickings = useAvailabilitySource("stock-pickings", scope, !!product)
  const needsLots = product?.tracking === "lot"
  const lotAccess = permissionsReady === true && checkPermission("stock_production_lot", "read").allowed
  const lots = useAvailabilitySource("stock-production-lots", scope, needsLots && lotAccess)
  const variants = useMemo(
    () => planningVariants(productId, quants.data?.rows ?? [], moves.data?.rows ?? [], scope),
    [productId, quants.data, moves.data, scope],
  )
  const hasVariants = variants.some((value) => value !== "base")
  const variant =
    focus?.kind === "stock" ? (selection?.variantId ?? "base") : hasVariants ? selectedVariant : "base"
  const variantReady = hasVariants ? variants.includes(variant) : variant === "base"
  const sources = [
    products,
    units,
    locations,
    warehouses,
    ...(focus || selectedProduct ? [quants] : []),
    ...(product ? [moves, pickings] : []),
    ...(needsLots && lotAccess ? [lots] : []),
  ]
  const state = needsLots && !lotAccess ? { status: "denied" as const } : availabilitySourceState(sources)
  const reset = () => {
    setQuantity("")
    setDueDate(today)
  }
  const invalidQuantity =
    quantity !== "" && (typeof quantity !== "number" || quantity <= 0 || !Number.isFinite(quantity))
  const invalidDate = !dueDate || dueDate < today
  // A changed quant must never redirect a manufacturing requirement to a different component or unit.
  const matchesComponent =
    !componentDemand ||
    (componentDemand.productId === productId &&
      componentDemand.locationId === locationId &&
      componentDemand.uomId === product?.uomId &&
      variant === "base")
  const eligible = state.status === "ready" && product && location && variantReady && matchesComponent
  const input: StockAvailabilityInput | null =
    eligible && !invalidQuantity && !invalidDate && quants.data && moves.data && pickings.data
      ? {
          ...scope,
          productId,
          locationId,
          today,
          dueDate,
          uomId: product.uomId,
          tracking: product.tracking,
          variantId: variant && variant !== "base" ? variant : undefined,
          quantity: typeof quantity === "number" ? quantity : 0,
          quants: quants.data.rows,
          moves: moves.data.rows,
          pickings: pickings.data.rows,
          lots: needsLots ? lots.data?.rows : undefined,
        }
      : null
  const result = input && projectStockAvailability(input)
  // Product-level rules cannot be applied to a single variant balance.
  const readMinimum =
    !!result &&
    !hasVariants &&
    permissionsReady === true &&
    checkPermission("replenishment_rule", "read").allowed
  const rules = useAvailabilitySource("replenishment-rules", scope, readMinimum)
  const minimum =
    input && readMinimum && rules.data && availabilitySourceState([rules]).status === "ready"
      ? stockMinimum(input, rules.data.rows)
      : null
  const unavailable =
    !matchesComponent ||
    !productOptions.length ||
    !locationOptions.length ||
    (focus && (!product || (focus.kind === "stock" && (!location || !variantReady))))
  const title = t("operationalWorkspaces.availability.title", { defaultValue: "Stock availability" })
  const refreshed = Math.min(...sources.map((source) => source.dataUpdatedAt))
  const inactive = state.status !== "ready"
  return (
    <StockDraftSession scope={scope} title={title} loading={state.status === "loading"}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className={workspaceStyles.sectionTitle}>{title}</h3>
        {!inactive && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => {
              sources.forEach((source) => {
                void source.refetch()
              })
              if (readMinimum) void rules.refetch()
            }}
          >
            {t("operationalWorkspaces.availability.refresh", { defaultValue: "Refresh" })}
          </Button>
        )}
      </div>
      {inactive ? (
        state.status === "loading" ? (
          <Skeleton className="h-16 w-full" aria-label={t("common.loading")} />
        ) : (
          <>
            <ModuleDataNotice state={state} />
            {!focus && (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setProduct("")
                  setLocation("")
                  setVariant("")
                  reset()
                }}
              >
                {t("operationalWorkspaces.availability.clear", { defaultValue: "Clear selection" })}
              </Button>
            )}
          </>
        )
      ) : unavailable ? (
        <p role="status">
          {t("operationalWorkspaces.availability.noSources", {
            defaultValue:
              "An active stock product with a verified unit and an eligible internal location are required.",
          })}
        </p>
      ) : (
        <>
          <div className={grid}>
            <div className="min-w-0 space-y-1">
              <label htmlFor={id + "-product"}>
                {t("operationalWorkspaces.availability.product", { defaultValue: "Product" })}
              </label>
              <RecordPicker
                {...pickerLabels}
                id={id + "-product"}
                options={productOptions}
                value={product?.value ?? ""}
                disabled={!!focus}
                onChange={(value) => {
                  setProduct(value)
                  setVariant("")
                  reset()
                }}
                placeholder={t("operationalWorkspaces.availability.chooseProduct", {
                  defaultValue: "Choose product",
                })}
              />
            </div>
            <div className="min-w-0 space-y-1">
              <label htmlFor={id + "-location"}>
                {t("operationalWorkspaces.availability.location", { defaultValue: "Location" })}
              </label>
              <RecordPicker
                {...pickerLabels}
                id={id + "-location"}
                options={locationOptions}
                value={location?.value ?? ""}
                disabled={focus?.kind === "stock"}
                onChange={setLocation}
                placeholder={t("operationalWorkspaces.availability.chooseLocation", {
                  defaultValue: "Choose location",
                })}
              />
            </div>
            {hasVariants && (
              <div className="min-w-0 space-y-1">
                <label htmlFor={id + "-variant"}>
                  {t("operationalWorkspaces.availability.variant", { defaultValue: "Variant" })}
                </label>
                <RecordPicker
                  {...pickerLabels}
                  id={id + "-variant"}
                  value={variantReady ? variant : ""}
                  onChange={(value) => {
                    setVariant(value)
                    reset()
                  }}
                  disabled={focus?.kind === "stock"}
                  options={variants.map((value) => ({
                    value,
                    label:
                      value === "base"
                        ? t("operationalWorkspaces.availability.base", { defaultValue: "Without variant" })
                        : "#" + value,
                  }))}
                  placeholder={t("operationalWorkspaces.availability.chooseVariant", {
                    defaultValue: "Choose variant",
                  })}
                />
              </div>
            )}
          </div>
          {eligible && (
            <>
              <div className={grid}>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={id + "-qty"}>
                    {t("operationalWorkspaces.availability.request", { defaultValue: "Additional demand" })} (
                    {product.unit})
                  </label>
                  <NumericInput
                    id={id + "-qty"}
                    kind="quantity"
                    placeholder="0"
                    value={quantity}
                    onValueChange={setQuantity}
                    aria-invalid={invalidQuantity}
                  />
                </div>
                <div className="min-w-0 space-y-1">
                  <label htmlFor={id + "-date"}>
                    {t("operationalWorkspaces.availability.due", { defaultValue: "Needed by (UTC)" })}
                  </label>
                  <DatePicker
                    id={id + "-date"}
                    timeZone="UTC"
                    min={today}
                    value={dueDate}
                    onChange={setDueDate}
                    aria-invalid={invalidDate}
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className={workspaceStyles.sectionDescription}>
                  {t("operationalWorkspaces.availability.asOf", {
                    defaultValue: "Read at {{time}} UTC · Scenario only",
                    time: new Date(refreshed).toISOString().slice(0, 16).replace("T", " "),
                  })}
                </p>
                <Button type="button" variant="ghost" size="sm" onClick={reset}>
                  {t("operationalWorkspaces.availability.reset", { defaultValue: "Reset" })}
                </Button>
              </div>
              {invalidQuantity || invalidDate ? (
                <p role="alert">
                  {t("operationalWorkspaces.availability.invalid", {
                    defaultValue: "Use a positive quantity and a date from today onwards.",
                  })}
                </p>
              ) : input && result ? (
                <StockResult
                  input={input}
                  result={result}
                  unit={product.unit}
                  product={product.label}
                  destination={location.label}
                  minimum={minimum}
                />
              ) : (
                <p role="status">
                  {t("operationalWorkspaces.availability.incomplete", {
                    defaultValue:
                      "Stock or scheduled movements could not be verified. Check units, reservations, lots and dates.",
                  })}
                </p>
              )}
            </>
          )}
        </>
      )}
    </StockDraftSession>
  )
}

function StockResult({
  input,
  result,
  unit,
  product,
  destination,
  minimum,
}: {
  minimum: number | null
  input: StockAvailabilityInput
  result: StockAvailability
  unit: string
  product: string
  destination: string
}) {
  const { t, i18n } = useTranslation()
  const format = new Intl.NumberFormat(formattingLocale(i18n.language), { maximumSignificantDigits: 15 })
  const amount = (quantity: number) => format.format(quantity) + " " + unit
  const metrics = [
    [t("operationalWorkspaces.availability.onHand", { defaultValue: "On hand" }), amount(result.onHand)],
    [t("operationalWorkspaces.availability.reserved", { defaultValue: "Reserved" }), amount(result.reserved)],
    [
      t("operationalWorkspaces.availability.free", { defaultValue: "Available now" }),
      amount(result.available),
    ],
    [
      t("operationalWorkspaces.availability.projected", { defaultValue: "Expected before request" }),
      amount(result.projected),
    ],
  ]
  const [delayedOnly, setDelayedOnly] = useState(false)
  const delayed = result.movements.filter((move) => move.direction === "in" && (move.late || move.overdue))
  const reset = [input.productId, input.locationId, input.variantId, input.dueDate].join("/")
  const filtered = delayedOnly && delayed.length > 0
  const pager = usePagedRows(filtered ? delayed : result.movements, reset + filtered, 5)
  const stocks = usePagedRows(result.quantIds, reset, 10)
  return (
    <>
      <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-2 rounded-(--panel-radius) bg-muted/50 p-(--panel-padding)">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <dt className={workspaceStyles.sectionDescription}>{label}</dt>
            <dd className={workspaceStyles.metricValue}>{value}</dd>
          </div>
        ))}
      </dl>
      <div aria-live="polite">
        {minimum !== null && minimum > 0 && result.available + 1e-9 < minimum && (
          <p className="font-medium text-destructive">
            {t("operationalWorkspaces.availability.belowMinimum", {
              defaultValue: "Below minimum now · {{available}} available, {{minimum}} required",
              available: amount(result.available),
              minimum: amount(minimum),
            })}
          </p>
        )}
        {result.eligibleThroughDueDate < result.available && (
          <p>
            {t("operationalWorkspaces.availability.eligible", {
              defaultValue: "{{amount}} of current stock remains eligible through {{date}}",
              amount: amount(result.eligibleThroughDueDate),
              date: input.dueDate,
            })}
          </p>
        )}
        {result.firstShortageDate && (
          <p>
            {t("operationalWorkspaces.availability.firstShort", {
              defaultValue: "First shortfall on {{date}}",
              date: result.firstShortageDate,
            })}
          </p>
        )}
        {result.shortage > 0 ? (
          <p className="font-medium text-destructive">
            {t("operationalWorkspaces.availability.missing", {
              defaultValue: "{{amount}} short on {{date}}",
              amount: amount(result.shortage),
              date: input.dueDate,
            })}
          </p>
        ) : (
          input.quantity > 0 && (
            <p>
              {t("operationalWorkspaces.availability.covered", {
                defaultValue: "Expected after request on {{date}} · {{amount}}",
                date: input.dueDate,
                amount: amount(Math.max(0, result.projected - input.quantity)),
              })}
            </p>
          )
        )}
      </div>
      {delayed.length > 0 && (
        <Button
          type="button"
          size="sm"
          variant={filtered ? "default" : "outline"}
          aria-pressed={filtered}
          onClick={() => setDelayedOnly(!filtered)}
        >
          {t("operationalWorkspaces.availability.delayed", { defaultValue: "Late receipts" })} (
          {delayed.length})
        </Button>
      )}
      {pager.total > 0 && (
        <div className="divide-y">
          {pager.pageRows.map((move) => (
            <div key={move.id} className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-1">
              <NewTabLink
                href={
                  move.pickingId
                    ? stockTransferRecordPageHref(move.pickingId)
                    : moduleTabHref("warehouse", "stock-moves", { id: move.id })
                }
              >
                {move.pickingId
                  ? t("operationalWorkspaces.availability.transfer", {
                      defaultValue: "Transfer #{{id}}",
                      id: move.pickingId,
                    })
                  : t("operationalWorkspaces.availability.move", {
                      defaultValue: "Move #{{id}}",
                      id: move.id,
                    })}
              </NewTabLink>
              <span className="tabular-nums">
                {move.date} · {move.direction === "in" ? "+" : "−"}
                {amount(move.quantity)}
              </span>
              {move.reserved ? (
                <span>
                  {t("operationalWorkspaces.availability.held", { defaultValue: "Already reserved" })}
                </span>
              ) : move.late ? (
                <span>
                  {t("operationalWorkspaces.availability.late", { defaultValue: "After deadline" })}
                </span>
              ) : move.overdue && move.direction === "in" ? (
                <span>
                  {t("operationalWorkspaces.availability.overdue", { defaultValue: "Overdue · Excluded" })}
                </span>
              ) : null}
            </div>
          ))}
          <TablePager {...pager} />
        </div>
      )}
      {result.quantIds.length > 0 && (
        <details>
          <summary className="cursor-pointer py-2">
            {t("operationalWorkspaces.availability.stockRecords", { defaultValue: "Stock records" })} (
            {result.quantIds.length})
          </summary>
          <div className="flex flex-wrap gap-3">
            {stocks.pageRows.map((id) => (
              <NewTabLink key={id} href={moduleTabHref("warehouse", "stock", { id })}>
                #{id}
              </NewTabLink>
            ))}
          </div>
          <TablePager {...stocks} />
        </details>
      )}
      {result.shortage > 0 && (
        <SupplyOptions
          input={input}
          shortfall={result.shortage}
          product={product}
          destination={destination}
          unit={unit}
        />
      )}
    </>
  )
}
