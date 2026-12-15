import { distributorExceptionHref } from "@lumiere/erp-shared/record-links"
import { parseRecordId, parseStrictU64 } from "@lumiere/erp-shared/u64"
import { assistantActionHref } from "@lumiere/query-hooks/assistant-actions"
import { inOrderScope, orderToCashRows, stateName, type OrderToCashProjection } from "@lumiere/query-hooks/hooks/order-to-cash"
import { matchRecordCommand } from "@lumiere/ui/lib/record-command"
import type { RBACContext } from "@lumiere/ui/lib/rbac-types"
import { farmApiPath, farmRecordId } from "../app/(modules)/farm-batches/farm-batch-model"
import { apiFetch } from "./api-fetch"
import { readCommandResponse, searchAuthoritativeRecord } from "./command-record-search"

const commands = [
  { key: "weighIn", surface: "farm-batches", label: "Record weigh-in", aliases: "weigh flock|weigh batch|weigh-in|weigh in" },
  { key: "flockCosts", surface: "farm-batches", label: "Open flock costs", aliases: "flock costs|batch costs" },
  { key: "creditHold", surface: "distributor", label: "Review credit hold", aliases: "credit hold|credit block" },
  { key: "delivery", surface: "distributor", label: "Review delivery exception", aliases: "delivery exception|delivery issue" },
] as const

type AddonAction = (typeof commands)[number]["key"]
type Scope = { actorId: string; organizationId: number; companyId: number }
type Destination = { href: string; searchOnly?: boolean }

export function canOpenAddonCommand(key: AddonAction, checkPermission: RBACContext["checkPermission"]) {
  const read = (resource: string) => checkPermission(resource, "read").allowed
  if (key === "weighIn") return read("farm_batch") && checkPermission("farm_batch", "write").allowed
  if (key === "flockCosts") return ["farm_batch", "account_move_line", "account_move", "account_account"].every(read)
  // The Distributor worklist requires all four projections before it can show an exception.
  return ["module:inventory", "sale_order", "stock_picking", "account_move", "partner_credit_control"].every(read)
}

export function parseAddonCommand(query: string, t: (key: string, options: { defaultValue: string }) => string) {
  return matchRecordCommand(query, commands.map((command) => {
    const key = `commandPalette.addons.${command.key}`
    const label = t(`${key}.label`, { defaultValue: command.label })
    const aliases = t(`${key}.aliases`, { defaultValue: command.aliases })
    return { ...command, label, aliases: [label, ...command.aliases.split("|"), ...aliases.split("|")] }
  }))
}

function isRow(value: unknown): value is OrderToCashProjection {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

async function responseData(response: Response) {
  if (!response.ok) throw new Error("Distributor exceptions unavailable")
  const body = await readCommandResponse(response)
  if (!body || typeof body !== "object" || !("data" in body)) throw new Error("Invalid exception data")
  return body.data
}

// A masked sale ID or state must not look like a missing or incomplete delivery.
function readablePicking(row: OrderToCashProjection): boolean {
  const saleId = row.saleId ?? row.sale_id
  return !!parseRecordId(row.id) && ("saleId" in row || "sale_id" in row) &&
    (saleId == null || !!parseStrictU64(saleId)) && !!stateName(row.state) &&
    typeof (row.isReturn ?? row.is_return) === "boolean"
}

// A label match identifies an order. Only the live, scoped worklist projection
// can establish whether it still has the requested issue.
async function distributorTarget(
  key: "creditHold" | "delivery",
  reference: string,
  scope: Scope,
  signal: AbortSignal,
  fetcher: typeof apiFetch,
): Promise<Destination | null> {
  const { companyId, organizationId } = scope
  const search = { href: `/distributor?${new URLSearchParams({ q: reference })}`, searchOnly: true }
  const found = await searchAuthoritativeRecord("sale-orders", companyId, { label: reference }, signal, fetcher)
  // The bounded search may report an empty result for a truncated candidate window.
  if (found.status !== "match") return search

  const init = { signal, cache: "no-store" } as const
  const order = await responseData(await fetcher(`/api/authoritative/sale-orders/${found.id}?companyId=${companyId}`, init))
  const owner = { companyId: BigInt(companyId), organizationId: BigInt(organizationId) }
  if (!isRow(order) || !inOrderScope(order, owner) || parseRecordId(order.id)?.toString() !== found.id ||
      !["sale", "done"].includes(stateName(order.state)) ||
      typeof order.reference !== "string" || order.reference.toLowerCase() !== reference.toLowerCase()) return null

  const credit = key === "creditHold"
  if (credit && !parseRecordId(order.partnerId ?? order.partner_id)) return null
  const resource = credit ? "partner-credit-holds" : "stock-pickings"
  const maxRows = 200
  const response = await fetcher(`/api/query/${resource}?companyId=${companyId}&limit=${maxRows + 1}`, init)
  const rows = await responseData(response)
  if (!Array.isArray(rows) || !rows.every(isRow)) throw new Error("Invalid exception data")
  if (rows.length > maxRows || (!credit && !rows.every((row) => inOrderScope(row, owner) && readablePicking(row)))) return search
  const [row] = orderToCashRows([order], credit ? [] : rows, [], credit ? rows : [], owner, BigInt(Date.now()) * 1_000n)
  if (!row) return null
  const active = credit ? row.exceptions.includes("credit_hold") : row.stage === "to_deliver"
  return active ? { href: distributorExceptionHref(companyId, row.orderId) } : null
}

export async function readAddonTarget(
  key: AddonAction,
  reference: string,
  scope: Scope,
  signal: AbortSignal,
  fetcher: typeof apiFetch = apiFetch,
): Promise<Destination | null> {
  signal.throwIfAborted()
  const distributor = key === "creditHold" || key === "delivery"
  if (!reference || new TextEncoder().encode(reference).length > (distributor ? 160 : 128) || /\p{Cc}/u.test(reference)) return null
  if (distributor) return distributorTarget(key, reference, scope, signal, fetcher)

  const companyId = String(scope.companyId)
  const response = await fetcher(farmApiPath(companyId, "/resolve", { reference }), { signal, cache: "no-store" })
  if (response.status === 404) return null
  if (!response.ok) throw new Error("Farm batch unavailable")
  const recordId: unknown = (await response.json()).data?.id
  if (!farmRecordId(recordId)) throw new Error("Invalid farm batch")
  const href = assistantActionHref({
    version: 1,
    scope: { actorId: scope.actorId, organizationId: String(scope.organizationId), companyId },
    recordId,
    ...(key === "weighIn"
      ? { kind: "prepare_workflow", capabilityKey: "farm.batch.weigh_in" }
      : { kind: "open_record", capabilityKey: "farm.batch.costs" }),
  })
  return href ? { href } : null
}
