import { getRowField, type RowValueMap } from "@lumiere/erp-shared/row-values"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import {
  labelFor,
  operationalInstant,
  scopedById,
  type CompanyScope,
} from "../../../components/operational-followups-model"

interface CapacitySources {
  employees: readonly RowValueMap[]
  snapshots: readonly RowValueMap[]
  allocations?: readonly RowValueMap[]
  projects?: readonly RowValueMap[]
}

interface Booking {
  id: string
  projectId: string
  project: string
  from: number
  to: number
}

function nonnegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

/** Use the authoritative balance. Leave, allocations and booked time already reduce it. */
export function teamCapacity(sources: CapacitySources, scope: CompanyScope) {
  const people = scopedById(sources.employees, scope)
  const projects = scopedById(sources.projects ?? [], scope)
  const byEmployee = new Map<bigint, Booking[]>()
  const byResource = new Map<bigint, Booking[]>()
  for (const [id, row] of scopedById(sources.allocations ?? [], scope)) {
    if (row.active !== true) continue
    const employeeId = parseStrictU64(getRowField(row, "employeeId"))
    const resourceId = parseStrictU64(getRowField(row, "resourceId"))
    const projectId = parseStrictU64(getRowField(row, "projectId"))?.toString()
    const project = projectId ? projects.get(projectId) : undefined
    const from = operationalInstant(getRowField(row, "dateFrom"))
    const to = operationalInstant(getRowField(row, "dateTo"))
    if (!project || !projectId || !from || !to || to < from) continue
    const booking = { id, projectId, project: labelFor(project, "name", projectId), from, to }
    for (const [key, index] of [
      [employeeId, byEmployee],
      [resourceId, byResource],
    ] as const) {
      if (!key) continue
      const linked = index.get(key) ?? []
      linked.push(booking)
      index.set(key, linked)
    }
  }
  const snapshots = [...scopedById(sources.snapshots, scope)]
    .flatMap(([id, row]) => {
      const employeeId = parseStrictU64(getRowField(row, "employeeId"))
      const resourceId = parseStrictU64(getRowField(row, "resourceId"))
      const employee = employeeId ? people.get(String(employeeId)) : undefined
      const remaining = getRowField(row, "remainingHours")
      if (!employee || !employeeId || typeof remaining !== "number" || !Number.isFinite(remaining)) return []
      const start = operationalInstant(getRowField(row, "periodStart"))
      const end = operationalInstant(getRowField(row, "periodEnd"))
      const available = getRowField(row, "availableHours")
      const capacity =
        typeof available === "number" && Number.isFinite(available) && available > 0 ? available : null
      const allocated = getRowField(row, "allocatedHours")
      const leave = getRowField(row, "leaveHours")
      const actual = getRowField(row, "actualHours")
      const calendar = parseStrictU64(getRowField(row, "calendarId"))
      const verified =
        capacity !== null &&
        calendar &&
        nonnegative(allocated) &&
        nonnegative(leave) &&
        nonnegative(actual) &&
        Math.abs(capacity - leave - allocated - actual - remaining) < 1e-8
          ? { calendar, allocated }
          : null
      const bookings = new Map<string, Booking>()
      if (start && end && end >= start) {
        const linked = [
          ...(byEmployee.get(employeeId) ?? []),
          ...(resourceId ? (byResource.get(resourceId) ?? []) : []),
        ]
        for (const item of linked) {
          if (item.from <= end && item.to >= start) {
            bookings.set(item.id, item)
          }
        }
      }
      return [
        {
          id,
          employeeId,
          resourceId,
          verified,
          employee: labelFor(employee, "name", String(employeeId)),
          start,
          end,
          remaining,
          capacity,
          bookings: [...bookings.values()],
        },
      ]
    })
    .sort((a, b) => a.remaining - b.remaining || a.employee.localeCompare(b.employee))
  return {
    overloaded: snapshots.filter((row) => row.remaining < 0),
    available: snapshots.filter((row) => row.remaining > 0),
    booked: snapshots.filter((row) => row.remaining === 0),
  }
}

type Work = ReturnType<typeof teamCapacity>
type Snapshot = Work["overloaded"][number]

/** A single hypothetical move within a verified period. Never pool overlapping snapshots or move logged time. */
export function reassignmentPreview(source: Snapshot, work: Work) {
  const hours = -source.remaining
  if (
    !source.verified ||
    hours <= 0 ||
    hours > source.verified.allocated ||
    !source.bookings.length ||
    !source.start ||
    !source.end ||
    source.end < source.start
  )
    return null
  const period = [...work.available, ...work.overloaded, ...work.booked].filter(
    (row) => row.start === source.start && row.end === source.end,
  )
  const employees = new Set<bigint>()
  const duplicates = new Set<bigint>()
  for (const row of period) {
    if (employees.has(row.employeeId)) duplicates.add(row.employeeId)
    employees.add(row.employeeId)
  }
  if (duplicates.has(source.employeeId)) return null
  const candidate = period.find(
    (row) =>
      row.employeeId !== source.employeeId &&
      (!source.resourceId || row.resourceId !== source.resourceId) &&
      !duplicates.has(row.employeeId) &&
      row.verified?.calendar === source.verified?.calendar &&
      row.remaining >= hours,
  )
  return candidate ? { employee: candidate.employee, hours, remaining: candidate.remaining - hours } : null
}
