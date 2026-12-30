"use client"

import { useMemo, useRef, useState } from "react"
import { useTranslation } from "@lumiere/i18n"
import { calendarDayKey } from "@lumiere/ui/lib/calendar-dates"
import { Button, Input, Label } from "@lumiere/ui"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { useCreateCycleCountPlan, usePauseCountRotation } from "@lumiere/query-hooks/hooks/inventory"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { apiFetch } from "@/lib/query-fetch"
import { fetchStoredDashboardResource } from "@/hooks/stored-dashboard-resource"
import { scheduleFor, validSettings } from "./cycle-count-schedule"
import {
  availabilitySourceState,
  useAvailabilitySource,
  type AvailabilityScope,
} from "./use-availability-source"
import {
  countFrequencies,
  countModes,
  prepareCountPlan,
  previewRotation,
  verifiedPlanId,
  type CountMode,
  type CountFrequency,
  type CountOption,
  type CountProduct,
  type CountBatch,
} from "./cycle-count-plan"

function Choice({
  id,
  label,
  options,
  value,
  onChange,
}: {
  id: string
  label: string
  options: CountOption[]
  value: string
  onChange: (selection: string) => void
}) {
  return (
    <div className="min-w-0 space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}>
          <SelectValue placeholder="—" />
        </SelectTrigger>
        <SelectContent>
          {options.map((row) => (
            <SelectItem key={row.value} value={row.value}>
              {row.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function Choices({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: CountOption[]
  value: string[]
  onChange: (selection: string[]) => void
}) {
  const { t } = useTranslation()
  const [query, setQuery] = useState("")
  const shown = options.filter((row) => row.label.toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <fieldset className="min-w-0 space-y-2 rounded-(--panel-radius) border p-(--panel-padding)">
      <legend className="px-1 text-xs font-medium">
        {label} ({value.length})
      </legend>
      {options.length > 8 && (
        <Input
          type="search"
          value={query}
          aria-label={t("common.search") + " · " + label}
          placeholder={t("common.search")}
          onChange={(event) => setQuery(event.target.value)}
        />
      )}
      <div className="max-h-44 overflow-y-auto">
        {!shown.length && <span className="text-muted-foreground">{t("inventory.countPlan.noOptions")}</span>}
        {shown.map((row) => (
          <label key={row.value} className="flex items-center gap-2 py-1">
            <input
              type="checkbox"
              checked={value.includes(row.value)}
              onChange={(event) =>
                onChange(
                  event.target.checked ? [...value, row.value] : value.filter((id) => id !== row.value),
                )
              }
            />
            <span className="truncate">{row.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

export function CycleCountPlanner({
  scope,
  locations,
  products,
  categories,
  owners,
  allowed,
  assertCurrent,
  onSaving,
  onSaved,
}: {
  scope: AvailabilityScope
  locations: CountOption[]
  products: CountProduct[]
  categories: CountOption[]
  owners: CountOption[]
  allowed: boolean
  assertCurrent: () => void
  onSaving: (saving: boolean) => void
  onSaved: (ids: string[]) => void
}) {
  const { t } = useTranslation()
  const [mode, setMode] = useState<CountMode>("location")
  const [name, setName] = useState("")
  const [frequency, setFrequency] = useState<CountFrequency>("monthly")
  const [percentage, setPercentage] = useState("0")
  const [tolerance, setTolerance] = useState("0")
  const [owner, setOwner] = useState("")
  const [places, setPlaces] = useState<string[]>([])
  const [items, setItems] = useState<string[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const [productClass, setProductClass] = useState("")
  const [start, setStart] = useState("")
  const [days, setDays] = useState("7")
  const [limit, setLimit] = useState("2")
  const [repeat, setRepeat] = useState(false)
  const [time, setTime] = useState("08:00")
  const [zone, setZone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC")
  const [occurrences, setOccurrences] = useState("2")
  const [weekdays, setWeekdays] = useState(true)
  const [progress, setProgress] = useState<number | null>(null)
  const [error, setError] = useState("")
  const pending = useRef(false)
  const request = useRef<string | null>(null)
  const rotation = mode === "rotation"
  const today = calendarDayKey(new Date())
  const history = useAvailabilitySource("stock-cycle-counts", scope, rotation && allowed)
  const ready = availabilitySourceState([history]).status === "ready"
  const create = useCreateCycleCountPlan(scope.organizationId, scope.companyId)

  const pause = usePauseCountRotation(scope.organizationId, scope.companyId)
  const schedule = rotation && repeat ? { time, zone, remaining: Number(occurrences), weekdays } : undefined
  const existing =
    ready && rotation && allowed
      ? (history.data?.rows ?? []).flatMap((row) => {
          const active = scheduleFor(row, scope)
          return active ? [active] : []
        })
      : []
  const preview = useMemo(() => {
    if (!rotation || !ready || !history.data) return null
    return previewRotation({
      locations: places,
      products: products.filter((option) => items.includes(option.value)),
      counts: history.data.rows.filter(
        (row) =>
          parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId &&
          parseStrictU64(getRowField(row, "companyId")) === scope.companyId,
      ),
      start,
      days: Number(days),
      perDay: Number(limit),
      weekdays,
      frequency,
    })
  }, [
    rotation,
    ready,
    history.data,
    scope.organizationId,
    scope.companyId,
    places,
    products,
    items,
    start,
    days,
    limit,
    weekdays,
    frequency,
  ])
  const batches: CountBatch[] = rotation
    ? (preview?.batches ?? [])
    : places[0]
      ? [{ locationId: places[0], products: items, categories: groups, due: start }]
      : []
  const valid =
    allowed &&
    (!schedule ||
      (validSettings(schedule) &&
        owner.startsWith("user/") &&
        ["daily", "weekly", "monthly"].includes(frequency))) &&
    batches.length > 0 &&
    batches.length <= 50 &&
    (!start || start >= today) &&
    percentage !== "" &&
    tolerance !== "" &&
    Number(percentage) >= 0 &&
    Number(percentage) <= 100 &&
    Number(tolerance) >= 0 &&
    (!owner || owners.some((option) => option.value === owner)) &&
    places.every((id) => locations.some((option) => option.value === id)) &&
    (mode !== "product" || items.length > 0) &&
    items.length <= 500 &&
    items.every((id) => products.some((option) => option.value === id)) &&
    (mode !== "category" || groups.length > 0) &&
    groups.length <= 500 &&
    groups.every((id) => categories.some((option) => option.value === id))
  const label = (options: CountOption[], id: string) => options.find((row) => row.value === id)?.label ?? id

  async function save() {
    if (!valid || pending.current) return
    pending.current = true
    onSaving(true)
    setError("")
    setProgress(0)
    let submitted = 0
    try {
      request.current ??= crypto.randomUUID()
      const plans = batches.map((batch) =>
        prepareCountPlan(
          batch,
          {
            name: rotation
              ? [
                  name.trim() || t("inventory.cycleCountWizard.title"),
                  label(locations, batch.locationId),
                  batch.due,
                ].join(" · ")
              : name,
            mode,
            frequency,
            owner,
            percentage,
            tolerance,
            schedule,
          },
          [request.current, batch.locationId, batch.due].join("/"),
          t("inventory.countPlan.invalid"),
        ),
      )
      for (const plan of plans) {
        assertCurrent()
        await create.mutateAsync({ ...plan, deferRefresh: submitted + 1 < plans.length })
        assertCurrent()
        setProgress(++submitted)
      }
      const result = await fetchStoredDashboardResource(apiFetch, "stock-cycle-counts", {
        companyId: String(scope.companyId),
      })
      assertCurrent()
      const ids = plans.map((plan) => verifiedPlanId(result.rows, scope, plan))
      if (!ids.every((id): id is string => !!id)) throw new Error(t("inventory.countPlan.unverified"))
      onSaved(ids)
    } catch (reason) {
      setError(
        t("inventory.countPlan.interrupted", { count: submitted }) +
          " " +
          (reason instanceof Error ? reason.message : ""),
      )
    } finally {
      pending.current = false
      onSaving(false)
      setProgress(null)
    }
  }

  return (
    <fieldset
      disabled={progress !== null || pause.isPending}
      className="min-w-0 space-y-3 rounded-(--panel-radius) border p-(--panel-padding)"
    >
      <h3 className="font-semibold">{t("inventory.cycleCountWizard.stepPlan")}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <Choice
          id="cc-by"
          label={t("inventory.cycleCountWizard.countBy")}
          value={mode}
          options={countModes.map((value) => ({ value, label: t(`inventory.countPlan.${value}`) }))}
          onChange={(value) => {
            setRepeat(false)
            setMode(value as CountMode)
            setItems([])
            setGroups([])
            setPlaces([])
            setProductClass("")
            if (value === "rotation" && frequency === "manual") setFrequency("monthly")
          }}
        />
        <div className="space-y-1">
          <Label htmlFor="cc-name">{t("inventory.cycleCountWizard.planName")}</Label>
          <Input
            id="cc-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t("inventory.cycleCountWizard.planNamePlaceholder")}
          />
        </div>
        {!rotation && (
          <Choice
            id="cc-loc"
            label={t("inventory.cycleCountWizard.locationId")}
            value={places[0] ?? ""}
            options={locations}
            onChange={(value) => setPlaces([value])}
          />
        )}
        <Choice
          id="cc-owner"
          label={t("inventory.countPlan.owner")}
          value={owner || "unassigned"}
          options={[{ value: "unassigned", label: t("inventory.countPlan.unassigned") }, ...owners]}
          onChange={(value) => setOwner(value === "unassigned" ? "" : value)}
        />
        <div className="space-y-1">
          <Label htmlFor="cc-due">
            {t(schedule ? "inventory.countPlan.localDate" : "inventory.countPlan.due")}
          </Label>
          <Input
            id="cc-due"
            type="date"
            min={today}
            required={rotation}
            value={start}
            onChange={(event) => setStart(event.target.value)}
          />
        </div>
        <Choice
          id="cc-freq"
          label={t("inventory.cycleCountWizard.frequency")}
          value={frequency}
          options={countFrequencies
            .filter((value) => !rotation || value !== "manual")
            .map((value) => ({ value, label: t(`inventory.countPlan.${value}`) }))}
          onChange={(value) => setFrequency(value as CountFrequency)}
        />
        <div className="space-y-1">
          <Label htmlFor="cc-tp">{t("inventory.cycleCountWizard.tolerancePct")}</Label>
          <Input
            id="cc-tp"
            type="number"
            min={0}
            max={100}
            step="any"
            value={percentage}
            onChange={(event) => setPercentage(event.target.value)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="cc-tv">{t("inventory.cycleCountWizard.toleranceVal")}</Label>
          <Input
            id="cc-tv"
            type="number"
            min={0}
            step="any"
            value={tolerance}
            onChange={(event) => setTolerance(event.target.value)}
          />
        </div>
        {rotation && (
          <>
            <label className="flex items-center gap-2 sm:col-span-2">
              <input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} />
              {t("inventory.countPlan.automate")}
            </label>
            {repeat && (
              <>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  {t("inventory.countPlan.policy")}
                </p>
                <label className="space-y-1">
                  {t("inventory.countPlan.at")}
                  <Input type="time" required value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
                <label className="space-y-1">
                  {t("inventory.countPlan.zone")}
                  <Input required value={zone} onChange={(e) => setZone(e.target.value)} />
                </label>
                <label className="space-y-1">
                  {t("inventory.countPlan.occurrences")}
                  <Input
                    type="number"
                    min={1}
                    max={12}
                    required
                    value={occurrences}
                    onChange={(e) => setOccurrences(e.target.value)}
                  />
                </label>
                {(!owner.startsWith("user/") ||
                  !["daily", "weekly", "monthly"].includes(frequency) ||
                  (schedule && !validSettings(schedule))) && (
                  <p role="status" className="text-sm font-medium text-warning">
                    {t("inventory.countPlan.requirements")}
                  </p>
                )}
              </>
            )}
            <div className="space-y-1">
              <Label htmlFor="cc-limit">{t("inventory.countPlan.capacity")}</Label>
              <Input
                id="cc-limit"
                type="number"
                min={1}
                max={100}
                value={limit}
                onChange={(event) => setLimit(event.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cc-days">{t("inventory.countPlan.window")}</Label>
              <Input
                id="cc-days"
                type="number"
                min={1}
                max={31}
                value={days}
                onChange={(event) => setDays(event.target.value)}
              />
            </div>
            <label className="flex items-center gap-2 sm:col-span-2">
              <input
                type="checkbox"
                checked={weekdays}
                onChange={(event) => setWeekdays(event.target.checked)}
              />
              {t("inventory.countPlan.weekdays")}
            </label>
            <Choices
              label={t("inventory.cycleCountWizard.locationId")}
              options={locations}
              value={places}
              onChange={setPlaces}
            />
          </>
        )}
        {(mode === "product" || rotation) && (
          <div className="space-y-2">
            {categories.length > 0 && (
              <Choice
                id="cc-class"
                label={t("inventory.countPlan.category")}
                value={productClass || "all"}
                options={[{ value: "all", label: t("inventory.countPlan.product") }, ...categories]}
                onChange={(value) => {
                  const category = value === "all" ? "" : value
                  setProductClass(category)
                  setItems(
                    category ? products.filter((p) => p.category === category).map((p) => p.value) : [],
                  )
                }}
              />
            )}
            <Choices
              label={t("inventory.cycleCountWizard.productId")}
              options={productClass ? products.filter((p) => p.category === productClass) : products}
              value={items}
              onChange={setItems}
            />
          </div>
        )}
        {mode === "category" && (
          <Choices
            label={t("inventory.countPlan.category")}
            options={categories}
            value={groups}
            onChange={setGroups}
          />
        )}
      </div>
      {rotation && (
        <div className="space-y-2 rounded-(--panel-radius) bg-muted/40 p-(--panel-padding) text-xs">
          {!!existing.length && (
            <details>
              <summary className="cursor-pointer font-medium">
                {t("inventory.countPlan.rotations")} ({existing.length})
              </summary>
              <ul className="max-h-48 divide-y overflow-y-auto">
                {existing.map(({ id, paused, time, zone, remaining }) => (
                  <li key={String(id)} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      #{String(id)} · {time} · {zone} · ×{remaining}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={pause.isPending}
                      onClick={async () => {
                        try {
                          setError("")
                          assertCurrent()
                          await pause.mutateAsync({ cycleCountId: id, paused: !paused })
                          assertCurrent()
                          const state = await history.refetch()
                          assertCurrent()
                          if (
                            !state.isSuccess ||
                            !state.data.complete ||
                            !state.data.rows.some((row) => {
                              const refreshed = scheduleFor(row, scope)
                              return refreshed?.id === id && refreshed.paused === !paused
                            })
                          )
                            throw new Error(t("inventory.countPlan.unverified"))
                        } catch (reason) {
                          setError(
                            reason instanceof Error ? reason.message : t("inventory.countPlan.unverified"),
                          )
                        }
                      }}
                    >
                      {t(paused ? "inventory.countPlan.resume" : "inventory.countPlan.pause")}
                    </Button>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {!repeat && <p>{t("inventory.countPlan.preview")}</p>}
          {!ready && progress === null && <p role="status">{t("inventory.countPlan.history")}</p>}
          {preview && (
            <>
              <p aria-live="polite" className="font-medium">
                {t("inventory.countPlan.coverage", {
                  count: batches.length,
                  blocked: preview.blocked,
                  overflow: preview.overflow,
                  upcoming: preview.upcoming,
                })}
              </p>
              <ul className="max-h-52 divide-y overflow-y-auto">
                {batches.map((batch) => (
                  <li
                    key={batch.locationId + "/" + batch.due}
                    className="grid gap-1 py-2 sm:grid-cols-[7rem_1fr_2fr]"
                  >
                    <time>{batch.due}</time>
                    <span>{label(locations, batch.locationId)}</span>
                    <span>{batch.products.map((id) => label(products, id)).join(", ")}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <Button
        type="button"
        data-testid="cycle-wizard-create-plan"
        disabled={!valid || progress !== null}
        onClick={() => void save()}
      >
        {progress !== null
          ? t("inventory.countPlan.saving", { count: progress })
          : rotation
            ? t("inventory.countPlan.create", { count: batches.length })
            : t("inventory.cycleCountWizard.createPlan")}
      </Button>
    </fieldset>
  )
}
