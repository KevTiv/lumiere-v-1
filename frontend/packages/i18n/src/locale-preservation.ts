import { i18n } from "./config"
import { languagePreference, normalizeLanguage, type SupportedLanguage } from "./languages"

export type InterpolationPrimitive = string | number
export type InterpolationParams = Readonly<Record<string, InterpolationPrimitive>>

export interface StructuredRecordSnapshot {
  readonly id: string
  readonly isoDate: string
  readonly amount: string | number
  readonly currency: string
  readonly reference?: string
  readonly userNote?: string
}

export interface PlaceholderParityResult {
  readonly valid: boolean
  readonly expected: readonly string[]
  readonly actual: readonly string[]
  readonly missing: readonly string[]
  readonly extra: readonly string[]
}

export interface LocalizedWorkflowMessage {
  readonly locale: SupportedLanguage
  readonly fallbackChain: readonly SupportedLanguage[]
  readonly key: string
  readonly text: string
  readonly preservedParams: InterpolationParams
}

export interface PreservedLocaleSwitchResult<T extends StructuredRecordSnapshot> {
  readonly locale: SupportedLanguage
  readonly label: string
  readonly record: Readonly<T>
  readonly preservedFieldsIntact: boolean
}

const PLACEHOLDER_PATTERN = /{{\s*([^}]+?)\s*}}/g
const MARKUP_PATTERN = /<\/?[A-Za-z][^>]*>/g

/** Extract sorted interpolation variable names (multiset) from an i18next template. */
export function extractPlaceholders(template: string): string[] {
  return [...template.matchAll(PLACEHOLDER_PATTERN)].map((match) => match[1]!.trim()).sort()
}

/** Extract sorted HTML/JSX markup tags from an i18next template. */
export function extractMarkupTags(template: string): string[] {
  return [...template.matchAll(MARKUP_PATTERN)].map((match) => match[0]).sort()
}

/** Verify that a translated template contains the exact same interpolation placeholders as English. */
export function checkPlaceholderParity(
  sourceTemplate: string,
  targetTemplate: string,
): PlaceholderParityResult {
  const expected = extractPlaceholders(sourceTemplate)
  const actual = extractPlaceholders(targetTemplate)
  const expectedCounts = new Map<string, number>()
  const actualCounts = new Map<string, number>()

  for (const token of expected) {
    expectedCounts.set(token, (expectedCounts.get(token) ?? 0) + 1)
  }
  for (const token of actual) {
    actualCounts.set(token, (actualCounts.get(token) ?? 0) + 1)
  }

  const missing: string[] = []
  const extra: string[] = []

  for (const [token, count] of expectedCounts) {
    const diff = count - (actualCounts.get(token) ?? 0)
    for (let i = 0; i < diff; i += 1) missing.push(token)
  }
  for (const [token, count] of actualCounts) {
    const diff = count - (expectedCounts.get(token) ?? 0)
    for (let i = 0; i < diff; i += 1) extra.push(token)
  }

  return {
    valid: missing.length === 0 && extra.length === 0,
    expected,
    actual,
    missing: missing.sort(),
    extra: extra.sort(),
  }
}

/** Compute the deterministic locale lookup chain for any requested locale tag. */
export function resolveLocaleFallbackChain(rawLocale?: string | null): readonly SupportedLanguage[] {
  const normalized = rawLocale?.trim().replaceAll("_", "-").toLowerCase() ?? ""
  if (!normalized) return ["en"]

  if (normalized === "rw-x-en") return ["rw-x-en", "rw", "en"]
  if (normalized === "rw-x-fr") return ["rw-x-fr", "rw", "fr", "en"]
  if (normalized === "pt-br") return ["pt-BR", "en"]

  const base = normalized.split("-")[0]
  if (base === "rw") return ["rw", "en"]
  if (base === "fr") return ["fr", "en"]
  if (base === "sw") return ["sw", "en"]
  if (base === "en") return ["en"]

  return ["en"]
}

/**
 * Render a localized workflow string without mutating global i18next language state
 * or transforming interpolated IDs, ISO dates, numeric amounts, currency codes, or user notes.
 */
export function formatLocalizedWorkflowMessage(
  key: string,
  language: string,
  params: InterpolationParams = {},
): LocalizedWorkflowMessage {
  const fallbackChain = resolveLocaleFallbackChain(language)
  const resolvedLocale =
    language.trim().replaceAll("_", "-").toLowerCase() === "rw"
      ? "rw"
      : normalizeLanguage(language)
  const frozenParams: InterpolationParams = Object.freeze({ ...params })
  const t = i18n.getFixedT(resolvedLocale)
  const text = String(t(key, frozenParams))

  return {
    locale: resolvedLocale,
    fallbackChain,
    key,
    text,
    preservedParams: frozenParams,
  }
}

/**
 * Switch display locale for a workflow surface while proving that raw operational values
 * (IDs, ISO dates/timestamps, numeric monetary amounts, currency codes, references, and
 * user-entered content) remain verbatim and untouched.
 */
export function preserveStructuredValuesOnLocaleSwitch<T extends StructuredRecordSnapshot>(
  record: Readonly<T>,
  targetLanguage: string,
  labelKey: string,
  extraParams: InterpolationParams = {},
): PreservedLocaleSwitchResult<T> {
  const snapshot: Readonly<T> = Object.freeze({ ...record })
  const params: Record<string, InterpolationPrimitive> = {
    id: snapshot.id,
    date: snapshot.isoDate,
    isoDate: snapshot.isoDate,
    amount: snapshot.amount,
    currency: snapshot.currency,
    ...extraParams,
  }
  if (snapshot.reference !== undefined) params.reference = snapshot.reference
  if (snapshot.userNote !== undefined) params.userNote = snapshot.userNote

  const formatted = formatLocalizedWorkflowMessage(labelKey, targetLanguage, params)
  const { language } = languagePreference(targetLanguage)
  const expectedLocale: SupportedLanguage =
    targetLanguage.trim().replaceAll("_", "-").toLowerCase() === "rw"
      ? "rw"
      : language === "rw"
        ? normalizeLanguage(targetLanguage)
        : language

  const preservedFieldsIntact =
    snapshot.id === record.id &&
    snapshot.isoDate === record.isoDate &&
    snapshot.amount === record.amount &&
    snapshot.currency === record.currency &&
    snapshot.reference === record.reference &&
    snapshot.userNote === record.userNote &&
    formatted.locale === expectedLocale

  return {
    locale: formatted.locale,
    label: formatted.text,
    record: snapshot,
    preservedFieldsIntact,
  }
}
