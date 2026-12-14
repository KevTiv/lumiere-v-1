interface IdentityWire {
  toHex?: unknown
  __identity__?: unknown
  hex?: unknown
  Hex?: unknown
  some?: unknown
}

/** Accept canonical HTTP identities and SDK values without treating numeric user ids as identities. */
export function identityHex(value: unknown, depth = 0): string | undefined {
  if (depth > 4) return undefined
  if (typeof value === "string") {
    const hex = value.trim().replace(/^0x/i, "").toLowerCase()
    return /^[0-9a-f]{64}$/.test(hex) ? hex : undefined
  }
  if (value && typeof value === "object") {
    const record = value as IdentityWire
    if (typeof record.toHex === "function") {
      return identityHex(record.toHex.call(value), depth + 1)
    }
    return identityHex(record.__identity__ ?? record.hex ?? record.Hex ?? record.some, depth + 1)
  }
  return undefined
}
