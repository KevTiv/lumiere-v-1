import { inspectionValue } from "@lumiere/ui/lib/fleet-state"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types"
import { fleetMaintenanceEntries } from "./fleet-workspace"

function groupHistory(rows: readonly EntityRow[]) {
  const groups = new Map<string, EntityRow[]>()
  for (const row of rows) {
    const vehicleId = parseStrictU64(row.vehicleId ?? row.vehicle_id)
    if (!vehicleId) return null
    const key = String(vehicleId)
    const group = groups.get(key) ?? []
    group.push(row)
    groups.set(key, group)
  }
  return groups
}

/** Missing dates or tied observations cannot establish which event was last. */
function recent(rows: EntityRow[], inspection = false) {
  const entries = inspection ? fleetMaintenanceEntries([], rows) : fleetMaintenanceEntries(rows, [])
  const [last, previous, third] = entries
  if (entries.length !== rows.length || !last || last.date.getTime() === previous?.date.getTime()) return {}
  return { last, previous: previous?.date.getTime() === third?.date.getTime() ? undefined : previous }
}

/** The closing service charge per kilometre driven since the preceding service. */
function intervalRate({ last, previous }: ReturnType<typeof recent>) {
  if (!last || !previous || previous.id === last.id) return null
  const start = previous.row.odometer_km
  const end = last.row.odometer_km
  const charge = last.row.cost_amount
  const currency = last.row.currency_name
  if (
    typeof start !== "number" ||
    !Number.isFinite(start) ||
    start < 0 ||
    typeof end !== "number" ||
    !Number.isFinite(end) ||
    end <= start ||
    typeof charge !== "number" ||
    !Number.isFinite(charge) ||
    charge < 0 ||
    typeof currency !== "string" ||
    !/^[A-Z]{3}$/.test(currency)
  )
    return null
  const km = end - start
  const perKm = charge / km
  return Number.isFinite(perKm) ? { km, charge, currency, perKm } : null
}

/** Inputs are normalised by useFleetWorkspace and restricted to the active company. */
export function fleetReadiness(
  vehicles: readonly EntityRow[],
  service: readonly EntityRow[],
  inspections: readonly EntityRow[],
) {
  const services = groupHistory(service)
  const checks = groupHistory(inspections)
  return vehicles
    .flatMap((vehicle) => {
      const id = parseStrictU64(vehicle.id)?.toString()
      if (!id) return []
      const history = recent(services?.get(id) ?? [])
      const inspection = recent(checks?.get(id) ?? [], true).last
      const outcome = inspectionValue(inspection?.row.outcome)
      const attention = outcome === "failed" || outcome === "attention_required"
      return [{ id, vehicle, ...history, rate: intervalRate(history), inspection, outcome, attention }]
    })
    .sort((a, b) => Number(b.attention) - Number(a.attention))
}
