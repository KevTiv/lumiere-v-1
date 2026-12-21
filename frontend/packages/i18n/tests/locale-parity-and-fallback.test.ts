import assert from "node:assert/strict"
import test from "node:test"
import en from "../src/locales/en"
import fr from "../src/locales/fr.json"
import rw from "../src/locales/rw.json"
import rwEnglish from "../src/locales/rw-x-en.json"
import sw from "../src/locales/sw.json"
import { i18n } from "../src/config"
import {
  checkPlaceholderParity,
  extractMarkupTags,
  formatLocalizedWorkflowMessage,
  preserveStructuredValuesOnLocaleSwitch,
  resolveLocaleFallbackChain,
} from "../src/locale-preservation"
import {
  extractStructuredChatTokens,
  resolveChatLanguage,
} from "../src/chat-language-fallback"

function flattenLeaves(node: unknown, prefix = "", out = new Map<string, string>()): Map<string, string> {
  if (typeof node === "string") {
    if (prefix) out.set(prefix, node)
    return out
  }
  if (node === null || typeof node !== "object" || Array.isArray(node)) {
    return out
  }
  for (const [key, value] of Object.entries(node)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof value === "string") {
      out.set(path, value)
    } else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
      flattenLeaves(value, path, out)
    }
  }
  return out
}

const enLeaves = flattenLeaves(en)
const localeMaps = {
  fr: flattenLeaves(fr),
  rw: flattenLeaves(rw),
  sw: flattenLeaves(sw),
} as const
const rwEnglishLeaves = flattenLeaves(rwEnglish)

const REQUIRED_SURFACES = [
  "workspaceShell.",
  "nav.",
  "common.",
  "accounting.",
  "sales.",
  "purchasing.",
  "inventory.",
  "crm.",
  "hr.",
  "expenses.",
  "manufacturing.",
  "documents.",
  "projects.",
  "workflows.",
  "reports.",
  "settings.",
  "subscriptions.",
  "messages.",
  "auth.",
  "aiChat.",
  "aiHarness.",
] as const

test("100% leaf-key parity across en, fr, rw, and sw covering desktop, mobile, forms, errors, reports, and assistant surfaces", () => {
  assert.ok(enLeaves.size > 15_000, `Expected full English catalog, found ${enLeaves.size} keys`)

  for (const prefix of REQUIRED_SURFACES) {
    const matching = [...enLeaves.keys()].filter((key) => key.startsWith(prefix))
    assert.ok(matching.length > 0, `Expected English keys under required surface ${prefix}`)
  }

  for (const [locale, map] of Object.entries(localeMaps)) {
    const missing: string[] = []
    const empty: string[] = []
    for (const key of enLeaves.keys()) {
      const value = map.get(key)
      if (value === undefined) missing.push(key)
      else if (value.trim().length === 0) empty.push(key)
    }
    const extra = [...map.keys()].filter((key) => !enLeaves.has(key))

    assert.equal(
      missing.length,
      0,
      `${locale}: missing ${missing.length} keys (sample: ${missing.slice(0, 10).join(", ")})`,
    )
    assert.equal(
      empty.length,
      0,
      `${locale}: empty values for ${empty.length} keys (sample: ${empty.slice(0, 10).join(", ")})`,
    )
    assert.equal(
      extra.length,
      0,
      `${locale}: ${extra.length} unknown keys not in en (sample: ${extra.slice(0, 10).join(", ")})`,
    )
    assert.equal(map.size, enLeaves.size, `${locale} leaf count must match en`)
  }
})

test("100% interpolation placeholder and HTML/JSX markup parity across en, fr, rw, sw, and rw-x-en", () => {
  const checkedPacks: readonly [string, Map<string, string>][] = [
    ["fr", localeMaps.fr],
    ["rw", localeMaps.rw],
    ["sw", localeMaps.sw],
    ["rw-x-en", rwEnglishLeaves],
  ]

  for (const [locale, map] of checkedPacks) {
    const placeholderMismatches: string[] = []
    const markupMismatches: string[] = []

    for (const [key, value] of map) {
      const source = enLeaves.get(key)
      assert.ok(source !== undefined, `${locale}: unexpected key ${key}`)

      const parity = checkPlaceholderParity(source, value)
      if (!parity.valid) {
        placeholderMismatches.push(
          `${key} (missing=[${parity.missing.join(",")}], extra=[${parity.extra.join(",")}])`,
        )
      }

      const expectedMarkup = extractMarkupTags(source)
      const actualMarkup = extractMarkupTags(value)
      if (JSON.stringify(expectedMarkup) !== JSON.stringify(actualMarkup)) {
        markupMismatches.push(
          `${key} (expected=${JSON.stringify(expectedMarkup)}, actual=${JSON.stringify(actualMarkup)})`,
        )
      }
    }

    assert.equal(
      placeholderMismatches.length,
      0,
      `${locale}: ${placeholderMismatches.length} placeholder mismatches (sample: ${placeholderMismatches.slice(0, 10).join("; ")})`,
    )
    assert.equal(
      markupMismatches.length,
      0,
      `${locale}: ${markupMismatches.length} markup mismatches (sample: ${markupMismatches.slice(0, 10).join("; ")})`,
    )
  }
})

test("previously untranslated recovery, admission, report, and assistant confirmation strings are localized in fr, rw, and sw", () => {
  const mustBeTranslatedKeys = [
    "common.creationRecovery.title",
    "common.creationRecovery.hint",
    "common.customFieldCreateAdmission.blocked",
    "common.importAssistant.cleanupConfirmDescription",
    "accounting.billCorrection.description",
    "reports.drilldown.invalid",
    "aiChat.history.confirmDecision",
    "aiChat.turn.reviewDrafts",
    "aiChat.import.preparationApproved",
    "sales.forms.partialDelivery.description",
  ] as const

  for (const key of mustBeTranslatedKeys) {
    const enValue = enLeaves.get(key)
    assert.ok(enValue, `Missing English source for ${key}`)
    for (const locale of ["fr", "rw", "sw"] as const) {
      const translated = localeMaps[locale].get(key)
      assert.ok(translated, `Missing ${locale} translation for ${key}`)
      assert.notEqual(
        translated.trim().toLowerCase(),
        enValue.trim().toLowerCase(),
        `${locale}.${key} must not remain an untranslated English string`,
      )
    }
  }
})

test("import, sale, and credit/correction workflows localize labels in fr, rw, and sw while preserving dates, amounts, IDs, and user content verbatim", () => {
  const importRecord = {
    id: "IMP-2026-041",
    isoDate: "2026-12-20T09:15:00Z",
    amount: "450000",
    currency: "RWF",
    reference: "CSV-BATCH-009",
    userNote: "Kigali Main Depot — MTN MoMo settlement",
  } as const

  const saleRecord = {
    id: "SO-001",
    isoDate: "2026-12-20",
    amount: "125000.50",
    currency: "RWF",
    reference: "INV-2026-001",
    userNote: "Deliver before 16:00 to Nyarugenge branch",
  } as const

  const creditRecord = {
    id: "CN-2026-009",
    isoDate: "2026-12-20",
    amount: "32000",
    currency: "USD",
    reference: "INV-2026-001",
    userNote: "Unit price correction per supplier credit memo",
  } as const

  const initialGlobalLang = i18n.language

  for (const locale of ["fr", "rw", "rw-x-en", "sw"] as const) {
    // 1. Import workflow
    const importSwitch = preserveStructuredValuesOnLocaleSwitch(
      importRecord,
      locale,
      "settings.importTrace.review",
    )
    assert.equal(importSwitch.preservedFieldsIntact, true)
    assert.ok(importSwitch.label.includes("IMP-2026-041"), `${locale} import label must preserve ID`)
    assert.equal(importSwitch.record.isoDate, "2026-12-20T09:15:00Z")
    assert.equal(importSwitch.record.amount, "450000")
    assert.equal(importSwitch.record.currency, "RWF")
    assert.equal(importSwitch.record.userNote, "Kigali Main Depot — MTN MoMo settlement")

    const importCleanup = formatLocalizedWorkflowMessage(
      "common.importAssistant.cleanupConfirmDescription",
      locale,
      { jobId: importRecord.id },
    )
    assert.ok(importCleanup.text.includes("IMP-2026-041"))
    assert.equal(importCleanup.preservedParams.jobId, "IMP-2026-041")

    // 2. Sale workflow
    const saleSwitch = preserveStructuredValuesOnLocaleSwitch(
      saleRecord,
      locale,
      "moduleRecords.compareSavedSale",
    )
    assert.equal(saleSwitch.preservedFieldsIntact, true)
    assert.ok(saleSwitch.label.includes("SO-001"), `${locale} sale label must preserve SO-001`)
    assert.equal(saleSwitch.record.isoDate, "2026-12-20")
    assert.equal(saleSwitch.record.amount, "125000.50")
    assert.equal(saleSwitch.record.currency, "RWF")
    assert.equal(saleSwitch.record.reference, "INV-2026-001")
    assert.equal(saleSwitch.record.userNote, "Deliver before 16:00 to Nyarugenge branch")

    const saleDraftAmount = formatLocalizedWorkflowMessage(
      "operationalWorkspaces.reviewDraft.amount",
      locale,
      { amount: `${saleRecord.amount} ${saleRecord.currency}`, date: saleRecord.isoDate },
    )
    assert.ok(saleDraftAmount.text.includes("125000.50 RWF"))
    assert.ok(saleDraftAmount.text.includes("2026-12-20"))

    // 3. Credit / correction workflow
    const creditSwitch = preserveStructuredValuesOnLocaleSwitch(
      creditRecord,
      locale,
      "accounting.billCorrection.description",
      { price: `${creditRecord.amount} ${creditRecord.currency}`, received: 12 },
    )
    assert.equal(creditSwitch.preservedFieldsIntact, true)
    assert.ok(creditSwitch.label.includes("32000 USD"))
    assert.ok(creditSwitch.label.includes("12"))
    assert.equal(creditSwitch.record.id, "CN-2026-009")
    assert.equal(creditSwitch.record.isoDate, "2026-12-20")
    assert.equal(creditSwitch.record.userNote, "Unit price correction per supplier credit memo")

    // 4. Assistant confirmation reference preservation
    const assistantRemove = formatLocalizedWorkflowMessage(
      "aiChat.history.removeReference",
      locale,
      { reference: "INV-2026-001" },
    )
    assert.ok(assistantRemove.text.includes("INV-2026-001"))
    assert.notEqual(
      assistantRemove.text,
      formatLocalizedWorkflowMessage("aiChat.history.removeReference", "en", {
        reference: "INV-2026-001",
      }).text,
      `${locale} assistant confirmation label should be localized`,
    )
  }

  // Rendering fixed-locale workflow messages must never mutate global i18next state.
  assert.equal(i18n.language, initialGlobalLang)
})

test("deterministic locale fallback chains handle regional tags, Kinyarwanda loanword variants, and unsupported locales", () => {
  assert.deepEqual(resolveLocaleFallbackChain("rw-x-en"), ["rw-x-en", "rw", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("rw_x_en"), ["rw-x-en", "rw", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("rw-x-fr"), ["rw-x-fr", "rw", "fr", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("rw-RW"), ["rw", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("fr-RW"), ["fr", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("fr-CA"), ["fr", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("sw-KE"), ["sw", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("sw-TZ"), ["sw", "en"])
  assert.deepEqual(resolveLocaleFallbackChain("en-GB"), ["en"])
  assert.deepEqual(resolveLocaleFallbackChain("es-MX"), ["en"])
  assert.deepEqual(resolveLocaleFallbackChain(""), ["en"])
  assert.deepEqual(resolveLocaleFallbackChain(null), ["en"])
})

test("chat language detection handles unambiguous inputs, mixed-language ambiguity, and unsupported locales without corrupting commands or numbers", () => {
  // Unambiguous French with structured tokens
  const frRes = resolveChatLanguage({
    message: "/approve Veuillez confirmer la facture INV-2026-001 pour 125,000 RWF le 2026-12-20",
    preferredLocale: "fr-RW",
  })
  assert.equal(frRes.kind, "matched")
  assert.equal(frRes.language, "fr")
  assert.deepEqual(frRes.fallbackChain, ["fr", "en"])
  assert.equal(frRes.requiresConfirmation, false)
  assert.equal(frRes.reason, "detected_unambiguous")
  assert.deepEqual(frRes.preservedTokens.recordIds, ["INV-2026-001"])
  assert.deepEqual(frRes.preservedTokens.isoDates, ["2026-12-20"])
  assert.deepEqual(frRes.preservedTokens.amounts, ["125,000"])
  assert.deepEqual(frRes.preservedTokens.currencies, ["RWF"])
  assert.deepEqual(frRes.preservedTokens.commands, ["/approve"])

  // Unambiguous Kinyarwanda with rw-x-en preference preserved in fallback chain
  const rwRes = resolveChatLanguage({
    message: "Nyamuneka emeza fagitire INV-2026-001 kuri 2026-12-20T14:30:00Z amafaranga 85000 RWF",
    preferredLocale: "rw-x-en",
  })
  assert.equal(rwRes.kind, "matched")
  assert.equal(rwRes.language, "rw")
  assert.deepEqual(rwRes.fallbackChain, ["rw-x-en", "rw", "en"])
  assert.equal(rwRes.requiresConfirmation, false)
  assert.deepEqual(rwRes.preservedTokens.isoDates, ["2026-12-20T14:30:00Z"])
  assert.deepEqual(rwRes.preservedTokens.amounts, ["85000"])

  // Unambiguous Swahili
  const swRes = resolveChatLanguage({
    message: "Tafadhali thibitisha ankara INV-2026-001 na salio la 42,500.75 KES leo",
    preferredLocale: "sw-KE",
  })
  assert.equal(swRes.kind, "matched")
  assert.equal(swRes.language, "sw")
  assert.deepEqual(swRes.fallbackChain, ["sw", "en"])
  assert.equal(swRes.requiresConfirmation, false)
  assert.deepEqual(swRes.preservedTokens.amounts, ["42,500.75"])
  assert.deepEqual(swRes.preservedTokens.currencies, ["KES"])

  // Mixed / ambiguous code-switched message -> explicit confirmation required, zero corruption
  const mixedMessage = "/import Tafadhali confirmer fagitire SO-001 for 99,500 USD on 2026-12-20"
  const mixedRes = resolveChatLanguage({
    message: mixedMessage,
    preferredLocale: "rw-x-en",
  })
  assert.equal(mixedRes.kind, "ambiguous")
  assert.equal(mixedRes.requiresConfirmation, true)
  assert.equal(mixedRes.reason, "mixed_language_input")
  assert.ok(mixedRes.detectedCandidates.length >= 2)
  assert.equal(mixedRes.language, "rw")
  assert.deepEqual(mixedRes.fallbackChain, ["rw-x-en", "rw", "en"])
  assert.equal(mixedRes.preservedMessage, mixedMessage)
  assert.deepEqual(mixedRes.preservedTokens, extractStructuredChatTokens(mixedMessage))
  assert.deepEqual(mixedRes.preservedTokens.commands, ["/import"])
  assert.deepEqual(mixedRes.preservedTokens.recordIds, ["SO-001"])
  assert.deepEqual(mixedRes.preservedTokens.amounts, ["99,500"])
  assert.deepEqual(mixedRes.preservedTokens.currencies, ["USD"])
  assert.deepEqual(mixedRes.preservedTokens.isoDates, ["2026-12-20"])

  // Unsupported explicit locale -> deterministic fallback with confirmation required
  const unsupportedRes = resolveChatLanguage({
    message: "SO-001 15000 RWF 2026-12-20",
    explicitLocale: "es-MX",
    preferredLocale: "fr-FR",
  })
  assert.equal(unsupportedRes.kind, "fallback")
  assert.equal(unsupportedRes.language, "fr")
  assert.deepEqual(unsupportedRes.fallbackChain, ["fr", "en"])
  assert.equal(unsupportedRes.requiresConfirmation, true)
  assert.equal(unsupportedRes.reason, "unsupported_locale")
  assert.deepEqual(unsupportedRes.preservedTokens.recordIds, ["SO-001"])
  assert.deepEqual(unsupportedRes.preservedTokens.amounts, ["15000"])

  // Zero-signal message (only IDs/numbers/dates) -> falls back to preferred or English cleanly
  const noSignal = resolveChatLanguage({
    message: "INV-2026-001 50000 RWF 2026-12-20",
  })
  assert.equal(noSignal.kind, "fallback")
  assert.equal(noSignal.language, "en")
  assert.deepEqual(noSignal.fallbackChain, ["en"])
  assert.equal(noSignal.requiresConfirmation, true)
  assert.equal(noSignal.reason, "insufficient_signal")
  assert.deepEqual(noSignal.preservedTokens.recordIds, ["INV-2026-001"])
  assert.deepEqual(noSignal.preservedTokens.amounts, ["50000"])
  assert.deepEqual(noSignal.preservedTokens.currencies, ["RWF"])
  assert.deepEqual(noSignal.preservedTokens.isoDates, ["2026-12-20"])
})
