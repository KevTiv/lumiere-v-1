import { unwrapSome as optionValue } from "@lumiere/erp-shared/form-coercion"

export function formatWhen(value: unknown): string | null {
  const raw = optionValue(value)
  if (raw == null) return null
  if (typeof raw === "object" && raw !== null && "microsSinceUnixEpoch" in raw) {
    const micros = Number((raw as { microsSinceUnixEpoch: bigint | number }).microsSinceUnixEpoch)
    if (!Number.isFinite(micros) || micros <= 0) return null
    return new Date(micros / 1000).toLocaleString()
  }
  return String(raw)
}
