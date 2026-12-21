import type en from "./locales/en"

export type TranslationResources = typeof en

declare module "react-i18next" {
  interface CustomTypeOptions {
    defaultNS: "translation"
    resources: {
      translation: TranslationResources
    }
  }
}
