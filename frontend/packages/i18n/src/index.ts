export { I18nProvider } from "./provider"
export { i18n, defaultLanguage, resources } from "./config"
export type { SupportedLanguage } from "./config"
export { languageOptions, languagePreference, profileLanguage, normalizeLanguage, formattingLocale, fallbackLanguages } from "./languages"
export type { DisplayLanguage, LoanwordLanguage } from "./languages"
export {
  extractPlaceholders,
  extractMarkupTags,
  checkPlaceholderParity,
  resolveLocaleFallbackChain,
  formatLocalizedWorkflowMessage,
  preserveStructuredValuesOnLocaleSwitch,
} from "./locale-preservation"
export type {
  InterpolationPrimitive,
  InterpolationParams,
  StructuredRecordSnapshot,
  PlaceholderParityResult,
  LocalizedWorkflowMessage,
  PreservedLocaleSwitchResult,
} from "./locale-preservation"
export {
  extractStructuredChatTokens,
  resolveChatLanguage,
} from "./chat-language-fallback"
export type {
  ChatLanguage,
  StructuredChatTokens,
  ChatLanguageResolutionReason,
  ChatLanguageResolution,
  ChatLanguageInput,
} from "./chat-language-fallback"
export type { TranslationResources } from "./types"

// Re-export typed useTranslation hook from react-i18next
export { useTranslation, Trans } from "react-i18next"

// Ensure type augmentation is applied
import "./types"
