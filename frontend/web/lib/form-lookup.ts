/**
 * Build `<select>` options from `/api/query` rows for modular forms.
 */

import { expenseVariantTag } from './expense-state'
import { expenseSheetState, purchaseOrderLineState, purchaseOrderState } from '@lumiere/erp-shared/state-registry'
import { isPurchaseLineReceivable, purchaseLineOpenQty } from '@lumiere/erp-workflows'

type JournalLookupRow = {
  id?: unknown
  code?: unknown
  name?: unknown
  type?: unknown
  type_?: unknown
}

type ContactLookupRow = {
  id?: unknown
  displayName?: unknown
  name?: unknown
  email?: unknown
  isCustomer?: unknown
  is_customer?: unknown
  isVendor?: unknown
  is_vendor?: unknown
  supplierRank?: unknown
  supplier_rank?: unknown
}

export type CompanyLookupRow = {
  id?: unknown
  name?: unknown
}

type TaxLookupRow = {
  id?: unknown
  name?: unknown
  active?: unknown
  typeTaxUse?: unknown
  type_tax_use?: unknown
}

/** Active taxes usable on `use`-side lines (scope `use` or `None`), for tax multi-pickers. */
export function taxRowsToSelectOptions(
  rows: readonly TaxLookupRow[],
  use: 'Sale' | 'Purchase',
): Array<{ value: string; label: string }> {
  return rows
    .filter((row) =>
      row.id != null
      && row.active !== false
      && [use, 'None'].includes(expenseVariantTag(row.typeTaxUse ?? row.type_tax_use))
      && String(row.name ?? '').trim() !== '',
    )
    .map((row) => ({ value: String(row.id), label: String(row.name) }))
}

type AccountLookupRow = {
  id?: unknown
  code?: unknown
  name?: unknown
}

type WarehouseLookupRow = {
  id?: unknown
  active?: unknown
  isActive?: unknown
  name?: unknown
  code?: unknown
  inTypeId?: unknown
  in_type_id?: unknown
  outTypeId?: unknown
  out_type_id?: unknown
  intTypeId?: unknown
  int_type_id?: unknown
  pickTypeId?: unknown
  pick_type_id?: unknown
  packTypeId?: unknown
  pack_type_id?: unknown
}

type TransferLookupRow = {
  pickingTypeId?: unknown
  picking_type_id?: unknown
  pickingTypeName?: unknown
  picking_type_name?: unknown
  pickingCode?: unknown
  picking_code?: unknown
  locationId?: unknown
  location_id?: unknown
  locationIdName?: unknown
  location_id_name?: unknown
  locationDestId?: unknown
  location_dest_id?: unknown
  locationDestIdName?: unknown
  location_dest_id_name?: unknown
}

type StockQuantLookupRow = {
  locationId?: unknown
  location_id?: unknown
  locationName?: unknown
  location_name?: unknown
}

/** Chart of accounts — code + name for GL pickers. */
export function accountAccountRowsToSelectOptions(
  rows: readonly AccountLookupRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const code = String(row.code ?? "")
    const name = String(row.name ?? "")
    const label =
      code && name ? `${code} — ${name}` : name || code || (id != null ? String(id) : "?")
    return { value: String(id), label }
  })
}

export function accountJournalRowsToSelectOptions(
  rows: readonly JournalLookupRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const code = String(row.code ?? "")
    const name = String(row.name ?? "")
    const label =
      code && name ? `${code} — ${name}` : name || code || (id != null ? String(id) : "?")
    return { value: String(id), label }
  })
}

/** Journals accepted by `create_payment`; keep invalid journal types out of the picker. */
export function paymentJournalRowsToSelectOptions(
  rows: Parameters<typeof accountJournalRowsToSelectOptions>[0],
): Array<{ value: string; label: string }> {
  const allowedTypes = new Set(["bank", "cash", "check"])
  return accountJournalRowsToSelectOptions(
    rows.filter((row) =>
      allowedTypes.has(expenseVariantTag(row.type ?? row.type_).toLowerCase()),
    ),
  )
}

function isTruthyFlag(v: unknown): boolean {
  if (v === true || v === 1) return true
  if (v === false || v === 0 || v == null) return false
  if (typeof v === "object" && !Array.isArray(v)) {
    const obj = v as Record<string, unknown>
    if ("some" in obj) return isTruthyFlag(obj.some)
    if ("none" in obj) return false
  }
  return Boolean(v)
}

/** CRM contacts — `Contact.id` is used as sale `partnerId` in this schema. */
export function contactRowsToPartnerSelectOptions(
  rows: readonly ContactLookupRow[],
): Array<{ value: string; label: string }> {
  const customers = rows.filter((r) => {
    const isCustomer = r.isCustomer ?? r.is_customer
    return isTruthyFlag(isCustomer)
  })
  const list = customers.length > 0 ? customers : rows
  return list.map((row) => {
    const id = row.id
    const display = String(row.displayName ?? row.name ?? "")
    const email = row.email != null ? String(row.email) : ""
    const label = email ? `${display} (${email})` : display || String(id)
    return { value: String(id), label }
  })
}

/** CRM contacts usable by accounting, where a payment partner may be a customer or supplier. */
export function contactRowsToAccountingPartnerSelectOptions(
  rows: readonly ContactLookupRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const display = String(row.displayName ?? row.name ?? "")
    const email = row.email != null ? String(row.email) : ""
    const label = email ? `${display} (${email})` : display || String(id)
    return { value: String(id), label }
  })
}

export function pricelistRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.isActive !== false && r.isActive !== 0)
    .map((row) => ({
      value: String(row.id),
      label: String(row.name ?? row.id),
    }))
}

export function warehouseRowsToSelectOptions(
  rows: readonly WarehouseLookupRow[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.active !== false && r.active !== 0)
    .map((row) => {
      const code = String(row.code ?? "")
      const name = String(row.name ?? "")
      const label = code && name ? `${code} — ${name}` : name || code || String(row.id)
      return { value: String(row.id), label }
    })
}

/** Purchasing — vendors from CRM contacts. */
export function contactRowsToVendorSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  const vendors = rows.filter(
    (r) =>
      r.isVendor === true ||
      r.isVendor === 1 ||
      (r.supplierRank != null && Number(r.supplierRank) > 0),
  )
  const list = vendors.length > 0 ? vendors : rows
  return list.map((row) => ({
    value: String(row.id),
    label: String(row.displayName ?? row.name ?? row.id),
  }))
}

export function productRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.displayName ?? row.name ?? row.defaultCode ?? row.code ?? row.id),
  }))
}

export function productCategoryRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.deletedAt == null)
    .map((row) => ({
      value: String(row.id),
      label: String(row.name ?? row.id),
    }))
}

export function uomRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.isActive !== false && r.isActive !== 0)
    .map((row) => {
      const name = String(row.name ?? row.id)
      const sym = row.symbol != null ? String(row.symbol) : ""
      const label = sym ? `${name} (${sym})` : name
      return { value: String(row.id), label }
    })
}

/** Open CRM opportunities (not won/lost) for line-item forms. */
export function openOpportunityRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter(
      (r) =>
        r.isWon !== true &&
        r.isWon !== 1 &&
        r.isLost !== true &&
        r.isLost !== 1,
    )
    .map((row) => ({
      value: String(row.id),
      label: String(row.name ?? row.id),
    }))
}

/** Purchase orders — optional filter to draft-only (for adding lines). */
export function purchaseOrderRowsToSelectOptions(
  rows: Record<string, unknown>[],
  opts?: { draftOnly?: boolean },
): Array<{ value: string; label: string }> {
  const list =
    opts?.draftOnly === true
      ? rows.filter((r) => purchaseOrderState.id(r.state) === "Draft")
      : rows
  return list.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? `PO ${row.id}`),
  }))
}

export function partnerBankRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const acct = row.sanitizedAccNumber != null ? String(row.sanitizedAccNumber) : "—"
    return {
      value: String(row.id),
      label: `#${row.id} · ${acct}`,
    }
  })
}

export function loyaltyProgramRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? `Program ${row.id}`),
  }))
}

/** Draft PO lines (for editing qty/price before confirmation). */
export function purchaseOrderLineRowsToEditOptions(
  lines: Record<string, unknown>[],
  productLabel?: (productId: string) => string,
): Array<{ value: string; label: string }> {
  return lines
    .filter((line) => purchaseOrderLineState.id(line.state) === "Draft")
    .map((l) => {
      const id = String(l.id)
      const pid = String(l.productId ?? "")
      const pname = productLabel?.(pid) ?? `Product ${pid}`
      return {
        value: id,
        label: `PO ${l.orderId} — ${pname}`,
      }
    })
}

/** PO lines with remaining qty to receive (goods receipt). */
export function purchaseOrderLineRowsToReceiveOptions(
  lines: Record<string, unknown>[],
  productLabel?: (productId: string) => string,
): Array<{ value: string; label: string }> {
  return lines
    .filter(isPurchaseLineReceivable)
    .map((l) => {
      const id = String(l.id)
      const pid = String(l.productId ?? "")
      const pname = productLabel?.(pid) ?? `Product ${pid}`
      const left = purchaseLineOpenQty(l)
      return {
        value: id,
        label: `PO ${l.orderId} — ${pname} (${left} left)`,
      }
    })
}

/** PO lines with qty left to invoice (vendor bill / accrual). */
export function purchaseOrderLineRowsToInvoiceOptions(
  lines: Record<string, unknown>[],
  productLabel?: (productId: string) => string,
): Array<{ value: string; label: string }> {
  return lines
    .filter((l) => {
      const qr = Number(l.qtyReceived ?? 0)
      const qi = Number(l.qtyInvoiced ?? 0)
      return qr > qi
    })
    .map((l) => {
      const id = String(l.id)
      const pid = String(l.productId ?? "")
      const pname = productLabel?.(pid) ?? `Product ${pid}`
      const left = Math.max(0, Number(l.qtyReceived ?? 0) - Number(l.qtyInvoiced ?? 0))
      return {
        value: id,
        label: `PO ${l.orderId} — ${pname} (${left} to bill)`,
      }
    })
}

const STANDARD_PICKING_TYPE_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "1", label: "Receipt" },
  { value: "2", label: "Delivery" },
  { value: "3", label: "Internal Transfer" },
]

const PICKING_CODE_LABELS: Readonly<Record<string, string>> = {
  incoming: "Receipt",
  outgoing: "Delivery",
  internal: "Internal Transfer",
  mrp_operation: "Manufacturing",
}

const STANDARD_PICKING_TYPE_LABEL_BY_ID: Readonly<Record<string, string>> = {
  "1": "Receipt",
  "2": "Delivery",
  "3": "Internal Transfer",
}

function nonEmptyLabel(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function pickingCodeLabel(value: unknown): string | null {
  const code = nonEmptyLabel(value)?.toLowerCase()
  return code ? (PICKING_CODE_LABELS[code] ?? null) : null
}

export function pickingTypeOptionsFromTransfers(
  transfers: readonly TransferLookupRow[],
  warehouses?: readonly WarehouseLookupRow[],
): Array<{ value: string; label: string }> {
  const map = new Map<string, string>()

  const activeWarehouses = (warehouses ?? []).filter(
    (wh) => wh.active !== false && wh.isActive !== false,
  )
  const multipleWarehouses = activeWarehouses.length > 1
  for (const wh of activeWarehouses) {
    const whLabel = nonEmptyLabel(wh.name) ?? nonEmptyLabel(wh.code)
    const prefix = multipleWarehouses && whLabel ? `${whLabel} — ` : ""
    const rawEntries: Array<[unknown, string]> = [
      [wh.inTypeId ?? wh.in_type_id, `${prefix}Receipt`],
      [wh.outTypeId ?? wh.out_type_id, `${prefix}Delivery`],
      [wh.intTypeId ?? wh.int_type_id, `${prefix}Internal Transfer`],
      [wh.pickTypeId ?? wh.pick_type_id, `${prefix}Pick`],
      [wh.packTypeId ?? wh.pack_type_id, `${prefix}Pack`],
    ]
    const distinctIds = new Set(
      rawEntries
        .map(([id]) => (id != null && String(id).trim() !== "" ? String(id) : null))
        .filter((id): id is string => id != null && id !== "0"),
    )
    // Single-step default warehouses assign all operation slots to the same ID (1).
    // Only emit warehouse-specific IDs when they distinguish distinct operation types.
    if (distinctIds.size > 1) {
      for (const [id, label] of rawEntries) {
        if (id == null) continue
        const key = String(id).trim()
        if (!key || key === "0" || map.has(key)) continue
        map.set(key, label)
      }
    }
  }

  for (const tr of transfers) {
    const pid = tr.pickingTypeId ?? tr.picking_type_id
    if (pid == null) continue
    const key = String(pid).trim()
    if (!key || key === "0" || map.has(key)) continue
    const label =
      nonEmptyLabel(tr.pickingTypeName ?? tr.picking_type_name) ??
      pickingCodeLabel(tr.pickingCode ?? tr.picking_code) ??
      STANDARD_PICKING_TYPE_LABEL_BY_ID[key] ??
      "Transfer operation"
    map.set(key, label)
  }

  if (map.size === 0) {
    return STANDARD_PICKING_TYPE_OPTIONS.map((option) => ({ ...option }))
  }

  // Ensure standard operation choices remain available when transfers only cover a subset.
  for (const option of STANDARD_PICKING_TYPE_OPTIONS) {
    if (!map.has(option.value) && ![...map.values()].includes(option.label)) {
      map.set(option.value, option.label)
    }
  }

  return [...map.entries()].map(([value, label]) => ({ value, label }))
}

export function accountMoveRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const ref = String(row.ref ?? row.name ?? "").trim()
    const moveType = row.moveType
    const typeTag =
      moveType != null && typeof moveType === "object" && "tag" in moveType
        ? String((moveType as { tag: string }).tag)
        : ""
    const suffix = typeTag ? ` (${typeTag})` : ""
    const label = ref ? `${ref}${suffix}` : `Move #${String(id ?? "")}${suffix}`
    return { value: String(id), label }
  })
}

export function saleOrderRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const ref = String(row.reference ?? row.clientOrderRef ?? row.origin ?? "").trim()
    const label = ref ? ref : `SO ${String(id ?? "")}`
    return { value: String(id), label }
  })
}

export function subscriptionPlanRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.code ?? row.id),
  }))
}

export function employeeRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.workEmail ?? row.workPhone ?? row.id),
  }))
}

/** Mileage / per-diem rate pickers — name + amount/unit when present. */
export function expenseRateRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const name = String(row.name ?? "")
    const rate =
      row.ratePerUnit ?? row.rate_per_unit ?? row.amountPerDay ?? row.amount_per_day
    const unit = row.unit ?? row.locationCode ?? row.location_code
    const detail =
      rate != null
        ? unit != null
          ? `${rate}/${unit}`
          : String(rate)
        : ""
    const label =
      name && detail ? `${name} (${detail})` : name || detail || (id != null ? String(id) : "?")
    return { value: String(id), label }
  })
}

export function departmentRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.code ?? row.id),
  }))
}

/** Distinct leave types seen on existing requests (no dedicated leave_type query yet). */
export function leaveTypeOptionsFromLeaveRequests(
  leaves: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  const seen = new Map<string, string>()
  for (const row of leaves) {
    const id = row.leaveTypeId
    if (id == null) continue
    const key = String(id)
    if (!seen.has(key)) seen.set(key, `Type ${key.slice(-8)}`)
  }
  return [...seen.entries()].map(([value, label]) => ({ value, label }))
}

/** Leave types from hr_leave_type table (preferred over inferring from requests). */
export function leaveTypeRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.active !== false && r.active !== 0)
    .map((row) => ({
      value: String(row.id),
      label: String(row.name ?? row.displayName ?? row.code ?? row.id),
    }))
}

/** Payroll structures for payslip structId picker. */
export function payrollStructureRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .filter((r) => r.isActive !== false && r.isActive !== 0)
    .map((row) => ({
      value: String(row.id),
      label: String(row.name ?? row.id),
    }))
}

export function projectRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

export function taskRowsToSelectOptions(
  rows: Record<string, unknown>[],
  projectId?: string | number,
): Array<{ value: string; label: string }> {
  let filtered = rows
  if (projectId != null) {
    filtered = rows.filter((r) => String(r.projectId) === String(projectId))
  }
  return filtered.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

export function userRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.email ?? row.id),
  }))
}

/**
 * Distinct (projectId, stageId) pairs from existing tasks — value is `projectId:stageId`
 * so the UI can show project context; submit should verify the chosen project matches `projectId`.
 */
export function taskStagePairOptionsFromTasks(
  tasks: Record<string, unknown>[],
  projects: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  const seen = new Set<string>()
  const out: Array<{ value: string; label: string }> = []
  for (const row of tasks) {
    const sid = row.stageId
    const pid = row.projectId
    if (sid == null || pid == null) continue
    const key = `${pid}:${sid}`
    if (seen.has(key)) continue
    seen.add(key)
    const proj = projects.find((p) => String(p.id) === String(pid))
    const pname =
      proj != null ? String(proj.name ?? proj.id ?? "") : `Project ${String(pid).slice(-6)}`
    out.push({
      value: key,
      label: `${pname} — stage ${String(sid).slice(-8)}`,
    })
  }
  return out.sort((a, b) => a.label.localeCompare(b.label))
}

export function helpdeskTeamRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

export function helpdeskStageRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.sequence ?? row.id),
  }))
}

/** Stage options with team name prefix when `teams` is provided. */
export function helpdeskStageRowsToSelectOptionsWithTeams(
  stages: Record<string, unknown>[],
  teams: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  const teamName = (teamId: unknown): string => {
    if (teamId == null || teamId === "") return "—"
    const t = teams.find((x) => String(x.id) === String(teamId))
    return t != null ? String(t.name ?? teamId) : String(teamId)
  }
  return stages.map((row) => {
    const tid = row.teamId
    const prefix = tid != null && tid !== "" ? `${teamName(tid)} · ` : ""
    return {
      value: String(row.id),
      label: `${prefix}${String(row.name ?? row.sequence ?? row.id)}`,
    }
  })
}

export function helpdeskSlaRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

export function mrpBomRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: `BOM ${String(row.id)} — product ${String(row.productId ?? row.productTmplId ?? "?")}`,
  }))
}

export function locationOptionsFromQuantsAndTransfers(
  stockQuants: readonly StockQuantLookupRow[],
  transfers: readonly TransferLookupRow[],
  locations?: ReadonlyArray<StockLocationLookupRow & { active?: unknown }>,
): Array<{ value: string; label: string }> {
  const map = new Map<string, string>()
  const allLocationNames = new Map<string, string>()

  if (locations) {
    for (const loc of locations) {
      if (loc.id == null) continue
      const key = String(loc.id).trim()
      if (!key) continue
      const label = nonEmptyLabel(loc.completeName) ?? nonEmptyLabel(loc.name)
      if (!label) continue
      allLocationNames.set(key, label)
      if (loc.active !== false) {
        map.set(key, label)
      }
    }
  }

  const hasLocationsCatalog = locations !== undefined

  for (const q of stockQuants) {
    const lid = q.locationId ?? q.location_id
    if (lid == null) continue
    const key = String(lid).trim()
    if (!key || map.has(key)) continue
    const label =
      allLocationNames.get(key) ??
      nonEmptyLabel(q.locationName ?? q.location_name) ??
      (hasLocationsCatalog ? null : `Location #${key.slice(-8)}`)
    if (label) {
      map.set(key, label)
    }
  }

  for (const tr of transfers) {
    const pairs: Array<[unknown, unknown]> = [
      [tr.locationId ?? tr.location_id, tr.locationIdName ?? tr.location_id_name],
      [
        tr.locationDestId ?? tr.location_dest_id,
        tr.locationDestIdName ?? tr.location_dest_id_name,
      ],
    ]
    for (const [id, embeddedName] of pairs) {
      if (id == null) continue
      const key = String(id).trim()
      if (!key || map.has(key)) continue
      const label =
        allLocationNames.get(key) ??
        nonEmptyLabel(embeddedName) ??
        (hasLocationsCatalog ? null : `Location #${key.slice(-8)}`)
      if (label) {
        map.set(key, label)
      }
    }
  }

  return [...map.entries()].map(([value, label]) => ({ value, label }))
}

export function posTerminalRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.locationLabel ?? row.id),
  }))
}

export function posConfigRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

export function posSessionRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const state = row.state != null ? String(row.state) : ""
    const name = String(row.name ?? `Session ${row.id}`)
    return {
      value: String(row.id),
      label: state ? `${name} (${state})` : name,
    }
  })
}

export function fleetVehicleRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.licensePlate ?? row.id),
  }))
}

export function paymentTermRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ""),
    label: String(row.name ?? row.id ?? ""),
  }))
}

export function contactTagRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ""),
    label: String(row.name ?? row.color ?? row.id ?? ""),
  }))
}

export function contactCategoryRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ""),
    label: String(row.name ?? row.color ?? row.id ?? ""),
  }))
}

export function contactSegmentRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ""),
    label: String(row.name ?? row.id ?? ""),
  }))
}

export function companyRowsToSelectOptions(
  rows: readonly CompanyLookupRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ""),
    label: String(row.name ?? row.id ?? ""),
  }))
}

export function consolidationJournalRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const name = String(row.name ?? "").trim()
    const period = String(row.periodName ?? row.period_name ?? "").trim()
    const label =
      name && period ? `${name} (${period})` : name || period || `Journal #${String(row.id ?? "")}`
    return { value: String(row.id ?? ""), label }
  })
}

export function consolidationAccountRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const code = String(row.code ?? "").trim()
    const name = String(row.name ?? "").trim()
    const label = code && name ? `${code} — ${name}` : name || code || `#${String(row.id ?? "")}`
    return { value: String(row.id ?? ""), label }
  })
}

export function accountMoveLineRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const id = row.id
    const name = String(row.name ?? "").trim()
    const moveId = row.moveId ?? row.move_id
    const suffix = moveId != null ? ` · move ${String(moveId)}` : ""
    const label = name ? `${name} (#${String(id ?? "")}${suffix})` : `Line #${String(id ?? "")}${suffix}`
    return { value: String(id ?? ""), label }
  })
}

/** Draft expense reports only; optionally filter to the same employee as the expense line. */
export function expenseSheetRowsToDraftSelectOptions(
  rows: Record<string, unknown>[],
  employeeId?: string,
): Array<{ value: string; label: string }> {
  let list = rows.filter((r) => expenseSheetState.id(r.state) === 'Draft')
  if (employeeId != null && employeeId !== '') {
    list = list.filter(
      (r) => String(r.employeeId ?? (r as { employee_id?: unknown }).employee_id) === employeeId,
    )
  }
  return list.map((row) => ({
    value: String(row.id),
    label: String(row.name ?? row.id),
  }))
}

/** Active canonical currencies from the global currency catalog. */
export function currencyOptionsFromRows(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows
    .flatMap((row) => {
      const id = row.id
      const code = String(row.code ?? '').trim().toUpperCase()
      const name = String(row.name ?? '').trim()
      const active = row.active ?? row.isActive ?? (row as { is_active?: unknown }).is_active
      if (id == null || String(id) === '' || !code || !name || active === false) return []
      return [{ value: String(id), label: `${code} — ${name}`, code }]
    })
    .sort((left, right) => left.code.localeCompare(right.code))
    .map(({ value, label }) => ({ value, label }))
}

export function documentFolderRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}

export function knowledgeCategoryRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}

export function knowledgeArticleRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}

export function financialReportRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.ref ?? `Report ${String(row.id ?? '')}`),
  }))
}

export function mailMessageRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => {
    const body = String(row.body ?? row.subject ?? '').replace(/\s+/g, ' ').trim()
    const preview = body.length > 60 ? `${body.slice(0, 57)}…` : body
    return {
      value: String(row.id ?? ''),
      label: preview || `Message #${String(row.id ?? '')}`,
    }
  })
}

export function orgMemberRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? row.userOrgId ?? ''),
    label: String(
      row.userName ?? row.name ?? row.userIdentity ?? row.jobTitle ?? `Member #${String(row.id ?? '')}`,
    ),
  }))
}

type StockLocationLookupRow = {
  id?: unknown
  name?: unknown
  completeName?: unknown
}

export function stockLocationRowsToSelectOptions(
  rows: readonly StockLocationLookupRow[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.completeName ?? row.name ?? row.id ?? ''),
  }))
}

export function stockLotRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}

export function stockSerialRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}

export function productTemplateRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.defaultCode ?? row.id ?? ''),
  }))
}

export function aiAgentRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.slug ?? row.id ?? ''),
  }))
}

export function documentRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.fileName ?? row.id ?? ''),
  }))
}

export function stockMoveRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: `Move #${String(row.id ?? '')}${row.productId != null ? ` · product ${String(row.productId)}` : ''}`,
  }))
}

export function opportunityStageRowsToSelectOptions(
  rows: Record<string, unknown>[],
): Array<{ value: string; label: string }> {
  return rows.map((row) => ({
    value: String(row.id ?? ''),
    label: String(row.name ?? row.id ?? ''),
  }))
}
