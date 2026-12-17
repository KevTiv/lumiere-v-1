export const HR_STP_PROVIDER_UNAVAILABLE =
  "STP submission is unavailable because no provider adapter is configured. No integration intent was created."

/** Match the native HR intent kind normalization before creating any pending intent. */
export function hrIntegrationUnavailableReason(intentKind: string): string | undefined {
  return intentKind.trim().toLowerCase() === "stp" ? HR_STP_PROVIDER_UNAVAILABLE : undefined
}
