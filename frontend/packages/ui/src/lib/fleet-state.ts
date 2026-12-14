import {
  fleetInspectionOutcome,
  fleetVehicleStatus,
  type FleetInspectionOutcomeId,
  type FleetVehicleStatusId,
} from "@lumiere/erp-shared/state-registry"
import { fleetInspectionLabels, fleetVehicleLabels } from "@lumiere/i18n/state-labels"
import type { FleetInspectionOutcome } from "@lumiere/query-hooks/hooks/fleet"
import type { TFunction } from "i18next"

// Preserve existing lowercase saved filters and the inspection reducer's wire values.
export function vehicleStatusValue(value: unknown) {
  return fleetVehicleStatus.id(value)?.toLowerCase() as Lowercase<FleetVehicleStatusId> | undefined
}

export function vehicleStatusLabels(t: TFunction) {
  const labels = fleetVehicleLabels.badges(t)
  return {
    active: labels.Active,
    idle: labels.Idle,
    maintenance: labels.Maintenance,
    offline: labels.Offline,
  } satisfies Record<Lowercase<FleetVehicleStatusId>, string>
}

export const vehicleStatusSearch = (query: string) =>
  fleetVehicleLabels.searchValues(query).map((id) => id.toLowerCase())

const inspectionValues = {
  Passed: "passed",
  Failed: "failed",
  AttentionRequired: "attention_required",
} as const satisfies Record<FleetInspectionOutcomeId, FleetInspectionOutcome>

export function inspectionValue(value: unknown) {
  const id = fleetInspectionOutcome.id(value)
  return id && inspectionValues[id]
}

export function inspectionLabels(t: TFunction) {
  const labels = fleetInspectionLabels.badges(t)
  return {
    passed: labels.Passed,
    failed: labels.Failed,
    attention_required: labels.AttentionRequired,
  } satisfies Record<FleetInspectionOutcome, string>
}

export const inspectionSearch = (query: string) =>
  fleetInspectionLabels.searchValues(query).map((id) => inspectionValues[id])
