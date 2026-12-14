import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import { manufacturingWorkorderState } from "@lumiere/erp-shared/state-registry"
import { productionPlanningState } from "./manufacturing-order"

type Scoped = { organizationId?: unknown; companyId?: unknown; id?: unknown }
export interface WorkcenterSources {
  organizationId: bigint
  companyId: bigint
  workcenters: readonly (Scoped & { name?: unknown })[]
  productions: readonly (Scoped & { state?: unknown; workorderIds?: unknown })[]
  workorders: readonly (Scoped & {
    state?: unknown
    productionId?: unknown
    workcenterId?: unknown
    durationExpected?: unknown
  })[]
}

type Workload = {
  id: string
  center: string
  pending: number
  ready: number
  progress: number
  minutes: number | null
  orders: Set<string>
}

/** Total planned minutes for work which has not started. Running work has no remaining-time projection. */
export function workcenterBacklog({
  organizationId,
  companyId,
  workcenters,
  productions,
  workorders,
}: WorkcenterSources) {
  if (!organizationId || !companyId) return null
  const scoped = (row: Scoped) =>
    parseStrictU64(row.organizationId) === organizationId && parseStrictU64(row.companyId) === companyId
  const names = new Map<bigint, string>()
  for (const center of workcenters.filter(scoped)) {
    const id = parseStrictU64(center.id)
    if (!id || names.has(id)) return null
    names.set(id, typeof center.name === "string" && center.name.trim() ? center.name : `#${id}`)
  }
  const parents = new Map<bigint, Set<bigint> | null>()
  for (const order of productions.filter(scoped)) {
    const id = parseStrictU64(order.id)
    const state = productionPlanningState(order.state)
    if (!id || parents.has(id) || state === "unknown") return null
    if (state === "excluded") {
      parents.set(id, null)
      continue
    }
    if (!Array.isArray(order.workorderIds)) return null
    const children = new Set<bigint>()
    for (const source of order.workorderIds) {
      const child = parseStrictU64(source)
      if (!child || children.has(child)) return null
      children.add(child)
    }
    parents.set(id, children)
  }
  const groups = new Map<bigint, Workload>()
  const seen = new Set<bigint>()
  for (const work of workorders.filter(scoped)) {
    const parent = parseStrictU64(work.productionId)
    const id = parseStrictU64(work.id)
    if (!parent || !id || seen.has(id)) return null
    seen.add(id)
    const linked = parents.get(parent)
    if (linked === null) continue
    if (!linked?.delete(id)) return null
    const state = manufacturingWorkorderState.id(work.state)
    if (state === "Done" || state === "Cancel") continue
    const center = parseStrictU64(work.workcenterId)
    const name = center && names.get(center)
    if (!center || !name || (state !== "Pending" && state !== "Ready" && state !== "Progress")) return null
    const group: Workload = groups.get(center) ?? {
      id: String(center),
      center: name,
      pending: 0,
      ready: 0,
      progress: 0,
      minutes: 0,
      orders: new Set<string>(),
    }
    if (state === "Pending") group.pending++
    else if (state === "Ready") group.ready++
    else group.progress++
    group.orders.add(String(parent))
    if (state !== "Progress") {
      const minutes = work.durationExpected
      group.minutes =
        group.minutes != null &&
        typeof minutes === "number" &&
        minutes > 0 &&
        Number.isFinite(group.minutes + minutes)
          ? group.minutes + minutes
          : null
    }
    groups.set(center, group)
  }
  for (const missing of parents.values()) if (missing?.size) return null
  return [...groups.values()].sort((a, b) => (b.minutes ?? -1) - (a.minutes ?? -1))
}
