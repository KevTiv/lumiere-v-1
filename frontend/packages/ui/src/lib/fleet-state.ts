import {
  fleetInspectionOutcome,
  fleetVehicleStatus,
  type FleetInspectionOutcomeId,
  type FleetVehicleStatusId,
} from "@lumiere/erp-shared/state-registry"
import type { FleetInspectionOutcome } from "@lumiere/query-hooks/hooks/fleet"
import type { TFunction } from "i18next"

// Preserve existing lowercase saved filters and the inspection reducer's wire values.
export function vehicleStatusValue(value: unknown) {
  return fleetVehicleStatus.id(value)?.toLowerCase() as Lowercase<FleetVehicleStatusId> | undefined
}

export function vehicleStatusLabels(t: TFunction) {
  return {
    active: t("fleet.workspace.status.active", { defaultValue: "Active" }),
    idle: t("fleet.workspace.status.idle", { defaultValue: "Idle" }),
    maintenance: t("fleet.workspace.status.maintenance", { defaultValue: "Maintenance" }),
    offline: t("fleet.workspace.status.offline", { defaultValue: "Offline" }),
  } satisfies Record<Lowercase<FleetVehicleStatusId>, string>
}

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
  return {
    passed: t("fleet.lifecycle.outcomes.passed"),
    failed: t("fleet.lifecycle.outcomes.failed"),
    attention_required: t("fleet.lifecycle.outcomes.attentionRequired"),
  } satisfies Record<FleetInspectionOutcome, string>
}
