import type { ImportEntityOption } from "./import-entities"
import { productTermKey, type ProductVocabulary, type VocabularyEntry } from "./product-vocabulary"
import { rowEmail, rowPhone, rowName } from "@lumiere/erp-shared/contact-matching"
import { parseStrictU64 } from "@lumiere/erp-shared/u64"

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
  // The form parser allows separators. A stored record ID must be canonical.
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "bigint") return null
  if (typeof value === "string" && !/^[1-9]\d{0,19}$/.test(value)) return null
  const parsed = parseStrictU64(value)
  return parsed != null && parsed > 0n ? String(parsed) : null
}

// Keep codes literal, including case and leading zeroes. Null marks malformed
// or contradictory evidence. Blank optional fields carry no evidence.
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

function textField(row: QueryRow, aliases: string[], read: (row: QueryRow) => string) {
  if (aliases.some((key) => row[key] != null && typeof row[key] !== "string")) return null
  const value = read(row)
  return value === "unknown" ? null : value
}

function evidence(row: QueryRow, product: boolean) {
  return {
    record: identifier(row, product ? ["id", "productId", "product_id"] : ["id", "contactId", "contact_id"], true),
    organization: identifier(row, ["organizationId", "organization_id"], true),
    company: identifier(row, ["companyId", "company_id"], true),
    name: textField(row, ["name", "displayName", "display_name"], rowName),
    email: product ? "" : textField(row, ["email", "emailFrom", "email_from"], rowEmail),
    phone: product ? "" : textField(row, ["phone", "phoneNumber", "phone_number", "mobile"], rowPhone),
    ref: product ? "" : identifier(row, ["ref", "externalRef", "external_ref"]),
    sku: product
      ? identifier(row, ["internalReference", "internal_reference", "defaultCode", "default_code", "code", "sku"])
      : "",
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
type Candidate = { id: string; fields: Evidence }

// A name is enough for review. Company, variant and phone alone are not identities.
function lookupKeys(fields: Evidence): string[] {
  const keys: string[] = []
  for (const field of ["sku", "barcode", "email", "ref", "name"] as const) {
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
  contacts?: QueryRow[]
  products?: QueryRow[]
  vocabulary?: ProductVocabulary
}): ImportDuplicateMatch[] {
  const kind = args.entity.duplicateKind ?? args.entity.tableName
  if (kind !== "contact" && kind !== "vendor" && kind !== "product") return []

  const product = kind === "product"
  const vocabulary = product ? args.vocabulary : undefined
  // Track only approved IDs. Undefined means unseen, null means hidden or ambiguous.
  const targetsById = new Map<string, Candidate | null | undefined>(
    vocabulary?.entries.map(({ productId }) => [productId, undefined]),
  )
  const index = new Map<string, Candidate[]>()
  for (const row of (product ? args.products : args.contacts) ?? []) {
    if (kind === "vendor" && !isVendorContact(row)) continue
    const candidate = { id: databaseId(row.id) ?? "", fields: evidence(row, product) }
    if (vocabulary && targetsById.has(candidate.id)) {
      const { id, fields } = candidate
      const visible =
        row.active === true &&
        fields.record === id &&
        fields.organization === vocabulary.organizationId &&
        (fields.company === "" || fields.company === vocabulary.companyId)
      targetsById.set(id, visible && targetsById.get(id) === undefined ? candidate : null)
    }
    for (const key of lookupKeys(candidate.fields)) {
      const bucket = index.get(key)
      if (bucket) bucket.push(candidate)
      else index.set(key, [candidate])
    }
  }

  // A published entry may refer to a renamed or archived product. Never surface
  // a dictionary target or label without a unique current catalog row.
  const aliases = new Map<string, { candidate: Candidate; evidence: NonNullable<ImportDuplicateMatch["vocabulary"]> }>()
  if (vocabulary && vocabulary.revision > 0) {
    for (const entry of vocabulary.entries) {
      const candidate = targetsById.get(entry.productId)
      if (!candidate?.fields.name || productTermKey(candidate.fields.name) !== productTermKey(entry.label)) continue
      aliases.set(productTermKey(entry.term), { candidate, evidence: { ...entry, revision: vocabulary.revision } })
    }
  }

  const matches: ImportDuplicateMatch[] = []
  const mapping = Object.entries(args.mapping)
  const targets = new Set(Object.values(args.mapping))
  args.previewRows.forEach((row, rowIndex) => {
    const mapped = { ...row }
    for (const [source, target] of mapping) {
      // A raw header redirected to another field is no longer evidence for its original meaning.
      if (!targets.has(source)) delete mapped[source]
      if (target) mapped[target] ??= row[source]
    }
    const fields = evidence(mapped, product)
    const candidates = new Set(lookupKeys(fields).flatMap((key) => index.get(key) ?? []))
    const alias =
      aliases.size &&
      fields.name &&
      (fields.organization === "" || fields.organization === vocabulary?.organizationId) &&
      (fields.company === "" || fields.company === vocabulary?.companyId)
        ? aliases.get(productTermKey(fields.name))
        : undefined
    if (alias) candidates.add(alias.candidate)
    if (!candidates.size) return

    const candidateIds = [...new Set(Array.from(candidates, (candidate) => candidate.id).filter(Boolean))].sort()
    const base = { rowIndex, previewValues: row, candidateIds, ...(alias && { vocabulary: alias.evidence }) }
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
    const match = assessMatch(fields, candidate.fields, product, !!alias)
    matches.push({ ...base, ...match, existingId: match.confidence === "exact" ? candidate.id : "" })
  })
  return matches
}

export function defaultDuplicateActions(matches: ImportDuplicateMatch[]): ImportDuplicateRowState[] {
  return matches.map((match) => ({
    rowIndex: match.rowIndex,
    match,
    action:
      !match.vocabulary &&
      match.confidence === "exact" &&
      databaseId(match.existingId) &&
      match.candidateIds.length === 1 &&
      match.candidateIds[0] === match.existingId
        ? "skip"
        : "review",
  }))
}

export function filterCsvForImport(args: {
  csvText: string
  headers: string[]
  rows: string[][]
  skipRowIndexes: Set<number>
}): string {
  const kept = args.rows.filter((_, idx) => !args.skipRowIndexes.has(idx))
  const escape = (cell: string) => {
    if (/[",\n\r]/.test(cell)) return `"${cell.replace(/"/g, '""')}"`
    return cell
  }
  const lines = [
    args.headers.map(escape).join(","),
    ...kept.map((row) => row.map((cell) => escape(cell ?? "")).join(",")),
  ]
  return lines.join("\n")
}
