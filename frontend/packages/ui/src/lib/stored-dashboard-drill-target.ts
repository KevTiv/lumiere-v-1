import {
  isModuleBackfillRecordId,
  moduleBackfillRecordHref,
  moduleTabHref,
} from "@lumiere/erp-shared/record-links"

import { parseStrictU64 } from "@lumiere/erp-shared/u64"

export const SHOP_SALES_MODEL = "shop_sales_rwf"
const SHOP_SALES_DIMENSIONS = new Set(["day_product", "product", "shop", "sale_date"])

export interface StoredDashboardDrillTarget {
  version: 1
  model: string
  sourceField: string
  sourceValue: string
  moduleId: string
  tabId: string
  href: string
}

type AdmittedDrillRoute = {
  moduleId: string
  tabId: string
  fields: ReadonlySet<string>
}

const ADMITTED_DRILL_ROUTES: Record<string, AdmittedDrillRoute> = {
  sale_order: {
    moduleId: "sales",
    tabId: "orders",
    fields: new Set(["id", "state", "partner_id", "company_id"]),
  },
  purchase_order: {
    moduleId: "purchasing",
    tabId: "orders",
    fields: new Set(["id", "state", "partner_id", "company_id"]),
  },
  account_move: {
    moduleId: "accounting",
    tabId: "journal-entries",
    fields: new Set(["id", "state", "move_type", "company_id"]),
  },
  hr_expense: {
    moduleId: "expenses",
    tabId: "expenses",
    fields: new Set(["id", "state", "employee_id", "company_id"]),
  },
  project_task: {
    moduleId: "projects",
    tabId: "tasks",
    fields: new Set(["id", "project_id", "stage_id", "company_id"]),
  },
}

function canonicalField(field: string): string {
  return field.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
}

/**
 * Resolve a persisted widget category to an admitted in-app list filter.
 * Both the model and field are allowlisted; persisted definitions cannot inject paths.
 */
export function resolveStoredDashboardDrillTarget(
  model: string,
  sourceField: string,
  sourceValue: unknown,
): StoredDashboardDrillTarget | null {
  const canonicalModel = model.trim().replace(/-/g, "_")
  const field = canonicalField(sourceField.trim())
  const value = String(sourceValue ?? "").trim()
  const route = ADMITTED_DRILL_ROUTES[canonicalModel]
  if (!route?.fields?.has(field) || !value || value === "—" || /[\u0000-\u001f]/.test(value)) {
    return null
  }
  return {
    version: 1,
    model: canonicalModel,
    sourceField: field,
    sourceValue: value,
    moduleId: route.moduleId,
    tabId: route.tabId,
    href: moduleTabHref(route.moduleId, route.tabId, { [field]: value }),
  }
}

export interface ChartDrillScope {
  companyId: string
  organizationId: string
  identity: string
  canRead: (moduleId: string) => boolean
}

type ChartSourceRow = Partial<
  Record<
    | "id"
    | "companyId"
    | "company_id"
    | "organizationId"
    | "organization_id"
    | "name"
    | "saleDate"
    | "shop"
    | "product"
    | "amountRwf",
    unknown
  >
>

export type ChartRecord = { id: string; label: string; href: string }

export type ChartRecordGroups = {
  shopSales?: { visibleGroups: number; totalRwf?: number }
  scopeKey: string
  byCategory: ReadonlyMap<string, readonly ChartRecord[]>
}

/** Keep only labels and exact links. Source rows, hidden fields and domain expressions stay out of URLs. */
export function chartRecordGroups(
  model: string,
  field: string,
  categories: readonly string[],
  groups: ReadonlyMap<string, ChartSourceRow[]>,
  scope: ChartDrillScope,
): ChartRecordGroups | undefined {
  const shop = model === SHOP_SALES_MODEL
  const route = shop
    ? {
        moduleId: "sales",
        tabId: "shop-sales",
        fields: SHOP_SALES_DIMENSIONS,
      }
    : ADMITTED_DRILL_ROUTES[model]
  if (
    !route?.fields?.has(canonicalField(field)) ||
    !scope.canRead(route.moduleId) ||
    !/^[1-9]\d*$/.test(scope.companyId) ||
    !scope.identity ||
    (shop && !Number.isSafeInteger(Number(scope.companyId)))
  )
    return
  const seen = new Set<string>()
  const byCategory = new Map<string, ChartRecord[]>()
  for (const category of categories) {
    const rows = groups.get(category)
    if (!rows?.length) return
    const records: ChartRecord[] = []
    for (const row of rows) {
      const id = parseStrictU64(row.id)?.toString()
      if (
        !id ||
        id === "0" ||
        id !== String(row.id) ||
        seen.has(id) ||
        (shop && !isModuleBackfillRecordId(id)) ||
        String(row.companyId ?? row.company_id) !== scope.companyId ||
        !matchesScope(row, "organizationId", "organization_id", scope.organizationId) ||
        !matchesScope(row, "companyId", "company_id", scope.companyId)
      )
        return
      seen.add(id)
      const label = shop
        ? `${row.saleDate} · ${row.shop} · ${row.product} · ${row.amountRwf} RWF`
        : typeof row.name === "string" && row.name.trim()
          ? row.name
          : `#${id}`
      records.push({
        id,
        label,
        href: shop
          ? moduleBackfillRecordHref("shop_sales", {
              companyId: Number(scope.companyId),
              recordId: id,
            })
          : moduleTabHref(route.moduleId, route.tabId, { id }) + `&companyId=${scope.companyId}`,
      })
    }
    byCategory.set(category, records)
  }
  if (byCategory.size)
    return {
      scopeKey: JSON.stringify([
        scope.identity,
        scope.organizationId,
        scope.companyId,
        model,
        field,
      ]),
      byCategory,
    }
}

function matchesScope(
  row: ChartSourceRow,
  camel: "companyId" | "organizationId",
  snake: "company_id" | "organization_id",
  expected: string,
) {
  return ([camel, snake] as const).every(
    (key) => !Object.hasOwn(row, key) || parseStrictU64(row[key])?.toString() === expected,
  )
}
