import type { ImportEntityOption } from "./import-entities"
import { productTermKey, type ProductVocabulary, type VocabularyEntry } from "./product-vocabulary"
import {
  activeContactInScope,
  contactIdentityKeys,
  contactMatchFields,
  type ContactScope,
} from "@lumiere/erp-shared/contact-matching"
import { productSkus } from "@lumiere/erp-shared/product-matching"
import { parseRecordId } from "@lumiere/erp-shared/u64"

export type ImportDuplicateReason =
  | "sku"
  | "barcode"
  | "email"
  | "external_ref"
  | "name_phone"
  | "name"
  | "conflict"
  | "unverified"
  | "multiple"
  | "missing_id"
  | "vocabulary"
  | "repeated_sku"

export type ImportDuplicateField = keyof Evidence

export type ImportDuplicateMatch = {
  rowIndex: number
  /** Only a single, verified match has a usable target. */
  existingId: string
  candidateIds: string[]
  confidence: "exact" | "weak" | "conflict" | "ambiguous"
  matchReason: ImportDuplicateReason
  matchField?: ImportDuplicateField
  vocabulary?: VocabularyEntry & { revision: number }
  previewValues: Record<string, unknown>
}

export type ImportDuplicateAction = "review" | "skip" | "import" | "update"

export type ImportDuplicateRowState = {
  rowIndex: number
  match: ImportDuplicateMatch
  action: ImportDuplicateAction
}

type QueryRow = Record<string, unknown>

function isVendorContact(row: QueryRow): boolean {
  const vendor = row.isVendor ?? row.is_vendor ?? row.isSupplier ?? row.is_supplier
  return vendor === true || vendor === "true" || vendor === 1
}

function databaseId(value: unknown): string | null {
  return parseRecordId(value)?.toString() ?? null
}

// Keep non-SKU identifiers literal. Null marks malformed or contradictory evidence.
function identifier(row: QueryRow, keys: string[], id = false): string | null {
  let result = ""
  for (const key of keys) {
    const raw = row[key]
    if (raw == null || (typeof raw === "string" && !raw.trim())) continue
    const value = id ? databaseId(raw) : typeof raw === "string" ? raw.trim() : null
    if (!value || /^unknown$/i.test(value) || (result && result !== value)) return null
    result = value
  }
  return result
}

function organization(row: QueryRow): string | null {
  return identifier(row, ["organizationId", "organization_id"], true)
}

/** A masked or stale snapshot cannot prove that the selected organization has no matches. */
export function catalogInOrganization(records: QueryRow[], organizationId: bigint): boolean {
  const expected = String(organizationId)
  return records.every((row) => row != null && organization(row) === expected)
}

function evidence(row: QueryRow, product: boolean, sku: string | null) {
  const { name, email, phone } = contactMatchFields(row)
  return {
    record: identifier(
      row,
      product ? ["id", "productId", "product_id"] : ["id", "contactId", "contact_id"],
      true,
    ),
    organization: organization(row),
    company: identifier(row, ["companyId", "company_id"], true),
    name,
    email: product ? "" : email,
    phone: product ? "" : phone,
    ref: product ? "" : identifier(row, ["ref", "externalRef", "external_ref"]),
    sku,
    barcode: product ? identifier(row, ["barcode"]) : "",
    variantId: product
      ? identifier(row, ["variantId", "variant_id", "productVariantId", "product_variant_id"], true)
      : "",
    variant: product ? identifier(row, ["variant", "variantName", "variant_name"]) : "",
    pack: product ? identifier(row, ["packSize", "pack_size"]) : "",
    cut: product ? identifier(row, ["cut"]) : "",
    unit: product ? identifier(row, ["uomId", "uom_id"], true) : "",
  }
}

type Evidence = ReturnType<typeof evidence>
type Candidate = { id: string; fields: Evidence; skus: Set<string>; inactive: boolean }

// A name is enough for review. Company, variant and phone alone are not identities.
function lookupKeys(fields: Evidence, skus: Set<string>): string[] {
  const keys = contactIdentityKeys(fields).map(({ key }) => key)
  for (const key of skus) keys.push("sku:" + key)
  for (const field of ["barcode", "ref", "name"] as const) {
    if (fields[field]) keys.push(`${field}:${fields[field]}`)
  }
  return keys
}

function assessMatch(
  source: Evidence,
  existing: Evidence,
  product: boolean,
  alias: boolean,
): Pick<ImportDuplicateMatch, "confidence" | "matchReason" | "matchField"> {
  let incomplete: ImportDuplicateField | undefined
  for (const field of Object.keys(source) as ImportDuplicateField[]) {
    const incoming = source[field]
    const stored = existing[field]
    // A changed product label may describe a different cut, pack or other qualifier.
    if (field === "name" && (!product || alias) && incoming !== null && stored !== null) continue
    if (incoming === null || stored === null || (incoming && stored && incoming !== stored)) {
      return { confidence: "conflict", matchReason: "conflict", matchField: field }
    }
    if (incoming && !stored) incomplete ??= field
  }
  if (incomplete) return { confidence: "weak", matchReason: "unverified", matchField: incomplete }
  // An alias can explain a different label. It can never confirm product identity.
  if (alias) return { confidence: "weak", matchReason: "vocabulary" }
  if (source.sku) return { confidence: "exact", matchReason: "sku" }
  if (source.barcode) return { confidence: "exact", matchReason: "barcode" }
  if (source.email) return { confidence: "exact", matchReason: "email" }
  if (source.ref) return { confidence: "exact", matchReason: "external_ref" }
  if (source.name && source.phone) return { confidence: "exact", matchReason: "name_phone" }
  return { confidence: "weak", matchReason: "name" }
}

export function detectImportDuplicates(args: {
  entity: ImportEntityOption
  previewRows: Record<string, unknown>[]
  mapping: Record<string, string>
  scope: ContactScope
  contacts?: QueryRow[]
  products?: QueryRow[]
  vocabulary?: ProductVocabulary
}): ImportDuplicateMatch[] {
  const kind = args.entity.duplicateKind ?? args.entity.tableName
  if (kind !== "contact" && kind !== "vendor" && kind !== "product") return []

  const product = kind === "product"
  const vocabulary =
    product &&
    args.vocabulary?.organizationId === String(args.scope.organizationId) &&
    args.vocabulary.companyId === String(args.scope.companyId)
      ? args.vocabulary
      : undefined
  // Track only approved IDs. Undefined means unseen, null means hidden or ambiguous.
  const targetsById = new Map<string, Candidate | null | undefined>(
    vocabulary?.entries.map(({ productId }) => [productId, undefined]),
  )
  const index = new Map<string, Candidate[]>()
  // import_product_variant_csv inserts variants without updating template counters.
  // Template reads can prove a match, never that a variant SKU is free.
  const variantsUnverified = product && !!args.products?.length
  for (const row of (product ? args.products : args.contacts) ?? []) {
    if (!product && !activeContactInScope(row, args.scope)) continue
    if (kind === "vendor" && !isVendorContact(row)) continue
    const skus = product ? productSkus(row) : { keys: new Set<string>(), invalid: false }
    const fields = evidence(row, product, skus.invalid ? null : ([...skus.keys][0] ?? ""))
    if (product && fields.organization !== String(args.scope.organizationId)) continue
    const candidate = {
      id: databaseId(row.id) ?? "",
      fields,
      skus: skus.keys,
      inactive: row.active === false,
    }
    if (vocabulary && targetsById.has(candidate.id)) {
      const { id, fields } = candidate
      const visible =
        row.active === true &&
        fields.record === id &&
        fields.organization === vocabulary.organizationId &&
        (fields.company === "" || fields.company === vocabulary.companyId)
      targetsById.set(id, visible && targetsById.get(id) === undefined ? candidate : null)
    }
    for (const key of lookupKeys(candidate.fields, candidate.skus)) {
      const bucket = index.get(key)
      if (bucket) bucket.push(candidate)
      else index.set(key, [candidate])
    }
  }

  // A published entry may refer to a renamed or archived product. Never surface
  // a dictionary target or label without a unique current catalog row.
  const aliases = new Map<
    string,
    { candidate: Candidate; evidence: NonNullable<ImportDuplicateMatch["vocabulary"]> }
  >()
  if (vocabulary && vocabulary.revision > 0) {
    for (const entry of vocabulary.entries) {
      const candidate = targetsById.get(entry.productId)
      if (!candidate?.fields.name || productTermKey(candidate.fields.name) !== productTermKey(entry.label))
        continue
      aliases.set(productTermKey(entry.term), {
        candidate,
        evidence: { ...entry, revision: vocabulary.revision },
      })
    }
  }

  const matches: ImportDuplicateMatch[] = []
  const mapping = Object.entries(args.mapping)
  const targets = new Set(Object.values(args.mapping))
  const skuCounts = new Map<string, number>()
  const rows = args.previewRows.map((row) => {
    const mapped = { ...row }
    for (const [source, target] of mapping) {
      // A raw header redirected to another field is no longer evidence for its original meaning.
      if (targets.has(source)) continue
      delete mapped[source]
      // An explicit null is a blank normalized value. Never treat another target as raw input.
      if (target && !Object.hasOwn(mapped, target) && Object.hasOwn(row, source)) mapped[target] = row[source]
    }
    const skus = product ? productSkus(mapped) : { keys: new Set<string>(), invalid: false }
    const sku = skus.invalid || skus.keys.size > 1 ? null : ([...skus.keys][0] ?? "")
    for (const key of skus.keys) skuCounts.set(key, (skuCounts.get(key) ?? 0) + 1)
    return { fields: evidence(mapped, product, sku), keys: skus.keys }
  })
  rows.forEach(({ fields, keys }, rowIndex) => {
    const candidates = new Set(lookupKeys(fields, keys).flatMap((key) => index.get(key) ?? []))
    const alias =
      aliases.size &&
      fields.name &&
      (fields.organization === "" || fields.organization === vocabulary?.organizationId) &&
      (fields.company === "" || fields.company === vocabulary?.companyId)
        ? aliases.get(productTermKey(fields.name))
        : undefined
    if (alias) candidates.add(alias.candidate)

    // Rank the SKU owner first. Retain all competing evidence for review.
    const skuIds = new Set(
      Array.from(candidates)
        .filter((candidate) => fields.sku && candidate.skus.has(fields.sku))
        .map((candidate) => candidate.id),
    )
    const candidateIds = [
      ...new Set(Array.from(candidates, (candidate) => candidate.id).filter(Boolean)),
    ].sort((a, b) => Number(skuIds.has(b)) - Number(skuIds.has(a)) || a.localeCompare(b, "en"))
    const base = {
      rowIndex,
      previewValues: args.previewRows[rowIndex],
      candidateIds,
      ...(alias && { vocabulary: alias.evidence }),
    }
    if (fields.sku === null) {
      matches.push({
        ...base,
        confidence: "conflict",
        existingId: "",
        matchReason: "conflict",
        matchField: "sku",
      })
      return
    }
    if (fields.sku && (skuCounts.get(fields.sku) ?? 0) > 1) {
      matches.push({ ...base, confidence: "conflict", existingId: "", matchReason: "repeated_sku" })
      return
    }
    if (!candidates.size) {
      if (fields.sku && variantsUnverified) {
        matches.push({
          ...base,
          confidence: "weak",
          existingId: "",
          matchReason: "unverified",
          matchField: "variantId",
        })
      }
      return
    }
    if (candidates.size !== 1 || candidateIds.length !== 1) {
      matches.push({
        ...base,
        confidence: "ambiguous",
        existingId: "",
        matchReason: candidates.size > 1 ? "multiple" : "missing_id",
      })
      return
    }

    const [candidate] = candidates
    const existing =
      fields.sku && candidate.skus.has(fields.sku) && candidate.fields.sku !== null
        ? { ...candidate.fields, sku: fields.sku }
        : candidate.fields
    const match = assessMatch(fields, existing, product, !!alias)
    if (match.matchReason === "sku" && candidate.inactive) {
      matches.push({
        ...base,
        confidence: "weak",
        existingId: "",
        matchReason: "unverified",
        matchField: "record",
      })
      return
    }
    matches.push({ ...base, ...match, existingId: match.confidence === "exact" ? candidate.id : "" })
  })
  return matches
}

export function defaultDuplicateActions(matches: ImportDuplicateMatch[]): ImportDuplicateRowState[] {
  // There is no authorized variant SKU projection. Never discard an input row implicitly.
  return matches.map((match) => ({ rowIndex: match.rowIndex, match, action: "review" }))
}
