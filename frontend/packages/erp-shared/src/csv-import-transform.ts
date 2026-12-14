export type ColumnMappingMap = Record<string, string>

const SKIP_TARGET = "__skip__"

export type ImportMappingChoice = {
  source_column: string
  column_index: number
  reason: "ambiguous_alias" | "stale_target" | "read_only_state" | "duplicate_target" | "duplicate_header"
  candidate_fields: string[]
}

/** A decision from a previous analysis must not silently resolve a new hold. */
export function reviewImportMapping(
  mapping: ColumnMappingMap,
  choices: readonly ImportMappingChoice[] = [],
  prior?: ColumnMappingMap,
): ColumnMappingMap {
  const next = { ...mapping }
  for (const [source, target] of Object.entries(prior ?? {})) {
    if (target === SKIP_TARGET) next[source] = target
  }
  for (const { source_column } of choices) delete next[source_column]
  return next
}

export function onlySkipAllowed(choice: ImportMappingChoice): boolean {
  return choice.reason === "duplicate_header" || choice.reason === "read_only_state"
}

export function hasUnresolvedImportChoices(
  mapping: ColumnMappingMap,
  choices: readonly ImportMappingChoice[] = [],
): boolean {
  if (!choices.length) return false
  const targets = new Set<string>()
  const repeated = new Set<string>()
  for (const target of Object.values(mapping)) {
    if (targets.has(target)) repeated.add(target)
    targets.add(target)
  }
  return choices.some((choice) => {
    const source = choice.source_column
    const target = Object.hasOwn(mapping, source) ? mapping[source] : undefined
    if (target === SKIP_TARGET) return false
    return (
      !target ||
      onlySkipAllowed(choice) ||
      repeated.has(target) ||
      (choice.candidate_fields.length > 0 && !choice.candidate_fields.includes(target))
    )
  })
}

export function isSkippedMappingTarget(target: string | undefined): boolean {
  return !target || target === SKIP_TARGET
}

export function isCustomImportMappingTarget(target: string): boolean {
  return /^custom:/i.test(target.trimStart())
}

export function escapeCsvField(value: string): string {
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

function canonicalField(target: string): string {
  return target.startsWith("custom:") ? target : target.toLowerCase()
}

function tryParseMetadata(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** Build canonical CSV text for SpacetimeDB import reducers from a column mapping. */
export function buildCanonicalCsv(
  headers: string[],
  rows: string[][],
  mapping: ColumnMappingMap,
): string {
  const headerIndex = Object.fromEntries(headers.map((header, index) => [header, index]))
  const canonicalFields = new Set<string>()

  for (const target of Object.values(mapping)) {
    if (isSkippedMappingTarget(target)) continue
    if (target.startsWith("metadata.extra.")) {
      canonicalFields.add("metadata")
    } else {
      canonicalFields.add(canonicalField(target))
    }
  }

  const fieldList = [...canonicalFields].sort()
  const lines = [fieldList.map(escapeCsvField).join(",")]

  for (const row of rows) {
    const values: Record<string, string> = {}
    const metadataExtra: Record<string, string> = {}

    for (const [source, target] of Object.entries(mapping)) {
      if (isSkippedMappingTarget(target)) continue
      const index = headerIndex[source]
      const sourceValue = index != null ? row[index] ?? "" : ""
      const raw = target.startsWith("custom:") ? sourceValue : sourceValue.trim()

      if (target.startsWith("metadata.extra.")) {
        const key = target.slice("metadata.extra.".length)
        if (key && raw) metadataExtra[key] = raw
        continue
      }

      if (target === "metadata") {
        values.metadata = raw
        continue
      }

      values[canonicalField(target)] = raw
    }

    if (Object.keys(metadataExtra).length > 0) {
      const existing = tryParseMetadata(values.metadata ?? "")
      const priorExtra =
        existing.extra && typeof existing.extra === "object" && !Array.isArray(existing.extra)
          ? (existing.extra as Record<string, string>)
          : {}
      values.metadata = JSON.stringify({
        ...existing,
        extra: { ...priorExtra, ...metadataExtra },
      })
    }

    lines.push(fieldList.map((field) => escapeCsvField(values[field] ?? "")).join(","))
  }

  return lines.join("\n")
}

export const IMPORT_ASSISTANT_ENTITIES = [
  "contact",
  "lead",
  "opportunity",
  "product",
  "sale_order",
  "project_task",
] as const

export type ImportAssistantEntity = (typeof IMPORT_ASSISTANT_ENTITIES)[number]

export function isImportAssistantEntity(value: string): value is ImportAssistantEntity {
  return (IMPORT_ASSISTANT_ENTITIES as readonly string[]).includes(value)
}
