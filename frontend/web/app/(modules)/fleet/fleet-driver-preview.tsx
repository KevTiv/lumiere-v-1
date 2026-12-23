"use client";

import { useQuery } from "@tanstack/react-query";
import { useErpSession } from "@lumiere/erp-session";
import { parseRecordId } from "@lumiere/erp-shared/u64";
import { useTranslation } from "@lumiere/i18n";
import { HistoryFieldDiff } from "@lumiere/ui/entity-views/history-field-diff";
import type { EntityRow } from "@lumiere/ui/lib/entity-view-types";
import { useRBAC } from "@lumiere/ui/lib/rbac-context";
import { apiFetch } from "@/lib/api-fetch";
import { fleetCompanyRows, fleetVehicleChoiceLabel } from "./fleet-workspace";
import type { useFleetWorkspace } from "./use-fleet-workspace";

type Workspace = Pick<ReturnType<typeof useFleetWorkspace>,
  "assignmentReady" | "orgId" | "company" | "vehicles" | "employeeChoices">;

function employeeLabel(rows: EntityRow[], id: bigint): string | undefined {
  const employee = rows.find(row => parseRecordId(row.id) === id);
  if (!employee) return;
  const name = String(employee.name ?? employee.display_name ?? employee.displayName ?? "").trim();
  return name ? `#${id} · ${name}` : `#${id}`;
}

/** The list's free-text driver_name is independent of the employee assignment.
 * The authorized detail projection supplies driver_id when it can be read. */
export function FleetDriverPreview({ workspace, values }: {
  workspace: Workspace;
  values: { vehicle_id?: unknown; driver_id?: unknown };
}) {
  const { identity, organizationId } = useErpSession();
  const { permissionsReady, checkPermission } = useRBAC();
  const { t } = useTranslation();
  const { assignmentReady, orgId, company, vehicles, employeeChoices } = workspace;
  const vehicleId = parseRecordId(values.vehicle_id);
  const nextId = values.driver_id === "unassigned" ? null : parseRecordId(values.driver_id);
  const vehicle = vehicleId && vehicles.find(row => parseRecordId(row.id) === vehicleId);
  const next = nextId === null ? t("common.none") : nextId && employeeLabel(employeeChoices, nextId);
  const enabled = Boolean(identity && parseRecordId(organizationId) === orgId && company && vehicle && next && assignmentReady &&
    permissionsReady && checkPermission("fleet_vehicle", "read").allowed &&
    checkPermission("fleet_vehicle", "write").allowed && checkPermission("hr_employee", "read").allowed);
  const result = useQuery({
    queryKey: ["fleet-vehicles", String(orgId), "assignment", identity, String(company), String(vehicleId)],
    enabled,
    gcTime: 0,
    retry: false,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      const response = await apiFetch(`/api/authoritative/fleet-vehicles/${vehicleId}?companyId=${company}`, {
        cache: "no-store", signal,
      });
      if (!response.ok) return null;
      const { data } = await response.json() as { data?: EntityRow };
      if (!data || parseRecordId(data.id) !== vehicleId || !fleetCompanyRows([data], orgId, company).length) return null;
      const raw = "driver_id" in data ? data.driver_id : data.driverId;
      if (raw === null) return { driverId: null };
      const driverId = parseRecordId(raw);
      return driverId ? { driverId } : null;
    },
  });
  if (enabled && result.isFetching) return <p role="status">{t("common.loading")}</p>;
  const unavailable = <p role="status" className="text-sm text-muted-foreground">{t("fleet.lifecycle.assignments.unavailable")}</p>;
  if (!enabled || !vehicle || !next || !result.isSuccess || !result.data) return unavailable;
  const currentId = result.data.driverId;
  const current = currentId === null ? t("common.none") : employeeLabel(employeeChoices, currentId);
  if (!current) return unavailable;
  if (currentId === nextId) return <p className="text-sm wrap-anywhere">{t("fleet.lifecycle.driver")} · {current}</p>;
  return (
    <HistoryFieldDiff
      beforeLabel={t("recordChanges.before")}
      afterLabel={t("recordChanges.after")}
      fields={[{
        id: "driver_id",
        label: `${t("fleet.lifecycle.assignments.title")} · ${fleetVehicleChoiceLabel(vehicle)}`,
        before: { kind: "value", value: current },
        after: { kind: "value", value: next },
      }]}
    />
  );
}
