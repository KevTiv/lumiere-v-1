/**
 * Pure contact normalization primitives shared by CRM duplicate detection
 * and import duplicate detection. Mirrors the Rust `crm/duplicate.rs` field
 * precedence: phone first, mobile fallback when phone is blank.
 */

import type { RowValueMap } from "./row-values"
import { parseRecordId } from "./u64"

export function norm(value: unknown): string {
  return String(value ?? "")
    .trim()
    .toLowerCase()
}

export function rowId(row: RowValueMap): string {
  return String(row.id ?? "")
}

export function rowEmail(row: RowValueMap): string {
  return norm(row.email ?? row.emailFrom ?? row.email_from)
}

/**
 * Phone normalization with mobile fallback.
 *
 * Tries `phone` / `phoneNumber` / `phone_number` first. If the result is
 * blank, falls back to `mobile`. This matches the Rust `contact_phone`
 * reference in `spacetimedb/src/crm/duplicate.rs`.
 */
export function rowPhone(row: RowValueMap): string {
  const phone = norm(row.phone ?? row.phoneNumber ?? row.phone_number)
  if (phone) return phone
  return norm(row.mobile)
}

export function rowName(row: RowValueMap): string {
  return norm(row.name ?? row.displayName ?? row.display_name)
}

export type ContactScope = {
  organizationId: bigint
  companyId: bigint
}

/** Both readers must agree with the CRM reducer before indexing any identity. */
export function activeContactInScope(row: RowValueMap, scope: ContactScope): boolean {
  return (
    row.deletedAt == null &&
    row.deleted_at == null &&
    row.mergeTargetId == null &&
    row.merge_target_id == null &&
    matchesScope(row.companyId, row.company_id, scope.companyId) &&
    matchesScope(row.organizationId, row.organization_id, scope.organizationId)
  )
}

function matchesScope(camel: unknown, snake: unknown, expected: bigint): boolean {
  if (camel == null && snake == null) return false
  return (
    (camel == null || parseRecordId(camel) === expected) &&
    (snake == null || parseRecordId(snake) === expected)
  )
}

function contactText(row: RowValueMap, aliases: string[], read: (row: RowValueMap) => string) {
  if (aliases.some((key) => row[key] != null && typeof row[key] !== "string")) return null
  const value = read(row)
  return value === "unknown" ? null : value
}

export function contactMatchFields(row: RowValueMap) {
  return {
    name: contactText(row, ["name", "displayName", "display_name"], rowName),
    email: contactText(row, ["email", "emailFrom", "email_from"], rowEmail),
    phone: contactText(row, ["phone", "phoneNumber", "phone_number", "mobile"], rowPhone),
  }
}

/** Order matters when both keys match. A bare name is only an import suggestion. */
export function contactIdentityKeys({ name, email, phone }: ReturnType<typeof contactMatchFields>) {
  const keys: { key: string; reason: "email" | "name_phone" }[] = []
  if (email) keys.push({ key: "email:" + email, reason: "email" })
  if (name && phone) keys.push({ key: "name_phone:" + JSON.stringify([name, phone]), reason: "name_phone" })
  return keys
}
