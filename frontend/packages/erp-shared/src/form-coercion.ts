/**
 * Shared parsing for form values → SpacetimeDB-friendly scalars.
 *
 * Strict u64 ID parsing lives in `./u64` — this file re-exports compatibility
 * entry points so existing callers don't break.
 */

import type { Timestamp } from "spacetimedb"

import { stbTimestampFromDate } from "./stb-timestamp"
import { parseStrictU64, parseDelimitedU64Ids } from "./u64"

export { parseStrictU64, scalarToU64, parseDelimitedU64Ids } from "./u64"

/** Unwrap the wire representation of `Option::Some`, leaving every other value intact. */
export function unwrapSome(value: unknown): unknown {
  if (
    value != null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === 1 &&
    Object.prototype.hasOwnProperty.call(value, "some")
  ) {
    return (value as { some: unknown }).some
  }
  return value
}

/** Existing cell readers treat absent values as empty strings. */
export function trimmedCellText(value: unknown): string {
  const raw = unwrapSome(value)
  return raw == null ? "" : String(raw).trim()
}

/** Only a scalar or one Some-wrapped scalar can provide text. */
export function optionalTrimmedString(value: unknown): string | undefined {
  const unwrapped = unwrapSome(value)
  if (
    typeof unwrapped !== "string" &&
    typeof unwrapped !== "number" &&
    typeof unwrapped !== "boolean" &&
    typeof unwrapped !== "bigint"
  ) return undefined
  const trimmed = String(unwrapped).trim()
  return trimmed === "" ? undefined : trimmed
}

export function requiredTrimmedString(value: unknown): string | null {
  return optionalTrimmedString(value) ?? null
}

/** Commas delimit fields. Spaces inside a phrase remain part of that field. */
export function commaSeparatedList(value: unknown): string[] {
  return String(value ?? "").split(",").map((item) => item.trim()).filter(Boolean)
}

export function finiteNumberFromForm(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

export function stringArrayFromForm(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((s) => String(s).trim()).filter(Boolean)
  const s = String(raw ?? "").trim()
  if (!s) return []
  return s.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean)
}

export function optionalTimestampFromForm(v: unknown): Timestamp | undefined {
  if (v == null || String(v).trim() === "") return undefined
  const d = new Date(String(v))
  if (Number.isNaN(d.getTime())) return undefined
  return stbTimestampFromDate(d)
}

export function requiredTimestampFromForm(v: unknown): Timestamp | null {
  return optionalTimestampFromForm(v) ?? null
}

/** Read the first present form value, supporting camelCase and snake_case fields. */
export function formValue(formData: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    const value = formData[key]
    if (value != null) return value
  }
  return undefined
}

/** Parse an optional non-negative u64 form value. Returns undefined when absent or invalid. */
export function optionalBigIntU64(v: unknown): bigint | undefined {
  return parseStrictU64(v)
}

/** Parse a required non-negative integer form value, returning null when absent or invalid. */
export function nullableBigIntU64(value: unknown): bigint | null {
  return parseStrictU64(unwrapSome(value)) ?? null
}

/** Multi-select or comma-separated tag / id lists from forms. */
export function u64IdArrayFromForm(raw: unknown): bigint[] {
  if (raw == null || raw === '') return []
  if (Array.isArray(raw)) {
    return raw
      .map((x) => parseStrictU64(x))
      .filter((x): x is bigint => x !== undefined)
  }
  return parseDelimitedU64Ids(raw)
}
