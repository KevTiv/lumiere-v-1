export function readableText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const cleaned = value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").trim().slice(0, 180)
  return cleaned || undefined
}

export function markdown(text: string): string {
  return text.replace(/[\\`*_{}\[\]()<>#+.!|]/g, "\\$&")
}
