export function unwrapSome(value: unknown): unknown {
  if (value != null && typeof value === "object" && !Array.isArray(value)) {
    if ("some" in value) return (value as { some: unknown }).some
    if ("none" in value && Object.keys(value).length === 1) return null
  }
  return value
}
