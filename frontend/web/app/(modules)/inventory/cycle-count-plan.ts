import type { QueryRow, QueryRows } from "@lumiere/api-client"
import type { CreateCycleCountPlanParams } from "@lumiere/stdb/types"
import { getRowField } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { stbTimestampFromDate, stbTimestampToExactIso } from "@lumiere/erp-shared/stb-timestamp"
import { optionalIdentityFromForm } from "@lumiere/erp-shared/create-params-helpers"
import { identityHex } from "@lumiere/query-hooks/hooks/identity-hex"
import { unwrapEntityValue } from "@lumiere/ui/lib/entity-row-values"
import { cycleCountId, cycleCountQuantity } from "./cycle-count-input"
import {
  scheduleFor,
  scheduledRequest,
  scheduleRequest,
  validSettings,
  type RotationSettings,
} from "./cycle-count-schedule"
import { planningProducts } from "./stock-availability-selection"
import type { AvailabilityScope } from "./use-availability-source"

export const countModes = ["location", "product", "category", "rotation"] as const
export const countFrequencies = ["manual", "daily", "weekly", "monthly", "quarterly", "yearly"] as const
export type CountMode = (typeof countModes)[number]
export type CountFrequency = (typeof countFrequencies)[number]
export type CountOption = { value: string; label: string }
export type CountProduct = CountOption & {
  category: string
  priority: number
  tracking: string
  uomId: string
}

export function inCountCompany(row: QueryRow, scope: AvailabilityScope) {
  const company = unwrapEntityValue(getRowField(row, "companyId"))
  return (
    scope.companyId > 0n &&
    parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId &&
    (company === null || parseStrictU64(company) === scope.companyId)
  )
}

export function countProducts(
  products: QueryRows,
  units: QueryRows,
  scope: AvailabilityScope,
): CountProduct[] {
  const rows = new Map(products.map((row) => [String(row.id), row]))
  return planningProducts(products, units, scope).flatMap((option) => {
    const row = rows.get(option.value)
    if (!row || !["product", "storable", "consumable", "consu"].includes(String(row.type ?? row.type_)))
      return []
    const category = parseStrictU64(getRowField(row, "categId"))
    if (!category) return []
    const priority = Number(row.priority)
    return [{ ...option, category: String(category), priority: Number.isFinite(priority) ? priority : 0 }]
  })
}

export function countAssignees(users: QueryRows, teams: QueryRows, scope: AvailabilityScope): CountOption[] {
  return [
    ...users.flatMap((row) => {
      const member = row.membership
      const id = identityHex(row.identity)
      if (
        !id ||
        getRowField(row, "isActive") !== true ||
        !member ||
        typeof member !== "object" ||
        !inCountCompany(member as QueryRow, scope) ||
        getRowField(member as QueryRow, "isActive") !== true ||
        identityHex(getRowField(member as QueryRow, "userIdentity")) !== id
      )
        return []
      return [{ value: "user/" + id, label: String(row.name ?? row.email ?? row.username ?? id) }]
    }),
    ...teams.flatMap((row) => {
      const id = parseStrictU64(row.id)
      return id &&
        parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId &&
        getRowField(row, "isActive") === true
        ? [{ value: "team/" + id, label: String(row.name ?? id) }]
        : []
    }),
  ]
}

export function countOwner(row: QueryRow) {
  const user = identityHex(getRowField(row, "userId"))
  const team = parseStrictU64(getRowField(row, "teamId"))
  return user ? "user/" + user : team ? "team/" + team : ""
}

export function countDay(value: unknown) {
  return stbTimestampToExactIso(unwrapEntityValue(value))?.slice(0, 10)
}

function ids(row: QueryRow, key: string) {
  const raw = getRowField(row, key)
  if (!Array.isArray(raw)) return undefined
  const values = raw.map((id) => parseStrictU64(id)?.toString())
  return values.every((id): id is string => !!id && id !== "0") ? values : undefined
}

/** Missing fields are not an unrestricted plan. Only two actual empty lists denote all stock. */
export function countFilter(row: QueryRow) {
  const products = ids(row, "productIds")
  const categories = ids(row, "productCategoryIds")
  if (!products || !categories) return undefined
  const productIds = new Set(products)
  const categoryIds = new Set(categories)
  return {
    products,
    categories,
    includes: (product: CountProduct) =>
      (!productIds.size || productIds.has(product.value)) &&
      (!categoryIds.size || categoryIds.has(product.category)),
  }
}

export interface CountBatch {
  locationId: string
  products: string[]
  categories: string[]
  due: string
}

interface RotationInput {
  locations: string[]
  products: CountProduct[]
  counts: QueryRows
  start: string
  days: number
  perDay: number
  weekdays: boolean
  frequency: CountFrequency
}

function nextDue(day: string, frequency: CountFrequency) {
  const date = new Date(day)
  if (frequency === "daily" || frequency === "weekly") {
    date.setUTCDate(date.getUTCDate() + (frequency === "daily" ? 1 : 7))
  } else {
    const target = date.getUTCMonth() + (frequency === "yearly" ? 12 : frequency === "quarterly" ? 3 : 1)
    const last = new Date(Date.UTC(date.getUTCFullYear(), target + 1, 0)).getUTCDate()
    date.setUTCMonth(target, Math.min(last, date.getUTCDate()))
  }
  return date.toISOString().slice(0, 10)
}

const validDay = (day: string) => /^\d{4}-\d{2}-\d{2}$/.test(day) && countDay(day) === day

/** A finite preview, never a completion cursor. Only posted, processed sheets count as physical work. */
export function previewRotation({
  locations,
  products,
  counts,
  start,
  days,
  perDay,
  weekdays,
  frequency,
}: RotationInput) {
  if (
    !validDay(start) ||
    !Number.isInteger(days) ||
    days < 1 ||
    days > 31 ||
    !Number.isInteger(perDay) ||
    perDay < 1 ||
    perDay > 100 ||
    !locations.length ||
    locations.length > 20 ||
    products.length < 1 ||
    products.length > 500 ||
    frequency === "manual"
  )
    return null
  const slots: string[] = []
  const cursor = new Date(start)
  for (let d = 0; d < days; d++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    if (weekdays && [0, 6].includes(cursor.getUTCDay())) continue
    const slot = cursor.toISOString().slice(0, 10)
    if (!validDay(slot)) return null
    slots.push(slot)
  }
  const batches: CountBatch[] = []
  let blocked = 0
  let overflow = 0
  let upcoming = 0
  const chosen = Array.from(new Map(products.map((item) => [item.value, item])).values())
  for (const locationId of new Set(locations)) {
    const reserved = new Set<string>()
    const open = new Set<string>()
    const completed = new Map<string, string>()
    for (const count of counts) {
      if (String(getRowField(count, "locationId")) !== locationId || count.state === "cancelled") continue
      const due = countDay(getRowField(count, "nextCountDate"))
      if (due && getRowField(count, "countBy") === "rotation") reserved.add(due)
      if (count.state !== "posted") {
        const scope = countFilter(count)
        if (!scope) return null
        for (const item of chosen) if (scope.includes(item)) open.add(item.value)
        continue
      }
      const posted = countDay(getRowField(count, "lastCountDate"))
      if (!posted) continue
      const remember = (product: string) => {
        if ((completed.get(product) ?? "") < posted) completed.set(product, posted)
      }
      // Rotation plans require every selected product before validation.
      if (getRowField(count, "countBy") === "rotation") countFilter(count)?.products.forEach(remember)
      if (Array.isArray(count.lines)) {
        for (const line of count.lines as QueryRows) {
          if (
            getRowField(line, "isProcessed") === true &&
            String(getRowField(line, "cycleCountId")) === String(count.id) &&
            String(getRowField(line, "locationId")) === locationId
          )
            remember(String(getRowField(line, "productId")))
        }
      }
    }
    blocked += open.size
    const queue = chosen
      .filter((p) => !open.has(p.value))
      .map((item) => {
        const last = completed.get(item.value) ?? ""
        return { item, last, due: last ? nextDue(last, frequency) : "" }
      })
      .sort(
        (a, b) =>
          a.due.localeCompare(b.due) ||
          b.item.priority - a.item.priority ||
          a.last.localeCompare(b.last) ||
          a.item.value.localeCompare(b.item.value, "en", { numeric: true }),
      )
    let index = 0
    for (const slot of slots) {
      if (reserved.has(slot)) continue
      const batch = []
      while (index < queue.length && batch.length < perDay && queue[index]!.due <= slot) {
        batch.push(queue[index++]!.item.value)
      }
      if (batch.length) batches.push({ locationId, products: batch, categories: [], due: slot })
    }
    const through = new Date(cursor.getTime() - 86_400_000).toISOString().slice(0, 10)
    for (const entry of queue.slice(index)) {
      if (entry.due <= through) overflow++
      else upcoming++
    }
  }
  batches.sort(
    (a, b) => a.due.localeCompare(b.due) || a.locationId.localeCompare(b.locationId, "en", { numeric: true }),
  )
  return { batches, blocked, overflow, upcoming }
}

export function prepareCountPlan(
  batch: CountBatch,
  form: {
    name: string
    mode: CountMode
    frequency: CountFrequency
    owner: string
    percentage: string
    tolerance: string
    schedule?: RotationSettings
  },
  request: string,
  message: string,
) {
  const userId = form.owner.startsWith("user/") ? optionalIdentityFromForm(form.owner.slice(5)) : undefined
  const teamId = form.owner.startsWith("team/") ? cycleCountId(form.owner.slice(5), message) : undefined
  const tolerancePercentage = cycleCountQuantity(form.percentage, message)
  if (
    (form.schedule &&
      (!validSettings(form.schedule) ||
        form.mode !== "rotation" ||
        !userId ||
        !["daily", "weekly", "monthly"].includes(form.frequency))) ||
    (form.owner && !userId && !teamId) ||
    tolerancePercentage > 100 ||
    (batch.due && !validDay(batch.due)) ||
    (form.mode === "rotation" && !batch.due)
  )
    throw new Error(message)
  const params: CreateCycleCountPlanParams = {
    name: form.name.trim() || undefined,
    countBy: form.mode,
    frequency: form.frequency,
    tolerancePercentage,
    toleranceValue: cycleCountQuantity(form.tolerance, message),
    nextCountDate: batch.due ? stbTimestampFromDate(new Date(batch.due)) : undefined,
    userId,
    teamId,
    productIds: batch.products.map((id) => cycleCountId(id, message)),
    productCategoryIds: batch.categories.map((id) => cycleCountId(id, message)),
    reason: undefined,
    notes: undefined,
    metadata: scheduleRequest(request, form.schedule),
  }
  return { locationId: cycleCountId(batch.locationId, message), params }
}

export function verifiedPlanId(
  rows: QueryRows,
  scope: AvailabilityScope,
  plan: ReturnType<typeof prepareCountPlan>,
) {
  const { locationId, params } = plan
  const matches = rows.filter(
    (row) =>
      parseStrictU64(getRowField(row, "organizationId")) === scope.organizationId &&
      parseStrictU64(getRowField(row, "companyId")) === scope.companyId &&
      String(unwrapEntityValue(row.metadata)).split("\n", 1)[0] === params.metadata,
  )
  if (matches.length !== 1) return
  const row = matches[0]!
  const filter = countFilter(row)
  if (
    !filter ||
    row.state !== "draft" ||
    (scheduledRequest(params.metadata) && !scheduleFor(row, scope)) ||
    (params.name && row.name !== params.name) ||
    parseStrictU64(getRowField(row, "locationId")) !== locationId ||
    getRowField(row, "countBy") !== params.countBy ||
    row.frequency !== params.frequency ||
    getRowField(row, "tolerancePercentage") !== params.tolerancePercentage ||
    getRowField(row, "toleranceValue") !== params.toleranceValue ||
    countDay(getRowField(row, "nextCountDate")) !== countDay(params.nextCountDate) ||
    identityHex(getRowField(row, "userId")) !== identityHex(params.userId?.toString()) ||
    parseStrictU64(getRowField(row, "teamId")) !== params.teamId ||
    filter.products.join() !== params.productIds.join() ||
    filter.categories.join() !== params.productCategoryIds.join()
  )
    return
  return parseStrictU64(row.id)?.toString()
}
