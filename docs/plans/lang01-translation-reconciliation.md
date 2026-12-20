# LANG-01 Translation Reconciliation (`fr`, `rw`, `sw`, `rw-x-en`)

## Summary

Reconciled `#312` (`origin/codex/alpha-ui-translation-keys`), `#313` (`origin/codex/remaining-ui-translation-keys`), and current `#605` namespaced `frontend/packages/i18n/src/locales/en/*.json` (`17,831` leaf keys across 20 namespace modules) into **100% leaf-key parity** for French (`fr.json`), Kinyarwanda (`rw.json` + regenerated `rw-x-en.json`), and Swahili (`sw.json`), plus regenerated `generated-state-labels.json`.

## Reconciled Key Provenance (against `17,831` canonical `en/*.json` leaf keys)

| Locale | Prior HEAD | Dropped Untranslated EN (`common.creationRecovery.*`, `common.customFieldCreateAdmission.*`) | Reconciled from `#312` | Reconciled from `#313` | Reused Verified HEAD Exact Match | Newly Translated (State Labels + Remaining Surfaces) | Final Catalog Coverage |
|---|---:|---:|---:|---:|---:|---:|---:|
| `fr` | 5,116 | 24 | 2 | 93 | 1,399 | 11,245 | **17,831 / 17,831 (100%)** |
| `rw` | 4,597 | 24 | 3 | 93 | 1,383 | 11,779 | **17,831 / 17,831 (100%)** |
| `sw` | 4,321 | 24 | 3 | 93 | 1,378 | 12,060 | **17,831 / 17,831 (100%)** |

Notes:
- `#312` and `#313` also carried unmerged `workspaceShell.ui.*` / `common.builtIn.*` keys (34 in `#312`, 106 in `#313`) whose English source keys do not exist in HEAD `en/*.json`; per `check-i18n-locales.mjs`, unknown keys are excluded so all locale catalogs strictly match HEAD `en/*.json`, while their overlapping English string translations (`#312` then `#313` in order) were reconciled into matching HEAD keys.
- `rw-x-en.json` was regenerated via `node scripts/build-kinyarwanda-loanwords.mjs` from the complete `rw.json` catalog.
- `generated-state-labels.json` was regenerated via `node scripts/generate-state-labels.mjs` across all 40 registered ERP state domains with zero new intra-domain collisions.

## Locale Preservation & Chat Language Fallback Utilities

- `frontend/packages/i18n/src/locale-preservation.ts`:
  - `extractPlaceholders`, `extractMarkupTags`, `checkPlaceholderParity`
  - `resolveLocaleFallbackChain` (`rw-x-en -> rw -> en`, `rw-x-fr -> rw -> fr -> en`, `fr-* -> fr -> en`, `sw-* -> sw -> en`, unsupported -> `en`)
  - `formatLocalizedWorkflowMessage` & `preserveStructuredValuesOnLocaleSwitch` (non-mutating fixed-locale rendering that preserves ISO dates/timestamps, numeric amounts, currency codes, record IDs, and user notes verbatim)
- `frontend/packages/i18n/src/chat-language-fallback.ts`:
  - `extractStructuredChatTokens` & `resolveChatLanguage` for deterministic language detection, explicit mixed-language ambiguity reporting (`requiresConfirmation: true`), and unsupported-locale fallback without mutating commands, IDs, dates, amounts, or currencies.
- `frontend/packages/i18n/src/provider.tsx`:
  - Added SSR `typeof document === "undefined"` guard reconciled from `#313`.
