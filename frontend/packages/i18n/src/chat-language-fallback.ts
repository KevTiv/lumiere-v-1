import { languagePreference, type SupportedLanguage } from "./languages"
import { resolveLocaleFallbackChain } from "./locale-preservation"

export type ChatLanguage = "en" | "fr" | "rw" | "sw"

export interface StructuredChatTokens {
  readonly recordIds: readonly string[]
  readonly isoDates: readonly string[]
  readonly amounts: readonly string[]
  readonly currencies: readonly string[]
  readonly commands: readonly string[]
}

export type ChatLanguageResolutionReason =
  | "explicit_locale"
  | "detected_unambiguous"
  | "mixed_language_input"
  | "unsupported_locale"
  | "insufficient_signal"

export interface ChatLanguageResolution {
  readonly kind: "matched" | "ambiguous" | "fallback"
  readonly language: ChatLanguage
  readonly fallbackChain: readonly SupportedLanguage[]
  readonly detectedCandidates: readonly ChatLanguage[]
  readonly requiresConfirmation: boolean
  readonly reason: ChatLanguageResolutionReason
  readonly preservedMessage: string
  readonly preservedTokens: StructuredChatTokens
}

export interface ChatLanguageInput {
  readonly message: string
  readonly preferredLocale?: string | null
  readonly explicitLocale?: string | null
}

const ISO_DATE_PATTERN = /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?\b/g
const RECORD_ID_PATTERN = /\b(?:SO|PO|INV|BILL|CN|DN|JE|PAY|EXP|WO|MO|QT|REF|BATCH|LOT|DOC|TASK)-[A-Z0-9-]+\b/g
const CURRENCY_PATTERN = /\b(?:RWF|USD|EUR|GBP|KES|TZS|UGX|XOF|XAF|ZAR|CDF|BIF)\b/g
const COMMAND_PATTERN = /(?:^|\s)(\/[a-z][a-z0-9_-]*)/gi
const AMOUNT_PATTERN = /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d{2,}\b/g

/**
 * Distinct high-signal lexical cues for English, French, Kinyarwanda, and Swahili ERP chat inputs.
 * Words shared across languages (e.g. "contact", "document", "total") are intentionally excluded.
 */
const LEXICAL_CUES: Readonly<Record<ChatLanguage, ReadonlySet<string>>> = {
  en: new Set([
    "please", "confirm", "create", "show", "cancel", "approve", "post", "submit", "update",
    "invoice", "quotation", "order", "customer", "vendor", "supplier", "receipt", "payment",
    "credit", "balance", "report", "ledger", "journal", "warehouse", "stock", "import",
    "correction", "refund", "draft", "posted", "paid", "unpaid", "open", "closed", "today",
    "yesterday", "for", "from", "with", "the", "this", "that", "check", "review",
  ]),
  fr: new Set([
    "bonjour", "merci", "veuillez", "confirmer", "créer", "creer", "afficher", "annuler",
    "approuver", "valider", "comptabiliser", "facture", "devis", "commande", "client",
    "fournisseur", "paiement", "reçu", "avoir", "crédit", "solde", "rapport", "grand-livre",
    "écriture", "entrepôt", "importer", "importation", "correction", "remboursement",
    "brouillon", "payé", "payée", "impayé", "ouvert", "clôturé", "aujourd'hui", "pour",
    "avec", "dans", "cette", "vérifier", "verifier", "montant", "lignes",
  ]),
  rw: new Set([
    "muraho", "murakoze", "nyamuneka", "emeza", "kora", "erekana", "hagarika", "yemeza",
    "fagitire", "komande", "umukiriya", "utanga", "kwishyura", "ubwishyu", "inyemezabwishyu",
    "inguzanyo", "raporo", "ibaruramari", "ububiko", "kwinjiza", "ikosora", "gusubiza",
    "inyandiko", "byishyuwe", "ntibyishyuwe", "gifunguye", "byafunzwe", "uyu", "munsi",
    "kuri", "hamwe", "muri", "reba", "amafaranga", "ibicuruzwa", "umufatanyabikorwa",
    "ndasaba", "shaka", "fungura",
  ]),
  sw: new Set([
    "habari", "asante", "tafadhali", "thibitisha", "tengeneza", "onyesha", "ghairi",
    "idhinisha", "ankara", "nukuu", "agizo", "mteja", "msambazaji", "malipo", "risiti",
    "mkopo", "salio", "ripoti", "uhasibu", "ghala", "hesabu", "ingiza", "marekebisho",
    "rejesha", "rasimu", "imelipwa", "haijalipwa", "wazi", "imefungwa", "leo", "jana",
    "kwa", "kutoka", "pamoja", "katika", "kagua", "kiasi", "bidhaa", "mauzo", "ununuzi",
  ]),
}

function isExplicitlySupportedTag(rawTag?: string | null): boolean {
  const tag = rawTag?.trim().replaceAll("_", "-").toLowerCase() ?? ""
  if (!tag) return false
  if (tag === "rw-x-en" || tag === "rw-x-fr" || tag === "pt-br") return true
  const base = tag.split("-")[0]
  return base === "en" || base === "fr" || base === "rw" || base === "sw"
}

function toChatLanguage(rawTag?: string | null): ChatLanguage {
  const { language } = languagePreference(rawTag)
  return language === "pt-BR" ? "en" : language
}

function dedupePreserveOrder(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    if (!seen.has(item)) {
      seen.add(item)
      out.push(item)
    }
  }
  return out
}

/**
 * Extract structured business tokens (record IDs, ISO dates/timestamps, numeric amounts,
 * ISO currency codes, and slash commands) so they are preserved verbatim regardless of locale.
 */
export function extractStructuredChatTokens(message: string): StructuredChatTokens {
  const isoDates = dedupePreserveOrder([...message.matchAll(ISO_DATE_PATTERN)].map((m) => m[0]))
  const recordIds = dedupePreserveOrder([...message.matchAll(RECORD_ID_PATTERN)].map((m) => m[0]))
  const currencies = dedupePreserveOrder([...message.matchAll(CURRENCY_PATTERN)].map((m) => m[0]))
  const commands = dedupePreserveOrder([...message.matchAll(COMMAND_PATTERN)].map((m) => m[1]!))

  // Strip ISO dates and record IDs before extracting standalone monetary/quantity amounts
  // so year/date segments or numeric suffixes inside IDs are not misread as amounts.
  const withoutDatesAndIds = message
    .replace(ISO_DATE_PATTERN, " ")
    .replace(RECORD_ID_PATTERN, " ")
  const amounts = dedupePreserveOrder([...withoutDatesAndIds.matchAll(AMOUNT_PATTERN)].map((m) => m[0]))

  return {
    recordIds,
    isoDates,
    amounts,
    currencies,
    commands,
  }
}

function scoreLanguageCues(message: string): ReadonlyMap<ChatLanguage, number> {
  const stripped = message
    .replace(ISO_DATE_PATTERN, " ")
    .replace(RECORD_ID_PATTERN, " ")
    .replace(CURRENCY_PATTERN, " ")
    .replace(COMMAND_PATTERN, " ")
    .toLowerCase()

  const words = stripped.match(/[\p{L}][\p{L}'’-]*/gu) ?? []
  const scores = new Map<ChatLanguage, number>([
    ["en", 0],
    ["fr", 0],
    ["rw", 0],
    ["sw", 0],
  ])

  for (const word of words) {
    const normalized = word.replaceAll("’", "'")
    for (const lang of ["en", "fr", "rw", "sw"] as const) {
      if (LEXICAL_CUES[lang].has(normalized)) {
        scores.set(lang, (scores.get(lang) ?? 0) + 1)
      }
    }
  }

  return scores
}

/**
 * Deterministically resolve the assistant response language and fallback chain for a chat turn.
 *
 * Guarantees:
 * - Explicit supported locales follow deterministic chains (`rw-x-en -> rw -> en`,
 *   `fr-* -> fr -> en`, `sw-* -> sw -> en`, `rw-x-fr -> rw -> fr -> en`).
 * - Unsupported locale tags fall back safely to the account preference or `en` with
 *   `requiresConfirmation: true`.
 * - Mixed-language / ambiguous messages never silently guess or rewrite commands/numbers;
 *   they surface `kind: "ambiguous"` and `requiresConfirmation: true` with ranked candidates.
 * - Original message text and all structured tokens (IDs, ISO dates, amounts, currencies,
 *   commands) are preserved verbatim.
 */
export function resolveChatLanguage(input: ChatLanguageInput): ChatLanguageResolution {
  const preservedMessage = input.message
  const preservedTokens = extractStructuredChatTokens(preservedMessage)
  const hasSupportedPreferred = isExplicitlySupportedTag(input.preferredLocale)
  const fallbackLang: ChatLanguage = hasSupportedPreferred ? toChatLanguage(input.preferredLocale) : "en"
  const fallbackChain = hasSupportedPreferred
    ? resolveLocaleFallbackChain(input.preferredLocale)
    : (["en"] as const)

  // 1. Explicit locale tag takes precedence when provided
  if (input.explicitLocale !== undefined && input.explicitLocale !== null && input.explicitLocale.trim() !== "") {
    if (isExplicitlySupportedTag(input.explicitLocale)) {
      const explicitLang = toChatLanguage(input.explicitLocale)
      return {
        kind: "matched",
        language: explicitLang,
        fallbackChain: resolveLocaleFallbackChain(input.explicitLocale),
        detectedCandidates: [explicitLang],
        requiresConfirmation: false,
        reason: "explicit_locale",
        preservedMessage,
        preservedTokens,
      }
    }

    return {
      kind: "fallback",
      language: fallbackLang,
      fallbackChain,
      detectedCandidates: [],
      requiresConfirmation: true,
      reason: "unsupported_locale",
      preservedMessage,
      preservedTokens,
    }
  }

  // 2. Score lexical cues on free-text tokens (excluding IDs, ISO dates, currencies, commands)
  const scores = scoreLanguageCues(preservedMessage)
  const ranked = (["en", "fr", "rw", "sw"] as const)
    .map((lang) => ({ lang, score: scores.get(lang) ?? 0 }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || a.lang.localeCompare(b.lang))

  if (ranked.length === 0) {
    return {
      kind: "fallback",
      language: fallbackLang,
      fallbackChain,
      detectedCandidates: [],
      requiresConfirmation: !hasSupportedPreferred,
      reason: "insufficient_signal",
      preservedMessage,
      preservedTokens,
    }
  }

  if (ranked.length === 1) {
    const winner = ranked[0]!.lang
    const usePreferredChain = hasSupportedPreferred && toChatLanguage(input.preferredLocale) === winner
    return {
      kind: "matched",
      language: winner,
      fallbackChain: usePreferredChain
        ? resolveLocaleFallbackChain(input.preferredLocale)
        : resolveLocaleFallbackChain(winner),
      detectedCandidates: [winner],
      requiresConfirmation: false,
      reason: "detected_unambiguous",
      preservedMessage,
      preservedTokens,
    }
  }

  // Multiple competing languages detected -> explicit ambiguity without silent corruption
  const detectedCandidates = ranked.map((entry) => entry.lang)
  const chosenFallback =
    hasSupportedPreferred && detectedCandidates.includes(fallbackLang)
      ? fallbackLang
      : "en"
  const chosenChain =
    hasSupportedPreferred && toChatLanguage(input.preferredLocale) === chosenFallback
      ? resolveLocaleFallbackChain(input.preferredLocale)
      : resolveLocaleFallbackChain(chosenFallback)

  return {
    kind: "ambiguous",
    language: chosenFallback,
    fallbackChain: chosenChain,
    detectedCandidates,
    requiresConfirmation: true,
    reason: "mixed_language_input",
    preservedMessage,
    preservedTokens,
  }
}
