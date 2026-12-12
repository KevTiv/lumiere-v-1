import { deliveryProjectId, projectDeliveryState, type DeliveryProjection, type DeliveryScope } from "@lumiere/query-hooks/hooks/project-delivery";
import type { TFunction } from "i18next";

const requestTypes = new Map([
  ["payroll_export", "Payroll export"],
  ["calendar_sync", "Calendar sync"],
  ["e_invoice", "E-invoice"],
]);

/** Use a fixed display projection. Never render payloads, errors, or receipt references. */
export function projectIntegrationRow(row: DeliveryProjection, scope?: DeliveryScope, t?: TFunction) {
  const type = row.intentType ?? row.intent_type;
  const key = row.idempotencyKey ?? row.idempotency_key;
  const fields = {
    intentType: typeof type === "string" ? requestTypes.get(type) : undefined,
    projectId: deliveryProjectId(row),
    idempotencyKey: typeof key === "string" ? key : undefined,
  };
  const message = (key: string, text: string) => t?.(`projects.delivery.${key}`, { defaultValue: text }) ?? text;
  switch (projectDeliveryState(row, scope)) {
    case "unsent":
      return {
        ...fields,
        status: (row.lastError ?? row.last_error) === "provider_unavailable"
          ? "Provider unavailable"
          : message("notSent", "Not sent"),
        result: message("saved", "Saved without sending"),
      };
    case "queued":
      return { ...fields, status: message("queued", "Queued"), result: message("waiting", "Awaiting pickup") };
    case "claimed":
      return { ...fields, status: message("claimed", "Processing"), result: message("checking", "Checking provider acceptance") };
    case "verified":
      return { ...fields, status: message("verified", "Verified"), result: message("accepted", "Provider accepted") };
    case "review":
      return { ...fields, status: message("review", "Review required"), result: message("unverified", "Delivery unverified") };
  }
}
