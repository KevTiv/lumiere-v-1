import { parseStrictU64 } from "@lumiere/erp-shared/u64";

const requestTypes = new Map([
  ["payroll_export", "Payroll export"],
  ["calendar_sync", "Calendar sync"],
  ["e_invoice", "E-invoice"],
]);

type IntentProjection = {
  [K in
    | "status"
    | "payload"
    | "intentType"
    | "intent_type"
    | "projectId"
    | "project_id"
    | "idempotencyKey"
    | "idempotency_key"
    | "attemptCount"
    | "attempt_count"
    | "lastError"
    | "last_error"
    | "appliedAt"
    | "applied_at"
    | "resultRef"
    | "result_ref"]?: unknown;
};

/** Project integrations have no verified receipt source yet. Even historical
 * "applied" values without a visible stub can come from the old worker.
 * Only project safe display fields, never provider errors, payloads or refs.
 */
export function projectIntegrationRow(row: IntentProjection) {
  const type = row.intentType ?? row.intent_type;
  const key = row.idempotencyKey ?? row.idempotency_key;
  const attempts = row.attemptCount ?? row.attempt_count;
  const error = row.lastError ?? row.last_error;
  const unsent =
    row.status === "unavailable" &&
    (attempts == null || parseStrictU64(attempts) === 0n) &&
    (error == null || error === "provider_unavailable") &&
    (row.appliedAt ?? row.applied_at) == null &&
    (row.resultRef ?? row.result_ref) == null;

  return {
    intentType: typeof type === "string" ? requestTypes.get(type) : undefined,
    projectId: parseStrictU64(row.projectId ?? row.project_id),
    idempotencyKey: typeof key === "string" ? key : undefined,
    status: unsent ? "Provider unavailable" : "Review required",
    result: unsent ? "Saved without sending" : "Delivery unverified",
  };
}
